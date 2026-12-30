#!/usr/bin/env bash
# Only the separate debug package. Never overwrite the release app or touch its files.
set -euo pipefail
: "${ANDROID_SERIAL:?Set ANDROID_SERIAL to the QA emulator or test handset}"
: "${SCAN_RECOGNITION_DIR:?Set SCAN_RECOGNITION_DIR to the absolute evaluation directory}"
: "${SCAN_RECOGNITION_MODEL:?Set SCAN_RECOGNITION_MODEL to the local ONNX file}"
cd "$(dirname "$0")/../.."
app=com.companionintelligence.scan.modestest
adb shell am force-stop "$app"
adb shell -T run-as "$app" dd of=no_backup/labels.json bs=65536 < scripts/recognition/labels.json
adb shell -T run-as "$app" dd of=no_backup/detector.onnx bs=65536 < "$SCAN_RECOGNITION_MODEL"
adb shell run-as "$app" chmod 600 no_backup/detector.onnx no_backup/labels.json
adb shell am start -W -n "$app"/com.companionintelligence.scan.MainActivity
for i in {1..60}; do
    pid=$(adb shell pidof "$app" || true)
    if [[ -n "$pid" ]] && adb shell cat /proc/net/unix | grep -q "webview_devtools_remote_${pid}"; then
        sleep 4
        exec node scripts/native/test-android-modes.mjs
    fi
    sleep 1
done
echo "Scan QA WebView did not start" >&2
exit 1
