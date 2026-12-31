#!/usr/bin/env bash
# Signs a release APK with the key in the environment, or with a throwaway one made for the run, checks the result and
# prints whose certificate signed it. The APK carries APK Signature Scheme v2 and v3, as Google Play and Meta ask. The
# check reads it as an Android 7.0 (API 24) device would, since for a newer minimum apksigner verify reports v3 alone.
#
#   scripts/native/sign-apk.sh [--throwaway] <unsigned.apk> <signed.apk>
#
# Without --throwaway: SIGN_KEYSTORE (a path), SIGN_STORE_PASSWORD, SIGN_KEY_ALIAS and SIGN_KEY_PASSWORD. The passwords
# reach apksigner and keytool by the names of their environment variables, never on a command line.
# ANDROID_BUILD_TOOLS (default $ANDROID_HOME/build-tools/35.0.0) holds apksigner and zipalign: from 35, apksigner keeps
# the native libraries on 16 KB boundaries. On Windows, run it in Git Bash.
set -euo pipefail

fail() { echo "::error::$1" >&2; exit 1; }

throwaway=false
if [ "${1:-}" = --throwaway ]; then
  throwaway=true
  shift
fi
[ "$#" -eq 2 ] || fail "usage: sign-apk.sh [--throwaway] <unsigned.apk> <signed.apk>"
unsigned="$1"
signed="$2"
[ -f "$unsigned" ] || fail "no such file: $unsigned"
tools="${ANDROID_BUILD_TOOLS:-${ANDROID_HOME:?set ANDROID_HOME or ANDROID_BUILD_TOOLS}/build-tools/35.0.0}"
apksigner=("$tools/apksigner")
if [ ! -x "$tools/apksigner" ]; then
  # On Windows it is a .bat file, which cannot be started from here when its folder and an argument both hold a space.
  # The jar that it runs can.
  [ -f "$tools/lib/apksigner.jar" ] || fail "no apksigner in $tools"
  apksigner=("${JAVA_HOME:+$JAVA_HOME/bin/}java" -jar "$tools/lib/apksigner.jar")
fi

work="$(mktemp -d)"
trap 'rm -rf "${work:?}"' EXIT

if [ "$throwaway" = true ]; then
  SIGN_KEYSTORE="$work/throwaway.p12"
  SIGN_KEY_ALIAS=throwaway
  SIGN_STORE_PASSWORD="$(openssl rand -hex 24)"
  SIGN_KEY_PASSWORD="$SIGN_STORE_PASSWORD"
  export SIGN_STORE_PASSWORD SIGN_KEY_PASSWORD
  keytool -genkeypair -keystore "$SIGN_KEYSTORE" -storetype PKCS12 -alias "$SIGN_KEY_ALIAS" -keyalg RSA -keysize 3072 \
    -validity 10000 -storepass:env SIGN_STORE_PASSWORD -keypass:env SIGN_KEY_PASSWORD \
    -dname "CN=Companion Scan test build (throwaway key)"
fi
for name in SIGN_KEYSTORE SIGN_STORE_PASSWORD SIGN_KEY_ALIAS SIGN_KEY_PASSWORD; do
  [ -n "${!name:-}" ] || fail "$name is empty"
done
export SIGN_STORE_PASSWORD SIGN_KEY_PASSWORD

mkdir -p "$(dirname "$signed")"
"${apksigner[@]}" sign --ks "$SIGN_KEYSTORE" --ks-key-alias "$SIGN_KEY_ALIAS" \
  --ks-pass env:SIGN_STORE_PASSWORD --key-pass env:SIGN_KEY_PASSWORD --v2-signing-enabled true --v4-signing-enabled false \
  --out "$signed" "$unsigned"
"${apksigner[@]}" verify --min-sdk-version 24 --verbose --print-certs "$signed" > "$work/verify.txt" ||
  { cat "$work/verify.txt"; fail "$signed does not verify"; }
grep -q 'Verified using v2 scheme (APK Signature Scheme v2): true' "$work/verify.txt" ||
  fail "$signed is not signed with APK Signature Scheme v2"
"$tools/zipalign" -c -P 16 4 "$signed" || fail "$signed lost its alignment for 16 KB pages"
grep 'certificate SHA-256 digest' "$work/verify.txt"
