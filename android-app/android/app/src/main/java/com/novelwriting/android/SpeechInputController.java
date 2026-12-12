package com.novelwriting.android;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import java.util.ArrayList;
import java.util.function.BooleanSupplier;

/** Owns one foreground utterance. All methods and platform callbacks run on the UI thread. */
final class SpeechInputController {
    static final int MICROPHONE_PERMISSION = 103;
    interface Events { void send(String id, String type, String text, String error); }

    private final Activity activity;
    private final Events events;
    private final BooleanSupplier trustedPage;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private Session current;
    private String permissionSession;
    private boolean resumed;
    private boolean destroyed;

    private static final class Session {
        final String id, language;
        SpeechRecognizer recognizer;
        Runnable watchdog;
        boolean stopping;
        Session(String id, String language) { this.id = id; this.language = language; }
    }

    SpeechInputController(Activity activity, Events events, BooleanSupplier trustedPage) {
        this.activity = activity;
        this.events = events;
        this.trustedPage = trustedPage;
    }

    void start(String id, String language) {
        if (destroyed || id == null || !id.matches("[a-zA-Z0-9-]{1,80}")) return;
        if (!resumed || !trustedPage.getAsBoolean()) { events.send(id, "error", "", "aborted"); return; }
        cancel();
        if (permissionSession != null) { events.send(id, "error", "", "busy"); return; }
        if (!"zh-CN".equals(language) && !"en-US".equals(language)) {
            events.send(id, "error", "", "language-not-supported");
            return;
        }
        Session session = new Session(id, language);
        current = session;
        try {
            if (!SpeechRecognizer.isRecognitionAvailable(activity)) { fail(session, "service-unavailable"); return; }
            watch(session, 15000);
            if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                permissionSession = id;
                activity.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MICROPHONE_PERMISSION);
            } else begin(session);
        } catch (SecurityException error) { permissionSession = null; fail(session, "not-allowed"); }
        catch (RuntimeException error) { permissionSession = null; fail(session, "service-unavailable"); }
    }

    private void begin(Session session) {
        if (current != session || session.recognizer != null || permissionSession != null || !resumed) return;
        if (!trustedPage.getAsBoolean()) { fail(session, "aborted"); return; }
        try {
            session.recognizer = SpeechRecognizer.createSpeechRecognizer(activity);
            session.recognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle params) {
                    if (current != session) return;
                    if (!resumed || !trustedPage.getAsBoolean()) { fail(session, "aborted"); return; }
                    if (session.stopping) return;
                    watch(session, 60000);
                    events.send(session.id, "start", "", "");
                }
                @Override public void onBeginningOfSpeech() {}
                @Override public void onRmsChanged(float rms) {}
                @Override public void onBufferReceived(byte[] buffer) {}
                @Override public void onEndOfSpeech() {
                    // This ends audio capture, not recognition: wait for onResults/onError.
                    if (current == session && !session.stopping) watch(session, 15000);
                }
                @Override public void onError(int error) { fail(session, errorCode(error)); }
                @Override public void onPartialResults(Bundle results) {
                    if (current == session && resumed && trustedPage.getAsBoolean()) {
                        events.send(session.id, "partial", transcript(results), "");
                    }
                }
                @Override public void onResults(Bundle results) {
                    if (current != session) return;
                    if (!resumed || !trustedPage.getAsBoolean()) { fail(session, "aborted"); return; }
                    String text = transcript(results);
                    release(session, false);
                    events.send(session.id, "result", text, "");
                    events.send(session.id, "end", "", "");
                }
                @Override public void onEvent(int eventType, Bundle params) {}
            });
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE, session.language)
                    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                    .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            watch(session, 15000);
            session.recognizer.startListening(intent);
        } catch (SecurityException error) { fail(session, "not-allowed"); }
        catch (RuntimeException error) { fail(session, "service-unavailable"); }
    }

    void stop(String id) {
        Session session = current;
        if (session == null || !session.id.equals(id) || session.stopping) return;
        if (session.recognizer == null) { fail(session, "aborted"); return; }
        session.stopping = true;
        watch(session, 5000);
        try { session.recognizer.stopListening(); }
        catch (RuntimeException error) { fail(session, "aborted"); }
    }

    void abort(String id) {
        if (current != null && current.id.equals(id)) fail(current, "aborted");
    }

    boolean cancel() {
        if (current == null) return false;
        fail(current, "aborted");
        return true;
    }

    void onResume() {
        resumed = true;
        if (current != null && permissionSession == null) begin(current);
    }

    void onPause() {
        resumed = false;
        // A system permission dialog may pause the Activity. It cannot start recording yet.
        if (permissionSession == null) cancel();
    }

    void onStop() { cancel(); }

    boolean onPermissionResult(int requestCode, int[] grantResults) {
        if (requestCode != MICROPHONE_PERMISSION) return false;
        String requestedFor = permissionSession;
        permissionSession = null;
        Session session = current;
        if (destroyed || session == null || !session.id.equals(requestedFor)) return true;
        if (grantResults.length == 0 || grantResults[0] != PackageManager.PERMISSION_GRANTED) fail(session, "not-allowed");
        else begin(session); // If still paused, onResume will finish this same pending request.
        return true;
    }

    void destroy() {
        destroyed = true;
        resumed = false;
        permissionSession = null;
        if (current != null) release(current, true);
        handler.removeCallbacksAndMessages(null);
    }

    private void watch(Session session, long timeoutMs) {
        if (session.watchdog != null) handler.removeCallbacks(session.watchdog);
        session.watchdog = () -> fail(session, "timeout");
        handler.postDelayed(session.watchdog, timeoutMs);
    }

    private void fail(Session session, String error) {
        if (current != session) return;
        release(session, true);
        events.send(session.id, "error", "", error);
    }

    private void release(Session session, boolean cancel) {
        // Detach first: a cancel/destroy callback must not affect a subsequent session.
        current = null;
        if (session.watchdog != null) handler.removeCallbacks(session.watchdog);
        SpeechRecognizer recognizer = session.recognizer;
        session.recognizer = null;
        if (recognizer != null) {
            if (cancel) { try { recognizer.cancel(); } catch (RuntimeException ignored) {} }
            try { recognizer.destroy(); } catch (RuntimeException ignored) {}
        }
    }

    private static String transcript(Bundle results) {
        ArrayList<String> matches = results == null ? null : results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        return matches == null || matches.isEmpty() || matches.get(0) == null ? "" : matches.get(0);
    }

    private static String errorCode(int error) {
        switch (error) {
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: return "not-allowed";
            case SpeechRecognizer.ERROR_AUDIO: return "audio-capture";
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
            case SpeechRecognizer.ERROR_SERVER:
            case SpeechRecognizer.ERROR_SERVER_DISCONNECTED: return "network";
            case SpeechRecognizer.ERROR_NO_MATCH:
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: return "no-speech";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
            case SpeechRecognizer.ERROR_TOO_MANY_REQUESTS: return "busy";
            case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED: return "language-not-supported";
            case SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE: return "language-unavailable";
            default: return "unknown";
        }
    }
}
