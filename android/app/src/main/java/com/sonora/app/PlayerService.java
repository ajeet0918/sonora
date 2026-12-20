package com.sonora.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import org.json.JSONObject;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Hosts the WebView so playback survives the activity, and mirrors it into Android media controls. */
public class PlayerService extends Service {
    static final int NOTIF_ID = 42;
    static WebView web;
    static PlayerService inst;

    private MediaSession session;
    private NotificationManager nm;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private Bitmap art;
    private String artUrl = "";
    private String title = "Sonora", artist = "Find something you love";
    private boolean playing;
    private long posMs = 0, durMs = 0;

    static synchronized WebView ensure(Context ctx) {
        if (web == null) {
            WebView w = new WebView(ctx.getApplicationContext());
            WebSettings s = w.getSettings();
            s.setJavaScriptEnabled(true);
            s.setDomStorageEnabled(true);
            s.setMediaPlaybackRequiresUserGesture(false);
            // Without these the UI inherits the system font scale and renders
            // zoomed-in, and pinch gestures leave the app stuck oversized.
            s.setTextZoom(100);
            s.setUseWideViewPort(true);
            s.setLoadWithOverviewMode(true);
            s.setSupportZoom(false);
            s.setBuiltInZoomControls(false);
            WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
            w.setWebViewClient(new WebViewClient());
            w.addJavascriptInterface(new Bridge(), "Sonora");
            w.loadUrl("http://127.0.0.1:" + SonoraServer.PORT + "/");
            web = w;
        }
        return web;
    }

    static void cmd(String c) { cmd(c, -1); }

    static void cmd(String c, long arg) {
        WebView w = web;
        PlayerService s = inst;
        if (w != null && s != null) {
            String call = arg >= 0 ? "mediaCmd('" + c + "'," + arg + ")" : "mediaCmd('" + c + "')";
            s.ui.post(() -> w.evaluateJavascript("window.mediaCmd&&" + call, null));
        }
    }

    static class Bridge {
        @JavascriptInterface
        public void post(String json) {
            PlayerService s = inst;
            if (s == null) return;
            try {
                JSONObject o = new JSONObject(json);
                String ev = o.optString("ev");
                if ("meta".equals(ev)) {
                    s.title = o.optString("title", "Sonora");
                    s.artist = o.optString("artist", "");
                    String art = o.optString("art", "");
                    long dur = o.optLong("dur", 0);
                    s.durMs = dur;
                    s.posMs = Math.max(0, o.optLong("pos", 0));
                    MediaMetadata.Builder mb = new MediaMetadata.Builder()
                            .putString(MediaMetadata.METADATA_KEY_TITLE, s.title)
                            .putString(MediaMetadata.METADATA_KEY_ARTIST, s.artist)
                            .putLong(MediaMetadata.METADATA_KEY_DURATION, dur);
                    if (s.session != null) s.session.setMetadata(mb.build());
                    if (!art.equals(s.artUrl)) { s.artUrl = art; s.loadArt(art); }
                    s.refresh();
                } else if ("state".equals(ev)) {
                    s.playing = o.optBoolean("playing");
                    s.posMs = Math.max(0, o.optLong("pos", s.posMs));
                    s.durMs = o.optLong("dur", s.durMs);
                    s.refresh();
                } else if ("pos".equals(ev)) {
                    s.posMs = Math.max(0, o.optLong("pos", s.posMs));
                    s.durMs = o.optLong("dur", s.durMs);
                    s.refreshStateOnly();
                } else if ("update".equals(ev)) {
                    s.notifyUpdate(o.optString("title", "Sonora update"),
                            o.optString("body", ""),
                            o.optString("url", "https://github.com/ajeet0918/sonora"));
                }
            } catch (Exception ignored) { }
        }
    }

    private void loadArt(String url) {
        new Thread(() -> {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(5000);
                c.setReadTimeout(8000);
                InputStream in = c.getInputStream();
                Bitmap b = BitmapFactory.decodeStream(in);
                in.close();
                if (b != null) ui.post(() -> { art = b; refresh(); });
            } catch (Exception ignored) { }
        }).start();
    }

    @Override
    public void onCreate() {
        super.onCreate();
        inst = this;
        SonoraServer.ensureStarted(getApplicationContext().getAssets());
        ensure(this);
        nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel("sonora", "Sonora playback", NotificationManager.IMPORTANCE_LOW);
            nm.createNotificationChannel(ch);
        }
        session = new MediaSession(this, "Sonora");
        session.setActive(true);
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { cmd("play"); }
            @Override public void onPause() { cmd("pause"); }
            @Override public void onSkipToNext() { cmd("next"); }
            @Override public void onSkipToPrevious() { cmd("prev"); }
            @Override public void onSeekTo(long pos) {
                posMs = Math.max(0, pos);
                refreshStateOnly();
                cmd("seek", posMs);
            }
        });
        start();
    }

    @Override
    public int onStartCommand(Intent i, int flags, int startId) {
        start();
        return START_STICKY;
    }

    private void start() {
        if (Build.VERSION.SDK_INT >= 29)
            startForeground(NOTIF_ID, base().build(), android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else
            startForeground(NOTIF_ID, base().build());
    }

    private Notification.Builder base() {
        PendingIntent open = PendingIntent.getActivity(this, 0,
                new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        int playIcon = playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play;
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, "sonora") : new Notification.Builder(this);
        b.setContentTitle(title).setContentText(artist)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentIntent(open).setOngoing(true)
                .addAction(0, "Previous", pi(101, "prev"))
                .addAction(playIcon, playing ? "Pause" : "Play", pi(102, "toggle"))
                .addAction(0, "Next", pi(103, "next"));
        if (art != null) b.setLargeIcon(art);
        if (session != null)
            b.setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken())
                    .setShowActionsInCompactView(0, 1, 2));
        return b;
    }

    private PendingIntent pi(int code, String cmd) {
        Intent i = new Intent(this, MediaReceiver.class).setAction(cmd);
        return PendingIntent.getBroadcast(this, code, i, PendingIntent.FLAG_IMMUTABLE);
    }

    private PlaybackState playbackState() {
        return new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                        | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                        | PlaybackState.ACTION_SEEK_TO)
                .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                        Math.max(0, posMs), playing ? 1f : 0f)
                .build();
    }

    private void refreshStateOnly() {
        if (session == null) return;
        session.setPlaybackState(playbackState());
    }

    void refresh() {
        if (session == null) return;
        session.setPlaybackState(playbackState());
        nm.notify(NOTIF_ID, base().build());
    }

    private void notifyUpdate(String ttl, String body, String url) {
        Intent i = new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pi = PendingIntent.getActivity(this, 200, i, PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, "sonora") : new Notification.Builder(this);
        b.setContentTitle(ttl).setContentText(body)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentIntent(pi).setAutoCancel(true);
        try { nm.notify(NOTIF_ID + 1, b.build()); } catch (Exception ignored) { }
    }

    @Override
    public void onDestroy() {
        if (session != null) session.release();
        inst = null;
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent i) { return null; }
}
