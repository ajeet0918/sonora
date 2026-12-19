const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve(server.address().port);
    });
  });
}

function close(server) {
  return new Promise(resolve => server.close(resolve));
}

async function freePort() {
  const server = net.createServer();
  const port = await listen(server);
  await close(server);
  return port;
}

async function startMockUpstream(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://upstream');
    requests.push(url);
    handler(url, res);
  });
  const port = await listen(server);
  return {
    requests,
    url: `http://127.0.0.1:${port}/api.php`,
    close: () => close(server),
  };
}

async function startSonora(upstreamUrl, extraEnv) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      SONORA_PORT: String(port),
      SONORA_SAAVN_URL: upstreamUrl,
      ...(extraEnv || {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  const started = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Sonora did not start:\n${output}`)), 5000);
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = output.match(/Sonora on http:\/\/localhost:(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.stderr.on('data', chunk => { output += chunk; });
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Sonora exited with ${code}:\n${output}`));
    });
  });

  const actualPort = await started;
  return {
    url: `http://127.0.0.1:${actualPort}`,
    stop: async () => {
      child.kill('SIGTERM');
      await new Promise(resolve => {
        if (child.exitCode !== null) return resolve();
        child.once('exit', resolve);
      });
    },
  };
}

test('GET /api/artists returns provider artist cards', async t => {
  const upstream = await startMockUpstream((url, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (url.searchParams.get('__call') === 'autocomplete.get') {
      return res.end(JSON.stringify({
        artists: {
          data: [{
            id: 'artist-1',
            title: 'Nusrat Fateh Ali Khan',
            image: 'https://example.test/artist-50x50.jpg',
          }],
        },
      }));
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  });
  const app = await startSonora(upstream.url);
  t.after(async () => {
    await app.stop();
    await upstream.close();
  });

  const response = await fetch(`${app.url}/api/artists?q=Nusrat%20Fateh%20Ali%20Khan`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    artists: [{
      id: 'artist-1',
      name: 'Nusrat Fateh Ali Khan',
      image: 'https://example.test/artist-500x500.jpg',
    }],
  });
});

test('GET /api/artist aggregates matching songs without artist.gettopsongs', async t => {
  const upstream = await startMockUpstream((url, res) => {
    res.setHeader('Content-Type', 'application/json');
    const call = url.searchParams.get('__call');
    if (call === 'autocomplete.get') {
      return res.end(JSON.stringify({
        artists: {
          data: [{
            id: 'artist-1',
            title: 'Nusrat Fateh Ali Khan',
            image: 'https://example.test/artist-50x50.jpg',
          }],
        },
      }));
    }
    if (call === 'search.getResults') {
      const query = url.searchParams.get('q');
      const songs = query.includes('songs')
        ? [{ id: 'song-1' }, { id: 'song-3' }]
        : [{ id: 'song-1' }, { id: 'song-2' }, { id: 'other-song' }, { id: 'fan-song' }];
      return res.end(JSON.stringify({
        results: songs.map(song => ({
          id: song.id,
          title: song.id,
          image: 'https://example.test/song-50x50.jpg',
          more_info: {
            primary_artists: song.id === 'other-song'
              ? 'Another Artist'
              : song.id === 'fan-song'
                ? 'Fan Of Nusrat Fateh Ali Khan'
                : 'Nusrat Fateh Ali Khan',
            album: 'Album',
            duration: '240',
          },
        })),
      }));
    }
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'unsupported call' }));
  });
  const app = await startSonora(upstream.url);
  t.after(async () => {
    await app.stop();
    await upstream.close();
  });

  const response = await fetch(`${app.url}/api/artist?q=Nusrat&name=Nusrat%20Fateh%20Ali%20Khan`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.artist, {
    id: 'artist-1',
    name: 'Nusrat Fateh Ali Khan',
    image: 'https://example.test/artist-500x500.jpg',
  });
  assert.deepEqual(body.songs.map(song => song.id), ['song-1', 'song-2', 'song-3']);
  assert.equal(upstream.requests.some(url => url.searchParams.get('__call') === 'artist.gettopsongs'), false);
  assert.equal(upstream.requests.filter(url => url.searchParams.get('__call') === 'search.getResults').length >= 2, true);
});

