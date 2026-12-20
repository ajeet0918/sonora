/* Sonora front-end — vanilla JS, no build step. */
'use strict';

const $ = s => document.querySelector(s);
// Served over http the API is same-origin, whatever port it runs on: pinning a
// port makes a second instance silently read another server's data. Only a
// file:// page has to reach for the local server.
const BASE = location.protocol === 'file:' ? 'http://localhost:8569' : '';
const api = p => fetch(BASE + p).then(r => r.json());

const {
  dedupeSongs, dedupeSections, progressRatio, isSameRecording,
  artistKey, artistMatches, isArtistSaved, toggleSavedArtist, formatClock,
  parseSleepMinutes, fadeWindowMs, sleepFadeVolume,
  SLEEP_PRESETS, formatDuration, sleepCountdown, stopsAfterCurrent,
  SEED_SHELVES, shelfKey, POD_SEED_SEARCHES, dedupeShows, pickSeededShows, mapPodcastShows, parsePodcastFeed, podcastEpisodeSong,
  queueMove, queueRemove, queuePlayNext, isNewerVersion, EQ_BANDS, EQ_PRESETS, normalizeEqBands,
  formatBytes, mediaPositionMs,
} = window.SonoraCore;

// Bumped with every release; version.json on the repo is what the app compares
// against, so this constant and that file are the whole update channel.
const APP_VERSION = '1.10';
const UPDATE_URL = 'https://raw.githubusercontent.com/ajeet0918/sonora/main/version.json';

// A truncated or hand-corrupted value (quota eviction mid-write on Android)
// must degrade to defaults: one bad read otherwise throws at module top level
// and the whole app comes up blank with no way to recover in-app.
function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const value = JSON.parse(raw);
    const shaped = Array.isArray(fallback) ? Array.isArray(value) : value && typeof value === 'object';
    return shaped ? value : fallback;
  } catch { return fallback; }
}

const state = {
  queue: [], index: -1, view: 'home', playing: false,
  shuffle: false, repeat: 'off', lastVolume: 0.9,
  liked: dedupeSongs(readJSON('sonora.liked', [])),
  playlists: readJSON('sonora.playlists', [])
    .map(p => ({ ...p, songs: dedupeSongs(p.songs || []) })),
  history: dedupeSongs(readJSON('sonora.recent', [])),
  savedArtists: readJSON('sonora.savedArtists', []),
  shows: readJSON('sonora.shows', []).filter(x => x && x.feed && x.kind !== 'audiobook'),
  lastShow: null,
};

const audio = $('#audio');
let resumePos = 0;
let loadSeq = 0;

/* ---------- equalizer ----------
   A five-biquad WebAudio chain taps the shared <audio> element. Chrome only
   routes the element through the graph while the chain actually reaches the
   destination, so disconnecting the last edge puts playback back on the
   direct path — that is the bypass, and also what protects cross-origin
   podcast files, which a graph must silence if CORS has not cleared them. */
let eq = null;
function buildEqGraph() {
  if (eq) { if (eq.ctx.state === 'suspended') eq.ctx.resume().catch(() => {}); return eq; }
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  try {
    const ctx = new Ctx();
    const src = ctx.createMediaElementSource(audio);
    const kinds = ['lowshelf', 'peaking', 'peaking', 'peaking', 'highshelf'];
    const filters = EQ_BANDS.map((f, i) => {
      const b = ctx.createBiquadFilter();
      b.type = kinds[i];
      b.frequency.value = f;
      b.Q.value = 0.8;
      return b;
    });
    filters.reduce((a, b) => { a.connect(b); return b; });
    eq = { ctx, src, filters, routed: false };
  } catch { eq = null; }
  return eq;
}
function applyEqBands() {
  if (eq) eq.filters.forEach((f, i) => { f.gain.value = prefs.eq.bands[i]; });
}
function setEqRouted(sameOrigin) {
  if (!eq) return;
  const want = !!(prefs.eq.on && sameOrigin);
  if (want === eq.routed) return;
  eq.routed = want;
  const last = eq.filters[4];
  try { last.disconnect(eq.ctx.destination); } catch {}
  if (want) {
    applyEqBands();
    last.connect(eq.ctx.destination);
    if (eq.ctx.state === 'suspended') eq.ctx.resume().catch(() => {});
  }
}
// An AudioContext may only start from a user gesture, and the boot-time cue
// is not one: build lazily on the first tap whenever the EQ is meant to be on.
function ensureEqGraph() {
  if (!prefs.eq.on) return;
  if (!buildEqGraph()) { toast('Equalizer is not available in this browser'); return; }
  setEqRouted(!(state.queue[state.index] || {}).ext);
}
document.addEventListener('pointerdown', ensureEqGraph, { once: true });

const prefs = Object.assign(
  { autoScroll: true, xfade: 0, sleepMode: 'off', sleepEnd: 0, sleepMs: 0,
    eq: { on: false, bands: [0, 0, 0, 0, 0] } },
  readJSON('sonora.prefs', {}));
prefs.eq = Object.assign({ on: false, bands: [0, 0, 0, 0, 0] }, prefs.eq && typeof prefs.eq === 'object' ? prefs.eq : {});
prefs.eq.bands = normalizeEqBands(prefs.eq.bands);
function savePrefs() { try { localStorage.setItem('sonora.prefs', JSON.stringify(prefs)); } catch {} }

/* ---------- helpers ---------- */
function fmt(s) {
  s = Math.max(0, Math.floor(s || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function rawAttr(o) { return encodeURIComponent(JSON.stringify(o)).replace(/'/g, '%27'); }
function readCache(k, maxAge) { const v = readJSON(k, null); return v && Date.now() - v.ts < maxAge ? v.data : null; }
function writeCache(k, data) { try { localStorage.setItem(k, JSON.stringify({ ts: Date.now(), data })); } catch {} }
function nativeMedia(o) { try { window.Sonora && Sonora.post(JSON.stringify(o)); } catch {} }
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}
function saveStorage() {
  // A quota write failure loses persistence for this change only; the session
  // keeps working from in-memory state, so it must not throw past this point.
  try {
    localStorage.setItem('sonora.liked', JSON.stringify(state.liked));
    localStorage.setItem('sonora.playlists', JSON.stringify(state.playlists));
    localStorage.setItem('sonora.recent', JSON.stringify(state.history.slice(0, 40)));
    localStorage.setItem('sonora.savedArtists', JSON.stringify(state.savedArtists));
    localStorage.setItem('sonora.shows', JSON.stringify(state.shows));
  } catch (e) { console.warn('Sonora: could not persist library', e); }
  renderPlaylists();
}

/* dominant colour of artwork → drives the glow accents */
function tintFromArt(url) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    const c = document.createElement('canvas');
    c.width = c.height = 24;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, 24, 24);
    const d = ctx.getImageData(0, 0, 24, 24).data;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) {
      const mx = Math.max(d[i], d[i + 1], d[i + 2]);
      if (mx < 40 || mx > 245) continue; // skip near-black/white
      r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
    }
    if (!n) return;
    const rgb = [r, g, b].map(v => Math.round(v / n));
    $('#player-glow').style.background = `rgb(${rgb})`;
    document.documentElement.style.setProperty('--fs-color', `rgb(${rgb.map(v => Math.min(255, v * 1.6 | 0)).join(',')})`);
  };
  img.src = url;
}

/* ---------- offline downloads ----------
   Metadata and audio blobs sit in separate IndexedDB stores so boot only reads
   small records; blobs load lazily on play and play back from a blob URL, which
   stays same-origin and therefore still feeds the WebAudio equalizer. Podcast
   enclosures are cross-origin and cannot be fetched, so they are never offered. */
const OFFLINE_DB = 'sonora-offline';
const offlineIds = new Set();
const offlineMeta = new Map();
const offlineUrls = new Map();
const offlineBusy = new Map();
let offlineDbPromise = null;
const DL_ICON = '<svg viewBox="0 0 24 24"><path d="M11 4h2v8.2l3.3-3.3 1.4 1.4L12 16 6.3 10.3l1.4-1.4L11 12.2zM5 18h14v2H5z"/></svg>';
const DL_DONE_ICON = '<svg viewBox="0 0 24 24"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>';

function offlineDb() {
  if (offlineDbPromise) return offlineDbPromise;
  offlineDbPromise = new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
    const req = indexedDB.open(OFFLINE_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB failed'));
  });
  offlineDbPromise.catch(() => { offlineDbPromise = null; });
  return offlineDbPromise;
}
function offlineReq(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}
function offlineTx(stores, mode, fn) {
  return offlineDb().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB write aborted'));
    fn(tx);
  }));
}
async function offlineInit() {
  try {
    const db = await offlineDb();
    const metas = await offlineReq(db.transaction('meta', 'readonly').objectStore('meta').getAll());
    offlineMeta.clear();
    offlineIds.clear();
    (metas || []).forEach(m => { if (m && m.id) { offlineMeta.set(m.id, m); offlineIds.add(m.id); } });
    try { navigator.storage && navigator.storage.persist && navigator.storage.persist().catch(() => {}); } catch {}
  } catch {}
  syncDownloadButtons();
}
function offlineSave(s, blob) {
  const meta = { id: s.id, title: s.title, artist: s.artist, art: s.art, duration: s.duration || 0,
    enc: s.enc || '', album: s.album || '', size: blob.size, savedAt: Date.now() };
  return offlineTx(['meta', 'blobs'], 'readwrite', tx => {
    tx.objectStore('meta').put(meta);
    tx.objectStore('blobs').put({ id: s.id, blob });
  }).then(() => meta);
}
async function offlineRemove(id, keepUrl) {
  const url = offlineUrls.get(id);
  if (url && !keepUrl) { URL.revokeObjectURL(url); offlineUrls.delete(id); }
  offlineMeta.delete(id);
  offlineIds.delete(id);
  await offlineTx(['meta', 'blobs'], 'readwrite', tx => {
    tx.objectStore('meta').delete(id);
    tx.objectStore('blobs').delete(id);
  });
}
function offlinePruneUrls(keepId) {
  for (const [id, url] of [...offlineUrls]) {
    if (id !== keepId && !offlineIds.has(id)) { URL.revokeObjectURL(url); offlineUrls.delete(id); }
  }
}
async function offlineAudioUrl(id) {
  if (offlineUrls.has(id)) return offlineUrls.get(id);
  const db = await offlineDb();
  const rec = await offlineReq(db.transaction('blobs', 'readonly').objectStore('blobs').get(id));
  if (!rec || !rec.blob) return null;
  const url = URL.createObjectURL(rec.blob);
  offlineUrls.set(id, url);
  return url;
}
async function downloadTrack(s, quiet) {
  if (!s || !s.id || s.ext) return false;
  if (offlineIds.has(s.id)) return true;
  if (offlineBusy.has(s.id)) return false;
  offlineBusy.set(s.id, 'downloading');
  syncDownloadButtons();
  try {
    const r = await fetch(streamURL(s));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const blob = await r.blob();
    if (!blob.size) throw new Error('Empty audio');
    const old = offlineUrls.get(s.id);
    if (old) { URL.revokeObjectURL(old); offlineUrls.delete(s.id); }
    const meta = await offlineSave(s, blob);
    offlineIds.add(s.id);
    offlineMeta.set(s.id, meta);
    if (!quiet) toast(`Saved "${s.title}" offline`);
    return true;
  } catch {
    if (!quiet) toast(`Could not download "${s.title}"`);
    return false;
  } finally {
    offlineBusy.delete(s.id);
    syncDownloadButtons();
    refreshStorageUI();
  }
}
async function toggleDownload(s) {
  if (!s || !s.id || s.ext || offlineBusy.has(s.id)) return;
  if (offlineIds.has(s.id)) {
    offlineBusy.set(s.id, 'removing');
    syncDownloadButtons();
    const cur = state.queue[state.index];
    try {
      await offlineRemove(s.id, !!(cur && cur.id === s.id));
      toast(`Removed "${s.title}" from offline`);
    } catch {
      toast('Could not remove download');
    }
    offlineBusy.delete(s.id);
    syncDownloadButtons();
    refreshStorageUI();
    return;
  }
  await downloadTrack(s);
}
async function downloadMany(songs, btn) {
  const list = dedupeSongs((songs || []).filter(s => s && s.id && !s.ext));
  const todo = list.filter(s => !offlineIds.has(s.id));
  if (!todo.length) { toast('Already saved offline'); return; }
  if (btn) { btn.disabled = true; btn.textContent = `Downloading 0/${todo.length}…`; }
  let ok = 0;
  for (let i = 0; i < todo.length; i++) {
    if (btn) btn.textContent = `Downloading ${i + 1}/${todo.length}…`;
    if (await downloadTrack(todo[i], true)) ok++;
  }
  if (btn) { btn.disabled = false; btn.textContent = '⤓ Download'; }
  toast(ok ? `Saved ${ok} song${ok > 1 ? 's' : ''} offline` : 'Nothing could be downloaded');
  refreshStorageUI();
}
function offlineSummary() {
  let bytes = 0;
  offlineMeta.forEach(m => { bytes += Number(m.size) || 0; });
  return { count: offlineIds.size, bytes };
}
function refreshStorageUI() {
  const sub = $('#set-dl-sub'), btn = $('#set-dl-clear');
  if (!sub) return;
  const { count, bytes } = offlineSummary();
  sub.textContent = count
    ? `${count} song${count > 1 ? 's' : ''} · ${formatBytes(bytes)} on this device`
    : 'Save songs or playlists to play without a connection';
  if (btn) btn.disabled = !count;
}
function syncDownloadButtons() {
  document.querySelectorAll('.act-dl').forEach(btn => {
    const row = btn.closest('[data-id]');
    const id = row && row.dataset.id;
    if (!id) return;
    const on = offlineIds.has(id), busy = offlineBusy.get(id);
    const stateKey = on ? 'on' : 'off';
    btn.classList.toggle('on', on);
    btn.classList.toggle('busy', !!busy);
    btn.disabled = !!busy;
    if (btn.dataset.dl !== stateKey) {
      btn.innerHTML = on ? DL_DONE_ICON : DL_ICON;
      btn.dataset.dl = stateKey;
    }
    btn.title = busy ? (busy === 'removing' ? 'Removing…' : 'Downloading…')
      : on ? 'Remove download' : 'Download for offline';
    btn.setAttribute('aria-label', btn.title);
  });
}

