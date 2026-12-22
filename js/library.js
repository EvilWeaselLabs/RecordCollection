'use strict';

// Home screen: records as sleeves, spines on a shelf, or a crate to flip through.
// Tap to play, drag to move, long-press or right-click for the record menu.
RC.Library = (function () {
  const h = RC.h;
  const S = RC.settings;
  const MODES = [['sleeves', 'Sleeves'], ['shelf', 'Spines on a shelf'], ['crate', 'Crate, one at a time']];
  const SIZES = [['s', 'Small'], ['m', 'Medium'], ['l', 'Large']];
  const LONG_PRESS_MS = 380;
  const ROW_VIEWS = { sleeves: 1, shelf: 1 };

  let libEl, gridEl, emptyEl, backdropEl;
  let records = [];
  let states = new Map();
  const nodes = new Map();
  const coverUrls = new Map();
  const customIds = new Set();
  const coverChecked = new Set();
  let editing = false;
  let press = null;
  let ghost = null;
  let suppressClickUntil = 0;
  let lastSwapAt = 0;
  let scrollRaf = 0;
  let lastArrange = null;
  let slideRaf = 0;
  let layoutKey = '';
  let playingId = null;
  let playing = false;

  function init() {
    applySettings();
    libEl = document.getElementById('library');
    gridEl = document.getElementById('records');
    emptyEl = document.getElementById('empty');
    backdropEl = document.getElementById('lib-backdrop');

    gridEl.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', cancelPress);
    document.addEventListener('touchmove', e => { if (press && (press.armed || press.started)) e.preventDefault(); }, { passive: false });
    gridEl.addEventListener('click', onClick);
    gridEl.addEventListener('contextmenu', onContextMenu);
    gridEl.addEventListener('keydown', e => {
      const node = e.target.closest && e.target.closest('.rec');
      if (!node) return;
      if (e.key === 'Enter') RC.App.play(node.dataset.id, { paused: true });
      else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
        e.preventDefault();
        const r = node.getBoundingClientRect();
        recordMenu(node.dataset.id, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
      }
    });
    gridEl.addEventListener('scroll', () => {
      cancelAnimationFrame(slideRaf);
      slideRaf = requestAnimationFrame(updateCurrentSlide);
    }, { passive: true });
    gridEl.addEventListener('wheel', e => {
      if (mode() !== 'crate' || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      gridEl.scrollLeft += e.deltaY;
    }, { passive: false });

    let t = 0;
    window.addEventListener('resize', () => {
      clearTimeout(t);
      t = setTimeout(() => { if (currentKey() !== layoutKey) render(); }, 120);
    });
  }

  async function reload() {
    records = (await RC.DB.all('records')).filter(r => r.kind && (!r.missing || (RC.Server.on() && r.keep && r.tracks.some(RC.Files.copyOf)))).sort((a, b) => a.order - b.order);
    states = new Map((await RC.DB.all('state')).map(s => [s.id, s]));
    if (records.some(r => !coverChecked.has(r.id))) {
      for (const c of await RC.DB.all('covers')) if (!coverChecked.has(c.id)) setCoverUrl(c);
      records.forEach(r => coverChecked.add(r.id));
    }
    for (const [id, url] of coverUrls) {
      if (!records.some(r => r.id === id)) { URL.revokeObjectURL(url); coverUrls.delete(id); coverChecked.delete(id); }
    }
    render();
  }

  function setCoverUrl(c) {
    if (coverUrls.has(c.id)) URL.revokeObjectURL(coverUrls.get(c.id));
    coverUrls.set(c.id, URL.createObjectURL(new Blob([c.buf], { type: c.type })));
    if (c.custom) customIds.add(c.id); else customIds.delete(c.id);
  }

  // Reloads one record's cover after it changes.
  async function coverChanged(id) {
    const c = await RC.DB.get('covers', id);
    if (c) setCoverUrl(c);
    else { if (coverUrls.has(id)) URL.revokeObjectURL(coverUrls.get(id)); coverUrls.delete(id); customIds.delete(id); }
    for (const k of Array.from(nodes.keys())) if (k.endsWith('|' + id)) nodes.delete(k);
    render();
  }

  // Has a record's cover read again on the next reload.
  function forget(id) {
    if (coverUrls.has(id)) URL.revokeObjectURL(coverUrls.get(id));
    coverUrls.delete(id);
    customIds.delete(id);
    coverChecked.delete(id);
    redraw(id);
  }

  // Has a record drawn from scratch on the next reload.
  function redraw(id) { for (const k of Array.from(nodes.keys())) if (k.endsWith('|' + id)) nodes.delete(k); }

  // Whether a record is being pressed or dragged.
  function isHeld() { return !!press; }

  function coverUrl(id) { return coverUrls.get(id) || null; }
  function hasCustomCover(id) { return customIds.has(id); }

  function setEditing(on) {
    editing = on;
    libEl.classList.toggle('editing', on);
    return on;
  }

  // Marks the record on the turntable so its sleeve shows the disc.
  function setPlaying(id, isPlaying) {
    playingId = id;
    playing = isPlaying;
    gridEl.querySelectorAll('.rec').forEach(n => {
      n.classList.toggle('on-deck', n.dataset.id === id);
      n.classList.toggle('spinning', n.dataset.id === id && isPlaying);
    });
  }

  function updateState(state) {
    if (!state) return;
    states.set(state.id, state);
    const n = gridEl.querySelector('.rec[data-id="' + CSS.escape(state.id) + '"]');
    const rec = records.find(r => r.id === state.id);
    if (!n || !rec) return;
    paintProgress(n, rec);
  }

  function paintProgress(n, r) {
    const pct = n.querySelector('.pct');
    if (pct) pct.textContent = progressText(r);
  }

  // Layout.

  function mode() { return MODES.some(m => m[0] === S.libView) ? S.libView : 'sleeves'; }
  function size() { return S.libSize in { s: 1, m: 1, l: 1 } ? S.libSize : 'm'; }
  function phone() { return window.innerWidth < 600; }
  function width() { return gridEl.clientWidth || window.innerWidth; }
  function currentKey() { return mode() + '|' + size() + '|' + (isRows() ? width() : '') + '|' + S.libText; }
  function hue(r) { return parseInt(RC.hash(r.title + r.artist), 16) % 360; }

  function render() {
    const m = mode();
    libEl.dataset.view = m;
    gridEl.className = 'view-' + m + ' size-' + size() + (S.libText ? ' show-text' : '');
    layoutKey = currentKey();
    const kids = isRows() ? renderRows() : records.map(r => node(r, m));
    gridEl.replaceChildren(...kids);
    libEl.classList.toggle('unreachable', RC.Server.on() && !RC.Server.isReachable());
    emptyEl.hidden = records.length > 0;
    const live = new Set(records.map(r => r.id));
    for (const k of Array.from(nodes.keys())) if (!live.has(k.split('|')[1])) nodes.delete(k);
    setPlaying(playingId, playing);
    if (m === 'crate') requestAnimationFrame(updateCurrentSlide);
    else backdropEl.style.backgroundImage = '';
  }

  function spineWidth(r) {
    const base = { s: 0.7, m: 1, l: 1.4 }[size()] * (phone() ? 0.8 : 1);
    const mins = (r.duration || 0) / 60;
    return Math.round(base * Math.max(14, Math.min(40, 12 + Math.sqrt(mins) * 2.2)));
  }

  // Sleeves and shelf: each record keeps its own row and spot per view, stored in record.place.

  function isRows() { return mode() in ROW_VIEWS; }

  // Spots per row, spots a record takes up, the width of one spot and the row's column template.
  function grid() {
    const cs = getComputedStyle(gridEl);
    if (mode() === 'shelf') {
      const unit = 4;
      const cols = Math.max(1, Math.floor((width() - 12) / unit));
      return { cols, unit, span: r => Math.min(cols, Math.ceil((spineWidth(r) + 2) / unit)), pitch: unit, pad: 6, template: 'repeat(' + cols + ', ' + unit + 'px)' };
    }
    const tile = parseFloat(cs.getPropertyValue('--tile')) || 160;
    const gx = parseFloat(cs.getPropertyValue('--gx')) || 30;
    const inner = width() - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const cols = Math.max(1, Math.floor((inner + gx) / (tile + gx)));
    const cell = (inner - gx * (cols - 1)) / cols;
    return { cols, span: () => 1, pitch: cell + gx, pad: 0, template: 'repeat(' + cols + ', minmax(0, 1fr))', rowH: Math.round(cell) + (S.libText ? 46 : 0) };
  }

  // Works out where every record sits; a record being dragged gets its target spot first, and a record in that spot swaps with it.
  function arrange(g, drag) {
    const m = mode();
    const key = (r, c) => r * 100000 + c;
    const used = new Set();
    const fits = (r, c, n) => {
      if (c < 0 || c + n > g.cols) return false;
      for (let k = 0; k < n; k++) if (used.has(key(r, c + k))) return false;
      return true;
    };
    const out = new Map();
    const place = (rec, r, c) => {
      const n = g.span(rec);
      c = Math.max(0, Math.min(c, g.cols - n));
      while (!fits(r, c, n)) { if (++c + n > g.cols) { r++; c = 0; } }
      for (let k = 0; k < n; k++) used.add(key(r, c + k));
      out.set(rec.id, { r, c, n });
    };
    const saved = [], unsaved = [];
    let dragged = null;
    records.forEach((rec, i) => {
      if (drag && rec.id === drag.id) dragged = rec;
      else if (rec.place && rec.place[m]) saved.push({ rec, p: rec.place[m].slice(), i });
      else unsaved.push(rec);
    });
    if (dragged) {
      place(dragged, drag.r, drag.c);
      const t = out.get(dragged.id);
      const from = dragged.place && dragged.place[m];
      if (from && m === 'sleeves') {
        for (const x of saved) if (x.p[0] === t.r && x.p[1] === t.c) x.p = [from[0], from[1]];
      }
    }
    saved.sort((x, y) => x.p[0] - y.p[0] || x.p[1] - y.p[1] || x.i - y.i);
    for (const { rec, p } of saved) place(rec, p[0], p[1]);
    let er = 0, ec = 0;
    for (const v of out.values()) if (v.r > er || (v.r === er && v.c + v.n > ec)) { er = v.r; ec = v.c + v.n; }
    for (const rec of unsaved) { place(rec, er, ec); const v = out.get(rec.id); er = v.r; ec = v.c + v.n; }
    return out;
  }

  function renderRows() {
    const m = mode();
    const g = grid();
    const drag = press && press.started ? press.target : null;
    const pos = arrange(g, drag);
    // While dragging, one spare row sits below the last row that holds another record.
    let rows = 0;
    for (const [id, v] of pos) if (!drag || id !== drag.id) rows = Math.max(rows, v.r + 1);
    if (press && press.started) rows++;
    for (const v of pos.values()) rows = Math.max(rows, v.r + 1);
    const style = 'grid-template-columns:' + g.template + (g.rowH ? ';min-height:' + g.rowH + 'px' : '');
    const out = Array.from({ length: Math.max(1, rows) }, () => h('div', { class: m === 'shelf' ? 'shelf' : 'row', style }));
    for (const rec of records) {
      const v = pos.get(rec.id);
      const n = node(rec, m);
      n.style.gridColumn = (v.c + 1) + ' / span ' + v.n;
      n.style.gridRow = '1';
      out[v.r].append(n);
    }
    lastArrange = { g, pos };
    return out;
  }

  function node(r, m) {
    const key = m + '|' + r.id;
    let n = nodes.get(key);
    if (!n) { n = build(r, m); nodes.set(key, n); }
    else refresh(n, r);
    n.classList.toggle('away', isAway(r));
    return n;
  }

  function refresh(n, r) {
    const t = n.querySelector('.rec-title');
    if (t) t.textContent = r.title;
    const a = n.querySelector('.rec-artist');
    if (a) a.textContent = r.kind === 'mix' && !n.classList.contains('spine') ? 'Mix' + (r.artist ? ' - ' + r.artist : '') : r.artist || '';
    paintProgress(n, r);
  }

  function progress(r) {
    const s = states.get(r.id);
    if (!s || !s.position || !r.duration) return 0;
    let t = s.position.time || 0;
    for (let i = 0; i < s.position.track && i < r.tracks.length; i++) t += r.tracks[i].duration || 0;
    return Math.max(0, Math.min(1, t / r.duration));
  }

  function progressText(r) {
    const p = progress(r);
    if (!p) return RC.longTime(r.duration);
    if (p > 0.995) return 'Played';
    return RC.longTime(r.duration * (1 - p)) + ' left';
  }

  function sleeveEl(r) {
    const url = coverUrls.get(r.id);
    const art = url
      ? h('img', { src: url, alt: '', draggable: 'false', loading: 'lazy' })
      : h('div', { class: 'gen-cover', style: '--hue:' + hue(r) },
        h('div', { class: 'gen-title', text: r.title }),
        h('div', { class: 'gen-artist', text: r.artist || '' }));
    return h('div', { class: url ? 'sleeve' : 'sleeve plain' }, art);
  }

  function discEl(r) {
    const url = coverUrls.get(r.id);
    return h('div', { class: 'disc', 'aria-hidden': 'true' },
      h('div', { class: 'disc-label', style: url ? 'background-image:url("' + url + '")' : '--hue:' + hue(r) }));
  }

  // Shown on a record with tracks on the media server that are not on this device.
  function awayMark() { return h('span', { class: 'away-mark', html: RC.icon('download') }); }
  function isAway(r) { return RC.Server.on() && r.tracks.some(t => !RC.Files.copyOf(t)); }

  function removeBtn(r) {
    if (r.kind !== 'mix') return null;
    return h('button', {
      class: 'remove', title: 'Delete mix', 'aria-label': 'Delete ' + r.title, html: RC.icon('close'),
      onclick: e => { e.stopPropagation(); RC.App.deleteMix(r.id); }
    });
  }

  function build(r, m) {
    if (m === 'shelf') {
      const url = coverUrls.get(r.id);
      return h('div', { class: 'rec spine' + (r.kind === 'mix' ? ' is-mix' : ''), 'data-id': r.id, tabindex: '0', title: r.title + (r.artist ? ' - ' + r.artist : ''), style: '--w:' + spineWidth(r) + 'px;--hue:' + hue(r) },
        h('div', { class: 'spine-body' },
          url ? h('img', { class: 'spine-art', src: url, alt: '', draggable: 'false' }) : h('div', { class: 'spine-art gen-art' }),
          h('span', { class: 'spine-title rec-title', text: r.title }),
          h('span', { class: 'spine-artist rec-artist', text: r.artist || '' }),
          awayMark()),
        removeBtn(r));
    }
    const meta = h('div', { class: m === 'crate' ? 'slide-meta' : 'tile-meta' },
      h('div', { class: 'rec-title', text: r.title }),
      h('div', { class: 'tile-sub' },
        h('span', { class: 'rec-artist', text: r.kind === 'mix' ? 'Mix' + (r.artist ? ' - ' + r.artist : '') : r.artist || '' }),
        h('span', { class: 'pct', text: progressText(r) })));
    const cls = 'rec ' + (m === 'crate' ? 'slide' : 'tile') + (r.kind === 'mix' ? ' is-mix' : '');
    return h('div', { class: cls, 'data-id': r.id, tabindex: '0', 'aria-label': r.title },
      h('div', { class: 'record' },
        discEl(r),
        sleeveEl(r),
        awayMark(),
        removeBtn(r)),
      meta);
  }

  // Crate view.

  function updateCurrentSlide() {
    if (mode() !== 'crate') return;
    const mid = gridEl.scrollLeft + gridEl.clientWidth / 2;
    let best = null, bd = Infinity;
    for (const n of gridEl.children) {
      const d = Math.abs(n.offsetLeft + n.offsetWidth / 2 - mid);
      if (d < bd) { bd = d; best = n; }
    }
    for (const n of gridEl.children) n.classList.toggle('current', n === best);
    const url = best && coverUrls.get(best.dataset.id);
    const rec = best && records.find(r => r.id === best.dataset.id);
    backdropEl.style.backgroundImage = url ? 'url("' + url + '")' : '';
    if (rec) backdropEl.style.setProperty('--hue', hue(rec));
  }

  // Menus.

  function applySpin() { document.body.classList.toggle('no-spin', !S.spinRecord); }

  function applyFont() { document.documentElement.classList.toggle('font-serif', S.font === 'serif'); }

  function applySettings() { applySpin(); applyFont(); }

  function openViewMenu(anchor) {
    const el = RC.menu.open([], anchor);
    if (!el) return;
    const fill = () => {
      RC.fill(el,
        h('div', { class: 'popover-title', text: 'View' }),
        MODES.map(([id, label]) => h('button', { class: mode() === id ? 'on' : '', text: label, onclick: () => { S.libView = id; S.save(); render(); fill(); } })),
        mode() !== 'crate' && [h('div', { class: 'popover-sep' }), h('div', { class: 'popover-title', text: 'Size' }),
          SIZES.map(([id, label]) => h('button', { class: size() === id ? 'on' : '', text: label, onclick: () => { S.libSize = id; S.save(); render(); fill(); } }))],
        mode() !== 'shelf' && [h('div', { class: 'popover-sep' }),
          h('button', { class: S.libText ? 'on' : '', text: 'Show titles', onclick: () => { S.libText = !S.libText; S.save(); render(); fill(); } })],
        h('div', { class: 'popover-sep' }), h('div', { class: 'popover-title', text: 'Font' }),
        [['sans', 'Sans'], ['serif', 'Serif']].map(([id, label]) => h('button', { class: S.font === id ? 'on' : '', text: label, onclick: () => { S.font = id; S.save(); applyFont(); fill(); } })),
        h('div', { class: 'popover-sep' }),
        h('button', { class: S.spinRecord ? 'on' : '', text: 'Spin while playing', onclick: () => { S.spinRecord = !S.spinRecord; S.save(); applySpin(); fill(); } })
      );
    };
    fill();
  }

  async function recordMenu(id, at) {
    const r = records.find(x => x.id === id);
    if (!r) return;
    const st = states.get(id);
    const started = st && st.position && progress(r) > 0;
    const marks = (st && st.bookmarks && st.bookmarks.length) || 0;
    const mix = r.kind === 'mix';
    RC.menu.open([
      h('div', { class: 'popover-title', text: r.title }),
      r.tracks.length && RC.menuItem(started ? 'Continue' : 'Play', () => RC.App.play(id)),
      started && RC.menuItem('Play from the start', () => RC.App.play(id, { fromStart: true })),
      RC.App.isDownloading(id) ? RC.menuItem('Stop downloading', () => RC.App.stopDownload(id))
        : isAway(r) ? RC.menuItem(r.tracks.some(RC.Files.copyOf) ? 'Download the rest' : 'Download', () => RC.App.download(id))
          : RC.Server.on() && r.tracks.some(RC.Files.outdated) && RC.menuItem('Download the newer version', () => RC.App.download(id)),
      r.keep && !RC.App.isDownloading(id) && RC.menuItem('Remove download', () => RC.App.removeDownload(id)),
      h('div', { class: 'popover-sep' }),
      RC.menuItem(mix ? 'Rename' : 'Edit details', () => RC.App.editDetails(id)),
      RC.menuItem('Choose cover', () => RC.App.pickCover(id)),
      customIds.has(id) && coverUrls.has(id) && RC.menuItem(mix ? 'Remove cover' : 'Restore original cover', () => RC.App.restoreCover(id)),
      mix && !RC.Server.on() && RC.menuItem('Add tracks from files', () => RC.Mixes.addFiles(id)),
      r.tracks.length && RC.menuItem(mix ? 'Add all to another mix' : 'Add to a mix', () => RC.Mixes.addTracksFrom(id, null, at)),
      h('div', { class: 'popover-sep' }),
      RC.menuItem('Export listening data', () => RC.App.exportData(id)),
      RC.menuItem('Import listening data', () => RC.App.importDataFor(id)),
      RC.menuItem('Clear listening data', () => RC.App.clearData(id)),
      mix && [h('div', { class: 'popover-sep' }), RC.menuItem('Delete mix', () => RC.App.deleteMix(id), 'warn')],
      h('div', { class: 'popover-info', text: info(r, marks) })
    ], at);
  }

  function info(r, marks) {
    const parts = [r.tracks.length + (r.tracks.length === 1 ? ' track' : ' tracks')];
    if (r.duration) parts.push(RC.longTime(r.duration));
    if (marks) parts.push(marks + (marks === 1 ? ' bookmark' : ' bookmarks'));
    if (RC.Server.on() && r.tracks.length) {
      parts.push(Math.max(1, Math.round(r.tracks.reduce((s, t) => s + (t.size || 0), 0) / 1e6)) + ' MB');
      parts.push(isAway(r) ? 'on your media server' : 'on this device');
    }
    if (r.kind === 'mix') {
      const gone = RC.Mixes.missing(r);
      if (gone) parts.push(gone + ' not in the collection');
      return 'Mix. ' + parts.join(', ') + '.';
    }
    return parts.join(', ') + '. In ' + (r.key.indexOf('/') < 0 && /\.[a-z0-9]+$/i.test(r.key) ? 'the top folder' : '"' + r.key + '"') + '.';
  }

  // Pointer handling: tap opens, drag moves, long-press opens the menu.

  function onClick(e) {
    if (Date.now() < suppressClickUntil) { e.preventDefault(); e.stopPropagation(); return; }
    const n = e.target.closest('.rec');
    if (!n) return;
    if (mode() === 'crate' && !n.classList.contains('current')) {
      gridEl.scrollTo({ left: n.offsetLeft + n.offsetWidth / 2 - gridEl.clientWidth / 2, behavior: 'smooth' });
      return;
    }
    if (editing) RC.App.pickCover(n.dataset.id);
    else RC.App.play(n.dataset.id, { paused: true });
  }

  function onContextMenu(e) {
    const n = e.target.closest('.rec');
    if (!n) return;
    e.preventDefault();
    cancelPress();
    recordMenu(n.dataset.id, { x: e.clientX, y: e.clientY });
  }

  function onPointerDown(e) {
    if (e.button !== 0 || e.target.closest('.remove')) return;
    const n = e.target.closest('.rec');
    if (!n) return;
    press = { id: n.dataset.id, node: n, x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse', armed: false, started: false, timer: 0 };
    if (press.touch) press.timer = setTimeout(arm, LONG_PRESS_MS);
  }

  function arm() {
    if (!press) return;
    press.armed = true;
    press.node.classList.add('pressing');
    if (navigator.vibrate) navigator.vibrate(8);
  }

  function onPointerMove(e) {
    if (!press) return;
    press.cx = e.clientX;
    press.cy = e.clientY;
    const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    if (press.started) { moveDrag(); return; }
    if (press.touch && !press.armed) { if (moved > 10) cancelPress(); return; }
    if (moved > 6 && mode() !== 'crate') startDrag();
  }

  function onPointerUp() {
    if (!press) return;
    const p = press;
    if (p.started) finishDrag();
    else if (p.armed) {
      suppressClickUntil = Date.now() + 400;
      const r = p.node.getBoundingClientRect();
      recordMenu(p.id, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
    }
    cancelPress();
  }

  function cancelPress() {
    if (!press) return;
    clearTimeout(press.timer);
    press.node.classList.remove('pressing');
    if (press.started) finishDrag();
    press = null;
  }

  function startDrag() {
    press.started = true;
    press.node.classList.remove('pressing');
    const r = press.node.getBoundingClientRect();
    press.dx = press.x - r.left;
    press.dy = press.y - r.top;
    // The arrangement on screen is the starting point for the move.
    if (isRows() && lastArrange) {
      const m = mode();
      for (const rec of records) {
        const v = lastArrange.pos.get(rec.id);
        if (v) rec.place = Object.assign({}, rec.place, { [m]: [v.r, v.c] });
      }
    }
    ghost = press.node.cloneNode(true);
    ghost.classList.add('drag-ghost');
    ghost.style.width = r.width + 'px';
    ghost.style.height = r.height + 'px';
    document.body.append(ghost);
    press.node.classList.add('drag-src');
    document.body.classList.add('dragging');
    scrollRaf = requestAnimationFrame(autoScroll);
    moveDrag();
  }

  function moveDrag() {
    ghost.style.transform = 'translate(' + (press.cx - press.dx) + 'px,' + (press.cy - press.dy) + 'px)';
    if (isRows()) { moveDragRows(); return; }
    const now = Date.now();
    if (now - lastSwapAt < 90) return;
    const el = document.elementFromPoint(press.cx, press.cy);
    const target = el && el.closest && el.closest('.rec');
    if (!target || target === press.node || !gridEl.contains(target)) return;
    const from = records.findIndex(r => r.id === press.id);
    const tr = target.getBoundingClientRect();
    const after = press.cx > tr.left + tr.width / 2;
    const [moving] = records.splice(from, 1);
    const to = records.findIndex(r => r.id === target.dataset.id) + (after ? 1 : 0);
    records.splice(to, 0, moving);
    lastSwapAt = now;
    render();
    press.node = gridEl.querySelector('.rec[data-id="' + CSS.escape(press.id) + '"]');
    press.node.classList.add('drag-src');
  }

  // Picks the row and spot under the pointer and redraws when it changes.
  function moveDragRows() {
    const g = lastArrange.g;
    const rows = Array.from(gridEl.children);
    if (!rows.length) return;
    let r = 0, best = Infinity;
    rows.forEach((row, i) => {
      const q = row.getBoundingClientRect();
      const d = press.cy < q.top - 10 ? q.top - 10 - press.cy : press.cy > q.bottom + 30 ? press.cy - q.bottom - 30 : 0;
      if (d < best) { best = d; r = i; }
    });
    const left = rows[r].getBoundingClientRect().left + g.pad;
    const x = mode() === 'shelf' ? press.cx - press.dx + g.unit / 2 : press.cx;
    const c = Math.max(0, Math.min(g.cols - 1, Math.floor((x - left) / g.pitch)));
    const t = press.target;
    if (t && t.r === r && t.c === c) return;
    press.target = { id: press.id, r, c };
    render();
    press.node.classList.add('drag-src');
  }

  function autoScroll() {
    if (!press || !press.started) return;
    const edge = 80;
    let dy = 0;
    if (press.cy < edge) dy = -Math.ceil((edge - press.cy) / 6);
    else if (press.cy > window.innerHeight - edge) dy = Math.ceil((press.cy - (window.innerHeight - edge)) / 6);
    if (dy) { window.scrollBy(0, dy); moveDrag(); }
    scrollRaf = requestAnimationFrame(autoScroll);
  }

  async function finishDrag() {
    cancelAnimationFrame(scrollRaf);
    suppressClickUntil = Date.now() + 300;
    if (ghost) { ghost.remove(); ghost = null; }
    document.body.classList.remove('dragging');
    gridEl.querySelectorAll('.drag-src').forEach(n => n.classList.remove('drag-src'));
    const target = press && press.target;
    if (press) { press.started = false; press.target = null; }
    if (isRows() && target && lastArrange) {
      const m = mode();
      const pos = arrange(lastArrange.g, target);
      for (const rec of records) {
        const v = pos.get(rec.id);
        rec.place = Object.assign({}, rec.place, { [m]: [v.r, v.c] });
      }
      records.sort((x, y) => { const a = pos.get(x.id), b = pos.get(y.id); return a.r - b.r || a.c - b.c; });
    }
    if (isRows()) render();
    records.forEach((r, i) => { r.order = i; });
    await RC.DB.putFields('records', records, ['order', 'place']);
  }

  return { init, applySettings, reload, render, forget, redraw, isHeld, coverChanged, coverUrl, hasCustomCover, setEditing, setPlaying, updateState, openViewMenu, recordMenu, hue };
})();
