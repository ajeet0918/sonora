#!/usr/bin/env node
// Sonora backend — JioSaavn primary, YouTube (yt-dlp) fallback. No npm deps.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 8569;
const WEB = path.join(__dirname, 'web');
const SAAVN = 'https://www.jiosaavn.com/api.php';
const SAAVN_HDRS = {
  Origin: 'https://www.jiosaavn.com',
  Referer: 'https://www.jiosaavn.com/',
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
};

function saavnCall(params) {
  const u = new URL(SAAVN);
  Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, v));
  return fetch(u, { headers: SAAVN_HDRS }).then(r => r.json());
}

function decodeEntities(str) {
  return String(str)
    .replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    .replace(/&#0?39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

// Saavn wraps single-DES(ECB) URLs in base64; key is a long-standing public constant.
function decryptMediaUrl(enc) {
  try {
    const d = crypto.createDecipheriv('des-ecb', Buffer.from('38346591'), null);
    let out = Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
    out = out.replace(/[\x01-\x08]+$/, '');
    return out.replace(/_(64|96|160)\.mp4/, '_320.mp4');
  } catch {
    return null;
  }
}

function bigArt(url) {
  return (url || '').replace(/-50x50\./, '-500x500.').replace(/-150x150\./, '-500x500.');
}

function normSong(s) {
  const mi = s.more_info || {};
  return {
    id: s.id,
    title: decodeEntities(s.title || ''),
    artist: decodeEntities(mi.primary_artists || mi.singers || s.artist
      || (s.subtitle || '').split(' - ')[0] || (mi.music || '').split(',')[0]),
    album: decodeEntities(mi.album || ''),
    albumId: mi.album_id || '',
    art: bigArt(s.image),
    duration: parseInt(mi.duration || s.duration || 0, 10),
    year: s.year || '',
    explicit: s.explicit_content === '1',
    playCount: s.play_count || '',
    enc: mi.encrypted_media_url || '',
  };
}

async function apiSearch(q, page) {
  const j = await saavnCall({
    __call: 'search.getResults', page, n: 40, q,
    _format: 'json', _marker: 0, api_version: 4, ctx: 'web6dot0',
  });
  const list = Array.isArray(j.results) ? j.results : Object.values(j.results || {});
  return { total: j.total || list.length, songs: list.filter(Boolean).map(normSong) };
}

/* merge several search queries into one deduped track list (charts, artists) */
async function apiMix(queries, filter) {
  const pages = await Promise.all(queries.slice(0, 8).map(q =>
    apiSearch(q, 1).catch(() => ({ songs: [] }))));
  const seen = new Set();
  const songs = [];
  for (const p of pages) for (const s of p.songs) {
    if (!s || !s.id || seen.has(s.id)) continue;
    if (filter && !(s.artist || '').toLowerCase().includes(filter)) continue;
    seen.add(s.id);
    songs.push(s);
  }
  return { songs };
}

async function apiSuggest(q) {
  const j = await saavnCall({
    __call: 'autocomplete.get', query: q,
    _format: 'json', _marker: 0, api_version: 4, ctx: 'web6dot0',
  });
  // response keys are lowercase; topquery holds the "best match" rows
  const rows = [...((j.topquery || {}).data || []), ...((j.songs || {}).data || [])];
  return { suggestions: [...new Set(rows.map(t => decodeEntities(t.title)).filter(Boolean))].slice(0, 8) };
}

async function apiLyrics(t, a) {
  if (!t) return { lyrics: '' };
  // Saavn's lyrics endpoints are dead; lyrics.ovh is free and covers most tracks
  const clean = s => (s || '')
    .replace(/\s*[([][^)\]]*(lyric|video|from|theme|remake|version|reprise)[^)\]]*[)\]]/gi, '')
    .replace(/\s*[-–]\s*(original|title).*$/i, '').trim();
  const variants = [[t, a], [clean(t), clean(a)]];
  for (const [tt, aa] of variants) {
    if (!tt) continue;
    try {
      const r = await fetch(`https://api.lyrics.ovh/v1/${encodeURIComponent(aa || '')}/${encodeURIComponent(tt)}`);
      const j = await r.json().catch(() => ({}));
      const lyrics = (j.lyrics || '').trim();
      if (lyrics) return { lyrics };
    } catch { /* try next variant */ }
  }
  return { lyrics: '' };
}