/* ---------- track rendering ---------- */
function cardHTML(s, shelf) {
  return `<div class="card" role="button" tabindex="0" data-id="${esc(s.id)}" ${shelf ? `data-shelf="${shelf}"` : ''} data-raw='${rawAttr(s)}' aria-label="${esc(s.title)} by ${esc(s.artist)}">
    <img loading="lazy" src="${esc(s.art)}" alt="">
    <div class="t">${esc(s.title)}</div>
    <div class="a">${esc(s.artist)}</div>
    <span class="fab"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span>
  </div>`;
}
function trackHTML(s, context) {
  const isCur = state.queue[state.index] && state.queue[state.index].id === s.id;
  const dl = offlineIds.has(s.id);
  const dlBtn = s.ext ? '' : `<button class="icon-btn sm act-dl${dl ? ' on' : ''}" data-dl="${dl ? 'on' : 'off'}" title="${dl ? 'Remove download' : 'Download for offline'}" aria-label="${dl ? 'Remove download' : 'Download for offline'}">${dl ? DL_DONE_ICON : DL_ICON}</button>`;
  return `<div class="track${isCur ? ' playing' : ''}" data-id="${esc(s.id)}" data-raw='${rawAttr(s)}' data-ctx="${context}">
    <img loading="lazy" src="${esc(s.art)}" alt="">
    <div style="min-width:0">
      <div class="tt">${isCur ? '<span class="eq"><i></i><i></i><i></i></span>' : ''}${esc(s.title)}</div>
      <div class="ta">${esc(s.artist)}${s.album ? ` · ${esc(s.album)}` : ''}</div>
    </div>
    <div style="display:flex;align-items:center;gap:12px">
      <span class="dur">${fmt(s.duration)}</span>
      <div class="row-actions">
        ${dlBtn}
        <button class="icon-btn sm act-like" title="Like"><svg viewBox="0 0 24 24"><path d="M12 21s-7.5-4.9-10-9.2C.4 8.6 2.4 5 5.9 5c2 0 3.3 1.1 4.1 2.3h4c.8-1.2 2.1-2.3 4.1-2.3 3.5 0 5.5 3.6 3.9 6.8C19.5 16.1 12 21 12 21z"/></svg></button>
        <button class="icon-btn sm act-add" title="Add to playlist"><svg viewBox="0 0 24 24"><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z"/></svg></button>
      </div>
    </div>
  </div>`;
}
function bindTrackClicks(root) {
  root.querySelectorAll('.card[tabindex]').forEach(el => el.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); }
  }));
  root.querySelectorAll('.card, .track').forEach(el => {
    el.addEventListener('click', e => {
      const song = JSON.parse(decodeURIComponent(el.dataset.raw));
      if (e.target.closest('.act-dl')) { e.stopPropagation(); return toggleDownload(song); }
      if (e.target.closest('.act-like')) return like(song);
      if (e.target.closest('.act-add')) return openAddMenu(e.target.closest('.act-add'), song);
      // The play badge means "start here", the card itself means "open the list".
      if (e.target.closest('.fab') && el.dataset.shelf) {
        const list = (SHELF_DB[el.dataset.shelf] || {}).songs || [song];
        return playGroup(list, Math.max(0, list.findIndex(x => x.id === song.id)));
      }
      if (el.dataset.shelf) return showShelfBox(el.dataset.shelf, song.id);
      const group = [...el.parentElement.querySelectorAll('.card[data-id], .track[data-id]')].map(x => JSON.parse(decodeURIComponent(x.dataset.raw)));
      playGroup(group, group.findIndex(s => s.id === song.id));
    });
  });
}

/* ---------- playback ---------- */
function playGroup(songs, i) {
  const list = dedupeSongs(songs || []);
  if (!list.length) return;
  const wanted = (songs || [])[i];
  let index = wanted ? list.findIndex(s => s.id === wanted.id) : 0;
  if (index < 0) index = Math.min(Math.max(0, i || 0), list.length - 1);
  state.queue = list;
  state.index = index;
  loadCurrent();
}
function streamURL(s) {
  // A podcast enclosure is already a seekable audio file; only Saavn ids need
  // the local relay that decrypts and re-proxies them.
  if (s.ext) return s.ext;
  return `${BASE}/api/stream/${s.id}?e=${encodeURIComponent(s.enc || '')}`
    + `&t=${encodeURIComponent(s.title)}&a=${encodeURIComponent(s.artist)}`;
}
function loadCurrent(cue) {
  const s = state.queue[state.index];
  if (!s) return;
  const tok = ++loadSeq;
  const start = (src, sameOrigin) => {
    if (tok !== loadSeq) return;
    offlinePruneUrls(s.id);
    xfadeFired = false;
    audio.volume = 0.9;
    audio.src = src;
    // A boot cue restores the last session paused, at position: the row and the
    // elapsed time come back, but making noise stays the user's first tap.
    resumePos = cue ? (Number(s.resumePos) || 0) : 0;
    if (!cue) audio.play().catch(() => {});
    setEqRouted(sameOrigin);
    $('#p-title').textContent = s.title;
    $('#p-artist').textContent = s.artist;
    $('#fs-title').textContent = s.title;
    $('#fs-artist').textContent = s.artist;
    $('#p-art').src = s.art;
    $('#fs-art').src = s.art;
    tintFromArt(s.art);
    if ($('#fs-lyrics').classList.contains('open')) { lyLines = null; lyActive = -1; ensureLyricsFor(s); }
    else closeLyrics();
    $('#btn-like').classList.toggle('liked', state.liked.some(x => isSameRecording(x, s)));
    $('#fs-like-btn').classList.toggle('liked', state.liked.some(x => isSameRecording(x, s)));
    if (!state.history[0] || !isSameRecording(state.history[0], s)) {
      state.history = dedupeSongs([s, ...state.history.filter(x => !isSameRecording(x, s))]).slice(0, 40);
      saveStorage();
    }
    renderQueue();
    markPlayingRow();
    writeCache('sonora-queue', { q: state.queue, i: state.index, pos: cue ? resumePos : 0 });
    nativeMedia({ ev: 'meta', title: s.title, artist: s.artist, art: s.art,
      dur: (s.duration || 0) * 1000, pos: Math.round(resumePos * 1000) });
  };
  if (offlineIds.has(s.id)) {
    offlineAudioUrl(s.id)
      .then(url => start(url || streamURL(s), !!url || !s.ext))
      .catch(() => { if (tok === loadSeq) start(streamURL(s), !s.ext); });
    return;
  }
  start(streamURL(s), !s.ext);
}
window.mediaCmd = (c, v) => {
  if (c === 'play') { if (audio.paused) $('#btn-play').click(); }
  else if (c === 'pause') { if (!audio.paused) $('#btn-play').click(); }
  else if (c === 'toggle') $('#btn-play').click();
  else if (c === 'next') next(true);
  else if (c === 'prev') prev();
  else if (c === 'seek') {
    const ms = Number(v);
    if (Number.isFinite(ms) && ms >= 0 && audio.src) {
      const max = Number.isFinite(audio.duration) ? audio.duration : Infinity;
      try { audio.currentTime = Math.min(ms / 1000, max); } catch {}
    }
  }
};
function markPlayingRow() {
  const cur = state.queue[state.index];
  document.querySelectorAll('.track').forEach(el => {
    const on = cur && el.dataset.id === cur.id;
    el.classList.toggle('playing', on);
    const tt = el.querySelector('.tt');
    if (tt) tt.querySelector('.eq')?.remove();
    if (on && tt) tt.insertAdjacentHTML('afterbegin', '<span class="eq"><i></i><i></i><i></i></span>');
  });
}
function next(manual) {
  if (state.repeat === 'one' && !manual) { audio.currentTime = 0; audio.play(); return; }
  if (state.shuffle) {
    state.index = Math.floor(Math.random() * state.queue.length);
  } else if (state.index < state.queue.length - 1) {
    state.index++;
  } else if (state.repeat === 'all') {
    state.index = 0;
  } else return;
  loadCurrent();
}
function prev() {
  if (audio.currentTime > 3) return (audio.currentTime = 0);
  if (state.index > 0) { state.index--; loadCurrent(); }
}

function sendMediaPos() {
  const m = mediaPositionMs(audio.currentTime, audio.duration);
  nativeMedia({ ev: 'pos', pos: m.pos, dur: m.dur });
}
audio.addEventListener('play', () => {
  state.playing = true; syncPlayIcons();
  nativeMedia({ ev: 'state', playing: true, ...mediaPositionMs(audio.currentTime, audio.duration) });
});
audio.addEventListener('pause', () => {
  state.playing = false; syncPlayIcons();
  nativeMedia({ ev: 'state', playing: false, ...mediaPositionMs(audio.currentTime, audio.duration) });
  saveQueuePos();
});
audio.addEventListener('loadedmetadata', () => {
  // Seek once the duration is known: a restored mid-song position lands the
  // player where the user left it before the first play.
  if (resumePos > 1 && isFinite(audio.duration) && audio.duration > resumePos + 1) audio.currentTime = resumePos;
  resumePos = 0;
  sendMediaPos();
});
audio.addEventListener('seeked', sendMediaPos);
let lastPosWrite = 0;
function saveQueuePos() {
  lastPosWrite = Date.now();
  writeCache('sonora-queue', { q: state.queue, i: state.index, pos: audio.currentTime || 0 });
}
audio.addEventListener('ended', () => {
  const st = sleepState();
  if (!stopsAfterCurrent(st, state.index >= state.queue.length - 1)) return next(false);
  stopPlaybackForSleep();
  toast(st.mode === 'song' ? 'Sleep timer — song finished, goodnight 🌙' : 'Sleep timer — queue finished, goodnight 🌙');
});
let xfadeFired = false, fadeTimer = null;
function fadeVolume(to, secs) {
  clearInterval(fadeTimer);
  const from = audio.volume, step = 100, n = Math.max(1, secs * 1000 / step);
  let i = 0;
  fadeTimer = setInterval(() => {
    i++;
    audio.volume = Math.min(1, Math.max(0, from + (to - from) * (i / n)));
    if (i >= n) clearInterval(fadeTimer);
  }, step);
}
audio.addEventListener('timeupdate', () => {
  const p = audio.duration ? audio.currentTime / audio.duration : 0;
  $('#progress-fill').style.width = $('#progress-fill-fs').style.width = `${p * 100}%`;
  $('#t-cur').textContent = $('#t-cur-fs').textContent = fmt(audio.currentTime);
  $('#t-dur').textContent = $('#t-dur-fs').textContent = fmt(audio.duration);
  if (!audio.paused && Date.now() - lastPosWrite > 5000) saveQueuePos();
  if (prefs.xfade && audio.duration && !xfadeFired && !audio.paused
      && audio.duration - audio.currentTime <= prefs.xfade + 0.4
      && state.index < state.queue.length - 1) {
    xfadeFired = true;
    fadeVolume(0, prefs.xfade);
  }
  karaokeTick();
});
audio.addEventListener('playing', () => {
  streamRetried = false;
  if (xfadeFired || audio.volume < 0.85) fadeVolume(0.9, 1);
});
let streamRetried = false;
audio.addEventListener('error', async () => {
  const s = state.queue[state.index];
  if (!s) return;
  if (!streamRetried && s.title) {
    streamRetried = true;
    try {
      const r = await api('/api/search?q=' + encodeURIComponent(s.title + ' ' + s.artist));
      const fresh = (r.songs || []).find(x => x.id === s.id);
      if (fresh) { Object.assign(s, fresh); toast('Refreshing stream link…'); loadCurrent(); return; }
    } catch {}
  }
  toast('Stream failed — trying next');
  next(false);
});
function syncPlayIcons() {
  $('#ic-play').classList.toggle('hidden', state.playing);
  $('#ic-pause').classList.toggle('hidden', !state.playing);
  $('#fs-ic-play').classList.toggle('hidden', state.playing);
  $('#fs-ic-pause').classList.toggle('hidden', !state.playing);
  $('#player').classList.toggle('playing', state.playing);
}
/* fullscreen controls mirror the player bar */
$('#fs-play').addEventListener('click', () => $('#btn-play').click());
$('#fs-prev').addEventListener('click', () => $('#btn-prev').click());
$('#fs-next').addEventListener('click', () => $('#btn-next').click());
$('#fs-shuffle').addEventListener('click', () => $('#btn-shuffle').click());
$('#fs-repeat').addEventListener('click', () => $('#btn-repeat').click());
$('#fs-queue').addEventListener('click', () => { $('#fullscreen').classList.remove('open'); $('#queue-panel').classList.toggle('open'); });
$('#fs-like-btn').addEventListener('click', () => $('#btn-like').click());

