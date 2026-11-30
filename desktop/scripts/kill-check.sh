#!/usr/bin/env bash
# Kill the packed app outright and check that its server stops too.
#
# The app starts the server with --stop-on-stdin-close, so the server stops once the
# app's end of its input closes, however the app ends.
#
# Usage: scripts/kill-check.sh release/mac-arm64/medleyplay.app
set -euo pipefail

app="$1/Contents/MacOS/medleyplay"
log="$(mktemp)"
"$app" --smoke-hold >"$log" 2>&1 &
app_pid=$!

server_pid=""
for _ in $(seq 120); do
  server_pid="$(sed -n 's/^smoke-hold: server pid \([0-9]*\)$/\1/p' "$log")"
  [ -n "$server_pid" ] && break
  kill -0 "$app_pid" 2>/dev/null || break
  sleep 1
done
if [ -z "$server_pid" ]; then
  echo "kill-check: the server never became ready" >&2
  cat "$log" >&2
  kill -9 "$app_pid" 2>/dev/null || true
  exit 1
fi

kill -9 "$app_pid"
for _ in $(seq 30); do
  if ! kill -0 "$server_pid" 2>/dev/null; then
    echo "kill-check: the server (pid $server_pid) stopped with the app"
    exit 0
  fi
  sleep 1
done
echo "kill-check: the server (pid $server_pid) still runs 30 s after the app was killed" >&2
kill -9 "$server_pid" 2>/dev/null || true
exit 1
