#!/usr/bin/env bash
# Checks an iOS archive of the app for what App Store Connect asks of it now, and warns about what it will ask from
# April 2027 (macOS only).
#
#   scripts/native/check-ios-archive.sh <Scan.xcarchive> <version> <build number> [--signed]
#
# --signed also checks the signature, its provisioning profile and the entitlement the app needs.
set -euo pipefail

fail() { echo "::error::the archive's app $1" >&2; exit 1; }

archive="${1:?usage: check-ios-archive.sh <archive> <version> <build> [--signed]}"
version="${2:?the version}"
build="${3:?the build number}"
signed="${4:-}"
app="$archive/Products/Applications/App.app"
info="$app/Info.plist"
[ -f "$info" ] || fail "is missing: no $info"
get() { /usr/libexec/PlistBuddy -c "Print :$1" "$info" 2>/dev/null; }

[ "$(get CFBundleIdentifier)" = com.companionintelligence.scan ] || fail "is $(get CFBundleIdentifier), not com.companionintelligence.scan"
[ "$(get CFBundleShortVersionString)" = "$version" ] || fail "is version $(get CFBundleShortVersionString), not $version"
[ "$(get CFBundleVersion)" = "$build" ] || fail "is build $(get CFBundleVersion), not $build"
minimum="$(get MinimumOSVersion)"
[ "${minimum%%.*}" -ge 15 ] || fail "supports iOS $minimum: App Store Connect asks for 15 or later from April 2027"
get UILaunchStoryboardName > /dev/null || get UILaunchScreen > /dev/null || fail "has no launch screen key"
get UIApplicationSceneManifest > /dev/null || fail "does not use the UIScene life cycle"
[ "$(get ITSAppUsesNonExemptEncryption)" = false ] || fail "does not declare ITSAppUsesNonExemptEncryption false"
[ -f "$app/PrivacyInfo.xcprivacy" ] || fail "holds no PrivacyInfo.xcprivacy"
sdk="$(get DTSDKName)"
major="${sdk#iphoneos}"
major="${major%%.*}"
[[ "$major" =~ ^[0-9]+$ ]] || fail "was not built with an iphoneos SDK: $sdk"
[ "$major" -ge 26 ] || fail "was built with $sdk: App Store Connect asks for the iOS 26 SDK or later"
[ "$major" -ge 27 ] || echo "::warning::built with $sdk. From April 2027 App Store Connect asks for the iOS 27 SDK: run with runner xcode-27."

if [ "$signed" = --signed ]; then
  codesign --verify --deep --strict "$app" || fail "does not verify"
  [ -f "$app/embedded.mobileprovision" ] || fail "holds no provisioning profile"
  codesign -d --entitlements - --xml "$app" 2>/dev/null | plutil -extract 'com\.apple\.developer\.kernel\.increased-memory-limit' raw -o - - |
    grep -qx true || fail "is signed without com.apple.developer.kernel.increased-memory-limit"
fi
echo "App $version ($build), built with $sdk for iOS $minimum and later: fits"
