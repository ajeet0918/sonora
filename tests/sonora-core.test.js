const test = require('node:test');
const assert = require('node:assert/strict');
const {
  dedupeSongs, progressRatio, isSameRecording, parseSleepMinutes, fadeWindowMs, sleepFadeVolume,
  artistKey, splitArtists, artistMatches, isArtistSaved, toggleSavedArtist, formatClock,
  dedupeSections, SLEEP_PRESETS, formatDuration, sleepCountdown, stopsAfterCurrent, DEDUPE_TOLERANCE_S,
  SEED_SHELVES, shelfKey, POD_SEED_SEARCHES, dedupeShows, pickSeededShows, mapPodcastShows, parsePodcastFeed, isSafeFeedUrl, podcastEpisodeSong,
  queueMove, queueRemove, queuePlayNext, isNewerVersion, EQ_BANDS, EQ_PRESETS, normalizeEqBands,
  formatBytes, mediaPositionMs,
} = require('../web/sonora-core.js');

test('splitArtists breaks credits only at whole separator words', () => {
  assert.deepEqual(splitArtists('Aftab Singh'), ['Aftab Singh']);
  assert.deepEqual(splitArtists('Smith feat. Johnson'), ['Smith', 'Johnson']);
  assert.deepEqual(splitArtists('Smith ft Johnson'), ['Smith', 'Johnson']);
  assert.deepEqual(splitArtists('Artist with Strings'), ['Artist', 'Strings']);
  assert.equal(artistMatches('Aftab Singh', 'Aftab Singh'), true);
});

test('dedupeSongs treats different provider ids for the same recording as one song', () => {
  const first = { id: 'abc', title: 'Tum Hi Ho', artist: 'Arijit Singh', duration: 278 };
  const second = { id: 'xyz', title: 'tum hi ho', artist: 'Arijit Singh', duration: 278 };

  assert.deepEqual(dedupeSongs([first, second]).map(song => song.id), ['abc']);
});

test('dedupeSongs ignores the order of artist credits for the same recording', () => {
  const billingA = { id: 'a', title: 'Apna Bana Le', artist: 'Amitabh Bhattacharya, Sachin-Jigar, Arijit Singh', duration: 261 };
  const billingB = { id: 'b', title: 'Apna Bana Le', artist: 'Sachin-Jigar, Arijit Singh, Amitabh Bhattacharya', duration: 261 };
  const differentLineup = { id: 'c', title: 'Apna Bana Le', artist: 'Sachin-Jigar, Arijit Singh, Mitra Kuvar', duration: 261 };

  assert.deepEqual(dedupeSongs([billingA, billingB, differentLineup]).map(song => song.id), ['a', 'c']);
});

test('dedupeSongs keeps live and remix versions separate', () => {
  const studio = { id: 'studio', title: 'Song', artist: 'Artist', duration: 200 };
  const live = { id: 'live', title: 'Song (Live)', artist: 'Artist', duration: 220 };

  assert.deepEqual(dedupeSongs([studio, live]).map(song => song.id), ['studio', 'live']);
});

test('dedupeSongs ignores invalid entries and preserves first occurrence order', () => {
  const first = { id: '1', title: 'One', artist: 'A', duration: 100 };
  const duplicate = { id: '2', title: 'One', artist: 'A', duration: 100 };
  const second = { id: '3', title: 'Two', artist: 'B', duration: 120 };

  assert.deepEqual(dedupeSongs([first, null, duplicate, second]).map(song => song.id), ['1', '3']);
});

test('progressRatio converts a pointer position to a clamped fraction', () => {
  const rect = { left: 100, width: 400 };

  assert.equal(progressRatio(rect, 300), 0.5);
  assert.equal(progressRatio(rect, 50), 0);
  assert.equal(progressRatio(rect, 550), 1);
  assert.equal(progressRatio({ left: 100, width: 0 }, 300), 0);
});

