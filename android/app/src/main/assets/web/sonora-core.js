(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SonoraCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function normalizeText(value) {
    return String(value || '')
      .normalize('NFKD')
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  }

  // Length metadata disagrees between provider copies of one recording, so an
  // identical lineup tolerates this many seconds of drift. Both servers and the
  // Java asset relay mirror these windows; a change must be made in all three.
  const DEDUPE_TOLERANCE_S = 5;
  const SUBSET_TOLERANCE_S = 2;

  function lineupKey(set) {
    return [...set].sort().join('|');
  }

  // The provider bills one recording with a different-length artist lineup per
  // copy, so an exact key cannot recognise it. An identical lineup allows a
  // few seconds of drift because length metadata disagrees between copies;
  // a subset lineup is a weaker signal and has to agree on the length.
  function isSameRecording(a, b) {
    if (!a || !b) return false;
    if (!a.title || normalizeText(a.title) !== normalizeText(b.title)) return false;
    const durA = Math.round(Number(a.duration) || 0);
    const durB = Math.round(Number(b.duration) || 0);
    const setA = new Set(splitArtists(a.artist).map(normalizeText).filter(Boolean));
    const setB = new Set(splitArtists(b.artist).map(normalizeText).filter(Boolean));
    if (lineupKey(setA) === lineupKey(setB)) return setA.size > 0 && Math.abs(durA - durB) <= DEDUPE_TOLERANCE_S;
    if (Math.abs(durA - durB) > SUBSET_TOLERANCE_S) return false;
    const [small, big] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
    if (!small.size) return setA.size === setB.size;
    return [...small].every(name => big.has(name));
  }

  function dedupeSongs(songs) {
    const unique = [];
    for (const song of songs || []) {
      // Identity needs a credit line, but an uncredited recording is still a
      // song the user saved, so it is matched on title and length alone.
      if (!song || !song.title) continue;
      if (unique.some(kept => isSameRecording(kept, song)
        || (!kept.artist && !song.artist && normalizeText(kept.title) === normalizeText(song.title)
          && Math.abs((Math.round(Number(kept.duration) || 0)) - (Math.round(Number(song.duration) || 0))) <= DEDUPE_TOLERANCE_S))) continue;
      unique.push(song);
    }
    return unique;
  }

  function progressRatio(rect, clientX) {
    const width = Number(rect && rect.width) || 0;
    if (width <= 0) return 0;
    const left = Number(rect && rect.left) || 0;
    return Math.min(1, Math.max(0, (Number(clientX) - left) / width));
  }

  function artistKey(artist) {
    const name = artist && typeof artist === 'object' ? artist.name : artist;
    return normalizeText(name);
  }

  function splitArtists(value) {
    return String(value || '')
      .split(/(?:\s*,\s*|\s*&\s*|\b(?:feat|ft)\b\.?\s*|\bwith\b\s*)/i)
      .map(part => part.trim())
      .filter(Boolean);
  }

  function artistMatches(artistValue, wanted) {
    const target = normalizeText(wanted);
    if (!target) return false;
    return splitArtists(artistValue).some(part => normalizeText(part) === target);
  }

  function isArtistSaved(saved, artist) {
    const key = artistKey(artist);
    if (!key) return false;
    return (saved || []).some(entry => artistKey(entry) === key);
  }

  function toggleSavedArtist(saved, artist) {
    const list = saved || [];
    const key = artistKey(artist);
    if (!key) return list.slice();
    if (isArtistSaved(list, artist)) return list.filter(entry => artistKey(entry) !== key);
    return [artist, ...list];
  }

  function formatClock(ms) {
    const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }

  function parseSleepMinutes(raw, max) {
    const n = Math.floor(Number(String(raw).trim()));
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(max, n);
  }

  // A fixed fade length is wrong for both ends: 20s swallows a 1-minute timer
  // and is inaudible on a 90-minute one, so the fade scales with the timer.
  function fadeWindowMs(totalMs) {
    const share = Math.floor((Number(totalMs) || 0) / 6 / 1000) * 1000;
    return Math.min(20000, Math.max(1000, share));
  }

  function sleepFadeVolume(leftMs, fadeMs, baseVolume) {
    const left = Number(leftMs) || 0;
    const base = Number(baseVolume) || 0;
    if (left >= fadeMs) return base;
    return Math.max(0.02, base * (left / fadeMs));
  }


  // Home shelves come from separate searches, so one recording shows up in
  // several rows. A feed that repeats a song three rows down reads as broken,
  // so each shelf is deduped and a song is kept only in the first shelf it hits.
  function dedupeSections(sections) {
    const kept = [];
    const out = [];
    for (const section of sections || []) {
      const rows = [];
      for (const song of (section && section.songs) || []) {
        if (!song || !song.title || !song.artist) continue;
        if (kept.some(x => isSameRecording(x, song)) || rows.some(x => isSameRecording(x, song))) continue;
        rows.push(song);
      }
      if (!rows.length) continue;
      kept.push(...rows);
      out.push({ ...section, songs: rows });
    }
    return out;
  }

  const SLEEP_PRESETS = [5, 10, 15, 30, 45, 60, 90, 120];

  function formatDuration(mins) {
    const total = Math.round(Number(mins) || 0);
    if (total <= 0) return 'Off';
    const h = Math.floor(total / 60);
    const m = total % 60;
    if (!h) return `${m} min`;
    if (!m) return h === 1 ? '1 hr' : `${h} hrs`;
    return `${h} hr ${m} min`;
  }

  // The timer lives in stored prefs, so it has to survive a reload and a
  // restart: an expired duration is off, and a stored duration without a mode
  // (saved before modes existed) is still a running timer.
  function sleepCountdown(prefs, now) {
    const p = prefs || {};
    const end = Number(p.sleepEnd) || 0;
    const stored = p.sleepMode && p.sleepMode !== 'off' ? p.sleepMode : (end > now ? 'duration' : 'off');
    if (stored === 'song' || stored === 'queue') return { mode: stored, running: true, leftMs: null };
    if (stored !== 'duration') return { mode: 'off', running: false, leftMs: 0 };
    if (end <= now) return { mode: 'off', running: false, leftMs: 0 };
    return { mode: 'duration', running: true, leftMs: end - now };
  }

  function stopsAfterCurrent(state, isLastInQueue) {
    if (state.mode === 'song') return true;
    if (state.mode === 'queue') return !!isLastInQueue;
    return false;
  }

  // The personalised homepage call is dead on the open API, so the home shelves
  // come from these curated query sets instead. Queries, not paging, are what
  // widen a card: the provider answers page 2 and 3 with the same tracks as page
  // 1, and one query is mostly duplicate copies of a few recordings. Each shelf
  // therefore carries its own distinct set of queries, and no query is shared,
  // because cross-shelf dedupe would otherwise thin the later shelf twice.
  const SEED_SHELVES = [
    { title: 'Trending Hindi', queries: ['latest hindi songs 2026', 'trending hindi songs', 'new bollywood releases', 'bollywood hits 2026', 'hindi romantic songs 2026', 'new hindi pop'] },
    { title: 'Arijit & Melodies', queries: ['arijit singh hits', 'arijit singh romantic songs', 'best of arijit singh', 'arijit singh live', 'arijit singh new song', 'arijit singh ballads'] },
    { title: 'Chill Lofi', queries: ['lofi chill', 'lofi hindi', 'study lofi beats', 'relaxing lofi instrumental', 'lofi bollywood', 'night lofi'] },
    { title: 'Party Mix', queries: ['party songs hindi', 'bollywood dance hits', 'club bollywood songs', 'wedding dance hits', 'party anthems hindi', 'dj songs hindi'] },
    { title: 'Punjabi Waves', queries: ['punjabi hits 2026', 'latest punjabi songs', 'punjabi pop', 'punjabi wedding songs', 'sad punjabi songs', 'apna punjabi songs'] },
    { title: 'English Top Hits', queries: ['top english hits 2026', 'global pop hits', 'billboard hot hits', 'english pop 2025', 'english romantic songs', 'billboard top 100 english'] },
    { title: 'Old is Gold', queries: ['kishore kumar classics', 'old hindi songs 90s', 'classic bollywood melody', 'lata mangeshka old songs', 'mohd rafi classics', 'retro hindi songs'] },
    { title: 'Workout Energy', queries: ['workout songs hindi', 'gym hype english', 'high energy bollywood', 'running playlist english', 'edm workout mix', 'hip hop workout songs'] },
  ];

  // One shelf title owns one registry slot, so a re-render replaces its entry
  // instead of leaking the previous one along with its expanded track list.
  function shelfKey(title) {
    return 'sh:' + (normalizeText(title) || 'untitled');
  }

  function decodeEntities(value) {
    return String(value == null ? '' : value)
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#0?39;/g, "'")
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16) || 32))
      .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d || 32))
      .replace(/&amp;/g, '&')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function firstTag(xml, tag) {
    const m = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'i').exec(xml || '');
    return m ? m[1] : '';
  }

  function firstAttr(tagText, names) {
    for (const name of names) {
      const m = new RegExp('\\b' + name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\')', 'i').exec(tagText || '');
      if (m) return m[2] !== undefined ? m[2] : m[3];
    }
    return '';
  }

  // "1:02:30", "2:05" and "254" all appear in real feeds.
  function parseDurationSeconds(value) {
    const text = String(value || '').trim();
    if (!text || !/^[\d:.]+$/.test(text)) return 0;
    if (!text.includes(':')) return Math.round(Number(text) || 0);
    return text.split(':').reduce((acc, part) => acc * 60 + (+part || 0), 0);
  }

  function isoDay(rfc822) {
    const d = new Date(rfc822 || '');
    if (Number.isNaN(d.getTime())) return '';
    return d.toISOString().slice(0, 10);
  }

  function mapPodcastShows(payload) {
    const rows = payload && Array.isArray(payload.results) ? payload.results : [];
    const shows = [];
    for (const r of rows) {
      if (!r || !r.feedUrl || !isSafeFeedUrl(r.feedUrl)) continue;
      shows.push({
        id: String(r.collectionId || r.feedUrl),
        name: decodeEntities(r.collectionName),
        author: decodeEntities(r.artistName),
        art: String(r.artworkUrl100 || '').replace(/\/\d+x\d+bb/, '/600x600bb'),
        episodes: Number(r.trackCount) || 0,
        feed: r.feedUrl,
        page: r.collectionViewUrl || '',
      });
    }
    return shows;
  }

  // The podcasts view would otherwise be an empty box until the user types, so
  // these topics are searched on arrival. They span languages and moods because a
  // shelf of six near-identical shows is not a recommendation.
  const POD_SEED_SEARCHES = [
    'TED Talks Daily', 'the joe rogan experience', 'true crime', 'technology explainer',
    'hindi kahaniyaan', 'startup stories', 'comedy bangla', 'science with music',
  ];

  // Several seed topics return the same hit, and the directory bills one show
  // under several catalogue ids, so a card is unique by the show it plays and
  // publishes: id, feed, or the name and author a listener actually reads.
  function dedupeShows(shows) {
    const unique = [];
    const ids = new Set();
    const feeds = new Set();
    const billed = new Set();
    for (const s of shows || []) {
      if (!s || !(s.id || s.feed)) continue;
      const name = normalizeText(s.name || '');
      const billedAs = name + '|' + normalizeText(s.author || '');
      if (name && billed.has(billedAs)) continue;
      if ((s.id && ids.has(s.id)) || (s.feed && feeds.has(s.feed))) continue;
      if (name) billed.add(billedAs);
      if (s.id) ids.add(s.id);
      if (s.feed) feeds.add(s.feed);
      unique.push(s);
    }
    return unique;
  }

  // The directory ranks a topic by relevance, so the tail of one result list is
  // junk matches. Taking one card per topic in turn keeps the default shelf
  // varied, and a show another topic already offered hands its slot to the next
  // pick instead of leaving a gap.
  function pickSeededShows(lists, cap) {
    const rows = (lists || []).filter(Array.isArray).filter(list => list.length);
    const picked = [];
    for (let depth = 0; picked.length < (cap || 0) && rows.length; depth++) {
      const round = dedupeShows(picked.concat(rows.map(list => list[depth]).filter(Boolean)));
      if (round.length === picked.length) break;
      picked.length = 0;
      picked.push(...round.slice(0, cap));
    }
    return picked;
  }

  function parsePodcastFeed(xml, opts) {
    const limit = (opts && opts.limit) || 60;
    const text = String(xml || '');
    if (!text.trim()) return { title: '', art: '', episodes: [] };
    const channel = firstTag(text, 'channel') || text;
    const imageTag = /<(?:a:)?image\b[^>]*>/i.exec(channel);
    const showArt = decodeEntities(firstAttr(imageTag ? imageTag[0] : '', ['href', 'url']));
    const title = decodeEntities(firstTag(
      channel.includes('<channel') ? channel : text, 'title')) || decodeEntities(firstTag(text, 'title'));
    const episodes = [];
    for (const raw of text.match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi) || []) {
      const enclosure = /<(?:a:)?enclosure\b[^>]*>/i.exec(raw);
      const url = decodeEntities(firstAttr(enclosure ? enclosure[0] : '', ['url']));
      if (!url || !/^https?:\/\//i.test(url)) continue;
      const type = decodeEntities(firstAttr(enclosure ? enclosure[0] : '', ['type']));
      if (type && !/^audio\//i.test(type)) continue;
      const itemImage = /<(?:a:)?image\b[^>]*>/i.exec(raw);
      episodes.push({
        id: url,
        url,
        show: title,
        title: decodeEntities(firstTag(raw, 'title')) || 'Episode',
        art: decodeEntities(firstAttr(itemImage ? itemImage[0] : '', ['href', 'url'])) || showArt,
        duration: parseDurationSeconds(firstTag(raw, 'itunes:duration') || firstTag(raw, 'duration')),
        date: isoDay(firstTag(raw, 'pubDate') || firstTag(raw, 'date')),
        description: decodeEntities(firstTag(raw, 'description')).slice(0, 240),
      });
      if (episodes.length >= limit) break;
    }
    return { title, art: showArt, episodes };
  }

  // The feed url is caller supplied and the server fetches it, so anything that
  // could reach a local or internal host is refused before the request.
  // allowLoopback exists only for the automated suite, which serves a feed from
  // 127.0.0.1; production never sets it.
  function isSafeFeedUrl(url, opts) {
    const allowLoopback = !!(opts && opts.allowLoopback);
    let parsed;
    try { parsed = new URL(String(url || '').trim()); } catch { return false; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host.includes(':') || /^\d+$/.test(host)) return false;
    if (/(^|\.)(localhost|local|internal|intranet|home.arpa)$/.test(host)) return false;
    if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0') return allowLoopback;
    if (/^(10\.|169\.254\.|192\.168\.|198\.1[89]\.|255\.|240\.|224\.|192\.0\.0\.)/.test(host)) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
    if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return false; // Tailscale/CGNAT
    return true;
  }

  // Player tracks are addressed by a provider id and streamed through the local
  // relay; an episode already is a streamable file, so it carries its own url.
  function podcastEpisodeSong(ep) {
    return {
      id: ep.url,
      ext: ep.url,
      title: ep.title,
      artist: ep.artist || ep.show || 'Podcast',
      album: ep.show || '',
      art: ep.art || '',
      duration: Number(ep.duration) || 0,
      podcast: true,
    };
  }

  /* ---------- queue editing ---------- */

  // Pure edits so both the UI and the tests exercise one rule set: every move
  // returns the queue plus where the playback pointer ended up.
  function queueMove(q, cur, from, to) {
    if (!Array.isArray(q) || from < 0 || from >= q.length) return { q: q || [], i: cur };
    const rest = q.slice();
    rest.splice(from, 1);
    const t = Math.min(Math.max(to, 0), rest.length);
    rest.splice(t, 0, q[from]);
    let i = cur;
    if (cur === from) i = t;
    else {
      if (cur > from) i--;
      if (i >= t) i++;
    }
    return { q: rest, i };
  }

  function queueRemove(q, cur, idx) {
    if (!Array.isArray(q) || idx < 0 || idx >= q.length) return { q: q || [], i: cur };
    const rest = q.slice(0, idx).concat(q.slice(idx + 1));
    if (!rest.length) return { q: [], i: -1 };
    const i = cur === idx ? Math.min(idx, rest.length - 1) : cur > idx ? cur - 1 : cur;
    return { q: rest, i };
  }

  function queuePlayNext(q, cur, idx) {
    if (idx === cur) return { q, i: cur };
    return queueMove(q, cur, idx, cur + 1);
  }

  /* ---------- update check ---------- */

  // "1.9" vs "1.10" must compare per dotted number; string compare ships the
  // nag forever. Returns true only when latest is strictly ahead.
  function isNewerVersion(current, latest) {
    const parse = v => String(v || '').trim().replace(/^v/i, '').split('.').map(Number);
    const a = parse(current), b = parse(latest);
    if (b.some(n => !Number.isFinite(n))) return false;
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const x = Number.isFinite(a[i]) ? a[i] : 0, y = b[i] || 0;
      if (y > x) return true;
      if (y < x) return false;
    }
    return false;
  }

  /* ---------- equalizer ---------- */

  const EQ_BANDS = [60, 230, 910, 3600, 14000];
  const EQ_PRESETS = {
    Flat: [0, 0, 0, 0, 0],
    'Bass boost': [9, 6, 2, 0, 0],
    Vocal: [-2, 1, 4, 4, 1],
    Treble: [0, 0, 2, 6, 9],
    Rock: [5, 3, 0, 3, 5],
  };
  // Stored prefs are untrusted (quota corruption, hand edits): always five
  // finite gains inside the ±12 dB the biquad chain is voiced for.
  function normalizeEqBands(raw) {
    const out = [0, 0, 0, 0, 0];
    if (!Array.isArray(raw)) return out;
    for (let i = 0; i < 5; i++) {
      const v = Number(raw[i]);
      out[i] = Number.isFinite(v) ? Math.min(12, Math.max(-12, v)) : 0;
    }
    return out;
  }

  function formatBytes(n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v <= 0) return '0 B';
    if (v < 1024) return Math.floor(v) + ' B';
    const units = ['KB', 'MB', 'GB', 'TB'];
    let size = v / 1024, i = 0;
    while (size >= 1024 && i < units.length - 1) { size /= 1024; i++; }
    return size.toFixed(1).replace(/\.0$/, '') + ' ' + units[i];
  }
  function mediaPositionMs(cur, dur) {
    const c = Number(cur), d = Number(dur);
    return {
      pos: Number.isFinite(c) && c > 0 ? Math.round(c * 1000) : 0,
      dur: Number.isFinite(d) && d > 0 ? Math.round(d * 1000) : 0,
    };
  }

  return {
    normalizeText, isSameRecording, dedupeSongs, progressRatio,
    artistKey, splitArtists, artistMatches, isArtistSaved, toggleSavedArtist, formatClock,
    parseSleepMinutes, fadeWindowMs, sleepFadeVolume,
    dedupeSections, SLEEP_PRESETS, formatDuration, sleepCountdown, stopsAfterCurrent, DEDUPE_TOLERANCE_S,
    SEED_SHELVES, shelfKey, POD_SEED_SEARCHES, dedupeShows, pickSeededShows, mapPodcastShows, parsePodcastFeed, isSafeFeedUrl, podcastEpisodeSong,
    queueMove, queueRemove, queuePlayNext, isNewerVersion, EQ_BANDS, EQ_PRESETS, normalizeEqBands,
    formatBytes, mediaPositionMs,
  };
});
