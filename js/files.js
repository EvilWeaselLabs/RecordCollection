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

  function pickAny() {
    return canPickFolder ? pickFolder() : canFolder ? pickFolder() : pickFiles();
  }

  // Indexes picked audio by lower-case file name.
  function indexEntries(groups) {
    const byName = new Map();
    for (const g of groups) {
      for (const e of g.entries) {
        if (!RC.isAudio(e.path)) continue;
        const k = e.path.split('/').pop().toLowerCase();
        if (!byName.has(k)) byName.set(k, []);
        byName.get(k).push(Object.assign({ group: g }, e));
      }
    }
    return byName;
  }

  // Finds each track by its path, by its path under the record's folder, then by name and size, then by a name only one file has.
  function matchTracks(rec, byName) {
    const used = new Set();
    const inFolder = rec.folder ? '/' + rec.folder.toLowerCase() + '/' : null;
    return rec.tracks.map(t => {
      const list = (byName.get(t.path.split('/').pop().toLowerCase()) || []).filter(e => !used.has(e));
      const p = t.path.toLowerCase();
      const e = list.find(x => x.path.toLowerCase() === p) ||
        (inFolder && list.find(x => ('/' + x.path.toLowerCase()).endsWith(inFolder + p))) ||
        list.find(x => x.file.size === t.size) ||
        (list.length === 1 ? list[0] : null);
      if (e) used.add(e);
      return e || null;
    });
  }

  async function applyMatch(rec, found) {
    session.set(rec.id, found.map(e => e.file));
    const g = found[0].group;
    if (g.dir && found.every(e => e.handle && e.group === g)) {
      const paths = found.map(e => e.path);
      if (paths.some((p, i) => p !== rec.tracks[i].path)) {
        rec.tracks.forEach((t, i) => { t.path = paths[i]; });
        await RC.DB.put('records', rec);
      }
      await RC.DB.put('links', { id: rec.id, dir: g.dir, files: null });
    } else if (found.every(e => e.handle)) {
      await RC.DB.put('links', { id: rec.id, dir: null, files: found.map(e => e.handle) });
    }
  }

  // Reconnects every record whose files are among the picked ones; with rec, reports that record's match.
  async function matchAll(groups, rec) {
    const byName = indexEntries(groups);
    const all = await RC.DB.all('records');
    let connected = 0, mine = null;
    for (const r of all) {
      const isMine = rec && r.id === rec.id;
      if (!isMine && (session.has(r.id) || r.copied)) continue;
      const found = matchTracks(isMine ? rec : r, byName);
      const n = found.filter(Boolean).length;
      if (isMine) mine = { matched: n, total: rec.tracks.length };
      if (n === r.tracks.length && n) { await applyMatch(isMine ? rec : r, found); if (!isMine) connected++; }
    }
    return { mine, others: connected };
  }

  // Finds one record's files; any other records in the same pick are reconnected too.
  async function relink(rec) {
    const groups = await pickAny();
    if (!groups) return null;
    const r = await matchAll(groups, rec);
    return { matched: r.mine.matched, total: r.mine.total, others: r.others };
  }

  // Reconnects as many records as possible from one pick, such as a whole music folder.
  async function reconnectAll() {
    const groups = await pickAny();
    if (!groups) return null;
    const r = await matchAll(groups, null);
    let waiting = 0;
    for (const x of await RC.DB.all('records')) if (!session.has(x.id) && !x.copied) waiting++;
    return { connected: r.others, waiting };
  }

  // Records that cannot play without finding their files first.
  async function waitingCount() {
    let n = 0;
    for (const r of await RC.DB.all('records')) if (!(await ready(r))) n++;
    return n;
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

  return { canLink, canFolder, iOS, pickFolder, pickFiles, fromDrop, remember, resolve, ready, linked, relink, reconnectAll, waitingCount, keepCopy, dropCopy, forget, NeedFiles };
})();
