package com.novelwriting.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.KeyStore;
import java.security.SecureRandom;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Singleton lifetime follows the application process, never Activity rotation. */
final class DeviceRuntime {
    static final String COOKIE_NAME = "novel_android_session";
    private static String origin;
    private static String token;

    static synchronized String start(Context context) throws Exception {
        if (origin != null) return origin;
        Context app = context.getApplicationContext();
        File web = new File(app.getFilesDir(), "web");
        SharedPreferences assets = app.getSharedPreferences("bundled-web", Context.MODE_PRIVATE);
        long installedAt = app.getPackageManager().getPackageInfo(app.getPackageName(), 0).lastUpdateTime;
        if (assets.getLong("installed-at", -1L) != installedAt || !new File(web, "index.html").isFile()) {
            copyAssets(app, "public", web);
            if (!new File(web, "index.html").isFile()) throw new IllegalStateException("应用界面缺失，请重新构建 APK");
            // Mark only a complete copy. A process killed during an upgrade retries on next launch.
            assets.edit().putLong("installed-at", installedAt).apply();
        }
        if (!Python.isStarted()) Python.start(new AndroidPlatform(app));
        // A retry may reconnect to an already running Python thread.
        if (token == null) token = randomSecret();
        int port = Python.getInstance().getModule("mobile_server").callAttr("start",
                new File(app.getFilesDir(), "workspace").getAbsolutePath(), web.getAbsolutePath(),
                masterSecret(app), token).toInt();
        String pending = "http://127.0.0.1:" + port;
        long deadline = System.nanoTime() + 90_000_000_000L;
        while (System.nanoTime() < deadline) {
            String error = Python.getInstance().getModule("mobile_server").callAttr("get_error").toString();
            if (!error.isEmpty()) throw new IllegalStateException(error);
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(pending + "/api/mobile/health").openConnection();
                connection.setConnectTimeout(1500);
                connection.setReadTimeout(1500);
                connection.setRequestProperty("Cookie", cookie());
                if (connection.getResponseCode() == 200) { origin = pending; return origin; }
            } catch (java.io.IOException ignored) {
                // The server is importing modules and creating the local database.
            } finally { if (connection != null) connection.disconnect(); }
            Thread.sleep(150);
        }
        throw new IllegalStateException("本机写作服务启动超时，请重试");
    }

    static String cookie() { return COOKIE_NAME + "=" + token; }

    private static String randomSecret() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        return Base64.encodeToString(bytes, Base64.NO_WRAP | Base64.URL_SAFE | Base64.NO_PADDING);
    }

    private static String masterSecret(Context context) throws Exception {
        final String alias = "novel-writing-device-master";
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SharedPreferences prefs = context.getSharedPreferences("device-secrets", Context.MODE_PRIVATE);
        String encrypted = prefs.getString("encrypted_master", null);
        if (!store.containsAlias(alias)) {
            // Existing ciphertext with a lost key must not be silently replaced.
            if (encrypted != null) throw new IllegalStateException("设备加密密钥不可用，无法解密已保存的 AI 配置");
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            generator.generateKey();
        }
        SecretKey key = (SecretKey) store.getKey(alias, null);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        if (encrypted != null) {
            byte[] iv = Base64.decode(prefs.getString("master_iv", ""), Base64.NO_WRAP);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
            return new String(cipher.doFinal(Base64.decode(encrypted, Base64.NO_WRAP)), java.nio.charset.StandardCharsets.UTF_8);
        }
        String master = randomSecret();
        cipher.init(Cipher.ENCRYPT_MODE, key);
        byte[] ciphertext = cipher.doFinal(master.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        if (!prefs.edit().putString("encrypted_master", Base64.encodeToString(ciphertext, Base64.NO_WRAP))
                .putString("master_iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP)).commit()) {
            throw new java.io.IOException("无法保存设备加密密钥");
        }
        return master;
    }

    private static void copyAssets(Context context, String source, File target) throws Exception {
        String[] children = context.getAssets().list(source);
        if (children != null && children.length > 0) {
            if (!target.isDirectory() && !target.mkdirs()) throw new java.io.IOException("无法创建界面目录");
            for (String child : children) copyAssets(context, source + "/" + child, new File(target, child));
        } else {
            try (InputStream input = context.getAssets().open(source); FileOutputStream output = new FileOutputStream(target)) {
                byte[] buffer = new byte[32768]; int count;
                while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            }
        }
    }
}