/* progress scrubbing — pointer events so touch drags work on Android */
function scrubSetup(el) {
  let scrubbing = false;
  const seek = e => {
    if (!audio.duration || !isFinite(audio.duration)) return;
    audio.currentTime = progressRatio(el.getBoundingClientRect(), e.clientX) * audio.duration;
  };
  el.addEventListener('pointerdown', e => {
    scrubbing = true;
    try { el.setPointerCapture(e.pointerId); } catch {}
    seek(e);
    e.preventDefault();
  });
  el.addEventListener('pointermove', e => { if (scrubbing) seek(e); });
  el.addEventListener('pointerup', e => {
    scrubbing = false;
    try { el.releasePointerCapture(e.pointerId); } catch {}
  });
  el.addEventListener('pointercancel', () => { scrubbing = false; });
}
scrubSetup($('#progress'));
scrubSetup($('#progress-fs'));

/* ---------- likes & playlists ---------- */
function like(song) {
  const i = state.liked.findIndex(x => isSameRecording(x, song));
  if (i >= 0) { state.liked.splice(i, 1); toast('Removed from Liked'); }
  else {
    state.liked = dedupeSongs([song, ...state.liked.filter(x => !isSameRecording(x, song))]);
    toast('Added to Liked Songs');
  }
  saveStorage();
  const cur = state.queue[state.index];
  const likedNow = !!(cur && state.liked.some(x => isSameRecording(x, cur)));
  $('#btn-like').classList.toggle('liked', likedNow);
  $('#fs-like-btn').classList.toggle('liked', likedNow);
}
$('#btn-like').addEventListener('click', () => state.queue[state.index] && like(state.queue[state.index]));

function openAddMenu(btn, song) {
  closeMenus();
  const menu = document.createElement('div');
  menu.className = 'menu';
  const lists = [{ name: 'Liked Songs', liked: true }, ...state.playlists.map(p => ({ name: p.name, id: p.id }))];
  menu.innerHTML = lists.map(l => `<button data-pl="${esc(l.id || 'liked')}">${esc(l.name)}</button>`).join('')
    + '<button data-pl="__new">+ New playlist…</button>';
  const wrap = document.createElement('div');
  wrap.className = 'menu-wrap';
  wrap.style.position = 'fixed';
  wrap.style.left = Math.min(innerWidth - 230, btn.getBoundingClientRect().left) + 'px';
  wrap.style.top = btn.getBoundingClientRect().bottom + 4 + 'px';
  wrap.appendChild(menu);
  document.body.appendChild(wrap);
  menu.addEventListener('click', e => {
    const key = e.target.dataset?.pl;
    if (!key) return;
    if (key === '__new') {
      const name = prompt('Playlist name');
      if (name) { state.playlists.push({ id: 'pl' + Date.now(), name, songs: [song] }); saveStorage(); toast(`Added to ${name}`); }
    } else if (key === 'liked') like(song);
    else {
      const pl = state.playlists.find(p => p.id === key);
      if (pl && !pl.songs.some(x => isSameRecording(x, song))) { pl.songs.push(song); saveStorage(); toast(`Added to ${pl.name}`); }
    }
    closeMenus();
  });
  setTimeout(() => document.addEventListener('click', closeMenus, { once: true }), 0);
}
function closeMenus() { document.querySelectorAll('.menu-wrap').forEach(m => m.remove()); }

$('#new-playlist').addEventListener('click', () => {
  const name = prompt('Playlist name');
  if (!name) return;
  state.playlists.push({ id: 'pl' + Date.now(), name, songs: [] });
  saveStorage();
  renderPlaylists();
  showPlaylist(state.playlists.at(-1).id);
});

function renderPlaylists() {
  const host = $('#playlist-list');
  host.innerHTML = `
    <button class="pl-item" data-pl="liked"><span class="pl-swatch" style="background:linear-gradient(135deg,#8b5cf6,#ff4d8d)">♥</span>
      <span>Liked Songs<small>${state.liked.length} songs</small></span></button>`
    + state.playlists.map(p => `<button class="pl-item" data-pl="${p.id}">
        <span class="pl-swatch">${esc((p.name[0] || '♪').toUpperCase())}</span>
        <span>${esc(p.name)}<small>${p.songs.length} songs</small></span></button>`).join('');
  host.querySelectorAll('.pl-item').forEach(el =>
    el.addEventListener('click', () => showPlaylist(el.dataset.pl)));
}

/* ---------- views ---------- */
const view = $('#view');
const navStack = [];
let curView = null, curArg = null, viewToken = 0;
function setView(name, arg, fromBack) {
  if (!fromBack && curView !== null && !(curView === name && curArg === arg)) navStack.push([curView, curArg]);
  curView = name; curArg = arg; viewToken++;
  state.view = name;
  const tab = name === 'playlist' || name === 'artist' || name === 'settings' ? 'library'
    : name === 'chart' || name === 'shelf' ? 'home'
    : name === 'podcast' ? 'podcasts' : name;
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === tab));
  $('#top-search-pill').classList.toggle('hidden', name !== 'search');
  $('#back-btn').classList.toggle('hidden', name === 'home');
  if (name === 'search') setTimeout(() => $('#search-input').focus(), 60);
}
const RENDERERS = {
  home: () => showHome(), search: () => showSearch(), library: () => showLibrary(),
  playlist: arg => showPlaylist(arg), artist: arg => showArtist(arg),
  chart: arg => showChart(arg),
  shelf: arg => showShelfBox(arg[0], arg[1]),
  podcasts: () => showPodcasts(), podcast: () => state.lastShow && showPodcast(state.lastShow),
  settings: () => showSettings(),
};
$('#btn-settings').addEventListener('click', () => { setView('settings'); showSettings(); });
/* top bar tucks away scrolling down, returns scrolling up */
let lastScrollY = 0;
$('#main').addEventListener('scroll', () => {
  const y = $('#main').scrollTop;
  const bar = $('.topbar');
  if (y > 90 && y > lastScrollY + 6) bar.classList.add('tuck');
  else if (y < lastScrollY - 6 || y < 60) bar.classList.remove('tuck');
  lastScrollY = y;
}, { passive: true });
$('#back-btn').addEventListener('click', () => {
  if ($('#fullscreen').classList.contains('open')) return closeFull();
  const prev = navStack.pop();
  if (!prev) return;
  setView(prev[0], prev[1], true);
  RENDERERS[prev[0]](prev[1]);
});
document.querySelectorAll('.nav-item').forEach(b => b.addEventListener('click', () => {
  setView(b.dataset.view);
  RENDERERS[b.dataset.view]();
}));

const SINGERS = ['Arijit Singh', 'The Weeknd', 'Taylor Swift', 'AP Dhillon', 'Shreya Ghoshal', 'Drake', 'A.R. Rahman', 'Dua Lipa', 'Kendrick Lamar', 'Seedhe Maut'];
async function artistsShelfHTML() {
  let ok = readCache('sonora-artists-v2', 24 * 3600e3);
  if (!ok || !ok.length) {
    const groups = await Promise.all(SINGERS.map(async n => {
      try {
        const songs = dedupeSongs((await api('/api/search?q=' + encodeURIComponent(n))).songs).slice(0, 18);
        return { name: n, image: songs[0] ? songs[0].art : '', songs };
      } catch { return null; }
    }));
    ok = groups.filter(g => g && g.songs.length);
    if (ok.length) writeCache('sonora-artists-v2', ok);
  }
  state.artists = ok;
  return `<div class="row"><h2>Artists you might like</h2><div class="cards scroller artists">${ok.map((g, i) => `
    <div class="artist-card" data-a="${i}">
      <img src="${esc(g.songs[0].art)}" alt="">
      <div class="an">${esc(g.name)}</div><div class="aa">Artist</div>
    </div>`).join('')}</div></div>`;
}
async function showArtist(arg) {
  const artist = typeof arg === 'number' ? (state.artists || [])[arg] : arg;
  if (!artist) return;
  const name = artist.name || '';
  setView('artist', arg);
  const token = viewToken;
  const art = artist.image || (artist.songs && artist.songs[0] ? artist.songs[0].art : '') || '';
  const hero = n => `
    <div class="pl-hero artist-hero">
      ${art ? `<img src="${esc(art)}" alt="" class="round">`
        : `<span class="pl-swatch big" style="display:grid;place-items:center;font-size:60px;background:var(--grad);border-radius:50%">♫</span>`}
      <div><div class="count">ARTIST</div><h1>${esc(name)}</h1><div class="a">${n} tracks · full library</div></div>
    </div>`;
  view.innerHTML = hero((artist.songs || []).length) + '<div class="empty">Gathering every track…</div>';
  const cacheKey = 'sonora-artist-v2-' + artistKey(artist);
  let songs = (readCache(cacheKey, 24 * 3600e3) || {}).songs;
  if (!songs || !songs.length) {
    try {
      const r = await api(`/api/artist?q=${encodeURIComponent(name)}&name=${encodeURIComponent(name)}`);
      songs = dedupeSongs(r.songs || []);
    } catch { songs = []; }
    if (!songs.length) songs = dedupeSongs((artist.songs || []).filter(s => artistMatches(s.artist, name)));
    if (songs.length) writeCache(cacheKey, { songs });
  }
  songs = dedupeSongs(songs);
  if (token !== viewToken) return;
  const saved = isArtistSaved(state.savedArtists, artist);
  view.innerHTML = hero(songs.length) + `
    <div class="pl-actions">
      <button class="grad-btn" id="ar-play">▶ Play</button>
      <button class="ghost-btn" id="ar-shuf">⤮ Shuffle</button>
      <button class="ghost-btn" id="ar-lib">${saved ? 'Remove from Library' : 'Add to Library'}</button>
    </div>
    ${songs.length
      ? `<div class="tracks">${songs.map(s => trackHTML(s, 'artist')).join('')}</div>`
      : `<div class="empty"><span class="big-emoji">🎧</span>No tracks found for this artist.</div>`}`;
  bindTrackClicks(view);
  $('#ar-play').addEventListener('click', () => playGroup(songs, 0));
  $('#ar-shuf').addEventListener('click', () => playGroup(songs, Math.floor(Math.random() * songs.length)));
  $('#ar-lib').addEventListener('click', () => {
    state.savedArtists = toggleSavedArtist(state.savedArtists, { id: artist.id || '', name, image: art });
    saveStorage();
    const nowSaved = isArtistSaved(state.savedArtists, artist);
    $('#ar-lib').textContent = nowSaved ? 'Remove from Library' : 'Add to Library';
    toast(nowSaved ? `${name} added to your library` : `${name} removed from your library`);
  });
}

/* One request per card: the server merges and dedupes the query set. Paging one
   query is useless on this provider, and eight parallel searches on a phone
   cold-start are slower than one mix call that both backends already serve. */
async function deepList(queries, cap = 250) {
  const q = (queries || []).slice(0, 8).join('|');
  if (!q) return [];
  try {
    const r = await api(`/api/mix?q=${encodeURIComponent(q)}`);
    return dedupeSongs(r.songs || []).slice(0, cap);
  } catch { return []; }
}

