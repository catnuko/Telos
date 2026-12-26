#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

if [[ -f "$ROOT/.env.local" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env.local"
  set +a
fi

UDID="${1:-}"
if [[ -z "$UDID" ]]; then
  UDID="$(xcrun devicectl list devices 2>/dev/null | awk '/physical/ && (/connected/ || /available/) {for(i=1;i<=NF;i++) if ($i ~ /^[0-9A-F-]{20,}$/) {print $i; exit}}')"
fi
if [[ -z "$UDID" ]]; then
  printf '未检测到已连接的真机 iPhone，请检查数据线/局域网连接并解锁手机。\n' >&2
  exit 1
fi

TEAM_ID="${DEVELOPMENT_TEAM:-}"
if [[ -z "$TEAM_ID" ]]; then
  printf '请先配置 Apple 开发者签名团队 ID（例如创建 mobile/ios/.env.local 写入 DEVELOPMENT_TEAM=你的TeamID）。\n' >&2
  exit 1
fi

BUNDLE_ID="${PRODUCT_BUNDLE_IDENTIFIER:-ai.telos.mobile}"

LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true)"
PORT="${TELOS_PORT:-8787}"
if [[ -n "$LAN_IP" ]]; then
  DEFAULT_URL="http://${LAN_IP}:${PORT}"
else
  HOST_LOCAL="$(scutil --get LocalHostName 2>/dev/null || echo localhost)"
  DEFAULT_URL="http://${HOST_LOCAL}.local:${PORT}"
fi

printf '目标设备 UDID: %s\n默认局域网地址: %s\n签名团队: %s (%s)\n' "$UDID" "$DEFAULT_URL" "$TEAM_ID" "$BUNDLE_ID"

xcodegen generate --spec project.yml --project .
PUSH_ENTITLEMENTS=""
PUSH_FLAGS='$(inherited)'
if [[ "${TELOS_ENABLE_APNS:-0}" == "1" ]]; then
  PUSH_ENTITLEMENTS="TelosPush.entitlements"
  PUSH_FLAGS='$(inherited) -DTELOS_APNS'
fi
xcodebuild -quiet OTHER_SWIFT_FLAGS="$PUSH_FLAGS" CODE_SIGN_ENTITLEMENTS="$PUSH_ENTITLEMENTS" -project TelosMobile.xcodeproj -scheme TelosMobile -configuration Debug \
  -destination "id=${UDID}" -derivedDataPath build-device \
  CODE_SIGN_STYLE=Automatic DEVELOPMENT_TEAM="$TEAM_ID" PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE_ID" \
  INFOPLIST_KEY_TelosDefaultServerURL="$DEFAULT_URL" \
  -allowProvisioningUpdates build

APP="$ROOT/build-device/Build/Products/Debug-iphoneos/TelosMobile.app"
[[ -d "$APP" ]] || { printf '未找到真机编译产物: %s\n' "$APP" >&2; exit 2; }

xcrun devicectl device install app --device "$UDID" "$APP"
xcrun devicectl device process launch --device "$UDID" "$BUNDLE_ID" || true
printf '已成功将 Telos 安装并启动到你的 iPhone！\n'
