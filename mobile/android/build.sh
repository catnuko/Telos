#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

if [[ -z "${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}" ]]; then
  for candidate in "$HOME/Library/Android/sdk" "$HOME/Android/Sdk"; do
    if [[ -d "$candidate" ]]; then
      export ANDROID_HOME="$candidate"
      break
    fi
  done
fi
if [[ -z "${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}" ]]; then
  printf '%s\n' 'Android SDK is missing. Set ANDROID_HOME or ANDROID_SDK_ROOT after installing SDK platform 35 and build-tools 35.0.0.' >&2
  exit 2
fi

if [[ -z "${JAVA_HOME:-}" || ! -x "${JAVA_HOME}/bin/java" ]]; then
  for candidate in \
    "/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home" \
    "/opt/homebrew/opt/openjdk@17" \
    "/usr/local/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home"; do
    if [[ -x "$candidate/bin/java" ]]; then
      export JAVA_HOME="$candidate"
      break
    fi
  done
fi
if [[ -z "${JAVA_HOME:-}" || ! -x "${JAVA_HOME}/bin/java" ]]; then
  printf '%s\n' 'Set JAVA_HOME to a JDK 17 installation.' >&2
  exit 2
fi

GRADLE_VERSION=8.11.1
if command -v gradle >/dev/null 2>&1; then
  GRADLE="$(command -v gradle)"
else
  CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/telos/gradle-${GRADLE_VERSION}"
  GRADLE="$CACHE/gradle-${GRADLE_VERSION}/bin/gradle"
  if [[ ! -x "$GRADLE" ]]; then
    mkdir -p "$CACHE"
    TMP="$(mktemp -d "${TMPDIR:-/tmp}/telos-gradle.XXXXXX")"
    trap 'rm -rf "$TMP"' EXIT
    curl -fsSL "https://services.gradle.org/distributions/gradle-${GRADLE_VERSION}-bin.zip" -o "$TMP/gradle.zip"
    curl -fsSL "https://services.gradle.org/distributions/gradle-${GRADLE_VERSION}-bin.zip.sha256" -o "$TMP/gradle.sha256"
    EXPECTED="$(tr -d '[:space:]' < "$TMP/gradle.sha256")"
    ACTUAL="$(shasum -a 256 "$TMP/gradle.zip" | cut -d ' ' -f 1)"
    if [[ "$ACTUAL" != "$EXPECTED" ]]; then
      printf '%s\n' 'Gradle archive checksum did not match; refusing to run it.' >&2
      exit 3
    fi
    mkdir "$TMP/unpacked"
    unzip -q "$TMP/gradle.zip" -d "$TMP/unpacked"
    mv "$TMP/unpacked/gradle-${GRADLE_VERSION}" "$CACHE/gradle-${GRADLE_VERSION}"
  fi
fi

"$GRADLE" --no-daemon --stacktrace :app:assembleDebug
APK="$ROOT/app/build/outputs/apk/debug/app-debug.apk"
if [[ ! -s "$APK" ]]; then
  printf '%s\n' "Build returned without an APK at $APK" >&2
  exit 4
fi
shasum -a 256 "$APK"
printf 'APK: %s\n' "$APK"