test('artistKey ignores case, punctuation and spacing differences', () => {
  assert.equal(artistKey({ name: 'Arijit Singh' }), artistKey({ name: ' arijit  singh ' }));
  assert.equal(artistKey({ name: 'A.R. Rahman' }), 'a r rahman');
  assert.notEqual(artistKey({ name: 'Arijit Singh' }), artistKey({ name: 'Arijit Sen' }));
});

test('artistMatches accepts an exact artist segment and rejects lookalike names', () => {
  assert.equal(artistMatches('Nusrat Fateh Ali Khan', 'Nusrat Fateh Ali Khan'), true);
  assert.equal(artistMatches('Arijit Singh, Pritam', 'Arijit Singh'), true);
  assert.equal(artistMatches('Arijit Singh feat. Pritam', 'Arijit Singh'), true);
  assert.equal(artistMatches('Fan Of Nusrat Fateh Ali Khan', 'Nusrat Fateh Ali Khan'), false);
  assert.equal(artistMatches('Arijit Sen', 'Arijit Singh'), false);
  assert.equal(artistMatches('', 'Arijit Singh'), false);
});

test('isArtistSaved matches a saved artist regardless of case', () => {
  const saved = [{ id: '1', name: 'Arijit Singh' }];
  assert.equal(isArtistSaved(saved, { name: 'arijit singh' }), true);
  assert.equal(isArtistSaved(saved, { name: 'Nusrat Fateh Ali Khan' }), false);
  assert.equal(isArtistSaved([], { name: 'Arijit Singh' }), false);
});

test('toggleSavedArtist adds an artist once and removes it on the second toggle', () => {
  const artist = { id: '7', name: 'Nusrat Fateh Ali Khan', image: 'art.jpg' };
  const other = { id: '8', name: 'Arijit Singh', image: 'arijit.jpg' };

  const added = toggleSavedArtist([other], artist);
  assert.deepEqual(added.map(a => a.name), ['Nusrat Fateh Ali Khan', 'Arijit Singh']);
  assert.deepEqual(added[0], artist);
  assert.equal(isArtistSaved(added, artist), true);

  const removed = toggleSavedArtist(added, { name: 'nusrat fateh ali khan' });
  assert.deepEqual(removed.map(a => a.name), ['Arijit Singh']);
});

test('formatClock renders a minutes and seconds countdown', () => {
  assert.equal(formatClock(0), '0:00');
  assert.equal(formatClock(90000), '1:30');
  assert.equal(formatClock(3599999), '59:59');
  assert.equal(formatClock(-5000), '0:00');
});

test('dedupeSongs collapses a recording billed with a shorter artist lineup', () => {
  const full = { id: 'full', title: 'Apna Bana Le', artist: 'Amitabh Bhattacharya, Sachin-Jigar, Arijit Singh', duration: 261 };
  const partial = { id: 'partial', title: 'Apna Bana Le', artist: 'Sachin-Jigar, Arijit Singh', duration: 261 };
  const differentSong = { id: 'other', title: 'Apna Bana Le', artist: 'Arijit Singh', duration: 240 };

  assert.deepEqual(dedupeSongs([full, partial, differentSong]).map(song => song.id), ['full', 'other']);
});

test('dedupeSongs keeps different recordings that share a title', () => {
  const long = { id: 'long', title: '100 Bars', artist: 'Farhan Khan', duration: 360 };
  const short = { id: 'short', title: '100 Bars', artist: 'Allows Music', duration: 110 };
  const otherArtistSameLength = { id: 'cover', title: '100 Bars', artist: 'Someone Else', duration: 360 };

  assert.deepEqual(dedupeSongs([long, short, otherArtistSameLength]).map(song => song.id), ['long', 'short', 'cover']);
});

