/* =========================================================
 * 条码工坊 — 完全离线的二维码 / 条码生成与识别工具
 * 依赖：qrcode 1.4.4、JsBarcode 3.11.6、@zxing/library 0.20.0
 * ========================================================= */
(function () {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  const HISTORY_KEY = 'barcode_studio_history_v1';
  const THEME_KEY = 'barcode_studio_theme';
  const MEMBER_KEY = 'barcode_studio_member_v1';

  let codeType = 'qr';          // 'qr' | 'barcode'
  let renderTimer = null;
  let lastRenderOk = false;
  let lastQRDataUrl = null;
  let lastBarSvg = null;
  let lastBwip = false;
  let batchMode = false;

  /* ---------------- 通用工具 ---------------- */
  function toast(msg, isError) {
    const el = $('#toast');
    el.textContent = msg;
    el.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.className = 'toast'; }, 2600);
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function safeFilename(str) {
    return (str || 'code').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 40) || 'code';
  }

  function fmtTime(ts) {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function byteLen(str) {
    return new TextEncoder().encode(str).length;
  }

  /* ---------------- 主题与网络状态 ---------------- */
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(THEME_KEY, theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#191c25' : '#4f46e5');
  }
  applyTheme(localStorage.getItem(THEME_KEY) ||
    (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));

  $('#themeBtn').addEventListener('click', () => {
    applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
  });

  function updateNetStatus() {
    const online = navigator.onLine;
    const chip = $('#netStatus');
    chip.classList.toggle('online', online);
    $('#netStatusText').textContent = online ? '在线 · 仍可离线使用' : '离线可用';
  }
  window.addEventListener('online', updateNetStatus);
  window.addEventListener('offline', updateNetStatus);
  updateNetStatus();

  /* ---------------- 标签切换 ---------------- */
  $$('.tab').forEach((tab) => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  });
  function switchTab(name) {
    $$('.tab').forEach((t) => {
      const active = t.dataset.tab === name;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $$('.panel-page').forEach((p) => p.classList.toggle('active', p.id === 'page-' + name));
    if (name === 'scan') setTimeout(resizeScanCanvas, 60);
  }

  /* 直接启动：URL 带 #generate 或 ?direct=1 时强制进入生成页 */
  if (location.hash === '#generate' || new URLSearchParams(location.search).get('direct') === '1') {
    switchTab('generate');
  }

  $$('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      codeType = btn.dataset.type;
      $$('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      const isQR = codeType === 'qr';
      $('#qrContentField').hidden = !isQR;
      $('#barContentField').hidden = isQR;
      $('#barFormatField').hidden = isQR;
      $('#qrSizeField').hidden = !isQR;
      $('#qrEclField').hidden = !isQR;
      $('#qrMarginField').hidden = !isQR;
      $('#barSizeFields').hidden = isQR;
      scheduleRender();
    });
  });

  /* ---------------- 单张 / 批量模式 ---------------- */
  $$('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      batchMode = btn.dataset.mode === 'batch';
      $$('.mode-btn').forEach((b) => b.classList.toggle('active', b === btn));
      $('#singleWorkGrid').hidden = batchMode;
      $('#batchPanel').hidden = !batchMode;
      if (batchMode) scheduleBatchPreview();
    });
  });
  $('#qrKind').addEventListener('change', () => {
    scheduleRender();
    if (batchMode) scheduleBatchPreview();
  });

  /* ---------------- 条码校验与校验位 ---------------- */
  function mod10(digits) {
    let sum = 0;
    let weight = 3;
    for (let i = digits.length - 1; i >= 0; i--) {
      sum += parseInt(digits[i], 10) * weight;
      weight = 4 - weight;
    }
    return (10 - (sum % 10)) % 10;
  }

  function normalizeBarcode(format, raw) {
    const text = (raw || '').trim();
    const err = (msg) => ({ ok: false, msg });
    if (!text) return err('请输入条码数据');

    switch (format) {
      case 'EAN13':
      case 'EAN8':
      case 'UPC': {
        if (!/^\d+$/.test(text)) return err(`${format} 只允许数字`);
        const need = format === 'EAN13' ? 13 : format === 'EAN8' ? 8 : 12;
        let v = text;
        if (v.length === need - 1) v += mod10(v);
        if (v.length !== need) return err(`${format} 需要 ${need - 1} 或 ${need} 位数字（当前 ${v.length} 位）`);
        const check = mod10(v.slice(0, -1));
        if (parseInt(v.slice(-1), 10) !== check) return err(`校验位不正确，应为 ${check}。可直接输入前 ${need - 1} 位自动补全`);
        return { ok: true, value: v };
      }
      case 'ITF': {
        if (!/^\d+$/.test(text)) return err('ITF 只允许数字');
        if (text.length % 2 !== 0) return err('ITF 要求偶数位数字（常用 14 位）');
        return { ok: true, value: text };
      }
      case 'CODE39': {
        const v = text.toUpperCase();
        if (!/^[0-9A-Z\-. $/+%*]+$/.test(v)) return err('CODE39 仅支持数字、大写字母及部分符号');
        return { ok: true, value: v };
      }
      case 'CODE93':
      case 'CODE128':
      case 'CODABAR':
        return { ok: true, value: text };
      default:
        return { ok: true, value: text };
    }
  }

  /* ---------------- 扩展码制（bwip-js）---------------- */
  const BWIP_FORMATS = {
    DM: 'datamatrix', AZTEC: 'azteccode', PDF417: 'pdf417',
    UPCE: 'upce', ISBN: 'isbn', ISSN: 'issn', MSI: 'msi', PLESSEY: 'plessey',
    CODE93: 'code93', CODE11: 'code11', TELEPEN: 'telepen', PHARMACODE: 'pharmacode',
    DATABAROMNI: 'databaromni', DATABARLIMITED: 'databarlimited', DATABAREXPANDED: 'databarexpanded'
  };

  function normalizeBwipInput(key, raw) {
    let v = (raw || '').trim();
    if (!v) return { ok: false, msg: '请输入内容' };
    if (key === 'ISBN') {
      const d = v.replace(/[^0-9Xx]/g, '');
      if (d.length === 13) v = `${d.slice(0,3)}-${d[3]}-${d.slice(4,9)}-${d.slice(9,12)}-${d[12]}`;
      else if (d.length === 10) v = `${d[0]}-${d.slice(1,6)}-${d.slice(6,9)}-${d[9]}`;
      else return { ok: false, msg: 'ISBN 需要 10 或 13 位数字' };
    } else if (key === 'ISSN') {
      const d = v.replace(/\D/g, '');
      if (d.length !== 8) return { ok: false, msg: 'ISSN 需要 8 位数字' };
      v = `${d.slice(0,4)}-${d.slice(4)}`;
    } else if (key === 'UPCE') {
      if (!/^\d{6,8}$/.test(v)) return { ok: false, msg: 'UPC-E 需要 6～8 位数字' };
    } else if (key === 'MSI' || key === 'PLESSEY' || key === 'CODE11' || key === 'PHARMACODE') {
      if (!/^[\d-]+$/.test(v)) return { ok: false, msg: `${key} 仅支持数字` };
    } else if (key.indexOf('DATABAR') === 0) {
      const d = v.replace(/\D/g, '');
      if (d.length !== 13 && d.length !== 14) return { ok: false, msg: 'GS1 DataBar 需要 13 或 14 位数字' };
      const gtin = d.length === 13 ? d + mod10(d) : d;
      v = `(01)${gtin}`;
    }
    return { ok: true, value: v };
  }

  function svgWithSize(svg, opts) {
    const m = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
    if (m && !/<svg[^>]*\swidth=/.test(svg)) {
      svg = svg.replace('<svg ', `<svg width="${Math.ceil(Number(m[1]))}" height="${Math.ceil(Number(m[2]))}" `);
    }
    svg = svg.replace(/#000000/gi, opts.dark);
    if (opts.light === '#ffffff00') svg = svg.replace(/<rect[^>]*\/?>/gi, '');
    return svg;
  }

  function makeBwipSvg(bcid, text, opts, is2D) {
    const settings = {
      bcid,
      text,
      scale: is2D ? Math.max(2, Math.round(opts.size / 42)) : Math.max(1, opts.barWidth),
      backgroundcolor: opts.light === '#ffffff00' ? undefined : opts.light,
      padding: is2D ? opts.margin : Math.max(4, opts.margin * 3)
    };
    if (is2D) {
      if (bcid === 'pdf417') settings.rows = 0;
      if (bcid === 'azteccode') settings.ecc = 33;
    } else {
      settings.height = Math.max(12, Math.round(opts.barHeight / Math.max(1, opts.barWidth)));
      settings.includetext = false;
    }
    let svg = svgWithSize(bwipjs.toSVG(settings), opts);
    if (opts.displayValue) svg = appendSvgLabel(svg, text, opts.fontJs, opts.fontSize, opts.dark);
    return svg;
  }

  function appendSvgLabel(svg, textValue, font, size, color) {
    const m = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
    const root = svg.match(/<svg([^>]*)>/);
    if (!m || !root) return svg;
    const w = Number(m[1]), h = Number(m[2]);
    const attrs = root[1];
    const wm = attrs.match(/\bwidth="([\d.]+)"/);
    const pxW = wm ? Number(wm[1]) : w;
    const scale = (pxW / w) || 1;      // qrcode 的 viewBox 用模块数，width 用像素
    const fs = Number(size) || 18;
    const labelH = fs + 14;            // 期望的标签高度（像素）
    const nh = h + labelH / scale;
    const newPxH = Math.ceil(pxW * nh / w);
    let na = attrs.replace(/viewBox="[^"]*"/, `viewBox="0 0 ${w} ${nh}"`);
    if (/\bheight="[^"]*"/.test(na)) na = na.replace(/\bheight="[^"]*"/, `height="${newPxH}"`);
    else na += ` height="${newPxH}"`;
    svg = svg.replace(root[0], '<svg' + na + '>');
    const safe = String(textValue).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
    const label = `<text x="${w / 2}" y="${h + (fs + 4) / scale}" text-anchor="middle" font-family="${font}" font-size="${fs / scale}" fill="${color}">${safe}</text>`;
    return svg.replace('</svg>', label + '</svg>');
  }

  // 给二维码 canvas 追加文字标签（字体/字号可调），返回新 canvas
  function drawQrLabel(tmp, text, opts) {
    if (!opts.displayValue) return tmp;
    const fs = opts.fontSize || 18;
    const c = document.createElement('canvas');
    c.width = tmp.width;
    c.height = tmp.height + fs + 16;
    const ctx = c.getContext('2d');
    if (opts.light !== '#ffffff00') {
      ctx.fillStyle = opts.light;
      ctx.fillRect(0, 0, c.width, c.height);
    }
    ctx.drawImage(tmp, 0, 0);
    ctx.fillStyle = opts.dark;
    ctx.font = `${fs}px ${opts.fontJs}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    let label = String(text).replace(/[\r\n]+/g, ' ');
    if (label.length > 160) label = label.slice(0, 160);
    const maxW = c.width - 8;
    if (ctx.measureText(label).width > maxW) {
      while (label.length > 1 && ctx.measureText(label + '…').width > maxW) label = label.slice(0, -1);
      label += '…';
    }
    ctx.fillText(label, c.width / 2, tmp.height + 6);
    return c;
  }

  function applySvgPreview(svgString) {
    const parsed = new DOMParser().parseFromString(svgString, 'image/svg+xml');
    const src = parsed.documentElement;
    const target = $('#barSvg');
    while (target.firstChild) target.removeChild(target.firstChild);
    Array.from(src.attributes).forEach((a) => target.setAttribute(a.name, a.value));
    Array.from(src.childNodes).forEach((n) => target.appendChild(document.importNode(n, true)));
    target.style.display = 'block';
    $('#qrCanvas').style.display = 'none';
    lastBarSvg = new XMLSerializer().serializeToString(target);
  }

  function svgToCanvasPromise(svgString) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' }));
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        const scale = Math.min(3, 2600 / Math.max(img.width || 600, 1));
        c.width = Math.round((img.width || 600) * scale);
        c.height = Math.round((img.height || 200) * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('SVG 转图片失败')); };
      img.src = url;
    });
  }

  /* ---------------- 生成：二维码 ---------------- */
  function currentOpts() {
    const fg = $('#fgColor').value;
    const bg = $('#bgColor').value;
    const transparent = $('#transparentBg').checked;
    return {
      size: parseInt($('#qrSize').value, 10),
      ecl: $('#qrEcl').value,
      margin: parseInt($('#qrMargin').value, 10),
      dark: fg,
      light: transparent ? '#ffffff00' : bg,
      barWidth: parseFloat($('#barWidth').value),
      barHeight: parseInt($('#barHeight').value, 10),
      displayValue: $('#showValue').checked,
      fontSize: parseInt($('#fontSize').value, 10),
      fontJs: $('#fontFamily').value,
      fontBwip: ''
    };
  }

  function renderQR() {
    return new Promise((resolve) => {
      const text = $('#qrText').value;
      const opts = currentOpts();
      if (!text.trim()) {
        setPreviewEmpty('等待输入二维码内容');
        return resolve(false);
      }
      hidePreviewEmpty();
      const kind = $('#qrKind').value;
      if (kind !== 'QR') {
        try {
          const o = currentOpts();
          applySvgPreview(makeBwipSvg(BWIP_FORMATS[kind], text, o, true));
          lastBwip = true;
          hideGenError();
          $('#previewInfo').textContent = `${kind} · ${byteLen(text)} 字节 · 矢量预览`;
          resolve(true);
        } catch (e) {
          showGenError('生成失败：' + e.message);
          resolve(false);
        }
        return;
      }
      lastBwip = false;
      const canvas = $('#qrCanvas');
      const tmp = document.createElement('canvas');
      QRCode.toCanvas(tmp, text, {
        width: opts.size,
        margin: opts.margin,
        errorCorrectionLevel: opts.ecl,
        color: { dark: opts.dark, light: opts.light }
      }, (err) => {
        if (err) {
          showGenError('二维码生成失败：' + err.message);
          return resolve(false);
        }
        const out = drawQrLabel(tmp, text, opts);
        canvas.width = out.width;
        canvas.height = out.height;
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(out, 0, 0);
        hideGenError();
        $('#barSvg').style.display = 'none';
        canvas.style.display = 'block';
        lastQRDataUrl = canvas.toDataURL('image/png');
        const bytes = byteLen(text);
        $('#previewInfo').textContent = `${canvas.width} × ${canvas.height} px · ${bytes} 字节 · 容错 ${opts.ecl}${opts.displayValue ? ' · 含文字标签' : ''}`;
        $('#qrByteHint').textContent = bytes > 1200 ? '内容较长，建议降低容错级别或增大尺寸' : '';
        resolve(true);
      });
    });
  }

  function renderBarcode() {
    return new Promise((resolve) => {
      const format = $('#barFormat').value;
      if (!$('#barText').value.trim()) {
        $('#barValidHint').textContent = '';
        setPreviewEmpty('等待输入条码内容');
        return resolve(false);
      }
      hidePreviewEmpty();
      if (BWIP_FORMATS[format]) {
        const chk = normalizeBwipInput(format, $('#barText').value);
        if (!chk.ok) {
          showGenError(chk.msg);
          $('#barValidHint').textContent = chk.msg;
          return resolve(false);
        }
        $('#barValidHint').textContent = chk.value !== $('#barText').value.trim() ? '数据已自动规范化' : '数据有效';
        try {
          applySvgPreview(makeBwipSvg(BWIP_FORMATS[format], chk.value, currentOpts(), false));
          lastBwip = true;
          hideGenError();
          $('#previewInfo').textContent = `${format} · ${chk.value.length} 字符 · 矢量预览`;
          resolve(true);
        } catch (e) {
          showGenError('生成失败：' + e.message);
          resolve(false);
        }
        return;
      }
      lastBwip = false;
      const check = normalizeBarcode(format, $('#barText').value);
      if (!check.ok) {
        showGenError(check.msg);
        $('#barValidHint').textContent = check.msg;
        return resolve(false);
      }
      $('#barValidHint').textContent = '数据有效' + (check.value !== $('#barText').value.trim() ? '（已自动补全校验位）' : '');
      const opts = currentOpts();
      const svg = $('#barSvg');
      try {
        JsBarcode(svg, check.value, {
          format,
          width: opts.barWidth,
          height: opts.barHeight,
          displayValue: opts.displayValue,
          fontSize: opts.fontSize,
          font: opts.fontJs,
          lineColor: opts.dark,
          background: opts.light === '#ffffff00' ? 'transparent' : opts.light,
          margin: 10
        });
        svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        svg.style.display = 'block';
        $('#qrCanvas').style.display = 'none';
        hideGenError();
        lastBarSvg = new XMLSerializer().serializeToString(svg);
        const vb = (svg.getAttribute('viewBox') || '').split(' ').map(Number);
        $('#previewInfo').textContent = `${format} · ${check.value.length} 字符 · ${vb[2] || '?'} × ${vb[3] || '?'} px`;
        resolve(true);
      } catch (e) {
        showGenError('条码生成失败：' + e.message);
        resolve(false);
      }
    });
  }

  function showGenError(msg) { const el = $('#genError'); el.textContent = msg; el.hidden = false; }
  function hideGenError() { $('#genError').hidden = true; }

  // 内容为空时保持空白预览，不生成任何码图、不显示报错
  function setPreviewEmpty(msg) {
    hideGenError();
    const empty = $('#previewEmpty');
    if (empty) empty.hidden = false;
    const c = $('#qrCanvas');
    c.width = c.width;
    c.style.display = 'none';
    const svg = $('#barSvg');
    svg.style.display = 'none';
    svg.innerHTML = '';
    lastQRDataUrl = null;
    lastBarSvg = null;
    $('#previewInfo').textContent = msg || '等待输入内容';
  }
  function hidePreviewEmpty() {
    const empty = $('#previewEmpty');
    if (empty) empty.hidden = true;
  }

  function scheduleRender() {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(async () => {
      lastRenderOk = codeType === 'qr' ? await renderQR() : await renderBarcode();
      updateHistoryBadge();
    }, 160);
  }

  // 输入绑定
  ['#qrText', '#qrEcl', '#qrSize', '#qrMargin', '#fgColor', '#bgColor', '#transparentBg', '#fontFamily', '#fontSize', '#showValue'].forEach((s) => $(s).addEventListener('input', scheduleRender));
  ['#barText', '#barFormat', '#barWidth', '#barHeight', '#showValue', '#fgColor', '#bgColor', '#transparentBg', '#fontFamily', '#fontSize'].forEach((s) => $(s).addEventListener(s === '#barFormat' ? 'change' : 'input', scheduleRender));

  $('#qrSize').addEventListener('input', () => $('#qrSizeVal').textContent = $('#qrSize').value + ' px');
  $('#qrMargin').addEventListener('input', () => $('#qrMarginVal').textContent = $('#qrMargin').value);
  $('#barWidth').addEventListener('input', () => $('#barWidthVal').textContent = $('#barWidth').value + ' px');
  $('#barHeight').addEventListener('input', () => $('#barHeightVal').textContent = $('#barHeight').value + ' px');
  $('#fontSize').addEventListener('input', () => {
    $('#fontSizeVal').textContent = $('#fontSize').value + ' px';
    if (batchMode) scheduleBatchPreview();
  });
  $('#fontFamily').addEventListener('change', () => { if (batchMode) scheduleBatchPreview(); });
  $('#showValue').addEventListener('change', () => { if (batchMode) scheduleBatchPreview(); });
  $('#fgColor').addEventListener('input', () => $('#fgColorHex').textContent = $('#fgColor').value.toUpperCase());
  $('#bgColor').addEventListener('input', () => $('#bgColorHex').textContent = $('#bgColor').value.toUpperCase());
  $('#qrText').addEventListener('input', () => {
    const v = $('#qrText').value;
    $('#qrCharCount').textContent = v.length + ' 字符';
  });

  /* ---------------- 生成：导出 ---------------- */
  function getPreviewCanvas() {
    if (codeType === 'qr') return $('#qrCanvas');
    return null; // 条码走 SVG 转换
  }

  function barcodeSvgToCanvas(cb) {
    if (!lastBarSvg) return cb(null);
    const img = new Image();
    const url = URL.createObjectURL(new Blob([lastBarSvg], { type: 'image/svg+xml;charset=utf-8' }));
    img.onload = () => {
      const c = document.createElement('canvas');
      const scale = Math.min(3, 2400 / Math.max(img.width || 600, 1));
      c.width = Math.round((img.width || 600) * scale);
      c.height = Math.round((img.height || 200) * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      cb(c);
    };
    img.onerror = () => { URL.revokeObjectURL(url); cb(null); };
    img.src = url;
  }

  function withCanvas(cb) {
    if (codeType === 'qr' && !lastBwip) {
      const c = getPreviewCanvas();
      if (c && lastQRDataUrl) cb(c); else toast('请先生成二维码', true);
    } else {
      barcodeSvgToCanvas((c) => c ? cb(c) : toast('请先生成条码', true));
    }
  }

  $('#downloadPngBtn').addEventListener('click', () => {
    if (!lastRenderOk) return toast('当前内容无法生成，请检查输入', true);
    withCanvas((canvas) => {
      canvas.toBlob((blob) => {
        if (!blob) return toast('导出失败', true);
        const label = codeType === 'qr' ? $('#qrText').value : $('#barText').value;
        downloadBlob(blob, `${codeType}_${safeFilename(label)}.png`);
        toast('PNG 已下载');
      }, 'image/png');
    });
  });

  $('#downloadSvgBtn').addEventListener('click', () => {
    if (!lastRenderOk) return toast('当前内容无法生成，请检查输入', true);
    let svgText;
    if (codeType === 'qr' && !lastBwip) {
      const text = $('#qrText').value;
      const o = currentOpts();
      QRCode.toString(text, {
        type: 'svg', width: o.size, margin: o.margin, errorCorrectionLevel: o.ecl,
        color: { dark: o.dark, light: o.light }
      }, (err, str) => {
        if (err) return toast('SVG 导出失败：' + err.message, true);
        if (o.displayValue) str = appendSvgLabel(str, text, o.fontJs, o.fontSize, o.dark);
        downloadBlob(new Blob([str], { type: 'image/svg+xml;charset=utf-8' }), `qr_${safeFilename(text)}.svg`);
        toast('SVG 已下载（矢量，可无损放大）');
      });
      return;
    }
    if (!lastBarSvg) return toast('请先生成条码', true);
    svgText = lastBarSvg;
    downloadBlob(new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' }), `barcode_${safeFilename($('#barText').value)}.svg`);
    toast('SVG 已下载（矢量，可无损放大）');
  });

  $('#copyBtn').addEventListener('click', async () => {
    if (!lastRenderOk) return toast('当前内容无法生成，请检查输入', true);
    withCanvas(async (canvas) => {
      try {
        if (!navigator.clipboard || !window.ClipboardItem) throw new Error('unsupported');
        const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        toast('图片已复制到剪贴板');
      } catch (e) {
        toast('当前浏览器不支持复制图片，请使用下载 PNG', true);
      }
    });
  });

  /* ---------------- 历史记录 ---------------- */
  function readHistory() {
    try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); }
    catch (e) { return []; }
  }
  function writeHistory(list) {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
    } catch (e) {
      toast('本地存储空间不足，历史未保存', true);
    }
    renderHistory();
  }
  function makeThumb() {
    const c = document.createElement('canvas');
    c.width = 120; c.height = 120;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 120, 120);
    if (codeType === 'qr' && !lastBwip) {
      ctx.drawImage($('#qrCanvas'), 0, 0, 120, 120);
    } else {
      const vb = ($('#barSvg').getAttribute('viewBox') || '0 0 600 200').split(' ').map(Number);
      const ratio = Math.min(120 / vb[2], 120 / vb[3]);
      const w = vb[2] * ratio, h = vb[3] * ratio;
      ctx.drawImage($('#barSvg'), 0, 0, w, h, (120 - w) / 2, (120 - h) / 2, w, h);
    }
    return c.toDataURL('image/png');
  }

  $('#saveHistoryBtn').addEventListener('click', () => {
    if (!lastRenderOk) return toast('当前内容无法生成，请检查输入', true);
    const list = readHistory();
    const text = codeType === 'qr' ? $('#qrText').value : $('#barText').value;
    list.unshift({
      id: Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      type: codeType,
      format: codeType === 'barcode' ? $('#barFormat').value : 'QR',
      text,
      opts: currentOpts(),
      thumb: makeThumb(),
      time: Date.now()
    });
    writeHistory(list.slice(0, 100));
    toast('已存入历史记录');
  });

  function renderHistory() {
    const list = readHistory();
    const box = $('#historyList');
    if (!list.length) {
      box.innerHTML = '<div class="empty-state">还没有记录，去生成一个二维码吧</div>';
    } else {
      box.innerHTML = list.map((r) => `
        <div class="history-item" data-id="${escapeHtml(r.id)}">
          ${r.thumb ? `<img class="history-thumb" src="${r.thumb}" alt="缩略图">` : '<div class="history-thumb" style="display:grid;place-items:center;color:#9ca3af;font-size:22px">⌗</div>'}
          <div class="history-body">
            <div class="htype">${r.type === 'qr' ? '二维码 QR' : r.type === 'scan' ? '扫描 · ' + escapeHtml(r.format) : '条码 ' + escapeHtml(r.format)}</div>
            <div class="hvalue" title="${escapeHtml(r.text)}">${escapeHtml(r.text)}</div>
            <div class="htime">${fmtTime(r.time)}</div>
          </div>
          <div class="history-actions">
            ${r.type !== 'scan' ? '<button class="icon-action restore" title="载入到生成器">↺</button><button class="icon-action dl" title="下载 PNG">↓</button>' : ''}
            <button class="icon-action del" title="删除">×</button>
          </div>
        </div>`).join('');
    }
    updateHistoryBadge();
  }

  function updateHistoryBadge() {
    const n = readHistory().length;
    const b = $('#historyBadge');
    b.textContent = n > 99 ? '99+' : n;
    b.hidden = n === 0;
  }

  $('#historyList').addEventListener('click', (e) => {
    const item = e.target.closest('.history-item');
    if (!item) return;
    const id = item.dataset.id;
    const list = readHistory();
    const rec = list.find((r) => r.id === id);
    if (!rec) return;
    if (e.target.closest('.del')) {
      writeHistory(list.filter((r) => r.id !== id));
      toast('记录已删除');
    } else if (e.target.closest('.dl')) {
      const a = document.createElement('a');
      a.href = rec.thumb;
      a.download = `${rec.type}_${safeFilename(rec.text)}.png`;
      a.click();
      toast('已下载缩略图');
    } else if (e.target.closest('.restore') || e.target.closest('.history-body')) {
      $$('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.type === rec.type));
      codeType = rec.type;
      const isQR = rec.type === 'qr';
      $('#qrContentField').hidden = !isQR;
      $('#barContentField').hidden = isQR;
      $('#barFormatField').hidden = isQR;
      $('#qrSizeField').hidden = !isQR;
      $('#qrEclField').hidden = !isQR;
      $('#qrMarginField').hidden = !isQR;
      $('#barSizeFields').hidden = isQR;
      if (isQR) $('#qrText').value = rec.text;
      else { $('#barText').value = rec.text; $('#barFormat').value = rec.format; }
      if (rec.opts) {
        $('#fgColor').value = rec.opts.dark || '#111827';
        $('#bgColor').value = rec.opts.light && rec.opts.light.length === 7 ? rec.opts.light : '#ffffff';
        $('#fgColorHex').textContent = $('#fgColor').value.toUpperCase();
        $('#bgColorHex').textContent = $('#bgColor').value.toUpperCase();
      }
      switchTab('generate');
      scheduleRender();
      toast('已载入生成器');
    }
  });

  $('#clearHistoryBtn').addEventListener('click', () => {
    if (!readHistory().length) return toast('历史已经是空的');
    if (confirm('确定清空全部历史记录吗？此操作不可撤销。')) {
      writeHistory([]);
      toast('历史已清空');
    }
  });

  /* =========================================================
   * 扫码识别
   * ========================================================= */
  let nativeDetector = null;
  const FORMAT_NAMES = {
    0: 'AZTEC', 1: 'CODABAR', 2: 'CODE_39', 3: 'CODE_93', 4: 'CODE_128', 5: 'DATA_MATRIX',
    6: 'EAN_8', 7: 'EAN_13', 8: 'ITF', 9: 'MAXICODE', 10: 'PDF_417', 11: 'QR_CODE',
    12: 'RSS_14', 13: 'RSS_EXPANDED', 14: 'UPC_A', 15: 'UPC_E', 16: 'UPC_EAN_EXTENSION'
  };
  // ZXing 在多格式同时指定时会解码失败，因此逐个格式尝试
  const BARCODE_FORMATS = [
    ZXing.BarcodeFormat.CODE_128, ZXing.BarcodeFormat.EAN_13, ZXing.BarcodeFormat.EAN_8,
    ZXing.BarcodeFormat.UPC_A, ZXing.BarcodeFormat.UPC_E, ZXing.BarcodeFormat.CODE_39,
    ZXing.BarcodeFormat.CODE_93, ZXing.BarcodeFormat.ITF, ZXing.BarcodeFormat.CODABAR,
    ZXing.BarcodeFormat.RSS_14, ZXing.BarcodeFormat.RSS_EXPANDED,
    ZXing.BarcodeFormat.DATA_MATRIX, ZXing.BarcodeFormat.AZTEC, ZXing.BarcodeFormat.PDF_417
  ];
  let zxingFmtIndex = 0;

  async function initDetector() {
    if ('BarcodeDetector' in window) {
      try {
        const supported = await BarcodeDetector.getSupportedFormats();
        if (supported && supported.length) {
          nativeDetector = new BarcodeDetector({ formats: supported });
          $('#engineTag').textContent = '系统原生引擎 · ' + supported.length + ' 种格式';
          return;
        }
      } catch (e) { /* 回退到 ZXing */ }
    }
    $('#engineTag').textContent = 'QR + ZXing 引擎 · 全格式';
  }

  let dedicatedFrame = 0;
  async function decodeDedicated(dataUrl) {
    const readers = [
      ['AZTEC', 'BrowserAztecCodeReader'],
      ['DATA_MATRIX', 'BrowserDatamatrixCodeReader'],
      ['PDF_417', 'BrowserPDF417Reader']
    ];
    for (const [fmt, name] of readers) {
      const Reader = ZXing[name];
      if (!Reader) continue;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const img = new Image();
          img.src = dataUrl;
          await img.decode();
          const res = await new Reader().decodeFromImageElement(img);
          if (res) return [{ text: res.getText(), format: fmt, engine: 'ZXing' }];
        } catch (e) { /* 重试 / 下一种格式 */ }
      }
    }
    return [];
  }

  async function decodeCanvas(canvas, forceZxing, sourceImage) {
    const w = canvas.width, h = canvas.height;
    if (!w || !h) return [];

    // 1) 系统原生 BarcodeDetector（安卓 Chrome 支持最好）
    if (nativeDetector && !forceZxing) {
      try {
        const items = await nativeDetector.detect(canvas);
        return items.map((it) => ({
          text: it.rawValue, format: it.format || 'UNKNOWN', engine: '系统原生'
        }));
      } catch (e) { /* 回退 */ }
    }

    let rgba;
    try {
      rgba = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
    } catch (e) {
      return [];
    }

    // 2) jsQR —— 二维码
    try {
      const qr = jsQR(rgba, w, h, { inversionAttempts: 'attemptBoth' });
      if (qr && qr.data) return [{ text: qr.data, format: 'QR_CODE', engine: 'QR 引擎' }];
    } catch (e) { /* 继续回退 */ }

    // 3) 专用读取器 —— Data Matrix / Aztec / PDF417（须在其他 ZXing 尝试之前，避免状态干扰）
    dedicatedFrame++;
    if (forceZxing || dedicatedFrame % 3 === 0) {
      try {
        const found = await decodeDedicated(canvas.toDataURL('image/png'));
        if (found.length) return found;
      } catch (e) { /* 忽略 */ }
    }

    // 4) ZXing —— 一维条码：Canvas 的 RGBA 字节需转成打包 ARGB
    try {
      const argb = new Uint32Array(rgba.buffer.slice(0));
      for (let i = 0; i < argb.length; i++) {
        const v = argb[i];
        argb[i] = (v & 0xff00ff00) | ((v & 0xff) << 16) | ((v >>> 16) & 0xff);
      }
      const formats = forceZxing
        ? BARCODE_FORMATS
        : [BARCODE_FORMATS[zxingFmtIndex++ % BARCODE_FORMATS.length]];
      for (const fmt of formats) {
        try {
          const source = new ZXing.RGBLuminanceSource(argb, w, h);
          const bitmap = new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(source));
          const hints = new Map();
          hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, [fmt]);
          const res = new ZXing.BrowserMultiFormatReader(hints).decodeBitmap(bitmap);
          return [{
            text: res.getText(),
            format: FORMAT_NAMES[res.getBarcodeFormat()] || 'BARCODE',
            engine: 'ZXing'
          }];
        } catch (e) { /* 下一种格式 */ }
      }
    } catch (e) { /* 忽略 */ }

    return [];
  }

  function resizeScanCanvas() {
    const v = $('#cameraVideo');
    const c = $('#cameraCanvas');
    if (!v.videoWidth) return;
    const maxSide = 1100;
    const scale = Math.min(1, maxSide / Math.max(v.videoWidth, v.videoHeight));
    c.width = Math.round(v.videoWidth * scale);
    c.height = Math.round(v.videoHeight * scale);
  }

  /* 摄像头 */
  let cameraStream = null;
  let scanning = false;
  let facingMode = 'environment';
  let scanLoopId = null;
  const lastSeen = new Map();

  async function startCamera() {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('当前环境不支持摄像头（请通过 localhost 或 HTTPS 打开）');
      }
      cameraStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false
      });
      const video = $('#cameraVideo');
      video.srcObject = cameraStream;
      await video.play();
      resizeScanCanvas();
      $('#cameraStage').classList.add('live');
      $('#cameraPlaceholder').style.display = 'none';
      $('#startCameraBtn').hidden = true;
      $('#stopCameraBtn').hidden = false;
      $('#switchCameraBtn').hidden = false;
      scanning = true;
      lastSeen.clear();
      scanLoop();
      toast('摄像头已开启，请将码对准取景框');
    } catch (e) {
      toast('无法开启摄像头：' + (e.message || e.name), true);
    }
  }

  function stopCamera() {
    scanning = false;
    clearTimeout(scanLoopId);
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      cameraStream = null;
    }
    const video = $('#cameraVideo');
    video.srcObject = null;
    $('#cameraStage').classList.remove('live');
    $('#cameraPlaceholder').style.display = 'grid';
    $('#startCameraBtn').hidden = false;
    $('#stopCameraBtn').hidden = true;
    $('#switchCameraBtn').hidden = true;
  }

  async function switchCamera() {
    facingMode = facingMode === 'environment' ? 'user' : 'environment';
    stopCamera();
    await startCamera();
  }

  function scanLoop() {
    if (!scanning) return;
    const video = $('#cameraVideo');
    if (video.readyState >= 2 && video.videoWidth) {
      const c = $('#cameraCanvas');
      if (!c.width || !c.height) resizeScanCanvas();
      try {
        c.getContext('2d', { willReadFrequently: true }).drawImage(video, 0, 0, c.width, c.height);
        decodeCanvas(c).then((items) => {
          if (items.length) {
            const now = Date.now();
            items.forEach((it) => {
              if (now - (lastSeen.get(it.text) || 0) > 3000) {
                lastSeen.set(it.text, now);
                addResult(it, true);
              }
            });
          }
        });
      } catch (e) { /* 忽略单帧错误 */ }
    }
    scanLoopId = setTimeout(scanLoop, 230);
  }

  $('#startCameraBtn').addEventListener('click', startCamera);
  $('#stopCameraBtn').addEventListener('click', stopCamera);
  $('#switchCameraBtn').addEventListener('click', switchCamera);

  /* 图片识别 */
  function handleImageFile(file) {
    if (!file || !file.type.startsWith('image/')) return toast('请选择图片文件', true);
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const c = document.createElement('canvas');
      const maxSide = 1800;
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      decodeCanvas(c, true, img).then((items) => {
        if (items.length) {
          items.forEach((it) => addResult(it, true));
          toast(`识别成功，共 ${items.length} 个码`);
        } else {
          toast('未在图片中识别到二维码或条码，请尝试更清晰的图片', true);
        }
      });
    };
    img.onerror = () => { URL.revokeObjectURL(url); toast('图片读取失败', true); };
    img.src = url;
  }

  $('#imageInput').addEventListener('change', (e) => {
    if (e.target.files[0]) handleImageFile(e.target.files[0]);
    e.target.value = '';
  });
  const fileDrop = $('#fileDrop');
  fileDrop.addEventListener('click', () => $('#imageInput').click());
  ['dragenter', 'dragover'].forEach((ev) => fileDrop.addEventListener(ev, (e) => { e.preventDefault(); fileDrop.classList.add('dragover'); }));
  ['dragleave', 'drop'].forEach((ev) => fileDrop.addEventListener(ev, (e) => { e.preventDefault(); fileDrop.classList.remove('dragover'); }));
  fileDrop.addEventListener('drop', (e) => {
    if (e.dataTransfer.files[0]) handleImageFile(e.dataTransfer.files[0]);
  });

  let beepCtx = null;
  function playBeep() {
    if (!$('#soundToggle').checked) return;
    try {
      beepCtx = beepCtx || new (window.AudioContext || window.webkitAudioContext)();
      const osc = beepCtx.createOscillator();
      const gain = beepCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, beepCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.22, beepCtx.currentTime + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, beepCtx.currentTime + 0.16);
      osc.connect(gain); gain.connect(beepCtx.destination);
      osc.start(); osc.stop(beepCtx.currentTime + 0.17);
    } catch (e) { /* 静默 */ }
  }

  const scanResults = [];
  function addResult(item, notify) {
    scanResults.unshift({ text: item.text, format: item.format, engine: item.engine, time: Date.now() });
    if (scanResults.length > 50) scanResults.pop();
    renderResults();
    if (notify) {
      playBeep();
      if (navigator.vibrate) navigator.vibrate(90);
      const flash = $('#beepFlash');
      flash.classList.add('on');
      setTimeout(() => flash.classList.remove('on'), 130);
    }
  }

  function renderResults() {
    const box = $('#resultList');
    if (!scanResults.length) {
      box.innerHTML = '<div class="empty-state" id="scanEmpty">暂无识别结果</div>';
      $('#clearResultsBtn').hidden = true;
      return;
    }
    box.innerHTML = scanResults.map((r, i) => `
      <div class="result-item">
        <div class="result-top">
          <span class="result-format">${escapeHtml(r.format)}</span>
          <span>${escapeHtml(r.engine)} · ${fmtTime(r.time)}</span>
        </div>
        <div class="result-value">${escapeHtml(r.text)}</div>
        <div class="result-actions">
          <button class="mini-btn" data-act="copy" data-i="${i}">复制内容</button>
          <button class="mini-btn" data-act="qr" data-i="${i}">生成二维码</button>
          <button class="mini-btn" data-act="history" data-i="${i}">存入历史</button>
        </div>
      </div>`).join('');
    $('#clearResultsBtn').hidden = false;
  }

  $('#resultList').addEventListener('click', async (e) => {
    const btn = e.target.closest('.mini-btn');
    if (!btn) return;
    const r = scanResults[parseInt(btn.dataset.i, 10)];
    if (!r) return;
    if (btn.dataset.act === 'copy') {
      try { await navigator.clipboard.writeText(r.text); toast('内容已复制'); }
      catch (err) { toast('复制失败，请长按文字手动复制', true); }
    } else if (btn.dataset.act === 'qr') {
      $$('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.type === 'qr'));
      codeType = 'qr';
      switchTab('generate');
      $('#qrText').value = r.text;
      $('#qrText').dispatchEvent(new Event('input'));
      $('#qrCharCount').textContent = r.text.length + ' 字符';
      scheduleRender();
      toast('已载入生成器，可生成二维码');
    } else if (btn.dataset.act === 'history') {
      const list = readHistory();
      list.unshift({
        id: Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        type: 'scan', format: r.format, text: r.text, thumb: '', time: Date.now()
      });
      writeHistory(list.slice(0, 100));
      toast('扫描结果已存入历史');
    }
  });

  $('#clearResultsBtn').addEventListener('click', () => {
    scanResults.length = 0;
    renderResults();
  });

  /* =========================================================
   * 批量生成与导出
   * ========================================================= */
  function batchItems() {
    return $('#batchInput').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  }

  function showBatchError(msg) {
    const el = $('#batchError');
    el.textContent = msg;
    el.hidden = false;
  }

  async function renderBatchItem(text, opts) {
    if (codeType === 'qr') {
      const kind = $('#qrKind').value;
      if (kind === 'QR') {
        const settings = {
          width: opts.size, margin: opts.margin, errorCorrectionLevel: opts.ecl,
          color: { dark: opts.dark, light: opts.light }
        };
        const tmp = document.createElement('canvas');
        await new Promise((res, rej) => QRCode.toCanvas(tmp, text, settings, (e) => e ? rej(e) : res()));
        const canvas = drawQrLabel(tmp, text, opts);
        let svg = await new Promise((res, rej) =>
          QRCode.toString(text, Object.assign({ type: 'svg' }, settings), (e, s) => e ? rej(e) : res(s)));
        if (opts.displayValue) svg = appendSvgLabel(svg, text, opts.fontJs, opts.fontSize, opts.dark);
        return { canvas, svg };
      }
      const svg = makeBwipSvg(BWIP_FORMATS[kind], text, opts, true);
      return { canvas: await svgToCanvasPromise(svg), svg };
    }

    const format = $('#barFormat').value;
    let value = text, svg;
    if (BWIP_FORMATS[format]) {
      const chk = normalizeBwipInput(format, text);
      if (!chk.ok) throw new Error(chk.msg);
      value = chk.value;
      svg = makeBwipSvg(BWIP_FORMATS[format], value, opts, false);
    } else {
      const chk = normalizeBarcode(format, text);
      if (!chk.ok) throw new Error(chk.msg);
      value = chk.value;
      const tmp = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      JsBarcode(tmp, value, {
        format, width: opts.barWidth, height: opts.barHeight,
        displayValue: opts.displayValue, fontSize: opts.fontSize, font: opts.fontJs,
        lineColor: opts.dark,
        background: opts.light === '#ffffff00' ? 'transparent' : opts.light,
        margin: 10
      });
      tmp.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      svg = svgWithSize(new XMLSerializer().serializeToString(tmp), opts);
    }
    return { canvas: await svgToCanvasPromise(svg), svg };
  }

  let batchTimer = null;
  function scheduleBatchPreview() {
    clearTimeout(batchTimer);
    batchTimer = setTimeout(renderBatchPreview, 260);
  }

  async function renderBatchPreview() {
    const items = batchItems();
    $('#batchCount').textContent = items.length + ' 项';
    $('#batchError').hidden = true;
    const box = $('#batchPreview');
    if (!items.length) {
      box.innerHTML = '<div class="empty-state">输入内容后自动生成预览</div>';
      return;
    }
    const opts = currentOpts();
    box.innerHTML = '';
    const limit = Math.min(items.length, 30);
    for (let i = 0; i < limit; i++) {
      const div = document.createElement('div');
      div.className = 'batch-item';
      div.innerHTML = `<canvas></canvas><div class="bi-text" title="${escapeHtml(items[i])}">${escapeHtml(items[i])}</div><div class="bi-idx">#${i + 1}</div>`;
      box.appendChild(div);
      try {
        const r = await renderBatchItem(items[i], opts);
        const c = div.querySelector('canvas');
        c.width = r.canvas.width;
        c.height = r.canvas.height;
        c.getContext('2d').drawImage(r.canvas, 0, 0);
      } catch (e) {
        div.className = 'batch-item bi-error';
        div.textContent = `#${i + 1} ${e.message}`;
      }
      if (i % 5 === 4) await new Promise((r) => setTimeout(r, 0));
    }
    if (items.length > limit) {
      const more = document.createElement('div');
      more.className = 'batch-item';
      more.style.display = 'grid';
      more.style.placeItems = 'center';
      more.innerHTML = `<div class="bi-text">还有 ${items.length - limit} 项<br>导出时全部包含</div>`;
      box.appendChild(more);
    }
  }

  $('#batchInput').addEventListener('input', scheduleBatchPreview);
  $('#batchImportBtn').addEventListener('click', () => $('#batchFileInput').click());
  $('#batchFileInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const lines = text.split(/\r?\n/).map((line) => {
        const t = line.trim();
        if (!t) return '';
        return t.includes(',') ? t.split(',')[0].trim().replace(/^"|"$/g, '') : t;
      }).filter(Boolean);
      $('#batchInput').value = lines.join('\n');
      scheduleBatchPreview();
      toast(`已导入 ${lines.length} 项`);
    } catch (err) {
      toast('文件读取失败', true);
    }
    e.target.value = '';
  });

  async function withBusyButton(btn, label, task) {
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = '生成中…';
    try { await task(); }
    finally { btn.disabled = false; btn.textContent = old; }
  }

  $('#batchZipPngBtn').addEventListener('click', (ev) => withBusyButton(ev.currentTarget, '', async () => {
    const items = batchItems();
    if (!items.length) return toast('请先输入批量内容', true);
    const opts = currentOpts();
    const zip = new JSZip();
    let ok = 0;
    for (let i = 0; i < items.length; i++) {
      try {
        const r = await renderBatchItem(items[i], opts);
        const blob = await new Promise((res) => r.canvas.toBlob(res, 'image/png'));
        zip.file(`${String(i + 1).padStart(4, '0')}_${safeFilename(items[i])}.png`, blob);
        ok++;
      } catch (err) { showBatchError(`第 ${i + 1} 项失败：${err.message}`); }
      if (i % 5 === 4) await new Promise((r) => setTimeout(r, 0));
    }
    if (!ok) return toast('没有可导出的内容', true);
    downloadBlob(await zip.generateAsync({ type: 'blob' }), `${codeType}_批量_${ok}个_PNG.zip`);
    toast(`已导出 ${ok} 个 PNG`);
  }));

  $('#batchZipSvgBtn').addEventListener('click', (ev) => withBusyButton(ev.currentTarget, '', async () => {
    const items = batchItems();
    if (!items.length) return toast('请先输入批量内容', true);
    const opts = currentOpts();
    const zip = new JSZip();
    let ok = 0;
    for (let i = 0; i < items.length; i++) {
      try {
        const r = await renderBatchItem(items[i], opts);
        zip.file(`${String(i + 1).padStart(4, '0')}_${safeFilename(items[i])}.svg`, r.svg);
        ok++;
      } catch (err) { showBatchError(`第 ${i + 1} 项失败：${err.message}`); }
      if (i % 5 === 4) await new Promise((r) => setTimeout(r, 0));
    }
    if (!ok) return toast('没有可导出的内容', true);
    downloadBlob(await zip.generateAsync({ type: 'blob' }), `${codeType}_批量_${ok}个_SVG.zip`);
    toast(`已导出 ${ok} 个 SVG`);
  }));

  $('#batchSheetBtn').addEventListener('click', (ev) => withBusyButton(ev.currentTarget, '', async () => {
    const items = batchItems();
    if (!items.length) return toast('请先输入批量内容', true);
    const opts = currentOpts();
    const cell = 240, labelH = 36;
    const cols = Math.min(6, Math.max(1, Math.ceil(Math.sqrt(items.length))));
    const rows = Math.ceil(items.length / cols);
    const sheet = document.createElement('canvas');
    sheet.width = cols * cell;
    sheet.height = rows * (cell + labelH);
    const ctx = sheet.getContext('2d');
    ctx.fillStyle = opts.light === '#ffffff00' ? '#ffffff' : opts.light;
    ctx.fillRect(0, 0, sheet.width, sheet.height);
    ctx.fillStyle = opts.dark;
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'center';
    let ok = 0;
    for (let i = 0; i < items.length; i++) {
      try {
        const r = await renderBatchItem(items[i], opts);
        const x = (i % cols) * cell;
        const y = Math.floor(i / cols) * (cell + labelH);
        const scale = Math.min((cell - 24) / r.canvas.width, (cell - 24) / r.canvas.height);
        const w = r.canvas.width * scale, h = r.canvas.height * scale;
        ctx.drawImage(r.canvas, x + (cell - w) / 2, y + (cell - h) / 2, w, h);
        ctx.fillText(`${i + 1}. ${items[i].slice(0, 22)}`, x + cell / 2, y + cell + 22);
        ok++;
      } catch (err) { showBatchError(`第 ${i + 1} 项失败：${err.message}`); }
      if (i % 5 === 4) await new Promise((r) => setTimeout(r, 0));
    }
    if (!ok) return toast('没有可导出的内容', true);
    sheet.toBlob((blob) => {
      downloadBlob(blob, `拼版_${ok}个.png`);
      toast(`已导出拼版大图（${ok} 个）`);
    }, 'image/png');
  }));

  $('#batchSaveHistoryBtn').addEventListener('click', (ev) => withBusyButton(ev.currentTarget, '', async () => {
    const items = batchItems();
    if (!items.length) return toast('请先输入批量内容', true);
    const opts = currentOpts();
    const list = readHistory();
    let ok = 0;
    for (let i = 0; i < items.length; i++) {
      try {
        const r = await renderBatchItem(items[i], opts);
        const t = document.createElement('canvas');
        t.width = 120; t.height = 120;
        const tc = t.getContext('2d');
        tc.fillStyle = '#fff'; tc.fillRect(0, 0, 120, 120);
        const s = Math.min(112 / r.canvas.width, 112 / r.canvas.height);
        tc.drawImage(r.canvas, 0, 0, r.canvas.width * s, r.canvas.height * s, 4, 4, r.canvas.width * s, r.canvas.height * s);
        list.unshift({
          id: Date.now() + '-' + i + '-' + Math.random().toString(36).slice(2, 6),
          type: codeType, format: codeType === 'qr' ? $('#qrKind').value : $('#barFormat').value,
          text: items[i], opts, thumb: t.toDataURL('image/png'), time: Date.now()
        });
        ok++;
      } catch (err) { showBatchError(`第 ${i + 1} 项失败：${err.message}`); }
      if (i % 5 === 4) await new Promise((r) => setTimeout(r, 0));
    }
    writeHistory(list.slice(0, 200));
    toast(`已存入 ${ok} 条历史`);
  }));

  /* =========================================================
   * PWA：Service Worker + 安装提示
   * ========================================================= */
  /* 旧版（带「界面字体/界面字号」面板）残留清理：本版字体只作用于码图文字，
     绝不修改 body / app-shell 的任何字体或缩放样式。 */
  ['#uiSettingsBtn', '#uiPanel', '#uiFontPanel'].forEach((sel) => {
    const old = document.querySelector(sel);
    if (old) old.remove();
  });
  try {
    Object.keys(localStorage)
      .filter((k) => /ui(font|zoom|scale|settings)/i.test(k))
      .forEach((k) => localStorage.removeItem(k));
  } catch (e) { /* 隐私模式下忽略 */ }

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').then((reg) => {
        // 发现新版立即激活，并刷新一次页面，避免停留在旧缓存界面
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) {
              nw.postMessage({ type: 'SKIP_WAITING' });
            }
          });
        });
      }).catch((e) => console.warn('SW 注册失败', e));
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloaded) return;
        reloaded = true;
        window.location.reload();
      });
    });
  }

  let deferredInstallPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    $('#installBtn').hidden = false;
  });
  $('#installBtn').addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    if (outcome === 'accepted') toast('正在安装到本机…');
    deferredInstallPrompt = null;
    $('#installBtn').hidden = true;
  });
  window.addEventListener('appinstalled', () => toast('安装完成，可离线使用'));

  /* =========================================================
   * 会员激活：多层校验
   * ① 30 位格式  ② 校验位  ③ 摘要白名单（不存明文码）
   * ④ 一次性使用  ⑤ 设备绑定  ⑥ 记录签名  ⑦ 时间防回拨  ⑧ 失败锁定
   * ========================================================= */
  const MEMBER_STATE_KEY = 'barcode_studio_member_state_v2';
  const CODE_ALPHABET = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const SALT_CHECK = 'BS-CHECK-2026';
  const SALT_1 = 'BS-ACT-9f3a';
  const SALT_2 = 'BS-SIGN-7c21';
  const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
  const MAX_FAILS = 5;
  const LOCK_MS = 10 * 60 * 1000;
  /* 一年期会员码摘要（明文见独立文件 会员码清单.txt） */
  const CODE_DIGESTS = [
    '4b162350361894aa',
    '242120b72de33e98',
    '2938103f251506c8',
    '2d43fc8a6111a5d0',
    '6dd08a277df834e8',
    '73da30d56f413529',
    '680c4b8cb8f4130d',
    '908a0170b7e8cbd3',
    '4036f1d8bc89cbd1',
    '25b3a8a3213fbaf5',
    '1ad32e78d9979e48',
    'd09ec77c1c63bb77',
    '8b93bf95698b1d04',
    'a8978ba273ba1d1f',
    '622eab2f32674ee0',
    '88dbec13f7dbb1c4',
    'dd4c75312a8a5509',
    'f161b42014a81aa1',
    '245e599c27aa14a7',
    '3cdeefc1e64e9aa2'
  ];
  /* 永久会员码摘要 */
  const PERMANENT_DIGEST = '19f5724655b9733b';

  function fmtDate(ts) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function fnv1a(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }
  function digest(str) {
    const a = fnv1a(SALT_1 + str);
    const b = fnv1a(SALT_2 + str + a.toString(16).padStart(8, '0'));
    return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
  }
  function codeChecksum(body) {
    let n = fnv1a(SALT_CHECK + body);
    let out = '';
    for (let i = 0; i < 4; i++) {
      out = CODE_ALPHABET[n % CODE_ALPHABET.length] + out;
      n = (Math.floor(n / CODE_ALPHABET.length) + i * 97) >>> 0;
    }
    return out;
  }
  function deviceHash() {
    let tz = '';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
    const raw = [navigator.userAgent, navigator.language, screen.width + 'x' + screen.height,
      tz, navigator.hardwareConcurrency || '', navigator.platform].join('|');
    return digest('DEV' + raw);
  }
  function defaultMemberState() {
    return { activation: null, used: [], failed: 0, lockedUntil: 0, lastSeen: Date.now(), rollback: false };
  }
  function signActivation(a) {
    return digest('ACT' + JSON.stringify({ codeHash: a.codeHash, type: a.type, years: a.years,
      activatedAt: a.activatedAt, expiresAt: a.expiresAt, device: a.device }));
  }
  function signMemberState(st) {
    return digest('STATE' + JSON.stringify({ activation: st.activation, used: st.used,
      failed: st.failed, lockedUntil: st.lockedUntil, lastSeen: st.lastSeen }));
  }
  function saveMemberState(st) {
    st.sig = signMemberState(st);
    try { localStorage.setItem(MEMBER_STATE_KEY, JSON.stringify(st)); } catch (e) {}
  }
  function loadMemberState() {
    let st = null;
    try { st = JSON.parse(localStorage.getItem(MEMBER_STATE_KEY) || 'null'); } catch (e) { st = null; }
    if (!st || typeof st !== 'object' || !Array.isArray(st.used)) st = defaultMemberState();
    // 签名不符 = 本地数据被改过，直接清零
    if (st.sig !== signMemberState(st)) st = defaultMemberState();
    // 激活记录二次验签 + 设备绑定校验
    if (st.activation) {
      if (st.activation.sig !== signActivation(st.activation) || st.activation.device !== deviceHash()) {
        st.activation = null;
      } else if (!st.activation.years) {
        // 兼容旧版记录：单条一年期视为 1 年
        st.activation.years = st.activation.type === 'permanent' ? 0 : 1;
      }
    }
    const now = Date.now();
    st.rollback = now < (st.lastSeen || 0);
    if (!st.rollback) st.lastSeen = now;
    saveMemberState(st);
    return st;
  }
  function memberNow(st) { return Math.max(Date.now(), st.lastSeen || 0); }
  function addCalendarYears(ts, years) {
    const d = new Date(ts);
    const day = d.getDate();
    d.setFullYear(d.getFullYear() + years);
    if (d.getDate() !== day) d.setDate(0); // 2 月 29 日回退到 2 月 28 日
    return d.getTime();
  }
  let memberStateRef = null;
  function setText(sel, val) { const el = $(sel); if (el) el.textContent = val; }
  function updateMemberUI(st) {
    const act = st.activation;
    const badge = $('#memberBadge');
    if (!act) {
      if (badge) { badge.textContent = '未激活'; badge.classList.remove('expired'); }
      ['#memberDays','#memberHours','#memberMinutes','#memberSeconds'].forEach((s) => setText(s, '--'));
      setText('#memberStart', '—'); setText('#memberExpire', '—');
      setText('#memberNote', '输入会员码激活后开始计时；永久会员码长期有效。');
      setText('#memberRemaining', '尚未激活，激活后开始倒计时');
      return;
    }
    setText('#memberStart', fmtDate(act.activatedAt));
    if (act.type === 'permanent') {
      if (badge) { badge.textContent = '永久会员'; badge.classList.remove('expired'); }
      ['#memberDays','#memberHours','#memberMinutes','#memberSeconds'].forEach((s) => setText(s, '∞'));
      setText('#memberExpire', '永久有效');
      setText('#memberNote', '永久账户已生效，无需续期；如更换设备需重新激活。');
      setText('#memberRemaining', '永久有效 · 无到期时间');
      return;
    }
    const left = act.expiresAt - memberNow(st);
    const expired = left <= 0;
    const years = act.years || 1;
    if (badge) {
      badge.textContent = expired ? '已到期' : '会员 · 累计 ' + years + ' 年';
      badge.classList.toggle('expired', expired);
    }
    const d = Math.max(0, left);
    setText('#memberDays', String(Math.ceil(d / 86400000)));
    setText('#memberHours', String(Math.floor((d % 86400000) / 3600000)).padStart(2, '0'));
    setText('#memberMinutes', String(Math.floor((d % 3600000) / 60000)).padStart(2, '0'));
    setText('#memberSeconds', String(Math.floor((d % 60000) / 1000)).padStart(2, '0'));
    setText('#memberExpire', fmtDate(act.expiresAt));
    const dd = String(Math.ceil(d / 86400000));
    const hh = String(Math.floor((d % 86400000) / 3600000)).padStart(2, '0');
    const mm = String(Math.floor((d % 3600000) / 60000)).padStart(2, '0');
    const ss = String(Math.floor((d % 60000) / 1000)).padStart(2, '0');
    setText('#memberRemaining', expired ? '会员已到期，请激活新的会员码' :
      '距到期还有 ' + dd + ' 天 ' + hh + ' 时 ' + mm + ' 分 ' + ss + ' 秒');
    setText('#memberNote', st.rollback ? '检测到系统时间回拨，倒计时已冻结以保护会员期限。' :
      '已累计激活 ' + years + ' 个一年期会员码；每个码在本机只能使用一次。');
  }
  function memberFail(st, msgEl, text) {
    st.failed = (st.failed || 0) + 1;
    if (st.failed >= MAX_FAILS) { st.lockedUntil = Date.now() + LOCK_MS; st.failed = 0; }
    saveMemberState(st);
    if (msgEl) { msgEl.hidden = false; msgEl.classList.add('error'); msgEl.textContent = text; }
  }
  async function tryActivate() {
    const input = $('#activateCode');
    const msg = $('#activateMsg');
    if (!input) return;
    if (msg) { msg.hidden = true; msg.classList.remove('error'); }
    const st = loadMemberState();
    const now = Date.now();
    if (st.lockedUntil && now < st.lockedUntil) {
      if (msg) { msg.hidden = false; msg.classList.add('error'); msg.textContent = '尝试次数过多，请 ' + Math.ceil((st.lockedUntil - now) / 60000) + ' 分钟后再试'; }
      return;
    }
    const code = String(input.value || '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 30);
    if (!/^(Y1|PF)[0-9A-Z]{24}[0-9A-Z]{4}$/.test(code)) return memberFail(st, msg, '格式错误：需要 30 位字母数字（Y1 / PF 开头）');
    if (codeChecksum(code.slice(0, 26)) !== code.slice(26)) return memberFail(st, msg, '校验位不匹配，请检查是否复制完整');
    const dh = digest(code);
    const isPerm = dh === PERMANENT_DIGEST;
    if (!isPerm && CODE_DIGESTS.indexOf(dh) < 0) return memberFail(st, msg, '激活码无效');
    if (st.used.indexOf(dh) >= 0) return memberFail(st, msg, '该码已被使用，不能重复激活');
    const dev = deviceHash();
    if (st.activation && st.activation.device !== dev) return memberFail(st, msg, '本机已绑定其它激活码');
    if (!isPerm && st.activation && st.activation.type === 'permanent') {
      if (msg) { msg.hidden = false; msg.classList.add('error'); msg.textContent = '当前已是永久会员，无需再激活一年期码'; }
      return;
    }
    const base = Math.max(now, st.lastSeen || 0);
    if (isPerm) {
      st.activation = { codeHash: dh, type: 'permanent', years: 0,
        activatedAt: st.activation ? st.activation.activatedAt : now,
        expiresAt: 0, device: dev };
    } else if (st.activation && st.activation.type === 'year') {
      const prev = st.activation;
      st.activation = { codeHash: dh, type: 'year', years: (prev.years || 1) + 1,
        activatedAt: prev.activatedAt || now,
        expiresAt: addCalendarYears(Math.max(prev.expiresAt || 0, base), 1), device: dev };
    } else {
      st.activation = { codeHash: dh, type: 'year', years: 1,
        activatedAt: now, expiresAt: addCalendarYears(base, 1), device: dev };
    }
    st.activation.sig = signActivation(st.activation);
    st.used.push(dh);
    st.failed = 0; st.lockedUntil = 0; st.lastSeen = now; st.rollback = false;
    saveMemberState(st);
    memberStateRef = st;
    updateMemberUI(st);
    input.value = '';
    const years = isPerm ? 0 : (st.activation.years || 1);
    if (msg) { msg.hidden = false; msg.classList.remove('error'); msg.textContent = isPerm ? '永久会员已激活！' : '激活成功！累计 ' + years + ' 年'; }
    toast(isPerm ? '永久会员已激活' : (years > 1 ? '已续期，累计 ' + years + ' 年' : '首年免费会员已激活'));
  }

  function initMember() {
    const st = loadMemberState();
    memberStateRef = st;
    updateMemberUI(st);
    setInterval(() => {
      memberStateRef = loadMemberState();
      updateMemberUI(memberStateRef);
    }, 1000);
    const btn = $('#activateBtn');
    if (btn) btn.addEventListener('click', tryActivate);
    const input = $('#activateCode');
    if (input) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') tryActivate(); });
  }

  /* ---------------- 启动 ---------------- */
  initMember();
  initDetector();
  renderHistory();
  $('#qrCharCount').textContent = $('#qrText').value.length + ' 字符';
  // 启动时保持空白预览：不预置内容、不自动生码，等待用户输入后再生成
  setPreviewEmpty();
})();
