#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
xcodegen generate --spec project.yml --project .
xcodebuild -project FreehandMobile.xcodeproj -scheme FreehandMobile -configuration Debug \
  -sdk iphonesimulator -derivedDataPath build CODE_SIGNING_ALLOWED=NO build
APP="$ROOT/build/Build/Products/Debug-iphonesimulator/FreehandMobile.app"
[[ -d "$APP" ]] || { printf 'Simulator app was not produced: %s\n' "$APP" >&2; exit 2; }
if xcrun simctl list devices booted | grep -q '(Booted)'; then
  xcrun simctl install booted "$APP"
  xcrun simctl launch booted org.freehand.mobile
  printf 'Installed and launched on the booted simulator.\n'
else
  printf 'No booted simulator. App built at: %s\n' "$APP"
  printf 'Boot a simulator, then run: xcrun simctl install booted "%s"\n' "$APP"
fi
