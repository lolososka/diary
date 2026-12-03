package io.github.lolososka.diary;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.webkit.WebResourceResponse;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Map;

final class MmisAccount {
    private static final String ORIGIN = "https://diary-mmis.onrender.com";
    private static final String SESSION = "session";
    private static final String PROOF = "proof";
    private static final String PROOF_EXPIRES = "proof-expires";
    private static final int MAX_RESPONSE = 2_500_000;
    private static final long FLOW_DURATION = 7 * 60_000L;
    private static final char[] HEX = "0123456789abcdef".toCharArray();
    private final SharedPreferences secrets;
    private final SecureRandom random = new SecureRandom();

    MmisAccount(Context context) {
        secrets = context.getSharedPreferences("mmis-account", Context.MODE_PRIVATE);
    }

    Uri prepare(String provider) throws IOException, JSONException {
        if (provider == null || !provider.matches("[a-z0-9-]{1,48}"))
            throw new IOException("Unknown provider");
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        String proof = hex(bytes);
        HttpURLConnection request = request("/auth/mmis/apk/prepare?provider=" + provider, "POST", "");
        request.setRequestProperty("X-Diary-Challenge", digest(proof));
        String launch;
        try {
            if (request.getResponseCode() != 200) throw new IOException("Login unavailable");
            launch = key(request, "launch");
        } finally {
            request.disconnect();
        }
        if (!secrets.edit().putString(PROOF, proof)
                .putLong(PROOF_EXPIRES, System.currentTimeMillis() + FLOW_DURATION).commit())
            throw new IOException("Unable to keep login proof");
        return Uri.parse(ORIGIN + "/auth/mmis/apk/start?launch=" + launch);
    }

    boolean complete() throws IOException, JSONException {
        String proof = secrets.getString(PROOF, "");
        if (proof.isEmpty()) return false;
        if (System.currentTimeMillis() >= secrets.getLong(PROOF_EXPIRES, 0L)) {
            secrets.edit().remove(PROOF).remove(PROOF_EXPIRES).apply();
            return false;
        }
        HttpURLConnection request = request("/auth/mmis/apk/redeem", "POST", secrets.getString(SESSION, ""));
        request.setRequestProperty("X-Diary-Verifier", proof);
        try {
            int status = request.getResponseCode();
            if (status == 404) return false;
            if (status != 200) throw new IOException("Login not confirmed");
            String session = key(request, "session");
            return secrets.edit().putString(SESSION, session).remove(PROOF).remove(PROOF_EXPIRES).commit();
        } finally {
            request.disconnect();
        }
    }

    static boolean accepts(String method, String path) {
        if ("GET".equals(method)) {
            return "/api/mmis/session".equals(path) || "/api/mmis/grades".equals(path)
                || "/api/mmis/csv".equals(path);
        }
        return "POST".equals(method) && "/auth/mmis/logout".equals(path);
    }

    WebResourceResponse relay(String method, String path) {
        String session = secrets.getString(SESSION, "");
        HttpURLConnection request = null;
        try {
            request = request(path, method, session);
            int status = request.getResponseCode();
            if (status < 200 || status >= 600 || (status >= 300 && status < 400))
                throw new IOException("Unexpected reply");
            if (status == 204 && "/auth/mmis/logout".equals(path)
                    && session.equals(secrets.getString(SESSION, "")))
                secrets.edit().remove(SESSION).apply();
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-store");
            String owner = request.getHeaderField("X-Diary-Account");
            if (owner != null) headers.put("X-Diary-Account", owner);
            String type = request.getContentType();
            String mime = type == null ? "text/plain" : type.split(";", 2)[0].trim();
            byte[] data = body(status >= 400 ? request.getErrorStream() : request.getInputStream(), MAX_RESPONSE);
            return new WebResourceResponse(mime, "UTF-8", status, "Diary", headers, new ByteArrayInputStream(data));
        } catch (IOException error) {
            return new WebResourceResponse("text/plain", "UTF-8", 503, "Unavailable",
                java.util.Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
        } finally {
            if (request != null) request.disconnect();
        }
    }

    private static HttpURLConnection request(String path, String method, String session) throws IOException {
        HttpURLConnection request = (HttpURLConnection) new URL(ORIGIN + path).openConnection();
        request.setRequestMethod(method);
        request.setConnectTimeout(8_000);
        request.setReadTimeout(12_000);
        request.setUseCaches(false);
        request.setInstanceFollowRedirects(false);
        if (!session.isEmpty()) request.setRequestProperty("Authorization", "Diary " + session);
        return request;
    }

    private static String key(HttpURLConnection request, String field) throws IOException, JSONException {
        String json = new String(body(request.getInputStream(), 4_096), StandardCharsets.UTF_8);
        String value = new JSONObject(json).getString(field);
        if (!value.matches("[a-f0-9]{64}")) throw new IOException("Invalid login reply");
        return value;
    }

    private static byte[] body(InputStream stream, int limit) throws IOException {
        if (stream == null) return new byte[0];
        try (InputStream input = stream; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            for (int count; (count = input.read(buffer)) != -1;) {
                if (output.size() + count > limit) throw new IOException("Reply too large");
                output.write(buffer, 0, count);
            }
            return output.toByteArray();
        }
    }

    private static String digest(String value) {
        try {
            return hex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.US_ASCII)));
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }

    private static String hex(byte[] bytes) {
        char[] result = new char[bytes.length * 2];
        for (int i = 0; i < bytes.length; i++) {
            int value = bytes[i] & 0xff;
            result[2 * i] = HEX[value >>> 4];
            result[2 * i + 1] = HEX[value & 15];
        }
        return new String(result);
    }
}