async function showHome() {
  const token = viewToken;
  view.innerHTML = heroHTML() + '<div class="empty">Loading your mix…</div>';
  let sections = readCache('sonora-home-v5', 3 * 3600e3);
  if (!sections || !sections.length) {
    try { ({ sections } = await api('/api/home')); } catch {}
    sections = (sections || []).map(s => ({
      ...s,
      queries: s.queries && s.queries.length ? s.queries : [s.title, `${s.title} songs`],
    }));
    if (!sections.length) {
      // The personalised homepage call is dead on the open API, so the shelves
      // come from curated query sets; the first page only previews the card.
      sections = (await Promise.all(SEED_SHELVES.map(async shelf => ({
        title: shelf.title,
        queries: shelf.queries,
        songs: await deepList(shelf.queries.slice(0, 2), 30),
      })))).filter(s => s.songs.length >= 6);
    }
    sections = dedupeSections(sections);
    if (sections.length) writeCache('sonora-home-v5', sections);
  }
  const rows = [];
  const picks = [];
  if (state.liked.length) picks.push({ liked: true, art: state.liked[0].art, title: 'Liked Songs', sub: `Playlist · ${state.liked.length} songs` });
  for (const s of state.history.slice(0, 5)) picks.push({ song: s, art: s.art, title: s.title, sub: 'Song' });
  if (picks.length) rows.push(tilesHTML(picks));
  let artists = '';
  try { artists = await artistsShelfHTML(); } catch {}
  for (const s of sections) if (s.songs.length) rows.push(shelfHTML(s.title, s.songs, s.queries));
  if (token !== viewToken) return;
  view.innerHTML = heroHTML() + rows.slice(0, 1).join('') + chartsHTML() + artists + rows.slice(1).join('');
  bindTrackClicks(view);
  bindTiles(view);
  view.querySelectorAll('.chart-card').forEach(el =>
    el.addEventListener('click', () => showChart(+el.dataset.c)));
  view.querySelectorAll('.artist-card').forEach(el =>
    el.addEventListener('click', () => showArtist(+el.dataset.a)));
  view.querySelectorAll('.show-all').forEach(b => b.addEventListener('click', () => {
    const sc = view.querySelector('#' + b.dataset.target);
    sc.classList.toggle('scroller');
    b.textContent = sc.classList.contains('scroller') ? 'Show all' : 'Show less';
  }));
  const hp = view.querySelector('.hero-play');
  if (hp) hp.addEventListener('click', () => {
    const mix = sections.find(s => s.songs.length) || { songs: state.history };
    if (mix.songs.length) playGroup(mix.songs, 0);
    else toast('Nothing loaded yet — check your connection');
  });
}
function tilesHTML(picks) {
  return `<div class="tiles">${picks.map((p, i) => `
    <div class="tile" data-i="${i}" data-raw='${rawAttr(p)}'>
      <img src="${esc(p.art)}" alt="">
      <span class="tn">${esc(p.title)}</span>
      <span class="tile-sub">${esc(p.sub)}</span>
      <span class="fab2"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span>
    </div>`).join('')}</div>`;
}
const SHELF_DB = {};
function shelfHTML(title, songs, queries) {
  const key = shelfKey(title);
  SHELF_DB[key] = { title, songs, queries: queries && queries.length ? queries : [title] };
  const id = 'shelf' + Math.random().toString(36).slice(2, 8);
  return `<div class="row"><div class="row-head"><h2>${esc(title)}</h2>
    <button class="show-all" data-target="${id}">Show all</button></div>
    <div class="cards scroller" id="${id}">${songs.map(s => cardHTML(s, key)).join('')}</div></div>`;
}
function showShelfBox(key, songId) {
  const sh = SHELF_DB[key];
  if (!sh) { setView('home'); return showHome(); }
  setView('shelf', [key, songId]);
  const token = viewToken;
  const picked = Math.max(0, sh.songs.findIndex(s => s.id === songId));
  const paint = () => {
    $('#sb-list').innerHTML = sh.songs.map(x => trackHTML(x, key)).join('');
    $('#sb-meta').textContent = `${sh.songs.length} songs · ${sh.expanded ? 'full list' : 'loading more…'}`;
    bindTrackClicks($('#sb-list'));
  };
  view.innerHTML = `
    <div class="pl-hero">
      <img src="${esc(sh.songs[picked]?.art || '')}" alt="">
      <div><div class="count">MIX</div><h1>${esc(sh.title)}</h1>
      <div class="a" id="sb-meta">${sh.songs.length} songs</div></div>
    </div>
    <div class="pl-actions">
      <button class="grad-btn" id="sb-play">▶ Play</button>
      <button class="ghost-btn" id="sb-shuf">Shuffle</button>
      <button class="ghost-btn" id="sb-save">＋ Save to Library</button>
    </div>
    <div class="tracks" id="sb-list"></div>`;
  paint();
  $('#sb-play').addEventListener('click', () => playGroup(sh.songs, picked));
  $('#sb-shuf').addEventListener('click', () => {
    const a = sh.songs.slice();
    for (let k = a.length - 1; k > 0; k--) { const j = Math.random() * (k + 1) | 0;[a[k], a[j]] = [a[j], a[k]]; }
    playGroup(a, 0);
  });
  $('#sb-save').addEventListener('click', e => {
    const hit = state.playlists.find(p => p.name === sh.title);
    if (hit) hit.songs = sh.songs.slice();
    else state.playlists.push({ id: 'pl' + Date.now(), name: sh.title, songs: sh.songs.slice() });
    saveStorage();
    e.currentTarget.textContent = '✓ Saved to Library';
    toast(`${sh.title} saved with ${sh.songs.length} songs`);
  });
  if (sh.expanded) return;
  deepList(sh.queries, 250).then(songs => {
    if (token !== viewToken || songs.length <= sh.songs.length) return;
    sh.songs = songs;
    sh.expanded = true;
    paint();
  });
}
function bindTiles(root) {
  root.querySelectorAll('.tile').forEach(el => el.addEventListener('click', e => {
    const p = JSON.parse(decodeURIComponent(el.dataset.raw));
    if (p.liked) return showPlaylist('liked');
    const grp = [p.song, ...state.history.filter(s => s.id !== p.song.id)];
    playGroup(grp, 0);
  }));
}
function heroHTML() {
  const h = new Date().getHours();
  const greet = h < 5 ? 'Burning the night' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : h < 22 ? 'Good evening' : 'Winding down';
  return `<div class="hero">
    <h1>${greet} 🌙</h1>
    <p>Unlimited music, zero ads — straight from the clouds.</p>
    <button class="hero-play">▶ Play my mix</button>
  </div>`;
}
function rowHTML(title, cards) {
  return `<div class="row"><h2>${esc(title)}</h2><div class="cards">${cards.join('')}</div></div>`;
}

/* ---------- charts (each merges several searches into one big list) ---------- */
const CHARTS = [
  ['New Releases Hindi', ['new hindi songs 2026', 'latest hindi songs', 'hindi hits 2026', 'trending hindi songs'], '#8b5cf6,#ff4d8d'],
  ['Top 100 Hindi', ['top hindi songs', 'best hindi songs all time', 'hindi hits', 'bollywood hits 2026', 'trending bollywood songs'], '#f59e0b,#ef4444'],
  ['Worldwide Top 5000', ['top english hits 2026', 'global pop hits', 'billboard hot hits', 'english hits 2025', 'trending english songs'], '#06b6d4,#8b5cf6'],
  ['New Releases English', ['new english songs 2026', 'latest english songs', 'new pop releases 2026', 'fresh english hits'], '#10b981,#0ea5e9'],
  ['Punjabi Top 100', ['top punjabi songs 2026', 'punjabi hits', 'latest punjabi songs', 'punjabi pop 2026'], '#ec4899,#f97316'],
  ['Romantic Hindi', ['romantic hindi songs', 'love songs hindi', 'mood romantic hindi', 'slow songs hindi'], '#e11d48,#8b5cf6'],
];
function chartsHTML() {
  return `<div class="row"><h2>Charts for you</h2><div class="charts">${CHARTS.map(([t, , g], i) => `
    <div class="chart-card" data-c="${i}" style="background:linear-gradient(135deg,${g})">
      <span class="cc-tag">SONORA CHART</span>
      <span class="cc-title">${esc(t)}</span>
      <span class="cc-sub">Updated daily</span>
    </div>`).join('')}</div></div>`;
}
function chartHero(title, g) {
  return `<div class="pl-hero">
    <span class="pl-swatch big" style="display:grid;place-items:center;font-size:54px;background:linear-gradient(135deg,${g});border-radius:16px">♫</span>
    <div><div class="count">SONORA CHART</div><h1>${esc(title)}</h1><div class="a">Trending now · straight from the clouds</div></div>
  </div>`;
}
async function showChart(i) {
  const [title, qs, g] = CHARTS[i];
  setView('chart', i);
  const token = viewToken;
  view.innerHTML = chartHero(title, g) + '<div class="empty">Loading chart…</div>';
  let songs = (readCache('sonora-chart-v3-' + i, 3 * 3600e3) || {}).songs;
  if (!songs || !songs.length) {
    try {
      const r = await api('/api/mix?q=' + encodeURIComponent(qs.join('|')));
      songs = dedupeSongs(r.songs).slice(0, 150);
      if (songs.length) writeCache('sonora-chart-v3-' + i, { songs });
    } catch { songs = []; }
  }
  songs = dedupeSongs(songs);
  if (token !== viewToken) return;
  view.innerHTML = chartHero(title, g) + `
    <div class="pl-actions">
      <button class="grad-btn" id="ch-play">▶ Play</button>
      <button class="ghost-btn" id="ch-shuf">Shuffle</button>
    </div>
    ${songs.length ? `<div class="tracks">${songs.map(s => trackHTML(s, 'chart')).join('')}</div>`
      : `<div class="empty"><span class="big-emoji">📡</span>Couldn't load this chart — check your connection.</div>`}`;
  bindTrackClicks(view);
  $('#ch-play').addEventListener('click', () => songs.length && playGroup(songs, 0));
  $('#ch-shuf').addEventListener('click', () => {
    if (!songs.length) return;
    const a = songs.slice();
    for (let k = a.length - 1; k > 0; k--) { const j = Math.random() * (k + 1) | 0;[a[k], a[j]] = [a[j], a[k]]; }
    playGroup(a, 0);
  });
}

