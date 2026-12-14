/* Sonora front-end — vanilla JS, no build step. */
'use strict';

const $ = s => document.querySelector(s);
// works both from the Sonora server and opened directly as a file:// page
const BASE = location.host.endsWith(':8569') ? '' : 'http://localhost:8569';
const api = p => fetch(BASE + p).then(r => r.json());

const state = {
  queue: [], index: -1, view: 'home', playing: false,
  shuffle: false, repeat: 'off', lastVolume: 0.9,
  liked: JSON.parse(localStorage.getItem('sonora.liked') || '[]'),
  playlists: JSON.parse(localStorage.getItem('sonora.playlists') || '[]'),
  history: JSON.parse(localStorage.getItem('sonora.recent') || '[]'),
};

const audio = $('#audio');

const prefs = Object.assign(
  { autoScroll: true, xfade: 0, sleepEnd: 0 },
  JSON.parse(localStorage.getItem('sonora.prefs') || '{}'));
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
function readCache(k, maxAge) { try { const v = JSON.parse(localStorage.getItem(k)); if (v && Date.now() - v.ts < maxAge) return v.data; } catch {} return null; }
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
  localStorage.setItem('sonora.liked', JSON.stringify(state.liked));
  localStorage.setItem('sonora.playlists', JSON.stringify(state.playlists));
  localStorage.setItem('sonora.recent', JSON.stringify(state.history.slice(0, 40)));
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

/* ---------- track rendering ---------- */
function cardHTML(s, shelf) {
  return `<div class="card" data-id="${s.id}" ${shelf ? `data-shelf="${shelf}"` : ''} data-raw='${rawAttr(s)}'>
    <img loading="lazy" src="${esc(s.art)}" alt="">
    <div class="t">${esc(s.title)}</div>
    <div class="a">${esc(s.artist)}</div>
    <span class="fab"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span>
  </div>`;
}
function trackHTML(s, context) {
  const isCur = state.queue[state.index] && state.queue[state.index].id === s.id;
  return `<div class="track${isCur ? ' playing' : ''}" data-id="${s.id}" data-raw='${rawAttr(s)}' data-ctx="${context}">
    <img loading="lazy" src="${esc(s.art)}" alt="">
    <div style="min-width:0">
      <div class="tt">${isCur ? '<span class="eq"><i></i><i></i><i></i></span>' : ''}${esc(s.title)}</div>
      <div class="ta">${esc(s.artist)}${s.album ? ` · ${esc(s.album)}` : ''}</div>
    </div>
    <div style="display:flex;align-items:center;gap:12px">
      <span class="dur">${fmt(s.duration)}</span>
      <div class="row-actions">
        <button class="icon-btn sm act-like" title="Like"><svg viewBox="0 0 24 24"><path d="M12 21s-7.5-4.9-10-9.2C.4 8.6 2.4 5 5.9 5c2 0 3.3 1.1 4.1 2.3h4c.8-1.2 2.1-2.3 4.1-2.3 3.5 0 5.5 3.6 3.9 6.8C19.5 16.1 12 21 12 21z"/></svg></button>
        <button class="icon-btn sm act-add" title="Add to playlist"><svg viewBox="0 0 24 24"><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z"/></svg></button>
      </div>
    </div>
  </div>`;
}
function bindTrackClicks(root) {
  root.querySelectorAll('.card, .track').forEach(el => {
    el.addEventListener('click', e => {
      const song = JSON.parse(decodeURIComponent(el.dataset.raw));
      if (e.target.closest('.act-like')) return like(song);
      if (e.target.closest('.act-add')) return openAddMenu(e.target.closest('.act-add'), song);
      if (el.dataset.shelf) return showShelfBox(el.dataset.shelf, song.id);
      const group = [...el.parentElement.querySelectorAll('.card[data-id], .track[data-id]')].map(x => JSON.parse(decodeURIComponent(x.dataset.raw)));
      playGroup(group, group.findIndex(s => s.id === song.id));
    });
  });
}

