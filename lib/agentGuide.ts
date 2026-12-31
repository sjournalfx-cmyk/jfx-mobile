import { apiBaseUrl } from './capacitor';

// Derived from env (with prod fallbacks) so staging/local builds and the APK
// hand agents correct URLs instead of baked-in production hosts.
const SUPABASE_REST_BASE = ((import.meta as any)?.env?.VITE_SUPABASE_URL || 'https://lwlikhjgwazyrahucatl.supabase.co').replace(/\/$/, '');
export const JFX_API_BASE = `${SUPABASE_REST_BASE}/functions/v1/jfx-api`;
const WEB_ORIGIN = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://jfx8.vercel.app';
export const JFX_CTRADER_TRADE_URL = `${apiBaseUrl || WEB_ORIGIN}/api/ctrader/trade`;
export const JFX_CTRADER_CANDLES_URL = `${apiBaseUrl || WEB_ORIGIN}/api/ctrader/candles`;

export interface AgentGuideOptions {
  /** Bound Agent portfolio id. Adds the scoping rules section. */
  portfolioId?: string | null;
  /** Bound Agent portfolio display name. */
  portfolioName?: string | null;
}

const boundPortfolioSection = (portfolioId: string, portfolioName?: string | null): string => {
  const name = portfolioName?.trim() || 'Agent portfolio';
  return `## 0. Bound Agent Portfolio

This API key is bound to the Agent portfolio **${name}** (\`${portfolioId}\`).

- Every \`/v1/trades\` read and write is automatically scoped to this portfolio; omit \`portfolio_id\` (or pass exactly \`${portfolioId}\`).
- Passing any other \`portfolio_id\`/portfolioId returns \`403 portfolio_scope_mismatch\`.
- The portfolio is read-only in the app: trades are journaled by your agent and cannot be edited or deleted there.
- Broker execution requires a cTrader account linked to this portfolio. If none is linked, broker actions return \`409 agent_portfolio_no_broker_account\` before touching the broker; you cannot switch to another account/portfolio.
- Bound keys still require a fresh \`Idempotency-Key\` UUID per \`open\` action and cannot change portfolio/account scope (revoke and recreate the key instead).

---

`;
};

/**
 * The agent-facing setup guide shown/copied from Settings → Developer Tools and
 * from an Agent portfolio's Home screen. When the key is bound to an Agent
 * portfolio, a scoping section is prepended.
 */
