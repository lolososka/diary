package io.github.lolososka.diary;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.WebResourceResponse;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.format.ResolverStyle;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class MmisAccount {
    private static final String ORIGIN = "http://82.194.246.66";
    private static final String LOGIN = "/api/tokenauth";
    private static final String GRADES = "/api/EducationalActivity/ZachBook?studentID=null";
    private static final String SCHOOL = "Егорьевский АТК";
    private static final String KEY_ALIAS = "diary-mmis-direct";
    private static final int TIMEOUT = 6_000;
    private static final DateTimeFormatter GRADE_DATE =
        DateTimeFormatter.ofPattern("dd.MM.uuuu").withResolverStyle(ResolverStyle.STRICT);
    private final SharedPreferences preferences;
    private volatile Session active;
    private boolean restored;
    private String fingerprint;

    MmisAccount(Context context) {
        preferences = context.getSharedPreferences("mmis-direct", Context.MODE_PRIVATE);
    }

    static final class LoginFailure extends Exception {
        final boolean needsCode;

        LoginFailure(String message, boolean needsCode) {
            super(message);
            this.needsCode = needsCode;
        }
    }

    void signIn(String username, String password, String code) throws Exception {
        if (fingerprint == null) {
            Reply device = request("/api/UserInfo/Devices/RandomIdentity", null, null);
            String id = data(device.body).optString("randomIdentity");
            if (device.status != 200 || !id.matches("[!-~]{1,1024}"))
                throw new IOException("Missing MMIS device identity");
            fingerprint = id;
        }
        JSONObject form = new JSONObject().put("userName", username)
            .put("password", password).put("fingerprint", fingerprint).put("redirect", false);
        if (!code.isEmpty()) form.put("otpCode", code);
        Reply login = request(LOGIN, form, null);
        JSONObject result = data(login.body);
        if (result.optBoolean("require2FA") || login.body.optBoolean("require2FA")) {
            String message = code.isEmpty() ? "Введи код подтверждения ММИС."
                : "Проверь код подтверждения ММИС.";
            throw new LoginFailure(message, true);
        }
        if (login.status == 429)
            throw new LoginFailure("Слишком много попыток. Попробуй позже.", false);
        if (login.status >= 500) throw new IOException("MMIS unavailable");
        String token = result.optString("accessToken");
        if (login.status != 200 || login.body.optInt("state") != 1 || !token.matches("[!-~]{1,8192}"))
            throw new LoginFailure(code.isEmpty() ? "ММИС отклонил вход. Проверь логин и пароль."
                : "ММИС отклонил вход. Проверь пароль и код.", !code.isEmpty());

        Reply profile = request(LOGIN, null, token);
        JSONObject user = data(profile.body).getJSONObject("user");
        long id = user.getLong("userID");
        if (profile.status != 200 || profile.body.optInt("state") != 1 || id >= 0)
            throw new LoginFailure("Эта учётная запись не является аккаунтом студента.", false);
        saveSession(id, token);
    }

    static boolean accepts(String method, String path) {
        return "GET".equals(method) && ("/api/mmis/session".equals(path) || "/api/mmis/grades".equals(path))
            || "POST".equals(method) && "/auth/mmis/logout".equals(path);
    }

    WebResourceResponse relay(String path) {
        try {
            Session session = session();
            switch (path) {
                case "/api/mmis/session":
                    JSONObject info = new JSONObject().put("connected", session != null);
                    if (session != null) {
                        info.put("scope", session.scope).put("name", SCHOOL).put("csv", false)
                            .put("grades", session.token != null).put("expired", session.token == null);
                    }
                    return response(200, info, null);
                case "/auth/mmis/logout":
                    clearSession(session, false);
                    return response(200, new JSONObject(), null);
                case "/api/mmis/grades":
                    if (session == null || session.token == null) return response(401, null, null);
                    Reply grades = request(GRADES, null, session.token);
                    if (grades.status == 401 || grades.status == 403) {
                        clearSession(session, true);
                        return response(401, null, null);
                    }
                    if (grades.status != 200 || grades.body.optInt("state") != 1)
                        return response(502, null, null);
                    JSONObject marks = new JSONObject().put("subjects", subjects(data(grades.body).getJSONArray("zachBook")));
                    return active == session ? response(200, marks, session.scope) : response(401, null, null);
                default:
                    return response(404, null, null);
            }
        } catch (IOException | JSONException | RuntimeException error) {
            return response(502, null, null);
        }
    }

    private static JSONArray subjects(JSONArray rows) throws JSONException {
        if (rows.length() > 2000) throw new JSONException("Too many marks");
        Map<String, JSONArray> bySubject = new LinkedHashMap<>();
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            int mark = row.getInt("markNumber");
            if (mark == 0) continue;
            String subject = field(row, "dis", 160);
            if (subject.isEmpty()) continue;
            JSONArray marks = bySubject.get(subject);
            if (marks == null) {
                if (bySubject.size() == 200) throw new JSONException("Too many disciplines");
                marks = new JSONArray();
                bySubject.put(subject, marks);
            }
            String date = field(row, "date", 10);
            boolean numeric = mark >= 2 && mark <= 5;
            marks.put(new JSONObject()
                .put("value", numeric ? mark : JSONObject.NULL)
                .put("label", numeric ? "" : field(row, "mark", 40))
                .put("date", date.isEmpty() ? JSONObject.NULL : LocalDate.parse(date, GRADE_DATE).toString())
                .put("kind", field(row, "controlForm", 80))
                .put("teacher", field(row, "teacherName", 160)));
        }
        JSONArray result = new JSONArray();
        for (Map.Entry<String, JSONArray> subject : bySubject.entrySet())
            result.put(new JSONObject().put("subject", subject.getKey()).put("marks", subject.getValue()));
        return result;
    }

    private static String field(JSONObject row, String name, int max) {
        String value = row.isNull(name) ? "" : row.optString(name).trim();
        return value.length() > max ? value.substring(0, max) : value;
    }

    private static JSONObject data(JSONObject body) {
        JSONObject data = body.optJSONObject("data");
        return data == null ? new JSONObject() : data;
    }

    private Reply request(String path, JSONObject form, String token) throws IOException, JSONException {
        HttpURLConnection conn = (HttpURLConnection) new URL(ORIGIN + path).openConnection();
        try {
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(TIMEOUT);
            conn.setReadTimeout(TIMEOUT);
            conn.setUseCaches(false);
            conn.setRequestProperty("Accept", "application/json");
            if (fingerprint != null) conn.setRequestProperty("fp", fingerprint);
            if (token != null) conn.setRequestProperty("Authorization", "Bearer " + token);
            if (form != null) {
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                byte[] bytes = form.toString().getBytes(StandardCharsets.UTF_8);
                conn.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream out = conn.getOutputStream()) {
                    out.write(bytes);
                }
            }
            int status = conn.getResponseCode();
            if (status >= 300 && status < 400) throw new IOException("Unexpected redirect");
            String type = conn.getContentType();
            if (type == null || !type.split(";", 2)[0].trim().equalsIgnoreCase("application/json")) {
                if (status >= 400) return new Reply(status, new JSONObject());
                throw new IOException("Expected MMIS JSON");
            }
            InputStream stream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            int limit = GRADES.equals(path) ? 2_000_000 : 65_536;
            try (InputStream input = stream; ByteArrayOutputStream body = new ByteArrayOutputStream()) {
                if (input == null) return new Reply(status, new JSONObject());
                byte[] buffer = new byte[8192];
                for (int count; (count = input.read(buffer)) != -1;) {
                    if (body.size() + count > limit) throw new IOException("MMIS response too large");
                    body.write(buffer, 0, count);
                }
                return new Reply(status, new JSONObject(body.toString("UTF-8")));
            }
        } finally {
            conn.disconnect();
        }
    }

    private synchronized Session session() {
        if (!restored) {
            restored = true;
            String scope = preferences.getString("scope", "");
            if (scope.matches("[a-f0-9]{64}")) {
                String token = null;
                try {
                    String encoded = preferences.getString("token", "");
                    if (!encoded.isEmpty()) token = decrypt(encoded, scope);
                } catch (Exception ignored) {
                    // A missing or invalid device key requires a new sign-in.
                }
                active = new Session(scope, token);
            }
        }
        return active;
    }

    private synchronized void saveSession(long studentId, String token) throws Exception {
        String salt = preferences.getString("scope-salt", UUID.randomUUID().toString());
        byte[] digest = MessageDigest.getInstance("SHA-256")
            .digest((salt + ":eatk:" + studentId).getBytes(StandardCharsets.UTF_8));
        StringBuilder hex = new StringBuilder(64);
        for (byte value : digest) hex.append(Character.forDigit((value & 0xff) >>> 4, 16))
            .append(Character.forDigit(value & 15, 16));
        String scope = hex.toString();
        if (!preferences.edit().putString("scope-salt", salt).putString("scope", scope)
                .putString("token", encrypt(token, scope)).commit())
            throw new IOException("Could not save Diary session");
        active = new Session(scope, token);
        restored = true;
    }

    private synchronized void clearSession(Session previous, boolean keepScope) throws IOException {
        if (active != previous) return;
        SharedPreferences.Editor edit = preferences.edit().remove("token");
        if (!keepScope) edit.remove("scope");
        if (!edit.commit()) throw new IOException("Could not clear Diary session");
        active = keepScope ? new Session(previous.scope, null) : null;
    }

    private static SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey existing = (SecretKey) store.getKey(KEY_ALIAS, null);
        if (existing != null || !create) return existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    private static String encrypt(String token, String scope) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        cipher.updateAAD(scope.getBytes(StandardCharsets.UTF_8));
        byte[] sealed = cipher.doFinal(token.getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + "."
            + Base64.encodeToString(sealed, Base64.NO_WRAP);
    }

    private static String decrypt(String value, String scope) throws Exception {
        String[] parts = value.split("\\.", 2);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128,
            Base64.decode(parts[0], Base64.NO_WRAP)));
        cipher.updateAAD(scope.getBytes(StandardCharsets.UTF_8));
        return new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }

    private static WebResourceResponse response(int status, JSONObject body, String scope) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        if (scope != null) headers.put("X-Diary-Account", scope);
        byte[] bytes = (body == null ? "{}" : body.toString()).getBytes(StandardCharsets.UTF_8);
        return new WebResourceResponse("application/json", "UTF-8", status,
            status == 200 ? "OK" : "Unavailable", headers, new ByteArrayInputStream(bytes));
    }

    private static final class Reply {
        final int status;
        final JSONObject body;

        Reply(int status, JSONObject body) {
            this.status = status;
            this.body = body;
        }
    }

    private static final class Session {
        final String scope;
        final String token;

        Session(String scope, String token) {
            this.scope = scope;
            this.token = token;
        }
    }
}
