#!/usr/bin/env bash
# Optional agent-side level monitor. Polls the existing candles endpoint and
# prints an alert when a new candle touches (or closes through) a level.
# It NEVER places orders. To act on an alert, the user must have explicitly
# authorized execution and the agent must use the trade endpoint with
# trades:write plus a fresh Idempotency-Key (see open-trade.sh).
#
# Usage:
#   JFX_KEY=jfx_pat_... ./monitor-level.sh <SYMBOL> <TIMEFRAME> <LEVEL> [POLL_SECONDS]
# Example:
#   STOP_ON_HIT=1 POLL_SECONDS=30 ./monitor-level.sh EURUSD M5 1.0840
#
# Environment:
#   TOUCH_MODE=touch|close  touch: latest high/low spans the level (default)
#                           close: latest close crossed the level from the prior bar
#   IS_DEMO=true|false      default true
#   STOP_ON_HIT=1|0         exit after the first alert (default 0 = keep watching)
#   POLL_SECONDS            default 30
set -euo pipefail

: "${JFX_KEY:?Set JFX_KEY before running this script}"
JFX_CTRADER_CANDLES_URL="${JFX_CTRADER_CANDLES_URL:-https://jfx8.vercel.app/api/ctrader/candles}"

SYMBOL="${1:-EURUSD}"
TIMEFRAME="${2:-M5}"
LEVEL="${3:?Usage: monitor-level.sh <SYMBOL> <TIMEFRAME> <LEVEL> [POLL_SECONDS]}"
POLL_SECONDS="${4:-${POLL_SECONDS:-30}}"

IS_DEMO="${IS_DEMO:-true}"
TOUCH_MODE="${TOUCH_MODE:-touch}"
STOP_ON_HIT="${STOP_ON_HIT:-0}"

case "${TOUCH_MODE}" in
  touch|close) ;;
  *) echo "TOUCH_MODE must be 'touch' or 'close'" >&2; exit 2 ;;
esac

STATE_FILE="$(mktemp)"
trap 'rm -f "${STATE_FILE}"' EXIT

echo "Monitoring ${SYMBOL} ${TIMEFRAME} for level ${LEVEL} (${TOUCH_MODE}, every ${POLL_SECONDS}s)…"

while true; do
  if ! RESPONSE="$(
    curl --fail-with-body --silent --show-error \
      -H "X-API-Key: ${JFX_KEY}" \
      "${JFX_CTRADER_CANDLES_URL}?symbol=${SYMBOL}&timeframe=${TIMEFRAME}&count=2&isDemo=${IS_DEMO}"
  )"; then
    echo "$(date -u +%H:%M:%SZ) poll failed; retrying in ${POLL_SECONDS}s" >&2
    sleep "${POLL_SECONDS}"
    continue
  fi

  set +e
  MESSAGE="$(
    RESPONSE="${RESPONSE}" SYMBOL="${SYMBOL}" TIMEFRAME="${TIMEFRAME}" \
      LEVEL="${LEVEL}" TOUCH_MODE="${TOUCH_MODE}" STATE_FILE="${STATE_FILE}" \
      python3 - <<'PY'
import json
import os
import sys
import time

try:
    data = json.loads(os.environ["RESPONSE"])
    level = float(os.environ["LEVEL"])
    mode = os.environ["TOUCH_MODE"]
    state_file = os.environ["STATE_FILE"]
    symbol = os.environ["SYMBOL"]
    timeframe = os.environ["TIMEFRAME"]
except Exception as exc:
    print(f"invalid response: {exc}")
    sys.exit(2)

if not data.get("ok") or not isinstance(data.get("bars"), list) or not data["bars"]:
    warnings = ", ".join(data.get("warnings") or []) or "no bars"
    print(f"no usable candles ({warnings})")
    sys.exit(0)

bars = data["bars"]
last = bars[-1]
t = int(last.get("time", 0))
high = float(last["high"])
low = float(last["low"])
close = float(last["close"])
open_ = float(last.get("open", close))

try:
    with open(state_file, "r", encoding="utf-8") as fh:
        raw = fh.read().strip()
        state = json.loads(raw) if raw else {}
except Exception:
    state = {}

alerted = state.get("alerted_time") == t
hit = False
reason = ""

if mode == "touch":
    hit = low <= level <= high
    reason = f"bar range {low:g}..{high:g} spans {level:g}"
else:
    prev_close = None
    if len(bars) >= 2:
        prev_close = float(bars[-2]["close"])
    if prev_close is not None:
        hit = (prev_close < level <= close) or (prev_close > level >= close)
        reason = f"close crossed {level:g} ({prev_close:g} -> {close:g})"
    else:
        hit = (open_ < level <= close) or (open_ > level >= close)
        reason = f"bar open/close crossed {level:g} ({open_:g} -> {close:g})"

stamp = time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(t))
summary = (
    f"{symbol} {timeframe} bar {stamp} "
    f"O={open_:g} H={high:g} L={low:g} C={close:g}"
)

if hit and not alerted:
    state = {"alerted_time": t}
    with open(state_file, "w", encoding="utf-8") as fh:
        json.dump(state, fh)
    print(f"ALERT [{mode}] {summary} - {reason}")
    sys.exit(10)

# Keep state file fresh for quiet polls without prompting alerts.
if state.get("alerted_time") != t:
    with open(state_file, "w", encoding="utf-8") as fh:
        json.dump({}, fh)
print(f"quiet {summary}")
sys.exit(0)
PY
  )"
  CODE=$?
  set -e

  if [ -n "${MESSAGE}" ]; then
    echo "$(date -u +%H:%M:%SZ) ${MESSAGE}"
  fi

  if [ "${CODE}" = "10" ] && [ "${STOP_ON_HIT}" = "1" ]; then
    exit 0
  fi
  if [ "${CODE}" = "2" ]; then
    echo "stopping after malformed response" >&2
    exit 1
  fi

  sleep "${POLL_SECONDS}"
done
