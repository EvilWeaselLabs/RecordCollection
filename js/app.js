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
    RC.Library.init();
    RC.Player.init();

    $('btn-add').onclick = () => openAddMenu($('btn-add'));
    $('btn-empty-add').onclick = () => openAddMenu($('btn-empty-add'));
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

    // Desktop: drop folders or audio files anywhere on the collection.
    window.addEventListener('dragover', e => {
      if (playerOpen || !e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
      e.preventDefault();
      document.body.classList.add('drop-hover');
    });
    window.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drop-hover'); });
    window.addEventListener('drop', e => {
      document.body.classList.remove('drop-hover');
      if (playerOpen || !e.dataTransfer || !e.dataTransfer.items.length) return;
      e.preventDefault();
      RC.Files.fromDrop(e.dataTransfer).then(addGroups).catch(err => { console.error(err); RC.toast('Could not read what was dropped: ' + err.message, 5000); });
    });

    window.addEventListener('popstate', () => { if (playerOpen) closePlayer(true); });

    $('btn-reconnect').onclick = reconnectAll;
    try { await RC.Library.reload(); paintReconnect(); }
    catch (err) { console.error(err); RC.toast('Could not open storage: ' + err.message, 8000); }

    if (S.lastRecord) {
      const rec = await RC.DB.get('records', S.lastRecord);
      if (rec) RC.Player.prime(rec, await RC.DB.get('state', rec.id));
    }

    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('sw.js').catch(err => console.warn('Offline cache unavailable', err));
    }
  }

  // Playing.

  async function play(id, opts) {
    opts = opts || {};
    RC.menu.close();
    const rec = await RC.DB.get('records', id);
    if (!rec) return;
    if (!opts.stay && RC.Player.current() === id && RC.Player.hasFiles() && !opts.fromStart) { showPlayer(); return; }
    const files = await getFiles(rec);
    if (!files) return;
    paintReconnect();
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

  // Gets a record's files, asking for permission or for the files to be found again when needed.
  async function getFiles(rec) {
    try { return await RC.Files.resolve(rec, true); }
    catch (e) { if (!e.needFiles) { RC.toast(e.message, 5000); return null; } }
    const link = await RC.DB.get('links', rec.id);
    const permission = link && RC.Files.canLink;
    const text = permission
      ? 'The browser needs your permission to read ' + (link.dir ? 'the folder "' + link.dir.name + '"' : 'this record\'s files') + ' again. If the files have moved, find them instead.'
      : RC.Files.canLink
        ? 'Pick the folder (or the files) this record was added from. Tracks are matched by name.'
        : 'This browser forgets where files are when the app closes. Pick the folder that holds all your records to reconnect every one of them at once, or just this record\'s folder. Tracks are matched by name. To skip this step for a record, choose "Keep a copy on this device" from its menu.';
    return new Promise(resolve => {
      sheet({
        title: permission ? 'Allow access' : 'Find "' + rec.title + '"',
        text,
        buttons: [
          permission && { label: 'Allow', primary: true, fn: async () => {
            try { resolve(await RC.Files.resolve(rec, true)); }
            catch (e) { RC.toast('Permission was not given'); resolve(null); }
          } },
          { label: 'Find files', primary: !permission, fn: async () => resolve(await relinkThenResolve(rec)) },
          { label: 'Cancel', fn: () => resolve(null) }
        ],
        onCancel: () => resolve(null)
      });
    });
  }

  async function relinkThenResolve(rec) {
    let r;
    try { r = await RC.Files.relink(rec); }
    catch (e) { RC.toast('Could not read those files: ' + e.message, 5000); return null; }
    if (!r) return null;
    if (r.others) await RC.Library.reload();
    paintReconnect();
    if (r.matched < r.total) { RC.toast('Found ' + r.matched + ' of ' + r.total + ' tracks' + (r.others ? ' (and reconnected ' + r.others + ' other records)' : '') + '. Pick the folder holding this record.', 6000); return null; }
    if (r.others) RC.toast('Also reconnected ' + r.others + ' other record' + (r.others > 1 ? 's' : ''), 3000);
    return RC.Files.resolve(rec, false);
  }

  // One folder pick reconnects every record found inside it.
  async function reconnectAll() {
    let r;
    try { r = await RC.Files.reconnectAll(); }
    catch (e) { RC.toast('Could not read that folder: ' + e.message, 5000); return; }
    if (!r) return;
    await RC.Library.reload();
    paintReconnect();
    RC.toast(r.connected ? 'Reconnected ' + r.connected + ' record' + (r.connected > 1 ? 's' : '') + (r.waiting ? '; ' + r.waiting + ' still not found' : '') : 'No records found in that folder', 4000);
  }

  // Shows the reconnect bar when this browser has forgotten where records' files are.
  async function paintReconnect() {
    const bar = $('reconnect');
    if (RC.Files.canLink) { bar.hidden = true; return; }
    const n = await RC.Files.waitingCount();
    $('reconnect-text').textContent = n === 1 ? '1 record needs its files found again.' : n + ' records need their files found again.';
    bar.hidden = n === 0;
  }

  async function findFiles(id) {
    const rec = await RC.DB.get('records', id);
    if (!rec) return;
    RC.Files.forget(id);
    const files = await relinkThenResolve(rec);
    if (files) { RC.toast('All ' + files.length + ' tracks found'); await RC.Library.reload(); paintReconnect(); }
  }

  // Adding records.

  function openAddMenu(anchor) {
    RC.menu.open([
      RC.Files.canFolder && RC.menuItem('Add a folder', () => pick(RC.Files.pickFolder)),
      RC.menuItem(RC.Files.canFolder ? 'Add files as one record' : 'Add files', () => pick(RC.Files.pickFiles)),
      h('div', { class: 'popover-info', text: (RC.Files.canFolder ? 'A folder, or the files you pick together, becomes one record. ' : 'The files you pick together become one record. ') +
        (RC.Files.canLink ? 'The files stay where they are; the collection only remembers where.' : 'They are not copied; the collection only remembers their names.') })
    ], anchor);
  }

  async function pick(fn) {
    let groups;
    try { groups = await fn(); }
    catch (e) { console.error(e); RC.toast('Could not open those files: ' + e.message, 5000); return; }
    if (groups) await addGroups(groups);
  }

  async function addGroups(groups) {
    groups = groups.filter(g => g.entries.some(e => RC.isAudio(e.path)));
    if (!groups.length) { RC.toast('No audio files found in that selection'); return; }
    let added = 0, skipped = 0;
    const failed = [];
    for (let i = 0; i < groups.length; i++) {
      try {
        const r = await addGroup(groups[i], groups.length > 1 ? (i + 1) + ' of ' + groups.length + ': ' : '');
        if (r) added++; else skipped++;
      } catch (err) {
        console.error(groups[i].name, err);
        failed.push(groups[i].name || 'selection');
      }
    }
    await RC.Library.reload();
    paintReconnect();
    const parts = [];
    if (added) parts.push('Added ' + added + ' record' + (added > 1 ? 's' : ''));
    if (skipped) parts.push(skipped + ' already in the collection');
    if (failed.length) parts.push('could not read ' + failed.join(', '));
    RC.toast(parts.join('; '), failed.length ? 7000 : 3000);
    if (added && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }

  function probe(file) {
    return new Promise(resolve => {
      const a = new Audio();
      const u = URL.createObjectURL(file);
      let done = false;
      const fin = v => {
        if (done) return;
        done = true;
        a.removeAttribute('src');
        a.load();
        URL.revokeObjectURL(u);
        resolve(v);
      };
      a.preload = 'metadata';
      a.onloadedmetadata = () => fin(isFinite(a.duration) ? a.duration : 0);
      a.onerror = () => fin(0);
      setTimeout(() => fin(0), 12000);
      a.src = u;
    });
  }

  function mostCommon(list) {
    const n = new Map();
    for (const v of list) if (v) n.set(v, (n.get(v) || 0) + 1);
    let best = '', bc = 0;
    for (const [v, c] of n) if (c > bc) { best = v; bc = c; }
    return best;
  }

  function stem(path) {
    const base = path.split('/').pop().replace(/\.[^.]+$/, '');
    const cut = base.replace(/^\s*(\d{1,2}[-.])?\d{1,3}(\s*[-._)]\s*|\s+)/, '');
    return (cut || base).replace(/_/g, ' ').trim();
  }

  async function addGroup(group, prefix) {
    const audio = group.entries.filter(e => RC.isAudio(e.path));
    const images = group.entries.filter(e => RC.isImage(e.path));
    const rows = [];
    for (let i = 0; i < audio.length; i++) {
      RC.toast('Reading ' + prefix + (audio.length > 1 ? 'track ' + (i + 1) + ' of ' + audio.length : audio[i].path), 60000);
      const e = audio[i];
      const [tags, duration] = await Promise.all([RC.Tags.read(e.file), probe(e.file)]);
      rows.push({ e, tags, duration });
    }
    rows.sort((a, b) => (a.tags.disc || 1) - (b.tags.disc || 1) || (a.tags.track || 9999) - (b.tags.track || 9999) || RC.natural(a.e.path, b.e.path));

    const single = rows.length === 1;
    const title = mostCommon(rows.map(r => r.tags.album)) || group.name ||
      (single ? rows[0].tags.title || stem(rows[0].e.path) : stem(rows[0].e.path) + ' and ' + (rows.length - 1) + ' more');
    const artists = new Set(rows.map(r => r.tags.artist).filter(Boolean));
    const artist = mostCommon(rows.map(r => r.tags.albumArtist)) || (artists.size > 2 && rows.length > 2 ? 'Various artists' : mostCommon(rows.map(r => r.tags.artist)));
    const tracks = rows.map(r => {
      const chapters = r.tags.chapters.filter(c => !r.duration || c.start < r.duration);
      return {
        path: r.e.path, size: r.e.file.size,
        title: r.tags.title || stem(r.e.path),
        artist: r.tags.artist || '', duration: r.duration || 0,
        chapters: chapters.length > 1 ? chapters : []
      };
    });
    const id = 'r' + RC.hash([title, artist].concat(tracks.map(t => t.path + ':' + t.size)).join('|'));
    if (await RC.DB.get('records', id)) {
      await RC.Files.remember({ id }, group, rows.map(r => r.e));
      return false;
    }

    let cover = null;
    const pic = rows.find(r => r.tags.picture);
    try {
      if (pic) cover = await RC.shrinkImage(new Blob([pic.tags.picture.data], { type: pic.tags.picture.type }));
      else if (images.length) {
        const best = images.find(e => /(^|\/)(cover|folder|front)\.[a-z]+$/i.test(e.path)) || images.sort((a, b) => b.file.size - a.file.size)[0];
        cover = await RC.shrinkImage(best.file);
      }
    } catch (e) { cover = null; }

    const order = (await RC.DB.all('records')).reduce((mx, r) => Math.max(mx, r.order), -1) + 1;
    const rec = {
      id, title, artist, year: mostCommon(rows.map(r => r.tags.year)), genre: mostCommon(rows.map(r => r.tags.genre)),
      folder: group.name || '', order, addedAt: Date.now(), copied: false,
      duration: tracks.reduce((s, t) => s + (t.duration || 0), 0), tracks
    };
    if (cover) await RC.DB.put('covers', { id, buf: cover.buf, type: cover.type, orig: { buf: cover.buf, type: cover.type } });
    await RC.DB.put('records', rec);
    await RC.Files.remember(rec, group, rows.map(r => r.e));
    return true;
  }

  // Details and covers.

  async function editDetails(id) {
    const rec = await RC.DB.get('records', id);
    if (!rec) return;
    sheet({
      title: 'Edit details',
      fields: [
        { name: 'title', label: 'Title', value: rec.title },
        { name: 'artist', label: 'Artist or author', value: rec.artist || '' },
        { name: 'year', label: 'Year', value: rec.year || '' }
      ],
      buttons: [
        { label: 'Save', primary: true, fn: async v => {
          rec.title = v.title.trim() || rec.title;
          rec.artist = v.artist.trim();
          rec.year = v.year.trim();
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
    RC.toast('Original cover restored');
  }

  async function coverUpdated(id) {
    await RC.Library.coverChanged(id);
    RC.Player.coverChanged(id);
  }

  // Copies kept on the device.

  async function keepCopy(id) {
    const rec = await RC.DB.get('records', id);
    if (!rec) return;
    const files = await getFiles(rec);
    if (!files) return;
    const mb = files.reduce((s, f) => s + f.size, 0) / 1048576;
    if (!confirm('Keep a copy of "' + rec.title + '" on this device?\n\nThis copies ' + files.length + (files.length === 1 ? ' file' : ' files') + ' (' + mb.toFixed(0) + ' MB) into the app\'s storage, so it plays without finding the files again. Your originals are not touched.')) return;
    try {
      await RC.Files.keepCopy(rec, (i, n) => RC.toast('Copying ' + (i + 1) + ' of ' + n + '...', 60000));
      RC.toast('A copy of "' + rec.title + '" is kept on this device');
    } catch (err) {
      console.error(err);
      await RC.DB.removeCopies(id);
      RC.toast('Could not copy: ' + err.message, 6000);
    }
    await RC.Library.reload();
    paintReconnect();
  }

  async function dropCopy(id) {
    const rec = await RC.DB.get('records', id);
    if (!rec || !confirm('Remove the copy of "' + rec.title + '" from this device?\n\nThe record stays in the collection and plays from your files.')) return;
    await RC.Files.dropCopy(rec);
    await RC.Library.reload();
    paintReconnect();
    RC.toast('Copy removed');
  }

  async function removeRecord(id) {
    const rec = await RC.DB.get('records', id);
    if (!rec || !confirm('Remove "' + rec.title + '" from your collection?\n\nThis deletes its details, position and bookmarks' + (rec.copied ? ', and the copy kept on this device' : '') + '. Your audio files are not touched.')) return;
    if (RC.Player.current() === id) { closePlayer(); RC.Player.eject(id); }
    RC.Files.forget(id);
    await RC.DB.removeRecord(id);
    await RC.Library.reload();
    paintReconnect();
    RC.toast('Removed "' + rec.title + '"');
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
        id: r.id, title: r.title, artist: r.artist, year: r.year, order: r.order,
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

    let matched = 0;
    for (const local of await RC.DB.all('records')) {
      const entry = findEntry(local);
      if (!entry) continue;
      matched++;
      await mergeEntry(local, entry);
    }
    await RC.Library.reload();
    RC.toast('Listening data merged for ' + matched + ' of ' + data.records.length + ' records');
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
      RC.menuItem('Export all listening data', () => exportData()),
      RC.menuItem('Import all listening data', () => importDataFor(null)),
      !RC.Files.canLink && RC.menuItem('Reconnect all records', reconnectAll),
      info
    ], $('btn-menu'));
    if (!el) return;
    const lines = ['RecordCollection ' + RC.VERSION + '.'];
    lines.push(RC.Files.canLink
      ? 'Records link to your files and play from where they are.'
      : 'This browser forgets file links when the app closes: after reopening, a record asks for its files once, unless a copy is kept on this device.');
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

  return { play, showPlayer, closePlayer, removeRecord, editDetails, pickCover, restoreCover, findFiles, keepCopy, dropCopy, exportData, importDataFor, clearData };
})();
