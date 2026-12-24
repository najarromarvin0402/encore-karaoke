package io.github.najarromarvin0402.encore;

import android.Manifest;
import android.app.Activity;
import android.app.UiModeManager;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.storage.StorageManager;
import android.os.storage.StorageVolume;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * MJN KaraOK for Android TV, phones and tablets.
 * The app is a full-screen window onto the MJN KaraOK web app. This class adds what a
 * browser would otherwise provide: the remote's Back and OK keys, a file picker for songs,
 * the microphone permission, full-screen video, a friendly page when there is no internet, and the song drive:
 * a USB drive with a "songs" folder that the app reads songs (and bgv.mp4) from, with no internet needed.
 */
public class MainActivity extends Activity {
    private static final String HOME = "https://najarromarvin0402.github.io/encore-karaoke/";
    private static final String HOME_HOST = "najarromarvin0402.github.io";
    private static final String OFFLINE = "file:///android_asset/offline.html";
    private static final int PICK_FILES = 41;
    private static final int ASK_MIC = 42;
    private static final int ASK_STORAGE = 43;
    /** Files on the song drive are served to the web app at this made-up address; nothing goes to the internet. */
    private static final String USB_HOST = "mjn-usb.local";
    private static final Set<String> SONG_EXT = new HashSet<>(Arrays.asList(
            "kar", "mid", "midi", "rmi", "mp3", "wav", "ogg", "oga", "m4a", "aac", "flac", "opus", "mp4", "webm", "mov", "m4v", "lrc"));
    private final Set<String> usbRoots = Collections.synchronizedSet(new HashSet<>());
    private boolean askedStorage;
    private BroadcastReceiver mediaReceiver;

