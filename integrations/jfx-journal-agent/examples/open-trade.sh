#!/usr/bin/env bash
set -euo pipefail

: "${JFX_KEY:?Set JFX_KEY before running this script}"
JFX_CTRADER_TRADE_URL="${JFX_CTRADER_TRADE_URL:-https://jfx8.vercel.app/api/ctrader/trade}"

SYMBOL="${1:-EURUSD}"
SIDE="${2:-buy}"
VOLUME="${3:-0.01}"

# One UUID per order. Reuse the SAME key only when retrying the identical
# request after a network failure — the server replays the stored result
# (deduplicated: true) instead of opening a second position.
IDEM_KEY="$(cat /proc/sys/kernel/random/uuid 2>/dev/null || uuidgen)"

echo "== cTrader open: ${SIDE} ${VOLUME} ${SYMBOL} (demo, idempotency ${IDEM_KEY}) =="
curl --fail-with-body --silent --show-error \
  -H "X-API-Key: ${JFX_KEY}" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: ${IDEM_KEY}" \
  -d "{\"action\":\"open\",\"symbol\":\"${SYMBOL}\",\"side\":\"${SIDE}\",\"volume\":${VOLUME},\"orderType\":\"market\",\"isDemo\":true,\"comment\":\"Opened by AI agent\"}" \
  "${JFX_CTRADER_TRADE_URL}"
echo