const GENRES = [
  ['Pop', 'top hits 2026', '#8b5cf6'], ['Hip-Hop', 'hip hop mix', '#e11d48'],
  ['Lofi', 'lofi chill', '#0ea5e9'], ['Bollywood', 'romantic hindi songs', '#f59e0b'],
  ['Punjabi', 'punjabi hits 2026', '#10b981'], ['English Classics', 'english oldies 90s', '#6366f1'],
  ['Workout', 'workout mix', '#ec4899'], ['Party', 'party mix', '#f97316'],
  ['Indie', 'indie english', '#14b8a6'], ['Sad Songs', 'sad songs hindi', '#64748b'],
  ['K-Pop', 'kpop hits', '#a855f7'], ['Live', 'live performance songs', '#22c55e'],
];
let suggestTimer;
const LANGS = [
  ['Hindi', 'hindi songs 2026', '#f43f5e'], ['Punjabi', 'punjabi hits 2026', '#8b5cf6'],
  ['Tamil', 'tamil hits 2026', '#06b6d4'], ['Telugu', 'telugu hits 2026', '#f59e0b'],
  ['Bengali', 'bengali songs', '#22c55e'], ['Marathi', 'marathi songs', '#ec4899'],
  ['Bhojpuri', 'bhojpuri hits', '#14b8a6'], ['Kannada', 'kannada hits', '#a855f7'],
  ['English', 'english pop hits', '#6366f1'], ['Spanish', 'latin reggaeton', '#ef4444'],
  ['Korean', 'korean pop kpop', '#3b82f6'], ['Arabic', 'arabic hits', '#84cc16'],
];
function showSearch() {
  const tile = ([name, q, c]) => `
    <div class="btile" data-q="${esc(q)}" style="background:${c}"><span>${esc(name)}</span>
      <img src="${esc((state.history.find(s => (s.title || '').toLowerCase().includes(name.slice(0, 3).toLowerCase())) || {}).art || state.liked[0]?.art || '')}" alt="" onerror="this.style.display='none'">
    </div>`;
  const browseRow = (title, list) => `<div class="row"><h2 class="collapse" data-open="1">${esc(title)}
      <svg viewBox="0 0 24 24" class="chev"><path d="M7 10l5 5 5-5z"/></svg></h2>
    <div class="browse">${list.map(tile).join('')}</div></div>`;
  const browse = browseRow('Browse all', GENRES) + browseRow('Browse by language', LANGS);
  view.innerHTML = `<div class="suggests" id="suggests"></div>${browse}<div id="results"></div>`;
  view.querySelectorAll('.browse').forEach(b => b.dataset.collapsed = '0');
  view.querySelectorAll('h2.collapse').forEach(h => h.addEventListener('click', () => {
    const open = h.dataset.open === '1';
    h.dataset.open = open ? '0' : '1';
    h.nextElementSibling.style.display = open ? 'none' : '';
  }));
  loadSuggestions($('#search-input').value);
  bindTrackClicks(view);
  view.querySelectorAll('.btile').forEach(t => t.addEventListener('click', () => {
    $('#search-input').value = t.dataset.q;
    runSearch(t.dataset.q);
  }));
}
$('#search-input').addEventListener('input', e => {
  clearTimeout(suggestTimer);
  suggestTimer = setTimeout(() => {
    const q = e.target.value.trim();
    if (q.length >= 2) runSearch(q);
    else showSearch();
    loadSuggestions(q);
  }, 350);
});
async function loadSuggestions(q) {
  const host = view.querySelector('#suggests');
  if (!host) return;
  let sugg = ['believer', 'blinding lights', 'tum hi ho', 'anti-hero', 'perfect'];
  if (q && q.length >= 2) { try { ({ suggestions: sugg } = await api('/api/suggest?q=' + encodeURIComponent(q))); } catch {} }
  host.innerHTML = sugg.map(s => `<button class="chip">${esc(s)}</button>`).join('');
  host.querySelectorAll('.chip').forEach(c => c.addEventListener('click', () => {
    $('#search-input').value = c.textContent;
    runSearch(c.textContent);
  }));
}
async function runSearch(q) {
  const host = view.querySelector('#results');
  if (!host) return;
  host.innerHTML = '<div class="empty">Searching…</div>';
  let songs = [], total = 0, artists = [];
  try {
    const [r, a] = await Promise.all([
      api('/api/search?q=' + encodeURIComponent(q)).catch(() => ({ songs: [], total: 0 })),
      api('/api/artists?q=' + encodeURIComponent(q)).catch(() => ({ artists: [] })),
    ]);
    songs = dedupeSongs(r.songs || []);
    total = r.total || songs.length;
    artists = (a.artists || []).slice(0, 4);
  } catch {
    host.innerHTML = '<div class="empty"><span class="big-emoji">📡</span>Search failed — check your connection.</div>';
    return;
  }
  if (!songs.length && !artists.length)
    return (host.innerHTML = `<div class="empty"><span class="big-emoji">🔍</span>No results for “${esc(q)}”</div>`);
  const artistBlock = artists.length ? `
    <div class="section-head"><h2>Artists</h2><span class="count">${artists.length}</span></div>
    <div class="artist-hits">${artists.map(a => `
      <div class="artist-hit" data-artist='${rawAttr(a)}'>
        ${a.image ? `<img class="ah-art" src="${esc(a.image)}" alt="">` : `<span class="ah-art ah-fallback">♫</span>`}
        <div class="ah-meta"><div class="ah-type">Artist</div><div class="ah-name">${esc(a.name)}</div></div>
        <button class="ghost-btn ah-save">${isArtistSaved(state.savedArtists, a) ? 'Saved' : 'Add'}</button>
      </div>`).join('')}</div>` : '';
  const songBlock = songs.length ? `
    <div class="section-head"><h2>Songs</h2><span class="count">${songs.length} of ${total}</span></div>
    <div class="tracks">${songs.map(s => trackHTML(s, 'search')).join('')}</div>` : '';
  host.innerHTML = artistBlock + songBlock;
  bindTrackClicks(host);
  host.querySelectorAll('.artist-hit').forEach(el => {
    const artist = JSON.parse(decodeURIComponent(el.dataset.artist));
    el.addEventListener('click', e => {
      const saveBtn = e.target.closest('.ah-save');
      if (saveBtn) {
        state.savedArtists = toggleSavedArtist(state.savedArtists, artist);
        saveStorage();
        const saved = isArtistSaved(state.savedArtists, artist);
        saveBtn.textContent = saved ? 'Saved' : 'Add';
        toast(saved ? `${artist.name} added to your library` : `${artist.name} removed from your library`);
        return;
      }
      showArtist(artist);
    });
  });
}

let libMode = localStorage.getItem('sonora.libMode') || 'list', libFilter = 'all';
function showLibrary() {
  const items = [
    { kind: 'Playlist', id: 'liked', name: 'Liked Songs', meta: `Playlist · ${state.liked.length} songs`, art: state.liked[0]?.art || '' },
    ...state.playlists.map(p => ({ kind: 'Playlist', id: p.id, name: p.name, meta: `Playlist · ${p.songs.length} songs`, art: p.songs[0]?.art || '' })),
    ...state.shows.map(x => ({ kind: 'Podcast', id: 'show:' + x.id, name: x.name, meta: `Podcast · ${x.episodes || '?'} episodes`, art: x.art, show: x })),
    ...state.savedArtists.map(a => ({ kind: 'Artist', id: 'artist:' + artistKey(a), name: a.name, meta: 'Artist · saved to library', art: a.image || '', artist: a })),
    ...state.history.slice(0, 20).map(s => ({ kind: 'Song', id: 'song:' + s.id, name: s.title, meta: `Song · ${s.artist}`, art: s.art, song: s })),
  ];
  const shown = libFilter === 'all' ? items : items.filter(i => i.kind === libFilter);
  const fallback = i => i.kind === 'Podcast' ? '🎙️' : i.kind === 'Artist' ? '♫' : '♥';
  const body = libMode === 'list'
    ? `<div class="lib-list">${shown.map(i => `
        <div class="lib-row" data-id="${esc(i.id)}" ${i.song ? `data-raw='${rawAttr(i.song)}'` : ''} ${i.artist ? `data-artist='${rawAttr(i.artist)}'` : ''} ${i.show ? `data-show='${rawAttr(i.show)}'` : ''}>
          ${i.art ? `<img src="${esc(i.art)}" alt="">` : `<span class="pl-swatch" style="width:56px;height:56px;border-radius:8px;background:var(--grad);display:grid;place-items:center;font-size:22px">${fallback(i)}</span>`}
          <div style="min-width:0"><div class="tt">${esc(i.name)}</div><div class="ta">${esc(i.meta)}</div></div>
          <span class="dur">${i.kind}</span>
        </div>`).join('') || '<div class="empty"><span class="big-emoji">🎧</span>Nothing here yet.</div>'}</div>`
    : `<div class="cards">${shown.map(i => `
        <div class="card" data-id="${esc(i.id)}" ${i.song ? `data-raw='${rawAttr(i.song)}'` : ''} ${i.artist ? `data-artist='${rawAttr(i.artist)}'` : ''} ${i.show ? `data-show='${rawAttr(i.show)}'` : ''}>
          ${i.art ? `<img loading="lazy" src="${esc(i.art)}" alt="">` : `<img src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><defs><linearGradient id='g'><stop stop-color='%238b5cf6'/><stop offset='1' stop-color='%23ff4d8d'/></linearGradient></defs><rect width='100' height='100' rx='12' fill='url(%23g)'/><path d='M50 78s-27-17-35-34C9 32 18 18 32 18c7 0 13 4 18 11 5-7 11-11 18-11 14 0 23 14 17 26C77 61 50 78 50 78z' fill='white'/></svg>" alt="">`}
          <div class="t">${esc(i.name)}</div><div class="a">${esc(i.meta)}</div>
        </div>`).join('')}</div>`;
  view.innerHTML = `
    <div class="lib-bar">
      ${['all', 'Playlist', 'Artist', 'Podcast', 'Song'].map(f => `<button class="lib-chip${libFilter === f ? ' on' : ''}" data-f="${f}">${f === 'all' ? 'All' : f + 's'}</button>`).join('')}
      <button class="icon-btn sm lib-mode" id="lib-mode" title="Switch to ${libMode === 'list' ? 'grid' : 'list'}">
        ${libMode === 'list'
          ? '<svg viewBox="0 0 24 24"><path d="M4 4h7v7H4zm9 0h7v7h-7zM4 13h7v7H4zm9 0h7v7h-7z"/></svg>'
          : '<svg viewBox="0 0 24 24"><path d="M4 5h16v3H4zm0 5.5h16v3H4zM4 16h16v3H4z"/></svg>'}
      </button>
    </div>
    <div class="row"><h2>Your Library</h2>${body}</div>`;
  view.querySelectorAll('.lib-chip').forEach(c => c.addEventListener('click', () => { libFilter = c.dataset.f; showLibrary(); }));
  $('#lib-mode').addEventListener('click', () => {
    libMode = libMode === 'list' ? 'grid' : 'list';
    localStorage.setItem('sonora.libMode', libMode);
    showLibrary();
  });
  view.querySelectorAll('.lib-row, .card').forEach(el => el.addEventListener('click', () => {
    if (el.dataset.show) return showPodcast(JSON.parse(decodeURIComponent(el.dataset.show)));
    if (el.dataset.artist) return showArtist(JSON.parse(decodeURIComponent(el.dataset.artist)));
    if (el.dataset.raw) {
      const song = JSON.parse(decodeURIComponent(el.dataset.raw));
      const grp = dedupeSongs([song, ...state.history]);
      return playGroup(grp, 0);
    }
    showPlaylist(el.dataset.id);
  }));
}

/* ---------- podcasts: Apple's free directory plus each show's own RSS feed ---------- */
let podQuery = '';
const POD_CHIPS = ['TED talks', 'technology', 'comedy', 'true crime', 'hindi stories', 'startup'];

function podCardHTML(x) {
  const badge = x.episodes ? x.episodes + ' eps' : 'Podcast';
  return `<div class="card pod-card" data-show='${rawAttr(x)}' role="button" tabindex="0" aria-label="${esc(x.name)}">
    ${x.art ? `<img loading="lazy" src="${esc(x.art)}" alt="">` : '<div class="pod-fallback">🎙️</div>'}
    <div class="t">${esc(x.name)}</div>
    <div class="a">${esc(x.author)}</div>
    <span class="pod-cnt">${badge}</span>
  </div>`;
}
function bindPodCards(root) {
  root.querySelectorAll('.pod-card').forEach(el => {
    const open = () => showPodcast(JSON.parse(decodeURIComponent(el.dataset.show)));
    el.addEventListener('click', open);
    el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  });
}

async function showPodcasts() {
  setView('podcasts');
  const token = viewToken;
  view.innerHTML = `
    <div class="pod-head">
      <h1>Podcasts</h1>
      <div class="pod-search">
        <svg viewBox="0 0 24 24"><path d="M10 4a6 6 0 1 0 4.47 10.03l4.27 4.27 1.42-1.42-4.27-4.27A6 6 0 0 0 10 4zm0 2a4 4 0 1 1 0 8 4 4 0 0 1 0-8z"/></svg>
        <input id="pod-q" placeholder="Search any show or topic" autocomplete="off" spellcheck="false" aria-label="Search podcasts" value="${esc(podQuery)}">
        <button class="grad-btn" id="pod-go">Search</button>
      </div>
      <div class="chips">${POD_CHIPS.map(c => `<button class="chip" data-q="${esc(c)}">${esc(c)}</button>`).join('')}</div>
    </div>
    ${state.shows.length ? `<div class="row"><h2>Subscribed</h2><div class="cards">${state.shows.map(podCardHTML).join('')}</div></div>` : ''}
    <div id="pod-results"><div class="empty"><span class="big-emoji">🎙️</span>Loading a few shows worth listening to…</div></div>`;
  const run = async q => {
    const term = (q || '').trim();
    if (term.length < 2) return;
    podQuery = term;
    const box = $('#pod-results');
    box.innerHTML = '<div class="empty">Searching the podcast directory…</div>';
    let shows = [];
    try { shows = mapPodcastShows(await api('/api/podcasts?q=' + encodeURIComponent(term))); } catch {}
    if (token !== viewToken) return;
    box.innerHTML = shows.length
      ? `<div class="row"><h2>Results for "${esc(term)}"</h2><div class="cards">${shows.map(podCardHTML).join('')}</div></div>`
      : '<div class="empty"><span class="big-emoji">🤷</span>No shows matched that — try another word.</div>';
    bindPodCards(box);
  };
  $('#pod-go').addEventListener('click', () => run($('#pod-q').value));
  $('#pod-q').addEventListener('keydown', e => { if (e.key === 'Enter') run(e.target.value); });
  view.querySelectorAll('.chip').forEach(b => b.addEventListener('click', () => { $('#pod-q').value = b.dataset.q; run(b.dataset.q); }));
  bindPodCards(view);
  if (podQuery) run(podQuery); else seedShows(token);
}