export const buildAgentGuide = (options: AgentGuideOptions = {}): string => {
  const base = `---
name: jfx-journal
description: Use the JFX Journal and cTrader API to query journal data, analytics, bridge state, and execute live or demo cTrader trades (open, close, modify).
---

# JFX Journal & cTrader Agent Skill

The API key is stored in the \`JFX_KEY\` environment variable. Never reveal the key or commit it to source control.

Base URLs:
- Journal & Analytics API: ${JFX_API_BASE}
- MCP Server (Streamable HTTP): ${JFX_API_BASE}/mcp
- cTrader Execution API: ${JFX_CTRADER_TRADE_URL} (or /api/ctrader/trade)
- cTrader Live Candles API: ${JFX_CTRADER_CANDLES_URL} (or /api/ctrader/candles)

Environment (.env downloaded from the key screen):
\`\`\`
JFX_KEY=jfx_pat_...
JFX_BASE=${JFX_API_BASE}
JFX_CTRADER_TRADE_URL=${JFX_CTRADER_TRADE_URL}
JFX_CTRADER_CANDLES_URL=${JFX_CTRADER_CANDLES_URL}
\`\`\`

---

## 1. Journal & Analytics Requests

Header: \`X-API-Key: $JFX_KEY\`

- Latest trade: \`GET /v1/trades?limit=1\`
- Recent trades: \`GET /v1/trades?limit=20\`
- Trades only open/live now: \`GET /v1/trades?status=open\` (alias \`?is_open=true\`; open trades have \`exit_price\` null)
- Trades only closed: \`GET /v1/trades?status=closed\`
- Slim response (drop embedded candles): \`GET /v1/trades?limit=20&include=candles:false\`; projection: \`&fields=id,pair,date,entry_price,exit_price,pnl,portfolio_id\`
- Portfolio registry (canonical!): \`GET /v1/portfolios\` — \`id\`, \`name\`, linked accounts, trade counts; use these ids for \`/v1/locks/:portfolioId\`. The response also lists \`orphaned\` (portfolio ids referenced by trades but not in the registry) and \`unassigned\` (trades with \`portfolio_id\` null) so data drift is visible instead of silent
- Trade summary: \`GET /v1/analytics/summary\`
- Monthly summary: \`GET /v1/analytics/summary?from=YYYY-MM-DD&to=YYYY-MM-DD\`
- Notes: \`GET /v1/notes?limit=20\`
- Bridge health: \`GET /v1/bridge/status\` — requires \`bridge:read\`. A fresh state answers within \`stale: false\`; when \`stale: true\` treat the row as historical, not live — the bridge has not pushed for hours, or ever (\`stale_reason\`)
- Open positions (MT5 bridge): \`GET /v1/positions\` — requires \`bridge:read\` or \`trades:read\`/\`trades:write\`

Scopes: \`trades:read\` for reads, \`trades:write\` for writes and cTrader execution (\`trades:write\` implies \`trades:read\`). Optional scopes: \`account:read\` (balance/equity), \`calendar:read\` (economic calendar), \`checklists:read\`/\`checklists:write\` (strategy checklists), \`locks:read\`/\`locks:write\` (trading locks) — each \`:write\` implies its \`:read\`.

---

## 1b. Economic Calendar (requires \`calendar:read\`)

- This week: \`GET /v1/calendar\`
- Date range: \`GET /v1/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD\`
- Response: \`{ data: [{ event, currency, date, time, impact, forecast, previous, actual }] }\` — \`impact\` is \`High\`/\`Medium\`/\`Low\`/\`Holiday\`; \`actual\` is \`null\` until the event is released.

\`\`\`bash
curl -sS -H "X-API-Key: $JFX_KEY" "$JFX_BASE/v1/calendar"
\`\`\`

---

## 1c. Checklists (requires \`checklists:read\` / \`checklists:write\`)

The user's strategy checklists. Template shape:
\`{ id, name, isActive, createdAt, updatedAt, items: [{ id, text, phase }] }\` — \`phase\` is \`pre-entry\`, \`in-trade\` or \`post-trade\`.

- List all templates: \`GET /v1/checklists\`
- One template: \`GET /v1/checklists/:templateId\`
- Replace all templates: \`PUT /v1/checklists\` with \`{ "templates": [...] }\`
- Create a template: \`POST /v1/checklists\` with \`{ "name": "...", "items": [...] }\`
- Rename / activate: \`PATCH /v1/checklists/:templateId\` with \`{ "name": "...", "isActive": true }\`
- Delete a template: \`DELETE /v1/checklists/:templateId\`
- Add an item: \`POST /v1/checklists/:templateId/items\` with \`{ "text": "...", "phase": "pre-entry" }\`
- Edit an item: \`PATCH /v1/checklists/:templateId/items/:itemId\` with \`{ "text": "...", "phase": "in-trade" }\`
- Delete an item: \`DELETE /v1/checklists/:templateId/items/:itemId\`

\`\`\`bash
curl -sS -H "X-API-Key: $JFX_KEY" "$JFX_BASE/v1/checklists"
\`\`\`

---

## 1d. Trading Locks (requires \`locks:read\` / \`locks:write\`)

Per-portfolio hard limits: allowed pairs, max trades/day and lot-size range.
Semantics (same as the app): tightening a live rule applies immediately; loosening a live rule is QUEUED for 24h (\`pendingChange\`); switching a rule off starts a 24h cooling countdown — the rule keeps enforcing until it elapses.

- List every portfolio's locks: \`GET /v1/locks\`
- One portfolio: \`GET /v1/locks/:portfolioId\`
- Write rules: \`PUT /v1/locks/:portfolioId\` with any of \`pairWhitelist\`, \`maxTrades\`, \`lotGuard\`
- Remove all locks: \`DELETE /v1/locks/:portfolioId\` (returns \`409 unlock_in_progress\` while a cooling countdown is running)

\`\`\`json
{
  "pairWhitelist": { "enabled": true, "symbolIds": [12345, 12346] },
  "maxTrades": { "enabled": true, "maxPerDay": 2 },
  "lotGuard": { "enabled": true, "minLots": 0.01, "maxLots": 0.5 }
}
\`\`\`

Each rule accepts \`enabled: false\` to request an unlock (24h cooling) — the response shows \`unlockRequestedAt\` and \`cooldownMsRemaining\`. A queued loosening shows up as \`pendingChange: { value, requestedAt }\`; it binds 24h after \`requestedAt\`.

\`\`\`bash
curl -sS -X PUT -H "X-API-Key: $JFX_KEY" -H "Content-Type: application/json" \\
  -d '{"maxTrades":{"enabled":true,"maxPerDay":2}}' \\
  "$JFX_BASE/v1/locks/PORTFOLIO_ID"
\`\`\`

---

## 2. cTrader Live Trading (Open, Close, Modify)

Endpoint: \`POST \${JFX_CTRADER_TRADE_URL:-${JFX_CTRADER_TRADE_URL}}\`
Header: \`X-API-Key: $JFX_KEY\` (No broker access tokens needed — authenticated securely via your JFX key)
Scopes: any trade execution (\`open\`, \`close\`, \`modify_position\`, \`modify_order\`, \`cancel_order\`, also aliases \`buy\`/\`sell\` and fields \`pair\`/\`instrument\`/\`ticker\` as aliases for \`symbol\`) requires \`trades:write\`. Reading positions requires \`trades:read\` (or \`trades:write\`).
If you get \`403 insufficient_scope need trades:write\`, tell the user to recreate the key with \`trades:write\` in Settings → Developer Tools. If you get \`400 ctrader_not_connected\`, instruct them to connect cTrader once in the web app on the **Connect cTrader** page.

### Get Open Positions & Pending Orders
\`\`\`json
{
  "action": "get_positions",
  "isDemo": true
}
\`\`\`
Response quality: \`symbol\` is the resolved broker name (raw symbolIds are translated via \`SYMBOLS_LIST\`; the full \`symbolNames\` map is echoed in the response). \`currentPrice\` is a live mid from the broker quote feed. \`profit\` is the broker-deposited value; when the feed hasn't supplied one yet it is a labelled estimate — \`profitEstimated: true\` + \`profitCurrency\` (quote currency), so convert or mark it as approximate.

### Discover Accounts & Portfolios (call this first)
Agents cannot guess which account or portfolio an order will hit. Always start with these two reads (both need only \`trades:read\`):
- \`{"action":"get_accounts"}\` — every cTrader account on demo+live with \`ctidTraderAccountId\`, \`isDemo\`, \`isDefault\`, and its bound \`portfolioId\`/\`portfolioName\` (\`null\` = unlinked, no portfolio rules apply).
- \`{"action":"get_portfolios"}\` — portfolios with linked cTrader account ids and lock summaries (which rules are active + thresholds).
- NOTE: the older \`get_accounts\` alias previously returned positions — it now returns the real account inventory. \`check_auth\`/\`auth_status\` still return positions.
- If you omit \`ctidTraderAccountId\`, the user's stored default account is used; responses always echo the \`accountId\` + \`isDemo\` actually used. \`isDemo\` defaults to true — explicitly set \`isDemo: false\` for live.
- Unknown account ids return \`400 unknown_account\` with \`suggestions\`, or a hint to flip \`isDemo\` when the account lives on the other host.

### Open Market, Limit, or Stop Order
Every \`open\` request from an API key MUST carry a fresh \`Idempotency-Key\` header (or \`idempotencyKey\` body field) — a UUID per order. Retrying the same request with the same key + identical params replays the stored result (\`deduplicated: true\`) instead of opening a second position. Same key + different params returns \`409 idempotency_conflict\`.
\`\`\`json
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
\`\`\`
Header: \`X-API-Key: $JFX_KEY\` + \`Idempotency-Key: <uuid-v4>\`
Symbol names resolve against the broker listing with exact match preferred (\`EURUSD\` never resolves to \`EURUSDm\` when \`EURUSD\` exists); unknown names return \`400\` with \`suggestions\`.

### Close Position (Full or Partial)
\`\`\`json
{
  "action": "close",
  "positionId": 9876543,
  "volume": 0.01,
  "isDemo": true
}
\`\`\`

### Modify Position (Stop Loss & Take Profit)
\`\`\`json
{
  "action": "modify_position",
  "positionId": 9876543,
  "stopLoss": 1.0760,
  "takeProfit": 1.0960,
  "isDemo": true
}
\`\`\`

### Modify / Cancel Pending Order
\`\`\`json
{
  "action": "modify_order",
  "orderId": 456789,
  "limitPrice": 1.0820,
  "stopLoss": 1.0760,
  "takeProfit": 1.0960,
  "isDemo": true
}
\`\`\`
\`\`\`json
{
  "action": "cancel_order",
  "orderId": 456789,
  "isDemo": true
}
\`\`\`

Only execute trading actions when explicitly requested or confirmed by the user.

## 2a. Account Balance & Equity (requires \`account:read\`)
Endpoint: \`POST \${JFX_CTRADER_TRADE_URL:-${JFX_CTRADER_TRADE_URL}}\` with \`{"action":"account_summary"}\` (alias \`get_trader\`).
Reads the connected cTrader account: \`{ balance, equity, margin, depositAssetId, swapFree, traderLogin, broker }\` (amounts in the deposit currency). Pass \`ctidTraderAccountId\`/\`isDemo\` to target a specific account; otherwise the user's default account is used.

\`\`\`bash
curl -sS -H "X-API-Key: $JFX_KEY" -H "Content-Type: application/json" \\
  -d '{"action":"account_summary"}' "\${JFX_CTRADER_TRADE_URL:-${JFX_CTRADER_TRADE_URL}}"
\`\`\`

## 2b. cTrader Live Candles (OHLC)

Endpoint: \`GET \${JFX_CTRADER_CANDLES_URL:-${JFX_CTRADER_CANDLES_URL}}?symbol=EURUSD&timeframe=H1&count=500\` — **GET only**; a \`POST\` returns \`405 { error: "Method not allowed" }\` by design.
Header: \`X-API-Key: $JFX_KEY\` — requires \`trades:read\` (or \`trades:write\`).
Reads live trendbars from the user's own broker account (their cTrader must be connected), unlike the shared backtest store.

Query params: \`symbol\` (e.g. \`EURUSD\`) **or \`symbolId\`** (e.g. the raw id that \`get_positions\` returns — both accepted; name wins when both are sent), \`timeframe\` (default \`H1\`; \`M1 M5 M15 M30 H1 H4 D1 W1 MN1\`), \`count\` (default 500, max 5000), optional \`from\`/\`to\` (ms), \`ctidTraderAccountId\`, \`isDemo\` (default true).
Response: \`{ ok, symbol, symbolId, timeframe, digits, unit, accountId, isDemo, count, bars: [{ time, open, high, low, close }] }\` (\`time\` is unix seconds).
Units: all bar values are **real price units already scaled by 10^digits** (\`digits: 3\` for USDJPY → bars read \`157.217\`, never \`157217\`); \`unit: "price"\` is echoed so no caller re-scales. \`openPrice\` and \`currentPrice\` from positions are in the same units.
Feed quirk: moments after a period boundary the first fetch may return \`count: 0\`; the server retries once and adds the warning \`first_fetch_returned_no_bars_retried_ok\`. A persistent \`no_bars_for_window\` means the window itself has no data.

## 3. Error Handling

- \`401\` — missing/malformed/expired/revoked key (\`revoked_api_key\` means the key was revoked in Settings → Developer Tools)
- \`403 insufficient_scope need trades:write\` — key lacks \`trades:write\`; ask user to recreate with trading scopes in Settings → Developer Tools
- \`403 insufficient_scope need account:read | calendar:read | checklists:read | checklists:write | locks:read | locks:write\` — the key was created without that scope; scopes cannot be added to an existing key, so the user has to create a new one
- \`409 unlock_in_progress\` — a trading-lock rule is still inside its 24h cooling countdown; the response carries \`unlock_available_at\`. Wait for it to elapse or tighten the rule instead
- \`400 no_rules_provided | maxPerDay_required | maxPerDay_out_of_range | minLots_above_maxLots\` — the lock payload was malformed; send at least one of \`pairWhitelist\`, \`maxTrades\`, \`lotGuard\` with valid values
- \`403 locked_by_rule\` — the portfolio's trading locks blocked this order. The response names \`portfolioId\`/\`portfolioName\`/\`accountId\` and includes \`context\` (allowed pairs, daily limit + fills so far, or lot range) plus \`cooldownMsRemaining\` when a rule is cooling down; do not retry, tell the user which rule fired and what is allowed
- \`warnings\` on success — \`account_not_linked_to_portfolio\` (order executed with NO portfolio rules), \`locks_unchecked\` (locks unreachable, fail-open), \`multiple_portfolios_linked\` (account bound twice — first portfolio wins; ask user to fix linking in the app)
- \`400 idempotency_key_required\` — an \`open\` via API key needs a fresh \`Idempotency-Key\`; generate a UUID and send again
- \`409 idempotency_conflict\` — that key was already used for a different order; generate a fresh key for new orders
- \`400 no_account_on_host\` — the chosen account id is not on the demo/live host this request targeted; \`get_accounts\` first, pass a matching id, or flip \`isDemo\`
- \`400 no_live_account_connected\` — the request used \`isDemo: false\` but the user has no live cTrader account connected; ask them to connect a live account on the Connect cTrader page or retry with \`isDemo: true\`
- \`400 ctrader_not_connected\` — key valid but cTrader not linked; ask user to connect cTrader once on the **Connect cTrader** page
- \`429\` — rate limited; retry after \`Retry-After\` seconds
`;

  if (!options.portfolioId) return base;
  const bound = boundPortfolioSection(options.portfolioId, options.portfolioName);
  // Insert right after the frontmatter block so the binding is the first thing
  // an agent reads, before the generic API reference.
  const fmEnd = base.indexOf('\n---\n', 4);
  if (fmEnd < 0) return bound + base;
  const afterFm = fmEnd + '\n---\n'.length;
  return `${base.slice(0, afterFm)}\n${bound}${base.slice(afterFm).replace(/^\n+/, '')}`;
};

/** Backwards-compatible unbound guide constant. */
export const agentSkill = buildAgentGuide();
