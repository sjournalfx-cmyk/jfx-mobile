---
name: jfx-journal
description: Use the JFX Journal and cTrader API to query journal data, analytics, bridge state, and execute live or demo cTrader trades (open, close, modify).
---

# JFX Journal & cTrader Agent Skill

The API key is stored in the `JFX_KEY` environment variable. Never reveal the key, include it in an answer, write it to source control, or put it in a URL.

Base URLs:
- Journal & Analytics API: https://lwlikhjgwazyrahucatl.supabase.co/functions/v1/jfx-api
- cTrader Execution API: /api/ctrader/trade (or https://jfxjournal.site/api/ctrader/trade)
- cTrader Live Candles API: /api/ctrader/candles (or https://jfxjournal.site/api/ctrader/candles)

Environment (.env):
```
JFX_KEY=jfx_pat_...
JFX_BASE=https://lwlikhjgwazyrahucatl.supabase.co/functions/v1/jfx-api
JFX_CTRADER_TRADE_URL=https://jfxjournal.site/api/ctrader/trade
JFX_CTRADER_CANDLES_URL=https://jfxjournal.site/api/ctrader/candles
```

---

## 1. Journal & Analytics Requests

Header: `X-API-Key: $JFX_KEY`

- Latest trade: `GET /v1/trades?limit=1`
- Recent trades: `GET /v1/trades?limit=20`
- Trade summary: `GET /v1/analytics/summary`
- Monthly summary: `GET /v1/analytics/summary?from=YYYY-MM-DD&to=YYYY-MM-DD`
- Notes: `GET /v1/notes?limit=20`
- Bridge health: `GET /v1/bridge/status`
- Open positions (MT5 bridge): `GET /v1/positions` — requires `bridge:read` (or `trades:read`/`trades:write` also accepted)
- Me: `GET /v1/me` — requires `me:read`

Scopes: `trades:read` for reads, `trades:write` for journal writes and cTrader execution. `trades:write` implies `trades:read` for both journal and cTrader. If you see `403 insufficient_scope`, the key lacks the required scope — tell the user to recreate the key with `trades:write` checked in Settings → Developer Tools.

---

## 2. cTrader Live Trading (Open, Close, Modify)

Endpoint: `POST /api/ctrader/trade` (or `POST https://jfxjournal.site/api/ctrader/trade`)
Header: `X-API-Key: $JFX_KEY` (No broker access tokens needed — authenticated securely via your JFX key)

Scopes: any trade execution (`open`, `close`, `modify_position`, `modify_order`, `cancel_order`) requires `trades:write`. Reading positions requires `trades:read` (or `trades:write`).

If you get `400 ctrader_not_connected`, the user's key is valid but their cTrader account has not been linked yet — instruct them to connect cTrader once in the JFX web app on the **Connect & Import** page.

### Get Open Positions & Pending Orders
```json
{
  "action": "get_positions",
  "isDemo": true
}
```

```bash
curl -sS -H "X-API-Key: $JFX_KEY" \
  -H "Content-Type: application/json" \
  -d '{"action":"get_positions","isDemo":true}' \
  "${JFX_CTRADER_TRADE_URL:-https://jfxjournal.site/api/ctrader/trade}"
```

### Discover Accounts & Portfolios (call this first)
Never guess which account or portfolio an order will hit. Start every session with these two reads (both need only `trades:read`):
- `{"action":"get_accounts"}` — every cTrader account on demo+live with `ctidTraderAccountId`, `isDemo`, `isDefault`, and its bound `portfolioId`/`portfolioName` (`null` = unlinked, no portfolio rules apply).
- `{"action":"get_portfolios"}` — portfolios with linked cTrader account ids and lock summaries (which rules are active + thresholds).
- NOTE: the old `get_accounts` alias used to return positions — it now returns the real account inventory. `check_auth`/`auth_status` still return positions.
- If you omit `ctidTraderAccountId`, the user's stored default account is used; responses always echo the `accountId` + `isDemo` actually used. `isDemo` defaults to true — explicitly set `isDemo: false` for live.
- Unknown account ids return `400 unknown_account` with `suggestions`, or a hint to flip `isDemo` when the account lives on the other host.

```bash
curl -sS -H "X-API-Key: $JFX_KEY" -H "Content-Type: application/json" \
  -d '{"action":"get_accounts"}' \
  "${JFX_CTRADER_TRADE_URL:-https://jfxjournal.site/api/ctrader/trade}"
curl -sS -H "X-API-Key: $JFX_KEY" -H "Content-Type: application/json" \
  -d '{"action":"get_portfolios"}' \
  "${JFX_CTRADER_TRADE_URL:-https://jfxjournal.site/api/ctrader/trade}"
```

### Open Market, Limit, or Stop Order
Every `open` via API key MUST send a fresh `Idempotency-Key` header (a UUID per order). Retrying the same request with the same key + identical params replays the stored result (`deduplicated: true`) instead of opening a second position. Same key + different params returns `409 idempotency_conflict`.
```json
{
  "action": "open",
  "symbol": "EURUSD",
  "side": "buy",
  "volume": 0.01,
  "orderType": "market",
  "stopLoss": 1.0750,
  "takeProfit": 1.0950,
  "isDemo": true,
  "comment": "Opened by AI agent"
}
```

```bash
IDEM_KEY="$(cat /proc/sys/kernel/random/uuid)"
curl -sS -H "X-API-Key: $JFX_KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $IDEM_KEY" \
  -d '{"action":"open","symbol":"EURUSD","side":"buy","volume":0.01,"orderType":"market","isDemo":true}' \
  "${JFX_CTRADER_TRADE_URL:-https://jfxjournal.site/api/ctrader/trade}"
```
Symbol names resolve against the broker listing with exact match preferred (`EURUSD` never resolves to `EURUSDm` when `EURUSD` exists); unknown names return `400` with `suggestions`.

### Close Position (Full or Partial)
```json
{
  "action": "close",
  "positionId": 9876543,
  "volume": 0.01,
  "isDemo": true
}
```

### Modify Position (Stop Loss & Take Profit)
```json
{
  "action": "modify_position",
  "positionId": 9876543,
  "stopLoss": 1.0760,
  "takeProfit": 1.0960,
  "isDemo": true
}
```

### Modify / Cancel Pending Order
```json
{
  "action": "modify_order",
  "orderId": 456789,
  "limitPrice": 1.0820,
  "stopLoss": 1.0760,
  "takeProfit": 1.0960,
  "isDemo": true
}
```
```json
{
  "action": "cancel_order",
  "orderId": 456789,
  "isDemo": true
}
```

Only execute trading actions when explicitly requested or confirmed by the user.

---

## 2b. cTrader Live Candles (OHLC)

Endpoint: `GET /api/ctrader/candles?symbol=EURUSD&timeframe=H1&count=500` (or `GET https://jfxjournal.site/api/ctrader/candles?...`)
Header: `X-API-Key: $JFX_KEY` — requires `trades:read` (or `trades:write`).
Reads live trendbars from the user's own broker account (their cTrader must be connected), unlike the shared backtest store.

Query params: `symbol` (required, e.g. `EURUSD`), `timeframe` (default `H1`; `M1 M5 M15 M30 H1 H4 D1 W1 MN1`), `count` (default 500, max 5000), optional `from`/`to` (ms), `ctidTraderAccountId`, `isDemo` (default true).
Response: `{ ok, symbol, symbolId, timeframe, digits, accountId, isDemo, count, bars: [{ time, open, high, low, close }] }` (`time` is unix seconds).

```bash
curl -sS -H "X-API-Key: $JFX_KEY" \
  "${JFX_CTRADER_CANDLES_URL:-https://jfxjournal.site/api/ctrader/candles}?symbol=EURUSD&timeframe=H1&count=50"
```

---

## 3. Response behavior

Parse the JSON response and answer from the returned data. Never invent missing trades or metrics. Explain these responses plainly:

- `401`: missing, malformed, expired, or revoked key (`revoked_api_key` means it was revoked in Settings → Developer Tools)
- `403 insufficient_scope` → key lacks required scope (`trades:write` for buy/sell). Tell user to recreate key with correct scopes.
- `403 locked_by_rule` → the portfolio's trading locks blocked the order. The response names `portfolioId`/`portfolioName`/`accountId` and includes `context` (allowed pairs, daily limit + fills so far, or lot range) plus `cooldownMsRemaining` when cooling down. Do not retry; tell the user which rule fired and what is allowed.
- `warnings` on success → `account_not_linked_to_portfolio` (executed with NO portfolio rules), `locks_unchecked` (locks unreachable, fail-open), `multiple_portfolios_linked` (account bound twice — first portfolio wins; ask user to fix linking in the app).
- `403 locked_by_rule` → the portfolio's trading locks blocked the order (pair not allowed, daily limit reached, or lot size out of range). Do not retry; tell the user which rule fired.
- `400 idempotency_key_required` → an `open` via API key needs a fresh `Idempotency-Key`. Generate a UUID and send again.
- `409 idempotency_conflict` → that key was already used for a different order. Generate a fresh key for new orders.
- `400 ctrader_not_connected` → key ok, but cTrader not linked. Ask user to connect cTrader on the Connect & Import page.
- `404`: the requested resource does not exist
- `429`: the API rate limit was reached; retry after the indicated delay

When the user asks "What was my last trade?", call `GET /v1/trades?limit=1`, inspect the returned record, and summarize the pair, direction, entry/exit, result, P&L, and date when available.
