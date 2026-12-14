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
        Map<String, String> q = session.getParams();
        try {
            if ("/api/search".equals(path)) return json(search(q.getOrDefault("q", ""), q.getOrDefault("page", "1")));
            if ("/api/suggest".equals(path)) return json(suggest(q.getOrDefault("q", "")));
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
        JSONObject j = new JSONObject(saavnCall("__call=search.getResults&page=" + page + "&n=20&q=" + URLDecoder.decode(query, "UTF-8").replace(" ", "%20")));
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
            for (String k : o.keySet()) {
                Object v = o.opt(k);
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

    private JSONObject home() {
        // homepage endpoint is unreliable; the web UI seeds itself from vibe searches
        return new JSONObject();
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

    private Response stream(IHTTPSession session) {
        Map<String, String> q = session.getParams();
        String enc = q.get("e");
        String target = enc == null ? null : decryptMediaUrl(enc);
        if (target == null) return newFixedLengthResponse(Response.Status.NOT_FOUND, "application/json", "{\"error\":\"unplayable\"}");
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(target).openConnection();
            c.setRequestProperty("Referer", "https://www.jiosaavn.com/");
            String range = session.getHeaders().get("range");
            if (range != null) c.setRequestProperty("Range", range);
            int code = c.getResponseCode();
            InputStream in = code < 400 ? c.getInputStream() : c.getErrorStream();
            Response r = new ChunkedResponse(code == 416 ? 502 : code, "audio/mp4", in);
            r.addHeader("Accept-Ranges", "bytes");
            String cr = c.getHeaderField("Content-Range");
            if (cr != null) r.addHeader("Content-Range", cr);
            String cl = c.getHeaderField("Content-Length");
            if (cl != null) r.addHeader("Content-Length", cl);
            return r;
        } catch (Exception e) {
            return newFixedLengthResponse(Response.Status.INTERNAL_ERROR, "text/plain", "stream failed");
        }
    }

    /** Passes upstream status through (NanoHTTPD's default constructor forces 200). */
    private static class ChunkedResponse extends Response {
        ChunkedResponse(int status, String mime, InputStream in) {
            super();
            setStatus(Response.Status.lookup(status) != null ? Response.Status.lookup(status) : Response.Status.OK);
            setMime(mime);
            sendBody(in);
        }
    }

    /* ---------- static assets ---------- */
    private Response asset(String path) throws Exception {
        String rel = "/".equals(path) || path == null || path.isEmpty() ? "index.html" : path.substring(1);
        if (rel.contains("..")) return newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "not found");
        try {
            InputStream in = assets.open("web/" + rel);
            String mime = rel.endsWith(".html") ? "text/html" : rel.endsWith(".js") ? "text/javascript"
                    : rel.endsWith(".css") ? "text/css" : rel.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream";
            Response r = newFixedLengthResponse(Response.Status.OK, mime, in, in.available());
            r.addHeader("Access-Control-Allow-Origin", "*");
            return r;
        } catch (Exception e) {
            return newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "not found");
        }
    }

    private Response json(JSONObject o) {
        Response r = newFixedLengthResponse(o.toString());
        r.addHeader("Content-Type", "application/json");
        return r;
    }
}
