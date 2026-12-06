package io.github.lolososka.diary;

import android.app.Activity;
import android.app.AlertDialog;
import android.appwidget.AppWidgetManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputFilter;
import android.text.InputType;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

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
    private static final int PICK_FILE = 1;
    private static final int SAVE_FILE = 2;
    private static final int NOTIFICATIONS = 3;
    private WebView web;
    private MmisAccount mmisAccount;
    private DiaryUpdates updates;
    private AlertDialog mmisDialog;
    private final ExecutorService mmisWorker = Executors.newSingleThreadExecutor();
    private ValueCallback<Uri[]> chooser;
    private byte[] pendingBackup;
    private int insetTop, insetBottom, insetLeft, insetRight;
    private boolean pageReady;
    private String widgetDay;
    private boolean openProfile;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        mmisAccount = new MmisAccount(this);
        updates = new DiaryUpdates(this);
        readWidgetIntent(getIntent());
        GradeNotifier.ensureScheduled(this);
        int background = Color.rgb(16, 16, 16);
        enableGlassSystemBars();
        web = new WebView(this);
        web.setBackgroundColor(background);
        web.setVerticalScrollBarEnabled(false);
        web.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets edges = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                setInsets(edges.top, edges.bottom, edges.left, edges.right);
            } else {
                setInsets(insets.getStableInsetTop(), insets.getStableInsetBottom(),
                    insets.getStableInsetLeft(), insets.getStableInsetRight());
            }
            return insets;
        });
        setContentView(web);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageFinished(WebView view, String url) {
                if (isStartPage(url)) {
                    pageReady = true;
                    applyWebInsets();
                    openWidgetSchedule();
                    openNotifiedProfile();
                }
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if ("http".equals(url.getScheme()))
                    return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
                        Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
                if (!HOST.equals(url.getHost())) return null;
                String path = url.getPath();
                if (isLocal(url) && url.getEncodedQuery() == null
                        && MmisAccount.accepts(request.getMethod(), path))
                    return mmisAccount.relay(path);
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
        web.requestApplyInsets();
    }

    private void enableGlassSystemBars() {
        Window window = getWindow();
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 28) window.setNavigationBarDividerColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 29) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false);
        } else {
            window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
    }

    private void setInsets(int top, int bottom, int left, int right) {
        float density = getResources().getDisplayMetrics().density;
        insetTop = (int) Math.ceil(top / density);
        insetBottom = (int) Math.ceil(bottom / density);
        insetLeft = (int) Math.ceil(left / density);
        insetRight = (int) Math.ceil(right / density);
        applyWebInsets();
    }

    private void applyWebInsets() {
        if (!isStartPage(web.getUrl())) return;
        web.evaluateJavascript("(()=>{const s=document.documentElement.style;"
            + "s.setProperty('--android-top','" + insetTop + "px');"
            + "s.setProperty('--android-bottom','" + insetBottom + "px');"
            + "s.setProperty('--android-left','" + insetLeft + "px');"
            + "s.setProperty('--android-right','" + insetRight + "px');})()", null);
    }

    @Override protected void onResume() {
        super.onResume();
        updates.resume();
        if (web != null && isStartPage(web.getUrl())) {
            web.evaluateJavascript("globalThis.diaryMmisResume?.()", null);
            // The switch may have been changed in the phone's settings meanwhile.
            notificationsChanged();
        }
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (readWidgetIntent(intent)) openWidgetSchedule();
    }

    private boolean readWidgetIntent(Intent intent) {
        if (GradeNotifier.OPEN_PROFILE.equals(intent.getAction())) {
            openProfile = true;
            openNotifiedProfile();
            return false;
        }
        if (!ScheduleWidget.OPEN.equals(intent.getAction())) return false;
        widgetDay = intent.getStringExtra(ScheduleWidget.DAY);
        if (widgetDay == null || !widgetDay.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) widgetDay = "";
        return true;
    }

    private void openWidgetSchedule() {
        if (!pageReady || widgetDay == null || !isStartPage(web.getUrl())) return;
        String argument = JSONObject.quote(widgetDay);
        widgetDay = null;
        web.evaluateJavascript("globalThis.diaryOpenWidgetSchedule?.(" + argument + ")", null);
    }

    private void openNotifiedProfile() {
        if (!pageReady || !openProfile || !isStartPage(web.getUrl())) return;
        openProfile = false;
        web.evaluateJavascript("globalThis.diaryOpenProfile?.()", null);
    }

    private void notificationsChanged() {
        if (!isStartPage(web.getUrl()) || isDestroyed()) return;
        web.evaluateJavascript("globalThis.diaryNotificationsChanged?.("
            + JSONObject.quote(GradeNotifier.state(this)) + ")", null);
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != NOTIFICATIONS) return;
        boolean granted = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        GradeNotifier.setEnabled(this, granted);
        if (!granted && Build.VERSION.SDK_INT >= 33 && !shouldShowRequestPermissionRationale(GradeNotifier.PERMISSION))
            openNotificationSettings();
        notificationsChanged();
    }

    private void openNotificationSettings() {
        try {
            startActivity(new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getPackageName()));
        } catch (ActivityNotFoundException error) {
            toast("Разреши уведомления Diary в настройках телефона");
        }
    }

    @Override protected void onPause() {
        updates.pause();
        super.onPause();
    }

    @Override protected void onDestroy() {
        if (mmisDialog != null) mmisDialog.dismiss();
        updates.close();
        mmisWorker.shutdownNow();
        super.onDestroy();
    }

    private static boolean isLocal(Uri url) {
        return "https".equals(url.getScheme()) && HOST.equals(url.getHost()) && url.getPort() == -1;
    }

    private EditText loginField(String hint, int inputType, String autofillHint, int limit) {
        EditText field = new EditText(this);
        field.setHint(hint);
        field.setInputType(inputType);
        field.setSingleLine(true);
        field.setFilters(new InputFilter[] { new InputFilter.LengthFilter(limit) });
        if (autofillHint != null) field.setAutofillHints(autofillHint);
        field.setSaveEnabled(false);
        return field;
    }

    private void showMmisSignIn() {
        if (isFinishing() || isDestroyed() || !isStartPage(web.getUrl()) || mmisDialog != null) return;
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        int padding = Math.round(24 * getResources().getDisplayMetrics().density);
        form.setPadding(padding, padding / 2, padding, 0);
        TextView status = new TextView(this);
        status.setText("Вход в ММИС ЕАТК. Пароль передаётся по HTTP без шифрования.");
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        EditText username = loginField("Логин", InputType.TYPE_CLASS_TEXT
            | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS, View.AUTOFILL_HINT_USERNAME, 200);
        EditText password = loginField("Пароль", InputType.TYPE_CLASS_TEXT
            | InputType.TYPE_TEXT_VARIATION_PASSWORD, View.AUTOFILL_HINT_PASSWORD, 200);
        EditText code = loginField("Код подтверждения", InputType.TYPE_CLASS_NUMBER, null, 20);
        code.setVisibility(View.GONE);
        form.addView(status);
        form.addView(username);
        form.addView(password);
        form.addView(code);

        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("ММИС ЕАТК")
            .setView(form).setPositiveButton("Войти", null)
            .setNegativeButton("Отмена", null).create();
        dialog.setOnDismissListener(ignored -> {
            password.getText().clear();
            code.getText().clear();
            mmisDialog = null;
        });
        mmisDialog = dialog;
        dialog.show();
        Button submit = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
        Button cancel = dialog.getButton(AlertDialog.BUTTON_NEGATIVE);
        submit.setOnClickListener(v -> {
            String login = username.getText().toString().trim();
            String secret = password.getText().toString();
            String otp = code.getText().toString().trim();
            if (login.isEmpty() || secret.isEmpty()) {
                status.setText("Введи логин и пароль ММИС.");
                return;
            }
            if (code.getVisibility() == View.VISIBLE && otp.isEmpty()) {
                status.setText("Введи код подтверждения ММИС.");
                return;
            }
            password.getText().clear();
            code.getText().clear();
            submit.setEnabled(false);
            cancel.setEnabled(false);
            form.setEnabled(false);
            username.setEnabled(false);
            password.setEnabled(false);
            code.setEnabled(false);
            dialog.setCancelable(false);
            status.setText("Подключаюсь к ММИС…");
            mmisWorker.execute(() -> {
                try {
                    mmisAccount.signIn(login, secret, otp);
                    runOnUiThread(() -> {
                        if (!dialog.isShowing() || isFinishing() || isDestroyed()) return;
                        dialog.dismiss();
                        if (isStartPage(web.getUrl()))
                            web.evaluateJavascript("globalThis.diaryMmisSignedIn?.()", null);
                    });
                } catch (Exception error) {
                    MmisAccount.LoginFailure rejected = error instanceof MmisAccount.LoginFailure
                        ? (MmisAccount.LoginFailure) error : null;
                    runOnUiThread(() -> {
                        if (!dialog.isShowing() || isFinishing() || isDestroyed()) return;
                        status.setText(rejected == null ? "Не удалось подключиться к ММИС. Попробуй ещё раз."
                            : rejected.getMessage() + (rejected.needsCode ? " Введи пароль ещё раз." : ""));
                        boolean needsCode = rejected != null && rejected.needsCode
                            || code.getVisibility() == View.VISIBLE;
                        code.setVisibility(needsCode ? View.VISIBLE : View.GONE);
                        submit.setEnabled(true);
                        cancel.setEnabled(true);
                        form.setEnabled(true);
                        username.setEnabled(true);
                        password.setEnabled(true);
                        code.setEnabled(true);
                        dialog.setCancelable(true);
                        password.requestFocus();
                    });
                }
            });
        });
    }

    private static String mimeType(String file) {
        switch (file) {
            case "index.html": return "text/html";
            case "app.js":
            case "college-groups.js":
            case "sync.js":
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
        @JavascriptInterface public void saveWidgetSchedule(String scope, String data) {
            runOnUiThread(() -> {
                if (!isDestroyed() && isStartPage(web.getUrl())) ScheduleWidget.save(DiaryActivity.this, scope, data);
            });
        }

        @JavascriptInterface public void pinScheduleWidget() {
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed() || !isStartPage(web.getUrl())) return;
                AppWidgetManager manager = AppWidgetManager.getInstance(DiaryActivity.this);
                if (!manager.isRequestPinAppWidgetSupported() ||
                        !manager.requestPinAppWidget(ScheduleWidget.component(DiaryActivity.this), null, null))
                    toast("Удерживай главный экран → Виджеты → Расписание Diary");
            });
        }

        @JavascriptInterface public boolean copyText(String text) {
            if (text == null || text.length() > 20_000) return false;
            ClipboardManager clipboard = getSystemService(ClipboardManager.class);
            if (clipboard == null) return false;
            runOnUiThread(() -> clipboard.setPrimaryClip(ClipData.newPlainText("Расписание", text)));
            return true;
        }

        @JavascriptInterface public void shareText(String text) {
            if (text == null || text.length() > 20_000) return;
            runOnUiThread(() -> {
                if (isFinishing() || !isStartPage(web.getUrl())) return;
                Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
                try {
                    startActivity(Intent.createChooser(send, "Отправить расписание"));
                } catch (ActivityNotFoundException error) {
                    toast("Некуда отправить");
                }
            });
        }

        @JavascriptInterface public String notificationState() {
            return GradeNotifier.state(DiaryActivity.this);
        }

        @JavascriptInterface public void setNotifications(boolean enabled) {
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed() || !isStartPage(web.getUrl())) return;
                if (!enabled) {
                    GradeNotifier.setEnabled(DiaryActivity.this, false);
                    notificationsChanged();
                    return;
                }
                if (Build.VERSION.SDK_INT >= 33
                        && checkSelfPermission(GradeNotifier.PERMISSION) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[] { GradeNotifier.PERMISSION }, NOTIFICATIONS);
                    return;
                }
                GradeNotifier.setEnabled(DiaryActivity.this, true);
                if (!"on".equals(GradeNotifier.state(DiaryActivity.this))) openNotificationSettings();
                notificationsChanged();
            });
        }

        @JavascriptInterface public void checkForUpdates() {
            runOnUiThread(() -> {
                if (isStartPage(web.getUrl()) && !isDestroyed() && !isFinishing()) updates.check(true);
            });
        }

        @JavascriptInterface public void setLightSystemBars(boolean light) {
            runOnUiThread(() -> {
                if (!isStartPage(web.getUrl()) || isDestroyed()) return;
                Window window = getWindow();
                if (Build.VERSION.SDK_INT >= 30) {
                    WindowInsetsController controller = window.getInsetsController();
                    int flags = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    if (controller != null) controller.setSystemBarsAppearance(light ? flags : 0, flags);
                } else {
                    View decor = window.getDecorView();
                    int flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                    int current = decor.getSystemUiVisibility();
                    decor.setSystemUiVisibility(light ? current | flags : current & ~flags);
                }
            });
        }

        @JavascriptInterface public void signInMmis() {
            runOnUiThread(() -> showMmisSignIn());
        }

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
        if (requestCode == DiaryUpdates.INSTALL_ACCESS) {
            updates.accessReturned();
            return;
        }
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
