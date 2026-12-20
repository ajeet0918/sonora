package com.sonora.app;

import android.content.res.AssetManager;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import javax.crypto.Cipher;
import javax.crypto.spec.SecretKeySpec;

import fi.iki.elonen.NanoHTTPD;
import org.json.JSONArray;
import org.json.JSONObject;

/** Mirrors the Node backend: JioSaavn search/suggest/home + DES media URLs + static web assets. */
public class SonoraServer extends NanoHTTPD {
    static final int PORT = 8569;
    private static final String SAAVN = "https://www.jiosaavn.com/api.php";
    private static final String ITUNES = "https://itunes.apple.com";
    private static SonoraServer shared;
    private final AssetManager assets;

    SonoraServer(AssetManager assets) {
        super(PORT);
        this.assets = assets;
    }

    static synchronized SonoraServer ensureStarted(AssetManager assets) {
        if (shared == null) {
            SonoraServer s = new SonoraServer(assets);
            try {
                s.start();
            } catch (java.io.IOException e) {
                throw new RuntimeException("Sonora server failed to start", e);
            }
            shared = s;
        }
        return shared;
    }

    @Override
    public Response serve(IHTTPSession session) {
        String path = session.getUri();
        Map<String, String> q = session.getParms();
        try {
            if ("/api/search".equals(path)) return json(search(q.getOrDefault("q", ""), q.getOrDefault("page", "1")));
            if ("/api/artists".equals(path)) return json(artists(q.getOrDefault("q", "")));
            if ("/api/artist".equals(path)) return json(artistDetail(q.getOrDefault("q", ""), q.getOrDefault("name", "")));
            if ("/api/mix".equals(path)) return json(mix(q.getOrDefault("q", ""), q.getOrDefault("by", "")));
            if ("/api/suggest".equals(path)) return json(suggest(q.getOrDefault("q", "")));
            if ("/api/lyrics".equals(path)) return json(lyrics(q.getOrDefault("t", ""), q.getOrDefault("a", "")));
            if ("/api/podcasts".equals(path)) return podcasts(q.getOrDefault("q", ""));
            if ("/api/podcast".equals(path)) return podcastFeed(q.getOrDefault("feed", ""));
            if ("/api/home".equals(path)) return json(home());
            if (path != null && path.startsWith("/api/stream/")) return stream(session);
            return asset(path);
        } catch (Exception e) {
            return newFixedLengthResponse(Response.Status.INTERNAL_ERROR, "application/json", "{\"error\":\"" + e.getMessage() + "\"}");
        }
    }

    /* ---------- saavn api ---------- */
    private static String httpGet(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestProperty("Origin", "https://www.jiosaavn.com");
        c.setRequestProperty("Referer", "https://www.jiosaavn.com/");
        c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36");
        InputStream in = c.getResponseCode() < 400 ? c.getInputStream() : c.getErrorStream();
        StringBuilder sb = new StringBuilder();
        BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
        String line;
        while ((line = r.readLine()) != null) sb.append(line);
        r.close();
        return sb.toString();
    }

    private static String saavnCall(String params) throws Exception {
        return httpGet(SAAVN + "?" + params + "&_format=json&_marker=0&api_version=4&ctx=web6dot0");
    }

    private static String dec(String s) {
        if (s == null) return "";
        return s.replace("&quot;", "\"").replace("&amp;", "&")
                .replace("&#039;", "'").replace("&apos;", "'")
                .replace("&lt;", "<").replace("&gt;", ">");
    }

    private static String bigArt(String u) {
        if (u == null) return "";
        return u.replace("-50x50.", "-500x500.").replace("-150x150.", "-500x500.");
    }

