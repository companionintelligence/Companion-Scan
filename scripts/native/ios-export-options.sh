#!/usr/bin/env bash
# Writes the export options of the iOS app from mobile/ios/ExportOptions.template.plist (macOS only, for PlistBuddy).
#
#   scripts/native/ios-export-options.sh --team <team id> --profile <profile UUID> [--destination export|upload] --out <plist>
set -euo pipefail

fail() { echo "::error::$1" >&2; exit 1; }

team="" profile="" destination=export out=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --team) team="$2"; shift 2 ;;
    --profile) profile="$2"; shift 2 ;;
    --destination) destination="$2"; shift 2 ;;
    --out) out="$2"; shift 2 ;;
    *) fail "unknown argument $1" ;;
  esac
done
[[ "$team" =~ ^[A-Z0-9]{10}$ ]] || fail "--team must be a 10 character Apple team id"
[[ "$profile" =~ ^[0-9A-Fa-f-]{36}$ ]] || fail "--profile must be a provisioning profile's UUID"
case "$destination" in export | upload) ;; *) fail "--destination is export or upload" ;; esac
[ -n "$out" ] || fail "--out is required"

template="$(cd "$(dirname "$0")/../.." && pwd)/mobile/ios/ExportOptions.template.plist"
cp "$template" "$out"
/usr/libexec/PlistBuddy -c "Set :teamID $team" -c "Set :destination $destination" \
  -c "Set :provisioningProfiles:com.companionintelligence.scan $profile" "$out"
if grep -qE '>(TEAM_ID|PROFILE_UUID)<' "$out"; then fail "a placeholder of the template was left in $out"; fi
