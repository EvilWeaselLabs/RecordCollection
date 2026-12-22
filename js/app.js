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
  let wanted = null;

  async function start() {
    document.querySelectorAll('[data-icon]').forEach(b => b.insertAdjacentHTML('afterbegin', RC.icon(b.dataset.icon, b.dataset.size ? +b.dataset.size : undefined)));
    $('connect-version').textContent = $('lib-version').textContent = 'v' + RC.VERSION;
    RC.Library.init();
    RC.Player.init();
    RC.Scan.onRead(recordRead);
    // Reading cut short, by a locked phone for example, carries on when the app is shown again.
    const carryOn = () => { if (!document.hidden && RC.Server.on() && RC.Scan.interrupted()) syncServer().catch(err => console.warn(err)); };
    document.addEventListener('visibilitychange', () => { carryOn(); setTimeout(carryOn, 5000); });

    $('btn-refresh').onclick = () => RC.Server.on() ? refreshServer() : connect(RC.Files.canKeep ? 'ready' : 'choose', true);
    $('btn-connect').onclick = () => connect(connectMode, false);
    $('btn-connect-other').onclick = () => connect('choose', false);
    $('btn-connect-server').onclick = () => showServerForm();
    $('btn-server-cancel').onclick = () => RC.Server.on() ? showLibrary() : useFolder();
    $('server-form').onsubmit = e => { e.preventDefault(); connectServer($('server-address').value); };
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

    try {
      await RC.Files.loadCopies();
      if (await RC.Server.load()) { await openServer(); return; }
    } catch (err) { console.error(err); }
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
    $('connect-busy').classList.remove('error');
    $('btn-connect').hidden = $('btn-connect-server').hidden = false;
    $('server-form').hidden = true;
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
      $('btn-connect-other').hidden = $('btn-connect-server').hidden = true;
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
    let changed = [];
    try {
      changed = await RC.Scan.sync(entries, (i, n) => {
        const msg = 'Reading record ' + i + ' of ' + n + '...';
        if (refreshing) RC.toast(msg, 60000); else busy(msg);
      });
    } catch (err) {
      console.error(err);
      RC.toast('Could not read the collection: ' + err.message, 8000);
    }
    changed.forEach(id => RC.Library.forget(id));
    await showLibrary();
    $('empty-folder').textContent = RC.Files.rootName() ? '"' + RC.Files.rootName() + '"' : 'this folder';
    if (refreshing) RC.toast(updated(changed.length), 2400);
    await primeLast();
    askToPersist();
  }

  function updated(n) { return n ? n + (n === 1 ? ' record' : ' records') + ' new or updated' : 'Collection is up to date'; }
  function askToPersist() { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); }

  function showLibrary() {
    $('connect').hidden = true;
    $('library').hidden = false;
    return RC.Library.reload();
  }

  // Puts the last played record in the mini player.
  async function primeLast() {
    if (RC.Player.current() || !S.lastRecord) return;
    const { rec, state } = await RC.DB.record(S.lastRecord);
    if (rec && !RC.Player.current() && (!rec.missing || (rec.keep && RC.Server.on()))) RC.Player.prime(rec, state);
  }

  // Connecting the media server.

  let syncing = null;
  let listing = null;

  // Brings the records in line with the media server; resolves to the number new or changed.
  function syncServer() {
    if (!syncing) {
      listing = RC.Files.connectServer();
      syncing = (async () => {
        const changed = await RC.Scan.sync(await listing);
        changed.forEach(id => RC.Library.forget(id));
        await tidyCopies();
        return changed.length;
      })().finally(async () => {
        syncing = null;
        $('empty-folder').textContent = 'your media server';
        await RC.Library.reload();
        await RC.Player.filesChanged();
      });
    }
    return syncing;
  }

  // Shows what the background reading finds, once no record is being held or dragged.
  const fresh = new Set();
  let showing = 0;

  function recordRead(rec, newCover) {
    RC.Player.recordRead(rec);
    RC.Library.redraw(rec.id);
    if (newCover) fresh.add(rec.id);
    if (!showing) showing = setTimeout(showRead, 150);
  }

  async function showRead() {
    if (RC.Library.isHeld()) { showing = setTimeout(showRead, 300); return; }
    showing = 0;
    const ids = Array.from(fresh);
    fresh.clear();
    ids.forEach(id => RC.Library.forget(id));
    await RC.Library.reload();
    ids.forEach(id => RC.Player.coverChanged(id));
  }

  // Resolves once the server has answered with its list of files.
  async function reachServer() {
    if (RC.Server.isReachable()) return;
    RC.toast('Connecting to your media server...', 60000);
    if (!syncing) syncServer().catch(err => console.warn(err));
    await listing;
    RC.toast('');
  }

  // Opens the shelf from what is known on this device, then checks the media server.
  async function openServer() {
    if (!(await RC.DB.all('records')).some(r => r.kind === 'folder' && (!r.missing || r.keep))) { await connectServer(RC.Server.address()); return; }
    await showLibrary();
    await primeLast();
    syncServer().then(n => { if (n) RC.toast(updated(n), 2400); }, err => console.warn(err));
  }

  async function connectServer(address) {
    if ($('connect').hidden) showServerForm();
    const busy = (msg, isError) => {
      $('connect-busy').hidden = false;
      $('connect-busy').textContent = msg;
      $('connect-busy').classList.toggle('error', !!isError);
    };
    $('btn-connect-server').hidden = $('btn-connect').hidden = $('btn-connect-other').hidden = $('server-form').hidden = true;
    busy('Connecting...');
    const before = RC.Server.address();
    try {
      await RC.Server.use(address);
      await syncServer();
    } catch (err) {
      console.error(err);
      if (before) await RC.Server.use(before); else await RC.Server.forget();
      showServerForm(address);
      busy(err.message + '.', true);
      return;
    }
    await showLibrary();
    await primeLast();
    askToPersist();
  }

  async function refreshServer() {
    RC.toast('Checking your media server...', 60000);
    try {
      const n = await syncServer();
      RC.toast(updated(n), 2400);
    } catch (err) {
      console.error(err);
      RC.toastError(err.message + '.');
    }
  }

  function showServerForm(address) {
    showConnect({ state: 'choose' });
    $('btn-connect').hidden = $('btn-connect-other').hidden = $('btn-connect-server').hidden = true;
    $('connect-text').textContent = 'Type the address of your media server. This device remembers it. Records play from the server; download one to play it with no connection.';
    $('server-form').hidden = false;
    $('server-address').value = address || RC.Server.address();
    $('btn-server-cancel').textContent = RC.Server.on() ? 'Back' : 'Use a music folder instead';
  }

  async function useFolder() {
    RC.Scan.stop();
    await RC.Server.forget();
    showConnect(await RC.Files.status());
  }

  // Downloads from the media server, one record at a time.

  const downloads = new Map();
  let queue = Promise.resolve();

  function isDownloading(id) { return downloads.has(id); }
  function stopDownload(id) { if (downloads.has(id)) downloads.get(id).stopped = true; }

  function download(id) {
    if (downloads.has(id)) return;
    const job = { stopped: false };
    RC.Scan.first(id);
    if (downloads.size) RC.toast('Added to the downloads');
    downloads.set(id, job);
    queue = queue.then(() => fetchRecord(id, job)).catch(err => {
      if (job.stopped) { RC.toast('Download stopped'); return; }
      console.error(err);
      RC.toastError((err.name === 'QuotaExceededError' ? 'This device is out of space for music' : err.message) + '.');
    }).then(async () => {
      downloads.delete(id);
      await RC.Library.reload();
      await RC.Player.filesChanged();
    });
  }

  async function fetchRecord(id, job) {
    const check = () => { if (job.stopped) throw new Error('Stopped'); };
    check();
    await reachServer();
    const rec = await RC.DB.get('records', id);
    const wanted = new Map();
    for (const t of rec ? rec.tracks : []) {
      const e = RC.Files.find(t);
      if (e && e.file.remote && (!RC.Files.copyOf(t) || RC.Files.outdated(t))) wanted.set(e.path, e);
    }
    if (!wanted.size) throw new Error('These tracks are not on your media server');
    const list = Array.from(wanted.values());
    const total = list.reduce((s, e) => s + e.file.size, 0);
    const room = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate().catch(() => null) : null;
    if (room && room.quota && room.quota - room.usage < total) throw new Error('This device does not have enough space for "' + rec.title + '"');
    await RC.DB.patch('records', id, x => x && Object.assign(x, { keep: true }));
    askToPersist();
    let done = 0, shown = -1;
    for (const e of list) {
      const blob = await e.file.blob(n => {
        check();
        const pct = Math.floor((done + n) / total * 100);
        if (pct !== shown) { shown = pct; RC.toast('Downloading "' + rec.title + '" ' + pct + '%', 60000); }
      });
      check();
      await RC.Files.keep(e, blob);
      done += e.file.size;
    }
    RC.toast('Downloaded "' + rec.title + '"');
  }

  // Deletes tracks on this device that no downloaded record uses.
  async function tidyCopies() {
    await RC.Files.keepOnly((await RC.DB.all('records')).filter(r => r.keep));
  }

  async function removeDownload(id) {
    const rec = await RC.DB.get('records', id);
    if (!rec) return;
    if (rec.missing && !confirm('"' + rec.title + '" is no longer on your media server.\n\nRemove the only copy on this device?')) return;
    await RC.DB.patch('records', id, x => { if (x) delete x.keep; return x; });
    await tidyCopies();
    await RC.Library.reload();
    await RC.Player.filesChanged();
    RC.toast('Removed the download of "' + rec.title + '"');
  }

  // Playing.

  async function play(id, opts) {
    opts = opts || {};
    RC.menu.close();
    const rec = await RC.DB.get('records', id);
    if (!rec) return;
    RC.Scan.first(id);
    if (opts.paused && RC.Player.current() === id && RC.Player.hasFiles()) { showPlayer(); return; }
    if (!rec.tracks.length) { RC.toast(RC.Server.on() ? 'This mix is empty. Open a record and use + next to a track.' : 'This mix is empty. Add tracks from its menu.'); return; }
    wanted = id;
    if (RC.Server.on()) {
      if (rec.tracks.some(t => !RC.Files.copyOf(t))) {
        try { await reachServer(); }
        catch (err) {
          if (rec.tracks.some(RC.Files.copyOf)) RC.toast('');
          else { RC.toastError(err.message + '.'); return; }
        }
        if (wanted !== id || $('library').hidden) return;
      }
    } else if (!RC.Files.isConnected()) { RC.toast('Connect your collection first'); return; }
    const files = await RC.Files.resolve(rec);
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
      text: 'A mix is a record you put together from tracks anywhere in your collection.',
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
    if (rec.keep) await tidyCopies();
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
          const now = await RC.DB.patch('records', id, x => {
            if (!x) return null;
            x.title = v.title.trim() || x.title;
            if ('artist' in v) x.artist = v.artist.trim();
            if ('year' in v) x.year = v.year.trim();
            x.edited = true;
            return x;
          });
          if (now) RC.Player.recordChanged(now);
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

  // Settings that travel with the data of the whole collection.
  const SHARED = ['libView', 'libSize', 'libText', 'font', 'spinRecord'];

  async function exportData(onlyId) {
    await RC.Player.save(true);
    let records = (await RC.DB.all('records')).sort((a, b) => a.order - b.order);
    if (onlyId) records = records.filter(r => r.id === onlyId);
    const states = new Map((await RC.DB.all('state')).map(s => [s.id, s]));
    const data = {
      app: 'recordcollection', version: 1, exported: new Date().toISOString(),
      settings: onlyId ? undefined : Object.fromEntries(SHARED.map(k => [k, S[k]])),
      records: records.map(r => ({
        id: r.id, kind: r.kind, title: r.title, artist: r.artist, year: r.year, order: r.order, place: r.place,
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
  function importData(file, onlyId) { return RC.Scan.exclusive(() => mergeFile(file, onlyId)); }

  async function mergeFile(file, onlyId) {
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
    const entries = new Map();
    const used = new Set();
    for (const local of await RC.DB.all('records')) {
      const entry = findEntry(local);
      if (!entry) continue;
      matched++;
      used.add(entry);
      entries.set(local.id, entry);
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
      entries.set(mix.id, e);
      made++;
    }
    if (entries.size) await applyLayout(entries, data);
    await RC.Library.reload();
    RC.toast('Listening data merged for ' + matched + ' of ' + data.records.length + ' records' + (made ? '; ' + made + (made === 1 ? ' mix' : ' mixes') + ' added' : ''));
  }

  // Takes the settings from the file and puts the records where it has them, in its order; records the file does not know follow after.
  async function applyLayout(entries, data) {
    const records = await RC.DB.all('records');
    const inFile = data.records.some(e => e.place);
    const theirs = data.settings || {};
    const news = SHARED.filter(k => typeof theirs[k] === typeof S.defaults[k] && theirs[k] !== S[k]);
    const own = records.some(x => x.place) || news.some(k => S[k] !== S.defaults[k]);
    if (own && !confirm('Use the shelf layout and settings from this file?\n\nThey replace the ones on this device.')) return;
    news.forEach(k => { S[k] = theirs[k]; });
    S.save();
    RC.Library.applySettings();
    const rank = x => { const e = entries.get(x.id); return e && typeof e.order === 'number' ? e.order : Infinity; };
    records.sort((a, b) => { const x = rank(a), y = rank(b); return x === y ? a.order - b.order : x - y; });
    records.forEach((x, i) => {
      const e = entries.get(x.id);
      x.order = i;
      if (e && inFile) { if (e.place) x.place = e.place; else delete x.place; }
    });
    await RC.DB.putFields('records', records, ['order', 'place']);
  }

  // Newest position wins; bookmarks from both sides are kept.
  async function mergeEntry(local, entry) {
    if (!entry.state) return;
    const mine = (await RC.DB.get('state', local.id)) || { id: local.id, position: null, bookmarks: [] };
    const move = RC.Scan.mover(entry.tracks || [], local.tracks, i => i);
    const theirs = RC.Scan.moveMarks(entry.state, move);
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
      h('div', { class: 'popover-sep' }),
      RC.Server.on()
        ? [RC.menuItem('Change media server', () => showServerForm()), RC.menuItem('Use a music folder instead', () => useFolder())]
        : [RC.Files.canKeep && RC.menuItem('Choose a different music folder', () => connect('choose', true)), RC.menuItem('Use a media server', () => showServerForm())],
      info
    ], $('btn-menu'));
    if (!el) return;
    const lines = ['RecordCollection ' + RC.VERSION + '.'];
    if (RC.Server.on()) lines.push('Media server: ' + RC.Server.host() + (RC.Server.isReachable() ? '.' : ' (not reachable).'));
    else if (RC.Files.rootName()) lines.push('Playing from "' + RC.Files.rootName() + '".');
    if (RC.Scan.left()) lines.push('Reading track details: ' + RC.Scan.left() + (RC.Scan.left() === 1 ? ' record' : ' records') + ' to go.');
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

  return { download, stopDownload, isDownloading, removeDownload, play, showPlayer, closePlayer, newMix, deleteMix, editDetails, pickCover, restoreCover, exportData, importDataFor, clearData };
})();