/* ---------- playback ---------- */
function playGroup(songs, i) {
  state.queue = songs.slice();
  state.index = i;
  loadCurrent();
}
function streamURL(s) {
  return `${BASE}/api/stream/${s.id}?e=${encodeURIComponent(s.enc || '')}`
    + `&t=${encodeURIComponent(s.title)}&a=${encodeURIComponent(s.artist)}`;
}
function loadCurrent() {
  const s = state.queue[state.index];
  if (!s) return;
  xfadeFired = false;
  audio.volume = 0.9;
  audio.src = streamURL(s);
  audio.play().catch(() => {});
  $('#p-title').textContent = s.title;
  $('#p-artist').textContent = s.artist;
  $('#fs-title').textContent = s.title;
  $('#fs-artist').textContent = s.artist;
  $('#p-art').src = s.art;
  $('#fs-art').src = s.art;
  tintFromArt(s.art);
  if ($('#fs-lyrics').classList.contains('open')) { lyLines = null; lyActive = -1; ensureLyricsFor(s); }
  else closeLyrics();
  $('#btn-like').classList.toggle('liked', state.liked.some(x => x.id === s.id));
  $('#fs-like-btn').classList.toggle('liked', state.liked.some(x => x.id === s.id));
  if (!state.history[0] || state.history[0].id !== s.id) {
    state.history = [s, ...state.history.filter(x => x.id !== s.id)].slice(0, 40);
    saveStorage();
  }
  renderQueue();
  markPlayingRow();
  writeCache('sonora-queue', { q: state.queue, i: state.index });
  nativeMedia({ ev: 'meta', title: s.title, artist: s.artist, art: s.art, dur: (s.duration || 0) * 1000 });
}
window.mediaCmd = c => {
  if (c === 'play') { if (audio.paused) $('#btn-play').click(); }
  else if (c === 'pause') { if (!audio.paused) $('#btn-play').click(); }
  else if (c === 'toggle') $('#btn-play').click();
  else if (c === 'next') next(true);
  else if (c === 'prev') prev();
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

audio.addEventListener('play', () => { state.playing = true; syncPlayIcons(); nativeMedia({ ev: 'state', playing: true }); });
audio.addEventListener('pause', () => { state.playing = false; syncPlayIcons(); nativeMedia({ ev: 'state', playing: false }); });
audio.addEventListener('ended', () => next(false));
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
$('#fs-like-btn').addEventListener('click', () => $('#btn-like').click());

/* progress scrubbing */
function scrubSetup(el) {
  const seek = e => {
    const r = el.getBoundingClientRect();
    if (audio.duration) audio.currentTime = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * audio.duration;
  };
  el.addEventListener('click', seek);
  el.addEventListener('mousemove', e => { if (e.buttons === 1) seek(e); });
}
scrubSetup($('#progress'));
scrubSetup($('#progress-fs'));

/* ---------- likes & playlists ---------- */
function like(song) {
  const i = state.liked.findIndex(x => x.id === song.id);
  if (i >= 0) { state.liked.splice(i, 1); toast('Removed from Liked'); }
  else { state.liked.unshift(song); toast('Added to Liked Songs'); }
  saveStorage();
  $('#btn-like').classList.toggle('liked', state.liked.some(x => x.id === (state.queue[state.index] || {}).id));
  $('#fs-like-btn').classList.toggle('liked', state.liked.some(x => x.id === (state.queue[state.index] || {}).id));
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
      if (pl && !pl.songs.some(x => x.id === song.id)) { pl.songs.push(song); saveStorage(); toast(`Added to ${pl.name}`); }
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
let curView = null, curArg = null;
function setView(name, arg, fromBack) {
  if (!fromBack && curView !== null && !(curView === name && curArg === arg)) navStack.push([curView, curArg]);
  curView = name; curArg = arg;
  state.view = name;
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === (name === 'playlist' || name === 'artist' || name === 'settings' ? 'library' : name === 'chart' || name === 'shelf' ? 'home' : name)));
  $('#top-search-pill').classList.toggle('hidden', name !== 'search');
  $('#back-btn').classList.toggle('hidden', name === 'home');
  if (name === 'search') setTimeout(() => $('#search-input').focus(), 60);
}
const RENDERERS = {
  home: () => showHome(), search: () => showSearch(), library: () => showLibrary(),
  playlist: arg => showPlaylist(arg), artist: arg => showArtist(arg),
  chart: arg => showChart(arg),
  shelf: arg => showShelfBox(arg[0], arg[1]),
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
  let ok = readCache('sonora-artists', 24 * 3600e3);
  if (!ok) {
    const groups = await Promise.all(SINGERS.map(async n => {
      try { return { name: n, songs: (await api('/api/search?q=' + encodeURIComponent(n))).songs.slice(0, 18) }; }
      catch { return null; }
    }));
    ok = groups.filter(g => g && g.songs.length);
    writeCache('sonora-artists', ok);
  }
  state.artists = ok;
  return `<div class="row"><h2>Artists you might like</h2><div class="cards scroller artists">${ok.map((g, i) => `
    <div class="artist-card" data-a="${i}">
      <img src="${esc(g.songs[0].art)}" alt="">
      <div class="an">${esc(g.name)}</div><div class="aa">Artist</div>
    </div>`).join('')}</div></div>`;
}
async function showArtist(i) {
  const g = (state.artists || [])[i];
  if (!g) return;
  setView('artist', i);
  const hero = n => `
    <div class="pl-hero artist-hero">
      <img src="${esc(g.songs[0].art)}" alt="" class="round">
      <div><div class="count">ARTIST</div><h1>${esc(g.name)}</h1><div class="a">${n} tracks · full library</div></div>
    </div>`;
  view.innerHTML = hero(g.songs.length) + '<div class="empty">Gathering every track…</div>';
  let songs = (readCache('sonora-artist-' + g.name, 24 * 3600e3) || {}).songs;
  if (!songs) {
    const qs = [g.name, g.name + ' songs', g.name + ' hits', g.name + ' 2026', g.name + ' latest', g.name + ' romantic', g.name + ' live']
      .map(s => encodeURIComponent(s)).join('%7C');
    try {
      const r = await api(`/api/mix?q=${qs}&by=${encodeURIComponent(g.name.toLowerCase())}`);
      songs = r.songs.slice(0, 300);
    } catch { songs = []; }
    if (!songs.length) songs = g.songs;
    writeCache('sonora-artist-' + g.name, { songs });
  }
  view.innerHTML = hero(songs.length) + `
    <div class="pl-actions">
      <button class="grad-btn" id="ar-play">▶ Play</button>
      <button class="ghost-btn" id="ar-shuf">⤮ Shuffle</button>
    </div>
    <div class="tracks">${songs.map(s => trackHTML(s, 'artist')).join('')}</div>`;
  bindTrackClicks(view);
  $('#ar-play').addEventListener('click', () => playGroup(songs, 0));
  $('#ar-shuf').addEventListener('click', () => playGroup(songs, Math.floor(Math.random() * songs.length)));
}

