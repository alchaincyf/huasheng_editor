/*
 * 两个以 mixin 方式挂进 app.js 的功能（2026-12 留存改造）：
 *
 * 1. EditorLocalImages：粘进来的 Markdown 引用了本地图片（assets/fig1.png 这类相对路径）时，
 *    浏览器会拿排版器自己的域名去请求，必然 404，预览里只剩一个破图标。
 *    这里在渲染前把这些图换成「把 fig1.png 拖到这里」的占位框（不再发请求），
 *    预览顶部出一条提示，用户选图片所在文件夹（或拖图到占位框）后按路径/文件名自动对上，
 *    压缩存进 IndexedDB，并把 Markdown 里的路径改写成 img://，之后复制、刷新都和粘贴图片一样。
 *
 * 2. EditorMyStyles：在任意内置样式上改主色、去背景、字号、行距，存成「我的样式」（GitHub #6）。
 *    派生样式注册进 STYLES，渲染、复制、历史记录都按普通样式处理；配置存 localStorage。
 */
(function () {
  const IMG_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|heic|heif)$/i;
  const DECODABLE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
  const track = (name, params) => { try { window.gtag && window.gtag('event', name, params || {}); } catch (e) {} };

  window.EditorLocalImages = {
    data() {
      return {
        localImages: [],          // 文中引用的本地图片：{ raw, key, isFile }
        localImageBusy: false,
        localDropKey: null,       // 正在被拖入的占位框
        _localDetectedSig: ''
      };
    },
    computed: {
      localImageFileCount() { return this.localImages.filter(r => r.isFile).length; },
      localPlaceholderCount() { return this.localImages.filter(r => !r.isFile).length; }
    },
    mounted() {
      const box = this.$refs.previewScroll;
      if (!box) return;
      // 占位框的拖放与点击用事件委托：预览内容是 v-html，每次渲染都会换掉节点
      box.addEventListener('dragover', (e) => {
        const ph = e.target.closest && e.target.closest('[data-local-missing]');
        if (!ph || ph.getAttribute('data-local-file') !== '1') return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        if (this.localDropKey !== ph.getAttribute('data-local-missing')) {
          this.localDropKey = ph.getAttribute('data-local-missing');
          box.querySelectorAll('[data-local-missing]').forEach(el => el.classList.toggle('is-drop', el === ph));
        }
      });
      box.addEventListener('dragleave', (e) => {
        const ph = e.target.closest && e.target.closest('[data-local-missing]');
        if (ph && !ph.contains(e.relatedTarget)) { ph.classList.remove('is-drop'); this.localDropKey = null; }
      });
      box.addEventListener('drop', (e) => {
        const ph = e.target.closest && e.target.closest('[data-local-missing]');
        if (!ph || ph.getAttribute('data-local-file') !== '1') return;
        e.preventDefault();
        e.stopPropagation();
        ph.classList.remove('is-drop');
        this.localDropKey = null;
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
          this.importLocalImageFiles(e.dataTransfer.files, { forKey: ph.getAttribute('data-local-missing'), method: 'drop' });
        }
      });
      box.addEventListener('click', (e) => {
        const ph = e.target.closest && e.target.closest('[data-local-missing]');
        if (!ph || ph.getAttribute('data-local-file') !== '1') return;
        this._localPickKey = ph.getAttribute('data-local-missing');
        this.$refs.localFilesInput && this.$refs.localFilesInput.click();
      });
    },
    methods: {
      isLocalImageSrc(src) {
        if (!src) return false;
        return !/^(https?:|data:|blob:|img:|\/\/|mailto:|#|about:)/i.test(String(src).trim());
      },
      normLocalPath(p) {
        let s = String(p || '').trim().replace(/^<|>$/g, '');
        try { s = decodeURIComponent(s); } catch (e) {}
        s = s.replace(/\\/g, '/').split(/[?#]/)[0].replace(/^(\.\/)+/, '').replace(/^\/+/, '');
        return s.toLowerCase();
      },
      scanLocalImageRefs(md) {
        const refs = new Map();
        const add = (raw) => {
          if (!this.isLocalImageSrc(raw)) return;
          const key = this.normLocalPath(raw);
          if (key && !refs.has(key)) refs.set(key, { raw, key, isFile: IMG_EXT.test(key) });
        };
        let m;
        const mdImg = /!\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
        while ((m = mdImg.exec(md))) add(m[1].startsWith('<') ? m[1].slice(1, -1) : m[1]);
        const htmlImg = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;
        while ((m = htmlImg.exec(md))) add(m[1]);
        return [...refs.values()];
      },

      // renderMarkdown 在 processImageProtocol 之前调用：把本地图片换成占位框（DOMParser 文档是惰性的，不会发请求）
      applyLocalImagePlaceholders(html) {
        const refs = this.scanLocalImageRefs(this.markdownInput || '');
        this.localImages = refs;
        const sig = refs.map(r => r.key).join('|');
        if (sig && sig !== this._localDetectedSig) {
          track('local_image_detected', { count: refs.filter(r => r.isFile).length, placeholders: refs.filter(r => !r.isFile).length });
        }
        this._localDetectedSig = sig;
        if (!refs.length) return html;

        const doc = new DOMParser().parseFromString(html, 'text/html');
        doc.querySelectorAll('img').forEach((img) => {
          const src = img.getAttribute('src') || '';
          if (!this.isLocalImageSrc(src)) return;
          const key = this.normLocalPath(src);
          const isFile = IMG_EXT.test(key);
          const name = key.split('/').pop();
          const box = doc.createElement('span');
          box.setAttribute('data-local-missing', key);
          box.setAttribute('data-local-file', isFile && !/^en/i.test(document.documentElement.lang || '') ? '1' : '0');
          box.className = 'local-img-missing';
          box.setAttribute('style', 'display: block; margin: 16px 0; padding: 18px 16px; border: 1.5px dashed #F0A04B; border-radius: 8px; background: #FFF8EE; color: #8A5A1C; font-size: 14px; line-height: 1.6; text-align: center;' + (isFile ? ' cursor: pointer;' : ''));
          const code = doc.createElement('code');
          code.setAttribute('style', 'font-family: Menlo, Consolas, monospace; font-size: 13px; padding: 1px 6px; background: #fff; border: 1px solid #F3D3A8; border-radius: 4px; color: #6E4510;');
          let shown = img.getAttribute('src') || name;
          try { shown = decodeURIComponent(shown); } catch (e) {}
          code.textContent = isFile ? name : shown;
          const en = /^en/i.test(document.documentElement.lang || '');
          if (isFile && en) {
            box.append(code, ' is a file on your computer. Paste or drop the image itself into the editor instead.');
          } else if (isFile) {
            box.append('把 ', code, ' 拖到这里，或点这里选图');
          } else if (en) {
            box.append(code, ' is not an image file. You can delete this line.');
          } else {
            box.append('这里引用的 ', code, ' 不是图片文件，可以在左边删掉这一行');
          }
          img.replaceWith(box);
        });
        return doc.body.innerHTML;
      },

      // 复制前调用：去掉还没导入的占位框，返回去掉的个数
      stripLocalPlaceholders(doc) {
        const els = doc.querySelectorAll('[data-local-missing]');
        els.forEach((el) => {
          const p = el.parentElement;
          el.remove();
          if (p && p.tagName === 'P' && !p.textContent.trim() && !p.querySelector('img')) p.remove();
        });
        return els.length;
      },

      pickLocalFolder() {
        this._localPickKey = null;
        this.$refs.localFolderInput && this.$refs.localFolderInput.click();
      },
      pickLocalFiles() {
        this._localPickKey = null;
        this.$refs.localFilesInput && this.$refs.localFilesInput.click();
      },
      onLocalFolderPicked(e) {
        const files = e.target.files;
        if (files && files.length) this.importLocalImageFiles(files, { method: 'folder' });
        e.target.value = '';
      },
      onLocalFilesPicked(e) {
        const files = e.target.files;
        const forKey = this._localPickKey;
        this._localPickKey = null;
        if (files && files.length) this.importLocalImageFiles(files, { forKey, method: forKey ? 'click' : 'files' });
        e.target.value = '';
      },

      async importLocalImageFiles(fileList, { forKey = null, method = 'folder' } = {}) {
        if (this.localImageBusy) return;
        const files = [...fileList].filter(f => (f.type && f.type.startsWith('image/')) || IMG_EXT.test(f.name));
        const missing = this.localImages.filter(r => r.isFile);
        if (!files.length || !missing.length) {
          this.showToast(files.length ? '文章里没有需要导入的本地图片' : '没有找到图片文件', 'error');
          return;
        }
        const pairs = [];
        if (forKey && files.length === 1) {
          const ref = missing.find(r => r.key === forKey);
          if (ref) pairs.push([ref, files[0]]);
        }
        if (!pairs.length) {
          for (const ref of missing) {
            const base = ref.key.split('/').pop();
            const byPath = files.find((f) => {
              const rp = (f.webkitRelativePath || f.name).replace(/\\/g, '/').toLowerCase();
              return rp === ref.key || rp.endsWith('/' + ref.key);
            });
            const f = byPath || files.find(f => f.name.toLowerCase() === base);
            if (f) pairs.push([ref, f]);
          }
        }
        if (!pairs.length) {
          const want = missing.slice(0, 2).map(r => r.key.split('/').pop()).join('、');
          this.showToast(`选的图片里没有对得上的文件名，文章要的是 ${want}${missing.length > 2 ? ' 等' : ''}`, 'error');
          return;
        }

        this.localImageBusy = true;
        this.showToast(`正在导入 ${pairs.length} 张图片...`, 'processing');
        let md = this.markdownInput;
        let ok = 0;
        const failed = [];
        for (const [ref, file] of pairs) {
          try {
            if (!DECODABLE.test(file.name) && !(file.type && /image\/(png|jpe?g|gif|webp|svg|bmp|avif)/.test(file.type))) throw new Error('浏览器读不了这种格式');
            const blob = await this.imageCompressor.compress(file);
            const id = `img-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
            await this.imageStore.saveImage(id, blob, {
              name: file.name.replace(/\.[^/.]+$/, '') || '图片',
              originalName: file.name,
              originalSize: file.size,
              compressedSize: blob.size,
              compressionRatio: ((1 - blob.size / file.size) * 100).toFixed(0),
              mimeType: blob.type || file.type
            });
            md = this.replaceLocalImageRef(md, ref.key, id);
            ok++;
          } catch (err) {
            failed.push(file.name);
          }
        }
        this.markdownInput = md;
        this.localImageBusy = false;
        const left = Math.max(0, missing.length - ok);
        track('local_image_imported', { count: ok, method, left });
        if (failed.length) {
          this.showToast(`导入了 ${ok} 张，${failed.length} 张读不了（${failed.slice(0, 2).join('、')}），可以先转成 JPG 或 PNG`, 'warning');
        } else if (left) {
          this.showToast(`导入了 ${ok} 张，还差 ${left} 张`, 'success');
        } else {
          this.showToast(`${ok} 张本地图片都导入好了`, 'success');
        }
      },

      replaceLocalImageRef(md, key, id) {
        const same = (raw) => this.isLocalImageSrc(raw) && this.normLocalPath(raw) === key;
        md = md.replace(/(!\[[^\]]*\]\(\s*)(<[^>]+>|[^)\s]+)/g, (all, pre, raw) => {
          const r = raw.startsWith('<') ? raw.slice(1, -1) : raw;
          return same(r) ? pre + 'img://' + id : all;
        });
        md = md.replace(/(<img\b[^>]*?\bsrc\s*=\s*["'])([^"']+)(["'])/gi, (all, a, src, b) => (same(src) ? a + 'img://' + id + b : all));
        return md;
      }
    }
  };

  // ===================== 我的样式 =====================
  const MY_KEY = 'myStyles';
  const DRAFT = 'my-draft';
  const PRESET_ACCENTS = ['#3498db', '#d32f2f', '#0f7b6c', '#b8894e', '#6b4fbb', '#222222'];
  const LINE = { tight: 1.6, loose: 2.0 };

  function hexToRgb(hex) {
    let h = hex.replace('#', '');
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    const n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgbToHsl([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0;
    const l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h *= 60;
    }
    return [h, s, l];
  }
  const isAccentish = (rgb) => { const [, s, l] = rgbToHsl(rgb); return s > 0.35 && l > 0.18 && l < 0.82; };
  const hueDist = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

  // 样式里出现最多的「有颜色」的色值当主色；同色相（±28°）的其它饱和色一起换
  function detectAccent(styles) {
    const count = {};
    Object.values(styles).forEach((s) => {
      (String(s).match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g) || []).forEach((c) => {
        const k = c.toLowerCase();
        if (isAccentish(hexToRgb(k))) count[k] = (count[k] || 0) + 1;
      });
    });
    const top = Object.keys(count).sort((a, b) => count[b] - count[a])[0];
    return top || null;
  }

  function recolor(str, accentHex, newHex) {
    const [ah] = rgbToHsl(hexToRgb(accentHex));
    const [nr, ng, nb] = hexToRgb(newHex);
    str = str.replace(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g, (c) => {
      const rgb = hexToRgb(c);
      return isAccentish(rgb) && hueDist(rgbToHsl(rgb)[0], ah) <= 28 ? newHex : c;
    });
    str = str.replace(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(,\s*[\d.]+\s*)?\)/g, (all, r, g, b, a) => {
      const rgb = [+r, +g, +b];
      if (!isAccentish(rgb) || hueDist(rgbToHsl(rgb)[0], ah) > 28) return all;
      return a ? `rgba(${nr}, ${ng}, ${nb}${a})` : `rgb(${nr}, ${ng}, ${nb})`;
    });
    return str;
  }

  function buildStyles(cfg) {
    const base = STYLES[cfg.base];
    if (!base) return null;
    const out = {};
    const accent = cfg.accent ? detectAccent(base.styles) : null;
    Object.keys(base.styles).forEach((k) => {
      let s = base.styles[k];
      if (cfg.accent && accent) s = recolor(s, accent, cfg.accent);
      if (k === 'container' && cfg.bg === 'none') {
        s = s.replace(/background(-color|-image)?\s*:[^;]*;?/gi, '') + ' background-color: transparent !important; background-image: none !important;';
      }
      if (cfg.fontSize && ['container', 'p', 'li'].includes(k)) {
        s = /font-size\s*:/.test(s) ? s.replace(/font-size\s*:\s*[\d.]+px/gi, `font-size: ${cfg.fontSize}px`) : (k === 'container' ? s + ` font-size: ${cfg.fontSize}px;` : s);
      }
      if (cfg.lineHeight && LINE[cfg.lineHeight] && ['container', 'p', 'li'].includes(k)) {
        const v = LINE[cfg.lineHeight];
        s = /line-height\s*:/.test(s) ? s.replace(/line-height\s*:\s*[\d.]+/gi, `line-height: ${v}`) : s + ` line-height: ${v} !important;`;
      }
      out[k] = s;
    });
    // 没有可识别主色的样式（黑白系），主色就落在链接和二级标题的竖线/下划线上
    if (cfg.accent && !accent) {
      out.a = (out.a || '') + ` color: ${cfg.accent} !important; border-bottom-color: ${cfg.accent} !important;`;
      out.h2 = (out.h2 || '') + ` border-color: ${cfg.accent} !important;`;
    }
    return out;
  }

  window.EditorMyStyles = {
    data() {
      return {
        myStyles: [],   // [{ key, name, base, accent, bg, fontSize, lineHeight }]
        tuner: { open: false, base: '', editingKey: null, accent: null, bg: 'keep', fontSize: null, lineHeight: null, name: '', prevStyle: '' },
        tunerPresetAccents: PRESET_ACCENTS
      };
    },
    mounted() {
      // mixin 的 mounted 先于 app.js 自己的 mounted：先注册好我的样式，loadUserPreferences 才认得上次选中的它
      this.loadMyStyles();
      this._tunerKey = (e) => { if (e.key === 'Escape' && this.tuner.open) this.closeTuner(false); };
      document.addEventListener('keydown', this._tunerKey);
    },
    computed: {
      builtInStyleKeys() { return Object.keys(this.STYLES).filter(k => !this.STYLES[k].custom); },
      tunerBaseName() { const b = STYLES[this.tuner.base]; return b ? b.name : ''; },
      tunerOriginalAccent() { const b = STYLES[this.tuner.base]; return b ? detectAccent(b.styles) : null; },
      tunerSwatches() { const o = this.tunerOriginalAccent; return PRESET_ACCENTS.filter(c => !o || hueDist(rgbToHsl(hexToRgb(c))[0], rgbToHsl(hexToRgb(o))[0]) > 12); },
      tunerTargetName() {
        const cur = this.STYLES[this.currentStyle];
        if (cur && cur.custom && this.currentStyle !== DRAFT) return cur.name;
        return cur ? cur.name : '';
      }
    },
    methods: {
      loadMyStyles() {
        let list = [];
        try { list = JSON.parse(localStorage.getItem(MY_KEY) || '[]') || []; } catch (e) { list = []; }
        this.myStyles = list.filter(c => c && c.key && STYLES[c.base]);
        this.myStyles.forEach(c => this.registerMyStyle(c));
      },
      persistMyStyles() {
        try { localStorage.setItem(MY_KEY, JSON.stringify(this.myStyles)); } catch (e) {}
      },
      registerMyStyle(cfg) {
        const styles = buildStyles(cfg);
        if (styles) this.STYLES[cfg.key] = { name: cfg.name, styles, custom: true, base: cfg.base };
      },
      openTuner() {
        const cur = this.STYLES[this.currentStyle];
        const t = this.tuner;
        t.prevStyle = this.currentStyle;
        if (cur && cur.custom && this.currentStyle !== DRAFT) {
          const cfg = this.myStyles.find(c => c.key === this.currentStyle);
          Object.assign(t, { base: cfg.base, editingKey: cfg.key, accent: cfg.accent, bg: cfg.bg, fontSize: cfg.fontSize, lineHeight: cfg.lineHeight, name: cfg.name });
        } else {
          Object.assign(t, { base: this.currentStyle, editingKey: null, accent: null, bg: 'keep', fontSize: null, lineHeight: null, name: '我的·' + (cur ? cur.name.replace(/风格$/, '') : '样式') });
        }
        t.open = true;
        this.applyTunerDraft();
      },
      applyTunerDraft() {
        const t = this.tuner;
        const styles = buildStyles(t);
        if (!styles) return;
        this.STYLES[DRAFT] = { name: t.name || '调整中', styles, custom: true, base: t.base, draft: true };
        if (this.currentStyle === DRAFT) this.renderMarkdown();
        else this.currentStyle = DRAFT;
      },
      setTuner(field, value) {
        this.tuner[field] = value;
        this.applyTunerDraft();
      },
      resetTuner() {
        Object.assign(this.tuner, { accent: null, bg: 'keep', fontSize: null, lineHeight: null });
        this.applyTunerDraft();
      },
      closeTuner(save) {
        const t = this.tuner;
        if (!t.open) return;
        if (save) {
          const name = (t.name || '').trim() || '我的样式';
          const cfg = { key: t.editingKey || `my-${Date.now().toString(36)}`, name, base: t.base, accent: t.accent, bg: t.bg, fontSize: t.fontSize, lineHeight: t.lineHeight };
          const i = this.myStyles.findIndex(c => c.key === cfg.key);
          if (i >= 0) this.myStyles.splice(i, 1, cfg); else this.myStyles.unshift(cfg);
          this.persistMyStyles();
          this.registerMyStyle(cfg);
          t.open = false;
          this.currentStyle = cfg.key;
          delete this.STYLES[DRAFT];
          track('my_style_saved', { style: t.base, edited: t.editingKey ? 1 : 0 });
          this.showToast(`已存为「${name}」，排在样式栏最前面`, 'success');
        } else {
          t.open = false;
          this.currentStyle = this.STYLES[t.prevStyle] && t.prevStyle !== DRAFT ? t.prevStyle : (t.base || 'wechat-default');
          delete this.STYLES[DRAFT];
        }
      },
      deleteMyStyle() {
        const key = this.tuner.editingKey;
        if (!key) return;
        const base = this.tuner.base;
        this.myStyles = this.myStyles.filter(c => c.key !== key);
        this.persistMyStyles();
        this.tuner.open = false;
        delete this.STYLES[DRAFT];
        delete this.STYLES[key];
        this.starredStyles = (this.starredStyles || []).filter(k => k !== key);
        this.currentStyle = base || 'wechat-default';
        this.showToast('已删除这个样式', 'success');
      }
    }
  };
})();
