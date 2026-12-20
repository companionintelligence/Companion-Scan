package com.companionintelligence.scan;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/** One locally transcribed draft per tap. No generic system recognizer or upload fallback. */
@CapacitorPlugin(name = "ScanDictation", permissions = {
    @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "speech")
})
public class ScanDictationPlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private PluginCall pending;
    private SpeechRecognizer speech;
    private final Runnable timeout = () -> finish(pending, null);

    private boolean supported() {
        try {
            return Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext());
        } catch (RuntimeException unavailable) { return false; }
    }

    @PluginMethod public void available(PluginCall call) {
        call.resolve(new JSObject().put("available", supported()));
    }

    @PluginMethod public void listen(PluginCall call) {
        main.post(() -> {
            if (pending != null || !supported() || !getActivity().hasWindowFocus()) {
                call.reject("Local dictation unavailable");
                return;
            }
            pending = call;
            main.postDelayed(timeout, 30000);
            try {
                if (getPermissionState("speech") == PermissionState.GRANTED) begin(call);
                else requestPermissionForAlias("speech", call, "granted");
            } catch (RuntimeException error) { finish(call, null); }
        });
    }

    @PermissionCallback private void granted(PluginCall call) {
        main.post(() -> {
            // A timed-out Capacitor permission request can return a null call.
            // Permission alone never opens the microphone. Require a fresh tap.
            if (call == null || pending != call) return;
            if (getPermissionState("speech") != PermissionState.GRANTED) { finish(call, null); return; }
            pending = null;
            main.removeCallbacks(timeout);
            call.resolve(new JSObject().put("enabled", true));
        });
    }

    private void begin(PluginCall call) {
        if (call == null || call != pending) return;
        if (Build.VERSION.SDK_INT < 31 || !supported()) { finish(call, null); return; }
        try {
            speech = SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext());
            speech.setRecognitionListener(new RecognitionListener() {
                @Override public void onResults(Bundle data) {
                    var list = data == null ? null : data.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    finish(call, list == null || list.isEmpty() ? null : list.get(0));
                }
                @Override public void onError(int code) { finish(call, null); }
                @Override public void onReadyForSpeech(Bundle data) {}
                @Override public void onBeginningOfSpeech() {}
                @Override public void onEndOfSpeech() {}
                @Override public void onBufferReceived(byte[] buffer) {}
                @Override public void onRmsChanged(float rms) {}
                @Override public void onPartialResults(Bundle data) {}
                @Override public void onEvent(int event, Bundle data) {}
            });
            speech.startListening(new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1));
        } catch (RuntimeException error) { finish(call, null); }
    }

    private void finish(PluginCall call, String text) {
        if (call == null || call != pending) return;
        pending = null;
        main.removeCallbacks(timeout);
        if (speech != null) {
            try { speech.cancel(); } catch (RuntimeException ignored) {}
            try { speech.destroy(); } catch (RuntimeException ignored) {}
            speech = null;
        }
        if (text == null || text.trim().isEmpty()) call.reject("Local dictation stopped");
        else call.resolve(new JSObject().put("text", text.trim()));
    }

    @PluginMethod public void cancel(PluginCall call) {
        main.post(() -> { finish(pending, null); call.resolve(); });
    }

    @Override protected void handleOnPause() {
        // The permission dialog can pause the activity. Only a live mic needs stopping here.
        if (speech != null) finish(pending, null);
    }
    @Override protected void handleOnStop() { finish(pending, null); }
    @Override protected void handleOnDestroy() { finish(pending, null); }
}
