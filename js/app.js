'use strict';

RC.App = (function () {
  const $ = id => document.getElementById(id);
  const h = RC.h;
  const S = RC.settings;
  let playerOpen = false;
  let editing = false;
  let coverFor = null;
  let importFor = null;
  let sheetDone = null;

  async function start() {
    document.querySelectorAll('[data-icon]').forEach(b => b.insertAdjacentHTML('afterbegin', RC.icon(b.dataset.icon, b.dataset.size ? +b.dataset.size : undefined)));
    $('connect-version').textContent = $('lib-version').textContent = 'v' + RC.VERSION;
    RC.Library.init();
    RC.Player.init();

    $('btn-refresh').onclick = () => connect(RC.Files.canKeep ? 'ready' : 'choose', true);
    $('btn-connect').onclick = () => connect(connectMode, false);
    $('btn-connect-other').onclick = () => connect('choose', false);
    $('btn-edit').onclick = () => {
      editing = RC.Library.setEditing(!editing);
      $('btn-edit').textContent = editing ? 'Done' : 'Edit';
    };
    $('btn-view').onclick = () => RC.Library.openViewMenu($('btn-view'));
    $('btn-menu').onclick = () => openMainMenu();
    $('cover-input').onchange = e => { if (e.target.files[0]) setCover(coverFor, e.target.files[0]); e.target.value = ''; };
    $('data-input').onchange = e => { if (e.target.files[0]) importData(e.target.files[0], importFor); e.target.value = ''; };
    $('sheet').addEventListener('click', e => { if (e.target === $('sheet')) closeSheet(null); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('sheet').hidden) { e.stopPropagation(); closeSheet(null); } }, true);
    window.addEventListener('popstate', () => { if (playerOpen) closePlayer(true); });

    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('sw.js').catch(err => console.warn('Offline cache unavailable', err));
    }

    let st = { state: 'choose' };
    try { st = await RC.Files.status(); }
    catch (err) { console.error(err); RC.toast('Could not open storage: ' + err.message, 8000); }
    if (st.state === 'ready') await connect('ready', false);
    else showConnect(st);
  }

  // Connecting the collection.

  let connectMode = 'choose';

  function showConnect(st) {
    connectMode = st.state;
    $('library').hidden = true;
    $('connect').hidden = false;
    $('connect-busy').hidden = true;
    $('btn-connect').hidden = false;
    const kept = st.state === 'allow';
    $('btn-connect').textContent = kept ? 'Connect "' + st.name + '"' : 'Choose your music folder';
    $('btn-connect-other').hidden = !kept;
    $('connect-text').textContent = !RC.Files.canFolder
      ? 'This browser cannot open a whole folder. On iPhone and iPad, update to iOS 18.4 or later.'
      : kept
        ? 'The browser asks again before the app can read your music folder.'
        : RC.Files.canKeep
          ? 'Choose the folder that holds your music. Each album folder becomes a record, and the folder is remembered on this device. Nothing is copied.'
          : 'Choose the folder that holds your music. Each album folder becomes a record. Nothing is copied; this browser forgets the folder when the app closes, so it is chosen again each time.';
    $('btn-connect').disabled = !RC.Files.canFolder;
  }

  // Reads the collection folder and brings the records up to date.
  async function connect(mode, refreshing) {
    let entries;
    const busy = msg => {
      $('connect-busy').hidden = false;
      $('connect-busy').textContent = msg;
      $('btn-connect').hidden = true;
      $('btn-connect-other').hidden = true;
    };
    try {
      entries = await RC.Files.connect(mode, () => { if (!refreshing) busy('Reading your collection...'); else RC.toast('Reading your collection...', 60000); });
    } catch (err) {
      console.error(err);
      RC.toast('Could not open that folder: ' + err.message, 6000);
      if (!refreshing) showConnect(await RC.Files.status());
      return;
    }
    if (!entries) { if (!refreshing) showConnect(await RC.Files.status()); return; }
    let changed = 0;
    try {
      changed = await RC.Scan.sync(entries, (i, n) => {
        const msg = 'Reading record ' + i + ' of ' + n + '...';
        if (refreshing) RC.toast(msg, 60000); else busy(msg);
      });
    } catch (err) {
      console.error(err);
      RC.toast('Could not read the collection: ' + err.message, 8000);
    }
    $('connect').hidden = true;
    $('library').hidden = false;
    await RC.Library.reload();
    $('empty-folder').textContent = RC.Files.rootName() ? '"' + RC.Files.rootName() + '"' : 'this folder';
    if (refreshing) RC.toast(changed ? changed + (changed === 1 ? ' record' : ' records') + ' new or updated' : 'Collection is up to date', 2400);
    if (!RC.Player.current() && S.lastRecord) {
      const rec = await RC.DB.get('records', S.lastRecord);
      if (rec && !rec.missing) RC.Player.prime(rec, await RC.DB.get('state', rec.id));
    }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }

  // Playing.

  async function play(id, opts) {
    opts = opts || {};
    RC.menu.close();
    const rec = await RC.DB.get('records', id);
    if (!rec) return;
    if (!opts.stay && RC.Player.current() === id && RC.Player.hasFiles() && !opts.fromStart) { showPlayer(); return; }
    if (!RC.Files.isConnected()) { RC.toast('Connect your collection first'); return; }
    const files = RC.Files.resolve(rec);
    if (!rec.tracks.length) { RC.toast('This mix is empty. Add tracks from its menu.'); return; }
    if (!files.some(Boolean)) { RC.toast('None of these tracks are in the collection. Try Refresh.', 5000); return; }
    try { await RC.Player.open(rec, files, opts); }
    catch (err) { console.error(err); RC.toast('Could not play this record: ' + err.message, 5000); return; }
    if (!opts.stay) showPlayer();
  }

  function showPlayer() {
    if (playerOpen) return;
    playerOpen = true;
    RC.menu.close();
    RC.Player.setVisible(true);
    document.body.classList.add('listening');
    history.pushState({ player: 1 }, '');
  }

  function closePlayer(fromHistory) {
    if (!playerOpen) return;
    playerOpen = false;
    RC.Player.setVisible(false);
    document.body.classList.remove('listening');
    if (!fromHistory) history.back();
  }

  // Mixes.

  function newMix(then) {
    sheet({
      title: 'New mix',
      text: 'A mix is a record you put together from tracks anywhere in your collection. Nothing is copied.',
      fields: [{ name: 'title', label: 'Name', value: '' }],
      buttons: [
        { label: 'Create', primary: true, fn: async v => {
          const mix = await RC.Mixes.create(v.title.trim());
          await RC.Library.reload();
          if (then) then(mix.id);
          else RC.toast('Mix "' + mix.title + '" made. Add tracks from its menu, or with + in any record\'s track list.', 5000);
        } },
        { label: 'Cancel', fn: () => {} }
      ]
    });
  }

  async function deleteMix(id) {
    const rec = await RC.DB.get('records', id);
    if (!rec || rec.kind !== 'mix' || !confirm('Delete the mix "' + rec.title + '"?\n\nThis deletes the mix, its position and bookmarks. The tracks stay in your collection.')) return;
    if (RC.Player.current() === id) { closePlayer(); RC.Player.eject(id); }
    await RC.DB.removeRecord(id);
    await RC.Library.reload();
    RC.toast('Deleted "' + rec.title + '"');
  }

  // Details and covers.

  async function editDetails(id) {
    const rec = await RC.DB.get('records', id);
    if (!rec) return;
    sheet({
      title: rec.kind === 'mix' ? 'Rename mix' : 'Edit details',
      text: rec.kind === 'mix' ? '' : 'These details are kept when the collection is refreshed.',
      fields: rec.kind === 'mix' ? [{ name: 'title', label: 'Name', value: rec.title }] : [
        { name: 'title', label: 'Title', value: rec.title },
        { name: 'artist', label: 'Artist or author', value: rec.artist || '' },
        { name: 'year', label: 'Year', value: rec.year || '' }
      ],
      buttons: [
        { label: 'Save', primary: true, fn: async v => {
          rec.title = v.title.trim() || rec.title;
          if ('artist' in v) rec.artist = v.artist.trim();
          if ('year' in v) rec.year = v.year.trim();
          rec.edited = true;
          await RC.DB.put('records', rec);
          RC.Player.recordChanged(rec);
          await RC.Library.reload();
        } },
        { label: 'Cancel', fn: () => {} }
      ]
    });
  }

  function pickCover(id) {
    coverFor = id;
    $('cover-input').click();
  }

  async function setCover(id, file) {
    if (!id) return;
    try {
      const cover = await RC.shrinkImage(file);
      const old = await RC.DB.get('covers', id);
      await RC.DB.put('covers', { id, buf: cover.buf, type: cover.type, custom: true, orig: old ? old.orig || null : null });
    } catch (err) {
      RC.toast('Could not use that image: ' + err.message);
      return;
    }
    await coverUpdated(id);
    RC.toast('Cover changed');
  }

  async function restoreCover(id) {
    const c = await RC.DB.get('covers', id);
    if (!c) return;
    if (c.orig) await RC.DB.put('covers', { id, buf: c.orig.buf, type: c.orig.type, orig: c.orig });
    else await RC.DB.del('covers', id);
    await coverUpdated(id);
    RC.toast(c.orig ? 'Original cover restored' : 'Cover removed');
  }

  async function coverUpdated(id) {
    await RC.Library.coverChanged(id);
    RC.Player.coverChanged(id);
  }

  // Listening data export and import, for moving positions and bookmarks between devices by hand.

  async function exportData(onlyId) {
    await RC.Player.save(true);
    let records = (await RC.DB.all('records')).sort((a, b) => a.order - b.order);
    if (onlyId) records = records.filter(r => r.id === onlyId);
    const states = new Map((await RC.DB.all('state')).map(s => [s.id, s]));
    const data = {
      app: 'recordcollection', version: 1, exported: new Date().toISOString(),
      records: records.map(r => ({
        id: r.id, kind: r.kind, title: r.title, artist: r.artist, year: r.year, order: r.order,
        tracks: r.tracks.map(t => ({ path: t.path, title: t.title, size: t.size, duration: Math.round(t.duration || 0) })),
        state: states.get(r.id) || null
      }))
    };
    const name = onlyId && records[0] ? RC.slug(records[0].title) || 'record' : 'all';
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'recordcollection-' + name + '-' + data.exported.slice(0, 10) + '.json';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function importDataFor(id) {
    importFor = id || null;
    $('data-input').click();
  }

  // Merges a file of listening data; with onlyId, only that record is touched.
  async function importData(file, onlyId) {
    importFor = null;
    let data;
    try { data = JSON.parse(await file.text()); } catch (e) { RC.toast('That file is not RecordCollection listening data'); return; }
    if (!data || data.app !== 'recordcollection' || !Array.isArray(data.records)) { RC.toast('That file is not RecordCollection listening data'); return; }
    const key = r => ((r.title || '') + '|' + (r.artist || '')).toLowerCase();
    const findEntry = local => data.records.find(e => e.id === local.id) || data.records.find(e => key(e) === key(local));

    if (onlyId) {
      const local = await RC.DB.get('records', onlyId);
      if (!local) return;
      let entry = findEntry(local);
      if (!entry && data.records.length === 1 &&
          confirm('This file has listening data for "' + data.records[0].title + '".\n\nApply it to "' + local.title + '"?')) {
        entry = data.records[0];
      }
      if (!entry) { RC.toast('No listening data for "' + local.title + '" in that file'); return; }
      await mergeEntry(local, entry);
      await RC.Library.reload();
      RC.toast('Listening data merged for "' + local.title + '"');
      return;
    }

    let matched = 0, made = 0;
    const used = new Set();
    for (const local of await RC.DB.all('records')) {
      const entry = findEntry(local);
      if (!entry) continue;
      matched++;
      used.add(entry);
      await mergeEntry(local, entry);
    }
    // Mixes from another device are made here too.
    let order = (await RC.DB.all('records')).reduce((mx, r) => Math.max(mx, r.order || 0), -1) + 1;
    for (const e of data.records) {
      if (used.has(e) || e.kind !== 'mix' || !Array.isArray(e.tracks)) continue;
      const mix = {
        id: e.id, kind: 'mix', title: e.title || 'Mix', artist: e.artist || '', year: e.year || '', order: order++, addedAt: Date.now(),
        tracks: e.tracks.map(t => ({ path: t.path, size: t.size, title: t.title, artist: '', duration: t.duration || 0, chapters: [] }))
      };
      mix.duration = mix.tracks.reduce((s, t) => s + t.duration, 0);
      await RC.DB.put('records', mix);
      await mergeEntry(mix, e);
      made++;
    }
    await RC.Library.reload();
    RC.toast('Listening data merged for ' + matched + ' of ' + data.records.length + ' records' + (made ? '; ' + made + (made === 1 ? ' mix' : ' mixes') + ' added' : ''));
  }

  // Newest position wins; bookmarks from both sides are kept.
  async function mergeEntry(local, entry) {
    if (!entry.state) return;
    const mine = (await RC.DB.get('state', local.id)) || { id: local.id, position: null, bookmarks: [] };
    const theirs = entry.state;
    const newest = [mine, theirs].sort((a, b) => ((b.position && b.position.updatedAt) || 0) - ((a.position && a.position.updatedAt) || 0))[0];
    const marks = new Map();
    for (const b of (mine.bookmarks || []).concat(theirs.bookmarks || [])) {
      if (!b || b.track >= local.tracks.length) continue;
      const k = b.track + ':' + Math.round(b.time);
      const had = marks.get(k);
      if (!had || (!had.note && b.note)) marks.set(k, b);
    }
    let pos = newest.position || null;
    if (pos && pos.track >= local.tracks.length) pos = null;
    await RC.DB.put('state', {
      id: local.id, position: pos, speed: newest.speed || mine.speed || 1, updatedAt: Date.now(),
      bookmarks: Array.from(marks.values()).sort((a, b) => a.track - b.track || a.time - b.time)
    });
    await RC.Player.reloadState(local.id);
  }

  async function clearData(id) {
    const rec = await RC.DB.get('records', id);
    if (!rec || !confirm('Clear the position, speed and bookmarks for "' + rec.title + '"?')) return;
    await RC.DB.del('state', id);
    await RC.Player.reloadState(id);
    await RC.Library.reload();
    RC.toast('Listening data cleared for "' + rec.title + '"');
  }

  function openMainMenu() {
    const info = h('div', { class: 'popover-info' });
    const el = RC.menu.open([
      RC.menuItem('New mix', () => newMix()),
      h('div', { class: 'popover-sep' }),
      RC.menuItem('Export all listening data', () => exportData()),
      RC.menuItem('Import all listening data', () => importDataFor(null)),
      RC.Files.canKeep && [h('div', { class: 'popover-sep' }), RC.menuItem('Choose a different music folder', () => connect('choose', true))],
      info
    ], $('btn-menu'));
    if (!el) return;
    const lines = ['RecordCollection ' + RC.VERSION + '.'];
    if (RC.Files.rootName()) lines.push('Playing from "' + RC.Files.rootName() + '".');
    const standalone = window.navigator.standalone || matchMedia('(display-mode: standalone)').matches;
    if (RC.Files.iOS && !standalone) lines.push('To install: tap Share, then Add to Home Screen.');
    info.textContent = lines.join(' ');
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then(est => {
        info.textContent = lines.concat('Using ' + (est.usage / 1048576).toFixed(1) + ' MB of storage on this device.').join(' ');
      }).catch(() => {});
    }
  }

  // A small dialog with optional text fields and buttons; the clicked button gets the field values.
  function sheet(opts) {
    const box = $('sheet-box');
    const inputs = (opts.fields || []).map(f => h('label', { class: 'field' },
      h('span', { text: f.label }),
      h('input', { type: 'text', name: f.name, value: f.value || '', autocomplete: 'off' })));
    const values = () => {
      const v = {};
      box.querySelectorAll('input').forEach(i => { v[i.name] = i.value; });
      return v;
    };
    const buttons = opts.buttons.filter(Boolean).map(b => h('button', {
      class: b.primary ? 'pill-btn' : 'text-btn', text: b.label,
      onclick: () => { const v = values(); closeSheet(false); b.fn(v); }
    }));
    RC.fill(box,
      h('div', { class: 'sheet-title', text: opts.title }),
      opts.text && h('p', { class: 'sheet-text', text: opts.text }),
      inputs,
      h('div', { class: 'sheet-buttons' }, buttons));
    sheetDone = opts.onCancel || null;
    $('sheet').hidden = false;
    const first = box.querySelector('input');
    if (first) { first.focus(); first.select(); }
    box.querySelectorAll('input').forEach(i => i.addEventListener('keydown', e => {
      if (e.key === 'Enter') { const p = buttons.find(b => b.classList.contains('pill-btn')); if (p) p.click(); }
    }));
  }

  function closeSheet(cancelled) {
    $('sheet').hidden = true;
    const fn = sheetDone;
    sheetDone = null;
    if (cancelled !== false && fn) fn();
  }

  document.addEventListener('DOMContentLoaded', start);

  return { play, showPlayer, closePlayer, newMix, deleteMix, editDetails, pickCover, restoreCover, exportData, importDataFor, clearData };
})();
