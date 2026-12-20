'use strict';

// Finds audio files without copying them.
// Where the browser can keep file and folder handles, records stay linked across launches.
// Elsewhere files picked in this session are held in memory, and a record can optionally keep a copy on the device.
RC.Files = (function () {
  const session = new Map();
  const iOS = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const canPickFolder = 'showDirectoryPicker' in window;
  const canPickFiles = 'showOpenFilePicker' in window;
  const canLink = canPickFolder || canPickFiles;
  // iOS version from the user agent; null for iPads that report a Mac.
  const iosVersion = (m => m ? +m[1] + +m[2] / 100 : null)(/(?:iPhone|iPad|iPod).*? OS (\d+)_(\d+)/.exec(navigator.userAgent));
  // iOS Safari picks folders from 18.4.
  const canFolder = canPickFolder || ('webkitdirectory' in document.createElement('input') && (!iOS || iosVersion == null || iosVersion >= 18.04));
  // On iOS, image or video types make the picker offer Photos and the camera instead of going to Files.
  const ACCEPT = iOS
    ? ['audio/*'].concat(RC.AUDIO_EXT.filter(e => e !== 'mp4' && e !== 'webm').map(e => '.' + e))
    : RC.AUDIO_EXT.map(e => '.' + e).concat(RC.IMAGE_EXT.map(e => '.' + e), 'audio/*');

  class NeedFiles extends Error {
    constructor(msg) { super(msg || 'Files not available'); this.needFiles = true; }
  }

  // Entries are { path, file, handle? }; a group is one record's worth: { name, dir?, entries }.

  async function walk(dir, prefix, out, depth) {
    for await (const [name, h] of dir.entries()) {
      if (name.startsWith('.')) continue;
      if (h.kind === 'directory') { if (depth < 4) await walk(h, prefix + name + '/', out, depth + 1); }
      else if (RC.isAudio(name) || RC.isImage(name)) out.push({ path: prefix + name, handle: h, file: await h.getFile() });
    }
    return out;
  }

  function inputPick(opts) {
    return new Promise(resolve => {
      const input = RC.h('input', { type: 'file', multiple: true, accept: opts.folder ? null : ACCEPT.join(',') });
      if (opts.folder) input.webkitdirectory = true;
      input.style.display = 'none';
      document.body.append(input);
      let done = false;
      const finish = v => { if (!done) { done = true; input.remove(); resolve(v); } };
      input.addEventListener('change', () => finish(Array.from(input.files)));
      input.addEventListener('cancel', () => finish(null));
      input.click();
    });
  }

  async function pickFolder() {
    if (canPickFolder) {
      let dir;
      try { dir = await window.showDirectoryPicker({ id: 'records', mode: 'read' }); }
      catch (e) { if (e.name === 'AbortError') return null; throw e; }
      return [{ name: dir.name, dir, entries: await walk(dir, '', [], 0) }];
    }
    const files = await inputPick({ folder: true });
    if (!files || !files.length) return null;
    const root = (files[0].webkitRelativePath || '').split('/')[0];
    const entries = files.filter(f => RC.isAudio(f.name) || RC.isImage(f.name))
      .map(f => ({ path: (f.webkitRelativePath || f.name).split('/').slice(1).join('/') || f.name, file: f }));
    return [{ name: root, entries }];
  }

  async function pickFiles() {
    if (canPickFiles) {
      let handles;
      try {
        handles = await window.showOpenFilePicker({
          id: 'records', multiple: true,
          types: [{ description: 'Audio and pictures', accept: { 'audio/*': RC.AUDIO_EXT.map(e => '.' + e), 'image/*': RC.IMAGE_EXT.map(e => '.' + e) } }]
        });
      } catch (e) { if (e.name === 'AbortError') return null; throw e; }
      const entries = [];
      for (const h of handles) entries.push({ path: h.name, handle: h, file: await h.getFile() });
      return [{ name: '', entries }];
    }
    const files = await inputPick({ folder: false });
    if (!files || !files.length) return null;
    return [{ name: '', entries: files.map(f => ({ path: f.name, file: f })) }];
  }

  // Each dropped folder becomes a record; loose dropped files together make one more.
  async function fromDrop(dt) {
    const items = Array.from(dt.items || []).filter(i => i.kind === 'file');
    const viaHandle = items.length && 'getAsFileSystemHandle' in items[0];
    const pending = items.map(i => viaHandle ? i.getAsFileSystemHandle() : Promise.resolve(i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
    const plain = items.map(i => i.getAsFile());
    const groups = [];
    const loose = { name: '', entries: [] };
    for (let k = 0; k < pending.length; k++) {
      let h = null;
      try { h = await pending[k]; } catch (e) { h = null; }
      if (h && viaHandle) {
        if (h.kind === 'directory') groups.push({ name: h.name, dir: h, entries: await walk(h, '', [], 0) });
        else if (RC.isAudio(h.name) || RC.isImage(h.name)) loose.entries.push({ path: h.name, handle: h, file: await h.getFile() });
      } else if (h && h.isDirectory) {
        groups.push({ name: h.name, entries: await walkEntry(h, '', [], 0) });
      } else if (plain[k] && (RC.isAudio(plain[k].name) || RC.isImage(plain[k].name))) {
        loose.entries.push({ path: plain[k].name, file: plain[k] });
      }
    }
    if (loose.entries.length) groups.push(loose);
    return groups;
  }

  async function walkEntry(dirEntry, prefix, out, depth) {
    const reader = dirEntry.createReader();
    for (;;) {
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const e of batch) {
        if (e.name.startsWith('.')) continue;
        if (e.isDirectory) { if (depth < 4) await walkEntry(e, prefix + e.name + '/', out, depth + 1); }
        else if (RC.isAudio(e.name) || RC.isImage(e.name)) out.push({ path: prefix + e.name, file: await new Promise((res, rej) => e.file(res, rej)) });
      }
    }
    return out;
  }

  // Remembers where a new record's tracks live.
  async function remember(rec, group, tracks) {
    session.set(rec.id, tracks.map(t => t.file));
    if (group.dir) await RC.DB.put('links', { id: rec.id, dir: group.dir, files: null });
    else if (tracks.every(t => t.handle)) await RC.DB.put('links', { id: rec.id, dir: null, files: tracks.map(t => t.handle) });
  }

  async function permitted(handle, interactive) {
    if (!handle.queryPermission) return true;
    if ((await handle.queryPermission({ mode: 'read' })) === 'granted') return true;
    if (!interactive) return false;
    try { return (await handle.requestPermission({ mode: 'read' })) === 'granted'; } catch (e) { return false; }
  }

  async function fromDir(dir, path) {
    const parts = path.split('/');
    let d = dir;
    for (let i = 0; i < parts.length - 1; i++) d = await d.getDirectoryHandle(parts[i]);
    return (await d.getFileHandle(parts[parts.length - 1])).getFile();
  }

  // Returns a File for each track, in order; throws NeedFiles when they must be found again.
  async function resolve(rec, interactive) {
    const held = session.get(rec.id);
    if (held && held.length === rec.tracks.length) return held;
    if (rec.copied) {
      const out = [];
      for (let i = 0; i < rec.tracks.length; i++) {
        const c = await RC.DB.get('copies', rec.id + '/' + i);
        if (!c) { out.length = 0; break; }
        out.push(c.blob);
      }
      if (out.length) { session.set(rec.id, out); return out; }
    }
    const link = await RC.DB.get('links', rec.id);
    if (!link) throw new NeedFiles();
    const out = [];
    try {
      if (link.dir) {
        if (!(await permitted(link.dir, interactive))) throw new NeedFiles('Permission needed');
        for (const t of rec.tracks) out.push(await fromDir(link.dir, t.path));
      } else {
        for (const h of link.files) {
          if (!(await permitted(h, interactive))) throw new NeedFiles('Permission needed');
          out.push(await h.getFile());
        }
      }
    } catch (e) {
      if (e.needFiles) throw e;
      throw new NeedFiles(e.name === 'NotFoundError' ? 'Files have moved' : e.message);
    }
    session.set(rec.id, out);
    return out;
  }

  // True when playing needs no prompt and no picking.
  async function ready(rec) {
    if (session.has(rec.id) || rec.copied) return true;
    const link = await RC.DB.get('links', rec.id);
    if (!link) return false;
    const h = link.dir || (link.files && link.files[0]);
    return !!h && (!h.queryPermission || (await h.queryPermission({ mode: 'read' })) === 'granted');
  }

  async function linked(rec) { return !!(await RC.DB.get('links', rec.id)); }

  // Matches picked files to a record's tracks by path, then by name and size, then by name.
  async function relink(rec) {
    const groups = canPickFolder ? await pickFolder() : await (canFolder ? pickFolder() : pickFiles());
    if (!groups) return null;
    const entries = groups.flatMap(g => g.entries).filter(e => RC.isAudio(e.path));
    const used = new Set();
    const base = p => p.split('/').pop().toLowerCase();
    const pick = test => { const e = entries.find(x => !used.has(x) && test(x)); if (e) used.add(e); return e; };
    const found = rec.tracks.map(t =>
      pick(e => e.path.toLowerCase() === t.path.toLowerCase()) ||
      pick(e => base(e.path) === base(t.path) && e.file.size === t.size) ||
      pick(e => base(e.path) === base(t.path)) || null);
    const n = found.filter(Boolean).length;
    if (n < rec.tracks.length) return { matched: n, total: rec.tracks.length };
    session.set(rec.id, found.map(e => e.file));
    const g = groups[0];
    if (g.dir && found.every(e => e.handle)) {
      const paths = found.map(e => e.path);
      if (paths.some((p, i) => p !== rec.tracks[i].path)) {
        rec.tracks.forEach((t, i) => { t.path = paths[i]; });
        await RC.DB.put('records', rec);
      }
      await RC.DB.put('links', { id: rec.id, dir: g.dir, files: null });
    } else if (found.every(e => e.handle)) {
      await RC.DB.put('links', { id: rec.id, dir: null, files: found.map(e => e.handle) });
    }
    return { matched: n, total: rec.tracks.length };
  }

  async function keepCopy(rec, onProgress) {
    const files = await resolve(rec, true);
    for (let i = 0; i < files.length; i++) {
      onProgress && onProgress(i, files.length);
      const blob = new Blob([await files[i].arrayBuffer()], { type: files[i].type || RC.audioMime(rec.tracks[i].path) });
      await RC.DB.put('copies', { id: rec.id + '/' + i, blob });
    }
    rec.copied = true;
    await RC.DB.put('records', rec);
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }

  async function dropCopy(rec) {
    await RC.DB.removeCopies(rec.id);
    rec.copied = false;
    await RC.DB.put('records', rec);
    session.delete(rec.id);
  }

  function forget(id) { session.delete(id); }

  return { canLink, canFolder, iOS, pickFolder, pickFiles, fromDrop, remember, resolve, ready, linked, relink, keepCopy, dropCopy, forget, NeedFiles };
})();