// Landing on the tab must show cards, not an empty box: a handful of topics are
// searched once and cached, so the shelf is there on the next visit instantly.
async function seedShows(token) {
  const box = $('#pod-results');
  if (!box) return;
  let shows = readCache('sonora-pod-seed-v1', 6 * 3600e3);
  if (!shows) {
    const lists = await Promise.all(POD_SEED_SEARCHES.map(q =>
      api('/api/podcasts?q=' + encodeURIComponent(q)).then(mapPodcastShows).catch(() => [])));
    shows = pickSeededShows(lists, 20);
    if (shows.length) writeCache('sonora-pod-seed-v1', shows);
  }
  if (token !== viewToken) return;
  box.innerHTML = shows && shows.length
    ? `<div class="row"><h2>Popular right now</h2><div class="cards">${shows.map(podCardHTML).join('')}</div></div>`
    : '<div class="empty"><span class="big-emoji">📡</span>Could not reach the podcast directory — search a show by name instead.</div>';
  bindPodCards(box);
}

async function showPodcast(x) {
  state.lastShow = x;
  setView('podcast', x.id);
  const token = viewToken;
  let subbed = state.shows.some(s => s.id === x.id);
  const subLabel = on => on ? '✓ Subscribed' : '＋ Subscribe';
  view.innerHTML = `
    <div class="pl-hero">
      ${x.art ? `<img src="${esc(x.art)}" alt="">` : '<span class="pl-swatch big pod-fallback">🎙️</span>'}
      <div><div class="count">PODCAST</div><h1>${esc(x.name)}</h1>
      <div class="a">${esc(x.author)} · ${x.episodes ? x.episodes + ' episodes' : 'unknown number of episodes'}</div></div>
    </div>
    <div class="pl-actions">
      <button class="grad-btn" id="pd-play" disabled>▶ Play latest</button>
      <button class="ghost-btn" id="pd-sub">${subLabel(subbed)}</button>
    </div>
    <div id="pd-body"><div class="empty">Loading episodes from the show feed…</div></div>`;
  $('#pd-sub').addEventListener('click', e => {
    const at = state.shows.findIndex(s => s.id === x.id);
    if (at >= 0) state.shows.splice(at, 1); else state.shows.unshift(x);
    subbed = at < 0;
    saveStorage();
    e.currentTarget.textContent = subLabel(subbed);
    toast(subbed ? `${x.name} added to your library` : `${x.name} removed from your library`);
  });
  const body = $('#pd-body');
  const fail = () => {
    body.innerHTML = `<div class="empty"><span class="big-emoji">📡</span>Episodes did not load — check the connection.
      ${x.page ? `<a class="ext-link" href="${esc(x.page)}" target="_blank" rel="noopener">Open this show in Apple Podcasts</a>` : ''}</div>`;
  };
  let xml = '';
  try {
    const r = await fetch(BASE + '/api/podcast?feed=' + encodeURIComponent(x.feed));
    if (!r.ok) return fail();
    xml = await r.text();
  } catch { return fail(); }
  if (token !== viewToken) return;
  const parsed = parsePodcastFeed(xml, { limit: 60 });
  const eps = parsed.episodes.map(ep => podcastEpisodeSong({ ...ep, show: x.name, art: ep.art || x.art }));
  if (!eps.length) return fail();
  body.innerHTML = `<div class="row"><h2>Episodes</h2>
    <div class="tracks">${eps.map(e => trackHTML(e, 'pod:' + x.id)).join('')}</div></div>`;
  bindTrackClicks(body);
  const play = $('#pd-play');
  play.disabled = false;
  play.addEventListener('click', () => playGroup(eps, 0));
}

function showPlaylist(id) {
  const liked = id === 'liked';
  const pl = liked ? { name: 'Liked Songs', songs: state.liked } : state.playlists.find(p => p.id === id);
  if (!pl) return;
  setView('playlist', id);
  view.innerHTML = `
    <div class="pl-hero">
      ${pl.songs[0]?.art ? `<img src="${esc(pl.songs[0].art)}" alt="">` : `<span class="pl-swatch big" style="display:grid;place-items:center;font-size:60px;background:var(--grad)">♥</span>`}
      <div><div class="count">PLAYLIST</div><h1>${esc(pl.name)}</h1><div class="a">${pl.songs.length} songs · stored on this device</div></div>
    </div>
    <div class="pl-actions">
      <button class="grad-btn" id="pl-play">▶ Play</button>
      <button class="ghost-btn" id="pl-dl-all"${pl.songs.some(s => s && s.id && !s.ext) ? '' : ' disabled'}>⤓ Download</button>
      ${liked ? '' : `<button class="ghost-btn danger" id="pl-del">Delete</button>`}
    </div>
    ${pl.songs.length ? `<div class="tracks">${pl.songs.map(s => trackHTML(s, id)).join('')}</div>` : `<div class="empty"><span class="big-emoji">🎧</span>Nothing here yet — hit the + on any song.</div>`}`;
  bindTrackClicks(view);
  $('#pl-play').addEventListener('click', () => pl.songs.length && playGroup(pl.songs, 0));
  $('#pl-dl-all').addEventListener('click', e => downloadMany(pl.songs, e.currentTarget));
  $('#pl-del')?.addEventListener('click', () => {
    if (!confirm(`Delete playlist "${pl.name}"?`)) return;
    state.playlists = state.playlists.filter(p => p.id !== id);
    saveStorage(); showLibrary();
  });
}

/* ---------- queue panel ---------- */
function renderQueue() {
  $('#queue-list').innerHTML = state.queue.map((s, i) => `
    <div class="track${i === state.index ? ' playing' : ''}" data-q="${i}">
      <img src="${esc(s.art)}" alt="">
      <div style="min-width:0"><div class="tt">${esc(s.title)}</div><div class="ta">${esc(s.artist)}</div></div>
      <span class="dur">${fmt(s.duration)}</span>
      <button class="icon-btn sm act-qmenu" title="Queue options" aria-label="Queue options for ${esc(s.title)}">⋮</button>
    </div>`).join('') || '<div class="empty">Queue is empty</div>';
  $('#queue-list').querySelectorAll('.track').forEach(el =>
    el.addEventListener('click', e => {
      const i = +el.dataset.q;
      if (e.target.closest('.act-qmenu')) return openQueueMenu(e.target.closest('.act-qmenu'), i);
      state.index = i; loadCurrent();
    }));
}
function openQueueMenu(btn, i) {
  closeMenus();
  const menu = document.createElement('div');
  menu.className = 'menu';
  const isCur = i === state.index;
  menu.innerHTML = [
    isCur ? '' : '<button data-q="play">▶ Play now</button>',
    isCur ? '' : '<button data-q="next">⇥ Play next</button>',
    i > 0 ? '<button data-q="up">↑ Move up</button>' : '',
    i < state.queue.length - 1 ? '<button data-q="down">↓ Move down</button>' : '',
    '<button data-q="del">✕ Remove from queue</button>',
  ].join('');
  const wrap = document.createElement('div');
  wrap.className = 'menu-wrap';
  wrap.style.position = 'fixed';
  wrap.style.left = Math.max(8, Math.min(innerWidth - 230, btn.getBoundingClientRect().left)) + 'px';
  wrap.style.top = Math.min(btn.getBoundingClientRect().bottom + 4, innerHeight - 250) + 'px';
  wrap.appendChild(menu);
  document.body.appendChild(wrap);
  menu.addEventListener('click', e => {
    const op = e.target.dataset?.q;
    if (!op) return;
    closeMenus();
    if (op === 'play') { state.index = i; loadCurrent(); return; }
    let r;
    if (op === 'next') r = queuePlayNext(state.queue, state.index, i);
    else if (op === 'up') r = queueMove(state.queue, state.index, i, i - 1);
    else if (op === 'down') r = queueMove(state.queue, state.index, i, i + 1);
    else if (op === 'del') r = queueRemove(state.queue, state.index, i);
    if (!r) return;
    const droppedCurrent = op === 'del' && i === state.index;
    state.queue = r.q; state.index = r.i;
    if (droppedCurrent) {
      if (state.queue.length) loadCurrent();
      else { audio.pause(); renderQueue(); return; }
    } else {
      writeCache('sonora-queue', { q: state.queue, i: state.index, pos: audio.currentTime || 0 });
      renderQueue();
    }
    if (op === 'next') toast('Playing next');
  });
}
$('#btn-queue').addEventListener('click', () => $('#queue-panel').classList.toggle('open'));
$('#queue-close').addEventListener('click', () => $('#queue-panel').classList.remove('open'));
$('#queue-clear').addEventListener('click', () => { state.queue = []; state.index = -1; renderQueue(); });

/* ---------- transport buttons ---------- */
$('#btn-play').addEventListener('click', () => {
  if (!audio.src) return toast('Search for something to play');
  audio.paused ? audio.play() : audio.pause();
});
$('#btn-next').addEventListener('click', () => next(true));
$('#btn-prev').addEventListener('click', prev);
$('#btn-shuffle').addEventListener('click', e => { state.shuffle = !state.shuffle; e.currentTarget.classList.toggle('on', state.shuffle); $('#fs-shuffle').classList.toggle('on', state.shuffle); toast(state.shuffle ? 'Shuffle on' : 'Shuffle off'); });
$('#btn-repeat').addEventListener('click', () => {
  state.repeat = { off: 'all', all: 'one', one: 'off' }[state.repeat];
  const on = state.repeat !== 'off';
  $('#btn-repeat').classList.toggle('on', on);
  $('#fs-repeat').classList.toggle('on', on);
  $('#fs-repeat').classList.toggle('one', state.repeat === 'one');
  $('#btn-repeat').classList.toggle('one', state.repeat === 'one');
  toast({ off: 'Repeat off', all: 'Repeat queue', one: 'Repeat one' }[state.repeat]);
});
$('#volume').addEventListener('input', e => { audio.volume = +e.target.value; if (audio.volume > 0) state.lastVolume = audio.volume; });
$('#btn-mute').addEventListener('click', () => { const v = audio.volume; audio.volume = v > 0 ? 0 : state.lastVolume; $('#volume').value = audio.volume; });
$('#expand-player').addEventListener('click', () => $('#fullscreen').classList.add('open'));
$('#player').addEventListener('click', e => {
  if (innerWidth <= 900 && !e.target.closest('button') && !e.target.closest('.progress'))
    $('#fullscreen').classList.add('open');
});
$('#fs-close').addEventListener('click', closeFull);
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  if (e.code === 'Space') { e.preventDefault(); $('#btn-play').click(); }
  if (e.code === 'ArrowRight') next(true);
  if (e.code === 'ArrowLeft') prev();
  if (e.code === 'Escape') closeFull();
});

