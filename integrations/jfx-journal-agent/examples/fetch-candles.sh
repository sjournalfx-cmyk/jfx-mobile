#!/usr/bin/env bash
set -euo pipefail

: "${JFX_KEY:?Set JFX_KEY before running this script}"
JFX_CTRADER_CANDLES_URL="${JFX_CTRADER_CANDLES_URL:-https://jfxjournal.site/api/ctrader/candles}"

SYMBOL="${1:-EURUSD}"
TIMEFRAME="${2:-H1}"
COUNT="${3:-50}"

echo "== cTrader live candles: ${SYMBOL} ${TIMEFRAME} x${COUNT} (demo) =="
curl --fail-with-body --silent --show-error \
  -H "X-API-Key: ${JFX_KEY}" \
  "${JFX_CTRADER_CANDLES_URL}?symbol=${SYMBOL}&timeframe=${TIMEFRAME}&count=${COUNT}&isDemo=true" \
  | head -c 2000
echo