    private static List<String> artistMapNames(JSONObject mi, String key) {
        List<String> names = new ArrayList<>();
        if (mi == null) return names;
        JSONObject map = mi.optJSONObject("artistMap");
        if (map == null) return names;
        JSONArray rows = map.optJSONArray(key);
        if (rows == null) return names;
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row == null) continue;
            String name = row.optString("name", "");
            if (!name.isEmpty()) names.add(name);
        }
        return names;
    }

    private static String joinNames(List<String> names) {
        StringBuilder sb = new StringBuilder();
        for (String name : names) {
            if (sb.length() > 0) sb.append(", ");
            sb.append(name);
        }
        return sb.toString();
    }

    private static JSONObject normSong(JSONObject s) {
        try {
            JSONObject mi = s.optJSONObject("more_info");
            if (mi == null) mi = new JSONObject();
            String artist = joinNames(artistMapNames(mi, "primary_artists"));
            if (artist.isEmpty()) {
                JSONArray legacy = mi.optJSONArray("primary_artists");
                if (legacy != null) {
                    List<String> names = new ArrayList<>();
                    for (int i = 0; i < legacy.length(); i++) {
                        JSONObject row = legacy.optJSONObject(i);
                        if (row == null) continue;
                        String name = row.optString("name", "");
                        if (!name.isEmpty()) names.add(name);
                    }
                    artist = joinNames(names);
                }
            }
            if (artist.isEmpty()) {
                artist = mi.optString("primary_artists", mi.optString("singers", s.optString("artist", "")));
            }
            if (artist.isEmpty()) {
                String sub = s.optString("subtitle", "");
                artist = sub.split(" - ")[0];
            }
            JSONObject o = new JSONObject();
            o.put("id", s.optString("id"));
            o.put("title", dec(s.optString("title", "")));
            o.put("artist", dec(artist));
            o.put("featured", dec(joinNames(artistMapNames(mi, "featured_artists"))));
            o.put("album", dec(mi.optString("album", "")));
            o.put("art", bigArt(s.optString("image", "")));
            o.put("duration", Integer.parseInt(mi.optString("duration", "0")));
            o.put("explicit", "1".equals(s.optString("explicit_content", "0")));
            o.put("enc", mi.optString("encrypted_media_url", ""));
            return o;
        } catch (Exception e) {
            return null;
        }
    }

    private JSONObject search(String query, String page) throws Exception {
        return runSearch(URLDecoder.decode(query, "UTF-8").replace(" ", "%20"), page);
    }

    private JSONObject searchEncoded(String query, String page) throws Exception {
        return runSearch(URLEncoder.encode(query, "UTF-8"), page);
    }

    private JSONObject runSearch(String queryParam, String page) throws Exception {
        JSONObject j = new JSONObject(saavnCall("__call=search.getResults&page=" + page + "&n=40&q=" + queryParam));
        JSONArray out = new JSONArray();
        Object res = j.opt("results");
        if (res instanceof JSONArray) {
            JSONArray a = (JSONArray) res;
            for (int i = 0; i < a.length(); i++) {
                JSONObject s = normSong(a.getJSONObject(i));
                if (s != null) out.put(s);
            }
        } else if (res instanceof JSONObject) {
            JSONObject o = (JSONObject) res;
            java.util.Iterator<String> it = o.keys();
            while (it.hasNext()) {
                Object v = o.opt(it.next());
                if (v instanceof JSONObject) {
                    JSONObject s = normSong((JSONObject) v);
                    if (s != null) out.put(s);
                }
            }
        }
        JSONObject r = new JSONObject();
        r.put("total", j.optInt("total", out.length()));
        r.put("songs", out);
        return r;
    }

    /* merge several search queries into one deduped track list (charts, artists) */
    private JSONObject mix(String queryList, String by) throws Exception {
        String filter = by == null ? "" : by.toLowerCase();
        JSONArray out = new JSONArray();
        for (String one : URLDecoder.decode(queryList, "UTF-8").split("\\|")) {
            if (one.trim().isEmpty()) continue;
            JSONArray songs;
            try { songs = search(one, "1").getJSONArray("songs"); }
            catch (Exception ignored) { continue; }
            for (int i = 0; i < songs.length() && out.length() < 300; i++) {
                JSONObject s = songs.getJSONObject(i);
                if (s.optString("id").isEmpty() || alreadyListed(out, s)) continue;
                if (!filter.isEmpty() && !s.optString("artist").toLowerCase().contains(filter)) continue;
                out.put(s);
            }
        }
        JSONObject r = new JSONObject();
        r.put("songs", out);
        return r;
    }

    private JSONObject suggest(String query) throws Exception {
        if (query.isEmpty()) return new JSONObject().put("suggestions", new JSONArray());
        JSONObject j = new JSONObject(saavnCall("__call=autocomplete.get&query=" + java.net.URLEncoder.encode(query, "UTF-8")));
        JSONArray out = new JSONArray();
        String[][] blocks = {{"topquery", "data"}, {"songs", "data"}};
        java.util.Set<String> seen = new java.util.HashSet<>();
        for (String[] b : blocks) {
            JSONObject block = j.optJSONObject(b[0]);
            JSONArray data = block == null ? null : block.optJSONArray(b[1]);
            if (data == null) continue;
            for (int i = 0; i < data.length() && out.length() < 8; i++) {
                String t = dec(data.getJSONObject(i).optString("title", ""));
                if (!t.isEmpty() && seen.add(t)) out.put(t);
            }
        }
        return new JSONObject().put("suggestions", out);
    }

    /* ---------- artist discovery ---------- */
    private static String normalizeText(String value) {
        if (value == null) return "";
        return Normalizer.normalize(value, Normalizer.Form.NFKD)
                .toLowerCase(Locale.ROOT)
                .replace("&", " and ")
                .replaceAll("[^\\p{L}\\p{N}]+", " ")
                .trim();
    }

    private static List<String> splitArtists(String value) {
        List<String> parts = new ArrayList<>();
        if (value == null) return parts;
        for (String part : value.split("(?i)(?:\\s*,\\s*|\\s*&\\s*|\\b(?:feat|ft)\\b\\.?\\s*|\\bwith\\b\\s*)")) {
            String p = part.trim();
            if (!p.isEmpty()) parts.add(p);
        }
        return parts;
    }

    private static boolean artistMatches(String artistValue, String wanted) {
        String target = normalizeText(wanted);
        if (target.isEmpty()) return false;
        for (String part : splitArtists(artistValue)) {
            if (normalizeText(part).equals(target)) return true;
        }
        return false;
    }

    /**
     * The provider repeats one recording under several ids, bills its artists
     * differently per copy and disagrees on length by a few seconds, so id is
     * not a usable identity. Mirrors isSameRecording in web/sonora-core.js,
     * including its windows: DEDUPE_TOLERANCE_S (5) for an identical lineup,
     * SUBSET_TOLERANCE_S (2) when one lineup is contained in the other.
     * A change to either rule must be made in both places.
     */
    private static final int DEDUPE_TOLERANCE_S = 5;
    private static final int SUBSET_TOLERANCE_S = 2;

    private static Set<String> normalizedLineup(JSONObject song) {
        Set<String> names = new HashSet<>();
        for (String part : splitArtists(song.optString("artist", ""))) {
            String n = normalizeText(part);
            if (!n.isEmpty()) names.add(n);
        }
        return names;
    }

    private static boolean isSameRecording(JSONObject a, JSONObject b) {
        if (a == null || b == null) return false;
        String titleA = normalizeText(a.optString("title", ""));
        if (titleA.isEmpty() || !titleA.equals(normalizeText(b.optString("title", "")))) return false;
        int gap = Math.abs(a.optInt("duration", 0) - b.optInt("duration", 0));
        Set<String> namesA = normalizedLineup(a);
        Set<String> namesB = normalizedLineup(b);
        if (namesA.equals(namesB)) return !namesA.isEmpty() && gap <= DEDUPE_TOLERANCE_S;
        if (gap > SUBSET_TOLERANCE_S) return false;
        Set<String> small = namesA.size() <= namesB.size() ? namesA : namesB;
        Set<String> big = namesA.size() <= namesB.size() ? namesB : namesA;
        if (small.isEmpty()) return namesA.size() == namesB.size();
        return big.containsAll(small);
    }

    private static boolean alreadyListed(JSONArray listed, JSONObject song) {
        for (int i = 0; i < listed.length(); i++) {
            if (isSameRecording(listed.optJSONObject(i), song)) return true;
        }
        return false;
    }

    private static void collectArtistCards(JSONArray data, List<JSONObject> cards, Set<String> seen) throws Exception {
        if (data == null) return;
        for (int i = 0; i < data.length(); i++) {
            JSONObject row = data.optJSONObject(i);
            if (row == null) continue;
            String id = row.optString("id", "");
            String name = dec(row.optString("title", row.optString("name", "")));
            if (id.isEmpty() || name.isEmpty() || !seen.add(id)) continue;
            JSONObject card = new JSONObject();
            card.put("id", id);
            card.put("name", name);
            card.put("image", bigArt(row.optString("image", "")));
            cards.add(card);
        }
    }

    private JSONObject artists(String query) throws Exception {
        JSONArray out = new JSONArray();
        if (query == null || query.trim().isEmpty()) return new JSONObject().put("artists", out);

        JSONObject j = new JSONObject(saavnCall("__call=autocomplete.get&query=" + URLEncoder.encode(query, "UTF-8")));
        List<JSONObject> cards = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        JSONObject artistsBlock = j.optJSONObject("artists");
        collectArtistCards(artistsBlock == null ? null : artistsBlock.optJSONArray("data"), cards, seen);
        JSONObject topBlock = j.optJSONObject("topquery");
        JSONArray topData = topBlock == null ? null : topBlock.optJSONArray("data");
        if (topData != null) {
            JSONArray topArtists = new JSONArray();
            for (int i = 0; i < topData.length(); i++) {
                JSONObject row = topData.optJSONObject(i);
                if (row == null) continue;
                String type = row.optString("type", row.optString("entity_type", ""));
                if ("artist".equals(type)) topArtists.put(row);
            }
            collectArtistCards(topArtists, cards, seen);
        }

        String target = normalizeText(query);
        JSONObject best = null;
        String bestSegment = null;
        int bestParts = Integer.MAX_VALUE;
        for (JSONObject card : cards) {
            List<String> parts = splitArtists(card.optString("name", ""));
            for (String part : parts) {
                if (normalizeText(part).equals(target) && parts.size() < bestParts) {
                    best = card;
                    bestSegment = part;
                    bestParts = parts.size();
                }
            }
        }

        JSONArray songs = new JSONArray();
        try { songs = searchEncoded(query, "1").optJSONArray("songs"); } catch (Exception ignored) { }
        JSONObject songMatch = null;
        String songSegment = null;
        for (int i = 0; i < songs.length(); i++) {
            JSONObject song = songs.optJSONObject(i);
            if (song == null) continue;
            for (String part : splitArtists(song.optString("artist", ""))) {
                if (normalizeText(part).equals(target)) {
                    songMatch = song;
                    songSegment = part;
                    break;
                }
            }
            if (songMatch != null) break;
        }

        JSONObject primary = new JSONObject();
        primary.put("id", best == null ? "" : best.optString("id", ""));
        primary.put("name", songSegment != null ? songSegment : (bestSegment != null ? bestSegment : query));
        primary.put("image", best != null ? best.optString("image", "") : (songMatch == null ? "" : songMatch.optString("art", "")));
        out.put(primary);
        for (JSONObject card : cards) {
            if (out.length() >= 6) break;
            if (card == best || normalizeText(card.optString("name", "")).equals(target)) continue;
            out.put(card);
        }
        return new JSONObject().put("artists", out);
    }

    private JSONObject artistDetail(String q, String name) throws Exception {
        String query = name != null && !name.trim().isEmpty() ? name.trim() : (q == null ? "" : q.trim());
        if (query.isEmpty()) {
            JSONObject emptyArtist = new JSONObject();
            emptyArtist.put("id", "");
            emptyArtist.put("name", "");
            emptyArtist.put("image", "");
            return new JSONObject().put("artist", emptyArtist).put("songs", new JSONArray());
        }

        JSONArray cardList = artists(query).optJSONArray("artists");
        JSONObject artist;
        if (cardList != null && cardList.length() > 0) {
            artist = cardList.getJSONObject(0);
        } else {
            artist = new JSONObject();
            artist.put("id", "");
            artist.put("name", query);
            artist.put("image", "");
        }

        Set<String> targets = new LinkedHashSet<>();
        for (String part : splitArtists(artist.optString("name", ""))) targets.add(normalizeText(part));
        if (q != null && !q.trim().isEmpty()) targets.add(normalizeText(q.trim()));
        targets.add(normalizeText(query));

        Set<String> searches = new LinkedHashSet<>();
        searches.add(query);
        searches.add(query + " songs");
        searches.add(query + " hits");
        searches.add(query + " best songs");
        searches.add(query + " popular songs");
        if (q != null && !q.trim().isEmpty()) searches.add(q.trim());

        // Two pages per term: the provider only ranks a fraction of an artist's
        // catalogue on the first page. Fetched in parallel, as in server.js.
        List<String> terms = new ArrayList<>(searches);
        if (terms.size() > 6) terms = terms.subList(0, 6);
        List<java.util.concurrent.Future<JSONArray>> jobs = new ArrayList<>();
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(4);
        try {
            for (final String term : terms) {
                for (final String page : new String[] { "1", "2" }) {
                    jobs.add(pool.submit(() -> searchEncoded(term, page).optJSONArray("songs")));
                }
            }
        } finally {
            pool.shutdown();
        }

        JSONArray songs = new JSONArray();
        for (java.util.concurrent.Future<JSONArray> job : jobs) {
            JSONArray page;
            try { page = job.get(20, java.util.concurrent.TimeUnit.SECONDS); }
            catch (Exception ignored) { continue; }
            if (page == null) continue;
            for (int i = 0; i < page.length(); i++) {
                JSONObject song = page.optJSONObject(i);
                if (song == null) continue;
                if (song.optString("id", "").isEmpty() || alreadyListed(songs, song)) continue;
                boolean matches = false;
                for (String target : targets) {
                    if (artistMatches(song.optString("artist", ""), target)
                            || artistMatches(song.optString("featured", ""), target)) { matches = true; break; }
                }
                if (matches) songs.put(song);
            }
        }
        return new JSONObject().put("artist", artist).put("songs", songs);
    }

    private JSONObject home() throws org.json.JSONException {
        // homepage endpoint is unreliable; the web UI seeds itself from vibe searches
        JSONObject o = new JSONObject();
        o.put("sections", new org.json.JSONArray());
        return o;
    }

    private JSONObject lyrics(String t, String a) {
        // Saavn's lyrics endpoints are dead; lyrics.ovh is free
        String[][] variants = { { t, a }, { cleanTitle(t), cleanTitle(a) } };
        for (String[] v : variants) {
            if (v[0] == null || v[0].isEmpty()) continue;
            try {
                String url = "https://api.lyrics.ovh/v1/" + enc(v[1]) + "/" + enc(v[0]);
                String l = new JSONObject(httpGet(url)).optString("lyrics", "").trim();
                if (!l.isEmpty()) return new JSONObject().put("lyrics", l);
            } catch (Exception ignored) { }
        }
        try { return new JSONObject().put("lyrics", ""); } catch (Exception e) { return null; }
    }

    private static String cleanTitle(String s) {
        if (s == null) return "";
        return s.replaceAll("(?i)\\s*[\\(\\[][^\\)\\]]*(lyric|video|from|theme|remake|version|reprise)[^\\)\\]][\\)\\]]", "")
                .replaceAll("(?i)\\s*[-–]\\s*(original|title).*$", "").trim();
    }

    private static String enc(String s) throws Exception {
        return java.net.URLEncoder.encode(s == null ? "" : s, "UTF-8").replace("+", "%20");
    }

    /* ---------- media ---------- */
    static String decryptMediaUrl(String enc) {
        try {
            Cipher c = Cipher.getInstance("DES/ECB/NoPadding");
            c.init(Cipher.DECRYPT_MODE, new SecretKeySpec("38346591".getBytes(StandardCharsets.US_ASCII), "DES"));
            byte[] out = c.doFinal(android.util.Base64.decode(enc, android.util.Base64.DEFAULT));
            String s = new String(out, StandardCharsets.UTF_8);
            s = s.replaceAll("[\\x01-\\x08]+$", "");
            return s.replaceFirst("_(64|96|160)\\.mp4", "_320.mp4");
        } catch (Exception e) {
            return null;
        }
    }

    private static HttpURLConnection open(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestProperty("Referer", "https://www.jiosaavn.com/");
        return c;
    }

    private Response stream(IHTTPSession session) {
        String enc = session.getParms().get("e");
        String target = enc == null ? null : decryptMediaUrl(enc);
        if (target == null) return newFixedLengthResponse(Response.Status.NOT_FOUND, "application/json", "{\"error\":\"unplayable\"}");
        try {
            long total = -1;
            HttpURLConnection probe = open(target);
            probe.setRequestProperty("Range", "bytes=0-1");
            if (probe.getResponseCode() == 206) {
                String cr = probe.getHeaderField("Content-Range");
                if (cr != null && cr.lastIndexOf('/') > 0) {
                    try { total = Long.parseLong(cr.substring(cr.lastIndexOf('/') + 1).trim()); } catch (NumberFormatException ignored) { }
                }
            }
            probe.disconnect();

            if (total <= 0) { // upstream ignores ranges: relay whole body (chunked)
                HttpURLConnection c = open(target);
                int code = c.getResponseCode();
                Response r = new RelayResponse(code, "OK", "audio/mp4", code < 400 ? c.getInputStream() : c.getErrorStream(), -1);
                r.addHeader("Accept-Ranges", "bytes");
                return r;
            }

            long start = 0, end = total - 1;
            String range = session.getHeaders().get("range");
            if (range != null && range.startsWith("bytes=")) {
                String spec = range.substring(6).split(",")[0].trim();
                int dash = spec.indexOf('-');
                if (dash >= 0) {
                    String a = spec.substring(0, dash), b = spec.substring(dash + 1);
                    if (a.isEmpty() && !b.isEmpty()) {
                        start = Math.max(0, total - Long.parseLong(b));
                    } else {
                        if (!a.isEmpty()) start = Long.parseLong(a);
                        if (!b.isEmpty()) end = Long.parseLong(b);
                    }
                }
            }
            if (start >= total || end >= total) {
                Response r = newFixedLengthResponse(Response.Status.OK, "audio/mp4",
                        new java.io.ByteArrayInputStream(new byte[0]), 0);
                r.setStatus(new StatusLine(416, "Range Not Satisfiable"));
                r.addHeader("Content-Range", "bytes */" + total);
                return r;
            }

            HttpURLConnection c = open(target);
            c.setRequestProperty("Range", "bytes=" + start + "-" + end);
            if (c.getResponseCode() >= 400) {
                c.disconnect();
                return newFixedLengthResponse(Response.Status.INTERNAL_ERROR, "text/plain", "stream failed");
            }
            String cl = c.getHeaderField("Content-Length");
            long len = cl != null ? Long.parseLong(cl) : (end - start + 1);
            Response r = new RelayResponse(206, "Partial Content", "audio/mp4", c.getInputStream(), len);
            r.addHeader("Content-Range", "bytes " + start + "-" + (start + len - 1) + "/" + total);
            r.addHeader("Accept-Ranges", "bytes");
            return r;
        } catch (Exception e) {
            return newFixedLengthResponse(Response.Status.INTERNAL_ERROR, "text/plain", "stream failed");
        }
    }

    /**
     * NanoHTTPD's Status enum lacks 206/416, but Response accepts any IStatus.
     * NanoHTTPD writes the status line as "HTTP/1.1" + getDescription(), never
     * the numeric code, so the description must carry it ("206 Partial
     * Content") or clients see a malformed line and fall back to 200 — which
     * makes an audio element refuse to seek.
     */
    private static class StatusLine implements Response.IStatus {
        private final int code; private final String desc;
        StatusLine(int code, String desc) { this.code = code; this.desc = desc; }
        @Override public String getDescription() { return code + " " + desc; }
        @Override public int getRequestStatus() { return code; }
    }

    private static class RelayResponse extends Response {
        RelayResponse(int code, String desc, String mime, InputStream in, long len) {
            super(new StatusLine(code, desc), mime, in, len);
            if (len < 0) setChunkedTransfer(true);
        }
    }

    /* ---------- static assets ---------- */
    private Response asset(String path) throws Exception {
        String rel = "/".equals(path) || path == null || path.isEmpty() ? "index.html" : path.substring(1);
        if (rel.contains("..")) return newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "not found");
        try {
            InputStream in = assets.open("web/" + rel);
            java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
            byte[] tmp = new byte[16384];
            int n;
            while ((n = in.read(tmp)) > 0) buf.write(tmp, 0, n);
            in.close();
            byte[] body = buf.toByteArray();
            String mime = rel.endsWith(".html") ? "text/html; charset=utf-8" : rel.endsWith(".js") ? "text/javascript; charset=utf-8"
                    : rel.endsWith(".css") ? "text/css; charset=utf-8" : rel.endsWith(".svg") ? "image/svg+xml"
                    : rel.endsWith(".png") ? "image/png" : "application/octet-stream";
            Response r = newFixedLengthResponse(Response.Status.OK, mime, new java.io.ByteArrayInputStream(body), body.length);
            r.addHeader("Access-Control-Allow-Origin", "*");
            return r;
        } catch (Exception e) {
            return newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "not found");
        }
    }

    /* ---------- podcasts: Apple's free directory plus each show's own RSS feed ---------- */
    private Response podcasts(String term) {
        String t = term == null ? "" : term.trim();
        if (t.isEmpty()) return jsonBody("{\"results\":[]}");
        try {
            JSONArray rows = new JSONObject(httpGet(ITUNES + "/search?term=" + URLEncoder.encode(t, "UTF-8")
                    + "&media=podcast&limit=25")).optJSONArray("results");
            return jsonBody("{\"results\":" + (rows == null ? "[]" : rows.toString()) + "}");
        } catch (Exception e) {
            return jsonBody("{\"results\":[],\"error\":\"directory-unavailable\"}");
        }
    }

    // The relay exists because podcast hosts send no CORS headers, and the shared
    // core parses the returned XML on both platforms. The feed url is caller
    // supplied and this device fetches it, so internal hosts are refused first.
    private Response podcastFeed(String feed) {
        if (!isSafeFeedUrl(feed)) {
            return newFixedLengthResponse(Response.Status.BAD_REQUEST, "application/json; charset=utf-8", "{\"error\":\"unsafe-feed\"}");
        }
        try {
            String xml = httpGet(feed);
            if (xml.length() > 4_000_000) xml = xml.substring(0, 4_000_000);
            return newFixedLengthResponse(Response.Status.OK, "application/rss+xml; charset=utf-8", xml);
        } catch (Exception e) {
            Response r = newFixedLengthResponse(Response.Status.INTERNAL_ERROR, "application/json; charset=utf-8", "{\"error\":\"feed-unavailable\"}");
            r.setStatus(new StatusLine(502, "Bad Gateway"));
            return r;
        }
    }

    private Response jsonBody(String body) {
        return newFixedLengthResponse(Response.Status.OK, "application/json; charset=utf-8", body);
    }

    // Mirrors SonoraCore.isSafeFeedUrl minus the suite-only loopback exception;
    // production refuses loopback because the server runs on the phone itself.
    private static boolean isSafeFeedUrl(String url) {
        try {
            URL u = new URL(url.trim());
            String proto = u.getProtocol().toLowerCase(Locale.US);
            if (!"http".equals(proto) && !"https".equals(proto)) return false;
            String host = u.getHost().toLowerCase(Locale.US).replaceAll("^\\[|\\]$", "");
            if (host.isEmpty() || host.contains(":") || host.matches("^\\d+$")) return false;
            if (host.matches("(^|\\.)(localhost|local|internal|intranet|home\\.arpa)$")) return false;
            if ("localhost".equals(host) || "127.0.0.1".equals(host) || "0.0.0.0".equals(host)) return false;
            if (host.matches("^(10\\.|169\\.254\\.|192\\.168\\.|198\\.1[89]\\.|255\\.|240\\.|224\\.|192\\.0\\.0\\.).*")) return false;
            if (host.matches("^172\\.(1[6-9]|2\\d|3[01])\\..*")) return false;
            return !host.matches("^100\\.(6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\..*");
        } catch (Exception e) {
            return false;
        }
    }

    private Response json(JSONObject o) {
        // newFixedLengthResponse(String) would default to text/html; a second
        // Content-Type header makes Chromium reject the fetch outright
        return newFixedLengthResponse(Response.Status.OK, "application/json; charset=utf-8", o.toString());
    }
}
