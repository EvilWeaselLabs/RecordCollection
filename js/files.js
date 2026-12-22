'use strict';

// The collection is one folder of audio, read in place, or a media server.
// Tracks downloaded from the server are stored on this device, one copy for every record that uses them.
// Chrome and Edge keep the folder between launches; other browsers have it chosen again at each launch.
RC.Files = (function () {
  const iOS = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  // iOS version from the user agent; null for iPads that report a Mac.
  const iosVersion = (m => m ? +m[1] + +m[2] / 100 : null)(/(?:iPhone|iPad|iPod).*? OS (\d+)_(\d+)/.exec(navigator.userAgent));
  const canKeep = 'showDirectoryPicker' in window;
  // iOS Safari picks folders from 18.4.
  const canFolder = canKeep || ('webkitdirectory' in document.createElement('input') && (!iOS || iosVersion == null || iosVersion >= 18.04));
  // On iOS, image or video types make the picker offer Photos and the camera instead of going to Files.
  const ACCEPT = iOS
    ? ['audio/*'].concat(RC.AUDIO_EXT.filter(e => e !== 'mp4' && e !== 'webm').map(e => '.' + e))
    : RC.AUDIO_EXT.map(e => '.' + e).concat('audio/*');
  const ROOT = 'collection';

  let byPath = new Map();
  let byName = new Map();
  let rootName = '';
  let connected = false;

  async function walk(dir, prefix, out, depth) {
    for await (const [name, h] of dir.entries()) {
      if (name.startsWith('.')) continue;
      if (h.kind === 'directory') { if (depth < 8) await walk(h, prefix + name + '/', out, depth + 1); }
      else if (RC.isAudio(name) || RC.isImage(name)) out.push({ path: prefix + name, file: await h.getFile() });
    }
    return out;
  }

  function inputPick(folder) {
    return new Promise(resolve => {
      const input = RC.h('input', { type: 'file', multiple: true, accept: folder ? null : ACCEPT.join(',') });
      if (folder) input.webkitdirectory = true;
      input.style.display = 'none';
      document.body.append(input);
      let done = false;
      const finish = v => { if (!done) { done = true; input.remove(); resolve(v); } };
      input.addEventListener('change', () => finish(Array.from(input.files)));
      input.addEventListener('cancel', () => finish(null));
      input.click();
    });
  }

  async function storedRoot() {
    const l = await RC.DB.get('links', ROOT);
    return l && l.dir ? l.dir : null;
  }

  // 'ready': the kept folder opens without asking; 'allow': it needs a tap to allow; 'choose': a folder must be chosen.
  async function status() {
    const dir = canKeep ? await storedRoot() : null;
    if (!dir) return { state: 'choose' };
    const p = await dir.queryPermission({ mode: 'read' });
    return { state: p === 'granted' ? 'ready' : 'allow', name: dir.name };
  }

  // Reads the collection folder; mode is 'ready', 'allow' or 'choose'. Returns its entries, or null when cancelled.
  async function connect(mode, onRead) {
    let entries;
    if (canKeep) {
      let dir = mode === 'choose' ? null : await storedRoot();
      if (dir && mode === 'allow' && (await dir.requestPermission({ mode: 'read' })) !== 'granted') return null;
      if (!dir) {
        try { dir = await window.showDirectoryPicker({ id: 'collection', mode: 'read' }); }
        catch (e) { if (e.name === 'AbortError') return null; throw e; }
        await RC.DB.put('links', { id: ROOT, dir });
      }
      onRead && onRead();
      rootName = dir.name;
      entries = await walk(dir, '', [], 0);
    } else {
      const files = await inputPick(true);
      if (!files || !files.length) return null;
      onRead && onRead();
      rootName = (files[0].webkitRelativePath || '').split('/')[0];
      entries = files.filter(f => RC.isAudio(f.name) || RC.isImage(f.name))
        .map(f => ({ path: (f.webkitRelativePath || f.name).split('/').slice(1).join('/') || f.name, file: f }));
    }
    return index(entries);
  }

  // Reads the list of files from the media server instead of a folder.
  async function connectServer() {
    const entries = (await RC.Server.list()).filter(e => RC.isAudio(e.path) || RC.isImage(e.path));
    rootName = '';
    return index(entries);
  }

  function index(entries) {
    byPath = new Map();
    byName = new Map();
    for (const e of entries) {
      if (!RC.isAudio(e.path)) continue;
      byPath.set(e.path.toLowerCase(), e);
      const k = e.path.split('/').pop().toLowerCase();
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k).push(e);
    }
    connected = true;
    return entries;
  }

  // Finds a track in the collection by its path, then by name and size, then by a name only one file has.
  function find(t) {
    const e = byPath.get(t.path.toLowerCase());
    if (e) return e;
    const list = byName.get(t.path.split('/').pop().toLowerCase()) || [];
    return list.find(x => x.file.size === t.size) || (list.length === 1 ? list[0] : null);
  }

  // Downloaded copies, keyed by path, size and date.

  let copies = new Map();

  function copyKey(path, file) { return [path.toLowerCase(), file.size, file.lastModified].join('\n'); }

  async function loadCopies() {
    copies = new Map((await RC.DB.keys('copies')).filter(k => k.includes('\n')).map(k => [k.split('\n')[0], k]));
  }

  function pathOf(t) { const e = find(t); return (e ? e.path : t.path).toLowerCase(); }
  function copyOf(t) { return copies.get(pathOf(t)); }

  // Whether the track's copy differs from the file now on the server.
  function outdated(t) {
    const e = find(t), k = copyOf(t);
    return !!(e && e.file.remote && k && k !== copyKey(e.path, e.file));
  }

  async function keep(e, blob) {
    const id = copyKey(e.path, e.file), old = copies.get(e.path.toLowerCase());
    await RC.DB.put('copies', { id, blob });
    if (old && old !== id) await RC.DB.del('copies', old);
    copies.set(e.path.toLowerCase(), id);
  }

  // A track's file moved on the server: its copy follows.
  async function moveCopy(from, to) {
    from = from.toLowerCase();
    to = to.toLowerCase();
    const k = copies.get(from);
    if (!k || from === to || copies.has(to)) return;
    const c = await RC.DB.get('copies', k);
    const id = [to].concat(k.split('\n').slice(1)).join('\n');
    await RC.DB.put('copies', { id, blob: c.blob });
    await RC.DB.del('copies', k);
    copies.delete(from);
    copies.set(to, id);
  }

  // Deletes every copy that none of these records uses.
  async function keepOnly(records) {
    const used = new Set(records.flatMap(r => r.tracks.map(pathOf)));
    const gone = Array.from(copies.keys()).filter(p => !used.has(p));
    await RC.DB.delMany('copies', gone.map(p => copies.get(p)));
    gone.forEach(p => copies.delete(p));
  }

  // The file for each track: from the folder, the copy on this device or the server; null where there is none.
  function resolve(rec) {
    return Promise.all(rec.tracks.map(async t => {
      const e = find(t);
      if (e && !e.file.remote) return e.file;
      const k = copyOf(t);
      const c = k && await RC.DB.get('copies', k);
      return c ? c.blob : e ? e.file : null;
    }));
  }

  // An address the audio element can play.
  function urlFor(file) { return file.remote ? file.url : URL.createObjectURL(file); }

  // Picks audio files and finds each in the collection; returns the matched entries and how many were not found.
  async function pickTracks() {
    let files;
    if ('showOpenFilePicker' in window) {
      try {
        const hs = await window.showOpenFilePicker({ id: 'collection', multiple: true, types: [{ description: 'Audio', accept: { 'audio/*': RC.AUDIO_EXT.map(e => '.' + e) } }] });
        files = await Promise.all(hs.map(h => h.getFile()));
      } catch (e) { if (e.name === 'AbortError') return null; throw e; }
    } else {
      files = await inputPick(false);
      if (!files) return null;
    }
    const found = [];
    let missing = 0;
    for (const f of files.sort((a, b) => RC.natural(a.name, b.name))) {
      const e = find({ path: f.name, size: f.size });
      if (e && e.file.size === f.size) found.push(e); else missing++;
    }
    return { found, missing };
  }

  return {
    iOS, canKeep, canFolder, status, connect, connectServer, find, resolve, urlFor, pickTracks,
    loadCopies, copyOf, outdated, keep, moveCopy, keepOnly,
    isConnected: () => connected, rootName: () => rootName
  };
})();