async function apiHome() {
  const j = await saavnCall({
    __call: 'recommendation.gethomepage', _format: 'json', _marker: 0, api_version: 4, ctx: 'web6dot0',
  }).catch(() => null);
  const sections = [];
  const modules = (j && j.modules) || {};
  for (const m of Object.values(modules)) {
    const list = m && (m.data || m.songs);
    if (Array.isArray(list) && list.length) {
      sections.push({ title: decodeEntities(m.title || 'Featured'), songs: list.slice(0, 12).map(normSong) });
    }
    if (sections.length >= 4) break;
  }
  return { sections };
}

async function apiPlaylist(id) {
  const j = await saavnCall({
    __call: 'playlist.get', contents: JSON.stringify([id]), _format: 'json', _marker: 0, api_version: 4, ctx: 'web6dot0',
  });
  const pl = Object.values(j)[0];
  if (!pl) return null;
  return {
    title: decodeEntities(pl.title),
    art: bigArt(pl.image),
    description: decodeEntities(pl.description || ''),
    songs: (pl.song || Object.values(pl)).filter(s => s && s.id).map(normSong),
  };
}

async function apiArtistSongs(id, page) {
  const j = await saavnCall({
    __call: 'artist.gettopsongs', artist_id: id, page, n: 20, lang: 'all',
    _format: 'json', _marker: 0, api_version: 4, ctx: 'web6dot0',
  });
  const list = (j.songs && j.songs.data) || [];
  return { songs: list.map(normSong) };
}

// googlevideo rejects open-ended ranges and windows larger than ~1MB; fetch in chunks.
const CHUNK = 1000000;
const UP_HDRS = { Referer: 'https://www.jiosaavn.com/' };

function fetchRange(target, from, to) {
  return fetch(target, { headers: { ...UP_HDRS, Range: `bytes=${from}-${to}` } });
}

async function proxyStream(req, res, target) {
  try {
    const probe = await fetchRange(target, 0, 0);
    const ctype = probe.headers.get('content-type') || 'audio/mp4';
    const m = (probe.headers.get('content-range') || '').match(/\/(\d+)\s*$/);
    await probe.body?.cancel().catch(() => {});
    if (!m) { // upstream ignores ranges: plain passthrough
      const up = await fetch(target, { headers: UP_HDRS });
      res.writeHead(up.status, { 'Content-Type': ctype, 'Accept-Ranges': 'bytes' });
      if (!up.body) return res.end();
      const reader = up.body.getReader();
      (function pump() {
        reader.read().then(({ done, value }) => {
          if (done || res.writableEnded) return res.end();
          res.write(Buffer.from(value));
          pump();
        }).catch(() => res.end());
      })();
      return;
    }
    const total = +m[1];
    let start = 0, end = total - 1;
    const r = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (r) { start = +r[1]; if (r[2]) end = Math.min(+r[2], total - 1); }
    res.writeHead(206, {
      'Content-Type': ctype, 'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': end - start + 1,
    });
    for (let p = start; p <= end && !res.writableEnded; p += CHUNK) {
      const up = await fetchRange(target, p, Math.min(p + CHUNK - 1, end));
      if (!up.ok) break;
      res.write(Buffer.from(await up.arrayBuffer()));
    }
    res.end();
  } catch {
    res.statusCode = 502;
    res.end();
  }
}

function ytUrl(query) {
  return new Promise(resolve => {
    const p = spawn('yt-dlp', ['-f', 'bestaudio', '--get-url', '--no-warnings', query]);
    let out = '';
    p.stdout.on('data', d => (out += d));
    p.on('error', () => resolve(null));
    p.on('close', () => {
      const u = out.trim().split('\n')[0];
      resolve(u.startsWith('http') ? u : null);
    });
  });
}

