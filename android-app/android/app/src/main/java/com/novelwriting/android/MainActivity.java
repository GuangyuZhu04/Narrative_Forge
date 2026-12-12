package com.novelwriting.android;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private static final int PICK_FILE = 100, SAVE_FILE = 101;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private FrameLayout root;
    private WebView web;
    private String origin;
    private ValueCallback<Uri[]> fileCallback;
    private SaveRequest pendingSave;
    private boolean destroyed;
    private SpeechInputController speech;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        speech = new SpeechInputController(this, this::speechEvent,
                () -> !destroyed && web != null && isLocal(web.getUrl()));
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(245, 242, 236));
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets bars = insets.getInsets(android.view.WindowInsets.Type.systemBars());
                android.graphics.Insets keyboard = insets.getInsets(android.view.WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, keyboard.bottom));
                return android.view.WindowInsets.CONSUMED;
            });
        }
        startRuntime();
    }

    private void startRuntime() {
        android.content.pm.PackageInfo webViewPackage = WebView.getCurrentWebViewPackage();
        try {
            int version = webViewPackage == null ? 0 : Integer.parseInt(webViewPackage.versionName.split("\\.")[0]);
            if (version < 111) {
                showStartupError(new IllegalStateException("请先更新 Android System WebView 或 Google Chrome 至 111 或更高版本，再点击重试。"));
                return;
            }
        } catch (NumberFormatException error) {
            showStartupError(new IllegalStateException("无法确认系统 WebView 版本，请更新 Android System WebView 后重试。"));
            return;
        }
        root.removeAllViews();
        TextView loading = new TextView(this);
        loading.setText("文脉工坊\n正在打开设备上的写作空间…\n首次启动需要片刻");
        loading.setTextSize(20);
        loading.setTextColor(Color.rgb(58, 74, 62));
        loading.setGravity(android.view.Gravity.CENTER);
        root.addView(loading, new FrameLayout.LayoutParams(-1, -1));
        io.execute(() -> {
            try {
                String address = DeviceRuntime.start(this);
                runOnUiThread(() -> { if (!destroyed) { origin = address; openWorkspace(); } });
            } catch (Exception error) {
                android.util.Log.e("NovelRuntime", "Local startup failed", error);
                runOnUiThread(() -> { if (!destroyed) showStartupError(error); });
            }
        });
    }

    private void showStartupError(Exception error) {
        root.removeAllViews();
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(android.view.Gravity.CENTER);
        box.setPadding(32, 32, 32, 32);
        TextView message = new TextView(this);
        message.setText(getString(R.string.startup_failed, error.getMessage()));
        message.setTextIsSelectable(true);
        box.addView(message);
        Button retry = new Button(this);
        retry.setText("重试");
        retry.setOnClickListener(v -> startRuntime());
        box.addView(retry);
        root.addView(box, new FrameLayout.LayoutParams(-1, -1));
    }

    @SuppressWarnings("SetJavaScriptEnabled")
    private void openWorkspace() {
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(245, 242, 236));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        // System photo and document pickers return content:// URIs for selected files.
        // Main-frame content navigation is still denied by WebViewClient below.
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setTextZoom(100);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, false);
        web.addJavascriptInterface(new Bridge(), "AndroidBridge");
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                speech.cancel();
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (isLocal(uri.toString()) && "/".equals(uri.getPath())) return false;
                if (request.isForMainFrame() && "https".equals(uri.getScheme())) external(uri.toString());
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                // Remote subframes never receive the privileged JavaScript bridge.
                if (request.isForMainFrame() && (!isLocal(request.getUrl().toString())
                        || !"/".equals(request.getUrl().getPath()))) {
                    return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
                }
                return null;
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (isLocal(url)) installDownloadHandler();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                finishFilePicker(null);
                fileCallback = callback;
                if (!openFilePicker(params.getAcceptTypes(), params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE)) {
                    finishFilePicker(null);
                    toast("没有可用的图片或文件选择器");
                }
                return true;
            }
        });
        web.setDownloadListener((url, userAgent, disposition, mime, length) -> {
            if (url.startsWith("blob:")) {
                web.evaluateJavascript("window.__nativeSaveBlob(" + JSONObject.quote(url) + ", '写作导出')", null);
            } else if (isLocal(url)) {
                beginSave(new SaveRequest(URLUtil.guessFileName(url, disposition, mime), mime, null, url));
            }
        });
        cookies.setCookie(origin, DeviceRuntime.cookie() + "; Path=/; HttpOnly; SameSite=Strict", accepted -> {
            if (destroyed) return;
            cookies.flush();
            root.removeAllViews();
            root.addView(web, new FrameLayout.LayoutParams(-1, -1));
            web.loadUrl(origin + "/");
        });
    }

    private boolean openFilePicker(String[] acceptTypes, boolean multiple) {
        boolean imagesOnly = acceptsOnlyImages(acceptTypes);
        if (imagesOnly) {
            if (Build.VERSION.SDK_INT >= 33) {
                Intent photos = new Intent(MediaStore.ACTION_PICK_IMAGES).setType("image/*");
                if (multiple) photos.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, MediaStore.getPickImagesMaxLimit());
                if (launchFilePicker(photos)) return true;
            }
            // Older Android versions (or devices without Photo Picker) can offer their gallery.
            // Only the selected image is shared; no broad storage/media permission is needed.
            Intent gallery = new Intent(Intent.ACTION_GET_CONTENT).setType("image/*");
            gallery.addCategory(Intent.CATEGORY_OPENABLE);
            gallery.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
            if (launchFilePicker(gallery)) return true;
        }
        // Keep TXT/EPUB/backup imports in Documents, also available as a final image fallback.
        Intent documents = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
        documents.setType(imagesOnly ? "image/*" : "*/*");
        if (!imagesOnly && acceptTypes != null && acceptTypes.length > 0
                && acceptTypes[0] != null && acceptTypes[0].contains("/")) {
            documents.putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes);
        }
        documents.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
        return launchFilePicker(documents);
    }

    private static boolean acceptsOnlyImages(String[] acceptTypes) {
        if (acceptTypes == null) return false;
        boolean hasImageType = false;
        for (String entry : acceptTypes) {
            if (entry == null) continue;
            // WebView may supply either separate MIME types or a comma-separated accept value.
            for (String item : entry.split(",")) {
                String type = item.trim().toLowerCase(java.util.Locale.ROOT);
                if (type.isEmpty()) continue;
                if (!type.startsWith("image/") && !type.matches("\\.(jpe?g|png|webp|gif)")) return false;
                hasImageType = true;
            }
        }
        return hasImageType;
    }

    private boolean launchFilePicker(Intent intent) {
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivityForResult(intent, PICK_FILE);
            return true;
        } catch (ActivityNotFoundException | SecurityException error) {
            return false;
        }
    }

    private void finishFilePicker(Uri[] selected) {
        ValueCallback<Uri[]> callback = fileCallback;
        fileCallback = null;
        if (callback != null) callback.onReceiveValue(selected);
    }

    private void installDownloadHandler() {
        web.evaluateJavascript("(() => { if(window.__nativeSaveBlob) return; "
                + "window.__nativeSaveBlob=async(url,name)=>{try{const b=await(await fetch(url)).blob();"
                + "if(b.size>33554432) throw new Error('文件超过 32 MB，请使用文件下载入口');"
                + "const r=new FileReader();r.onload=()=>AndroidBridge.saveBase64(name,b.type||'application/octet-stream',String(r.result).split(',')[1]);"
                + "r.readAsDataURL(b);}catch(e){window.dispatchEvent(new CustomEvent('native-save-result',{detail:{success:false,message:e.message}}));}};"
                + "document.addEventListener('click',e=>{const a=e.target.closest?.('a');if(a?.href.startsWith('blob:')){"
                + "e.preventDefault();window.__nativeSaveBlob(a.href,a.download||'写作导出');}},true); })()", null);
    }

    private boolean isLocal(String url) {
        return origin != null && url != null && (url.equals(origin) || url.startsWith(origin + "/"));
    }

    private void external(String address) {
        if (address == null) return;
        Uri uri = Uri.parse(address);
        if (!"https".equals(uri.getScheme()) || uri.getHost() == null) return;
        try { startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)); }
        catch (ActivityNotFoundException e) { toast("没有可用的浏览器"); }
    }

    private void beginSave(SaveRequest request) {
        if (destroyed) return;
        if (pendingSave != null) { toast("请先完成当前文件的保存"); return; }
        pendingSave = request;
        Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
        save.setType(request.mime == null || request.mime.trim().isEmpty() ? "application/octet-stream" : request.mime);
        save.putExtra(Intent.EXTRA_TITLE, request.name.replaceAll("[\\\\/:*?\"<>|]", "_").substring(0, Math.min(180, request.name.length())));
        try { startActivityForResult(save, SAVE_FILE); }
        catch (ActivityNotFoundException e) { pendingSave = null; saveResult(false, "没有可用的文件保存器"); }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == PICK_FILE && fileCallback != null) {
            Uri[] selected = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    selected = new Uri[data.getClipData().getItemCount()];
                    for (int i = 0; i < selected.length; i++) selected[i] = data.getClipData().getItemAt(i).getUri();
                } else if (data.getData() != null) selected = new Uri[]{data.getData()};
            }
            finishFilePicker(selected);
        }
        if (requestCode == SAVE_FILE && pendingSave != null) {
            SaveRequest request = pendingSave; pendingSave = null;
            if (resultCode != RESULT_OK || data == null || data.getData() == null) { saveResult(false, "已取消保存"); return; }
            Uri destination = data.getData();
            io.execute(() -> writeDocument(destination, request));
        }
    }

    private void writeDocument(Uri destination, SaveRequest request) {
        HttpURLConnection connection = null;
        try {
            if (request.bytes == null) {
                if (!isLocal(request.url)) throw new java.io.IOException("下载地址不属于本机写作空间");
                connection = (HttpURLConnection) new URL(request.url).openConnection();
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(15000); connection.setReadTimeout(request.postBody == null ? 120000 : 600000);
                connection.setRequestProperty("Cookie", DeviceRuntime.cookie());
                if (request.postBody != null) {
                    connection.setRequestMethod("POST");
                    connection.setDoOutput(true);
                    connection.setRequestProperty("Content-Type", "application/json");
                    byte[] body = request.postBody.getBytes(StandardCharsets.UTF_8);
                    connection.setFixedLengthStreamingMode(body.length);
                    try (OutputStream payload = connection.getOutputStream()) { payload.write(body); }
                }
                if (connection.getResponseCode() != 200) throw new java.io.IOException("下载失败：" + connection.getResponseCode());
            }
            try (InputStream input = request.bytes != null ? new ByteArrayInputStream(request.bytes) : connection.getInputStream();
                 OutputStream output = getContentResolver().openOutputStream(destination, "wt")) {
                if (output == null) throw new java.io.IOException("无法写入所选位置");
                byte[] buffer = new byte[65536]; int count;
                while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            }
            runOnUiThread(() -> saveResult(true, "已保存 " + request.name));
        } catch (Exception error) {
            runOnUiThread(() -> saveResult(false, "保存失败：" + error.getMessage()));
        } finally { if (connection != null) connection.disconnect(); }
    }

    private void saveResult(boolean success, String message) {
        if (destroyed) return;
        toast(message);
        if (web != null) web.evaluateJavascript("window.dispatchEvent(new CustomEvent('native-save-result',{detail:{success:"
                + success + ",message:" + JSONObject.quote(message) + "}}))", null);
    }

    private void toast(String message) { Toast.makeText(this, message, Toast.LENGTH_LONG).show(); }

    private void speechEvent(String id, String type, String text, String error) {
        if (destroyed || web == null || !isLocal(web.getUrl())) return;
        web.evaluateJavascript("window.dispatchEvent(new CustomEvent('native-speech-result',{detail:{sessionId:"
                + JSONObject.quote(id) + ",type:" + JSONObject.quote(type) + ",text:" + JSONObject.quote(text)
                + ",error:" + JSONObject.quote(error) + "}}))", null);
    }

    @Override protected void onResume() {
        super.onResume();
        if (speech != null) speech.onResume();
    }

    @Override protected void onPause() {
        if (speech != null) speech.onPause();
        super.onPause();
    }

    @Override protected void onStop() {
        if (speech != null) speech.onStop();
        super.onStop();
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (speech != null && speech.onPermissionResult(requestCode, grantResults)) return;
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }

    @Override public void onBackPressed() {
        if (speech != null && speech.cancel()) return;
        if (web == null) { super.onBackPressed(); return; }
        web.evaluateJavascript("Boolean(window.__nwaBack && window.__nwaBack())", handled -> {
            if (!"true".equals(handled)) moveTaskToBack(true);
        });
    }

    @Override protected void onDestroy() {
        destroyed = true;
        if (speech != null) speech.destroy();
        finishFilePicker(null);
        pendingSave = null;
        if (web != null) {
            web.stopLoading();
            web.removeJavascriptInterface("AndroidBridge");
            web.setWebChromeClient(null);
            web.setWebViewClient(null);
            root.removeView(web);
            web.destroy();
            web = null;
        }
        // The destroyed bridge can no longer signal that its final request ended.
        stopService(new Intent(this, WritingService.class));
        io.shutdown();
        super.onDestroy();
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        // Notification taps reuse this WebView and its in-flight request counts.
    }

    private final class Bridge {
        @JavascriptInterface public boolean isAndroid() { return true; }
        @JavascriptInterface public void speechStart(String id, String language) {
            runOnUiThread(() -> {
                if (destroyed || web == null || !isLocal(web.getUrl())) return;
                android.view.inputmethod.InputMethodManager keyboard =
                        (android.view.inputmethod.InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
                if (keyboard != null) keyboard.hideSoftInputFromWindow(web.getWindowToken(), 0);
                speech.start(id, language);
            });
        }
        @JavascriptInterface public void speechStop(String id) { runOnUiThread(() -> { if (!destroyed) speech.stop(id); }); }
        @JavascriptInterface public void speechAbort(String id) { runOnUiThread(() -> { if (!destroyed) speech.abort(id); }); }
        @JavascriptInterface public String storageGet(String key) {
            return getSharedPreferences("web-storage", MODE_PRIVATE).getString(key, null);
        }
        @JavascriptInterface public void storageSet(String key, String value) {
            if (!getSharedPreferences("web-storage", MODE_PRIVATE).edit().putString(key, value).commit()) {
                throw new IllegalStateException("本机存储空间不足，草稿尚未保存");
            }
        }
        @JavascriptInterface public void storageRemove(String key) {
            if (!getSharedPreferences("web-storage", MODE_PRIVATE).edit().remove(key).commit()) {
                throw new IllegalStateException("本机存储操作失败，原有草稿尚未移除");
            }
        }
        @JavascriptInterface public String storageKeys() {
            return new org.json.JSONArray(getSharedPreferences("web-storage", MODE_PRIVATE).getAll().keySet()).toString();
        }
        @JavascriptInterface public void downloadUrl(String url, String name, String mime) {
            if (url == null) return;
            String address = url.startsWith("/") ? origin + url : url;
            if (!isLocal(address)) { runOnUiThread(() -> saveResult(false, "仅支持本机文件下载")); return; }
            runOnUiThread(() -> beginSave(new SaveRequest(name == null || name.trim().isEmpty() ? "写作导出" : name, mime, null, address)));
        }
        @JavascriptInterface public void saveBase64(String name, String mime, String encoded) {
            if (encoded == null || encoded.length() > 45_000_000) { runOnUiThread(() -> saveResult(false, "文件超过 32 MB")); return; }
            try {
                byte[] bytes = android.util.Base64.decode(encoded, android.util.Base64.DEFAULT);
                runOnUiThread(() -> beginSave(new SaveRequest(name == null || name.trim().isEmpty() ? "写作导出" : name, mime, bytes, null)));
            } catch (Exception e) { runOnUiThread(() -> saveResult(false, "文件数据无效")); }
        }
        @JavascriptInterface public void saveProjectArchive(String projectId, String name, String body) {
            if (projectId == null || !projectId.matches("[a-zA-Z0-9_-]+") || name == null || body == null) {
                runOnUiThread(() -> saveResult(false, "项目备份信息无效"));
                return;
            }
            String url = origin + "/api/v1/projects/" + projectId + "/export";
            runOnUiThread(() -> beginSave(new SaveRequest(name, "application/vnd.narrative-forge.project", null, url, body)));
        }
        @JavascriptInterface public void openExternal(String url) { runOnUiThread(() -> external(url)); }
        @JavascriptInterface public void setKeepAlive(boolean active) {
            runOnUiThread(() -> {
                if (destroyed) return;
                Intent service = new Intent(MainActivity.this, WritingService.class);
                if (!active) { stopService(service); return; }
                if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 102);
                }
                try { startForegroundService(service); }
                catch (RuntimeException error) { toast("系统限制了后台运行，请保持应用在前台"); }
            });
        }
    }

    private static final class SaveRequest {
        final String name, mime, url, postBody;
        final byte[] bytes;
        SaveRequest(String name, String mime, byte[] bytes, String url) { this(name, mime, bytes, url, null); }
        SaveRequest(String name, String mime, byte[] bytes, String url, String postBody) {
            this.name = name; this.mime = mime; this.bytes = bytes; this.url = url; this.postBody = postBody;
        }
    }
}
