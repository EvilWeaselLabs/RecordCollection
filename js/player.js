'use strict';

// Playback, the turntable view, the mini player, bookmarks and the sleep timer.
RC.Player = (function () {
  const h = RC.h;
  const S = RC.settings;
  const $ = id => document.getElementById(id);
  const SPEEDS = [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  const SLEEPS = [5, 15, 30, 45, 60, 90];

  let audio, view, mini, panelEl;
  let rec = null;
  let files = null;
  let idx = 0;
  let url = null;
  let st = null;
  let speed = 1;
  let order = [];
  let pendingSeek = null;
  let scrubbing = false;
  let lastSave = 0;
  let lastPosState = 0;
  let errorRun = 0;
  let loadSeq = 0;
  let endedSeq = -1;
  let endTimer = 0;
  let sleep = null;
  let fading = false;
  let panelTab = 'tracks';
  let lastChapter = -1;
  let visible = false;
  let editingMix = false;
  let playAt = 0;
  let lastTime = 0;
  let retries = 0;
  let dropped = false;
  let stallTimer = 0;

  function init() {
    audio = $('audio');
    view = $('player');
    mini = $('mini');
    panelEl = $('panel');
    audio.volume = S.volume;
    $('pl-volume').value = S.volume;
    if (RC.Files.iOS) $('pl-volume-wrap').hidden = true;

    audio.addEventListener('loadedmetadata', () => {
      if (pendingSeek != null) {
        try { audio.currentTime = Math.min(pendingSeek, Math.max(0, (audio.duration || pendingSeek) - 0.5)); } catch (e) { /* not seekable yet */ }
        pendingSeek = null;
      }
      const t = track();
      if (t && isFinite(audio.duration) && Math.abs((t.duration || 0) - audio.duration) > 1) t.duration = audio.duration;
      syncTime();
    });
    audio.addEventListener('timeupdate', onTime);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && isPlaying()) startBarLoop(); });
    audio.addEventListener('play', () => { playAt = Date.now(); onPlayState(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) unstick(); });
    audio.addEventListener('pause', () => { clearEndTimer(); onPlayState(); save(); });
    audio.addEventListener('playing', () => { errorRun = 0; retries = 0; if (RC.Files.iOS) mediaSession(); });
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('seeking', clearEndTimer);
    audio.addEventListener('ratechange', () => { clearEndTimer(); setSpin(); });
    audio.addEventListener('error', onError);
    audio.addEventListener('waiting', onWaiting);

    $('pl-close').onclick = () => RC.App.closePlayer();
    $('pl-menu').onclick = () => { if (rec) RC.Library.recordMenu(rec.id, $('pl-menu')); };
    $('pl-play').onclick = toggle;
    $('pl-prev').onclick = prev;
    $('pl-next').onclick = next;
    $('pl-back').onclick = () => skip(-15);
    $('pl-fwd').onclick = () => skip(30);
    $('pl-shuffle').onclick = toggleShuffle;
    $('pl-repeat').onclick = cycleRepeat;
    $('pl-speed').onclick = () => speedMenu($('pl-speed'));
    $('pl-sleep').onclick = () => sleepMenu($('pl-sleep'));
    $('pl-mark').onclick = addBookmark;
    $('pl-list').onclick = () => togglePanel();
    $('panel-close').onclick = () => { panelEl.hidden = true; };
    $('pl-volume').oninput = e => { audio.volume = +e.target.value; S.volume = audio.volume; S.save(); };

    const scrub = $('pl-scrub');
    scrub.addEventListener('input', () => { scrubbing = true; showTimes(+scrub.value); });
    scrub.addEventListener('change', () => { scrubbing = false; seek(+scrub.value); });

    $('mini-open').onclick = () => { if (rec) RC.App.showPlayer(); };
    $('mini-play').onclick = () => { if (files) toggle(); else if (rec) RC.App.play(rec.id, { stay: true }); };
    $('mini-prev').onclick = () => { if (files) prev(); };
    $('mini-next').onclick = () => { if (files) next(); };

    document.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') save(); });
    window.addEventListener('pagehide', save);
    mediaSession();
    setRepeatIcon();
    $('pl-shuffle').classList.toggle('on', S.shuffle);
  }

  function track() { return rec && rec.tracks[idx]; }
  function isPlaying() { return !!files && !audio.paused && !audio.ended; }

  // Shows the last record in the mini player, paused, before its files are found.
  function prime(r, state) {
    rec = r;
    st = state || { id: r.id, position: null, bookmarks: [] };
    idx = st.position ? Math.min(st.position.track, r.tracks.length - 1) : 0;
    speed = st.speed || 1;
    paintRecord();
    paintTrack();
    const t = st.position ? st.position.time : 0;
    showTimes(t);
    mini.hidden = false;
    document.body.classList.add('has-mini');
  }

  // Starts a record with its files; continues where it was left unless fromStart.
  async function open(r, fileList, opts) {
    opts = opts || {};
    if (rec && files && rec.id !== r.id) save();
    // The files may have been read, and the tracks put in a new order, since the record was fetched.
    const now = await RC.DB.record(r.id);
    if (now.rec && now.rec.sig !== r.sig) { r = now.rec; fileList = await RC.Files.resolve(r); }
    const same = rec && rec.id === r.id && files;
    rec = r;
    files = fileList;
    if (!same || opts.fromStart) {
      st = now.state || { id: r.id, position: null, bookmarks: [] };
      speed = st.speed || 1;
      makeOrder();
      let start = st.position && !opts.fromStart ? { track: Math.min(st.position.track, r.tracks.length - 1), time: st.position.time || 0 } : { track: 0, time: 0 };
      if (finished(start)) start = { track: 0, time: 0 };
      if (S.shuffle && !st.position) start.track = order[0];
      if (opts.at) start = opts.at;
      paintRecord();
      await load(start.track, start.time, !opts.paused);
    } else if (opts.at) {
      jumpTo(opts.at.track, opts.at.time);
    } else if (audio.paused) {
      play();
    }
    S.lastRecord = r.id;
    S.save();
    mini.hidden = false;
    document.body.classList.add('has-mini');
  }

  function finished(pos) {
    const t = rec.tracks[pos.track];
    return pos.track === rec.tracks.length - 1 && t && t.duration && pos.time >= t.duration - 2;
  }

  async function load(i, time, autoplay) {
    clearEndTimer();
    loadSeq++;
    idx = i;
    lastChapter = -1;
    if (!files[i]) {
      RC.toast('"' + rec.tracks[i].title + '" is not in the collection; skipped', 3000);
      const pos = order.indexOf(i);
      const n = order.slice(pos + 1).find(k => files[k]);
      if (n != null) { load(n, 0, autoplay); return; }
      paintTrack();
      return;
    }
    if (url) URL.revokeObjectURL(url);
    url = RC.Files.urlFor(files[i]);
    pendingSeek = time > 0 ? time : null;
    lastTime = time || 0;
    dropped = false;
    audio.src = url;
    audio.defaultPlaybackRate = speed;
    audio.playbackRate = speed;
    paintTrack();
    showTimes(time || 0);
    updateMetadata();
    if (autoplay) play();
    else onPlayState();
    save();
  }

  function play() {
    if ((audio.error || dropped) && files && files[idx]) { load(idx, lastTime, true); return; }
    const p = audio.play();
    if (p) p.catch(err => { if (err.name !== 'AbortError') console.warn(err); onPlayState(); });
  }

  // iOS can report playing while the sound stays stopped after a lock screen Play.
  // Opening the app soon after restarts the sound; later on it shows as paused.
  function unstick() {
    if (!isPlaying()) return;
    const at = audio.currentTime, src = audio.src, recent = Date.now() - playAt < 120000;
    setTimeout(() => {
      if (document.hidden || !isPlaying() || audio.seeking || audio.readyState < 3 || audio.src !== src || audio.currentTime !== at) return;
      audio.pause();
      if (recent) play();
    }, 700);
  }

  function toggle() {
    if (!files) return;
    if (audio.paused) { fading = false; audio.volume = S.volume; play(); }
    else audio.pause();
  }

  function seek(t) {
    if (!files) return;
    const d = audio.duration || (track() && track().duration) || 0;
    t = Math.max(0, d ? Math.min(t, d - 0.25) : t);
    if (audio.error || dropped) lastTime = t;
    if (audio.readyState >= 1) audio.currentTime = t;
    else pendingSeek = t;
    showTimes(t);
    save(true);
  }

  // Skips within a track, carrying over into the next or previous one.
  function skip(sec) {
    if (!files) return;
    const t = audio.currentTime + sec;
    const d = audio.duration || 0;
    if (t < 0 && idx > 0) { const p = idx - 1; load(p, Math.max(0, (rec.tracks[p].duration || 0) + t), !audio.paused); return; }
    if (d && t > d - 0.25 && idx < rec.tracks.length - 1) { load(idx + 1, t - d, !audio.paused); return; }
    seek(t);
  }

  function chapters() { const t = track(); return (t && t.chapters) || []; }

  function chapterAt(time) {
    const c = chapters();
    let k = -1;
    for (let i = 0; i < c.length; i++) if (c[i].start <= time + 0.01) k = i;
    return k;
  }

  function next() {
    if (!files) return;
    const c = chapters(), k = chapterAt(audio.currentTime);
    if (c.length && k + 1 < c.length) { seek(c[k + 1].start); return; }
    const n = nextIndex(true);
    if (n != null) load(n, 0, !audio.paused || audio.ended);
  }

  function prev() {
    if (!files) return;
    const c = chapters(), k = chapterAt(audio.currentTime), t = audio.currentTime;
    const startHere = k >= 0 ? c[k].start : 0;
    if (t - startHere > 3) { seek(startHere); return; }
    if (k > 0) { seek(c[k - 1].start); return; }
    const pos = order.indexOf(idx);
    const p = pos > 0 ? order[pos - 1] : (S.repeat === 'all' ? order[order.length - 1] : null);
    if (p == null) { seek(0); return; }
    const pc = rec.tracks[p].chapters || [];
    load(p, pc.length ? pc[pc.length - 1].start : 0, !audio.paused);
  }

  function nextIndex(manual) {
    const pos = order.indexOf(idx);
    if (pos + 1 < order.length) return order[pos + 1];
    if (S.repeat === 'all' || manual) {
      if (S.shuffle && S.repeat === 'all') makeOrder();
      return S.repeat === 'all' ? order[0] : null;
    }
    return null;
  }

  // iOS suspends a home-screen app as soon as its audio stops, so the next track starts just before this one ends.
  function watchEnd() {
    if (endTimer || audio.paused || !isFinite(audio.duration)) return;
    if (nextIndex(false) == null && S.repeat !== 'one') return;
    if (sleep && sleep.kind === 'track') return;
    const left = (audio.duration - audio.currentTime) / (audio.playbackRate || 1);
    if (left > 1.5) return;
    const seq = loadSeq;
    endTimer = setTimeout(() => { endTimer = 0; if (seq === loadSeq && !audio.paused) onEnded(); }, Math.max(0, left * 1000 - 150));
  }

  function clearEndTimer() {
    clearTimeout(endTimer);
    endTimer = 0;
  }

  function onEnded() {
    if (endedSeq === loadSeq && S.repeat !== 'one') return;
    endedSeq = loadSeq;
    clearEndTimer();
    if (sleep && sleep.kind === 'track') { setSleep(null); RC.toast('Sleep timer: stopped at the end of the track'); save(); return; }
    if (S.repeat === 'one') { endedSeq = -1; audio.currentTime = 0; play(); return; }
    const n = nextIndex(false);
    if (n != null) load(n, 0, true);
    else { save(); onPlayState(); }
  }

  function onError() {
    if (!audio.src || !rec) return;
    if (files && files[idx] && files[idx].remote) { remoteError(); return; }
    cannotPlay();
  }

  // A track that stopped arriving from the server is tried again; with no connection it waits, paused, at the same spot.
  async function remoteError() {
    const seq = loadSeq, i = idx, at = lastTime, wasPlaying = !audio.paused;
    const network = audio.error && audio.error.code === 2;
    let problem = null;
    try { await files[i].part(0, 1); } catch (err) { problem = err; }
    if (seq !== loadSeq) return;
    if (!problem && !network) { cannotPlay(); return; }
    if (!problem && retries < 3) { retries++; load(i, at, wasPlaying); return; }
    dropped = true;
    audio.pause();
    RC.toastError((problem ? problem.message : 'The sound from your media server keeps stopping') + '.');
    RC.Library.render();
  }

  // Checks on the server when the sound has stopped arriving for a while.
  function onWaiting() {
    clearTimeout(stallTimer);
    if (!files || !files[idx] || !files[idx].remote) return;
    const seq = loadSeq;
    stallTimer = setTimeout(async () => {
      const stuck = () => seq === loadSeq && !audio.paused && !audio.error && audio.readyState < 3;
      if (!stuck()) return;
      try { await files[idx].part(0, 1); } catch (err) {
        if (!stuck()) return;
        lastTime = audio.currentTime;
        dropped = true;
        audio.pause();
        RC.toastError(err.message + '.');
        RC.Library.render();
        return;
      }
      if (stuck()) onWaiting();
    }, 6000);
  }

  function cannotPlay() {
    const name = rec.tracks[idx].path.split('/').pop();
    errorRun++;
    RC.toast('This browser cannot play ' + name, 4000);
    if (errorRun < rec.tracks.length) {
      const n = nextIndex(false);
      if (n != null) setTimeout(() => load(n, 0, true), 800);
    }
  }

  function makeOrder() {
    order = rec.tracks.map((_, i) => i);
    if (S.shuffle) {
      for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
      const k = order.indexOf(idx);
      if (k > 0) { order.splice(k, 1); order.unshift(idx); }
    }
  }

  function toggleShuffle() {
    S.shuffle = !S.shuffle;
    S.save();
    $('pl-shuffle').classList.toggle('on', S.shuffle);
    if (rec) makeOrder();
    RC.toast(S.shuffle ? 'Shuffle on' : 'Shuffle off', 1400);
  }

  function cycleRepeat() {
    S.repeat = { off: 'all', all: 'one', one: 'off' }[S.repeat] || 'off';
    S.save();
    setRepeatIcon();
    RC.toast({ off: 'Repeat off', all: 'Repeat the record', one: 'Repeat this track' }[S.repeat], 1400);
  }

  function setRepeatIcon() {
    const b = $('pl-repeat');
    b.innerHTML = RC.icon(S.repeat === 'one' ? 'repeat1' : 'repeat');
    b.classList.toggle('on', S.repeat !== 'off');
  }

  function setSpeed(v) {
    speed = v;
    audio.defaultPlaybackRate = v;
    audio.playbackRate = v;
    $('pl-speed').textContent = fmtSpeed(v);
    if (st) { st.speed = v; save(true); }
  }

  function fmtSpeed(v) { return (Math.round(v * 100) / 100) + 'x'; }

  function speedMenu(anchor) {
    RC.menu.open([h('div', { class: 'popover-title', text: 'Speed' }),
      SPEEDS.map(v => h('button', { class: v === speed ? 'on' : '', text: fmtSpeed(v), onclick: () => { RC.menu.close(); setSpeed(v); } }))], anchor);
  }

  function sleepMenu(anchor) {
    const hasCh = chapters().length > 0;
    RC.menu.open([h('div', { class: 'popover-title', text: 'Sleep timer' }),
      h('button', { class: !sleep ? 'on' : '', text: 'Off', onclick: () => { RC.menu.close(); setSleep(null); } }),
      SLEEPS.map(m => h('button', { class: sleep && sleep.mins === m ? 'on' : '', text: m + ' minutes', onclick: () => { RC.menu.close(); setSleep({ kind: 'time', mins: m, until: Date.now() + m * 60000 }); } })),
      hasCh && h('button', { class: sleep && sleep.kind === 'chapter' ? 'on' : '', text: 'End of chapter', onclick: () => { RC.menu.close(); setSleep({ kind: 'chapter', chapter: chapterAt(audio.currentTime), track: idx }); } }),
      h('button', { class: sleep && sleep.kind === 'track' ? 'on' : '', text: 'End of track', onclick: () => { RC.menu.close(); setSleep({ kind: 'track' }); } })
    ], anchor);
  }

  function setSleep(s) {
    sleep = s;
    paintSleep();
    if (s) RC.toast(s.kind === 'time' ? 'Stopping in ' + s.mins + ' minutes' : s.kind === 'chapter' ? 'Stopping at the end of this chapter' : 'Stopping at the end of this track', 1800);
  }

  function paintSleep() {
    const b = $('pl-sleep');
    b.classList.toggle('on', !!sleep);
    const lbl = $('pl-sleep-left');
    if (!sleep) lbl.textContent = '';
    else if (sleep.kind === 'time') lbl.textContent = Math.max(0, Math.ceil((sleep.until - Date.now()) / 60000)) + 'm';
    else lbl.textContent = sleep.kind === 'chapter' ? 'ch' : 'tr';
  }

  function checkSleep() {
    if (!sleep || audio.paused) return;
    if (sleep.kind === 'time') {
      const left = sleep.until - Date.now();
      paintSleep();
      if (left <= 0) { setSleep(null); fading = false; audio.pause(); audio.volume = S.volume; RC.toast('Sleep timer: stopped'); }
      else if (left < 8000) { fading = true; audio.volume = S.volume * Math.max(0.05, left / 8000); }
    } else if (sleep.kind === 'chapter') {
      const k = chapterAt(audio.currentTime);
      if (idx !== sleep.track || k > sleep.chapter) {
        setSleep(null);
        audio.pause();
        const c = chapters();
        if (idx === sleep.track && c[k]) audio.currentTime = c[k].start;
        RC.toast('Sleep timer: stopped at the end of the chapter');
      }
    }
  }

  // Bookmarks.

  async function addBookmark() {
    if (!rec || !st) return;
    const time = files ? audio.currentTime : (st.position ? st.position.time : 0);
    st.bookmarks = st.bookmarks || [];
    const dup = st.bookmarks.find(b => b.track === idx && Math.abs(b.time - time) < 2);
    if (dup) { RC.toast('Already bookmarked here'); return; }
    st.bookmarks.push({ id: Date.now().toString(36), track: idx, time, note: '', createdAt: Date.now() });
    sortMarks();
    await save(true);
    RC.toast('Bookmarked ' + RC.time(time) + (rec.tracks.length > 1 ? ' in track ' + (idx + 1) : ''));
    if (!panelEl.hidden && panelTab === 'marks') paintPanel();
  }

  function sortMarks() { st.bookmarks.sort((a, b) => a.track - b.track || a.time - b.time); }

  async function jumpTo(trackIdx, time) {
    if (!files) {
      await RC.App.play(rec.id, { stay: true, at: { track: trackIdx, time } });
      return;
    }
    if (trackIdx === idx) { seek(time); if (audio.paused) play(); }
    else load(trackIdx, time, true);
  }

  // The state object is the record's saved position, speed and bookmarks.
  async function save(force) {
    if (!rec || !st || !files) return;
    const now = Date.now();
    if (!force && now - lastSave < 1000) return;
    lastSave = now;
    st.position = { track: idx, time: audio.error || dropped ? lastTime : audio.readyState >= 1 ? audio.currentTime : (pendingSeek || 0), updatedAt: now };
    st.speed = speed;
    st.updatedAt = now;
    try { await RC.DB.put('state', st); } catch (e) { console.warn('Could not save position', e); }
    RC.Library.updateState(st);
  }

  async function reloadState(id) {
    if (!rec || rec.id !== id) return;
    st = (await RC.DB.get('state', id)) || { id, position: null, bookmarks: [] };
    if (!panelEl.hidden) paintPanel();
  }

  // Painting.

  function paintRecord() {
    const cover = RC.Library.coverUrl(rec.id);
    $('pl-record-title').textContent = rec.title;
    $('pl-record-artist').textContent = rec.artist || '';
    for (const id of ['pl-label', 'mini-label']) {
      const el = $(id);
      el.style.backgroundImage = cover ? 'url("' + cover + '")' : '';
      el.style.setProperty('--hue', RC.Library.hue(rec));
    }
    $('pl-backdrop').style.backgroundImage = cover ? 'url("' + cover + '")' : '';
    $('pl-backdrop').style.setProperty('--hue', RC.Library.hue(rec));
    $('pl-speed').textContent = fmtSpeed(speed);
    $('mini-record').textContent = rec.title;
    if (!panelEl.hidden) paintPanel();
  }

  function coverChanged(id) {
    if (rec && rec.id === id) { paintRecord(); updateMetadata(); }
  }

  function recordChanged(r) {
    if (rec && rec.id === r.id) { r.tracks.forEach((t, i) => { if (rec.tracks[i] && !t.duration) t.duration = rec.tracks[i].duration; }); rec = r; paintRecord(); paintTrack(); }
  }

  // The record's files have been read: the track that is playing carries on, wherever it now sits in the list.
  function recordRead(r) {
    if (!rec || rec.id !== r.id) return;
    const old = rec, had = files;
    const move = RC.Scan.mover(old.tracks, r.tracks);
    const back = RC.Scan.mover(r.tracks, old.tracks);
    const playing = track();
    rec = r;
    idx = move(idx);
    if (st) RC.Scan.moveMarks(st, move);
    if (sleep && sleep.track != null) sleep.track = move(sleep.track);
    if (track() && playing && !track().duration) track().duration = playing.duration;
    if (had) {
      files = r.tracks.map((t, i) => old.tracks[back(i)].path.toLowerCase() === t.path.toLowerCase() ? had[back(i)] : null);
      if (S.shuffle && order.length === r.tracks.length) order = order.map(move);
      else makeOrder();
      save(true);
      filesChanged();
    }
    paintRecord();
    paintTrack();
    updateMetadata();
  }

  function paintTrack() {
    const t = track();
    if (!t) return;
    $('pl-track-title').textContent = t.title;
    const sub = [];
    if (rec.tracks.length > 1) sub.push('Track ' + (idx + 1) + ' of ' + rec.tracks.length);
    if (t.artist && t.artist !== rec.artist) sub.push(t.artist);
    $('pl-track-sub').textContent = sub.join('  -  ');
    $('mini-track').textContent = t.title;
    paintChapter(true);
    $('pl-scrub').max = t.duration || 1;
    if (!panelEl.hidden && panelTab === 'tracks') paintPanel();
  }

  function paintChapter(force) {
    const c = chapters();
    const k = c.length ? chapterAt(files ? audio.currentTime : 0) : -1;
    if (!force && k === lastChapter) return;
    lastChapter = k;
    $('pl-chapter').textContent = k >= 0 ? (c[k].title || 'Chapter ' + (k + 1)) : '';
    if (!force && !panelEl.hidden && panelTab === 'tracks') paintPanel();
  }

  function onTime() {
    if (!audio.error && audio.readyState >= 1 && !audio.seeking) lastTime = audio.currentTime;
    if (!scrubbing) syncTime();
    paintChapter(false);
    checkSleep();
    watchEnd();
    const now = Date.now();
    if (now - lastSave > 5000) save(true);
    if (now - lastPosState > 4000) { lastPosState = now; positionState(); }
  }

  function syncTime() { showTimes(audio.currentTime); }

  function showTimes(t) {
    const d = (isFinite(audio.duration) && files ? audio.duration : 0) || (track() && track().duration) || 0;
    const scrub = $('pl-scrub');
    if (d) scrub.max = d;
    $('pl-elapsed').textContent = RC.time(t);
    $('pl-remaining').textContent = '-' + RC.time(Math.max(0, d - t) / (speed || 1));
    paintBar(t, d);
  }

  function paintBar(t, d) {
    const scrub = $('pl-scrub');
    if (!scrubbing) scrub.value = t;
    scrub.style.setProperty('--fill', d ? (t / d * 100).toFixed(3) + '%' : '0%');
    $('mini-progress').style.width = d ? (t / d * 100).toFixed(3) + '%' : '0';
  }

  // Moves the progress bars every frame while playing, between the browser's time updates.
  let barFrame = 0;
  function barLoop() {
    barFrame = 0;
    if (!isPlaying() || document.hidden) return;
    const d = isFinite(audio.duration) ? audio.duration : 0;
    if (d) paintBar(audio.currentTime, d);
    barFrame = requestAnimationFrame(barLoop);
  }
  function startBarLoop() { if (!barFrame) barFrame = requestAnimationFrame(barLoop); }

  // The label turns faster at higher speeds.
  function setSpin() {
    document.documentElement.style.setProperty('--spin', (1.8 / (audio.playbackRate || 1)).toFixed(2) + 's');
  }

  function onPlayState() {
    const on = isPlaying();
    $('pl-play').innerHTML = RC.icon(on ? 'pause' : 'play', 30);
    $('pl-play').setAttribute('aria-label', on ? 'Pause' : 'Play');
    $('mini-play').innerHTML = RC.icon(on ? 'pause' : 'play');
    view.classList.toggle('playing', on);
    mini.classList.toggle('playing', on);
    RC.Library.setPlaying(rec && rec.id, on);
    if (on) startBarLoop();
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = on ? 'playing' : 'paused';
  }

  // Looks for the tracks again after a download or a refresh.
  async function filesChanged() {
    const r = rec;
    if (!r || !files) return;
    const list = await RC.Files.resolve(r);
    if (rec !== r || !files) return;
    files = list;
    if (!panelEl.hidden) paintPanel();
  }

  // A mix's tracks changed: map gives each old track index its new one.
  async function tracksChanged(mix, map) {
    if (!rec || rec.id !== mix.id) return;
    const list = files && await RC.Files.resolve(mix);
    if (!rec || rec.id !== mix.id) return;
    rec = mix;
    if (files && list) {
      files = list;
      if (map) {
        if (map.has(idx)) idx = map.get(idx);
        else { audio.pause(); idx = Math.min(idx, rec.tracks.length - 1); if (idx >= 0) load(idx, 0, false); }
      }
      makeOrder();
    }
    if (st) RC.DB.get('state', mix.id).then(x => { if (x && rec && rec.id === x.id) st = x; });
    paintTrack();
    paintPanel();
  }

  // Panel: tracks with chapters, and bookmarks.

  function togglePanel(tab) {
    if (!panelEl.hidden && (!tab || tab === panelTab)) { panelEl.hidden = true; return; }
    if (tab) panelTab = tab;
    panelEl.hidden = false;
    paintPanel();
  }

  function paintPanel() {
    if (!rec) return;
    $('panel-tabs').replaceChildren(
      h('button', { class: panelTab === 'tracks' ? 'on' : '', text: 'Tracks', onclick: () => { panelTab = 'tracks'; paintPanel(); } }),
      h('button', { class: panelTab === 'marks' ? 'on' : '', text: 'Bookmarks', onclick: () => { panelTab = 'marks'; paintPanel(); } }));
    const body = $('panel-body');
    if (panelTab === 'tracks') {
      const kNow = chapterAt(files ? audio.currentTime : 0);
      const mix = rec.kind === 'mix';
      const items = [];
      if (mix) {
        items.push(h('div', { class: 'panel-actions mix-actions' },
          !RC.Server.on() && h('button', { class: 'pill-btn small', text: 'Add tracks', onclick: () => RC.Mixes.addFiles(rec.id) }),
          rec.tracks.length && h('button', { class: 'text-btn', text: editingMix ? 'Done' : 'Edit', onclick: () => { editingMix = !editingMix; paintPanel(); } })));
        if (!rec.tracks.length) items.push(h('div', { class: 'panel-note', text: 'This mix is empty. ' + (RC.Server.on() ? 'Add tracks from any record' : 'Add tracks from files here, or from any record') + ': open it, then use + next to a track in its list.' }));
      }
      if (rec.draft) items.push(h('div', { class: 'panel-note', text: 'Track names and lengths fill in as they are read from your media server.' }));
      rec.tracks.forEach((t, i) => {
        const gone = files && !files[i];
        items.push(h('div', { class: 'track-line' + (i === idx ? ' current' : '') + (gone ? ' gone' : '') },
          h('button', { class: 'list-item track-row' + (i === idx ? ' current' : ''), onclick: () => jumpTo(i, 0) },
            h('span', { class: 'track-no', text: String(i + 1) }),
            h('span', { class: 'track-name', text: t.title + (gone ? ' (not in the collection)' : '') }),
            h('span', { class: 'track-dur', text: t.duration ? RC.time(t.duration) : '' })),
          mix && editingMix
            ? [h('button', { class: 'icon-btn', title: 'Move up', 'aria-label': 'Move up', html: RC.icon('up'), disabled: i === 0, onclick: () => RC.Mixes.move(rec.id, i, -1) }),
              h('button', { class: 'icon-btn', title: 'Move down', 'aria-label': 'Move down', html: RC.icon('down'), disabled: i === rec.tracks.length - 1, onclick: () => RC.Mixes.move(rec.id, i, 1) }),
              h('button', { class: 'icon-btn', title: 'Remove from mix', 'aria-label': 'Remove from mix', html: RC.icon('close'), onclick: () => RC.Mixes.removeTrack(rec.id, i) })]
            : h('button', { class: 'icon-btn', title: 'Add to a mix', 'aria-label': 'Add to a mix', html: RC.icon('plus'), onclick: e => RC.Mixes.addTracksFrom(rec.id, [i], e.currentTarget) })));
        (t.chapters || []).forEach((c, k) => {
          items.push(h('button', { class: 'list-item chapter-row' + (i === idx && k === kNow ? ' current' : ''), onclick: () => jumpTo(i, c.start) },
            h('span', { class: 'track-name', text: c.title || 'Chapter ' + (k + 1) }),
            h('span', { class: 'track-dur', text: RC.time(c.start) })));
        });
      });
      RC.fill(body, items);
      const cur = body.querySelector('.chapter-row.current') || body.querySelector('.current');
      if (cur) requestAnimationFrame(() => { body.scrollTop = cur.offsetTop - body.clientHeight / 2 + cur.offsetHeight / 2; });
    } else {
      const marks = (st && st.bookmarks) || [];
      body.replaceChildren(
        h('div', { class: 'panel-actions' }, h('button', { class: 'pill-btn small', text: 'Bookmark this spot', onclick: addBookmark })),
        ...(marks.length ? marks.map(markRow) : [h('div', { class: 'panel-note', text: 'No bookmarks yet. Press the bookmark button, or B on a keyboard, to mark the current spot. Bookmarks are kept with the record and go with its exported listening data.' })]));
    }
  }

  function markRow(b) {
    const t = rec.tracks[b.track];
    const where = (rec.tracks.length > 1 ? 'Track ' + (b.track + 1) + '  ' : '') + RC.time(b.time);
    const c = t && t.chapters && t.chapters.length ? t.chapters.filter(x => x.start <= b.time + 0.01).pop() : null;
    return h('div', { class: 'mark-row' },
      h('button', { class: 'list-item', onclick: () => jumpTo(b.track, b.time) },
        b.note ? b.note : (c && c.title) || (t ? t.title : ''),
        h('small', { text: where + (b.note && c && c.title ? '  -  ' + c.title : '') })),
      h('button', { class: 'icon-btn', title: 'Edit note', 'aria-label': 'Edit note', html: RC.icon('list'), onclick: () => editMark(b) }),
      h('button', { class: 'icon-btn', title: 'Delete bookmark', 'aria-label': 'Delete bookmark', html: RC.icon('close'), onclick: () => deleteMark(b) }));
  }

  async function editMark(b) {
    const v = prompt('Note for this bookmark', b.note || '');
    if (v == null) return;
    b.note = v.trim();
    await RC.DB.put('state', st);
    paintPanel();
  }

  async function deleteMark(b) {
    st.bookmarks = st.bookmarks.filter(x => x !== b);
    await RC.DB.put('state', st);
    paintPanel();
  }

  // Lock screen, headphones and media keys.

  function mediaSession() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (a, fn) => { try { ms.setActionHandler(a, fn); } catch (e) { /* unsupported action */ } };
    // iOS freezes a paused app, so there the system plays and pauses the audio element itself.
    set('play', RC.Files.iOS ? null : () => { if (files) play(); });
    set('pause', RC.Files.iOS ? null : () => audio.pause());
    set('previoustrack', prev);
    set('nexttrack', next);
    // On iOS, skip handlers replace the lock screen's previous and next buttons.
    set('seekbackward', RC.Files.iOS ? null : d => skip(-((d && d.seekOffset) || 15)));
    set('seekforward', RC.Files.iOS ? null : d => skip((d && d.seekOffset) || 30));
    set('seekto', d => { if (d && d.seekTime != null) seek(d.seekTime); });
  }

  function updateMetadata() {
    if (!('mediaSession' in navigator) || !rec || typeof MediaMetadata === 'undefined') return;
    const t = track();
    const cover = RC.Library.coverUrl(rec.id);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t ? t.title : rec.title, artist: (t && t.artist) || rec.artist || '', album: rec.title,
      artwork: cover ? [{ src: cover, sizes: '640x640', type: 'image/jpeg' }] : []
    });
  }

  function positionState() {
    if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
    const d = audio.duration;
    if (!isFinite(d) || !d) return;
    try { navigator.mediaSession.setPositionState({ duration: d, playbackRate: audio.playbackRate || 1, position: Math.min(audio.currentTime, d) }); } catch (e) { /* bad values */ }
  }

  // Keyboard.

  function onKey(e) {
    if (!rec || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.closest && e.target.closest('input[type="text"], textarea, [contenteditable]')) return;
    const k = e.key;
    if (k === ' ' && (visible || files)) { e.preventDefault(); if (files) toggle(); else RC.App.play(rec.id, { stay: true }); return; }
    if (!visible) return;
    if (k === 'ArrowRight' || k === 'l') { e.preventDefault(); e.shiftKey ? next() : skip(30); }
    else if (k === 'ArrowLeft' || k === 'j') { e.preventDefault(); e.shiftKey ? prev() : skip(-15); }
    else if (k === 'n') next();
    else if (k === 'p') prev();
    else if (k === 'b') addBookmark();
    else if (k === 't') togglePanel('tracks');
    else if (k === 'm') togglePanel('marks');
    else if (k === 's') toggleShuffle();
    else if (k === 'r') cycleRepeat();
    else if (k === ']' || k === '[') {
      const i = SPEEDS.indexOf(speed);
      const j = Math.max(0, Math.min(SPEEDS.length - 1, (i < 0 ? SPEEDS.indexOf(1) : i) + (k === ']' ? 1 : -1)));
      setSpeed(SPEEDS[j]);
      RC.toast('Speed ' + fmtSpeed(SPEEDS[j]), 1000);
    } else if (k === 'ArrowUp' || k === 'ArrowDown') {
      e.preventDefault();
      audio.volume = Math.max(0, Math.min(1, audio.volume + (k === 'ArrowUp' ? 0.05 : -0.05)));
      S.volume = audio.volume; S.save();
      $('pl-volume').value = audio.volume;
    } else if (k === 'Escape') {
      if (RC.menu.isOpen()) return;
      if (!panelEl.hidden) panelEl.hidden = true;
      else RC.App.closePlayer();
    }
  }

  function setVisible(v) {
    visible = v;
    view.hidden = !v;
    if (v) { setSpin(); onPlayState(); }
  }

  // Stops playback and forgets the record, for when it is removed.
  function eject(id) {
    if (!rec || rec.id !== id) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    if (url) URL.revokeObjectURL(url);
    url = null;
    rec = null; files = null; st = null;
    mini.hidden = true;
    document.body.classList.remove('has-mini');
    if (S.lastRecord === id) { S.lastRecord = null; S.save(); }
    RC.Library.setPlaying(null, false);
  }

  function current() { return rec ? rec.id : null; }
  function hasFiles() { return !!files; }

  return { init, prime, open, toggle, eject, current, hasFiles, setVisible, coverChanged, recordChanged, recordRead, tracksChanged, filesChanged, reloadState, jumpTo, save };
})();
