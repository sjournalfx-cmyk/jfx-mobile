import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { KeyRound, Plus, RefreshCw, Trash2, X, Check, Copy, Download, ShieldCheck, Bot } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { apiBaseUrl } from '../lib/capacitor';

type ApiKey = {
  id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
  status: 'active' | 'revoked';
  revoked_at: string | null;
};

type Scope =
  | 'trades:read'
  | 'trades:write'
  | 'account:read'
  | 'calendar:read'
  | 'checklists:read'
  | 'checklists:write'
  | 'locks:read'
  | 'locks:write'
  | 'notes:read'
  | 'notes:write'
  | 'bridge:read'
  | 'me:read';

const scopeGroups: Array<{ label: string; items: Array<{ value: Scope; label: string; desc?: string }> }> = [
  {
    label: 'Trades & cTrader',
    items: [
      { value: 'trades:read', label: 'Read trades & stats', desc: 'Query journal trades & analytics' },
      { value: 'trades:write', label: 'Execute & log trades', desc: 'Open, close, modify trades' },
      { value: 'account:read', label: 'Account balance & equity', desc: 'Read balance/equity/margin via account_summary' },
    ],
  },
  {
    label: 'Discipline',
    items: [
      { value: 'calendar:read', label: 'Economic calendar', desc: "This week's economic events" },
      { value: 'checklists:read', label: 'Read checklists', desc: 'Strategy checklist templates & items' },
      { value: 'checklists:write', label: 'Write checklists', desc: 'Create/update/delete checklist templates & items' },
      { value: 'locks:read', label: 'Read trading locks', desc: 'Portfolio lock rules & summaries' },
      { value: 'locks:write', label: 'Write trading locks', desc: 'Set/disable portfolio lock rules (24h cooling-off)' },
    ],
  },
  {
    label: 'Account & Calendar',
    items: [
      { value: 'account:read', label: 'Balance & equity', desc: 'Account balance, equity & margin' },
      { value: 'calendar:read', label: 'Economic calendar', desc: 'Upcoming events with impact & forecasts' },
    ],
  },
  {
    label: 'Checklists',
    items: [
      { value: 'checklists:read', label: 'Read checklists', desc: 'Read strategy checklist templates' },
      { value: 'checklists:write', label: 'Write checklists', desc: 'Create & edit checklist templates' },
    ],
  },
  {
    label: 'Trading Locks',
    items: [
      { value: 'locks:read', label: 'Read trading locks', desc: 'Per-portfolio locks & cooldowns' },
      { value: 'locks:write', label: 'Write trading locks', desc: 'Enable, tighten or queue lock changes' },
    ],
  },
  {
    label: 'Bridge & Positions',
    items: [
      { value: 'bridge:read', label: 'Live positions', desc: 'MT5 bridge & open positions' },
    ],
  },
  {
    label: 'Notes & Profile',
    items: [
      { value: 'notes:read', label: 'Read notes', desc: 'Access playbook notes' },
      { value: 'notes:write', label: 'Write notes', desc: 'Save & edit playbook notes' },
      { value: 'me:read', label: 'Profile info', desc: 'Read user metadata' },
    ],
  },
];

const formatDate = (value: string | null) => (value ? new Date(value).toLocaleDateString() : 'Never');
// Derived from env (with prod fallbacks) so staging/local builds and the APK
// hand agents correct URLs instead of baked-in production hosts.
const SUPABASE_REST_BASE = ((import.meta as any)?.env?.VITE_SUPABASE_URL || 'https://lwlikhjgwazyrahucatl.supabase.co').replace(/\/$/, '');
const JFX_API_BASE = `${SUPABASE_REST_BASE}/functions/v1/jfx-api`;
const WEB_ORIGIN = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://www.jfxjournal.site';
const JFX_CTRADER_TRADE_URL = `${apiBaseUrl || WEB_ORIGIN}/api/ctrader/trade`;
const JFX_CTRADER_CANDLES_URL = `${apiBaseUrl || WEB_ORIGIN}/api/ctrader/candles`;
const DEFAULT_SCOPES: Scope[] = ['trades:read', 'trades:write'];

