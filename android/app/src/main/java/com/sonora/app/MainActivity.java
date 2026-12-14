package com.sonora.app;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.view.ViewGroup;
import android.webkit.WebView;

public class MainActivity extends Activity {
    private SonoraServer server;
    private WebView web;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(0xFF07070D);
        getWindow().setNavigationBarColor(0xFF07070D);
        try {
            server = new SonoraServer(getAssets());
            server.start();
        } catch (Exception e) {
            throw new RuntimeException("Sonora server failed to start", e);
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
        Intent i = new Intent(this, PlayerService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i);
        web = PlayerService.ensure(this);
        if (web.getParent() != null) ((ViewGroup) web.getParent()).removeView(web);
        setContentView(web);
    }

    @Override
    public void onBackPressed() {
        // back: close fullscreen player, then walk the in-app view stack, then leave
        web.evaluateJavascript(
                "(function(){var f=document.getElementById('fullscreen');"
                        + "if(f&&f.classList.contains('open')){closeFull();return '1';}"
                        + "if(typeof navStack!=='undefined'&&navStack.length){document.getElementById('back-btn').click();return '2';}"
                        + "return '';})()",
                value -> { if (!"\"1\"".equals(value) && !"\"2\"".equals(value)) finish(); });
    }

    @Override
    protected void onDestroy() {
        // WebView + server live on in PlayerService so music keeps playing
        if (isFinishing() && server != null) {
            new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> {
                if (PlayerService.inst == null && server != null) {
                    server.stop();
                    server = null;
                }
            }, 3000);
        }
        super.onDestroy();
    }
}