// googlevideo serves exactly one bounded ≤1MB window per stream URL, so each
// chunk (and each seek) needs a freshly resolved URL from yt-dlp.
async function ytFallback(req, res, hint) {
  const query = `ytsearch1:${hint.title} ${hint.artist || ''} official audio`;
  let url = await ytUrl(query);
  if (!url) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ error: 'unplayable' }));
  }
  const send = (from, to) => fetch(url, { headers: { ...UP_HDRS, Range: `bytes=${from}-${to}` } });
  try {
    let up = await send(0, CHUNK - 1);
    if (!up.ok) return void (res.statusCode = 502, res.end());
    const ctype = up.headers.get('content-type') || 'audio/mp4';
    const m = (up.headers.get('content-range') || '').match(/\/(\d+)\s*$/);
    const total = m ? +m[1] : null;
    let start = 0, end = total ? total - 1 : Infinity;
    const r = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (r && total) { start = +r[1]; if (r[2]) end = Math.min(+r[2], total - 1); }
    res.writeHead(total ? 206 : 200, {
      'Content-Type': ctype, 'Accept-Ranges': 'bytes',
      ...(total ? { 'Content-Range': `bytes ${start}-${end}/${total}`, 'Content-Length': end - start + 1 } : {}),
    });
    if (start === 0) res.write(Buffer.from(await up.arrayBuffer()));
    for (let p = start === 0 ? CHUNK : start, fails = 0; p <= end && !res.writableEnded; ) {
      const to = Math.min(p + CHUNK - 1, end);
      url = await ytUrl(query);
      up = url && await send(p, to);
      if (up && up.ok) {
        res.write(Buffer.from(await up.arrayBuffer()));
        p = to + 1; fails = 0;
      } else if (++fails > 3) break;
    }
    res.end();
  } catch {
    res.statusCode = 502;
    res.end();
  }
}

async function apiStream(req, res, u) {
  // search results already carry the encrypted URL; client forwards it as ?e=
  const enc = u.searchParams.get('e') || '';
  const url = enc && decryptMediaUrl(enc);
  if (url) return proxyStream(req, res, url);
  ytFallback(req, res, {
    title: decodeURIComponent(u.searchParams.get('t') || ''),
    artist: decodeURIComponent(u.searchParams.get('a') || ''),
  });
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

function serveStatic(res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(WEB, rel));
  if (!file.startsWith(WEB) || !fs.existsSync(file)) {
    res.statusCode = 404;
    return res.end('not found');
  }
  res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  if (req.method === 'OPTIONS') return res.end();
  const u = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (u.pathname === '/api/search') return json(res, await apiSearch(u.searchParams.get('q') || '', u.searchParams.get('page') || 1));
    if (u.pathname === '/api/suggest') return json(res, await apiSuggest(u.searchParams.get('q') || ''));
    if (u.pathname === '/api/lyrics') return json(res, await apiLyrics(u.searchParams.get('t') || '', u.searchParams.get('a') || ''));
    if (u.pathname === '/api/home') return json(res, await apiHome());
    if (u.pathname === '/api/playlist') return json(res, await apiPlaylist(u.searchParams.get('id') || ''));
    if (u.pathname === '/api/artist') return json(res, await apiArtistSongs(u.searchParams.get('id') || '', u.searchParams.get('page') || 1));
    if (u.pathname === '/api/mix') return json(res, await apiMix(
      decodeURIComponent(u.searchParams.get('q') || '').split('|').filter(Boolean),
      (u.searchParams.get('by') || '').toLowerCase() || null));
    if (u.pathname.startsWith('/api/stream/')) return await apiStream(req, res, u);
    return serveStatic(res, u.pathname);
  } catch (e) {
    res.statusCode = 500;
    res.end(JSON.stringify({ error: String(e.message || e) }));
  }
});

function json(res, obj) {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(obj));
}

server.listen(PORT, () => console.log(`Sonora on http://localhost:${PORT}`));
