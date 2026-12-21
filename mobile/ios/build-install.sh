#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
BUNDLE_ID="${PRODUCT_BUNDLE_IDENTIFIER:-top.bookmarksync.telos.mobile}"

xcodegen generate --spec project.yml --project .
xcodebuild -quiet -project TelosMobile.xcodeproj -scheme TelosMobile -configuration Debug \
  -sdk iphonesimulator -derivedDataPath build CODE_SIGNING_ALLOWED=NO PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE_ID" build
APP="$ROOT/build/Build/Products/Debug-iphonesimulator/TelosMobile.app"
[[ -d "$APP" ]] || { printf 'Simulator app was not produced: %s\n' "$APP" >&2; exit 2; }
if xcrun simctl list devices booted | grep -q '(Booted)'; then
  xcrun simctl install booted "$APP"
  xcrun simctl launch booted "$BUNDLE_ID"
  printf 'Installed and launched TelosMobile (%s) on the booted simulator.\n' "$BUNDLE_ID"
else
  printf 'No booted simulator. App built at: %s\n' "$APP"
  printf 'Boot a simulator, then run: xcrun simctl install booted "%s"\n' "$APP"
fi
