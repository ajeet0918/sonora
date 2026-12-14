#!/usr/bin/env bash
# Sonora desktop launcher — starts the backend if needed, opens an app-mode window.
cd "$(dirname "$(readlink -f "$0")")" || exit 1
if ! curl -sf -o /dev/null --max-time 2 http://localhost:8569/; then
  setsid nohup node --openssl-legacy-provider server.js >/tmp/sonora.log 2>&1 &
  for _ in $(seq 20); do curl -sf -o /dev/null http://localhost:8569/ && break; sleep 0.3; done
fi
CHROME=$(command -v google-chrome || command -v chromium-browser || command -v chromium || command -v microsoft-edge)
[ -n "$CHROME" ] || { echo "No Chromium-family browser found; open http://localhost:8569 manually"; exit 1; }
exec "$CHROME" --app=http://localhost:8569 --window-size=1280,820 --class=Sonora
