# Interrupt an offline answer in an Android XR emulator

Use a disposable emulator with an installed English offline voice as the default.
Build on JDK 17 with Android SDK platforms 34 and 36, build tools 36.0.0 and
the project's pinned Kotlin runtime in the Gradle cache.

```sh
(cd meta && ./gradlew :app:compileDebugKotlin)
bash scripts/voice-replay/run.sh emulator-5788 ScanXR581
```

Substitute the emulator serial and AVD name. The script checks both and the
QEMU property. It installs a temporary test package, never replaces Scan and
removes its own package on exit. The normal replay requires the exact sequence
`first-start → stop → first-pcm → second-start → second-pcm → complete` after
the offline recognizer availability check. An interrupted completion, startup
failure, missing callback or silent synthesis fails the replay. The PCM rows
show the sample rate in Hz, byte count and number of samples with absolute
amplitude above 128. Both turns must contain at least 50 ms of active samples
in 16-bit mono PCM. These counts measure synthesis, including buffered speech
that might never reach a speaker. See [Check.java](Check.java) and [run.sh](run.sh).

The guest also reports `stage` rows with the turn number, elapsed milliseconds
from Ask entry or reuse and the operation or result code. The first turn must
bind the service and the replacement must use the same binding. Both must
check the configured voice on a worker. On the first turn subtract the
`read` timestamp from `start` for tap-to-speech latency. The first `start`
timestamp alone includes the simulated wait in Ask. Use the `init`, `check`, `checked`,
`queued`, `synthesis` and `start` rows to locate delays. If the configured
voice is unsuitable, `enumerate`, `offline-english` and `select` report the
search for a local alternative. Only the fixture
logs stages. It omits speech text and voice names. The
`SceneReadbackTest.slowBindingAndSynthesisShareOneStartupBudget` test checks
that binding, selection and queueing share a 45-second limit, and an expired
start callback cannot revive the old answer. An initial Android binding error
can trigger a single `rebind` before voice selection. Its original `init -1`
and elapsed time stay in the trace. A retry cannot reset the 45-second deadline
or replay an answer. See `failedFirstBindingHasOneTextFreeRetryWithinTheOriginalDeadline`
and `stoppingBeforeTheFailureOrDuringItsRetryNeverRevivesAReply` in `SceneReadbackTest`.

`SceneReadbackTest.interruptionAndCompletionReuseOneBoundEngineButRecheckOfflineVoiceEveryTime`
checks that an interrupted or finished reply can leave the binding ready for
another explicit tap. Every tap checks the current voice again before sharing
text. `idleExpirySessionCloseAndFailedStopAllDisposeTheEngine` covers cleanup
after 30 seconds idle, leaving Ask and failed cancellation.

For an installed, local English default, expect a single `check worker`
and `checked` per turn. Android may fetch the full voice list inside that
one lookup. Look for an explicit `enumerate worker` and `select` only when
the configured voice cannot be used. The selected replacement needs another
check before any text leaves the app. Retaining a binding never skips that
validation.

Interrupting a lookup cannot cancel a service call already in progress.
After each return the worker checks cancellation and the original startup
deadline before requesting a fallback list, selecting a voice or verifying
the selection. The JVM tests stop a turn at each boundary and cover a
replacement engine that reports a network voice after a successful selection.

### Repeat under CPU contention

```sh
VOICE_REPLAY_LEAD_MS=5000 VOICE_REPLAY_LOAD=true bash scripts/voice-replay/run.sh emulator-5788 ScanXR581
```

The optional lead simulates drafting a question and waiting before tapping
Read aloud. Choose 0–15000 ms. The default 0 exercises the direct path.
With a positive lead the replay calls `prepareForRead()` on Ask entry and
requires binding before Read. The application connects only on eligible
walks and can reconnect after a long draft. Preparing the service never
hands it scene text. The replay rejects voice checks or speech before the
Read tap. If a request is canceled or the user leaves Ask, its pending
binding is discarded. An unused binding expires in 30 seconds.

With load enabled, the fixture runs one CPU worker inside the guest for
the duration of the test, up to 85 seconds. It stops when the fixture
is destroyed. The default is off. The ordinary replay interrupts 350 ms
after the first start callback. In the loaded replay, Android can announce
a start before sending any audio buffers. The fixture waits up to six seconds
for 50 ms of active PCM before the 350 ms interruption. Both turns must
produce `signal` rows and pass the final PCM checks. A silent or completed
first turn still fails. Compare trials on the same guest,
alternate their order, stop the guest's speech service between cold
trials and report timeouts separately. Device speed, scheduling and host
contention can change both the actual lead and observed times.

