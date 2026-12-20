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
removes its own package on exit. A pass requires the exact sequence
`first-start → stop → first-pcm → second-start → second-pcm → complete` after
the offline recognizer availability check. An interrupted completion, startup
failure, missing callback or silent synthesis fails the replay. The PCM rows
show the sample rate in Hz, byte count and number of samples with absolute
amplitude above 128. Both turns must contain at least 50 ms of active samples
in 16-bit mono PCM. These counts measure synthesis, including buffered speech
that might never reach a speaker. See [Check.java](Check.java) and [run.sh](run.sh).

The guest also reports `stage` rows with the turn number, elapsed milliseconds
from binding or reuse and the operation or result code. The first turn must
bind the service and the replacement must use the same binding. Both must
check the configured voice on a worker. Use the `init`, `check`, `checked`,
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

To inspect the replacement phrase, supply an unused absolute path with
`VOICE_REPLAY_WAV="$PWD/second.wav"`. The optional export uses Python 3
and `run-as` on the temporary, debuggable test APK. It only writes the
synthetic phrase “Check both ends of the wall.” The APK has no microphone
or network permissions. No sound card or physical headset is required.

For the API 34 Android XR preview, the stock image used during testing lacked
an installed English voice. Our fixture used [eSpeak NG 1.52.0](https://github.com/espeak-ng/espeak-ng/releases/tag/1.52.0)
in the disposable guest only. After installing the official Android APK, run
the engine's **Install voice data** action before selecting it as the default.
The action is `android.speech.tts.engine.INSTALL_TTS_DATA` for package
`com.reecedunn.espeak`. Let extraction finish. Launching the engine's settings
activity during initialization crashed that activity on this image. The test
does not download, bundle or configure an engine.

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
