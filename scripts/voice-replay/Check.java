package computer.ci.scan.readbacktest;

import android.app.Activity;
import android.content.Context;
import android.media.AudioFormat;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Log;
import com.companionintelligence.scan.quest.scene.SceneReadback;
import com.companionintelligence.scan.quest.scene.SceneSpeech;
import com.companionintelligence.scan.quest.scene.SpeechIssue;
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
    private boolean stopQueued;
    private Probe probe;
    private int bindings;
    private Thread guestLoad;
    private volatile long work;

    // Optional replay-only CPU contention on a disposable guest. The host
    // never sees audio and the worker has a hard stop if startup stalls.
    private void startLoad() {
        guestLoad = new Thread(() -> {
            long until = SystemClock.elapsedRealtime() + 85000;
            while (!Thread.currentThread().isInterrupted() && SystemClock.elapsedRealtime() < until) {
                long n = work + 1;
                for (int i = 0; i < 8192; ++i) n = 31 * n + i;
                work = n;
            }
        }, "ScanReplayLoad");
        guestLoad.start();
    }

    // Timing and result codes only. Do not include answer text or engine voice names.
    private static void stage(long run, int turn, long began, String detail) {
        Log.i("ScanVoiceProof", run + " stage " + turn + " " +
                (SystemClock.elapsedRealtime() - began) + " " + detail);
    }

    // Test-only observer. Android routes real synthesis buffers through the production
    // speak() call. Never record a microphone or ask for storage/audio permissions.
    private static final class Turn {
        final ByteArrayOutputStream pcm = new ByteArrayOutputStream();
        final long run, began = SystemClock.elapsedRealtime();
        final int number;
        volatile String utterance;
        volatile int rate;
        int activeSamples;
        volatile boolean signal;
        Turn(long run, int number) {
            this.run = run;
            this.number = number;
            mark(number == 1 ? "ask" : "reuse");
        }
        void mark(String detail) { stage(run, number, began, detail); }
        boolean matches(String id) { return id != null && id.equals(utterance); }
    }

    private static final class Probe extends TextToSpeech {
        private volatile Turn turn;
        private final Runnable onQueue;
        Probe(Context context, OnInitListener ready, Turn first, Runnable onQueue) {
            super(context, status -> {
                first.mark("init " + status);
                ready.onInit(status);
            });
            this.turn = first;
            this.onQueue = onQueue;
        }

        private void mark(String detail) { turn.mark(detail); }
        @Override public Voice getVoice() {
            mark("check " + (Looper.myLooper() == Looper.getMainLooper() ? "main" : "worker"));
            Voice voice = super.getVoice();
            mark("checked");
            return voice;
        }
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
            turn.utterance = id;
            mark("queue");
            int result = super.speak(text, mode, options, id);
            mark("queued " + result);
            if (onQueue != null && turn.number == 1 && result == SUCCESS) onQueue.run();
            return result;
        }
        @Override public int stop() {
            mark("stop");
            return super.stop();
        }

        @Override public int setOnUtteranceProgressListener(UtteranceProgressListener target) {
            // Keep the buffers separate even if Android delivers a late callback
            // through the new listener on the shared service connection.
            Turn capture = turn;
            return super.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onBeginSynthesis(String id, int hz, int format, int channels) {
                    if (!capture.matches(id)) return;
                    capture.mark("synthesis");
                    if (format == AudioFormat.ENCODING_PCM_16BIT && channels == 1) capture.rate = hz;
                }
                @Override public void onAudioAvailable(String id, byte[] chunk) {
                    if (!capture.matches(id)) return;
                    synchronized (capture.pcm) {
                        if (capture.pcm.size() >= 2_000_000) return;
                        capture.pcm.write(chunk, 0, chunk.length);
                        if (!capture.signal && capture.rate > 0) {
                            capture.activeSamples += activeSamples(chunk);
                            if (capture.activeSamples >= capture.rate / 20) {
                                capture.signal = true;
                                capture.mark("signal");
                            }
                        }
                    }
                }
                @Override public void onStart(String id) {
                    if (capture.matches(id)) capture.mark("start");
                    target.onStart(id);
                }
                @Override public void onDone(String id) { target.onDone(id); }
                // Stop can produce an error after the replacement's clock
                // has started. Keep its original listener's timeline and
                // still pass the ID to the production filter.
                private void markError(String id, String suffix) {
                    capture.mark((capture.matches(id) ? "error" : "stale-error") + suffix);
                }
                @Override public void onError(String id) {
                    markError(id, "");
                    target.onError(id);
                }
                @Override public void onError(String id, int code) {
                    markError(id, " " + code);
                    target.onError(id, code);
                }
                @Override public void onStop(String id, boolean interrupted) { target.onStop(id, interrupted); }
            });
        }
    }

    private static int activeSamples(byte[] bytes) {
        int active = 0;
        for (int i = 0; i + 1 < bytes.length; i += 2) {
            int sample = (bytes[i] & 255) | (bytes[i + 1] << 8);
            if (Math.abs(sample) > 128) active++;
        }
        return active;
    }

    private boolean checkAudio(String label) {
        byte[] bytes = probe.turn.pcm.toByteArray();
        int hz = probe.turn.rate;
        int active = activeSamples(bytes);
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
        // This APK cannot request microphone permission. Verify the app rejects
        // dictation synchronously, even if a recognizer happens to be installed.
        SceneSpeech speech = new SceneSpeech(this);
        if (speech.getGranted()) {
            event("fail-unexpected-permission");
            finish();
            return;
        }
        SpeechIssue[] observed = new SpeechIssue[1];
        speech.dictate(() -> {
            event("fail-unexpected-listening");
            return Unit.INSTANCE;
        }, (text, issue) -> {
            if (text == null) observed[0] = issue;
            return Unit.INSTANCE;
        });
        SpeechIssue expected = speech.getAvailable() ? SpeechIssue.PERMISSION : SpeechIssue.SERVICE;
        if (observed[0] != expected) {
            speech.cancel();
            event("fail-dictation-guard");
            finish();
            return;
        }
        event("offline-recognizer " + speech.getAvailable() + " " + expected);
        int lead = Math.max(0, Math.min(15000, getIntent().getIntExtra("lead_ms", 0)));
        stopQueued = getIntent().getBooleanExtra("stop_queued", false);
        Turn firstTurn = new Turn(run, 1);
        if (getIntent().getBooleanExtra("load", false)) {
            startLoad();
            firstTurn.mark("load");
        }
        reader = new SceneReadback(this, (app, ready) -> {
            Turn first;
            if (++bindings == 1) {
                first = firstTurn;
                first.mark("bind");
            } else if (bindings == 2 && probe.turn.number == 1 && probe.turn.utterance == null) {
                first = probe.turn;
                first.mark("rebind");
            } else {
                throw new IllegalStateException("Unexpected binding after selection");
            }
            // The first speak call has returned successfully, but Read has
            // not received onStart. Android may already be synthesizing.
            Runnable onQueue = stopQueued ? () -> main.postAtFrontOfQueue(this::stopBeforeStart) : null;
            return probe = new Probe(app, ready, first, onQueue);
        });
        if (lead > 0) {
            reader.prepareForRead();
            main.postDelayed(() -> read(firstTurn), lead);
        } else read(firstTurn);
    }

    private void read(Turn first) {
        first.mark("read");
        reader.read("There are two chair sightings. One needs another view. " +
                "Compare the matches and check each label from another angle.", () -> {
            event("first-start");
            // A busy service may announce onStart with no PCM yet. The
            // ordinary 350 ms interrupt remains a separate fast-stop test.
            if (guestLoad != null) awaitSignal(SystemClock.elapsedRealtime() + 6000);
            else main.postDelayed(this::interrupt, 350);
            return Unit.INSTANCE;
        }, ok -> {
            event("fail-first-callback-" + ok);
            finish();
            return Unit.INSTANCE;
        });
    }

    private void awaitSignal(long deadline) {
        if (probe.turn.signal) main.postDelayed(this::interrupt, 350);
        else if (SystemClock.elapsedRealtime() >= deadline) {
            event("fail-no-signal");
            finish();
        } else main.postDelayed(() -> awaitSignal(deadline), 50);
    }

    private void stopBeforeStart() {
        event("first-queued");
        interrupt();
    }

    private void interrupt() {
        reader.interrupt();
        event("stop");
        if (!stopQueued && !checkAudio("first")) { finish(); return; }
        probe.turn = new Turn(run, 2);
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
        if (guestLoad != null) guestLoad.interrupt();
        if (reader != null) reader.stop();
        super.onDestroy();
    }
}
