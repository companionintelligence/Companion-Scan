#!/bin/sh
# Instrumented tests of the Quest app on a plain Android emulator (an android-34 google_apis arm64-v8a system image).
# The immersive activity and the Spatial SDK cannot run there, so app/src/androidTest drives only what needs neither:
# the pinched object's picture, the bundled detector, a capture fed synthetic camera frames, and the describe request.
#
#   meta/emulator-tests.sh emulator-5554 [--photos DIR] [--server URL --cert FILE]
#
# Start the emulator first. ANDROID_HOME (or adb on PATH) and a JDK are needed, as for the app's build
# (meta/README.md). The script builds the debug app and its test APK with Gradle --offline, installs both on that
# emulator, copies the photos into the app's private storage, runs every test with am instrument, prints what they
# report, and uninstalls what it installed (an app already there is updated and stays). It takes only a serial that
# starts with "emulator-", so it never touches a headset or a phone.
#
# --photos DIR   A folder holding astronaut.png (a person's head and shoulders) and coffee.png (a cup, no people).
#                Without them the tests that need a photo are skipped. No photo is part of this repository.
# --server URL   A Scan server with sign-in off and a local vision model, at its HTTPS address as the emulator
#                reaches it: 10.0.2.2 is the computer running the emulator.
# --cert FILE    That server's certificate (PEM), which must name the address. For the self-signed one the server
#                makes, from the repository root:
#                    HTTPS_PORT=8443 TLS_HOSTS=10.0.2.2 node server/main.ts
#                    meta/emulator-tests.sh emulator-5554 --server https://10.0.2.2:8443/ --cert .runtime/tls/cert.pem
#                Without --server and --cert the describe test is skipped.
set -eu

app=com.companionintelligence.scan.quest
tests=$app.test

usage() {
    echo "usage: $0 emulator-NNNN [--photos DIR] [--server https://HOST:PORT/ --cert FILE]" >&2
    exit 2
}

serial=${1:-}
case "$serial" in
    emulator-*) shift ;;
    *) echo "Only an emulator is accepted (an adb serial emulator-NNNN), not '$serial'." >&2; usage ;;
esac

photos=
server=
cert=
while [ $# -gt 0 ]; do
    [ $# -ge 2 ] || usage
    case "$1" in
        --photos) photos=$2 ;;
        --server) server=$2 ;;
        --cert) cert=$2 ;;
        *) usage ;;
    esac
    shift 2
done
[ -z "$photos" ] || [ -d "$photos" ] || { echo "There is no folder $photos." >&2; exit 2; }
if [ -n "$server$cert" ]; then
    # am instrument's arguments pass through the emulator's shell, so the address is kept to plain characters.
    case "$server" in
        *[!A-Za-z0-9._:/-]*) echo '--server has a character this script does not pass on.' >&2; exit 2 ;;
        https://*) ;;
        *) echo '--cert goes with --server, an https:// address.' >&2; exit 2 ;;
    esac
    [ -f "$cert" ] || { echo "--server goes with --cert, the server's certificate file (PEM)." >&2; exit 2; }
fi

meta=$(cd "$(dirname "$0")" && pwd)
adb=${ANDROID_HOME:+$ANDROID_HOME/platform-tools/adb}
[ -x "$adb" ] || adb=$(command -v adb) || { echo 'adb was not found: set ANDROID_HOME.' >&2; exit 2; }
[ "$("$adb" -s "$serial" get-state 2>/dev/null)" = device ] || { echo "$serial is not running." >&2; exit 2; }
[ "$("$adb" -s "$serial" shell getprop sys.boot_completed </dev/null | tr -d '\r')" = 1 ] ||
    { echo "$serial has not finished booting." >&2; exit 2; }

(cd "$meta" && ./gradlew --offline :app:assembleDebug :app:assembleDebugAndroidTest)

# An app that was there before has to survive the run, so a list that cannot be read stops it here.
packages=$("$adb" -s "$serial" shell pm list packages </dev/null) ||
    { echo "Cannot list the apps on $serial." >&2; exit 2; }
installed() {
    printf '%s\n' "$packages" | tr -d '\r' | grep -qx "package:$1"
}
had_app=false
had_tests=false
if installed "$app"; then had_app=true; fi
if installed "$tests"; then had_tests=true; fi

log=$(mktemp)
cleanup() {
    rm -f "$log"
    if [ "$had_app" = true ]; then
        "$adb" -s "$serial" shell run-as "$app" rm -rf files/androidTest-photos </dev/null || true
    else
        "$adb" -s "$serial" uninstall "$app" >/dev/null 2>&1 || true
    fi
    if [ "$had_tests" = false ]; then
        "$adb" -s "$serial" uninstall "$tests" >/dev/null 2>&1 || true
    fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM

"$adb" -s "$serial" install -r -t "$meta/app/build/outputs/apk/debug/app-debug.apk"
"$adb" -s "$serial" install -r -t "$meta/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk"

# The photos go into the app's own files, which its instrumentation reads with no permission.
copied=false
if [ -n "$photos" ]; then
    for name in astronaut.png coffee.png; do
        if [ ! -f "$photos/$name" ]; then
            echo "No $name in the photo folder: the tests that need it are skipped."
            continue
        fi
        file=files/androidTest-photos/$name
        "$adb" -s "$serial" shell -T "run-as $app sh -c 'mkdir -p files/androidTest-photos && cat > $file'" \
            <"$photos/$name"
        size=$("$adb" -s "$serial" shell run-as "$app" stat -c %s "$file" </dev/null | tr -d '\r')
        [ "$size" -eq "$(wc -c <"$photos/$name")" ] || { echo "$name did not reach the emulator whole." >&2; exit 1; }
        copied=true
    done
fi

set --
[ "$copied" = false ] || set -- "$@" -e photoDir "/data/data/$app/files/androidTest-photos"
[ -z "$server" ] || set -- "$@" -e scanServer "$server" -e scanCert "$(base64 <"$cert" | tr -d '\n')"
"$adb" -s "$serial" shell am instrument -w "$@" "$tests/androidx.test.runner.AndroidJUnitRunner" </dev/null 2>&1 |
    tee "$log"

# am instrument succeeds whatever the tests did, so its words say how the run went.
if grep -qE 'FAILURES!!!|INSTRUMENTATION_FAILED|INSTRUMENTATION_ABORTED|Process crashed' "$log" ||
    ! grep -q '^OK (' "$log"; then
    echo 'The instrumented tests did not pass.' >&2
    exit 1
fi