async function showHome() {
  view.innerHTML = heroHTML() + '<div class="empty">Loading your mix…</div>';
  let sections = readCache('sonora-home', 3 * 3600e3);
  if (!sections) {
    try { ({ sections } = await api('/api/home')); } catch {}
    if (!sections || !sections.length) {
      // seed the home page from chart + vibe searches when the chart call fails;
      // one dead search must not take the whole home down
      const seeds = [...CHARTS.map(c => [c[1][0], c[0]]), ['lofi chill', 'Chill Lofi'], ['party mix', 'Party Mix'], ['workout mix', 'Workout Mix']];
      sections = (await Promise.all(seeds.map(async ([q, title]) => {
        try { return { title, songs: (await api('/api/search?q=' + encodeURIComponent(q))).songs.slice(0, 12) }; }
        catch { return { title, songs: [] }; }
      }))).filter(s => s.songs.length);
    }
    if (!sections) sections = [];
    writeCache('sonora-home', sections);
  }
  const rows = [];
  const picks = [];
  if (state.liked.length) picks.push({ liked: true, art: state.liked[0].art, title: 'Liked Songs', sub: `Playlist · ${state.liked.length} songs` });
  for (const s of state.history.slice(0, 5)) picks.push({ song: s, art: s.art, title: s.title, sub: 'Song' });
  if (picks.length) rows.push(tilesHTML(picks));
  let artists = '';
  try { artists = await artistsShelfHTML(); } catch {}
  for (const s of sections) if (s.songs.length) rows.push(shelfHTML(s.title, s.songs));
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
let shelfSeq = 0;
function shelfHTML(title, songs) {
  const key = 'sh' + (++shelfSeq);
  SHELF_DB[key] = { title, songs };
  const id = 'shelf' + Math.random().toString(36).slice(2, 8);
  return `<div class="row"><div class="row-head"><h2>${esc(title)}</h2>
    <button class="show-all" data-target="${id}">Show all</button></div>
    <div class="cards scroller" id="${id}">${songs.map(s => cardHTML(s, key)).join('')}</div></div>`;
}
function showShelfBox(key, songId) {
  const sh = SHELF_DB[key];
  if (!sh) { setView('home'); return showHome(); }
  setView('shelf', [key, songId]);
  const i = Math.max(0, sh.songs.findIndex(s => s.id === songId));
  const s = sh.songs[i];
  view.innerHTML = `
    <div class="pl-hero">
      <img src="${esc(s.art)}" alt="">
      <div><div class="count">${esc(sh.title)}</div><h1>${esc(s.title)}</h1>
      <div class="a">${esc(s.artist)} · ${sh.songs.length} songs in this mix</div></div>
    </div>
    <div class="pl-actions">
      <button class="grad-btn" id="sb-play">▶ Play</button>
      <button class="ghost-btn" id="sb-shuf">Shuffle</button>
    </div>
    <div class="tracks">${sh.songs.map(x => trackHTML(x, key)).join('')}</div>`;
  bindTrackClicks(view);
  $('#sb-play').addEventListener('click', () => playGroup(sh.songs, i));
  $('#sb-shuf').addEventListener('click', () => {
    const a = sh.songs.slice();
    for (let k = a.length - 1; k > 0; k--) { const j = Math.random() * (k + 1) | 0;[a[k], a[j]] = [a[j], a[k]]; }
    playGroup(a, 0);
  });
}
function bindTiles(root) {
  root.querySelectorAll('.tile').forEach(el => el.addEventListener('click', e => {
    const p = JSON.parse(decodeURIComponent(el.dataset.raw));
    if (p.liked) return playGroup(state.liked, 0);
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
  view.innerHTML = chartHero(title, g) + '<div class="empty">Loading chart…</div>';
  let songs = (readCache('sonora-chart-' + i, 3 * 3600e3) || {}).songs;
  if (!songs) {
    try {
      const r = await api('/api/mix?q=' + encodeURIComponent(qs.join('|')));
      songs = r.songs.slice(0, 150);
      writeCache('sonora-chart-' + i, { songs });
    } catch { songs = []; }
  }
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
  let r;
  try { r = await api('/api/search?q=' + encodeURIComponent(q)); }
  catch { host.innerHTML = '<div class="empty"><span class="big-emoji">📡</span>Search failed — check your connection.</div>'; return; }
  if (!r.songs?.length) return (host.innerHTML = `<div class="empty"><span class="big-emoji">🔍</span>No results for “${esc(q)}”</div>`);
  host.innerHTML = `<div class="section-head"><h2>Songs</h2><span class="count">${r.songs.length} of ${r.total}</span></div>
    <div class="tracks">${r.songs.map(s => trackHTML(s, 'search')).join('')}</div>`;
  bindTrackClicks(host);
}

let libMode = localStorage.getItem('sonora.libMode') || 'list', libFilter = 'all';
function showLibrary() {
  const items = [
    { kind: 'Playlist', id: 'liked', name: 'Liked Songs', meta: `Playlist · ${state.liked.length} songs`, art: state.liked[0]?.art || '' },
    ...state.playlists.map(p => ({ kind: 'Playlist', id: p.id, name: p.name, meta: `Playlist · ${p.songs.length} songs`, art: p.songs[0]?.art || '' })),
    ...state.history.slice(0, 20).map(s => ({ kind: 'Song', id: 'song:' + s.id, name: s.title, meta: `Song · ${s.artist}`, art: s.art, song: s })),
  ];
  const shown = libFilter === 'all' ? items : items.filter(i => i.kind === libFilter);
  const body = libMode === 'list'
    ? `<div class="lib-list">${shown.map(i => `
        <div class="lib-row" data-id="${esc(i.id)}" ${i.song ? `data-raw='${encodeURIComponent(JSON.stringify(i.song))}'` : ''}>
          ${i.art ? `<img src="${esc(i.art)}" alt="">` : `<span class="pl-swatch" style="width:56px;height:56px;border-radius:8px;background:var(--grad);display:grid;place-items:center;font-size:22px">♥</span>`}
          <div style="min-width:0"><div class="tt">${esc(i.name)}</div><div class="ta">${esc(i.meta)}</div></div>
          <span class="dur">${i.kind}</span>
        </div>`).join('') || '<div class="empty"><span class="big-emoji">🎧</span>Nothing here yet.</div>'}</div>`
    : `<div class="cards">${shown.map(i => `
        <div class="card" data-id="${esc(i.id)}" ${i.song ? `data-raw='${encodeURIComponent(JSON.stringify(i.song))}'` : ''}>
          ${i.art ? `<img loading="lazy" src="${esc(i.art)}" alt="">` : `<img src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><defs><linearGradient id='g'><stop stop-color='%238b5cf6'/><stop offset='1' stop-color='%23ff4d8d'/></linearGradient></defs><rect width='100' height='100' rx='12' fill='url(%23g)'/><path d='M50 78s-27-17-35-34C9 32 18 18 32 18c7 0 13 4 18 11 5-7 11-11 18-11 14 0 23 14 17 26C77 61 50 78 50 78z' fill='white'/></svg>" alt="">`}
          <div class="t">${esc(i.name)}</div><div class="a">${esc(i.meta)}</div>
        </div>`).join('')}</div>`;
  view.innerHTML = `
    <div class="lib-bar">
      ${['all', 'Playlist', 'Song'].map(f => `<button class="lib-chip${libFilter === f ? ' on' : ''}" data-f="${f}">${f === 'all' ? 'All' : f + 's'}</button>`).join('')}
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
    if (el.dataset.raw) {
      const song = JSON.parse(decodeURIComponent(el.dataset.raw));
      const grp = [song, ...state.history.filter(s => s.id !== song.id)];
      return playGroup(grp, 0);
    }
    showPlaylist(el.dataset.id);
  }));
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
      ${liked ? '' : `<button class="ghost-btn danger" id="pl-del">Delete</button>`}
    </div>
    ${pl.songs.length ? `<div class="tracks">${pl.songs.map(s => trackHTML(s, id)).join('')}</div>` : `<div class="empty"><span class="big-emoji">🎧</span>Nothing here yet — hit the + on any song.</div>`}`;
  bindTrackClicks(view);
  $('#pl-play').addEventListener('click', () => pl.songs.length && playGroup(pl.songs, 0));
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
    </div>`).join('') || '<div class="empty">Queue is empty</div>';
  $('#queue-list').querySelectorAll('.track').forEach(el =>
    el.addEventListener('click', () => { state.index = +el.dataset.q; loadCurrent(); }));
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
$('#btn-repeat').addEventListener('click', e => {
  state.repeat = { off: 'all', all: 'one', one: 'off' }[state.repeat];
  e.currentTarget.classList.toggle('on', state.repeat !== 'off');
  toast({ off: 'Repeat off', all: 'Repeat queue', one: 'Repeat one' }[state.repeat]);
});
$('#volume').addEventListener('input', e => { audio.volume = +e.target.value; if (audio.volume > 0) state.lastVolume = audio.volume; });
$('#btn-mute').addEventListener('click', () => { const v = audio.volume; audio.volume = v > 0 ? 0 : state.lastVolume; $('#volume').value = audio.volume; });
$('#expand-player').addEventListener('click', () => $('#fullscreen').classList.add('open'));
$('#player').addEventListener('click', e => {
  if (innerWidth <= 900 && !e.target.closest('button')) $('#fullscreen').classList.add('open');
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
  const mins = [0, 15, 30, 45, 60, 90];
  const sleepOn = prefs.sleepEnd ? Math.max(0, Math.round((prefs.sleepEnd - Date.now()) / 60000)) : 0;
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
        <div class="set-head">Sleep timer</div>
        <div class="sleep-chips">
          ${mins.map(m => `<button class="chip${(m === 0 && !prefs.sleepEnd) || (m > 0 && sleepOn > m - 1 && sleepOn <= m) ? ' on' : ''}" data-m="${m}">${m === 0 ? 'Off' : m < 60 ? m + 'm' : m === 60 ? '1h' : '1h 30m'}</button>`).join('')}
        </div>
        <div class="set-row" id="sleep-status"><div><b id="sleep-label">${prefs.sleepEnd ? 'Music stops in' : 'No timer running'}</b><small id="sleep-sub">${prefs.sleepEnd ? 'Volume fades out over the last minute' : 'Pick a time — Sonora fades out and pauses itself'}</small></div><span class="sleep-count" id="sleep-count">${sleepOn}m</span></div>
      </div>
      <div class="set-sec">
        <div class="set-head">Storage</div>
        <div class="set-row">
          <div><b>Clear caches</b><small>Home mix, artists and last queue are kept for instant loads</small></div>
          <button class="ghost-btn" id="set-clear">Clear</button>
        </div>
      </div>
      <div class="set-sec">
        <div class="set-head">About</div>
        <div class="set-row"><div><b>Sonora</b><small>v1.7 · JioSaavn + YouTube streams · works offline-friendly with cached mixes</small></div><img src="logo.png" class="set-logo" alt=""></div>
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
  view.querySelectorAll('.sleep-chips .chip').forEach(c => c.addEventListener('click', () => setSleep(+c.dataset.m)));
  $('#set-clear').addEventListener('click', () => {
    ['sonora-home', 'sonora-artists', 'sonora-queue'].forEach(k => localStorage.removeItem(k));
    toast('Caches cleared');
  });
}
let sleepTick;
function setSleep(min) {
  prefs.sleepEnd = min ? Date.now() + min * 60000 : 0;
  savePrefs();
  runSleep();
  toast(min ? `Sleeping in ${min} min 🌙` : 'Sleep timer off');
  if (state.view === 'settings') showSettings();
}
function runSleep() {
  clearInterval(sleepTick);
  if (!prefs.sleepEnd) return;
  sleepTick = setInterval(() => {
    const left = prefs.sleepEnd - Date.now();
    if (left <= 0) {
      clearInterval(sleepTick);
      prefs.sleepEnd = 0; savePrefs();
      audio.pause(); audio.volume = 0.9;
      toast('Sleep timer — goodnight 🌙');
      if (state.view === 'settings') showSettings();
      return;
    }
    if (left < 60000) {
      const target = Math.max(0.02, left / 60000 * 0.9);
      if (target < audio.volume) audio.volume = target;
    }
    const c = $('#sleep-count');
    if (c) c.textContent = Math.ceil(left / 60000) + 'm';
  }, 1000);
}

/* ---------- boot ---------- */
audio.volume = 0.9;
renderPlaylists();
if (prefs.sleepEnd && prefs.sleepEnd > Date.now()) runSleep(); else { prefs.sleepEnd = 0; savePrefs(); }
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
    loadCurrent();
  }
}
