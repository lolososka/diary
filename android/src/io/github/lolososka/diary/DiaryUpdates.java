package io.github.lolososka.diary;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

final class DiaryUpdates {
    static final int INSTALL_ACCESS = 3;
    private static final String RELEASE_API = "https://api.github.com/repos/lolososka/diary/releases/latest";
    private static final String DOWNLOAD = "https://github.com/lolososka/diary/releases/download/";
    private static final long MAX_APK = 50L * 1024 * 1024;
    private static final long CHECK_INTERVAL = TimeUnit.HOURS.toMillis(12);
    private static final Pattern VERSION = Pattern.compile("[0-9]{1,6}\\.[0-9]{1,6}\\.[0-9]{1,6}");
    private static final Pattern SHA256 = Pattern.compile("[0-9a-f]{64}");
    private final Activity activity;
    private final SharedPreferences preferences;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private boolean foreground;
    private boolean busy;
    private boolean reportResult;
    private boolean readyToInstall;
    private long nextAutomaticCheck;
    private Release waitingForAccess;
    private AlertDialog prompt;

    DiaryUpdates(Activity activity) {
        this.activity = activity;
        preferences = activity.getSharedPreferences("diary-updates", Activity.MODE_PRIVATE);
    }

    void resume() {
        foreground = true;
        if (readyToInstall) {
            startInstaller();
            return;
        }
        long now = System.currentTimeMillis();
        long age = now - preferences.getLong("last-check", 0);
        if (waitingForAccess == null && now >= nextAutomaticCheck && (age < 0 || age >= CHECK_INTERVAL))
            check(false);
    }

    void pause() {
        foreground = false;
        if (prompt != null) prompt.dismiss();
    }

    void close() {
        pause();
        worker.shutdownNow();
    }

    void check(boolean manual) {
        if (!foreground || activity.isFinishing() || activity.isDestroyed()) return;
        if (busy) {
            reportResult |= manual;
            if (manual) message("Проверяю обновления…");
            return;
        }
        busy = true;
        reportResult = manual;
        worker.execute(() -> {
            Release release = null;
            boolean failed = false;
            try {
                release = latest();
                if (release != null && !isNewer(release.version, installed(0).versionName)) release = null;
            } catch (Exception error) {
                failed = true;
            }
            Release found = release;
            boolean error = failed;
            activity.runOnUiThread(() -> {
                busy = false;
                if (!foreground || activity.isDestroyed() || activity.isFinishing()) return;
                boolean manualResult = reportResult;
                reportResult = false;
                long now = System.currentTimeMillis();
                if (!error) preferences.edit().putLong("last-check", now).apply();
                else nextAutomaticCheck = now + TimeUnit.MINUTES.toMillis(15);
                if (found != null) {
                    if (manualResult || !found.version.equals(preferences.getString("offered-version", "")))
                        offer(found);
                } else if (manualResult) {
                    message(error ? "Не удалось проверить обновления. Попробуй позже."
                        : "Установлена последняя версия Diary.");
                }
            });
        });
    }

    private void offer(Release release) {
        if (prompt != null && prompt.isShowing()) return;
        prompt = new AlertDialog.Builder(activity)
            .setTitle("Доступна Diary " + release.version)
            .setMessage("Скачай обновление и подтверди установку в Android.")
            .setNegativeButton("Позже", null)
            .setPositiveButton("Обновить", (dialog, button) -> installAfterAccess(release))
            .create();
        prompt.setOnDismissListener(dialog -> prompt = null);
        prompt.show();
        preferences.edit().putString("offered-version", release.version).apply();
    }

