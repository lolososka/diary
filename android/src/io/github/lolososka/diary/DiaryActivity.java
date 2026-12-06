package io.github.lolososka.diary;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONException;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class DiaryActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String START = "https://" + HOST + "/assets/index.html";
    private static final String MMIS = "http://82.194.246.66/Account/Login.aspx";
    private static final String MMIS_RETURN = "io.github.lolososka.diary://mmis/return";
    private static final int PICK_FILE = 1;
    private static final int SAVE_FILE = 2;
    private WebView web;
    private MmisAccount mmisAccount;
    private final ExecutorService mmisWorker = Executors.newSingleThreadExecutor();
    private ValueCallback<Uri[]> chooser;
    private byte[] pendingBackup;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        mmisAccount = new MmisAccount(this);
        int background = Color.rgb(16, 16, 16);
        getWindow().setStatusBarColor(background);
        getWindow().setNavigationBarColor(background);
        web = new WebView(this);
        web.setBackgroundColor(background);
        setContentView(web);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (!HOST.equals(url.getHost())) return null;
                String path = url.getPath();
                if (isLocal(url) && url.getEncodedQuery() == null
                        && MmisAccount.accepts(request.getMethod(), path))
                    return mmisAccount.relay(request.getMethod(), path);
                if ("https".equals(url.getScheme()) && -1 == url.getPort() &&
                    "GET".equals(request.getMethod()) && path != null && path.startsWith("/assets/")) {
                    String file = path.substring("/assets/".length());
                    String mime = mimeType(file);
                    if (mime != null) {
                        try {
                            return new WebResourceResponse(mime, mime.startsWith("text/") ? "UTF-8" : null,
                                getAssets().open(file));
                        } catch (IOException ignored) { }
                    }
                }
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                    Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (isStartPage(url.toString())) return false;
                if (request.isForMainFrame() && request.hasGesture() && isLocal(url)
                        && "/auth/mmis/start".equals(url.getPath())) {
                    startMmisSignIn(url.getQueryParameter("provider"));
                    return true;
                }
                if (request.isForMainFrame() && request.hasGesture() &&
                    !HOST.equals(url.getHost()) &&
                    ("https".equals(url.getScheme()) || MMIS.equals(url.toString()))) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
                    } catch (ActivityNotFoundException error) {
                        toast("Браузер недоступен");
                    }
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                    FileChooserParams params) {
                if (chooser != null) chooser.onReceiveValue(null);
                chooser = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("*/*");
                try {
                    startActivityForResult(intent, PICK_FILE);
                } catch (ActivityNotFoundException error) {
                    chooser.onReceiveValue(null);
                    chooser = null;
                    toast("Проводник недоступен");
                }
                return true;
            }
        });
        web.addJavascriptInterface(new DiaryBridge(), "DiaryAndroid");
        web.loadUrl(START);
    }

    @Override protected void onResume() {
        super.onResume();
        finishMmisSignIn();
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (Intent.ACTION_VIEW.equals(intent.getAction()) && MMIS_RETURN.equals(intent.getDataString()))
            finishMmisSignIn();
    }

    @Override protected void onDestroy() {
        mmisWorker.shutdownNow();
        super.onDestroy();
    }

    private static boolean isLocal(Uri url) {
        return "https".equals(url.getScheme()) && HOST.equals(url.getHost()) && url.getPort() == -1;
    }

    private void startMmisSignIn(String provider) {
        mmisWorker.execute(() -> {
            try {
                Uri url = mmisAccount.prepare(provider);
                runOnUiThread(() -> {
                    if (isFinishing() || isDestroyed() || !isStartPage(web.getUrl())) return;
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
                    } catch (ActivityNotFoundException error) {
                        toast("Браузер недоступен");
                    }
                });
            } catch (IOException | JSONException error) {
                runOnUiThread(() -> toast("Не удалось начать вход через ММИС"));
            }
        });
    }

    private void finishMmisSignIn() {
        mmisWorker.execute(() -> {
            try {
                if (mmisAccount.complete()) runOnUiThread(() -> {
                    if (!isFinishing() && !isDestroyed() && isStartPage(web.getUrl()))
                        web.evaluateJavascript("globalThis.diaryMmisSignedIn?.()", null);
                });
            } catch (IOException | JSONException ignored) {
                // A later return to Diary can retry while the confirmation is still valid.
            }
        });
    }

    private static String mimeType(String file) {
        switch (file) {
            case "index.html": return "text/html";
            case "app.js":
            case "sync.js":
            case "college-groups.js":
            case "grades.js":
            case "grade-report.js":
            case "schedule.js": return "text/javascript";
            case "style.css": return "text/css";
            case "manifest.webmanifest": return "application/manifest+json";
            case "assets/icons.svg":
            case "assets/diary.svg": return "image/svg+xml";
            case "assets/diary-192.png":
            case "assets/diary-512.png": return "image/png";
            case "assets/manrope-cyrillic.woff2":
            case "assets/manrope-latin.woff2": return "font/woff2";
            default: return null;
        }
    }

    private static boolean isStartPage(String url) {
        return url != null && START.equals(url.split("#", 2)[0]);
    }

    public final class DiaryBridge {
        @JavascriptInterface public boolean openMmis() {
            Intent launch = getPackageManager().getLaunchIntentForPackage("mmis.mobile");
            if (launch == null) return false;
            runOnUiThread(() -> {
                if (isFinishing() || !isStartPage(web.getUrl())) return;
                try {
                    startActivity(launch);
                } catch (ActivityNotFoundException error) {
                    toast("Не удалось открыть приложение ММИС");
                }
            });
            return true;
        }

        @JavascriptInterface public void saveBackup(String json) {
            if (json == null || json.length() > 5_000_000) {
                runOnUiThread(() -> toast("Копия слишком большая"));
                return;
            }
            byte[] data = json.getBytes(StandardCharsets.UTF_8);
            runOnUiThread(() -> {
                if (pendingBackup != null || isFinishing() || !isStartPage(web.getUrl())) return;
                if (data.length > 5_000_000) {
                    toast("Копия слишком большая");
                    return;
                }
                pendingBackup = data;
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("application/json")
                    .putExtra(Intent.EXTRA_TITLE, "Diary-backup.json");
                try {
                    startActivityForResult(intent, SAVE_FILE);
                } catch (ActivityNotFoundException error) {
                    pendingBackup = null;
                    toast("Проводник недоступен");
                }
            });
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent result) {
        super.onActivityResult(requestCode, resultCode, result);
        Uri uri = resultCode == RESULT_OK && result != null ? result.getData() : null;
        if (requestCode == PICK_FILE && chooser != null) {
            ValueCallback<Uri[]> callback = chooser;
            chooser = null;
            callback.onReceiveValue(uri != null && "content".equals(uri.getScheme()) ? new Uri[]{uri} : null);
        } else if (requestCode == SAVE_FILE) {
            byte[] backup = pendingBackup;
            pendingBackup = null;
            if (backup == null || uri == null || !"content".equals(uri.getScheme())) return;
            try (OutputStream output = getContentResolver().openOutputStream(uri, "wt")) {
                if (output == null) throw new IOException("Missing output");
                output.write(backup);
            } catch (IOException | SecurityException error) {
                toast("Не удалось сохранить копию");
                return;
            }
            toast("Резервная копия сохранена");
        }
    }

    private void toast(String message) {
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }

    @Override public void onBackPressed() {
        web.evaluateJavascript("globalThis.diaryBack()", result -> {
            if (!"true".equals(result) && !isFinishing()) super.onBackPressed();
        });
    }
}