test('dedupeSongs collapses a provider copy of the same recording seconds apart', () => {
  const long = { id: 'long', title: "There's Nothing Holdin' Me Back", artist: 'Shawn Mendes', duration: 202 };
  const short = { id: 'short', title: 'There’s Nothing Holdin’ Me Back', artist: 'Shawn Mendes', duration: 199 };

  assert.deepEqual(dedupeSongs([long, short]).map(song => song.id), ['long']);
});

test('isSameRecording allows seconds of drift only when the credit lineup is identical', () => {
  const full = { title: 'Apna Bana Le', artist: 'Arijit Singh, Sachin-Jigar', duration: 261 };
  const partial = { title: 'Apna Bana Le', artist: 'Arijit Singh', duration: 265 };

  assert.equal(isSameRecording(full, partial), false);
});

test('isSameRecording ignores billing order and a subset of credits', () => {
  const a = { title: 'Tum Hi Ho', artist: 'Mithoon, Arijit Singh', duration: 261 };
  const b = { title: 'Tum Hi Ho', artist: 'Arijit Singh', duration: 261 };
  const live = { title: 'Tum Hi Ho (Live)', artist: 'Arijit Singh', duration: 281 };
  const unrelated = { title: 'Channa Mereya', artist: 'Arijit Singh', duration: 291 };

  assert.equal(isSameRecording(a, b), true);
  assert.equal(isSameRecording(b, a), true);
  assert.equal(isSameRecording(a, live), false);
  assert.equal(isSameRecording(a, unrelated), false);
});

test('parseSleepMinutes accepts any whole minute count typed by the user', () => {
  assert.equal(parseSleepMinutes('22', 600), 22);
  assert.equal(parseSleepMinutes(' 7 ', 600), 7);
  assert.equal(parseSleepMinutes('2.5', 600), 2);
  assert.equal(parseSleepMinutes('', 600), 0);
  assert.equal(parseSleepMinutes('off', 600), 0);
  assert.equal(parseSleepMinutes('-5', 600), 0);
});

test('parseSleepMinutes clamps an absurd duration instead of rejecting it', () => {
  assert.equal(parseSleepMinutes('9999', 600), 600);
});

test('fadeWindowMs fades over a share of short timers and a fixed cap for long ones', () => {
  assert.equal(fadeWindowMs(90 * 60000), 20000);
  assert.equal(fadeWindowMs(60 * 1000), 10000);
  assert.equal(fadeWindowMs(10 * 1000), 1000);
});

test('sleepFadeVolume holds the base volume until the fade window begins', () => {
  const base = 0.8;
  assert.equal(sleepFadeVolume(60000, 20000, base), base);
  assert.equal(sleepFadeVolume(10000, 20000, base) < base, true);
  assert.equal(sleepFadeVolume(0, 20000, base), 0.02);
});


test('dedupeSections collapses repeats inside a shelf and across shelves', () => {
  const shared = { id: 'a', title: 'Tum Hi Ho', artist: 'Arijit Singh', duration: 261 };
  const billed = { id: 'b', title: 'tum hi ho', artist: 'Arijit Singh', duration: 261 };
  const other = { id: 'c', title: 'Channa Mereya', artist: 'Arijit Singh', duration: 291 };
  const sections = [
    { title: 'Top 100 Hindi', songs: [shared, billed, other] },
    { title: 'Party Mix', songs: [billed, { id: 'd', title: 'Gulabi', artist: 'Jazzy', duration: 200 }] },
  ];

  const out = dedupeSections(sections);
  assert.deepEqual(out.map(s => s.title), ['Top 100 Hindi', 'Party Mix']);
  assert.deepEqual(out[0].songs.map(s => s.id), ['a', 'c']);
  assert.deepEqual(out[1].songs.map(s => s.id), ['d']);
});

test('dedupeSections drops a shelf that only held duplicates', () => {
  const one = { id: 'a', title: 'Kesariya', artist: 'Arijit Singh', duration: 268 };
  const again = { id: 'b', title: 'Kesariya', artist: 'Arijit Singh', duration: 268 };

  const out = dedupeSections([{ title: 'A', songs: [one] }, { title: 'B', songs: [again] }]);
  assert.deepEqual(out.map(s => s.title), ['A']);
});

