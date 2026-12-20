package computer.ci.scan.readbacktest;

import android.app.Activity;
import android.content.Context;
import android.media.AudioFormat;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Log;
import com.companionintelligence.scan.quest.scene.SceneReadback;
import kotlin.Unit;
import java.io.ByteArrayOutputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.Set;

/** Permission-free guest. Only the production reader and fixed example text run here. */
public final class Check extends Activity {
    private final Handler main = new Handler(Looper.getMainLooper());
    private SceneReadback reader;
    private long run;
    private boolean secondStarted;
    private Probe probe;
    private int turn;

    // Timing and result codes only. Do not include answer text or engine voice names.
    private static void stage(long run, int turn, long began, String detail) {
        Log.i("ScanVoiceProof", run + " stage " + turn + " " +
                (SystemClock.elapsedRealtime() - began) + " " + detail);
    }

    // Test-only observer. Android routes real synthesis buffers through the production
    // speak() call. Never record a microphone or ask for storage/audio permissions.
    private static final class Probe extends TextToSpeech {
        private final ByteArrayOutputStream pcm = new ByteArrayOutputStream();
        private volatile int rate;
        private final long run, began;
        private final int turn;
        Probe(Context context, OnInitListener ready, long run, int turn, long began) {
            super(context, status -> {
                stage(run, turn, began, "init " + status);
                ready.onInit(status);
            });
            this.run = run;
            this.turn = turn;
            this.began = began;
        }

        private void mark(String detail) { stage(run, turn, began, detail); }
        @Override public Set<Voice> getVoices() {
            mark("enumerate " + (Looper.myLooper() == Looper.getMainLooper() ? "main" : "worker"));
            Set<Voice> voices = super.getVoices();
            int usable = 0;
            if (voices != null) for (Voice voice : voices) {
                if ("en".equals(voice.getLocale().getLanguage()) && !voice.isNetworkConnectionRequired() &&
                        (voice.getFeatures() == null || !voice.getFeatures().contains(Engine.KEY_FEATURE_NOT_INSTALLED))) {
                    usable++;
                }
            }
            mark("offline-english " + usable);
            return voices;
        }
        @Override public int setVoice(Voice voice) {
            int result = super.setVoice(voice);
            mark("select " + result);
            return result;
        }
        @Override public int speak(CharSequence text, int mode, Bundle options, String id) {
            mark("queue");
            int result = super.speak(text, mode, options, id);
            mark("queued " + result);
            return result;
        }
        @Override public int stop() {
            mark("release");
            return super.stop();
        }

        @Override public int setOnUtteranceProgressListener(UtteranceProgressListener target) {
            return super.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onBeginSynthesis(String id, int hz, int format, int channels) {
                    mark("synthesis");
                    if (format == AudioFormat.ENCODING_PCM_16BIT && channels == 1) rate = hz;
                }
                @Override public void onAudioAvailable(String id, byte[] chunk) {
                    if (pcm.size() < 2_000_000) pcm.write(chunk, 0, chunk.length);
                }
                @Override public void onStart(String id) { mark("start"); target.onStart(id); }
                @Override public void onDone(String id) { target.onDone(id); }
                @Override public void onError(String id) { mark("error"); target.onError(id); }
                @Override public void onError(String id, int code) { mark("error " + code); target.onError(id, code); }
                @Override public void onStop(String id, boolean interrupted) { target.onStop(id, interrupted); }
            });
        }
    }

    private boolean checkAudio(String label) {
        byte[] bytes = probe.pcm.toByteArray();
        int hz = probe.rate;
        int active = 0;
        for (int i = 0; i + 1 < bytes.length; i += 2) {
            int sample = (bytes[i] & 255) | (bytes[i + 1] << 8);
            if (Math.abs(sample) > 128) active++;
        }
        if (hz < 8000 || hz > 96000 || bytes.length % 2 != 0 || bytes.length >= 2_000_000 ||
                active < hz / 20) {
            event("fail-" + label + "-pcm " + hz + " " + bytes.length + " " + active);
            return false;
        }
        if (label.equals("second")) {
            try (FileOutputStream file = openFileOutput("second.pcm", MODE_PRIVATE)) {
                file.write(bytes);
            } catch (IOException e) {
                event("fail-output");
                return false;
            }
        }
        event(label + "-pcm " + hz + " " + bytes.length + " " + active);
        return true;
    }

    private void event(String value) {
        Log.i("ScanVoiceProof", run + " " + value);
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        run = getIntent().getLongExtra("run", 0);
        event("offline-recognizer " + SpeechRecognizer.isOnDeviceRecognitionAvailable(this));
        reader = new SceneReadback(this, (app, ready) -> {
            long began = SystemClock.elapsedRealtime();
            stage(run, ++turn, began, "bind");
            return probe = new Probe(app, ready, run, turn, began);
        });
        reader.read("There are two chair sightings. One needs another view. " +
                "Compare the matches and check each label from another angle.", () -> {
            event("first-start");
            main.postDelayed(this::interrupt, 350);
            return Unit.INSTANCE;
        }, ok -> {
            event("fail-first-callback-" + ok);
            finish();
            return Unit.INSTANCE;
        });
    }

    private void interrupt() {
        reader.stop();
        event("stop");
        if (!checkAudio("first")) { finish(); return; }
        reader.read("Check both ends of the wall.", () -> {
            secondStarted = true;
            event("second-start");
            return Unit.INSTANCE;
        }, ok -> {
            event(ok && secondStarted && checkAudio("second") ? "complete" : "fail-restart");
            finish();
            return Unit.INSTANCE;
        });
    }

    @Override protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        reader.stop();
        super.onDestroy();
    }
}
