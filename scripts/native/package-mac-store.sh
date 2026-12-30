#!/bin/bash
# Run on the signing Mac against the universal Editor app. Stage a copy. Never upload.
set -euo pipefail
[ "$#" -eq 3 ] || { echo "Usage: $0 Editor.app distribution.provisionprofile output.pkg" >&2; exit 2; }
: "${MAS_APP_IDENTITY:?Set the Mac App Store application signing identity}"
: "${MAS_INSTALLER_IDENTITY:?Set the Mac Installer Distribution identity}"
: "${MAS_TEAM_ID:?Set the distribution team ID}"
: "${MAS_BUILD:?Set a fresh App Store Connect build number}"
[[ "$(uname -s)" == Darwin && -d "$1" && -f "$2" && "$3" == *.pkg && ! -e "$3" ]] || exit 2
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
app="$work/$(basename "$1")"
ditto "$1" "$app"
info="$app/Contents/Info.plist"
main="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$info")"
[[ "$(basename "$main")" == "$main" ]] || exit 1
# Verify each slice separately. Some versions of lipo parse a second architecture as another input.
for arch in x86_64 arm64; do
  lipo "$app/Contents/MacOS/$main" -verify_arch "$arch"
done
security cms -D -i "$2" -o "$work/profile.plist"
python3 "$(dirname "$0")/mac-store-entitlements.py" "$info" "$work/profile.plist" "$work"
cp "$2" "$app/Contents/embedded.provisionprofile"
plutil -replace CFBundleVersion -string "$MAS_BUILD" "$info"
while IFS= read -r -d '' binary; do
  [[ "$binary" != "$app/Contents/MacOS/$main" ]] || continue
  case "$(file -b "$binary")" in
    *Mach-O*executable*) codesign --force --sign "$MAS_APP_IDENTITY" --entitlements "$work/helper.plist" "$binary" ;;
    *Mach-O*) codesign --force --sign "$MAS_APP_IDENTITY" "$binary" ;;
  esac
done < <(find "$app/Contents" -depth -type f -print0)
codesign --force --sign "$MAS_APP_IDENTITY" --entitlements "$work/app.plist" "$app"
codesign --verify --deep --strict --verbose=2 "$app"
codesign -d --entitlements :- "$app" > "$work/signed.plist"
codesign -d --extract-certificates "$work/signer" "$app"
python3 "$(dirname "$0")/mac-store-entitlements.py" "$info" "$work/profile.plist" "$work" --verify
xcrun productbuild --sign "$MAS_INSTALLER_IDENTITY" --component "$app" /Applications "$work/Editor.pkg"
pkgutil --check-signature "$work/Editor.pkg"
cp -n "$work/Editor.pkg" "$3"
