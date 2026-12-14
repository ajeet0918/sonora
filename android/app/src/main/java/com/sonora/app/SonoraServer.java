package com.sonora.app;

import android.content.res.AssetManager;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;

import javax.crypto.Cipher;
import javax.crypto.spec.SecretKeySpec;

import fi.iki.elonen.NanoHTTPD;
import org.json.JSONArray;
import org.json.JSONObject;

/** Mirrors the Node backend: JioSaavn search/suggest/home + DES media URLs + static web assets. */
public class SonoraServer extends NanoHTTPD {
    static final int PORT = 8569;
    private static final String SAAVN = "https://www.jiosaavn.com/api.php";
    private final AssetManager assets;

    SonoraServer(AssetManager assets) {
        super(PORT);
        this.assets = assets;
    }

    @Override
    public Response serve(IHTTPSession session) {
        String path = session.getUri();
        Map<String, String> q = session.getParms();
        try {
            if ("/api/search".equals(path)) return json(search(q.getOrDefault("q", ""), q.getOrDefault("page", "1")));
            if ("/api/mix".equals(path)) return json(mix(q.getOrDefault("q", ""), q.getOrDefault("by", "")));
            if ("/api/suggest".equals(path)) return json(suggest(q.getOrDefault("q", "")));
            if ("/api/lyrics".equals(path)) return json(lyrics(q.getOrDefault("t", ""), q.getOrDefault("a", "")));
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

    private static JSONObject normSong(JSONObject s) {
        try {
            JSONObject mi = s.optJSONObject("more_info");
            if (mi == null) mi = new JSONObject();
            String artist = mi.optString("primary_artists", mi.optString("singers", s.optString("artist", "")));
            if (artist.isEmpty()) {
                String sub = s.optString("subtitle", "");
                artist = sub.split(" - ")[0];
            }
            JSONObject o = new JSONObject();
            o.put("id", s.optString("id"));
            o.put("title", dec(s.optString("title", "")));
            o.put("artist", dec(artist));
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
        JSONObject j = new JSONObject(saavnCall("__call=search.getResults&page=" + page + "&n=40&q=" + URLDecoder.decode(query, "UTF-8").replace(" ", "%20")));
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
        java.util.Set<String> seen = new java.util.HashSet<>();
        for (String one : URLDecoder.decode(queryList, "UTF-8").split("\\|")) {
            if (one.trim().isEmpty()) continue;
            JSONArray songs;
            try { songs = search(one, "1").getJSONArray("songs"); }
            catch (Exception ignored) { continue; }
            for (int i = 0; i < songs.length() && out.length() < 300; i++) {
                JSONObject s = songs.getJSONObject(i);
                String id = s.optString("id");
                if (id.isEmpty() || seen.contains(id)) continue;
                if (!filter.isEmpty() && !s.optString("artist").toLowerCase().contains(filter)) continue;
                seen.add(id);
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

    /** NanoHTTPD's Status enum lacks 206/416, but Response accepts any IStatus. */
    private static class StatusLine implements Response.IStatus {
        private final int code; private final String desc;
        StatusLine(int code, String desc) { this.code = code; this.desc = desc; }
        @Override public String getDescription() { return desc; }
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

    private Response json(JSONObject o) {
        // newFixedLengthResponse(String) would default to text/html; a second
        // Content-Type header makes Chromium reject the fetch outright
        return newFixedLengthResponse(Response.Status.OK, "application/json; charset=utf-8", o.toString());
    }
}
