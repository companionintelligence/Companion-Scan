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
`first-start → stop → second-start → complete`. An interrupted callback,
startup failure or missing callback fails the replay. See [Check.java](Check.java)
and [run.sh](run.sh). Only fixed example text is used.

For the API 34 Android XR preview, the stock image used during testing lacked
an installed English voice. Our fixture used [eSpeak NG 1.52.0](https://github.com/espeak-ng/espeak-ng/releases/tag/1.52.0)
in the disposable guest only. After installing the official Android APK, run
the engine's **Install voice data** action before selecting it as the default.
The action is `android.speech.tts.engine.INSTALL_TTS_DATA` for package
`com.reecedunn.espeak`. Let extraction finish. Launching the engine's settings
activity during initialization crashed that activity on this image. The test
does not download, bundle or configure an engine.

For the refusal path run `:app:testDebugUnitTest --tests '*SceneReadbackTest*'`
from `meta`. For button states run the same task with
`--tests '*ControlPanelScreensTest.companion*'`. These tests exercise
offline voice selection, stale callbacks, timeouts and interruption controls.
The guest replay observes Android synthesis events. Audible playback, speech
input and interaction inside an actual headset require separate checks.
