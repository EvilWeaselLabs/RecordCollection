'use strict';

// A private media server that holds the collection: tracks play from it, or are downloaded to this device.
RC.Server = (function () {
  const LINK = 'server';
  const STALL_MS = 15000;
  const PIECE = 16 * 1024 * 1024;
  let base = '';
  let reachable = false;

  function offline() {
    return Object.assign(new Error('Could not reach your media server. Check that Tailscale is on'), { offline: true });
  }

  // Fetches from the server, giving up when nothing arrives for a while; read() receives each piece.
  async function request(url, range, read) {
    const stop = new AbortController();
    let timer = setTimeout(() => stop.abort(), STALL_MS);
    try {
      const res = await fetch(url, { signal: stop.signal, cache: 'no-store', credentials: 'omit', headers: range ? { Range: range } : {} });
      if (res.status === 404 || res.status === 416) throw new Error('That file has changed or gone from your media server. Tap Refresh');
      if (!res.ok) throw new Error('Your media server answered with an error (' + res.status + ')');
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return res;
        clearTimeout(timer);
        timer = setTimeout(() => stop.abort(), STALL_MS);
        read(value, res);
      }
    } catch (err) {
      if (err instanceof TypeError || err.name === 'AbortError') { reachable = false; throw offline(); }
      throw err;
    } finally {
      clearTimeout(timer);
      stop.abort();
    }
  }

  // A file on the server, with the parts of the File interface the app uses.
  class RemoteFile {
    constructor(path, size, modified) {
      this.path = path;
      this.name = path.split('/').pop();
      this.size = size;
      this.lastModified = modified;
      this.remote = true;
    }

    get url() { return base + '/' + this.path.split('/').map(encodeURIComponent).join('/'); }

    // Bytes from start up to end; an interrupted download carries on from where it stopped.
    async part(start, end, onProgress) {
      const out = new Uint8Array(Math.max(0, end - start));
      let got = 0, tries = 0;
      while (got < out.length) {
        const before = got;
        try {
          await request(this.url, 'bytes=' + (start + got) + '-' + (end - 1), (piece, res) => {
            const total = /\/(\d+)$/.exec(res.headers.get('Content-Range') || '');
            if (res.status !== 206 || (total && +total[1] !== this.size) || got + piece.length > out.length) {
              throw new Error('That file has changed on your media server. Tap Refresh');
            }
            out.set(piece, got);
            got += piece.length;
            onProgress && onProgress(got);
          });
          if (got === before) throw offline();
        } catch (err) {
          tries = got > before ? 1 : tries + 1;
          if (!err.offline || tries > 2) throw err;
          await new Promise(r => setTimeout(r, 1000));
        }
      }
      return out;
    }

    slice(start, end) {
      return { arrayBuffer: async () => (await this.part(Math.min(start, this.size), Math.min(end, this.size))).buffer };
    }

    // The whole file, fetched in pieces; onProgress receives the bytes so far.
    async blob(onProgress) {
      const parts = [];
      for (let at = 0; at < this.size; at += PIECE) {
        const from = at;
        parts.push(new Blob([await this.part(at, Math.min(at + PIECE, this.size), n => onProgress && onProgress(from + n))]));
      }
      return new Blob(parts, { type: RC.audioMime(this.path) });
    }
  }

  // Turns what was typed into a collection address; plain http is only for this device.
  function tidy(text) {
    const t = text.trim();
    let u;
    try { u = new URL(/^https?:\/\//i.test(t) ? t : 'https://' + t); } catch (e) { u = null; }
    if (!u || /\s/.test(t)) throw new Error('That does not look like an address');
    if (u.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname)) throw new Error('The address needs to start with https');
    return u.origin + (u.pathname.replace(/\/+$/, '') || '/recordcollection');
  }

  async function load() {
    const l = await RC.DB.get('links', LINK);
    base = l ? l.address : '';
    return !!base;
  }

  async function use(text) { base = tidy(text); await RC.DB.put('links', { id: LINK, address: base }); }
  async function forget() { base = ''; reachable = false; await RC.DB.del('links', LINK); }

  // Every file in the collection.
  async function list() {
    reachable = false;
    const pieces = [];
    await request(base, null, piece => pieces.push(piece));
    let data;
    try { data = JSON.parse(await new Blob(pieces).text()); } catch (e) { data = null; }
    if (!data || !Array.isArray(data.files)) throw new Error('There is no media server at that address');
    reachable = true;
    return data.files.map(f => ({ path: f.path, file: new RemoteFile(f.path, f.size, f.modified) }));
  }

  return { load, use, forget, list, on: () => !!base, isReachable: () => reachable, address: () => base, host: () => base ? new URL(base).host : '' };
})();
