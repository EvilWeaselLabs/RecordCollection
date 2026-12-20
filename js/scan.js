'use strict';

// Turns the collection folder into records: each folder of audio is one record, disc folders join their parent,
// and audio files at the top level are records of their own. Unchanged records are not read again.
RC.Scan = (function () {
  const DISC = /^(cd|disc|disk|side|part)\s*[-_.]?\s*(\d+)\b/i;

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
    return RC.hash(RC.Tags.VERSION + '|' + g.audio.map(e => e.path + ':' + e.file.size).sort().join('|'));
  }

  // Reads one track's tags and length.
  async function readTrack(e) {
    const [tags, duration] = await Promise.all([RC.Tags.read(e.file), probe(e.file)]);
    const chapters = tags.chapters.filter(c => !duration || c.start < duration);
    return {
      tags,
      track: {
        path: e.path, size: e.file.size, title: tags.title || stem(e.path), artist: tags.artist || '',
        duration: duration || 0, chapters: chapters.length > 1 ? chapters : []
      }
    };
  }

  async function build(g) {
    const rows = [];
    for (const e of g.audio) rows.push(Object.assign({ e }, await readTrack(e)));
    rows.sort((a, b) => (a.tags.disc || a.e.disc || 1) - (b.tags.disc || b.e.disc || 1) || (a.tags.track || 9999) - (b.tags.track || 9999) || RC.natural(a.e.path, b.e.path));
    const single = rows.length === 1;
    const artists = new Set(rows.map(r => r.tags.artist).filter(Boolean));
    const rec = {
      id: 'f' + RC.hash(g.key.toLowerCase()), kind: 'folder', key: g.key,
      title: mostCommon(rows.map(r => r.tags.album)) || (single && g.key.indexOf('/') < 0 ? rows[0].tags.title || g.name : g.name),
      artist: mostCommon(rows.map(r => r.tags.albumArtist)) || (artists.size > 2 && rows.length > 2 ? 'Various artists' : mostCommon(rows.map(r => r.tags.artist))),
      year: mostCommon(rows.map(r => r.tags.year)), genre: mostCommon(rows.map(r => r.tags.genre)),
      tracks: rows.map(r => r.track), sig: signature(g)
    };
    rec.duration = rec.tracks.reduce((s, t) => s + (t.duration || 0), 0);
    let cover = null;
    const pic = rows.find(r => r.tags.picture);
    try {
      if (pic) cover = await RC.shrinkImage(new Blob([pic.tags.picture.data], { type: pic.tags.picture.type }));
      else if (g.images.length) {
        const best = g.images.find(e => /(^|\/)(cover|folder|front)\.[a-z]+$/i.test(e.path)) || g.images.slice().sort((a, b) => b.file.size - a.file.size)[0];
        cover = await RC.shrinkImage(best.file);
      }
    } catch (e) { cover = null; }
    return { rec, cover };
  }

  // Brings the stored records in line with the folder; returns how many records are new or changed.
  async function sync(entries, onProgress) {
    const groups = group(entries);
    const all = await RC.DB.all('records');
    const byId = new Map(all.map(r => [r.id, r]));
    let order = all.reduce((mx, r) => Math.max(mx, r.order || 0), -1) + 1;
    const seen = new Set();
    const todo = [];
    for (const g of groups) {
      const id = 'f' + RC.hash(g.key.toLowerCase());
      seen.add(id);
      const ex = byId.get(id);
      if (ex && ex.sig === signature(g)) {
        if (ex.missing) { ex.missing = false; await RC.DB.put('records', ex); }
      } else todo.push(g);
    }
    for (let i = 0; i < todo.length; i++) {
      onProgress && onProgress(i + 1, todo.length);
      const { rec, cover } = await build(todo[i]);
      const ex = byId.get(rec.id);
      rec.order = ex ? ex.order : order++;
      rec.addedAt = ex ? ex.addedAt : Date.now();
      if (ex && ex.place) rec.place = ex.place;
      if (ex && ex.edited) Object.assign(rec, { title: ex.title, artist: ex.artist, year: ex.year, edited: true });
      await RC.DB.put('records', rec);
      const old = await RC.DB.get('covers', rec.id);
      if (cover) {
        const orig = { buf: cover.buf, type: cover.type };
        await RC.DB.put('covers', old && old.custom ? Object.assign(old, { orig }) : { id: rec.id, buf: cover.buf, type: cover.type, orig });
      } else if (old && !old.custom) await RC.DB.del('covers', rec.id);
    }
    for (const r of all) {
      if (r.kind === 'folder' && !seen.has(r.id) && !r.missing) { r.missing = true; await RC.DB.put('records', r); }
    }
    await migrate();
    return todo.length;
  }

  // Version 1 records were added by hand: ones that match a folder hand their listening data over, the rest become mixes.
  async function migrate() {
    const all = await RC.DB.all('records');
    const olds = all.filter(r => !r.kind);
    if (!olds.length) return;
    const setKey = r => r.tracks.map(t => baseOf(t.path).toLowerCase() + ':' + t.size).sort().join('|');
    const folders = new Map(all.filter(r => r.kind === 'folder').map(r => [setKey(r), r]));
    for (const old of olds) {
      const target = folders.get(setKey(old));
      if (target) {
        const st = await RC.DB.get('state', old.id);
        if (st && !(await RC.DB.get('state', target.id))) await RC.DB.put('state', Object.assign(st, { id: target.id }));
        const cv = await RC.DB.get('covers', old.id);
        if (cv && cv.custom) await RC.DB.put('covers', Object.assign(cv, { id: target.id }));
        target.order = old.order;
        await RC.DB.put('records', target);
        await RC.DB.removeRecord(old.id);
        if (RC.settings.lastRecord === old.id) { RC.settings.lastRecord = target.id; RC.settings.save(); }
      } else {
        old.kind = 'mix';
        old.tracks = old.tracks.map(t => { const e = RC.Files.find(t); return e ? Object.assign(t, { path: e.path }) : t; });
        delete old.copied;
        delete old.folder;
        await RC.DB.put('records', old);
      }
    }
    for (const l of await RC.DB.all('links')) if (l.id !== 'collection') await RC.DB.del('links', l.id);
    await RC.DB.clear('copies');
  }

  return { sync, readTrack, stem };
})();
