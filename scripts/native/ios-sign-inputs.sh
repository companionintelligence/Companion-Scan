#!/usr/bin/env bash
# Adds to a fresh checkout what the signed archive of the iOS app needs and git does not hold, so that every tracked
# file the sign job builds from is its own checkout's (.github/workflows/ios-release.yml).
#
#   scripts/native/ios-sign-inputs.sh <the build job's tarball>
#
# - What the web build and `cap sync` made, from the build job's tarball: public/, capacitor.config.json and config.xml
#   of mobile/ios/App/App. A tarball with anything else in it, or with a link, is refused.
# - The Capacitor plugins that CapApp-SPM/Package.swift takes from mobile/node_modules, each from the URL in
#   mobile/package-lock.json, and only with the SHA-512 recorded there. The build job's copies are not used: Xcode runs
#   their Package.swift, and a script of one of that job's dependencies could have rewritten them. No npm command runs,
#   and no install script.
#
# Needs curl, jq, openssl and tar.
set -euo pipefail

fail() { echo "::error::$1" >&2; exit 1; }

tarball="${1:?usage: ios-sign-inputs.sh <the tarball of the build job>}"
tarball="$(cd "$(dirname "$tarball")" && pwd)/$(basename "$tarball")"
cd "$(dirname "$0")/../.."
app=mobile/ios/App/App
spm=mobile/ios/App/CapApp-SPM/Package.swift
lock=mobile/package-lock.json

work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/ios-sign-inputs.XXXXXX")"
trap 'rm -rf "$work"' EXIT

# Unpacked aside first: nothing reaches the checkout before all of it has been looked at.
mkdir "$work/made"
tar -xzf "$tarball" -C "$work/made"
more="$(find "$work/made" -mindepth 1 -maxdepth 1 ! -name public ! -name capacitor.config.json ! -name config.xml)"
[ -z "$more" ] || fail "the build job's tarball holds more than the build makes: $more"
links="$(find "$work/made" ! -type d \( ! -type f -o -links +1 \))"
[ -z "$links" ] || fail "the build job's tarball holds a link or a special file: $links"
[ -d "$work/made/public" ] && [ -f "$work/made/capacitor.config.json" ] && [ -f "$work/made/config.xml" ] ||
  fail "the build job's tarball lacks public/, capacitor.config.json or config.xml"
for name in public capacitor.config.json config.xml; do
  [ ! -e "$app/$name" ] || fail "$app/$name is there already: this runs in a fresh checkout"
done
mv "$work/made/public" "$work/made/capacitor.config.json" "$work/made/config.xml" "$app/"

plugins="$(sed -n 's|^ *\.package(.*path: "\.\./\.\./\.\./\(node_modules/[^"]*\)".*|\1|p' "$spm")"
while IFS= read -r entry; do
  [ -n "$entry" ] || continue
  url="$(jq -er --arg entry "$entry" '.packages[$entry].resolved // empty' "$lock")" || fail "$lock has no URL for $entry"
  want="$(jq -er --arg entry "$entry" '.packages[$entry].integrity // empty' "$lock")" || fail "$lock has no integrity for $entry"
  [ ! -e "mobile/$entry" ] || fail "mobile/$entry is there already: this runs in a fresh checkout"
  curl --fail --silent --show-error --location --retry 3 --output "$work/plugin.tgz" "$url"
  got="sha512-$(openssl dgst -sha512 -binary "$work/plugin.tgz" | openssl base64 -A)"
  [ "$got" = "$want" ] || fail "$url is not the $entry that $lock records: it is $got"
  mkdir -p "mobile/$entry"
  tar -xzf "$work/plugin.tgz" -C "mobile/$entry" --strip-components 1
  echo "mobile/$entry from $url"
done <<< "$plugins"
