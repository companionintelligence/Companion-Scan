#!/usr/bin/env bash
set -euo pipefail
test "$GITHUB_ACTIONS" = true
shopt -s nullglob
files=(packages/*.dmg packages/dmg/*.dmg)
test "${#files[@]}" = 1
dmg=${files[0]}
shasum -a 256 "$dmg"
if [[ "$SIGNED" == true ]]; then xcrun stapler validate "$dmg"; fi
point=$(mktemp -d)
hdiutil attach -readonly -nobrowse -mountpoint "$point" "$dmg"
trap 'hdiutil detach "$point"' EXIT
app="$RUNNER_TEMP/Companion Scan Editor.app"
ditto "$point/Companion Scan Editor.app" "$app"
codesign --verify --deep --strict "$app"
test "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" = "$(node -p 'require("./desktop/package.json").version')"
exe=$(plutil -extract CFBundleExecutable raw "$app/Contents/Info.plist")
lipo "$app/Contents/MacOS/$exe" -verify_arch x86_64 arm64
test -s "$app/Contents/Resources/web/viewer.html"
if [[ "$SIGNED" == true ]]; then spctl --assess --type execute "$app"; fi
"$app/Contents/MacOS/$exe" &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; hdiutil detach "$point"' EXIT
sleep 8
kill -0 "$pid"
