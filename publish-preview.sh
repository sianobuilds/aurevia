#!/usr/bin/env bash
set -euo pipefail
command -v cloudflared >/dev/null || { echo 'cloudflared 미설치: brew install cloudflared'; exit 1; }
curl -fsS http://127.0.0.1:5181/api/health >/dev/null || { echo '먼저 npm start 실행'; exit 1; }
exec cloudflared tunnel --url http://127.0.0.1:5181