`SceneReadbackTest.overlappingServiceStartupAvoidsATimeoutWithoutExtendingTheTapBudget`
models a 29 s bind, 19 s voice check and 5 s lead. It tests a fixed
timing boundary independently of emulator scheduling.
`ControlPanelScreensTest.companionOpensOneTextFreeBindingOnlyOnEnteringAnEligibleWalk`
covers Ask entry and checks that reopening a visible panel does not prepare
twice. See `SceneSpeechTest.pendingEnglishPackDoesNotOpenTheMicrophoneOrRequestADownload`
and `expiredCanceledOrRevokedChecksCannotStartDictation` for pending
models and delayed Android responses.

### Inspect offline speech

To inspect the replacement phrase, supply an unused absolute path with
`VOICE_REPLAY_WAV="$PWD/second.wav"`. The optional export uses Python 3
and `run-as` on the temporary, debuggable test APK. It only writes the
synthetic phrase “Check both ends of the wall.” The APK has no microphone
or network permissions. No sound card or physical headset is required.

### Stop during startup

```sh
VOICE_REPLAY_STOP_QUEUED=true VOICE_REPLAY_LOAD=true VOICE_REPLAY_LEAD_MS=5000 \
  bash scripts/voice-replay/run.sh emulator-5788 ScanXR581
```

Run this in addition to the two-turn replay. The fixture schedules Stop
at the front of the main queue after Android accepts the first utterance,
before the panel receives its first start event. The engine may already
have produced samples. The expected app events after the recognition
guard are `first-queued → stop → second-start → second-pcm → complete`.
A silent or interrupted second turn fails. The first turn has no minimum
audio requirement in this mode. The replacement must reuse the binding
and repeat the offline voice check before handing any new text to Android.

Three checks in `SceneReadbackTest` cover this path and its failure cases.

- `stoppingAQueuedReplyBeforeOnStartDoesNotColdBindItsReplacement` rejects
  stale callbacks and checks that only the replacement reaches the panel.
- `aQueuedReplyCannotBypassOfflineSelectionOrReuseAnUnstoppableEngine` checks
  the new voice after cancellation and drops the service if Stop fails.
- `aBlockedMainLooperCannotReviveQueuedSpeechAfterTheDeadline` advances
  the clock with an outstanding start callback and checks that playback
  fails closed when the main queue resumes.

### Prepare an emulator

For the API 34 Android XR preview, the stock image used during testing lacked
an installed English voice. Our fixture used [eSpeak NG 1.52.0](https://github.com/espeak-ng/espeak-ng/releases/tag/1.52.0)
in the disposable guest only. After installing the official Android APK, run
the engine's **Install voice data** action before selecting it as the default.
The action is `android.speech.tts.engine.INSTALL_TTS_DATA` for package
`com.reecedunn.espeak`. Let extraction finish. Launching the engine's settings
activity during initialization crashed that activity on this image. The test
does not download, bundle or configure an engine.

An activity launch does not establish that voice extraction finished.
If the trace shows `offline-english 0` and the emulator's eSpeak log
reports a missing base resource, rerun that setup action, wait for
extraction to finish and confirm that a replay works before restarting
the TTS process for timing. Record setup failures separately.

Run `:app:testDebugUnitTest --tests '*SceneReadbackTest*'` from `meta` for
voice selection, service interruptions and retries. The worker tests hold
one engine during voice selection, then check that a replacement can speak
and a late result cannot start the old answer. They also cover rejection
when both slots are busy and a timeout during setup. These are JVM tests
with a simulated service. For button states run the same task with
`--tests '*ControlPanelScreensTest.companion*'`. These tests exercise
offline voice selection, stale callbacks, timeouts and interruption controls.
Use `--tests '*SceneSpeechTest*'` for synthetic recognition callbacks. These
cover installed regional English, missing language packs, revoked permission
and delayed support callbacks after cancellation. The API 34+ guest also
calls the production dictation guard. The fixture has no microphone permission
and must report `false SERVICE` if the on-device recognizer is missing or
`true PERMISSION` when present. Neither result tests transcription.
Audible playback, microphone input and headset interaction require separate checks.
