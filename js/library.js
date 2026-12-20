'use strict';

// Home screen: records as sleeves, spines on a shelf, or a crate to flip through; in the Tapes look, as cassettes.
// Tap to play, drag to move, long-press or right-click for the record menu.
RC.Library = (function () {
  const h = RC.h;
  const S = RC.settings;
  const MODES = [['sleeves', 'Sleeves', 'Cases'], ['shelf', 'Spines on a shelf', 'Spines on a shelf'], ['crate', 'Crate, one at a time', 'Shoebox, one at a time']];
  const LOOKS = [['records', 'Records'], ['tapes', 'Tapes']];
  const SIZES = [['s', 'Small'], ['m', 'Medium'], ['l', 'Large']];
  const LONG_PRESS_MS = 380;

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
  let slideRaf = 0;
  let layoutKey = '';
  let playingId = null;
  let playing = false;

  function init() {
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
      if (e.key === 'Enter') RC.App.play(node.dataset.id);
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
    records = (await RC.DB.all('records')).filter(r => !r.missing && r.kind).sort((a, b) => a.order - b.order);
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
    const p = progress(r);
    const bar = n.querySelector('.progress');
    if (bar) bar.style[n.classList.contains('spine') ? 'height' : 'width'] = (p * 100).toFixed(1) + '%';
    const cs = n.querySelector('.cassette');
    if (cs) cs.style.setProperty('--p', p.toFixed(3));
    const pct = n.querySelector('.pct');
    if (pct) pct.textContent = progressText(r);
  }

  // Layout.

  function mode() { return MODES.some(m => m[0] === S.libView) ? S.libView : 'sleeves'; }
  function size() { return S.libSize in { s: 1, m: 1, l: 1 } ? S.libSize : 'm'; }
  function phone() { return window.innerWidth < 600; }
  function width() { return gridEl.clientWidth || window.innerWidth; }
  function look() { return S.look === 'tapes' ? 'tapes' : 'records'; }
  function tapes() { return look() === 'tapes'; }
  function currentKey() { return look() + '|' + mode() + '|' + size() + '|' + (mode() === 'shelf' ? width() : ''); }
  function hue(r) { return parseInt(RC.hash(r.title + r.artist), 16) % 360; }

  function render() {
    const m = mode();
    libEl.dataset.view = m;
    document.body.dataset.look = look();
    gridEl.className = 'view-' + m + ' size-' + size() + (S.libText ? ' show-text' : '');
    layoutKey = currentKey();
    const kids = m === 'shelf' ? shelfRows() : records.map(r => node(r, m));
    gridEl.replaceChildren(...kids);
    emptyEl.hidden = records.length > 0;
    const live = new Set(records.map(r => r.id));
    for (const k of Array.from(nodes.keys())) if (!live.has(k.split('|')[1])) nodes.delete(k);
    setPlaying(playingId, playing);
    if (m === 'crate') requestAnimationFrame(updateCurrentSlide);
    else backdropEl.style.backgroundImage = '';
  }

  function spineWidth(r) {
    if (tapes()) return Math.round({ s: 16, m: 21, l: 28 }[size()] * (phone() ? 0.85 : 1));
    const base = { s: 0.7, m: 1, l: 1.4 }[size()] * (phone() ? 0.8 : 1);
    const mins = (r.duration || 0) / 60;
    return Math.round(base * Math.max(14, Math.min(40, 12 + Math.sqrt(mins) * 2.2)));
  }

  function shelfRows() {
    const w = width() - 12, gap = 2;
    const rows = [];
    let row = [], used = 0;
    for (const r of records) {
      const sw = spineWidth(r);
      if (row.length && used + sw > w) { rows.push(row); row = []; used = 0; }
      row.push(node(r, 'shelf'));
      used += sw + gap;
    }
    if (row.length) rows.push(row);
    return rows.map(kids => h('div', { class: 'shelf' }, kids));
  }

  function node(r, m) {
    const key = look() + m + '|' + r.id;
    let n = nodes.get(key);
    if (!n) { n = build(r, m); nodes.set(key, n); }
    else refresh(n, r);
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

  function removeBtn(r) {
    if (r.kind !== 'mix') return null;
    return h('button', {
      class: 'remove', title: 'Delete mix', 'aria-label': 'Delete ' + r.title, html: RC.icon('close'),
      onclick: e => { e.stopPropagation(); RC.App.deleteMix(r.id); }
    });
  }

  // A cassette; --p is how far through the record playback is, which winds the tape from one reel to the other.
  function cassetteEl(r, p) {
    const url = coverUrls.get(r.id);
    return h('div', { class: 'cassette', style: '--hue:' + hue(r) + ';--p:' + (p || 0).toFixed(3), 'aria-hidden': 'true' },
      h('div', { class: 'cs-label' },
        url ? h('img', { class: 'cs-art', src: url, alt: '', draggable: 'false', loading: 'lazy' }) : h('div', { class: 'cs-art gen-art' }),
        h('div', { class: 'cs-strip' }, h('span', { class: 'cs-title rec-title', text: r.title }), h('span', { class: 'cs-side', text: r.kind === 'mix' ? 'MIX' : 'A' })),
        h('div', { class: 'cs-window' },
          h('span', { class: 'cs-reel cs-left' }, h('span', { class: 'cs-hub' })),
          h('span', { class: 'cs-reel cs-right' }, h('span', { class: 'cs-hub' })))),
      h('div', { class: 'cs-foot' }));
  }

  function build(r, m) {
    if (m === 'shelf') {
      const url = coverUrls.get(r.id);
      return h('div', { class: 'rec spine' + (tapes() ? ' tape-spine' : '') + (r.kind === 'mix' ? ' is-mix' : ''), 'data-id': r.id, tabindex: '0', title: r.title + (r.artist ? ' - ' + r.artist : ''), style: '--w:' + spineWidth(r) + 'px;--hue:' + hue(r) },
        h('div', { class: 'spine-body' },
          url ? h('img', { class: 'spine-art', src: url, alt: '', draggable: 'false' }) : h('div', { class: 'spine-art gen-art' }),
          h('span', { class: 'spine-title rec-title', text: r.title }),
          h('span', { class: 'spine-artist rec-artist', text: r.artist || '' })),
        h('div', { class: 'progress spine-progress', style: 'height:' + (progress(r) * 100).toFixed(1) + '%' }),
        removeBtn(r));
    }
    const meta = h('div', { class: m === 'crate' ? 'slide-meta' : 'tile-meta' },
      h('div', { class: 'rec-title', text: r.title }),
      h('div', { class: 'tile-sub' },
        h('span', { class: 'rec-artist', text: r.kind === 'mix' ? 'Mix' + (r.artist ? ' - ' + r.artist : '') : r.artist || '' }),
        h('span', { class: 'pct', text: progressText(r) })));
    const cls = 'rec ' + (m === 'crate' ? 'slide' : 'tile') + (r.kind === 'mix' ? ' is-mix' : '');
    if (tapes()) {
      return h('div', { class: cls, 'data-id': r.id, tabindex: '0', 'aria-label': r.title },
        h('div', { class: 'tapebox' }, cassetteEl(r, progress(r)), removeBtn(r)),
        meta);
    }
    return h('div', { class: cls, 'data-id': r.id, tabindex: '0', 'aria-label': r.title },
      h('div', { class: 'record' },
        discEl(r),
        sleeveEl(r),
        h('div', { class: 'progress', style: 'width:' + (progress(r) * 100).toFixed(1) + '%' }),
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

  function openViewMenu(anchor) {
    const el = RC.menu.open([], anchor);
    if (!el) return;
    const fill = () => {
      RC.fill(el,
        h('div', { class: 'popover-title', text: 'Look' }),
        LOOKS.map(([id, label]) => h('button', { class: look() === id ? 'on' : '', text: label, onclick: () => { S.look = id; S.save(); render(); RC.Player.lookChanged(); fill(); } })),
        h('div', { class: 'popover-sep' }),
        h('div', { class: 'popover-title', text: 'View' }),
        MODES.map(([id, label, tapeLabel]) => h('button', { class: mode() === id ? 'on' : '', text: tapes() ? tapeLabel : label, onclick: () => { S.libView = id; S.save(); render(); fill(); } })),
        mode() !== 'crate' && [h('div', { class: 'popover-sep' }), h('div', { class: 'popover-title', text: 'Size' }),
          SIZES.map(([id, label]) => h('button', { class: size() === id ? 'on' : '', text: label, onclick: () => { S.libSize = id; S.save(); render(); fill(); } }))],
        mode() !== 'shelf' && [h('div', { class: 'popover-sep' }),
          h('button', { class: S.libText ? 'on' : '', text: 'Show titles', onclick: () => { S.libText = !S.libText; S.save(); render(); fill(); } })]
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
      h('div', { class: 'popover-sep' }),
      RC.menuItem(mix ? 'Rename' : 'Edit details', () => RC.App.editDetails(id)),
      RC.menuItem('Choose cover', () => RC.App.pickCover(id)),
      customIds.has(id) && coverUrls.has(id) && RC.menuItem(mix ? 'Remove cover' : 'Restore original cover', () => RC.App.restoreCover(id)),
      mix && RC.menuItem('Add tracks from files', () => RC.Mixes.addFiles(id)),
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
    if (r.kind === 'mix') {
      const gone = RC.Mixes.missing(r);
      if (gone) parts.push(gone + ' not in the collection');
      return 'Mix. ' + parts.join(', ') + '.';
    }
    return parts.join(', ') + '. In ' + (r.key.indexOf('/') < 0 && /\.[a-z0-9]+$/i.test(r.key) ? 'the top folder' : '"' + r.key + '"') + '.';
  }

  // Pointer handling: tap plays, drag moves, long-press opens the menu.

  function onClick(e) {
    if (Date.now() < suppressClickUntil) { e.preventDefault(); e.stopPropagation(); return; }
    const n = e.target.closest('.rec');
    if (!n) return;
    if (mode() === 'crate' && !n.classList.contains('current')) {
      gridEl.scrollTo({ left: n.offsetLeft + n.offsetWidth / 2 - gridEl.clientWidth / 2, behavior: 'smooth' });
      return;
    }
    if (editing) RC.App.pickCover(n.dataset.id);
    else RC.App.play(n.dataset.id);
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
    ghost = press.node.cloneNode(true);
    ghost.classList.add('drag-ghost');
    ghost.style.width = r.width + 'px';
    ghost.style.height = r.height + 'px';
    document.body.append(ghost);
    press.node.classList.add('drag-src');
    document.body.classList.add('dragging');
    moveDrag();
  }

  function moveDrag() {
    ghost.style.transform = 'translate(' + (press.cx - press.dx) + 'px,' + (press.cy - press.dy) + 'px)';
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

  async function finishDrag() {
    suppressClickUntil = Date.now() + 300;
    if (ghost) { ghost.remove(); ghost = null; }
    document.body.classList.remove('dragging');
    gridEl.querySelectorAll('.drag-src').forEach(n => n.classList.remove('drag-src'));
    if (press) press.started = false;
    records.forEach((r, i) => { r.order = i; });
    await RC.DB.putMany('records', records);
  }

  return { init, reload, render, coverChanged, coverUrl, hasCustomCover, setEditing, setPlaying, updateState, openViewMenu, recordMenu, hue };
})();