test('GET /api/artist reads the provider artistMap payload', async t => {
  const upstream = await startMockUpstream((url, res) => {
    res.setHeader('Content-Type', 'application/json');
    const call = url.searchParams.get('__call');
    if (call === 'autocomplete.get') {
      return res.end(JSON.stringify({
        artists: {
          data: [{
            id: 'artist-1',
            title: 'Nusrat Fateh Ali Khan',
            image: 'https://example.test/artist-50x50.jpg',
          }],
        },
      }));
    }
    if (call === 'search.getResults') {
      return res.end(JSON.stringify({
        results: [{
          id: 'map-song',
          title: 'Ali Da Malang',
          image: 'https://example.test/song-50x50.jpg',
          more_info: {
            artistMap: {
              primary_artists: [{ id: 'artist-1', name: 'Nusrat Fateh Ali Khan' }],
              featured_artists: [],
            },
            album: 'Trending Hits',
            duration: '240',
          },
        }, {
          id: 'featured-song',
          title: 'Maee Ni Maee',
          image: 'https://example.test/song-50x50.jpg',
          more_info: {
            artistMap: {
              primary_artists: [{ id: 'artist-2', name: 'JHayer' }],
              featured_artists: [{ id: 'artist-1', name: 'Nusrat Fateh Ali Khan' }],
            },
            album: 'LoFi',
            duration: '200',
          },
        }, {
          id: 'unrelated-song',
          title: 'Someone Else',
          image: 'https://example.test/song-50x50.jpg',
          more_info: {
            artistMap: {
              primary_artists: [{ id: 'artist-3', name: 'Another Artist' }],
              featured_artists: [],
            },
            album: 'Other',
            duration: '180',
          },
        }],
      }));
    }
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'unsupported call' }));
  });
  const app = await startSonora(upstream.url);
  t.after(async () => {
    await app.stop();
    await upstream.close();
  });

  const response = await fetch(`${app.url}/api/artist?q=Nusrat&name=Nusrat%20Fateh%20Ali%20Khan`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.songs.map(song => song.id), ['map-song', 'featured-song']);
  assert.equal(body.songs[0].artist, 'Nusrat Fateh Ali Khan');
  assert.equal(body.songs[1].artist, 'JHayer');
});

test('GET /api/mix collapses the same recording offered under different ids', async t => {
  const rows = [
    { id: 'eaByD2PC', title: '100 Tola', more_info: { primary_artists: 'Nazz', duration: '181' } },
    { id: 'nDsUFQo9', title: '100 Tola', more_info: { primary_artists: 'Nazz', duration: '181' } },
    { id: 'yXCLyL-9', title: 'Tum Hi Ho (From &quot;Aashiqui 2&quot;)', more_info: { primary_artists: 'Mithoon, Arijit Singh', duration: '261' } },
    { id: 'Bt07_OpM', title: 'Tum Hi Ho (From &quot;Aashiqui 2&quot;)', more_info: { primary_artists: 'Arijit Singh, Mithoon', duration: '261' } },
    { id: 'other-1', title: 'Apna Bana Le', more_info: { primary_artists: 'Arijit Singh', duration: '261' } },
  ];
  const upstream = await startMockUpstream((url, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (url.searchParams.get('__call') === 'search.getResults') {
      return res.end(JSON.stringify({ total: rows.length, results: rows }));
    }
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'unsupported call' }));
  });
  const app = await startSonora(upstream.url);
  t.after(async () => {
    await app.stop();
    await upstream.close();
  });

  const body = await (await fetch(`${app.url}/api/mix?q=top%20hindi%20hits`)).json();
  assert.deepEqual(body.songs.map(song => song.id), ['eaByD2PC', 'yXCLyL-9', 'other-1']);
});

test('GET /api/artist collapses the same recording found through two searches', async t => {
  const upstream = await startMockUpstream((url, res) => {
    res.setHeader('Content-Type', 'application/json');
    const call = url.searchParams.get('__call');
    if (call === 'autocomplete.get') {
      return res.end(JSON.stringify({ artists: { data: [{ id: 'a1', title: 'Arijit Singh', image: 'https://example.test/a-50x50.jpg' }] } }));
    }
    if (call === 'search.getResults') {
      return res.end(JSON.stringify({
        total: 2,
        results: [
          { id: 'first-copy', title: 'Apna Bana Le', more_info: { primary_artists: 'Arijit Singh', duration: '261' } },
          { id: 'second-copy', title: 'Apna Bana Le', more_info: { primary_artists: 'Arijit Singh', duration: '261' } },
        ],
      }));
    }
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'unsupported call' }));
  });
  const app = await startSonora(upstream.url);
  t.after(async () => {
    await app.stop();
    await upstream.close();
  });

  const body = await (await fetch(`${app.url}/api/artist?q=Arijit%20Singh&name=Arijit%20Singh`)).json();
  assert.deepEqual(body.songs.map(song => song.id), ['first-copy']);
});