test('SLEEP_PRESETS are single-tap durations covering a nap through a full night', () => {
  assert.deepEqual(SLEEP_PRESETS, [5, 10, 15, 30, 45, 60, 90, 120]);
});

test('formatDuration reads the way a timer control labels durations', () => {
  assert.equal(formatDuration(0), 'Off');
  assert.equal(formatDuration(5), '5 min');
  assert.equal(formatDuration(60), '1 hr');
  assert.equal(formatDuration(120), '2 hrs');
  assert.equal(formatDuration(90), '1 hr 30 min');
});

test('sleepCountdown reports a running duration timer in milliseconds left', () => {
  const now = 1_000_000;
  const st = sleepCountdown({ sleepMode: 'duration', sleepEnd: now + 45000 }, now);

  assert.deepEqual(st, { mode: 'duration', running: true, leftMs: 45000 });
});

test('sleepCountdown treats a stored timer that already expired as off', () => {
  const now = 1_000_000;
  assert.deepEqual(sleepCountdown({ sleepMode: 'duration', sleepEnd: now - 1 }, now),
    { mode: 'off', running: false, leftMs: 0 });
});

test('sleepCountdown keeps a saved preference without a mode working as a duration timer', () => {
  const now = 1_000_000;
  const st = sleepCountdown({ sleepEnd: now + 10000 }, now);
  assert.equal(st.mode, 'duration');
  assert.equal(st.running, true);
  assert.equal(st.leftMs, 10000);
});

test('sleepCountdown marks song and queue modes as running without a countdown', () => {
  assert.deepEqual(sleepCountdown({ sleepMode: 'song' }, 5), { mode: 'song', running: true, leftMs: null });
  assert.deepEqual(sleepCountdown({ sleepMode: 'queue' }, 5), { mode: 'queue', running: true, leftMs: null });
  assert.deepEqual(sleepCountdown({}, 5), { mode: 'off', running: false, leftMs: 0 });
});

test('stopsAfterCurrent ends playback at the song or queue boundary', () => {
  assert.equal(stopsAfterCurrent({ mode: 'song' }, false), true);
  assert.equal(stopsAfterCurrent({ mode: 'song' }, true), true);
  assert.equal(stopsAfterCurrent({ mode: 'queue' }, false), false);
  assert.equal(stopsAfterCurrent({ mode: 'queue' }, true), true);
  assert.equal(stopsAfterCurrent({ mode: 'duration' }, true), false);
  assert.equal(stopsAfterCurrent({ mode: 'off' }, true), false);
});

test('dedupeSongs keeps a saved song the provider left without an artist credit', () => {
  const instrumental = { id: 'inst', title: 'Rain On Tin Roof', duration: 180 };

  assert.deepEqual(dedupeSongs([instrumental]).map(song => song.id), ['inst']);
});

test('dedupeSongs still collapses artist-less copies of the same recording', () => {
  const first = { id: 'a', title: 'Rain On Tin Roof', duration: 180 };
  const again = { id: 'b', title: 'rain  on tin roof', duration: 183 };

  assert.deepEqual(dedupeSongs([first, again]).map(song => song.id), ['a']);
});

test('dedupeSongs does not merge an artist-less title onto a credited recording', () => {
  const credited = { id: 'cred', title: 'Kesariya', artist: 'Arijit Singh', duration: 268 };
  const uncredited = { id: 'plain', title: 'Kesariya', duration: 268 };

  assert.deepEqual(dedupeSongs([credited, uncredited]).map(song => song.id), ['cred', 'plain']);
});

test('DEDUPE_TOLERANCE_S is the one recorded drift window for identical lineups', () => {
  assert.equal(DEDUPE_TOLERANCE_S, 5);
});