/* ---------- lyrics (karaoke) ---------- */
const lyricCache = {};
let lyLines = null, lyActive = -1;
function closeFull() {
  closeLyrics();
  $('#fullscreen').classList.remove('open');
}
function parkLyrics() {
  const p = $('#fs-lyrics');
  if (p.parentElement !== $('#fullscreen')) $('#fullscreen').appendChild(p);
}
function closeLyrics() {
  $('#fs-lyrics').classList.remove('open');
  $('#fullscreen').classList.remove('ly-open');
  $('#fs-lyrics-btn').classList.remove('on');
  parkLyrics();
  lyLines = null; lyActive = -1;
}
function parseLRC(src) {
  const lines = [];
  for (const raw of String(src).split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    const text = raw.replace(/(\[[^\]]*\]\s*)+/g, '');
    if (!stamps.length || !text.trim()) continue;
    const wordTags = [...text.matchAll(/<(\d{1,2}):(\d{2})(?:[.:](\d{1,3})?)?>/g)];
    for (const m of stamps) {
      const t = +m[1] * 60 + +m[2] + +('.' + (m[3] || '0'));
      if (wordTags.length) {
        const words = [];
        const parts = text.split(/(<\d{1,2}:\d{2}(?:[.:]\d{1,3})?>)/);
        for (let i = 1; i < parts.length; i += 2) {
          const wm = parts[i].match(/<(\d{1,2}):(\d{2})(?:[.:](\d{1,3})?)?>/);
          const x = (parts[i + 1] || '').replace(/(\[[^\]]*\])/g, '');
          if (wm && x) words.push({ t: +wm[1] * 60 + +wm[2] + +('.' + (wm[3] || '0')), x });
        }
        if (words.length) { lines.push({ t, words }); continue; }
      }
      lines.push({ t, x: text });
    }
  }
  lines.sort((a, b) => a.t - b.t);
  return lines;
}
function estimateLines(plain) {
  const ls = plain.split(/\n+/).map(x => x.trim()).filter(Boolean);
  const dur = audio.duration || (state.queue[state.index] || {}).duration || 180;
  const tot = Math.max(1, ls.reduce((a, x) => a + x.length, 0));
  let acc = 0;
  return ls.map(x => { const t = acc / tot * Math.min(dur, 0.92 * dur); acc += x.length; return { t, x }; });
}
async function fetchLyrics(s) {
  const clean = str => String(str || '').replace(/\s*\((?:feat|with)\.[^)]*\)/gi, '').trim();
  const get = async url => {
    const ac = new AbortController();
    const to = setTimeout(() => ac.abort(), 6000);
    try { return await fetch(url, { signal: ac.signal }); } finally { clearTimeout(to); }
  };
  try {
    const q = new URLSearchParams({ track_name: clean(s.title), artist_name: clean(s.artist), album_name: clean(s.album), duration: String(Math.round(s.duration || 0)) });
    let r = await get('https://lrclib.net/api/get?' + q);
    if (r.ok) {
      const j = await r.json();
      if (j.syncedLyrics) return { lines: parseLRC(j.syncedLyrics) };
      if (j.plainLyrics) return { plain: j.plainLyrics };
    }
    r = await get('https://lrclib.net/api/search?q=' + encodeURIComponent(clean(s.title) + ' ' + clean(s.artist)));
    if (r.ok) {
      const arr = await r.json();
      const hit = arr.find(x => x.syncedLyrics) || arr[0];
      if (hit) return hit.syncedLyrics ? { lines: parseLRC(hit.syncedLyrics) } : { plain: hit.plainLyrics };
    }
  } catch {}
  try {
    const j = await api(`/api/lyrics?t=${encodeURIComponent(s.title)}&a=${encodeURIComponent(s.artist)}`);
    if (j.lyrics) return { plain: j.lyrics };
  } catch {}
  return {};
}
function renderLyrics(data) {
  const body = $('#ly-body');
  lyLines = null; lyActive = -1;
  if (!data || (!data.lines && !data.plain)) {
    body.innerHTML = '<div class="ly-status">No lyrics found for this track.</div>';
    return;
  }
  const lines = data.lines || estimateLines(data.plain);
  if (!lines.length) { body.innerHTML = '<div class="ly-status">No lyrics found for this track.</div>'; return; }
  lyLines = lines;
  body.innerHTML = (data.lines ? '' : '<div class="ly-note">~ approximate sync</div>')
    + lines.map((l, i) => `<p class="ly-line${l.words ? '' : ' fill'}" data-i="${i}">${
      l.words ? l.words.map(w => `<span class="ly-w">${esc(w.x)}</span>`).join('') : esc(l.x)
    }</p>`).join('') + '<p class="ly-pad"></p>';
  body.scrollTop = 0;
  karaokeTick(true);
}
function karaokeTick(force) {
  const body = $('#ly-body');
  if (!lyLines || !body.querySelector('.ly-line')) return;
  const t = audio.currentTime;
  let idx = -1;
  for (let i = 0; i < lyLines.length; i++) if (lyLines[i].t <= t + 0.25) idx = i;
  const els = body.querySelectorAll('.ly-line');
  if (idx !== lyActive) {
    if (lyActive >= 0 && els[lyActive]) {
      els[lyActive].classList.remove('on');
      els[lyActive].style.removeProperty('--p');
      els[lyActive].querySelectorAll('.ly-w').forEach(w => w.classList.remove('now', 'past'));
    }
    lyActive = idx;
    if (idx >= 0) {
      els[idx].classList.add('on');
      if (prefs.autoScroll)
        body.scrollTo({ top: Math.max(0, els[idx].offsetTop - body.clientHeight * 0.38), behavior: 'smooth' });
    }
  }
  if (idx < 0) return;
  if (lyLines[idx].words) {
    const ws = els[idx].querySelectorAll('.ly-w');
    ws.forEach((w, i) => {
      const wt = lyLines[idx].words[i].t;
      const end = lyLines[idx].words[i + 1] ? lyLines[idx].words[i + 1].t : wt + 0.6;
      w.classList.toggle('past', t >= end);
      w.classList.toggle('now', t >= wt && t < end);
    });
  } else {
    const nt = lyLines[idx + 1] ? lyLines[idx + 1].t : lyLines[idx].t + 4;
    els[idx].style.setProperty('--p', Math.min(100, Math.max(0, (t - lyLines[idx].t) / Math.max(0.4, nt - lyLines[idx].t) * 100)) + '%');
  }
}
setInterval(() => { if ($('#fs-lyrics').classList.contains('open')) karaokeTick(); }, 120);
async function ensureLyricsFor(s) {
  const body = $('#ly-body');
  if (lyricCache[s.id] !== undefined) return renderLyrics(lyricCache[s.id]);
  body.innerHTML = '<div class="ly-status">Loading lyrics…</div>';
  lyricCache[s.id] = await fetchLyrics(s);
  if (state.queue[state.index] === s && $('#fs-lyrics').classList.contains('open'))
    renderLyrics(lyricCache[s.id]);
}
$('#fs-lyrics-btn').addEventListener('click', () => {
  const panel = $('#fs-lyrics');
  if (panel.classList.contains('open')) return closeLyrics();
  panel.classList.add('open');
  $('#fullscreen').classList.add('ly-open');
  $('#fs-lyrics-btn').classList.add('on');
  /* mobile: lyrics float over the artwork itself, not a bottom sheet */
  if (innerWidth <= 900) $('.fs-art-wrap').appendChild(panel);
  else parkLyrics();
  const s = state.queue[state.index];
  if (s) ensureLyricsFor(s);
});
$('#ly-close').addEventListener('click', closeLyrics);
/* tapping the artwork toggles lyrics — every platform */
let swipeGuard = false;
$('.fs-art-wrap').addEventListener('click', () => {
  if (swipeGuard) return;
  if ($('#fs-lyrics').classList.contains('open')) closeLyrics();
  else $('#fs-lyrics-btn').click();
});
/* mobile: swipe art left → next, right → previous, down → dismiss */
const artWrap = $('.fs-art-wrap');
let sw = null;
artWrap.addEventListener('touchstart', e => {
  if (innerWidth > 900 || $('#fs-lyrics').classList.contains('open')) return;
  const t = e.touches[0];
  sw = { x: t.clientX, y: t.clientY, dx: 0, dy: 0, axis: '' };
}, { passive: true });
artWrap.addEventListener('touchmove', e => {
  if (!sw) return;
  const t = e.touches[0];
  sw.dx = t.clientX - sw.x;
  sw.dy = t.clientY - sw.y;
  if (!sw.axis && (Math.abs(sw.dx) > 8 || Math.abs(sw.dy) > 8))
    sw.axis = Math.abs(sw.dx) >= Math.abs(sw.dy) ? 'x' : 'y';
  if (sw.axis === 'x') artWrap.style.transform = `translateX(${sw.dx * 0.55}px) rotate(${sw.dx * 0.012}deg)`;
  else if (sw.axis === 'y') {
    const d = Math.max(0, sw.dy);
    artWrap.style.transform = `translateY(${d * 0.6}px) scale(${1 - Math.min(d, 260) / 1600})`;
    $('#fullscreen').style.opacity = String(1 - Math.min(d, 400) / 700);
  }
}, { passive: true });
artWrap.addEventListener('touchend', () => {
  if (!sw) return;
  const { dx, dy, axis } = sw;
  sw = null;
  if (Math.abs(dx) > 10 || Math.abs(dy) > 10) { swipeGuard = true; setTimeout(() => swipeGuard = false, 150); }
  if (axis === 'y' && dy > 100) {
    artWrap.style.transition = 'transform .22s ease-in';
    $('#fullscreen').style.transition = 'opacity .22s ease-in';
    artWrap.style.transform = 'translateY(70vh) scale(.8)';
    $('#fullscreen').style.opacity = '0';
    setTimeout(() => {
      closeFull();
      artWrap.style.transition = $('#fullscreen').style.transition = '';
      artWrap.style.transform = '';
      $('#fullscreen').style.opacity = '';
    }, 240);
    return;
  }
  artWrap.style.transition = 'transform .3s cubic-bezier(.2,.8,.2,1)';
  artWrap.style.transform = '';
  setTimeout(() => { artWrap.style.transition = ''; }, 320);
  if (dx < -70) $('#btn-next').click();
  else if (dx > 70) $('#btn-prev').click();
}, { passive: true });

/* ---------- settings ---------- */
function showSettings() {
  setView('settings');
  const st = sleepState();
  const off = offlineSummary();
  view.innerHTML = `
    <div class="set-wrap">
      <h1 class="set-title">Settings</h1>
      <div class="set-sec">
        <div class="set-head">Playback</div>
        <div class="set-row">
          <div><b>Crossfade</b><small>Fade tracks out and in at the handoff</small></div>
          <div class="set-ctl">
            <input type="range" id="set-xfade" min="0" max="6" step="1" value="${prefs.xfade}">
            <span class="set-val" id="xf-val">${prefs.xfade ? prefs.xfade + 's' : 'Off'}</span>
          </div>
        </div>
        <div class="set-row">
          <div><b>Lyrics auto-scroll</b><small>Keep the sung line centered, Netflix-style</small></div>
          <button class="switch${prefs.autoScroll ? ' on' : ''}" id="set-scroll" aria-label="Toggle"></button>
        </div>
      </div>
      <div class="set-sec">
        <div class="set-head">Equalizer</div>
        <div class="set-row">
          <div><b>Enable equalizer</b><small>Applies to streamed music; podcast episodes play untouched</small></div>
          <button class="switch${prefs.eq.on ? ' on' : ''}" id="set-eq" aria-label="Toggle"></button>
        </div>
        <div id="eq-grid"${prefs.eq.on ? '' : ' style="display:none"'}>
          <div class="chips">
            ${Object.keys(EQ_PRESETS).map(n => `<button class="chip eq-preset${isSameBands(EQ_PRESETS[n]) ? ' active' : ''}" data-preset="${esc(n)}">${esc(n)}</button>`).join('')}
          </div>
          <div class="eq-rows">
            ${EQ_BANDS.map((f, i) => `<div class="eq-row"><small>${f >= 1000 ? f / 1000 + 'k' : f}Hz</small><input type="range" min="-12" max="12" step="1" value="${prefs.eq.bands[i]}" data-band="${i}" aria-label="${f} hertz gain"><b class="eq-val">${bandLabel(prefs.eq.bands[i])}</b></div>`).join('')}
          </div>
        </div>
      </div>
      <div class="set-sec">
        <div class="set-head">Sleep timer</div>
        <div class="set-row" id="sleep-status"><div><b id="sleep-label">${sleepTitle(st)}</b><small id="sleep-sub">${sleepSub(st)}</small></div><span class="sleep-count" id="sleep-count">${sleepCountText(st)}</span></div>
        <button class="ghost-btn sleep-open" id="set-sleep-open">${st.running ? 'Change timer' : 'Set a sleep timer'}</button>
      </div>
      <div class="set-sec">
        <div class="set-head">Storage</div>
        <div class="set-row">
          <div><b>Offline downloads</b><small id="set-dl-sub">${off.count
            ? `${off.count} song${off.count > 1 ? 's' : ''} · ${formatBytes(off.bytes)} on this device`
            : 'Save songs or playlists to play without a connection'}</small></div>
          <button class="ghost-btn" id="set-dl-clear"${off.count ? '' : ' disabled'}>Remove all</button>
        </div>
        <div class="set-row">
          <div><b>Clear caches</b><small>Home mix, artists and last queue are kept for instant loads</small></div>
          <button class="ghost-btn" id="set-clear">Clear</button>
        </div>
      </div>
      <div class="set-sec">
        <div class="set-head">About</div>
        <div class="set-row"><div><b>Sonora</b><small>v${APP_VERSION} · JioSaavn + YouTube streams · works offline-friendly with cached mixes</small></div><img src="logo.png" class="set-logo" alt=""></div>
        <div class="set-row"><div><b>Updates</b><small>Sonora checks the GitHub repo once per version — no server, no account</small></div><button class="ghost-btn" id="set-check">Check now</button></div>
      </div>
    </div>`;
  $('#set-xfade').addEventListener('input', e => {
    prefs.xfade = +e.target.value; savePrefs();
    $('#xf-val').textContent = prefs.xfade ? prefs.xfade + 's' : 'Off';
    if (!prefs.xfade) { clearInterval(fadeTimer); audio.volume = 0.9; }
  });
  $('#set-scroll').addEventListener('click', e => {
    prefs.autoScroll = !prefs.autoScroll; savePrefs();
    e.currentTarget.classList.toggle('on', prefs.autoScroll);
  });
  $('#set-sleep-open').addEventListener('click', () => openTimerSheet());
  $('#set-clear').addEventListener('click', () => {
    Object.keys(localStorage).filter(k => k.startsWith('sonora-')).forEach(k => localStorage.removeItem(k));
    toast('Caches cleared');
  });
  $('#set-dl-clear').addEventListener('click', async () => {
    const ids = [...offlineIds];
    if (!ids.length) return;
    if (!confirm('Remove all downloaded songs from this device?')) return;
    const cur = state.queue[state.index];
    try {
      for (const id of ids) await offlineRemove(id, !!(cur && cur.id === id));
      toast('Offline downloads removed');
    } catch {
      toast('Could not remove some downloads');
    }
    refreshStorageUI();
    syncDownloadButtons();
  });
  $('#set-eq').addEventListener('click', e => {
    prefs.eq.on = !prefs.eq.on; savePrefs();
    e.currentTarget.classList.toggle('on', prefs.eq.on);
    $('#eq-grid').style.display = prefs.eq.on ? '' : 'none';
    if (prefs.eq.on) ensureEqGraph(); else setEqRouted(false);
  });
  $('#eq-grid').querySelectorAll('input[data-band]').forEach(inp => inp.addEventListener('input', ev => {
    const i = +ev.target.dataset.band;
    prefs.eq.bands[i] = +ev.target.value; savePrefs();
    ev.target.parentElement.querySelector('.eq-val').textContent = bandLabel(prefs.eq.bands[i]);
    markPresetActive();
    applyEqBands();
  }));
  $('#eq-grid').querySelectorAll('.eq-preset').forEach(btn => btn.addEventListener('click', ev => {
    const bands = EQ_PRESETS[ev.currentTarget.dataset.preset];
    if (!bands) return;
    prefs.eq.bands = bands.slice(); savePrefs();
    $('#eq-grid').querySelectorAll('input[data-band]').forEach(inp => {
      inp.value = prefs.eq.bands[+inp.dataset.band];
      inp.parentElement.querySelector('.eq-val').textContent = bandLabel(prefs.eq.bands[+inp.dataset.band]);
    });
    markPresetActive();
    applyEqBands();
  }));
  $('#set-check').addEventListener('click', () => checkUpdate(true));
}
function isSameBands(b) { return b.length === prefs.eq.bands.length && b.every((v, i) => v === prefs.eq.bands[i]); }
function markPresetActive() {
  document.querySelectorAll('.eq-preset').forEach(btn =>
    btn.classList.toggle('active', isSameBands(EQ_PRESETS[btn.dataset.preset] || [])));
}
function bandLabel(v) { return (v > 0 ? '+' : '') + v; }

