'use strict';
window.RC = window.RC || {};

RC.VERSION = '2.18';

// Small DOM builder: h('div', {class: 'x', onclick: fn}, child, 'text').
RC.h = function (tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const k in props) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c);
  return el;
};

// Replaces an element's children, flattening arrays and skipping empty values.
RC.fill = function (el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter(c => c != null && c !== false && c !== ''));
  return el;
};

RC.ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  dots: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  down: '<path d="M5 9l7 7 7-7"/>',
  up: '<path d="M5 15l7-7 7 7"/>',
  download: '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>',
  refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M20 3.5v4h-4"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  bookmark: '<path d="M6.5 3.5h11v17l-5.5-4-5.5 4z"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  view: '<rect x="4" y="4" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1"/>',
  play: '<path d="M8 5.5v13l11-6.5z" fill="currentColor"/>',
  pause: '<path d="M8 5h3v14H8zM13 5h3v14h-3z" fill="currentColor"/>',
  prev: '<path d="M6 5v14" /><path d="M19 5.5v13L9 12z" fill="currentColor"/>',
  next: '<path d="M18 5v14" /><path d="M5 5.5v13L15 12z" fill="currentColor"/>',
  back15: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4 3.5v4h4"/><text x="12.2" y="15.2" font-size="7" text-anchor="middle" fill="currentColor" stroke="none" font-family="-apple-system, sans-serif" font-weight="600">15</text>',
  fwd30: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M20 3.5v4h-4"/><text x="11.8" y="15.2" font-size="7" text-anchor="middle" fill="currentColor" stroke="none" font-family="-apple-system, sans-serif" font-weight="600">30</text>',
  shuffle: '<path d="M4 7h3.5c4 0 5 10 9 10H20M4 17h3.5c1.6 0 2.7-1.6 3.6-3.5M13 10.5c.9-1.9 2-3.5 3.6-3.5H20"/><path d="M17.5 4.5L20 7l-2.5 2.5M17.5 14.5L20 17l-2.5 2.5"/>',
  repeat: '<path d="M5 11V9a2 2 0 0 1 2-2h12M19 13v2a2 2 0 0 1-2 2H5"/><path d="M16 4l3 3-3 3M8 20l-3-3 3-3"/>',
  repeat1: '<path d="M5 11V9a2 2 0 0 1 2-2h12M19 13v2a2 2 0 0 1-2 2H5"/><path d="M16 4l3 3-3 3M8 20l-3-3 3-3"/><text x="12" y="14.3" font-size="6.5" text-anchor="middle" fill="currentColor" stroke="none" font-family="-apple-system, sans-serif" font-weight="700">1</text>',
  moon: '<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z"/>',
  volume: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  disc: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.2"/>'
};

RC.icon = function (name, size) {
  const s = size || 22;
  return '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + RC.ICONS[name] + '</svg>';
};

RC.toast = (function () {
  let timer = 0;
  return function (msg, ms, isError) {
    const el = document.getElementById('toast');
    if (!msg) { clearTimeout(timer); el.classList.remove('show'); el.hidden = true; return; }
    el.classList.toggle('error', !!isError);
    el.textContent = msg;
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add('show'));
    clearTimeout(timer);
    timer = setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => { el.hidden = true; }, 250);
    }, ms || 2600);
  };
})();

RC.toastError = function (msg, ms) { RC.toast(msg, ms || 5000, true); };

// FNV-1a 32-bit, as hex.
RC.hash = function (str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
};

// 3725 -> "1:02:05", 65 -> "1:05".
RC.time = function (sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
};

// 5400 -> "1 h 30 min", 300 -> "5 min".
RC.longTime = function (sec) {
  if (!isFinite(sec) || sec <= 0) return '';
  const mins = Math.round(sec / 60);
  if (mins < 1) return Math.round(sec) + ' s';
  const h = Math.floor(mins / 60), m = mins % 60;
  return h ? h + ' h' + (m ? ' ' + m + ' min' : '') : m + ' min';
};

