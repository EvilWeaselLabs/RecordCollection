'use strict';

// Turns the collection into records: each folder of audio is one record, disc folders join their parent,
// and audio files at the top level are records of their own. Unchanged records are not read again.
RC.Scan = (function () {
  const DISC = /^(cd|disc|disk|side|part)\s*[-_.]?\s*(\d+)\b/i;

  function probe(file) {
    return new Promise(resolve => {
      const a = new Audio();
      const u = RC.Files.urlFor(file);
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

  // "03 - Song_Name.mp3" -> "Song Name".
  function stem(path) {
    const base = path.split('/').pop().replace(/\.[^.]+$/, '');
    const cut = base.replace(/^\s*(\d{1,2}[-.])?\d{1,3}(\s*[-._)]\s*|\s+)/, '');
    return (cut || base).replace(/_/g, ' ').trim();
  }

  function dirOf(path) { const i = path.lastIndexOf('/'); return i < 0 ? '' : path.slice(0, i); }
  function baseOf(path) { return path.split('/').pop(); }

  function group(entries) {
    const dirs = new Map();
    const dir = d => { if (!dirs.has(d)) dirs.set(d, { audio: [], images: [] }); return dirs.get(d); };
    for (const e of entries) dir(dirOf(e.path))[RC.isAudio(e.path) ? 'audio' : 'images'].push(e);
    const groups = new Map();
    for (const [d, v] of dirs) {
      if (!v.audio.length) continue;
      if (d === '') {
        for (const e of v.audio) groups.set(e.path, { key: e.path, name: stem(e.path), audio: [e], images: [] });
        continue;
      }
      const parent = dirOf(d);
      const disc = DISC.exec(baseOf(d));
      const key = disc && parent && !(dirs.get(parent) || { audio: [] }).audio.length ? parent : d;
      if (!groups.has(key)) groups.set(key, { key, name: baseOf(key), audio: [], images: (dirs.get(key) || { images: [] }).images.slice() });
      const g = groups.get(key);
      for (const e of v.audio) g.audio.push(Object.assign({ disc: disc && key !== d ? +disc[2] : 0 }, e));
      if (key !== d) g.images.push(...v.images);
    }
    return Array.from(groups.values());
  }

  function signature(g) {
    return RC.hash(RC.Tags.VERSION + '|' + g.audio.map(e => e.path + ':' + e.file.size + (e.file.remote ? ':' + e.file.lastModified : '')).sort().join('|'));
  }

  // Reads one track's tags and length.
  async function readTrack(e) {
    const tags = await RC.Tags.read(e.file);
    const duration = tags.duration || await probe(e.file);
    // No length from the server can mean the connection dropped, which this read reports.
    if (!duration && e.file.remote) await e.file.part(0, 1);
    const chapters = tags.chapters.filter(c => !duration || c.start < duration);
    return {
      tags,
      track: {
        path: e.path, size: e.file.size, title: tags.title || stem(e.path), artist: tags.artist || '',
        duration: duration || 0, chapters: chapters.length > 1 ? chapters : []
      }
    };
  }

  // A record's details from the tracks read so far.
  function compose(g, rows) {
    rows.sort((a, b) => (a.tags.disc || a.e.disc || 1) - (b.tags.disc || b.e.disc || 1) || (a.tags.track || 9999) - (b.tags.track || 9999) || RC.natural(a.e.path, b.e.path));
    const artists = new Set(rows.map(r => r.tags.artist).filter(Boolean));
    const rec = {
      id: idOf(g), kind: 'folder', key: g.key,
      title: mostCommon(rows.map(r => r.tags.album)) || (g.audio.length === 1 && g.key.indexOf('/') < 0 ? rows[0].tags.title || g.name : g.name),
      artist: mostCommon(rows.map(r => r.tags.albumArtist)) || (artists.size > 2 && rows.length > 2 ? 'Various artists' : mostCommon(rows.map(r => r.tags.artist))),
      year: mostCommon(rows.map(r => r.tags.year)), genre: mostCommon(rows.map(r => r.tags.genre)),
      tracks: rows.map(r => r.track), sig: signature(g)
    };
    rec.duration = rec.tracks.reduce((s, t) => s + (t.duration || 0), 0);
    return rec;
  }

  async function coverOf(g, rows) {
    const pic = rows.find(r => r.tags.picture);
    try {
      if (pic) return await RC.shrinkImage(new Blob([pic.tags.picture.data], { type: pic.tags.picture.type }));
      if (g.images.length) {
        const best = g.images.find(e => /(^|\/)(cover|folder|front)\.[a-z]+$/i.test(e.path)) || g.images.slice().sort((a, b) => b.file.size - a.file.size)[0];
        return await RC.shrinkImage(best.file.remote ? await best.file.blob() : best.file);
      }
    } catch (e) { if (e.offline) throw e; }
    return null;
  }

  function idOf(g) { return 'f' + RC.hash(g.key.toLowerCase()); }

  function tracksKey(tracks) { return tracks.map(t => baseOf(t.path).toLowerCase() + ':' + t.size).sort().join('|'); }

  // Moves an old record's listening data, chosen cover and place to the record that replaces it.
  async function handOver(old, target) {
    const last = RC.settings.lastRecord === old.id;
    if (RC.Player.current() === old.id) { await RC.Player.save(true); RC.Player.eject(old.id); }
    const st = await RC.DB.get('state', old.id);
    if (st && !(await RC.DB.get('state', target.id))) await RC.DB.put('state', Object.assign(st, { id: target.id }));
    const cv = await RC.DB.get('covers', old.id);
    if (cv && cv.custom) await RC.DB.put('covers', Object.assign(cv, { id: target.id }));
    await RC.DB.removeRecord(old.id);
    if (last) { RC.settings.lastRecord = target.id; RC.settings.save(); }
  }

  // Changes to stored records run one after another.
  let turn = Promise.resolve();
  function exclusive(fn) {
    const p = turn.then(fn);
    turn = p.catch(() => {});
    return p;
  }

  // Track entries from the file names alone, until the files are read.
  function outlineTracks(g) {
    return g.audio.slice().sort((a, b) => (a.disc || 1) - (b.disc || 1) || RC.natural(a.path, b.path))
      .map(e => ({ path: e.path, size: e.file.size, title: stem(e.path), artist: '', duration: 0, chapters: [], unread: true }));
  }

  // Where each track of one list sits in another, by path; a track that is not there gives the nearest place, or missing(i).
  function mover(from, to, missing) {
    if (from.length === to.length && from.every((t, i) => t.path.toLowerCase() === to[i].path.toLowerCase())) return i => i;
    const at = new Map(to.map((t, i) => [t.path.toLowerCase(), i]));
    return i => {
      const n = from[i] && at.get(from[i].path.toLowerCase());
      return n !== undefined ? n : missing ? missing(i) : Math.max(0, Math.min(i, to.length - 1));
    };
  }

  // Keeps a position and bookmarks on their tracks when the order changes.
  function moveMarks(st, move) {
    if (st.position) st.position.track = move(st.position.track);
    for (const b of st.bookmarks || []) b.track = move(b.track);
    if (st.bookmarks) st.bookmarks.sort((a, b) => a.track - b.track || a.time - b.time);
    return st;
  }

  // Puts a folder on the shelf before its files are read; returns its record and whether the folder is new or changed.
  async function outline(g, ex, spare, order) {
    const id = idOf(g), sig = signature(g);
    if (ex) {
      const [rec] = await RC.DB.patchRecord(id, (x, st) => {
        const old = x.tracks;
        if (x.draft && x.want !== sig) x.tracks = outlineTracks(g);
        Object.assign(x, { missing: false, want: sig });
        return [x, st && moveMarks(st, mover(old, x.tracks))];
      });
      return { rec, changed: ex.want !== sig };
    }
    const tracks = outlineTracks(g);
    const moved = spare.get(tracksKey(tracks));
    if (!moved) {
      const rec = {
        id, kind: 'folder', key: g.key, title: g.name, artist: '', year: '', genre: '', tracks, duration: 0,
        sig: '', want: sig, draft: true, order, addedAt: Date.now()
      };
      await RC.DB.put('records', rec);
      return { rec, changed: true };
    }
    spare.delete(tracksKey(tracks));
    const rec = Object.assign({}, moved, { id, key: g.key, want: sig, missing: false });
    rec.tracks = moved.tracks.map(t => {
      const i = tracks.findIndex(x => x.size === t.size && baseOf(x.path).toLowerCase() === baseOf(t.path).toLowerCase());
      return Object.assign({}, t, { path: tracks.splice(i, 1)[0].path });
    });
    await RC.DB.put('records', rec);
    const cover = await RC.DB.get('covers', moved.id);
    if (cover) await RC.DB.put('covers', Object.assign(cover, { id }));
    await handOver(moved, rec);
    for (let i = 0; i < rec.tracks.length; i++) await RC.Files.moveCopy(moved.tracks[i].path, rec.tracks[i].path);
    return { rec, changed: true, moved: moved.id };
  }

  // Stores a cover from the files; returns whether it differs from the one before.
  async function saveCover(id, cover) {
    const old = await RC.DB.get('covers', id);
    if (!cover) {
      if (!old || old.custom) return false;
      await RC.DB.del('covers', id);
      return true;
    }
    const orig = { buf: cover.buf, type: cover.type };
    const was = old && old.orig ? new Uint8Array(old.orig.buf) : [], now = new Uint8Array(cover.buf);
    if (was.length === now.length && now.every((v, i) => v === was[i])) return false;
    await RC.DB.put('covers', old && old.custom ? Object.assign(old, { orig }) : { id, buf: cover.buf, type: cover.type, orig });
    return !(old && old.custom);
  }

  // Stores a record whose files have all been read, keeping its place and the listener's own changes.
  async function save(g, rows) {
    const rec = compose(g, rows);
    const cover = await coverOf(g, rows);
    return exclusive(async () => {
      const done = await RC.DB.patchRecord(rec.id, (x, st) => {
        if (!x) return null;
        Object.assign(rec, { order: x.order, addedAt: x.addedAt, want: rec.sig });
        if (x.place) rec.place = x.place;
        if (x.keep) rec.keep = true;
        if (x.edited) Object.assign(rec, { title: x.title, artist: x.artist, year: x.year, edited: true });
        return [rec, st && moveMarks(st, mover(x.tracks, rec.tracks))];
      });
      if (!done) return;
      const newCover = await saveCover(rec.id, cover);
      notify(rec, newCover);
      await fillMixes(rec);
    });
  }

  // Gives mix tracks that were added before their file was read their details.
  async function fillMixes(rec) {
    const byPath = new Map(rec.tracks.map(t => [t.path.toLowerCase(), t]));
    for (const m of await RC.DB.all('records')) {
      if (m.kind !== 'mix' || !m.tracks.some(t => t.unread && byPath.has(t.path.toLowerCase()))) continue;
      const mix = await RC.DB.patch('records', m.id, x => {
        if (!x) return null;
        x.tracks = x.tracks.map(t => t.unread && byPath.has(t.path.toLowerCase()) ? JSON.parse(JSON.stringify(byPath.get(t.path.toLowerCase()))) : t);
        x.duration = x.tracks.reduce((s, t) => s + (t.duration || 0), 0);
        return x;
      });
      if (mix) notify(mix, false);
    }
  }

  let listener = null;
  function notify(rec, newCover) { if (listener) listener(rec, newCover); }

  // Reading from the media server goes on in the background: the opened record first, then one track of each new record, then the rest.

  const AT_ONCE = 4;
  let jobs = [];
  let active = 0;
  let halted = false;
  let run = 0;
  let front = null;

  function pick() {
    const open = j => j.left.length || (j.ready && !j.saving);
    return jobs.find(j => j.id === front && open(j)) || jobs.find(j => j.peek && j.left.length) || jobs.find(open);
  }

  function pump() {
    while (!halted && active < AT_ONCE) {
      const job = pick();
      if (!job) return;
      active++;
      const from = run;
      step(job).catch(err => {
        if (err.offline) { if (from === run) halted = true; return; }
        console.error(err);
        jobs = jobs.filter(j => j !== job);
      }).then(() => { active--; pump(); });
    }
  }

  async function step(job) {
    if (job.left.length) {
      const peek = job.peek;
      const e = job.left.shift();
      job.peek = false;
      job.busy++;
      let row;
      try { row = Object.assign({ e }, await readTrack(e)); }
      catch (err) { job.left.unshift(e); job.peek = peek; throw err; }
      finally { job.busy--; }
      if (row.tags.picture) {
        // One cover picture is kept per record: the earliest track's.
        if (job.pic && job.pic.e.at < e.at) delete row.tags.picture;
        else { if (job.pic) delete job.pic.tags.picture; job.pic = row; }
      }
      job.rows.push(row);
      job.ready = !job.left.length && !job.busy;
      if (peek && !job.ready) await savePeek(job, [row]);
    }
    if (!job.ready || job.saving || !jobs.includes(job)) return;
    job.saving = true;
    try { await save(job.g, job.rows); }
    finally { job.saving = false; }
    jobs = jobs.filter(j => j !== job);
  }

  // Shows a new record's title, artist and cover from its first track.
  async function savePeek(job, rows) {
    const { title, artist, year } = compose(job.g, rows);
    const cover = await coverOf(job.g, rows);
    await exclusive(async () => {
      const rec = await RC.DB.patch('records', job.id, x => x && x.draft && x.want === job.sig ? Object.assign(x, x.edited ? {} : { title, artist, year }, { peeked: job.sig }) : null);
      if (rec) notify(rec, cover ? await saveCover(rec.id, cover) : false);
    });
  }

  // Lines up the records to read; ones already part read carry on.
  function queue(list) {
    const had = new Map(jobs.map(j => [j.id + j.sig, j]));
    jobs = list.sort((a, b) => a.rec.order - b.rec.order).map(({ g, rec }) => {
      const sig = signature(g), old = had.get(rec.id + sig);
      if (old) return old;
      const at = new Map(outlineTracks(g).map((t, i) => [t.path, i]));
      const left = g.audio.map(e => Object.assign(e, { at: at.get(e.path) })).sort((a, b) => a.at - b.at);
      return { id: rec.id, g, sig, left, rows: [], busy: 0, peek: !!rec.draft && rec.peeked !== sig, ready: false, saving: false, pic: null };
    });
    halted = false;
    run++;
    pump();
  }

  // Brings the stored records in line with the collection; returns the ids of records that are new or changed.
  // Files in a folder are read before it returns; files on the media server are read afterwards, in the background.
  async function sync(entries, onProgress) {
    const groups = group(entries);
    const remote = entries.some(e => e.file.remote);
    const todo = [];
    const changed = [];
    if (!remote) stop();
    await exclusive(async () => {
      const all = await RC.DB.all('records');
      const byId = new Map(all.map(r => [r.id, r]));
      let order = all.reduce((mx, r) => Math.max(mx, r.order || 0), -1) + 1;
      const present = new Set(groups.map(idOf));
      const removed = new Set();
      // Records whose folder is gone, to match with a new folder that holds the same files.
      const spare = new Map(all.filter(r => r.kind === 'folder' && !present.has(r.id)).map(r => [tracksKey(r.tracks), r]));
      for (const g of groups) {
        const ex = byId.get(idOf(g));
        if (ex && ex.sig === signature(g)) {
          if (ex.missing) await RC.DB.patch('records', ex.id, x => Object.assign(x, { missing: false }));
          continue;
        }
        const o = await outline(g, ex, spare, order++);
        todo.push({ g, rec: o.rec });
        if (o.changed) changed.push(o.rec.id);
        if (o.moved) removed.add(o.moved);
      }
      for (const r of all) {
        if (r.kind === 'folder' && !present.has(r.id) && !removed.has(r.id) && !r.missing) {
          await RC.DB.patch('records', r.id, x => x && Object.assign(x, { missing: true }));
        }
      }
      await migrate();
      await followMixes();
    });
    if (remote) { queue(todo); return changed; }
    for (let i = 0; i < todo.length; i++) {
      onProgress && onProgress(i + 1, todo.length);
      const rows = [];
      for (const e of todo[i].g.audio) rows.push(Object.assign({ e }, await readTrack(e)));
      await save(todo[i].g, rows);
    }
    return changed;
  }

  // Ends background reading, for when the media server is no longer used.
  function stop() { jobs = []; }

  // Points mix tracks at files that have moved, so they are still known with no connection.
  async function followMixes() {
    for (const mix of await RC.DB.all('records')) {
      if (mix.kind !== 'mix') continue;
      let changed = false;
      for (const t of mix.tracks) {
        const e = RC.Files.find(t);
        if (e && e.path !== t.path && e.file.size === t.size) { t.path = e.path; changed = true; }
      }
      if (changed) await RC.DB.put('records', mix);
    }
  }

  // Version 1 records were added by hand: ones that match a folder hand their listening data over, the rest become mixes.
  async function migrate() {
    const all = await RC.DB.all('records');
    const olds = all.filter(r => !r.kind);
    if (!olds.length) return;
    const folders = new Map(all.filter(r => r.kind === 'folder').map(r => [tracksKey(r.tracks), r]));
    for (const old of olds) {
      const target = folders.get(tracksKey(old.tracks));
      if (target) {
        target.order = old.order;
        await RC.DB.put('records', target);
        await handOver(old, target);
      } else {
        old.kind = 'mix';
        old.tracks = old.tracks.map(t => { const e = RC.Files.find(t); return e ? Object.assign(t, { path: e.path }) : t; });
        delete old.copied;
        delete old.folder;
        await RC.DB.put('records', old);
      }
    }
    for (const l of await RC.DB.all('links')) if (l.id !== 'collection' && l.id !== 'server') await RC.DB.del('links', l.id);
    await RC.DB.clear('copies');
  }

  return {
    sync, readTrack, stem, stop, exclusive, mover, moveMarks,
    onRead: fn => { listener = fn; },
    // Has a record read before the others.
    first: id => { front = id; },
    left: () => jobs.length,
    interrupted: () => halted && jobs.length > 0
  };
})();