    private FrameLayout root;
    private WebView web;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest pendingMic;
    private long lastBack;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        root = new FrameLayout(this);
        root.setBackgroundColor(0xff0e1a22);
        web = new WebView(this);
        web.setBackgroundColor(0xff0e1a22);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        hideSystemBars();

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setSupportZoom(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setUserAgentString(s.getUserAgentString() + (isTv() ? " EncoreTV/1.0" : " EncoreApp/1.0"));
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);   // YouTube's player needs them

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!request.isForMainFrame()) return false;
                Uri u = request.getUrl();
                String scheme = u.getScheme() == null ? "" : u.getScheme();
                String path = u.getPath() == null ? "" : u.getPath();
                if (scheme.equals("file")) return false;
                if (HOME_HOST.equals(u.getHost()) && path.startsWith("/encore-karaoke")) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));          // any other link opens in its own app
                } catch (ActivityNotFoundException e) {
                    Toast.makeText(MainActivity.this, R.string.no_app_for_link, Toast.LENGTH_LONG).show();
                }
                return true;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return usbResponse(request);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && !"file".equals(request.getUrl().getScheme())) view.loadUrl(OFFLINE);
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                boolean many = params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
                if (openPicker(Intent.ACTION_OPEN_DOCUMENT, many) || openPicker(Intent.ACTION_GET_CONTENT, many)) return true;
                fileCallback = null;
                callback.onReceiveValue(null);
                Toast.makeText(MainActivity.this, R.string.no_picker, Toast.LENGTH_LONG).show();
                return true;
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    boolean wantsMic = false;
                    for (String r : request.getResources()) if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) wantsMic = true;
                    Uri origin = request.getOrigin();
                    if (!wantsMic || origin == null || !HOME_HOST.equals(origin.getHost())) { request.deny(); return; }
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
                    } else {
                        pendingMic = request;
                        requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, ASK_MIC);
                    }
                });
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) { callback.onCustomViewHidden(); return; }
                customView = view;
                customViewCallback = callback;
                root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                web.setVisibility(View.GONE);
            }

            @Override
            public void onHideCustomView() {
                leaveFullScreenView();
            }
        });

        web.addJavascriptInterface(new UsbBridge(), "MJNUsb");
        if (Build.VERSION.SDK_INT >= 24) {                                  // requests the app's offline helper passes on
            ServiceWorkerController.getInstance().setServiceWorkerClient(new ServiceWorkerClient() {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) { return usbResponse(request); }
            });
        }
        mediaReceiver = new BroadcastReceiver() {                           // a drive plugged in or pulled out
            @Override
            public void onReceive(Context c, Intent i) { tellPage("changed", "null"); }
        };
        IntentFilter media = new IntentFilter();
        media.addAction(Intent.ACTION_MEDIA_MOUNTED);
        media.addAction(Intent.ACTION_MEDIA_UNMOUNTED);
        media.addAction(Intent.ACTION_MEDIA_REMOVED);
        media.addAction(Intent.ACTION_MEDIA_BAD_REMOVAL);
        media.addAction(Intent.ACTION_MEDIA_EJECT);
        media.addDataScheme("file");
        registerReceiver(mediaReceiver, media);

        if (state != null) web.restoreState(state); else web.loadUrl(HOME);
        web.requestFocus();
    }

    private boolean isTv() {
        UiModeManager ui = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
        if (ui != null && ui.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) return true;
        PackageManager pm = getPackageManager();
        return pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK) || !pm.hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN);
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    private boolean openPicker(String action, boolean many) {
        Intent i = new Intent(action);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("*/*");
        i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, many);
        try {
            startActivityForResult(i, PICK_FILES);
            return true;
        } catch (ActivityNotFoundException e) {
            return false;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != PICK_FILES || fileCallback == null) return;
        List<Uri> picked = new ArrayList<>();
        if (resultCode == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null) {
                for (int i = 0; i < clip.getItemCount(); i++) if (clip.getItemAt(i).getUri() != null) picked.add(clip.getItemAt(i).getUri());
            } else if (data.getData() != null) {
                picked.add(data.getData());
            }
        }
        fileCallback.onReceiveValue(picked.isEmpty() ? null : picked.toArray(new Uri[0]));
        fileCallback = null;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == ASK_STORAGE) { tellPage("changed", "null"); return; }
        if (requestCode != ASK_MIC || pendingMic == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
            pendingMic.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
        } else {
            pendingMic.deny();
        }
        pendingMic = null;
    }

    /* ---------- the song drive ---------- */

    private void tellPage(final String type, final String json) {
        runOnUiThread(() -> web.evaluateJavascript("window.MJNUsbEvent&&window.MJNUsbEvent('" + type + "'," + json + ")", null));
    }

    private boolean canReadDrives() {
        return Build.VERSION.SDK_INT < 23 || checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
    }

    /** Drives Android reports as removable and mounted; this works before the storage permission is given. */
    private List<File> removableVolumes() {
        List<File> out = new ArrayList<>();
        if (Build.VERSION.SDK_INT < 24) return out;
        StorageManager sm = (StorageManager) getSystemService(Context.STORAGE_SERVICE);
        if (sm == null) return out;
        for (StorageVolume v : sm.getStorageVolumes()) {
            String st = v.getState();
            if (!v.isRemovable() || !(Environment.MEDIA_MOUNTED.equals(st) || Environment.MEDIA_MOUNTED_READ_ONLY.equals(st))) continue;
            File d = null;
            if (Build.VERSION.SDK_INT >= 30) d = v.getDirectory();
            else try { d = new File((String) StorageVolume.class.getMethod("getPath").invoke(v)); } catch (Exception e) { }
            if (d != null) out.add(d);
        }
        return out;
    }

    /** Every place a TV may mount a USB drive: what Android reports, /storage/*, and the older /mnt/usb style folders. */
    private List<File> candidateRoots() {
        LinkedHashSet<String> paths = new LinkedHashSet<>();
        for (File f : removableVolumes()) paths.add(f.getAbsolutePath());
        File[] st = new File("/storage").listFiles();
        if (st != null) for (File f : st) {
            String n = f.getName();
            if (!n.equals("emulated") && !n.equals("self") && !n.equals("sdcard0")) paths.add(f.getAbsolutePath());
        }
        for (String p : new String[] { "/mnt/usb", "/mnt/usb_storage", "/mnt/usbhost", "/mnt/udisk", "/mnt/media_rw" }) {
            File m = new File(p);
            File[] kids = m.listFiles();
            if (kids != null) for (File k : kids) if (k.isDirectory()) paths.add(k.getAbsolutePath());
            if (m.isDirectory()) paths.add(m.getAbsolutePath());
        }
        List<File> out = new ArrayList<>();
        for (String p : paths) out.add(new File(p));
        return out;
    }

    private static File child(File dir, String name) {
        String[] names = dir.list();
        if (names == null) return null;
        for (String n : names) if (n.equalsIgnoreCase(name)) return new File(dir, n);
        return null;
    }

    private static String canon(File f) {
        try { return f.getCanonicalPath(); } catch (IOException e) { return f.getAbsolutePath(); }
    }

    /** The drive with a "songs" folder (or "MJN KaraOK/songs"), and its bgv.mp4. */
    private JSONObject findDrive() {
        JSONObject o = new JSONObject();
        try {
            if (!canReadDrives()) {
                boolean any = !removableVolumes().isEmpty();
                if (any && !askedStorage) {
                    askedStorage = true;
                    runOnUiThread(() -> requestPermissions(new String[] { Manifest.permission.READ_EXTERNAL_STORAGE }, ASK_STORAGE));
                    o.put("state", "permission");
                } else {
                    o.put("state", any ? "denied" : "none");
                }
                return o;
            }
            boolean sawDrive = false;
            for (File r : candidateRoots()) {
                if (!r.isDirectory() || !r.canRead()) continue;
                sawDrive = true;
                File songs = child(r, "songs");
                if (songs == null) { File mjn = child(r, "MJN KaraOK"); if (mjn != null) songs = child(mjn, "songs"); }
                if (songs == null || !songs.isDirectory()) continue;
                usbRoots.add(canon(r));
                o.put("state", "ok");
                o.put("root", r.getAbsolutePath());
                o.put("base", songs.getAbsolutePath());
                o.put("name", r.getName());
                File bgv = null;
                for (File d : new File[] { r, songs }) {
                    for (String n : new String[] { "bgv.mp4", "bgv.webm" }) { File b = child(d, n); if (b != null && b.isFile()) { bgv = b; break; } }
                    if (bgv != null) break;
                }
                if (bgv != null) { o.put("bgv", bgv.getAbsolutePath()); o.put("bgvSize", bgv.length()); }
                return o;
            }
            o.put("state", sawDrive || !removableVolumes().isEmpty() ? "nosongs" : "none");
        } catch (Exception e) {
            try { o.put("state", "error"); o.put("error", String.valueOf(e.getMessage())); } catch (Exception ignored) { }
        }
        return o;
    }

    /** Lists the songs folder: names only (fast even for 50,000 files), sent to the page a few thousand at a time. */
    private void scanTree(String base, int ticket) {
        File top = new File(base);
        if (!allowed(top)) { tellPage("done", "{\"ticket\":" + ticket + ",\"error\":\"not the song drive\"}"); return; }
        ArrayDeque<String[]> todo = new ArrayDeque<>();
        todo.add(new String[] { "", "0" });
        JSONArray chunk = new JSONArray();
        int count = 0;
        while (!todo.isEmpty()) {
            String[] d = todo.poll();
            String rel = d[0];
            int depth = Integer.parseInt(d[1]);
            File dir = rel.isEmpty() ? top : new File(top, rel);
            String[] names = dir.list();
            if (names == null) continue;
            Arrays.sort(names, String.CASE_INSENSITIVE_ORDER);
            for (String n : names) {
                if (n.startsWith(".")) continue;
                int dot = n.lastIndexOf('.');
                String ext = dot > 0 ? n.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
                if (SONG_EXT.contains(ext)) {
                    chunk.put(rel + n);
                    count++;
                    if (chunk.length() >= 3000) { tellPage("files", "{\"ticket\":" + ticket + ",\"names\":" + chunk + "}"); chunk = new JSONArray(); }
                } else if (depth < 4 && !ext.matches("[a-z0-9]{1,5}") && new File(dir, n).isDirectory()) {
                    todo.add(new String[] { rel + n + "/", String.valueOf(depth + 1) });
                }
            }
        }
        if (chunk.length() > 0) tellPage("files", "{\"ticket\":" + ticket + ",\"names\":" + chunk + "}");
        tellPage("done", "{\"ticket\":" + ticket + ",\"count\":" + count + "}");
    }

    private boolean allowed(File f) {
        String c = canon(f);
        synchronized (usbRoots) {
            for (String r : usbRoots) if (c.equals(r) || c.startsWith(r + "/")) return true;
        }
        return false;
    }

    private static String mimeOf(String name) {
        String n = name.toLowerCase(Locale.ROOT);
        if (n.endsWith(".kar") || n.endsWith(".mid") || n.endsWith(".midi") || n.endsWith(".rmi")) return "audio/midi";
        if (n.endsWith(".mp3")) return "audio/mpeg";
        if (n.endsWith(".m4a") || n.endsWith(".aac")) return "audio/mp4";
        if (n.endsWith(".wav")) return "audio/wav";
        if (n.endsWith(".ogg") || n.endsWith(".oga") || n.endsWith(".opus")) return "audio/ogg";
        if (n.endsWith(".flac")) return "audio/flac";
        if (n.endsWith(".webm")) return "video/webm";
        if (n.endsWith(".mp4") || n.endsWith(".m4v") || n.endsWith(".mov")) return "video/mp4";
        if (n.endsWith(".lrc") || n.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    /** A file from the song drive, with byte ranges so the background video can loop and seek. */
    private WebResourceResponse usbResponse(WebResourceRequest req) {
        Uri u = req.getUrl();
        if (u == null || !USB_HOST.equals(u.getHost())) return null;
        Map<String, String> h = new HashMap<>();
        h.put("Access-Control-Allow-Origin", "*");
        h.put("Cache-Control", "no-store");
        String p = u.getQueryParameter("p");
        File f = p == null ? null : new File(p);
        if (f == null || !f.isFile() || !allowed(f)) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", h, new ByteArrayInputStream(new byte[0]));
        }
        long len = f.length(), start = 0, end = len - 1;
        int status = 200;
        String reason = "OK";
        String range = null;
        for (Map.Entry<String, String> e : req.getRequestHeaders().entrySet()) if ("range".equalsIgnoreCase(e.getKey())) range = e.getValue();
        if (range != null && range.startsWith("bytes=") && len > 0) {
            try {
                String[] se = range.substring(6).split(",")[0].trim().split("-", -1);
                if (se[0].isEmpty()) { start = Math.max(0, len - Long.parseLong(se[1])); }
                else { start = Long.parseLong(se[0]); if (se.length > 1 && !se[1].isEmpty()) end = Math.min(len - 1, Long.parseLong(se[1])); }
                if (start > end || start >= len) {
                    h.put("Content-Range", "bytes */" + len);
                    return new WebResourceResponse(mimeOf(f.getName()), null, 416, "Range Not Satisfiable", h, new ByteArrayInputStream(new byte[0]));
                }
                status = 206; reason = "Partial Content";
                h.put("Content-Range", "bytes " + start + "-" + end + "/" + len);
            } catch (Exception e) { start = 0; end = len - 1; }
        }
        h.put("Accept-Ranges", "bytes");
        h.put("Content-Length", String.valueOf(end - start + 1));
        try {
            InputStream in = new FileInputStream(f);
            long skip = start;
            while (skip > 0) { long s = in.skip(skip); if (s <= 0) break; skip -= s; }
            return new WebResourceResponse(mimeOf(f.getName()), null, status, reason, h, new Limited(in, end - start + 1));
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", "utf-8", 500, "Read Error", h, new ByteArrayInputStream(new byte[0]));
        }
    }

    /** Stops reading after the requested number of bytes. */
    private static final class Limited extends FilterInputStream {
        private long left;
        Limited(InputStream in, long n) { super(in); left = n; }
        @Override public int read() throws IOException { if (left <= 0) return -1; int b = super.read(); if (b >= 0) left--; return b; }
        @Override public int read(byte[] b, int off, int len) throws IOException {
            if (left <= 0) return -1;
            int n = super.read(b, off, (int) Math.min(len, left));
            if (n > 0) left -= n;
            return n;
        }
    }

    /** What the web app can ask of the song drive. */
    private final class UsbBridge {
        @JavascriptInterface
        public String find() { return findDrive().toString(); }

        @JavascriptInterface
        public void scan(final String base, final int ticket) { new Thread(() -> scanTree(base, ticket), "song-drive-scan").start(); }
    }

    private void leaveFullScreenView() {
        if (customView == null) return;
        root.removeView(customView);
        customView = null;
        web.setVisibility(View.VISIBLE);
        if (customViewCallback != null) customViewCallback.onCustomViewHidden();
        customViewCallback = null;
        web.requestFocus();
    }

    /** Back first closes whatever is open in the app; a second press on the main screen leaves. */
    private void back() {
        if (customView != null) { leaveFullScreenView(); return; }
        web.evaluateJavascript("(function(){try{return (window.encoreBack&&window.encoreBack())?'handled':'no'}catch(e){return 'no'}})()", value -> {
            if (value != null && value.contains("handled")) return;
            long now = System.currentTimeMillis();
            if (now - lastBack < 2500) {
                finish();
            } else {
                lastBack = now;
                Toast.makeText(MainActivity.this, R.string.press_back_again, Toast.LENGTH_SHORT).show();
            }
        });
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int code = event.getKeyCode();
        if (code == KeyEvent.KEYCODE_BACK) {
            if (event.getAction() == KeyEvent.ACTION_UP && !event.isCanceled()) back();
            return true;
        }
        if (code == KeyEvent.KEYCODE_DPAD_CENTER || code == KeyEvent.KEYCODE_NUMPAD_ENTER) {    // the remote's OK button acts as Enter
            return super.dispatchKeyEvent(new KeyEvent(event.getDownTime(), event.getEventTime(), event.getAction(), KeyEvent.KEYCODE_ENTER,
                    event.getRepeatCount(), event.getMetaState(), event.getDeviceId(), event.getScanCode(), event.getFlags(), event.getSource()));
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    protected void onPause() {
        web.evaluateJavascript("window.encorePause&&window.encorePause()", null);     // stop the music when the app is left
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        hideSystemBars();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onDestroy() {
        if (mediaReceiver != null) try { unregisterReceiver(mediaReceiver); } catch (Exception e) { }
        root.removeView(web);
        web.destroy();
        super.onDestroy();
    }
}
