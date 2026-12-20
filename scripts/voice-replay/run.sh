#!/usr/bin/env bash
# Run only on an explicitly named, disposable Android emulator with a local
# English TTS voice already installed. No Scan login, camera or microphone.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
src="$PWD"
compiled="$src/../../meta/app/build/tmp/kotlin-classes/debug"
classes="$compiled/com/companionintelligence/scan/quest/scene"
sdk="${ANDROID_HOME:?Missing Android SDK}/platforms/android-34/android.jar"
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/build-tools/${BUILD_TOOLS:-36.0.0}:$PATH"
serial=${1:?Expected emulator serial and AVD name}
name=${2:?Expected AVD name}
output=${VOICE_REPLAY_WAV:-}
lead=${VOICE_REPLAY_LEAD_MS:-0}
load=${VOICE_REPLAY_LOAD:-false}
early=${VOICE_REPLAY_STOP_QUEUED:-false}
[[ $early == true || $early == false ]] || exit 2
[[ $lead =~ ^(0|[1-9][0-9]{0,4})$ && $lead -le 15000 ]] || exit 2
[[ $load == true || $load == false ]] || exit 2
[[ -z $output || ($output == /*.wav && ! -e $output) ]] || { echo "Use a new absolute WAV path" >&2; exit 2; }
[[ $serial =~ ^emulator-[0-9]+$ && $name =~ ^[a-zA-Z0-9_.-]+$ ]] || exit 2
guest() { adb -s "$serial" "$@"; }
matches() {
    [[ $(guest emu avd name | tr -d '\r' | sed -n '1p') == "$name" ]] &&
    [[ $(guest shell getprop ro.kernel.qemu | tr -d '\r') == 1 ]]
}
matches || { echo "Expected emulator unavailable" >&2; exit 2; }
pkg=computer.ci.scan.readbacktest
if guest shell pm path "$pkg" | grep -q '^package:'; then
    echo "Use a clean guest. Already installed: $pkg" >&2
    exit 2
fi
[[ -f $classes/SceneReadback.class ]] || { echo "Build :app:compileDebugKotlin first" >&2; exit 2; }
libs="${GRADLE_USER_HOME:-$HOME/.gradle}/caches/modules-2/files-2.1/org.jetbrains.kotlin/kotlin-stdlib/2.1.20"
kt=$(find "$libs" -name kotlin-stdlib-2.1.20.jar -print -quit)
tmp=$(mktemp -d)
lock="${TMPDIR:-/tmp}/scan-voice-${UID}-$serial.lock"
locked=false
installed=false
cleanup() {
    if $installed && matches; then guest uninstall "$pkg" || true; fi
    if $locked; then rmdir "$lock"; fi
    rm -rf "$tmp"
}
trap cleanup EXIT
mkdir "$lock" || { echo "Another replay is using $serial" >&2; exit 2; }
locked=true
cd "$tmp"
mkdir out dex
javac -source 17 -target 17 -classpath "$sdk:$compiled:$kt" -d out "$src/Check.java"
d8 --min-api 34 --lib "$sdk" --output dex out/computer/ci/scan/readbacktest/*.class \
    "$classes"/SceneReadback*.class "$classes"/SceneSpeech*.class "$classes"/SpeechIssue.class \
    "$classes"/SceneQuestion*.class "$kt"
aapt2 link -I "$sdk" --manifest "$src/AndroidManifest.xml" -o unsigned.apk
(cd dex && zip -q ../unsigned.apk classes.dex)
zipalign 4 unsigned.apk test.apk
keytool -genkeypair -noprompt -keystore temp.jks -storepass android -keypass android \
    -alias simulator -keyalg RSA -validity 2 -dname "CN=Disposable guest"
apksigner sign --ks temp.jks --ks-pass pass:android test.apk
matches
if guest shell pm path "$pkg" | grep -q '^package:'; then
    echo "Guest package appeared during build. Stopping." >&2
    exit 2
fi
guest install --no-incremental test.apk
installed=true
run="$(date +%s)$$"
guest shell am start -n "$pkg/.Check" --el run "$run" --ei lead_ms "$lead" --ez load "$load" --ez stop_queued "$early"
deadline=$((SECONDS + 140))
while (( SECONDS < deadline )); do
    sleep 2
    guest logcat -d -v raw -s ScanVoiceProof:I | awk -v id="$run" '("x" $1)==("x" id) {print substr($0, length(id)+2)}' >events
    awk '$1!="stage" {print $1}' events >steps
    if grep -qE '^(complete|fail)' steps; then break; fi
done
cat events
if [[ $early == true ]]; then
    diff -u <(printf '%s\n' offline-recognizer first-queued stop second-start second-pcm complete) steps
    grep -qE '^stage 1 [0-9]+ queued 0$' events
else
    diff -u <(printf '%s\n' offline-recognizer first-start stop first-pcm second-start second-pcm complete) steps
fi
grep -qE '^offline-recognizer (false SERVICE|true PERMISSION)$' events
grep -qE '^stage 1 [0-9]+ bind$' events
if [[ $load == true ]]; then
    grep -qE '^stage 1 [0-9]+ load$' events
    if [[ $early == false ]]; then grep -qE '^stage 1 [0-9]+ signal$' events; fi
    grep -qE '^stage 2 [0-9]+ signal$' events
fi
awk -v lead="$lead" '$1=="stage" && $2==1 {
    if ($4=="bind") bound=1
    if ($4=="read") { if (lead > 0 && !bound) exit 1; read=1 }
    if (!read && ($4=="queue" || $4=="check" || $4=="synthesis" || $4=="start")) exit 1
} END { if (!read) exit 1 }' events
grep -qE '^stage 2 [0-9]+ reuse$' events
if grep -q ' rebind$' events; then
    grep -qE '^stage 1 [0-9]+ init -1$' events
fi
for turn in 1 2; do
    grep -qE "^stage $turn [0-9]+ check worker$" events
done
if grep -qE ' (check|enumerate) main$' events; then exit 1; fi
if [[ -n $output ]]; then
    matches
    guest exec-out run-as "$pkg" cat files/second.pcm >second.pcm
    python3 - "$output" <<'PY'
from pathlib import Path
import sys, wave
pcm = Path('second.pcm').read_bytes()
_, hz, size, _ = next(line.split() for line in Path('events').read_text().splitlines()
                      if line.startswith('second-pcm '))
if len(pcm) != int(size):
    raise SystemExit("Incomplete PCM export")
with open(sys.argv[1], 'xb') as out, wave.open(out, 'wb') as w:
    w.setparams((1, 2, int(hz), 0, 'NONE', 'not compressed'))
    w.writeframes(pcm)
PY
fi