/* ---------- home shelves must be expandable, not 12-item previews ---------- */
test('SEED_SHELVES give every home card a title and enough queries to expand it', () => {
  assert.ok(Array.isArray(SEED_SHELVES) && SEED_SHELVES.length >= 6, 'home needs at least 6 shelves');
  const titles = new Set();
  const queries = new Set();
  for (const shelf of SEED_SHELVES) {
    assert.equal(typeof shelf.title, 'string');
    assert.ok(shelf.title.length > 2, 'shelf needs a display title');
    assert.ok(!titles.has(shelf.title), `duplicate shelf title ${shelf.title}`);
    titles.add(shelf.title);
    // The provider returns the same page for page 2 and 3, and one query is
    // heavy with duplicate copies of a few tracks, so a long card has to come
    // from many distinct queries instead.
    assert.ok(Array.isArray(shelf.queries) && shelf.queries.length >= 5,
      `${shelf.title} needs 5+ search queries to build a long list`);
    assert.ok(shelf.queries.every(q => typeof q === 'string' && q.length > 2));
    for (const q of shelf.queries) {
      assert.ok(!queries.has(q), `query "${q}" is used by two shelves and thins both after dedupe`);
      queries.add(q);
    }
  }
});

test('shelfKey gives one shelf title one registry slot across re-renders', () => {
  assert.equal(shelfKey('Trending Hindi'), shelfKey('Trending Hindi'));
  assert.notEqual(shelfKey('Trending Hindi'), shelfKey('Chill Lofi'));
  assert.match(shelfKey('Party Mix'), /^sh/);
  assert.ok(shelfKey('').length > 2, 'an untitled shelf still needs an addressable key');
});

