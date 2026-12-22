'use strict';

// Reads titles, numbers, cover pictures and chapters from audio files, reading only the parts it needs.
// Handles ID3v2 and ID3v1 (MP3), MP4 atoms (M4A, M4B, AAC in MP4), FLAC, Ogg Vorbis comments, and WAV and AIFF (ID3 chunk or INFO list).
RC.Tags = (function () {
  const MAX_TAG = 32 * 1024 * 1024;
  // Raise when the reader learns something new, so a refresh reads every folder again.
  const VERSION = 2;

  async function bytes(file, start, end) {
    return new Uint8Array(await file.slice(start, end).arrayBuffer());
  }

  function latin1(b, s, e) {
    let out = '';
    for (let i = s; i < e; i++) out += String.fromCharCode(b[i]);
    return out;
  }

  function utf8(b, s, e) { return new TextDecoder('utf-8').decode(b.subarray(s, e)); }

  function u32(b, i) { return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0; }
  function u16(b, i) { return (b[i] << 8) | b[i + 1]; }
  function le32(b, i) { return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0; }
  function u64(b, i) { return u32(b, i) * 4294967296 + u32(b, i + 4); }
  function syncsafe(b, i) { return (b[i] << 21) | (b[i + 1] << 14) | (b[i + 2] << 7) | b[i + 3]; }

  function clean(s) { return (s || '').replace(/\0+$/g, '').replace(/\0/g, ' / ').trim(); }

  // "3/12" -> 3.
  function num(s) { const n = parseInt(String(s || ''), 10); return isFinite(n) && n > 0 ? n : 0; }

  async function read(file) {
    const out = { title: '', artist: '', album: '', albumArtist: '', year: '', track: 0, disc: 0, genre: '', picture: null, duration: 0, chapters: [] };
    const head = await bytes(file, 0, 12);
    try {
      if (latin1(head, 0, 3) === 'ID3') {
        await id3v2(file, out);
        if (latin1(await bytes(file, syncsafe(head, 6) + 10, syncsafe(head, 6) + 14), 0, 4) === 'fLaC') await flac(file, out, syncsafe(head, 6) + 10);
      } else if (latin1(head, 4, 8) === 'ftyp') {
        await mp4(file, out);
      } else if (latin1(head, 0, 4) === 'fLaC') {
        await flac(file, out, 0);
      } else if (latin1(head, 0, 4) === 'OggS') {
        await ogg(file, out);
      } else if ((latin1(head, 0, 4) === 'RIFF' || latin1(head, 0, 4) === 'RF64') && latin1(head, 8, 12) === 'WAVE') {
        await riff(file, out, false);
      } else if (latin1(head, 0, 4) === 'FORM' && /^AIF[FC]$/.test(latin1(head, 8, 12))) {
        await riff(file, out, true);
      }
      if (!out.title && /\.mp3$/i.test(file.name)) await id3v1(file, out);
    } catch (err) {
      if (err.offline) throw err;
      console.warn('Could not read tags from', file.name, err);
    }
    out.chapters = out.chapters.filter(c => isFinite(c.start)).sort((a, b) => a.start - b.start);
    return out;
  }

  // WAV (little-endian RIFF) and AIFF (big-endian FORM) chunks; the audio is skipped by reading only chunk headers.
  async function riff(file, out, aiff) {
    const info = {};
    let id3At = -1;
    let p = 12;
    while (p + 8 <= file.size) {
      const hd = await bytes(file, p, p + 8);
      const id = latin1(hd, 0, 4);
      let size = aiff ? u32(hd, 4) : le32(hd, 4);
      if (id === 'data' && size === 0xffffffff) break;
      const body = p + 8;
      if (id === 'id3 ' || id === 'ID3 ') id3At = body;
      else if (id === 'LIST' && size <= MAX_TAG) {
        const b = await bytes(file, body, body + size);
        if (latin1(b, 0, 4) === 'INFO') {
          for (let q = 4; q + 8 <= b.length;) {
            const sid = latin1(b, q, q + 4), ssz = le32(b, q + 4);
            info[sid] = clean(utf8(b, q + 8, Math.min(b.length, q + 8 + ssz)));
            q += 8 + ssz + (ssz & 1);
          }
        }
      } else if (aiff && /^(NAME|AUTH|ANNO)$/.test(id) && size <= 4096) {
        info[id] = clean(latin1(await bytes(file, body, body + size), 0, size));
      }
      p = body + size + (size & 1);
    }
    if (id3At >= 0) await id3v2(file, out, id3At);
    const fill = (k, v) => { if (!out[k] && v) out[k] = v; };
    fill('title', info.INAM || info.NAME);
    fill('artist', info.IART || info.AUTH);
    fill('album', info.IPRD);
    fill('year', info.ICRD && info.ICRD.slice(0, 4));
    fill('genre', info.IGNR);
    if (!out.track) out.track = num(info.ITRK || info.IPRT);
  }

  // ID3v2.2, 2.3 and 2.4.

  async function id3v2(file, out, at) {
    at = at || 0;
    const hd = await bytes(file, at, at + 10);
    if (latin1(hd, 0, 3) !== 'ID3') return;
    const ver = hd[3], flags = hd[5], size = syncsafe(hd, 6);
    if (size > MAX_TAG) return;
    let b = await bytes(file, at + 10, at + 10 + size);
    if ((flags & 0x80) && ver < 4) b = unsync(b);
    let p = 0;
    if ((flags & 0x40) && ver >= 3) p = ver === 3 ? u32(b, 0) + 4 : syncsafe(b, 0);
    parseFrames(b, p, b.length, ver, out, (flags & 0x80) && ver === 4);
  }

  function unsync(b) {
    const o = new Uint8Array(b.length);
    let j = 0;
    for (let i = 0; i < b.length; i++) {
      o[j++] = b[i];
      if (b[i] === 0xff && b[i + 1] === 0x00) i++;
    }
    return o.subarray(0, j);
  }

  const ID3_MAP = {
    TIT2: 'title', TT2: 'title', TPE1: 'artist', TP1: 'artist', TALB: 'album', TAL: 'album',
    TPE2: 'albumArtist', TP2: 'albumArtist', TYER: 'year', TYE: 'year', TDRC: 'year', TRCK: 'track', TRK: 'track',
    TPOS: 'disc', TPA: 'disc', TCON: 'genre', TCO: 'genre'
  };

  function parseFrames(b, p, end, ver, out, allUnsync) {
    const idLen = ver === 2 ? 3 : 4, hdLen = ver === 2 ? 6 : 10;
    while (p + hdLen <= end) {
      const id = latin1(b, p, p + idLen);
      if (!/^[A-Z0-9]+$/.test(id)) break;
      let size = ver === 2 ? (b[p + 3] << 16) | (b[p + 4] << 8) | b[p + 5] : ver === 4 ? syncsafe(b, p + 4) : u32(b, p + 4);
      const fflags = ver === 2 ? 0 : u16(b, p + 8);
      let s = p + hdLen;
      const e = Math.min(end, s + size);
      p = e;
      let body = b.subarray(s, e);
      if (ver === 4) {
        if (fflags & 0x0001) body = body.subarray(4);
        if ((fflags & 0x0002) || allUnsync) body = unsync(body);
      }
      if (ver === 3 && (fflags & 0x00c0)) continue;
      if (ver === 4 && (fflags & 0x000c)) continue;
      try { frame(id, body, ver, out); } catch (e) { /* skip a bad frame */ }
    }
  }

  function decode(b, s, e, enc) {
    if (s >= e) return '';
    if (enc === 0) return latin1(b, s, e);
    if (enc === 3) return utf8(b, s, e);
    let le = enc === 1;
    if (b[s] === 0xff && b[s + 1] === 0xfe) { le = true; s += 2; }
    else if (b[s] === 0xfe && b[s + 1] === 0xff) { le = false; s += 2; }
    return new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(b.subarray(s, s + ((e - s) & ~1)));
  }

  // End of a null-terminated string in the given encoding.
  function strEnd(b, s, enc) {
    if (enc === 1 || enc === 2) {
      for (let i = s; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return i;
      return b.length;
    }
    const i = b.indexOf(0, s);
    return i < 0 ? b.length : i;
  }

  function frame(id, b, ver, out) {
    if (ID3_MAP[id]) {
      const v = clean(decode(b, 1, b.length, b[0]).split('\0')[0]);
      const k = ID3_MAP[id];
      if (k === 'track' || k === 'disc') out[k] = out[k] || num(v);
      else if (k === 'year') out.year = out.year || v.slice(0, 4);
      else if (k === 'genre') out.genre = out.genre || v.replace(/^\((\d+)\)$/, '');
      else out[k] = out[k] || v;
    } else if (id === 'APIC' || id === 'PIC') {
      const enc = b[0];
      let p, mime;
      if (id === 'PIC') {
        const fmt = latin1(b, 1, 4).toLowerCase();
        mime = fmt === 'png' ? 'image/png' : 'image/jpeg';
        p = 4;
      } else {
        const me = b.indexOf(0, 1);
        mime = latin1(b, 1, me) || 'image/jpeg';
        if (!mime.includes('/')) mime = 'image/' + mime.toLowerCase();
        p = me + 1;
      }
      const type = b[p];
      const de = strEnd(b, p + 1, enc);
      const data = b.slice(de + (enc === 1 || enc === 2 ? 2 : 1));
      if (data.length && (!out.picture || (type === 3 && out.picture.kind !== 3))) out.picture = { type: mime, data, kind: type };
    } else if (id === 'CHAP' && ver >= 3) {
      const ie = b.indexOf(0);
      const start = u32(b, ie + 1);
      const sub = { title: '' };
      parseFrames(b, ie + 17, b.length, ver, sub, false);
      out.chapters.push({ start: start / 1000, title: sub.title || '' });
    }
  }

  async function id3v1(file, out) {
    if (file.size < 128) return;
    const b = await bytes(file, file.size - 128, file.size);
    if (latin1(b, 0, 3) !== 'TAG') return;
    const f = (s, n) => clean(latin1(b, s, s + n));
    out.title = f(3, 30);
    out.artist = out.artist || f(33, 30);
    out.album = out.album || f(63, 30);
    out.year = out.year || f(93, 4);
    if (b[125] === 0 && b[126]) out.track = out.track || b[126];
  }

  // Vorbis comments (FLAC and Ogg).

  const VC_MAP = { TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', ALBUMARTIST: 'albumArtist', 'ALBUM ARTIST': 'albumArtist', DATE: 'year', YEAR: 'year', TRACKNUMBER: 'track', DISCNUMBER: 'disc', GENRE: 'genre' };

  function vorbis(b, p, out) {
    p += 4 + le32(b, p);
    const n = le32(b, p);
    p += 4;
    const chap = {};
    for (let i = 0; i < n && p + 4 <= b.length; i++) {
      const len = le32(b, p);
      const s = utf8(b, p + 4, p + 4 + len);
      p += 4 + len;
      const eq = s.indexOf('=');
      if (eq < 0) continue;
      const key = s.slice(0, eq).toUpperCase(), val = s.slice(eq + 1).trim();
      const k = VC_MAP[key];
      if (k === 'track' || k === 'disc') out[k] = out[k] || num(val);
      else if (k === 'year') out.year = out.year || val.slice(0, 4);
      else if (k) out[k] = out[k] || val;
      else if (key === 'METADATA_BLOCK_PICTURE' && !out.picture) {
        try { flacPicture(Uint8Array.from(atob(val), c => c.charCodeAt(0)), 0, out); } catch (e) { /* bad base64 */ }
      } else {
        const m = /^CHAPTER(\d+)(NAME)?$/.exec(key);
        if (m) {
          const c = chap[m[1]] || (chap[m[1]] = { start: NaN, title: '' });
          if (m[2]) c.title = val;
          else {
            const t = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(val);
            if (t) c.start = +t[1] * 3600 + +t[2] * 60 + parseFloat(t[3]);
          }
        }
      }
    }
    for (const k in chap) out.chapters.push(chap[k]);
  }

  function flacPicture(b, p, out) {
    const kind = u32(b, p);
    const ml = u32(b, p + 4);
    const mime = latin1(b, p + 8, p + 8 + ml) || 'image/jpeg';
    p += 8 + ml;
    p += 4 + u32(b, p) + 16;
    const len = u32(b, p);
    const data = b.slice(p + 4, p + 4 + len);
    if (data.length && (!out.picture || (kind === 3 && out.picture.kind !== 3))) out.picture = { type: mime, data, kind };
  }

  async function flac(file, out, at) {
    let p = at + 4;
    for (let n = 0; n < 64 && p + 4 <= file.size; n++) {
      const hd = await bytes(file, p, p + 4);
      const last = hd[0] & 0x80, type = hd[0] & 0x7f, len = (hd[1] << 16) | (hd[2] << 8) | hd[3];
      if (type === 4 || type === 6) {
        const b = await bytes(file, p + 4, p + 4 + len);
        if (type === 4) vorbis(b, 0, out);
        else flacPicture(b, 0, out);
      }
      p += 4 + len;
      if (last) break;
    }
  }

  async function ogg(file, out) {
    const b = await bytes(file, 0, Math.min(file.size, 4 * 1024 * 1024));
    const packets = [];
    let cur = [];
    let p = 0;
    while (p + 27 <= b.length && packets.length < 2) {
      if (latin1(b, p, p + 4) !== 'OggS') break;
      const segs = b[p + 26];
      let d = p + 27 + segs;
      for (let i = 0; i < segs; i++) {
        const l = b[p + 27 + i];
        cur.push(b.subarray(d, d + l));
        d += l;
        if (l < 255) {
          const len = cur.reduce((a, c) => a + c.length, 0);
          const pk = new Uint8Array(len);
          let o = 0;
          for (const c of cur) { pk.set(c, o); o += c.length; }
          packets.push(pk);
          cur = [];
          if (packets.length === 2) break;
        }
      }
      p = d;
    }
    const c = packets[1];
    if (!c) return;
    if (latin1(c, 0, 7) === '\x03vorbis') vorbis(c, 7, out);
    else if (latin1(c, 0, 8) === 'OpusTags') vorbis(c, 8, out);
  }

  // MP4 atoms.

  function* boxes(b, s, e) {
    while (s + 8 <= e) {
      let size = u32(b, s);
      const type = latin1(b, s + 4, s + 8);
      let hd = 8;
      if (size === 1) { size = u64(b, s + 8); hd = 16; }
      else if (size === 0) size = e - s;
      if (size < hd || s + size > e) return;
      yield { type, s: s + hd, e: s + size };
      s += size;
    }
  }

  function child(b, box, type) {
    if (!box) return null;
    for (const c of boxes(b, box.s, box.e)) if (c.type === type) return c;
    return null;
  }

  function path(b, box, types) {
    for (const t of types) box = child(b, box, t);
    return box;
  }

  const MP4_MAP = { '\u00a9nam': 'title', '\u00a9ART': 'artist', aART: 'albumArtist', '\u00a9alb': 'album', '\u00a9day': 'year', '\u00a9gen': 'genre' };

  async function mp4(file, out) {
    let p = 0, moov = null;
    while (p + 8 <= file.size) {
      const hd = await bytes(file, p, p + 16);
      let size = u32(hd, 0);
      const type = latin1(hd, 4, 8);
      let hl = 8;
      if (size === 1) { size = u64(hd, 8); hl = 16; }
      else if (size === 0) size = file.size - p;
      if (size < hl) break;
      if (type === 'moov') {
        if (size > 128 * 1024 * 1024) return;
        moov = await bytes(file, p, p + size);
        break;
      }
      p += size;
    }
    if (!moov) return;
    const root = { s: 8, e: moov.length };
    const b = moov;
    const mvhd = child(b, root, 'mvhd');
    if (mvhd) {
      const long = b[mvhd.s] === 1;
      const scale = u32(b, mvhd.s + (long ? 20 : 12));
      const length = long ? u64(b, mvhd.s + 24) : u32(b, mvhd.s + 16);
      if (scale && length < 0xffffffff) out.duration = length / scale;
    }
    const udta = child(b, root, 'udta');
    let meta = child(b, udta, 'meta');
    if (meta) {
      const m = latin1(b, meta.s + 4, meta.s + 8) === 'hdlr' ? meta : { s: meta.s + 4, e: meta.e };
      const ilst = child(b, m, 'ilst');
      if (ilst) {
        for (const item of boxes(b, ilst.s, ilst.e)) {
          const data = child(b, item, 'data');
          if (!data) continue;
          const kind = u32(b, data.s) & 0xffffff, vs = data.s + 8, ve = data.e;
          const k = MP4_MAP[item.type];
          if (k) out[k] = out[k] || (k === 'year' ? utf8(b, vs, ve).slice(0, 4) : utf8(b, vs, ve).trim());
          else if (item.type === 'trkn' && ve - vs >= 4) out.track = out.track || u16(b, vs + 2);
          else if (item.type === 'disk' && ve - vs >= 4) out.disc = out.disc || u16(b, vs + 2);
          else if (item.type === 'covr' && !out.picture) out.picture = { type: kind === 14 ? 'image/png' : 'image/jpeg', data: b.slice(vs, ve), kind: 3 };
        }
      }
    }
    await qtChapters(file, b, root, out);
    if (!out.chapters.length) {
      const chpl = child(b, udta, 'chpl');
      if (chpl) {
        let q = chpl.s;
        const ver = b[q];
        q += 4 + (ver ? 4 : 0);
        const n = b[q++];
        for (let i = 0; i < n && q + 9 <= chpl.e; i++) {
          const start = u64(b, q) / 1e7;
          const len = b[q + 8];
          out.chapters.push({ start, title: utf8(b, q + 9, q + 9 + len) });
          q += 9 + len;
        }
      }
    }
  }

  // QuickTime chapter track: a text track named by another track's tref/chap.
  async function qtChapters(file, b, root, out) {
    const traks = [];
    for (const c of boxes(b, root.s, root.e)) if (c.type === 'trak') traks.push(c);
    const idOf = t => {
      const tkhd = child(b, t, 'tkhd');
      return tkhd ? u32(b, tkhd.s + (b[tkhd.s] === 1 ? 20 : 12)) : -1;
    };
    let chapId = -1;
    for (const t of traks) {
      const chap = path(b, t, ['tref', 'chap']);
      if (chap && chap.e - chap.s >= 4) { chapId = u32(b, chap.s); break; }
    }
    const t = traks.find(x => idOf(x) === chapId);
    if (!t) return;
    const mdhd = path(b, t, ['mdia', 'mdhd']);
    const stbl = path(b, t, ['mdia', 'minf', 'stbl']);
    if (!mdhd || !stbl) return;
    const scale = u32(b, mdhd.s + (b[mdhd.s] === 1 ? 20 : 12)) || 1;
    const stts = child(b, stbl, 'stts'), stsz = child(b, stbl, 'stsz'), stsc = child(b, stbl, 'stsc');
    const stco = child(b, stbl, 'stco'), co64 = child(b, stbl, 'co64');
    if (!stts || !stsz || !stsc || !(stco || co64)) return;

    const times = [];
    let tm = 0;
    for (let i = 0, n = u32(b, stts.s + 4); i < n; i++) {
      const cnt = u32(b, stts.s + 8 + i * 8), d = u32(b, stts.s + 12 + i * 8);
      for (let j = 0; j < cnt && times.length < 2000; j++) { times.push(tm / scale); tm += d; }
    }
    const fixed = u32(b, stsz.s + 4), count = u32(b, stsz.s + 8);
    const sizes = [];
    for (let i = 0; i < Math.min(count, 2000); i++) sizes.push(fixed || u32(b, stsz.s + 12 + i * 4));
    const chunks = [];
    if (stco) for (let i = 0, n = u32(b, stco.s + 4); i < n; i++) chunks.push(u32(b, stco.s + 8 + i * 4));
    else for (let i = 0, n = u32(b, co64.s + 4); i < n; i++) chunks.push(u64(b, co64.s + 8 + i * 8));
    const runs = [];
    for (let i = 0, n = u32(b, stsc.s + 4); i < n; i++) runs.push([u32(b, stsc.s + 8 + i * 12), u32(b, stsc.s + 12 + i * 12)]);

    const offsets = [];
    let si = 0;
    for (let c = 0; c < chunks.length && si < sizes.length; c++) {
      let per = 1;
      for (const r of runs) if (r[0] <= c + 1) per = r[1];
      let off = chunks[c];
      for (let k = 0; k < per && si < sizes.length; k++) { offsets.push(off); off += sizes[si++]; }
    }
    const list = [];
    for (let i = 0; i < offsets.length; i++) {
      const s = await bytes(file, offsets[i], offsets[i] + sizes[i]);
      const len = u16(s, 0);
      let title = '';
      if (s[2] === 0xfe && s[3] === 0xff) title = decode(s, 2, 2 + len, 2);
      else if (s[2] === 0xff && s[3] === 0xfe) title = decode(s, 2, 2 + len, 1);
      else title = utf8(s, 2, 2 + len);
      list.push({ start: times[i] || 0, title: title.trim() });
    }
    if (list.length) out.chapters = list;
  }

  return { VERSION, read };
})();
