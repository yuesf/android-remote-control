#!/usr/bin/env bash
# 把新版本 APK + version.json 发布到自有信令服务器，供 App 的 /version 与 /apk 读取。
# 这样 App 更新不依赖 GitHub（国内 github.com 下载极慢/常被墙）。
#
# 用法（在本机工程目录执行）：
#   ssh root@<服务器IP> 'mkdir -p /opt/remote-control/server/data/update'
#   bash deploy/publish-update.sh <服务器IP> [APK路径]
#
# 可选环境变量：SSH_USER（默认 root）、SSH_PORT（默认 22）、REMOTE_DIR（默认服务端 data/update）。
# 前置：服务器已部署含 /version 与 /apk 接口的新版服务端代码。
set -euo pipefail

HOST="${1:-}"
if [[ -z "$HOST" ]]; then
  echo "用法: bash deploy/publish-update.sh <服务器IP> [APK路径]" >&2
  exit 1
fi
SSH_USER="${SSH_USER:-root}"
SSH_PORT="${SSH_PORT:-22}"
REMOTE_DIR="${REMOTE_DIR:-/opt/remote-control/server/data/update}"
SERVICE_USER="remotecontrol"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_ROOT="$(dirname "$SCRIPT_DIR")"

# APK 默认取 build 产物；versionCode / versionName 从 build.gradle.kts 读取，避免手填错。
APK="${2:-$SRC_ROOT/app/build/outputs/apk/debug/remote-control.apk}"
[[ -f "$APK" ]] || { echo "找不到 APK: $APK" >&2; exit 1; }
APK_NAME="$(basename "$APK")"
[[ "$APK_NAME" == "remote-control.apk" ]] || { echo "APK 文件名必须是 remote-control.apk" >&2; exit 1; }

VERSION_CODE="$(grep -oE 'versionCode[[:space:]]*=[[:space:]]*[0-9]+' "$SRC_ROOT/app/build.gradle.kts" | grep -oE '[0-9]+' | tail -1)"
VERSION_NAME="$(grep -oE 'versionName[[:space:]]*=[[:space:]]*"[^"]+"' "$SRC_ROOT/app/build.gradle.kts" | sed -E 's/.*"([^"]+)".*/\1/' | tail -1)"
[[ -n "$VERSION_CODE" && -n "$VERSION_NAME" ]] || { echo "无法从 build.gradle.kts 读取版本号" >&2; exit 1; }
APK_SIZE="$(wc -c < "$APK" | tr -d ' ')"

echo "==> 版本 $VERSION_NAME ($VERSION_CODE)，APK $APK_SIZE 字节"

# releaseNotes 从本版本提交的 commit message 第一段生成，不含密钥。
NOTES="$(cd "$SRC_ROOT" && git log -1 --pretty=%s | tr -d '\r' | head -c 500)"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
python3 - "$TMP_DIR/version.json" "$VERSION_CODE" "$VERSION_NAME" "$APK_NAME" "$APK_SIZE" "$NOTES" <<'PY'
import json, sys
path, code, name, apk, size, notes = sys.argv[1:7]
data = {
    "versionCode": int(code),
    "versionName": name,
    "apkFile": apk,
    "apkSize": int(size),
    "releaseNotes": notes,
}
with open(path, "w", encoding="utf-8") as f:
    json.dump(data, f, ensure_ascii=False, indent=2)
PY

SSH="ssh -p $SSH_PORT $SSH_USER@$HOST"
SCP="scp -P $SSH_PORT"

echo "==> 准备远端目录"
$SSH "mkdir -p '$REMOTE_DIR'"

echo "==> 上传 version.json 与 APK"
$SCP "$TMP_DIR/version.json" "$APK" "$SSH_USER@$HOST:$REMOTE_DIR/"

echo "==> 设置属主并重启服务（让 /version 读到新文件）"
$SSH "chown -R $SERVICE_USER:$SERVICE_USER '$REMOTE_DIR' && chmod 644 '$REMOTE_DIR/version.json' '$REMOTE_DIR/$APK_NAME' && systemctl restart remote-control-signaling"

echo "==> 验证（令牌需在本机 curl /admin/token 取得后带入）"
TOKEN="$($SSH 'curl -s http://127.0.0.1:8787/admin/token' | python3 -c 'import json,sys; print(json.load(sys.stdin).get("authToken",""))' 2>/dev/null || true)"
if [[ -n "$TOKEN" ]]; then
  echo "    版本接口: $(curl -s -H "Authorization: Bearer $TOKEN" "http://$HOST:8787/version" | head -c 300)"
else
  echo "    跳过自动验证（无法从远端取令牌），请手动 curl /version 确认"
fi
echo "==> 完成：$HOST:$REMOTE_DIR"