/* ---------- update check ----------
   The repo itself is the release feed: one small JSON on GitHub, compared to
   the bundled APP_VERSION. No database, no backend of our own. */
async function checkUpdate(manual) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 6000);
    const r = await fetch(UPDATE_URL, { cache: 'no-store', signal: ctl.signal });
    clearTimeout(t);
    if (!r.ok) throw new Error(String(r.status));
    const info = await r.json();
    if (!isNewerVersion(APP_VERSION, info.version)) {
      if (manual) toast(`You're on the latest (v${APP_VERSION})`);
      return false;
    }
    if (!manual && prefs.updateSeen === info.version) return false;
    prefs.updateSeen = info.version; savePrefs();
    toast(`Sonora v${info.version} is out!`);
    nativeMedia({
      ev: 'update',
      title: `Sonora v${info.version} is available`,
      body: info.notes || 'Tap to download the new version',
      url: info.apk || 'https://github.com/ajeet0918/sonora',
    });
    return true;
  } catch {
    if (manual) toast('Could not reach GitHub right now');
    return false;
  }
}
let sleepTick;
const SLEEP_MAX_MINUTES = 600;
let sheetPaint = null;

function sleepState() { return sleepCountdown(prefs, Date.now()); }
function sleepTitle(st) {
  if (st.mode === 'duration') return 'Music stops in ' + formatDuration(Math.round(st.leftMs / 60000));
  if (st.mode === 'song') return 'Music stops after this song';
  if (st.mode === 'queue') return 'Music stops after this queue';
  return 'No timer running';
}
function sleepSub(st) {
  if (st.mode === 'duration') return `Volume fades out over the last ${Math.round(fadeWindowMs(prefs.sleepMs || st.leftMs) / 1000)}s`;
  if (st.mode === 'off') return 'Set a time, or stop after the current song or queue';
  return 'Fades out and pauses on its own at the end';
}
function sleepCountText(st) {
  if (st.mode === 'duration') return formatClock(st.leftMs);
  return st.running ? 'On' : 'Off';
}
function sleepBadgeText(st) {
  return st.mode === 'duration' ? formatClock(st.leftMs) : st.mode === 'song' ? '♪' : '≡';
}
function updateSleepUI() {
  const st = sleepState();
  for (const [btnId, badgeId] of [['#btn-timer', '#timer-badge'], ['#fs-timer', '#fs-timer-badge']]) {
    const btn = $(btnId);
    if (!btn) continue;
    btn.classList.toggle('on', st.running);
    btn.title = st.running ? sleepTitle(st) : 'Sleep timer';
    const badge = $(badgeId);
    if (badge) {
      badge.textContent = st.running ? sleepBadgeText(st) : '';
      badge.classList.toggle('hidden', !st.running);
    }
  }
  const label = $('#sleep-label');
  if (label) {
    label.textContent = sleepTitle(st);
    $('#sleep-sub').textContent = sleepSub(st);
    $('#sleep-count').textContent = sleepCountText(st);
  }
  if (sheetPaint) sheetPaint(st);
}

function openTimerSheet() {
  closeMenus();
  const wrap = document.createElement('div');
  wrap.className = 'menu-wrap sheet-wrap';
  const queueLeft = Math.max(0, state.queue.length - 1 - state.index);
  const rows = (title, items) => `<div class="sheet-group">${title}</div><div class="sheet-list" role="listbox" aria-label="${title}">${items}</div>`;
  const row = (body, attrs) => `<button class="sheet-row" ${attrs} role="option"><span class="sr-main">${body}</span><span class="sr-check" aria-hidden="true">✓</span></button>`;
  wrap.innerHTML = `
    <div class="sheet-backdrop" data-close></div>
    <div class="sheet" role="dialog" aria-modal="true" aria-label="Sleep timer" tabindex="-1">
      <div class="sheet-grip"></div>
      <div class="sheet-head"><b>Sleep timer</b><button class="sheet-x" data-close aria-label="Close">✕</button></div>
      <div class="sheet-now">
        <div class="sn-row"><span class="sn-time"></span><button class="sn-off">Turn off</button></div>
        <div class="sn-sub"></div>
      </div>
      ${rows('Stop after',
        row('<b>Current song</b><small>Pauses when this track ends</small>', 'data-mode="song"') +
        row(`<b>Current queue</b><small>${queueLeft ? queueLeft + ' more song' + (queueLeft > 1 ? 's' : '') + ' queued' : 'This is the last in the queue'}</small>`, 'data-mode="queue"'))}
      <div class="sheet-group">Stop after a set time</div>
      <div class="sheet-grid" role="listbox" aria-label="Stop after a set time">
        ${SLEEP_PRESETS.map(m => row(`<b>${formatDuration(m)}</b>`, `data-min="${m}"`)).join('')}
      </div>
      <div class="sheet-custom">
        <input type="number" min="1" max="${SLEEP_MAX_MINUTES}" inputmode="numeric" placeholder="Any other length in minutes" aria-label="Custom sleep timer in minutes">
        <button class="sheet-set">Set</button>
      </div>
    </div>`;
  document.body.appendChild(wrap);
  const ac = new AbortController();
  const shut = () => { if (sheetPaint === paint) sheetPaint = null; ac.abort(); closeMenus(); };

  const paint = st => {
    if (!document.body.contains(wrap)) return void (sheetPaint === paint && (sheetPaint = null));
    const mins = Math.round((prefs.sleepMs || st.leftMs || 0) / 60000);
    wrap.querySelectorAll('.sheet-row').forEach(r => {
      const on = r.dataset.mode ? st.mode === r.dataset.mode
        : st.mode === 'duration' && +r.dataset.min === mins;
      r.classList.toggle('on', on);
      r.setAttribute('aria-selected', String(on));
    });
    const now = wrap.querySelector('.sheet-now');
    now.classList.toggle('hidden', !st.running);
    now.querySelector('.sn-time').textContent = st.mode === 'duration' ? formatClock(st.leftMs)
      : st.mode === 'song' ? '♪ This song' : st.mode === 'queue' ? '≡ This queue' : '';
    now.querySelector('.sn-sub').textContent = sleepSub(st);
  };
  sheetPaint = paint;

  wrap.addEventListener('click', e => {
    const t = e.target;
    if (t.closest('[data-close]')) return shut();
    if (t.closest('.sn-off')) { setSleepMode('off'); return shut(); }
    const custom = t.closest('.sheet-set');
    if (custom) {
      const input = wrap.querySelector('.sheet-custom input');
      const min = parseSleepMinutes(input.value, SLEEP_MAX_MINUTES);
      if (!min) { input.focus(); return toast(`Enter 1 to ${SLEEP_MAX_MINUTES} minutes`); }
      setSleepMode('duration', min);
      return shut();
    }
    const r = t.closest('.sheet-row');
    if (!r) return;
    if (r.dataset.mode) setSleepMode(r.dataset.mode);
    else setSleepMode('duration', +r.dataset.min);
    shut();
  }, { signal: ac.signal });
  wrap.querySelector('.sheet-custom input').addEventListener('keydown', e => {
    if (e.key === 'Enter') wrap.querySelector('.sheet-set').click();
  }, { signal: ac.signal });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') shut(); }, { signal: ac.signal });
  wrap.querySelector('.sheet').focus();
  paint(sleepState());
}

$('#btn-timer').addEventListener('click', e => { e.stopPropagation(); openTimerSheet(); });
$('#fs-timer').addEventListener('click', e => { e.stopPropagation(); openTimerSheet(); });

function setSleepMode(mode, minutes = 0) {
  prefs.sleepMode = mode;
  prefs.sleepEnd = mode === 'duration' ? Date.now() + minutes * 60000 : 0;
  prefs.sleepMs = mode === 'duration' ? minutes * 60000 : 0;
  savePrefs();
  runSleep();
  toast(mode === 'off' ? 'Sleep timer off'
    : mode === 'duration' ? `Sleep timer — stops in ${formatDuration(minutes)} 🌙`
    : `Sleep timer — stops after this ${mode === 'song' ? 'song' : 'queue'} 🌙`);
  if (state.view === 'settings') showSettings();
}
function stopPlaybackForSleep() {
  prefs.sleepMode = 'off'; prefs.sleepEnd = 0; prefs.sleepMs = 0;
  savePrefs();
  audio.pause();
  audio.volume = state.lastVolume;
  updateSleepUI();
}
function runSleep() {
  clearInterval(sleepTick);
  updateSleepUI();
  if (sleepState().mode !== 'duration') return;
  const fadeMs = fadeWindowMs(prefs.sleepMs || sleepState().leftMs);
  sleepTick = setInterval(() => {
    const st = sleepState();
    if (!st.running) {
      clearInterval(sleepTick);
      stopPlaybackForSleep();
      toast('Sleep timer — goodnight 🌙');
      if (state.view === 'settings') showSettings();
      return;
    }
    const target = sleepFadeVolume(st.leftMs, fadeMs, state.lastVolume);
    if (target < audio.volume) audio.volume = target;
    updateSleepUI();
  }, 1000);
}

/* ---------- boot ---------- */
audio.volume = 0.9;
renderPlaylists();
if (sleepState().mode === 'off' && (prefs.sleepEnd || prefs.sleepMode !== 'off')) {
  prefs.sleepMode = 'off'; prefs.sleepEnd = 0; prefs.sleepMs = 0; savePrefs();
}
runSleep();
(async function boot() {
  await offlineInit();
  const q0 = new URLSearchParams(location.search).get('q');
  if (q0) {
    setView('search'); showSearch();
    $('#search-input').value = q0; runSearch(q0); loadSuggestions(q0);
  } else {
    setView('home');
    showHome();
    const savedQ = readCache('sonora-queue', 30 * 24 * 3600e3);
    if (savedQ && savedQ.q && savedQ.q.length) {
      state.queue = savedQ.q;
      state.index = Math.min(savedQ.i, savedQ.q.length - 1);
      const cur = state.queue[state.index];
      if (cur && Number(savedQ.pos) > 1) cur.resumePos = Number(savedQ.pos);
      loadCurrent(true);
    }
  }
})();
addEventListener('pagehide', () => { if (state.queue.length && state.index >= 0) saveQueuePos(); });
setTimeout(() => checkUpdate(false), 4000);