test('GET /api/mix collapses a copy billed with a subset of the artist lineup', async t => {
  const rows = [
    { id: 'full', title: 'Apna Bana Le', more_info: { primary_artists: 'Amitabh Bhattacharya, Sachin-Jigar, Arijit Singh', duration: '261' } },
    { id: 'partial', title: 'Apna Bana Le', more_info: { primary_artists: 'Sachin-Jigar, Arijit Singh', duration: '261' } },
    { id: 'other', title: 'Channa Mereya', more_info: { primary_artists: 'Arijit Singh', duration: '291' } },
  ];
  const upstream = await startMockUpstream((url, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (url.searchParams.get('__call') === 'search.getResults') {
      return res.end(JSON.stringify({ total: rows.length, results: rows }));
    }
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'unsupported call' }));
  });
  const app = await startSonora(upstream.url);
  t.after(async () => {
    await app.stop();
    await upstream.close();
  });

  const body = await (await fetch(`${app.url}/api/mix?q=bollywood%20romance`)).json();
  assert.deepEqual(body.songs.map(song => song.id), ['full', 'other']);
});

test('GET /api/artist gathers deeper than one page per query', async t => {
  const upstream = await startMockUpstream((url, res) => {
    res.setHeader('Content-Type', 'application/json');
    const call = url.searchParams.get('__call');
    if (call === 'autocomplete.get') {
      return res.end(JSON.stringify({ artists: { data: [{ id: 'a1', title: 'Arijit Singh', image: 'https://example.test/a-50x50.jpg' }] } }));
    }
    if (call === 'search.getResults') {
      const page = url.searchParams.get('page');
      const song = page === '2'
        ? { id: 'deep-cut', title: 'Mohen Mohen', more_info: { primary_artists: 'Arijit Singh', duration: '250' } }
        : { id: 'hit', title: 'Apna Bana Le', more_info: { primary_artists: 'Arijit Singh', duration: '261' } };
      return res.end(JSON.stringify({ total: 1, results: [song] }));
    }
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'unsupported call' }));
  });
  const app = await startSonora(upstream.url);
  t.after(async () => {
    await app.stop();
    await upstream.close();
  });

  const body = await (await fetch(`${app.url}/api/artist?q=Arijit%20Singh&name=Arijit%20Singh`)).json();
  assert.deepEqual(body.songs.map(song => song.id).sort(), ['deep-cut', 'hit']);
});

test('GET /api/mix collapses a copy whose duration drifts by seconds', async t => {
  const rows = [
    { id: 'long-copy', title: "There's Nothing Holdin' Me Back", more_info: { primary_artists: 'Shawn Mendes', duration: '202' } },
    { id: 'short-copy', title: "There's Nothing Holdin' Me Back", more_info: { primary_artists: 'Shawn Mendes', duration: '199' } },
    { id: 'other', title: 'Treat You Better', more_info: { primary_artists: 'Shawn Mendes', duration: '197' } },
  ];
  const upstream = await startMockUpstream((url, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (url.searchParams.get('__call') === 'search.getResults') {
      return res.end(JSON.stringify({ total: rows.length, results: rows }));
    }
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'unsupported call' }));
  });
  const app = await startSonora(upstream.url);
  t.after(async () => {
    await app.stop();
    await upstream.close();
  });

  const body = await (await fetch(`${app.url}/api/mix?q=global%20pop%20hits`)).json();
  assert.deepEqual(body.songs.map(song => song.id), ['long-copy', 'other']);
});

test('podcast routes relay the free directory and the show feed for the shared parser', async () => {
  let seenPath = '';
  const directory = http.createServer((req, res) => {
    seenPath = req.url;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ resultCount: 1, results: [{ collectionId: 7, collectionName: 'Shows', feedUrl: 'http://127.0.0.1:1/f.xml' }] }));
  });
  const dirPort = await listen(directory);
  const body = '<rss><channel><title>Shows</title><item><title>E1</title><enclosure url="http://127.0.0.1:1/e1.mp3" type="audio/mpeg"/></item></channel></rss>';
  const feed = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/rss+xml');
    res.end(body);
  });
  const feedPort = await listen(feed);
  const upstream = await startMockUpstream(() => {});
  const sonora = await startSonora(upstream.url, {
    SONORA_ITUNES_URL: `http://127.0.0.1:${dirPort}`,
    SONORA_FEED_ALLOW_LOOPBACK: '1',
  });

  const shows = await (await fetch(`${sonora.url}/api/podcasts?q=shows`)).json();
  assert.match(seenPath, /media=podcast/, 'podcast search must ask the directory for shows, not songs');
  assert.match(seenPath, /term=shows/);
  assert.equal(shows.results[0].collectionId, 7, 'the shared core maps the payload, the server only relays');

  const xml = await (await fetch(`${sonora.url}/api/podcast?feed=${encodeURIComponent(`http://127.0.0.1:${feedPort}/f.xml`)}`)).text();
  assert.equal(xml, body);

  const refused = await fetch(`${sonora.url}/api/podcast?feed=${encodeURIComponent('http://169.254.169.254/latest/meta-data/')}`);
  assert.equal(refused.status, 400, 'link-local metadata endpoints must not be reachable through the relay');

  await sonora.stop();
  await close(directory);
  await close(feed);
  await upstream.close();
});

