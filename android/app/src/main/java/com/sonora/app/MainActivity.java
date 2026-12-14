package com.sonora.app;

import android.app.Activity;
import android.os.Bundle;
import android.webkit.WebView;
import android.webkit.WebViewClient;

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
        web = new WebView(this);
        WebView.setWebContentsDebuggingEnabled(true);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient());
        web.loadUrl("http://127.0.0.1:" + SonoraServer.PORT + "/");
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
        if (server != null) server.stop();
        super.onDestroy();
    }
}