    private void installAfterAccess(Release release) {
        if (activity.getPackageManager().canRequestPackageInstalls()) {
            downloadAndInstall(release);
            return;
        }
        waitingForAccess = release;
        try {
            Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.fromParts("package", activity.getPackageName(), null));
            activity.startActivityForResult(settings, INSTALL_ACCESS);
        } catch (ActivityNotFoundException | SecurityException error) {
            waitingForAccess = null;
            message("Android не разрешил открыть настройки установки.");
        }
    }

    void accessReturned() {
        Release release = waitingForAccess;
        waitingForAccess = null;
        if (release == null) return;
        if (activity.getPackageManager().canRequestPackageInstalls()) downloadAndInstall(release);
        else message("Разреши Diary устанавливать обновления в настройках Android.");
    }

    private void downloadAndInstall(Release release) {
        if (busy) return;
        busy = true;
        message("Скачиваю Diary " + release.version + "…");
        worker.execute(() -> {
            try {
                download(release);
                activity.runOnUiThread(() -> {
                    busy = false;
                    readyToInstall = true;
                    if (foreground && !activity.isFinishing() && !activity.isDestroyed()) startInstaller();
                });
            } catch (Exception error) {
                activity.runOnUiThread(() -> {
                    busy = false;
                    if (!activity.isDestroyed()) message("Не удалось скачать или проверить обновление.");
                });
            }
        });
    }

    private void startInstaller() {
        readyToInstall = false;
        Uri file = new Uri.Builder().scheme("content")
            .authority(activity.getPackageName() + ".updates").appendPath("Diary.apk").build();
        Intent install = new Intent(Intent.ACTION_INSTALL_PACKAGE).setData(file)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            activity.startActivity(install);
        } catch (ActivityNotFoundException | SecurityException error) {
            message("Android не открыл окно установки обновления.");
        }
    }

    private void message(String text) {
        Toast.makeText(activity, text, Toast.LENGTH_SHORT).show();
    }

    static boolean isNewer(String offered, String installed) {
        if (offered == null || installed == null || !VERSION.matcher(offered).matches()
                || !VERSION.matcher(installed).matches()) return false;
        String[] parts = offered.split("\\.");
        String[] old = installed.split("\\.");
        for (int i = 0; i < parts.length; i++) {
            int compare = Integer.compare(Integer.parseInt(parts[i]), Integer.parseInt(old[i]));
            if (compare != 0) return compare > 0;
        }
        return false;
    }

    private static Release latest() throws Exception {
        HttpURLConnection conn = connection(new URL(RELEASE_API), "application/vnd.github+json");
        try {
            if (conn.getResponseCode() != 200) throw new IOException("GitHub release unavailable");
            JSONObject item;
            try (InputStream source = conn.getInputStream();
                    ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                for (int count; (count = source.read(buffer)) != -1;) {
                    if (bytes.size() + count > 262144) throw new IOException("Release metadata too large");
                    bytes.write(buffer, 0, count);
                }
                item = new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
            }
            String tag = item.getString("tag_name");
            if (item.optBoolean("draft") || item.optBoolean("prerelease") || !tag.startsWith("v")
                    || !VERSION.matcher(tag.substring(1)).matches()) return null;
            JSONArray assets = item.getJSONArray("assets");
            for (int i = 0; i < assets.length(); i++) {
                JSONObject asset = assets.getJSONObject(i);
                if (!"Diary.apk".equals(asset.optString("name"))) continue;
                String url = DOWNLOAD + tag + "/Diary.apk";
                String digest = asset.optString("digest");
                long size = asset.optLong("size");
                if (!url.equals(asset.optString("browser_download_url")) || size <= 0 || size > MAX_APK
                        || !digest.startsWith("sha256:") || !SHA256.matcher(digest.substring(7)).matches())
                    throw new IOException("Release checksum unavailable");
                return new Release(tag.substring(1), url, digest.substring(7), size);
            }
            return null;
        } finally {
            conn.disconnect();
        }
    }

    private void download(Release release) throws Exception {
        File destination = UpdateApkProvider.packageFile(activity);
        File directory = destination.getParentFile();
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Update cache unavailable");
        File temporary = File.createTempFile("update-", ".apk", directory);
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            copyPackage(release, temporary, digest);
            if (!MessageDigest.isEqual(digest.digest(), parseHex(release.digest)))
                throw new IOException("Update checksum mismatch");
            int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
            PackageInfo previous = installed(flags);
            PackageInfo candidate = activity.getPackageManager().getPackageArchiveInfo(temporary.getPath(), flags);
            if (candidate == null || !previous.packageName.equals(candidate.packageName)
                    || !release.version.equals(candidate.versionName) || versionCode(candidate) <= versionCode(previous)
                    || !sameSigners(previous, candidate))
                throw new IOException("APK is not an update to this Diary installation");
            Files.move(temporary.toPath(), destination.toPath(), StandardCopyOption.REPLACE_EXISTING);
        } finally {
            if (temporary.exists()) temporary.delete();
        }
    }

    private static void copyPackage(Release release, File temporary, MessageDigest digest) throws Exception {
        URL url = new URL(release.url);
        for (int redirects = 0; redirects < 5; redirects++) {
            if (!"https".equals(url.getProtocol()) || !Arrays.asList("github.com",
                    "release-assets.githubusercontent.com", "objects.githubusercontent.com").contains(url.getHost())
                    || (url.getPort() != -1 && url.getPort() != 443) || url.getUserInfo() != null)
                throw new IOException("Unexpected APK source");
            HttpURLConnection conn = connection(url, "application/octet-stream");
            try {
                int status = conn.getResponseCode();
                if (status >= 300 && status < 400) {
                    String location = conn.getHeaderField("Location");
                    if (location == null) throw new IOException("Download redirect has no destination");
                    url = new URL(url, location);
                    continue;
                }
                if (status != 200) throw new IOException("APK download unavailable");
                long size = 0;
                try (InputStream input = conn.getInputStream();
                        FileOutputStream output = new FileOutputStream(temporary)) {
                    byte[] buffer = new byte[16384];
                    for (int count; (count = input.read(buffer)) != -1;) {
                        size += count;
                        if (size > release.size) throw new IOException("APK larger than release asset");
                        digest.update(buffer, 0, count);
                        output.write(buffer, 0, count);
                    }
                }
                if (size != release.size) throw new IOException("Incomplete APK");
                return;
            } finally {
                conn.disconnect();
            }
        }
        throw new IOException("Too many download redirects");
    }

    private static HttpURLConnection connection(URL url, String accept) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(8000);
        conn.setReadTimeout(12000);
        conn.setRequestProperty("Accept", accept);
        conn.setRequestProperty("User-Agent", "Diary-Android");
        return conn;
    }

    private PackageInfo installed(int flags) throws PackageManager.NameNotFoundException {
        return activity.getPackageManager().getPackageInfo(activity.getPackageName(), flags);
    }

    private static long versionCode(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    private static Signature[] signers(PackageInfo info) {
        if (Build.VERSION.SDK_INT < 28) return info.signatures;
        return info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners();
    }

    private static boolean sameSigners(PackageInfo installed, PackageInfo update) {
        Signature[] previous = signers(installed);
        Signature[] candidate = signers(update);
        return previous != null && previous.length > 0 && candidate != null
            && new HashSet<>(Arrays.asList(previous)).equals(new HashSet<>(Arrays.asList(candidate)));
    }

    private static byte[] parseHex(String hex) {
        byte[] bytes = new byte[32];
        for (int i = 0; i < bytes.length; i++)
            bytes[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        return bytes;
    }

    private static final class Release {
        final String version, url, digest;
        final long size;

        Release(String version, String url, String digest, long size) {
            this.version = version;
            this.url = url;
            this.digest = digest;
            this.size = size;
        }
    }
}
