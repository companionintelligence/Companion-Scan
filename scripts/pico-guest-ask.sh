#!/usr/bin/env bash
# Rehearse Ask on a throwaway PICO OS 6.3 guest. No device selection or fallback to shared ADB.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
fail() { printf 'PICO rehearsal stopped. %s\n' "$*" >&2; exit 1; }
[[ $# == 2 ]] || fail "Usage: bash scripts/pico-guest-ask.sh DISPOSABLE_AVD NEW_OUTPUT_DIR"
avd=$1
[[ $avd =~ ^[a-zA-Z0-9_-]+$ ]] || fail "Invalid AVD name."
[[ $(uname -s) == Darwin ]] || fail "This runner checks the macOS PICO Emulator process."
for tool in adb pico-cli jq node lsof; do command -v "$tool" >/dev/null || fail "Missing $tool."; done
root="$HOME/.pico/6.3/emulator"
ini="$HOME/.pico/avd/$avd.avd/config.ini"
[[ -x $root/emulator && -f $ini ]] || fail "Expected PICO 6.3 and a prepared disposable AVD."
# Require a single setting per sensor. Never use webcam or host audio inputs.
setting() { awk -F ' *= *' -v k="$1" '$1==k{print $2}' "$ini"; }
[[ $(setting hw.camera.back) == virtualscene && $(setting hw.camera.front) == emulated ]] ||
  fail "Set the rear camera to virtualscene and front camera to emulated."
[[ $(setting hw.audioInput) =~ ^(no|false)$ ]] || fail "Disable the AVD microphone."
mkdir -- "$2"
out=$(cd "$2" && pwd -P)
echo "Writing guest evidence to $out"
TAILSCALE_HOSTNAME=localhost VITE_DISABLE_PWA=1 API_TARGET=http://127.0.0.1:59563 \
  node node_modules/vite/bin/vite.js build --outDir "$out/site" >"$out/build.log" 2>&1 ||
  fail "See $out/build.log. Run npm run postinstall if the packaged runtime assets are missing."
# PICO's launcher inserts camera/audio defaults. Override both cameras and disable audio explicitly.
export ANDROID_SERIAL=emulator-5596 ADB_SERVER_SOCKET=tcp:26347 ANDROID_ADB_SERVER_PORT=26347 ADB_MDNS_AUTO_CONNECT=0
unset PICO_CLI_DEVICE ADB_SERIAL
listener() { lsof -nP -iTCP:"$1" -sTCP:LISTEN -t || true; }
for port in 26347 5596 5597 59339 20178; do
  [[ -z $(listener "$port") ]] || fail "Port $port is already in use."
done
if pgrep -f '/PICO Emulator[.]app/Contents/MacOS/qemu-system-' >/dev/null; then fail "A PICO guest is already running."; fi
server=
guest=
owned() {
  local command
  [[ -n $server && $(listener 26347) == "$server" && -n $guest ]] &&
    command=$(ps -p "$guest" -o command=) &&
    [[ $command == *"/PICO Emulator.app/Contents/MacOS/qemu-system-"* &&
       $command == *"-avd $avd -sysdir $root/system-images/system-images -port 5596 -no-audio -camera-back virtualscene -camera-front emulated -cores 3 -no-snapshot -read-only" ]]
}
ready() {
  owned && pico-cli emulator status --adb-device "$ANDROID_SERIAL" --format json >"$out/status.json" &&
    jq -e --arg id "$ANDROID_SERIAL" --arg avd "$avd" --argjson pid "$guest" '
      .data | .adbOnline and .adbDeviceId==$id and .state.bootCompleted and .state.avd==$avd and
      .state.pid==$pid and any(.candidates[]; .isPico and .device=="pico_spaceos_oversea_emulator_arm64")
    ' "$out/status.json" >/dev/null
}
cleanup() {
  set +e
  if ready; then
    pico-cli emulator stop --adb-device "$ANDROID_SERIAL" --format json >"$out/stop.json"
  fi
  if [[ -n $guest ]] && grep -Fxq "$guest" <<< "$(jobs -pr)"; then
    # A startup failure may happen before the guest appears in CLI status.
    kill -TERM "$guest" 2>/dev/null
  fi
  if [[ -n $server && $(listener 26347) == "$server" ]]; then adb -P 26347 kill-server; fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM
adb -P 26347 --one-device scan-emulator-only-do-not-attach-usb start-server
server=$(listener 26347)
[[ $server =~ ^[0-9]+$ ]] || fail "Could not own a private ADB server."
pico-cli emulator status --adb-device "$ANDROID_SERIAL" --format json >"$out/preflight.json"
jq -e '.data.processRunning == false and .data.adbOnline == false' "$out/preflight.json" >/dev/null || fail "Guest slot busy."
pico-cli emulator list --format json | jq -e --arg avd "$avd" 'any(.data.avds[]; .name==$avd)' >/dev/null || fail "Unknown AVD."
ANDROID_AVD_HOME="$HOME/.pico/avd" ANDROID_HOME="$root/system-images" ANDROID_SDK_ROOT="$root/system-images" \
  nice -n 10 "$root/emulator" -avd "$avd" -sysdir "$root/system-images/system-images" -port 5596 \
  -no-audio -camera-back virtualscene -camera-front emulated -cores 3 -no-snapshot -read-only >"$out/boot.log" 2>&1 &
guest=$!
for _ in {1..60}; do
  if ready; then break; fi
  kill -0 "$guest" 2>/dev/null || fail "Guest exited. Check boot.log."
  sleep 2
done
guest_shell() {
  ready || fail "Lost the verified disposable guest."
  pico-cli shell --device "$ANDROID_SERIAL" -- "$@"
}
[[ $(guest_shell getprop sys.boot_completed | tr -d '\r') == 1 ]] || fail "Guest not ready."
[[ $(guest_shell getprop ro.product.device | tr -d '\r') == pico_spaceos_oversea_emulator_arm64 ]] ||
  fail "Unexpected guest model."
# API 36's spatial permission dialog can ignore simulated taps. Set only the
# browser's two virtual sensor permissions before launch. Origin prompts remain.
permissions() {
  guest_shell sh -c 'dumpsys package com.picoxr.browser | grep -E "permission[.](CAMERA|HAND_TRACKING|RECORD_AUDIO|EYE_TRACKING): granted="'
}
permissions >"$out/before.txt"
guest_shell pm grant com.picoxr.browser android.permission.CAMERA
guest_shell pm grant com.picoxr.browser com.picovr.permission.HAND_TRACKING
permissions >"$out/after.txt"
for grant in android.permission.CAMERA:true com.picovr.permission.HAND_TRACKING:true android.permission.RECORD_AUDIO:false com.picovr.permission.EYE_TRACKING:false; do
  grep -Fq "${grant%:*}: granted=${grant#*:}" "$out/after.txt" || fail "Unexpected guest permission. See after.txt."
done
guest_shell am start -W -a android.intent.action.VIEW -d https://127.0.0.1:59564/webxr.html \
  -n com.picoxr.browser/com.google.android.apps.chrome.IntentDispatcher \
  --esn android.support.customtabs.extra.SESSION >"$out/launch.log"
grep -q '^Status: ok' "$out/launch.log" || fail "PICO Browser launch failed."
sleep 3
pid=$(guest_shell pidof com.picoxr.browser | tr -d '\r')
[[ $pid =~ ^[0-9]+$ ]] || fail "PICO Browser PID unavailable."
guest_shell cat /proc/net/unix | grep -F "weblayer_devtools_remote_$pid" >/dev/null || fail "No guest browser debugging socket."
ready || fail "Lost the guest."
[[ -z $(listener 59339) ]] || fail "Forward port in use."
pico-cli adb forward --device "$ANDROID_SERIAL" tcp:59339 "localabstract:weblayer_devtools_remote_$pid"
node tests/support/rehearse-pico-guest.mjs "$out" "$guest" "$avd" "$server"
echo "Ask reached Save preview. See $out/result.json."
