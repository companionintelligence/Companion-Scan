#!/usr/bin/env bash
# Signs the macOS desktop app, puts it in a signed disk image and, with --notarize, has Apple notarize and staple both.
#
#   scripts/native/sign-macos-app.sh --app <App.app> --dmg <out.dmg> --identity <name | -> \
#     [--keychain <path>] [--notarize [--keychain-profile <notary profile>]]
#
# --identity is a "Developer ID Application: ..." identity in the keychain, or - to sign ad hoc (no publisher and no
# timestamp), which tries the script without a certificate. --notarize needs APPLE_ID, APPLE_PASSWORD (an
# app-specific password) and APPLE_TEAM_ID unless a local notarytool profile is selected.
#
# Every Mach-O file inside the app is signed before the app itself, the innermost first, with the hardened runtime:
# Apple's notary service refuses a bundle holding a binary that lacks it, such as the splat solver beside the app's own.
set -euo pipefail

fail() { echo "::error::$1" >&2; exit 1; }

app="" dmg="" identity="" keychain="" profile="" notarize=false
while [ "$#" -gt 0 ]; do
  case "$1" in
    --app) app="$2"; shift 2 ;;
    --dmg) dmg="$2"; shift 2 ;;
    --identity) identity="$2"; shift 2 ;;
    --keychain) keychain="$2"; shift 2 ;;
    --keychain-profile) profile="${2:?missing notarytool profile}"; shift 2 ;;
    --notarize) notarize=true; shift ;;
    *) fail "unknown argument $1" ;;
  esac
done
[ -d "$app/Contents" ] || fail "--app must name an app bundle, not '$app'"
case "$dmg" in *.dmg) ;; *) fail "--dmg must name a .dmg file, not '$dmg'" ;; esac
[ -n "$identity" ] || fail "--identity is required (- signs ad hoc)"
[ -z "$profile" ] || [ "$notarize" = true ] || fail "--keychain-profile needs --notarize"
if [ "$notarize" = true ]; then
  [ "$identity" != - ] || fail "an ad-hoc signed app cannot be notarized"
  if [ -n "$profile" ]; then
    credentials=(--keychain-profile "$profile")
  else
    for name in APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID; do
      [ -n "${!name:-}" ] || fail "--notarize needs $name"
    done
    credentials=(--apple-id "$APPLE_ID" --password "$APPLE_PASSWORD" --team-id "$APPLE_TEAM_ID")
  fi
  xcrun notarytool history "${credentials[@]}" --output-format json >/dev/null ||
    fail "Apple notary service preflight failed. Check connectivity and credentials before signing."
fi

sign=(codesign --force --sign "$identity")
if [ "$identity" = - ]; then sign+=(--timestamp=none); else sign+=(--timestamp); fi
if [ -n "$keychain" ]; then sign+=(--keychain "$keychain"); fi

main="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist")"
# The Mach-O files inside the app, but for its main executable, deepest first.
# macOS runs this with its own /bin/bash, 3.2, which reads a case pattern's lone ) inside $( ) as the end of the
# substitution: the pattern is written with its opening parenthesis too.
nested="$(find "$app/Contents" -type f -print | while IFS= read -r file; do
  [ "$file" = "$app/Contents/MacOS/$main" ] && continue
  case "$(file -b "$file")" in (Mach-O*) printf '%s\n' "$file" ;; esac
done | awk -F/ '{ print NF "\t" $0 }' | sort -rn | cut -f2-)"
while IFS= read -r file; do
  [ -n "$file" ] || continue
  echo "signing ${file#"$app"/}"
  "${sign[@]}" --options runtime "$file"
done <<<"$nested"
echo "signing $(basename "$app")"
"${sign[@]}" --options runtime "$app"
codesign --verify --deep --strict --verbose=2 "$app"

work="$(mktemp -d)"
trap 'rm -rf "${work:?}"' EXIT

# Notarizes a zip or a disk image, and stops unless Apple accepts it: notarytool's exit status alone does not say.
submit() {
  local result status id
  result="$(xcrun notarytool submit "$1" "${credentials[@]}" --wait --timeout 30m --output-format json || true)"
  echo "$result"
  status="$(printf '%s' "$result" | plutil -extract status raw -o - - 2>/dev/null || true)"
  if [ "$status" != Accepted ]; then
    id="$(printf '%s' "$result" | plutil -extract id raw -o - - 2>/dev/null || true)"
    if [ -n "$id" ]; then xcrun notarytool log "$id" "${credentials[@]}" || true; fi
    fail "Apple did not accept $(basename "$1") for notarization (status: ${status:-none})"
  fi
}

# The app is notarized and stapled before it goes into the image, so a copy dragged out of it opens offline too.
if [ "$notarize" = true ]; then
  ditto -c -k --keepParent "$app" "$work/app.zip"
  submit "$work/app.zip"
  xcrun stapler staple "$app"
  xcrun stapler validate "$app"
  spctl --assess --type execute "$app"
fi

mkdir "$work/image"
ditto "$app" "$work/image/$(basename "$app")"
ln -s /Applications "$work/image/Applications"
mkdir -p "$(dirname "$dmg")"
hdiutil create -volname "$(basename "$app" .app)" -srcfolder "$work/image" -fs HFS+ -format UDZO -ov "$dmg"
"${sign[@]}" "$dmg"
codesign --verify --strict --verbose=2 "$dmg"

if [ "$notarize" = true ]; then
  submit "$dmg"
  xcrun stapler staple "$dmg"
  xcrun stapler validate "$dmg"
  spctl --assess -vvv --type open --context context:primary-signature "$dmg" 2>&1 | tee "$work/spctl.txt"
  grep -q 'source=Notarized Developer ID' "$work/spctl.txt" || fail "Gatekeeper does not see $dmg as a notarized Developer ID disk image"
  echo "signed, notarized and stapled: $dmg"
else
  echo "signed, not notarized: $dmg"
fi