RC.slug = function (s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
};

RC.AUDIO_EXT = ['mp3', 'm4a', 'm4b', 'aac', 'mp4', 'flac', 'wav', 'aif', 'aiff', 'ogg', 'oga', 'opus', 'webm', 'weba', 'caf'];
RC.IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp', 'gif'];

RC.ext = function (name) {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i + 1).toLowerCase();
};

RC.isAudio = function (name) { return RC.AUDIO_EXT.includes(RC.ext(name)); };
RC.isImage = function (name) { return RC.IMAGE_EXT.includes(RC.ext(name)); };

RC.audioMime = function (name) {
  return {
    mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac',
    flac: 'audio/flac', wav: 'audio/wav', aif: 'audio/aiff', aiff: 'audio/aiff',
    ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg; codecs=opus', webm: 'audio/webm', weba: 'audio/webm', caf: 'audio/x-caf'
  }[RC.ext(name)] || '';
};

// Natural sort: "Track 2" before "Track 10".
RC.natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;

RC.settings = (function () {
  const KEY = 'recordcollection.settings';
  const defaults = { font: 'sans', spinRecord: false, libView: 'sleeves', libSize: 'm', libText: true, volume: 1, shuffle: false, repeat: 'off', lastRecord: null };
  let s;
  try { s = Object.assign({}, defaults, JSON.parse(localStorage.getItem(KEY) || '{}')); }
  catch (e) { s = Object.assign({}, defaults); }
  s.defaults = defaults;
  s.save = function () {
    const out = {};
    for (const k in defaults) out[k] = s[k];
    try { localStorage.setItem(KEY, JSON.stringify(out)); } catch (e) { /* storage full or blocked */ }
  };
  return s;
})();

// Popup menu anchored to a button or opened at a point; one open at a time.
RC.menu = (function () {
  let el = null;

  function close() {
    if (el) { el.remove(); el = null; }
  }

  function open(content, at) {
    const anchor = at instanceof Element ? at : null;
    if (el && anchor && el.rcAnchor === anchor) { close(); return null; }
    close();
    el = RC.h('div', { class: 'popover', role: 'menu' }, content);
    el.rcAnchor = anchor;
    document.body.append(el);
    const w = el.offsetWidth, ht = el.offsetHeight, m = 10;
    let x, y;
    if (anchor) {
      const r = anchor.getBoundingClientRect();
      x = r.right - w;
      y = r.bottom + 6;
      if (y + ht > window.innerHeight - m) y = r.top - ht - 6;
    } else {
      x = at.x;
      y = at.y + 12;
      if (y + ht > window.innerHeight - m) y = at.y - ht - 12;
    }
    el.style.left = Math.max(m, Math.min(window.innerWidth - w - m, x)) + 'px';
    el.style.top = Math.max(m, Math.min(window.innerHeight - ht - m, y)) + 'px';
    return el;
  }

  document.addEventListener('pointerdown', e => {
    if (el && !el.contains(e.target) && !(el.rcAnchor && el.rcAnchor.contains(e.target))) close();
  }, true);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && el) { close(); e.stopPropagation(); }
  }, true);
  window.addEventListener('resize', close);

  return { open, close, isOpen: () => !!el };
})();

RC.menuItem = function (label, fn, cls) {
  return RC.h('button', { class: cls || '', text: label, onclick: () => { RC.menu.close(); fn(); } });
};

// Stores a small JPEG copy of an image for sleeves; keeps the original when it cannot be decoded.
RC.shrinkImage = async function (blob, max) {
  try {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, (max || 640) / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const out = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.86));
    if (out) return { buf: await out.arrayBuffer(), type: 'image/jpeg' };
  } catch (e) { /* undecodable */ }
  return { buf: await blob.arrayBuffer(), type: blob.type || 'image/jpeg' };
};