/* ---------- podcasts (iTunes directory + RSS, no key) ---------- */
test('mapPodcastShows turns an iTunes search response into playable show cards', () => {
  const itunes = { resultCount: 2, results: [
    { collectionId: 100, collectionName: 'The Talk', artistName: 'Hosts Inc',
      artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/x/100x100bb.jpg',
      trackCount: 643, feedUrl: 'https://feeds.example.com/talk.xml',
      collectionViewUrl: 'https://podcasts.apple.com/us/podcast/id100' },
    { collectionId: 200, collectionName: 'No Feed', artistName: 'Nobody',
      artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/y/100x100bb.jpg', trackCount: 5 },
  ] };
  const shows = mapPodcastShows(itunes);
  assert.equal(shows.length, 1, 'a show without a feed cannot be played');
  assert.deepEqual(shows[0], {
    id: '100',
    name: 'The Talk',
    author: 'Hosts Inc',
    art: 'https://is1-ssl.mzstatic.com/image/thumb/x/600x600bb.jpg',
    episodes: 643,
    feed: 'https://feeds.example.com/talk.xml',
    page: 'https://podcasts.apple.com/us/podcast/id100',
  });
});

test('mapPodcastShows tolerates a missing or malformed payload', () => {
  assert.deepEqual(mapPodcastShows(null), []);
  assert.deepEqual(mapPodcastShows({ results: 'nope' }), []);
});

test('POD_SEED_SEARCHES fill the podcasts view before the user searches', () => {
  assert.ok(Array.isArray(POD_SEED_SEARCHES) && POD_SEED_SEARCHES.length >= 6,
    'the podcasts landing needs at least 6 seed topics to have cards to show');
  const seen = new Set();
  for (const q of POD_SEED_SEARCHES) {
    assert.equal(typeof q, 'string');
    assert.ok(q.trim().length > 2, `seed topic "${q}" is too short to search`);
    assert.ok(!seen.has(q), `seed topic "${q}" is listed twice and wastes a request`);
    seen.add(q);
  }
});

test('dedupeShows keeps one card per show across seed topics', () => {
  const a = { id: '1', name: 'Talk A', feed: 'https://f.test/a.xml' };
  const aCopy = { id: '1', name: 'Talk A', feed: 'https://f.test/a.xml' };
  const sameFeed = { id: '9', name: 'Talk A', feed: 'https://f.test/a.xml' };
  const b = { id: '2', name: 'Talk B', feed: 'https://f.test/b.xml' };
  assert.deepEqual(dedupeShows([a, aCopy, sameFeed, b]).map(s => s.id), ['1', '2']);
  assert.deepEqual(dedupeShows(null), []);
  assert.deepEqual(dedupeShows([null, { id: '', feed: '' }]), []);
});

test('dedupeShows drops the same billed show listed under two directory ids', () => {
  const rows = [
    { id: '100', name: 'TED Talks Daily', author: 'TED', feed: 'https://f.test/a.xml' },
    { id: '200', name: 'ted talks daily', author: 'Ted', feed: 'https://f.test/b.xml' },
    { id: '300', name: 'TEENS TED TALK', author: 'TED', feed: 'https://f.test/c.xml' },
  ];
  assert.deepEqual(dedupeShows(rows).map(s => s.id), ['100', '300'],
    'a differently named show must survive');
});

test('pickSeededShows spans every topic before taking a second card from one', () => {
  const list = (tag, n) => Array.from({ length: n }, (_, i) => ({ id: tag + i }));
  const picked = pickSeededShows([list('a', 25), list('b', 25), list('c', 1)], 6);
  assert.deepEqual(picked.map(s => s.id), ['a0', 'b0', 'c0', 'a1', 'b1', 'a2']);
  assert.equal(pickSeededShows(null, 5).length, 0);
  assert.deepEqual(pickSeededShows([[], []], 5), []);
  assert.equal(pickSeededShows([list('a', 40)], 0).length, 0);
});

test('pickSeededShows drops a repeat before it consumes a slot', () => {
  const row = { id: '1', name: 'Talk A', author: 'X', feed: 'https://f.test/a.xml' };
  const copy = { id: '2', name: 'talk a', author: 'x', feed: 'https://f.test/b.xml' };
  const other = { id: '3', name: 'Talk B', author: 'Y', feed: 'https://f.test/c.xml' };
  assert.deepEqual(pickSeededShows([[row, other], [copy]], 5).map(s => s.id), ['1', '3']);
});

test('parsePodcastFeed reads episodes out of an RSS feed in publication order', () => {
  const xml = `<?xml version="1.0"?><rss><channel>
    <title>The Talk</title>
    <image url="https://cdn.example.com/art.jpg"/>
    <itunes:image href="https://cdn.example.com/art.jpg"/>
    <item><title>Ep &amp; Two</title>
      <enclosure url="https://cdn.example.com/e2.mp3?sig=1&amp;x=2" type="audio/mpeg" length="78096512"/>
      <pubDate>Tue, 16 Dec 2025 08:00:00 GMT</pubDate>
      <itunes:duration>1:02:30</itunes:duration>
      <description>&lt;p&gt;Hello &lt;b&gt;world&lt;/b&gt;&lt;/p&gt;</description></item>
    <item><title>No Audio</title><pubDate>Mon, 15 Dec 2025 08:00:00 GMT</pubDate></item>
    <item><title>Ep One</title>
      <enclosure url="https://cdn.example.com/e1.mp3" type="audio/mpeg"/>
      <pubDate>Sun, 14 Dec 2025 08:00:00 GMT</pubDate>
      <itunes:duration>254</itunes:duration></item>
  </channel></rss>`;
  const out = parsePodcastFeed(xml, { limit: 50 });
  assert.equal(out.title, 'The Talk');
  assert.equal(out.art, 'https://cdn.example.com/art.jpg');
  assert.deepEqual(out.episodes.map(e => e.title), ['Ep & Two', 'Ep One']);
  assert.equal(out.episodes[0].url, 'https://cdn.example.com/e2.mp3?sig=1&x=2');
  assert.equal(out.episodes[0].duration, 3750, 'hh:mm:ss becomes seconds');
  assert.equal(out.episodes[0].description, 'Hello world');
  assert.equal(out.episodes[1].duration, 254, 'plain seconds pass through');
  assert.equal(out.episodes[0].date, '2025-12-16');
});

test('parsePodcastFeed caps the list and survives an empty feed', () => {
  const item = t => `<item><title>${t}</title><enclosure url="https://cdn.example.com/${t}.mp3" type="audio/mpeg"/></item>`;
  const xml = `<rss><channel>${Array.from({ length: 120 }, (_, i) => item('e' + i)).join('')}</channel></rss>`;
  assert.equal(parsePodcastFeed(xml, { limit: 60 }).episodes.length, 60);
  assert.deepEqual(parsePodcastFeed('', { limit: 60 }), { title: '', art: '', episodes: [] });
});

test('isSafeFeedUrl only lets the server fetch public audio directories', () => {
  assert.equal(isSafeFeedUrl('https://feeds.example.com/show.xml'), true);
  assert.equal(isSafeFeedUrl('http://cdn.example.com/a,b/show.rss'), true);
  assert.equal(isSafeFeedUrl('file:///etc/passwd'), false);
  assert.equal(isSafeFeedUrl('https://localhost:8569/api/home'), false);
  assert.equal(isSafeFeedUrl('http://127.0.0.1:9/x.xml'), false);
  assert.equal(isSafeFeedUrl('https://192.168.1.4/x.xml'), false);
  assert.equal(isSafeFeedUrl('https://100.64.0.1/x.xml'), false);
  assert.equal(isSafeFeedUrl('https://[::1]/x.xml'), false);
  assert.equal(isSafeFeedUrl('not a url'), false);
});

test('podcastEpisodeSong gives the player a track it can stream and seek', () => {
  const ep = { id: 'https://cdn.example.com/e1.mp3', title: 'Ep One', url: 'https://cdn.example.com/e1.mp3',
    duration: 3750, art: 'https://cdn.example.com/art.jpg', show: 'The Talk', date: '2025-12-16' };
  const song = podcastEpisodeSong(ep);
  assert.equal(song.ext, ep.url);
  assert.equal(song.title, 'Ep One');
  assert.equal(song.artist, 'The Talk');
  assert.equal(song.duration, 3750);
  assert.equal(song.id, ep.url, 'the url is the only stable episode id');
});

test('podcastEpisodeSong credits an episode to its show', () => {
  const song = podcastEpisodeSong({ url: 'https://cdn/x/ep.mp3', title: 'Ep Two',
    duration: 1200, show: 'The Talk' });
  assert.equal(song.artist, 'The Talk', 'a plain feed episode is credited to the show, not left blank');
});

test('isSafeFeedUrl keeps the loopback exception out of production defaults', () => {
  assert.equal(isSafeFeedUrl('http://127.0.0.1:9/x.xml'), false);
  assert.equal(isSafeFeedUrl('http://127.0.0.1:9/x.xml', { allowLoopback: true }), true);
});

/* ---------- queue editing ---------- */

test('queueMove drags a later track earlier and keeps the current row selected', () => {
  const r = queueMove(['a', 'b', 'c', 'd'], 0, 3, 1);
  assert.deepEqual(r.q, ['a', 'd', 'b', 'c']);
  assert.equal(r.i, 0);
});

test('queueMove keeps following the current song when it itself moves', () => {
  const r = queueMove(['a', 'b', 'c'], 1, 1, 0);
  assert.deepEqual(r.q, ['b', 'a', 'c']);
  assert.equal(r.i, 0, 'the playback pointer must travel with the song, not land on its old slot');
});

test('queueMove shifts the pointer when other tracks cross it and clamps targets', () => {
  const r = queueMove(['a', 'b', 'c'], 2, 0, 1);
  assert.deepEqual(r.q, ['b', 'a', 'c']);
  assert.equal(r.i, 2);
  assert.deepEqual(queueMove(['a', 'b'], 0, 0, 99).q, ['b', 'a']);
});

test('queueRemove re-points the player after deleting tracks', () => {
  assert.deepEqual(queueRemove(['a', 'b', 'c'], 1, 0), { q: ['b', 'c'], i: 0 });
  assert.deepEqual(queueRemove(['a', 'b', 'c'], 0, 2), { q: ['a', 'b'], i: 0 });
  const mid = queueRemove(['a', 'b', 'c'], 1, 1);
  assert.deepEqual(mid, { q: ['a', 'c'], i: 1 }, 'removing the current song advances to what follows');
  const last = queueRemove(['a', 'b'], 1, 1);
  assert.deepEqual(last, { q: ['a'], i: 0 }, 'removing the last track falls back, never past the end');
  assert.deepEqual(queueRemove(['a'], 0, 0), { q: [], i: -1 });
});

test('queuePlayNext parks a queued track right after the current one', () => {
  const r = queuePlayNext(['a', 'b', 'c', 'd'], 0, 3);
  assert.deepEqual(r.q, ['a', 'd', 'b', 'c']);
  assert.equal(r.i, 0);
});

/* ---------- update check ---------- */

test('isNewerVersion compares dotted numbers, not strings', () => {
  assert.equal(isNewerVersion('1.8', '1.9'), true);
  assert.equal(isNewerVersion('1.9', '1.10'), true);
  assert.equal(isNewerVersion('1.8', '1.8'), false);
  assert.equal(isNewerVersion('2.0', '1.9'), false);
  assert.equal(isNewerVersion('1.8', 'v1.9'), true);
  assert.equal(isNewerVersion('1.8', ''), false);
  assert.equal(isNewerVersion('1.8', 'garbage'), false);
});

/* ---------- equalizer ---------- */

test('EQ presets are five-band gain maps over the declared centres', () => {
  assert.equal(EQ_BANDS.length, 5);
  assert.deepEqual(EQ_BANDS, [60, 230, 910, 3600, 14000]);
  for (const [name, bands] of Object.entries(EQ_PRESETS)) {
    assert.equal(bands.length, 5, `${name} must cover every band`);
    for (const g of bands) assert.ok(g >= -12 && g <= 12, `${name} gain ${g} outside ±12 dB`);
  }
  assert.deepEqual(EQ_PRESETS.Flat, [0, 0, 0, 0, 0]);
});

test('normalizeEqBands sanitises stored gains to five clamped numbers', () => {
  assert.deepEqual(normalizeEqBands(null), [0, 0, 0, 0, 0]);
  assert.deepEqual(normalizeEqBands([3, 'x', 30, -40, 7, 9]), [3, 0, 12, -12, 7]);
  assert.deepEqual(normalizeEqBands('nope'), [0, 0, 0, 0, 0]);
});

/* ---------- offline downloads + media session position ---------- */

test('formatBytes renders compact human sizes across unit boundaries', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(1024 * 1024), '1 MB');
  assert.equal(formatBytes(3.5 * 1024 * 1024), '3.5 MB');
  assert.equal(formatBytes(2 * 1024 ** 3), '2 GB');
  assert.equal(formatBytes(-4), '0 B');
  assert.equal(formatBytes(NaN), '0 B');
});

test('mediaPositionMs clamps and rounds player clocks for the Android media session', () => {
  assert.deepEqual(mediaPositionMs(12.345, 200), { pos: 12345, dur: 200000 });
  assert.deepEqual(mediaPositionMs(-5, NaN), { pos: 0, dur: 0 });
  assert.deepEqual(mediaPositionMs(Infinity, 10), { pos: 0, dur: 10000 });
  assert.deepEqual(mediaPositionMs(1.2345, 0), { pos: 1235, dur: 0 });
});
