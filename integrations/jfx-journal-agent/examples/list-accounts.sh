#!/usr/bin/env bash
set -euo pipefail

: "${JFX_KEY:?Set JFX_KEY before running this script}"
JFX_CTRADER_TRADE_URL="${JFX_CTRADER_TRADE_URL:-https://jfxjournal.site/api/ctrader/trade}"

echo "== cTrader accounts (demo+live, with portfolio bindings) =="
curl --fail-with-body --silent --show-error \
  -H "X-API-Key: ${JFX_KEY}" -H "Content-Type: application/json" \
  -d '{"action":"get_accounts"}' \
  "${JFX_CTRADER_TRADE_URL}"
echo

echo "== Portfolios (linked accounts + lock summaries) =="
curl --fail-with-body --silent --show-error \
  -H "X-API-Key: ${JFX_KEY}" -H "Content-Type: application/json" \
  -d '{"action":"get_portfolios"}' \
  "${JFX_CTRADER_TRADE_URL}"
echo