const agentSkill = `---
name: jfx-journal
description: Use the JFX Journal and cTrader API to query journal data, analytics, bridge state, and execute live or demo cTrader trades (open, close, modify).
---

# JFX Journal & cTrader Agent Skill

The API key is stored in the \`JFX_KEY\` environment variable. Never reveal the key or commit it to source control.

Base URLs:
- Journal & Analytics API: ${JFX_API_BASE}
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

export function ApiKeysPanel({ isDarkMode }: { isDarkMode: boolean }) {
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<Scope[]>([...DEFAULT_SCOPES]);
  const [expiry, setExpiry] = useState('90');
  const [rawKey, setRawKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedGuide, setCopiedGuide] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  // Filter out any revoked keys: only display active keys
  const activeKeys = useMemo(() => keys.filter((k) => k.status === 'active'), [keys]);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const { data, error } = await supabase.rpc('list_api_keys');
      if (error) {
        setError(error.message);
      } else {
        setKeys((data ?? []) as ApiKey[]);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load keys.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const expiresAt = useMemo(() => {
    if (expiry === 'never') return null;
    const next = new Date();
    next.setDate(next.getDate() + Number(expiry));
    return next.toISOString();
  }, [expiry]);

  const handleCreate = async () => {
    setModalError(null);
    const trimmedName = name.trim() || `API Key ${activeKeys.length + 1}`;
    if (!scopes.length) {
      setModalError('Please choose at least one permission scope.');
      return;
    }

    setIsSubmitting(true);
    try {
      const { data, error } = await supabase.rpc('generate_api_key', {
        p_name: trimmedName,
        p_scopes: scopes,
        p_expires_at: expiresAt,
      });

      if (error) {
        setModalError(error.message);
        return;
      }

      setRawKey(data?.raw_key ?? null);
      setCreating(false);
      setName('');
      setScopes([...DEFAULT_SCOPES]);
      await load();
    } catch (err: any) {
      setModalError(err?.message || 'Failed to generate API key.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRevoke = async (key: ApiKey) => {
    if (!window.confirm(`Revoke “${key.name}”? Any tools using this key will be disconnected immediately.`)) {
      return;
    }
    // Optimistically update list to instantly remove card
    setKeys((prev) => prev.filter((k) => k.id !== key.id));

    try {
      const { data, error } = await supabase.rpc('revoke_api_key', { p_key_id: key.id });
      if (error) {
        setError(error.message);
        await load();
      } else if (!data) {
        setError('Key could not be revoked.');
        await load();
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to revoke key.');
      await load();
    }
  };

  const toggleScope = (scope: Scope) => {
    setScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]));
  };

  const downloadEnv = () => {
    if (!rawKey) return;
    const content = `# JFX Journal API Key\nJFX_KEY=${rawKey}\nJFX_BASE=${JFX_API_BASE}\nJFX_CTRADER_TRADE_URL=${JFX_CTRADER_TRADE_URL}\nJFX_CTRADER_CANDLES_URL=${JFX_CTRADER_CANDLES_URL}\n`;
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'jfx-api.env';
    link.click();
    URL.revokeObjectURL(url);
  };

  const cardClass = isDarkMode ? 'border-white/[0.08] bg-black/40' : 'border-slate-200 bg-white';
  const inputClass = isDarkMode ? 'border-white/10 bg-white/5 text-white' : 'border-slate-200 bg-white text-slate-900';

  return (
    <div className={`devtools api-keys-panel w-full max-w-full min-w-0 overflow-hidden rounded-2xl border p-4 ${cardClass}`}>
      {/* Minimal Header */}
      <div className="flex items-center justify-between gap-3 pb-3 border-b border-white/[0.06]">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#FF4F01]/10 text-[#FF4F01]">
            <KeyRound size={18} />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-black text-white truncate">Personal API Keys</h3>
            <p className="text-[11px] text-zinc-400 truncate">Connect Cursor, Claude &amp; trading bots</p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setModalError(null);
              setCreating(true);
            }}
            className="flex h-9 items-center gap-1.5 rounded-xl bg-[#FF4F01] px-3 text-xs font-black text-white hover:bg-[#e04501] active:scale-95 transition-all shadow-sm shadow-[#FF4F01]/25"
          >
            <Plus size={15} />
            <span>New Key</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="mt-3 flex items-center justify-between rounded-xl bg-rose-500/10 border border-rose-500/20 px-3 py-2 text-xs text-rose-400">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-rose-400 hover:text-rose-200">
            <X size={14} />
          </button>
        </div>
      )}

      {/* Keys List */}
      <div className="mt-3">
        {loading && activeKeys.length === 0 ? (
          <div className="flex items-center justify-center py-8 text-xs text-zinc-500">
            <RefreshCw size={14} className="animate-spin mr-2 text-[#FF4F01]" />
            Loading keys...
          </div>
        ) : activeKeys.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/10 py-5 px-4 text-center bg-white/[0.01]">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[#FF4F01]/10 text-[#FF4F01] mb-2">
              <KeyRound size={18} />
            </div>
            <p className="text-xs font-bold text-white">No active API keys</p>
            <p className="mt-1 text-[11px] text-zinc-400">
              Generate a key to give your AI assistants journal access.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {activeKeys.map((key) => (
              <div
                key={key.id}
                className="rounded-xl bg-white/[0.06] p-3 space-y-2 transition-colors"
              >
                {/* Line 1: Name + Active Pill + Revoke button */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <p className="text-xs font-black text-white truncate">{key.name}</p>
                    <span className="shrink-0 text-[9px] font-black uppercase text-emerald-400">
                      Active
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleRevoke(key)}
                    title="Revoke key"
                    className="shrink-0 flex items-center gap-1 px-2.5 py-1 rounded-lg text-rose-400 hover:text-rose-300 active:scale-95 text-[11px] font-bold transition-all"
                  >
                    <Trash2 size={12} />
                    <span>Revoke</span>
                  </button>
                </div>

                {/* Line 2: Monospace Key Prefix */}
                <div className="flex items-center gap-2">
                  <code className="text-xs font-mono font-bold text-[#FF4F01] tracking-wider select-all">
                    {key.key_prefix}_••••••••
                  </code>
                </div>

                {/* Line 3: Scopes & Last Used */}
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/[0.04]">
                  <div className="flex flex-wrap gap-1">
                    {key.scopes.map((scope) => (
                      <span
                        key={scope}
                        className="rounded bg-white/5 border border-white/5 px-1.5 py-0.5 text-[9px] font-semibold text-zinc-300"
                      >
                        {scope}
                      </span>
                    ))}
                  </div>
                  <span className="shrink-0 text-[10px] text-zinc-400">
                    Used: {formatDate(key.last_used_at)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Create Key Modal */}
      {creating &&
        createPortal(
          <div
            className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/85 backdrop-blur-md"
            onClick={(e) => {
              if (e.target === e.currentTarget) setCreating(false);
            }}
          >
            <div
              style={{ width: 'min(92vw, 420px)', minWidth: '280px' }}
              className={`max-h-[85vh] overflow-y-auto rounded-2xl border p-5 shadow-2xl flex flex-col shrink-0 ${
                isDarkMode ? 'border-white/10 bg-[#141414] text-white' : 'border-slate-200 bg-white text-slate-900'
              }`}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal Header */}
              <div className="flex items-center justify-between pb-3 border-b border-white/[0.08]">
                <div className="flex items-center gap-2">
                  <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#FF4F01]/10 text-[#FF4F01]">
                    <KeyRound size={15} />
                  </div>
                  <h3 className="text-sm font-black">Generate API Key</h3>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setCreating(false);
                    setModalError(null);
                  }}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 hover:text-white"
                >
                  <X size={16} />
                </button>
              </div>

              {modalError && (
                <div className="mt-3 rounded-lg bg-rose-500/10 border border-rose-500/20 p-2.5 text-xs text-rose-400">
                  {modalError}
                </div>
              )}

              {/* Form Body */}
              <div className="mt-3 space-y-3">
                <div>
                  <label className="block text-[11px] font-bold text-zinc-400 uppercase tracking-wider mb-1">
                    Key Name
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Cursor Assistant, cTrader Bot"
                    className={`w-full rounded-xl border px-3 py-2 text-xs outline-none focus:border-[#FF4F01] transition-colors ${inputClass}`}
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-zinc-400 uppercase tracking-wider mb-1.5">
                    Permissions
                  </label>
                  <div className="space-y-2">
                    {scopeGroups.map((group) => (
                      <div
                        key={group.label}
                        className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-2 space-y-1.5"
                      >
                        <p className="text-[10px] font-black uppercase text-zinc-500 tracking-wider">
                          {group.label}
                        </p>
                        <div className="grid grid-cols-1 gap-1">
                          {group.items.map((item) => {
                            const isChecked = scopes.includes(item.value);
                            return (
                              <label
                                key={item.value}
                                className="flex cursor-pointer items-center gap-2 rounded-lg p-1 text-xs hover:bg-white/[0.03] transition-colors"
                              >
                                <input
                                  type="checkbox"
                                  className="h-4 w-4 rounded accent-[#FF4F01]"
                                  checked={isChecked}
                                  onChange={() => toggleScope(item.value)}
                                />
                                <div className="min-w-0">
                                  <span className="font-bold text-white text-[11px] block">{item.label}</span>
                                  {item.desc && (
                                    <span className="text-[10px] text-zinc-400 block">{item.desc}</span>
                                  )}
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-zinc-400 uppercase tracking-wider mb-1">
                    Expiration
                  </label>
                  <select
                    value={expiry}
                    onChange={(e) => setExpiry(e.target.value)}
                    className={`w-full rounded-xl border px-3 py-2 text-xs outline-none ${inputClass}`}
                  >
                    <option value="30">30 days</option>
                    <option value="90">90 days</option>
                    <option value="180">180 days</option>
                    <option value="365">1 year</option>
                    <option value="never">Never expires</option>
                  </select>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="mt-5 flex items-center gap-2 pt-3 border-t border-white/[0.08]">
                <button
                  type="button"
                  onClick={() => {
                    setCreating(false);
                    setModalError(null);
                  }}
                  className="flex-1 min-h-[42px] rounded-xl border border-white/10 bg-white/5 px-4 text-xs font-bold text-zinc-300 hover:bg-white/10 active:scale-95 transition-all"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => void handleCreate()}
                  className="flex-1 min-h-[42px] rounded-xl bg-[#FF4F01] px-4 text-xs font-black text-white hover:bg-[#e04501] active:scale-95 transition-all disabled:opacity-50 flex items-center justify-center gap-1.5 shadow-sm shadow-[#FF4F01]/30"
                >
                  {isSubmitting ? (
                    <>
                      <RefreshCw size={13} className="animate-spin" />
                      Generating...
                    </>
                  ) : (
                    'Generate Key'
                  )}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Reveal Generated Key Modal */}
      {rawKey &&
        createPortal(
          <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/90 backdrop-blur-md">
            <div
              style={{ width: 'min(92vw, 420px)', minWidth: '280px' }}
              className={`max-h-[85vh] overflow-y-auto rounded-2xl border p-5 shadow-2xl flex flex-col shrink-0 ${
                isDarkMode ? 'border-white/10 bg-[#141414] text-white' : 'border-slate-200 bg-white text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2 text-emerald-400">
                <ShieldCheck size={20} />
                <h3 className="text-sm font-black text-white">API Key Generated</h3>
              </div>
              <p className="mt-1 text-[11px] text-amber-400 leading-relaxed">
                Save this key now. For your security, it will never be displayed again.
              </p>

              <div className="mt-3 rounded-xl border border-white/10 bg-black/50 p-2.5">
                <code className="block break-all font-mono text-[11px] text-zinc-200 select-all">
                  {rawKey}
                </code>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(rawKey);
                    setCopiedKey(true);
                    setTimeout(() => setCopiedKey(false), 2000);
                  }}
                  className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-[#FF4F01] px-3 text-xs font-black text-white active:scale-95 transition-all"
                >
                  {copiedKey ? <Check size={14} /> : <Copy size={14} />}
                  <span>{copiedKey ? 'Copied' : 'Copy Key'}</span>
                </button>

                <button
                  type="button"
                  onClick={downloadEnv}
                  className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 text-xs font-bold text-zinc-200 hover:bg-white/10 active:scale-95 transition-all"
                >
                  <Download size={14} />
                  <span>.env File</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(agentSkill);
                  setCopiedGuide(true);
                  setTimeout(() => setCopiedGuide(false), 2000);
                }}
                className="mt-2 flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 text-xs font-bold text-zinc-200 hover:bg-white/10 active:scale-95 transition-all"
              >
                {copiedGuide ? <Check size={14} /> : <Bot size={14} />}
                <span>{copiedGuide ? 'Guide copied' : 'Copy agent guide'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setRawKey(null);
                  setCopiedKey(false);
                }}
                className="mt-3 w-full min-h-[40px] rounded-xl border border-white/10 bg-white/5 text-xs font-black text-white hover:bg-white/10 active:scale-95 transition-all"
              >
                Done
              </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

