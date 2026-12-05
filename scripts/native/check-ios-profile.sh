#!/usr/bin/env bash
# Checks that a provisioning profile can sign the App Store build of an app, before Xcode is asked to (macOS only).
#
#   scripts/native/check-ios-profile.sh <decoded profile.plist> <team id> <bundle id> [<certificate SHA-1>]
#
# Decode a .mobileprovision with: security cms -D -i app.mobileprovision -o profile.plist
set -euo pipefail

fail() { echo "::error::the provisioning profile $1" >&2; exit 1; }

profile="${1:?usage: check-ios-profile.sh <profile.plist> <team id> <bundle id> [<certificate SHA-1>]}"
team="${2:?the team id}"
bundle="${3:?the bundle id}"
certificate="${4:-}"
get() { /usr/libexec/PlistBuddy -c "Print :$1" "$profile" 2>/dev/null; }

name="$(get Name || echo '(unnamed)')"
[ "$(get TeamIdentifier:0 || true)" = "$team" ] || fail "\"$name\" belongs to another team than APPLE_TEAM_ID"
appid="$(get Entitlements:application-identifier || true)"
[ "${appid#*.}" = "$bundle" ] || fail "\"$name\" is for ${appid:-no app id}, not for $bundle"
[ "$(get Entitlements:com.apple.developer.kernel.increased-memory-limit || true)" = true ] ||
  fail "\"$name\" does not allow com.apple.developer.kernel.increased-memory-limit, which the app asks for: add the Increased Memory Limit capability to the App ID and make the profile again"
[ "$(get Entitlements:get-task-allow || true)" != true ] || fail "\"$name\" is a development profile (get-task-allow)"
if get ProvisionedDevices > /dev/null || get ProvisionsAllDevices > /dev/null; then
  fail "\"$name\" is not an App Store profile: it is for named devices or for in-house distribution"
fi
expires="$(plutil -extract ExpirationDate raw -o - "$profile")"
[[ "$expires" > "$(date -u +%Y-%m-%dT%H:%M:%SZ)" ]] || fail "\"$name\" expired on $expires"
if [ -n "$certificate" ]; then
  wanted="$(printf '%s' "$certificate" | tr -d ':' | tr 'A-F' 'a-f')"
  count="$(plutil -extract DeveloperCertificates raw -o - "$profile")"
  found=false
  for ((i = 0; i < count; i++)); do
    digest="$(plutil -extract "DeveloperCertificates.$i" raw -o - "$profile" | base64 --decode | shasum -a 1 | cut -d' ' -f1)"
    [ "$digest" != "$wanted" ] || found=true
  done
  [ "$found" = true ] || fail "\"$name\" does not include the distribution certificate in IOS_DIST_CERT_P12_BASE64"
fi
echo "Provisioning profile \"$name\" for $appid, valid until $expires: fits"
