#!/usr/bin/env bash
# Sign an Android release APK with the Telos long-term release key on the build Mac.
set -euo pipefail
umask 077
if [[ $# != 2 ]]; then
  echo 'Usage: sign-release.sh <unsigned.apk> <signed.apk>' >&2
  exit 2
fi
INPUT="$1"
OUTPUT="$2"
[[ -f "$INPUT" && ! -e "$OUTPUT" ]] || { echo 'Input missing or output already exists.' >&2; exit 2; }
export JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home}"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}/build-tools/35.0.0"
KEY="$HOME/.android/telos-release/telos-release-v2.p12"
SERVICE=ai.telos.android.release.v2
ACCOUNT="$(id -un)"
EXPECTED=66fd82b96e176008a43dc5245c814533c5c04655df56688f76d1fe15dc18d750
[[ -f "$KEY" ]] || { echo 'Long-term Telos release key missing; do not generate a replacement.' >&2; exit 3; }
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/telos-android-sign.XXXXXX")"
trap 'unset TELOS_ANDROID_SIGNING_PASSWORD; rm -rf "$STAGE"' EXIT
export TELOS_ANDROID_SIGNING_PASSWORD="$(security find-generic-password -a "$ACCOUNT" -s "$SERVICE" -w)"
"$SDK/apksigner" sign --ks "$KEY" --ks-type PKCS12 --ks-key-alias telos-android-release --ks-pass env:TELOS_ANDROID_SIGNING_PASSWORD --key-pass env:TELOS_ANDROID_SIGNING_PASSWORD --out "$STAGE/signed.apk" "$INPUT"
unset TELOS_ANDROID_SIGNING_PASSWORD
ACTUAL=$("$SDK/apksigner" verify --print-certs "$STAGE/signed.apk" | awk '/Signer #1 certificate SHA-256 digest:/ {print $NF}')
[[ "$ACTUAL" == "$EXPECTED" ]] || { echo 'Unexpected certificate; refusing to release.' >&2; exit 4; }
"$SDK/zipalign" -c 4 "$STAGE/signed.apk"
"$SDK/aapt" dump badging "$STAGE/signed.apk" > "$STAGE/badging.txt"
sed -n '1p' "$STAGE/badging.txt"
mv "$STAGE/signed.apk" "$OUTPUT"
chmod 644 "$OUTPUT"
shasum -a 256 "$OUTPUT"
