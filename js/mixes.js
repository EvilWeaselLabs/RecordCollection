'use strict';

// Mixes: records made by hand from tracks anywhere in the collection, stored as references.
RC.Mixes = (function () {
  const h = RC.h;

  function total(rec) { rec.duration = rec.tracks.reduce((s, t) => s + (t.duration || 0), 0); }

  async function create(title) {
    const all = await RC.DB.all('records');
    const rec = {
      id: 'm' + Date.now().toString(36), kind: 'mix', title: title || 'New mix', artist: '', year: '',
      tracks: [], duration: 0, addedAt: Date.now(),
      order: all.reduce((mx, r) => Math.max(mx, r.order || 0), -1) + 1
    };
    await RC.DB.put('records', rec);
    return rec;
  }

  async function append(mixId, tracks) {
    const mix = await RC.DB.get('records', mixId);
    if (!mix) return 0;
    for (const t of tracks) mix.tracks.push(JSON.parse(JSON.stringify(t)));
    total(mix);
    await RC.DB.put('records', mix);
    RC.Player.tracksChanged(mix, null);
    return tracks.length;
  }

  // Applies a new track order; position and bookmarks follow their tracks, and those of removed tracks are dropped.
  async function reorder(mix, newOrder) {
    const map = new Map(newOrder.map((oldIdx, newIdx) => [oldIdx, newIdx]));
    mix.tracks = newOrder.map(i => mix.tracks[i]);
    total(mix);
    await RC.DB.put('records', mix);
    const st = await RC.DB.get('state', mix.id);
    if (st) {
      if (st.position) st.position = map.has(st.position.track) ? Object.assign(st.position, { track: map.get(st.position.track) }) : null;
      st.bookmarks = (st.bookmarks || []).filter(b => map.has(b.track)).map(b => Object.assign(b, { track: map.get(b.track) }))
        .sort((a, b) => a.track - b.track || a.time - b.time);
      await RC.DB.put('state', st);
    }
    RC.Player.tracksChanged(mix, map);
  }

  async function move(mixId, i, dir) {
    const mix = await RC.DB.get('records', mixId);
    const j = i + dir;
    if (!mix || j < 0 || j >= mix.tracks.length) return;
    const o = mix.tracks.map((_, k) => k);
    [o[i], o[j]] = [o[j], o[i]];
    await reorder(mix, o);
  }

  async function removeTrack(mixId, i) {
    const mix = await RC.DB.get('records', mixId);
    if (!mix) return;
    await reorder(mix, mix.tracks.map((_, k) => k).filter(k => k !== i));
  }

  // Asks which mix to add to, offering a new one; calls back with the mix id.
  async function choose(at, label, fn) {
    const mixes = (await RC.DB.all('records')).filter(r => r.kind === 'mix').sort((a, b) => a.order - b.order);
    RC.menu.open([
      h('div', { class: 'popover-title', text: label }),
      mixes.map(m => RC.menuItem(m.title, () => fn(m.id))),
      mixes.length && h('div', { class: 'popover-sep' }),
      RC.menuItem('New mix...', () => RC.App.newMix(fn))
    ], at);
  }

  async function addTracksFrom(recId, idxs, at) {
    const rec = await RC.DB.get('records', recId);
    if (!rec) return;
    const tracks = (idxs || rec.tracks.map((_, i) => i)).map(i => rec.tracks[i]);
    choose(at, tracks.length === 1 ? 'Add "' + tracks[0].title + '" to' : 'Add ' + tracks.length + ' tracks to', async id => {
      const n = await append(id, tracks);
      const mix = await RC.DB.get('records', id);
      RC.toast('Added ' + (n === 1 ? '1 track' : n + ' tracks') + ' to "' + mix.title + '"');
      await RC.Library.reload();
    });
  }

  // Picks files from the collection and reads their tags for the mix.
  async function addFiles(mixId) {
    let r;
    try { r = await RC.Files.pickTracks(); }
    catch (e) { RC.toast('Could not open those files: ' + e.message, 5000); return; }
    if (!r) return;
    const tracks = [];
    for (let i = 0; i < r.found.length; i++) {
      RC.toast('Reading ' + (i + 1) + ' of ' + r.found.length + '...', 60000);
      tracks.push((await RC.Scan.readTrack(r.found[i])).track);
    }
    if (tracks.length) await append(mixId, tracks);
    await RC.Library.reload();
    RC.toast((tracks.length ? 'Added ' + tracks.length + (tracks.length === 1 ? ' track' : ' tracks') : 'Nothing added') +
      (r.missing ? '; ' + r.missing + ' not in your collection' : ''), r.missing ? 5000 : 2600);
  }

  // Tracks of a mix the collection no longer has.
  function missing(rec) {
    if (RC.Server.on() && !RC.Server.isReachable()) return 0;
    return rec.tracks.filter(t => !RC.Files.find(t) && !RC.Files.copyOf(t)).length;
  }

  return { create, append, move, removeTrack, choose, addTracksFrom, addFiles, missing };
})();
