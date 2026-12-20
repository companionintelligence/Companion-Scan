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
installed=false
cleanup() {
    if $installed && matches; then guest uninstall "$pkg" || true; fi
    rm -rf "$tmp"
}
trap cleanup EXIT
cd "$tmp"
mkdir out dex
javac -source 17 -target 17 -classpath "$sdk:$compiled:$kt" -d out "$src/Check.java"
d8 --min-api 30 --lib "$sdk" --output dex out/computer/ci/scan/readbacktest/*.class "$classes"/SceneReadback*.class "$kt"
aapt2 link -I "$sdk" --manifest "$src/AndroidManifest.xml" -o unsigned.apk
(cd dex && zip -q ../unsigned.apk classes.dex)
zipalign 4 unsigned.apk test.apk
keytool -genkeypair -noprompt -keystore temp.jks -storepass android -keypass android \
    -alias simulator -keyalg RSA -validity 2 -dname "CN=Disposable guest"
apksigner sign --ks temp.jks --ks-pass pass:android test.apk
matches
guest install --no-incremental test.apk
installed=true
run="$(date +%s)$$"
guest shell am start -n "$pkg/.Check" --el run "$run"
deadline=$((SECONDS + 140))
while (( SECONDS < deadline )); do
    sleep 2
    guest logcat -d -v raw -s ScanVoiceProof:I | awk -v id="$run" '$1==id {print $2}' >steps
    if grep -qE '^(complete|fail)' steps; then break; fi
done
cat steps
diff -u <(printf '%s\n' first-start stop second-start complete) steps
