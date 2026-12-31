# JFX Journal Agent Skill

This package teaches Claude Code, Codex CLI, Hermes, and other tool-capable agents how to use the JFX Journal API and cTrader live execution.

It contains instructions and examples only. **Never commit a real `JFX_KEY` to this repository.** Store the key in the agent's environment or a secret manager.

## Install

Copy `SKILL.md` into the agent's skills directory. For Claude Code, a typical project-local path is `.claude/skills/jfx-journal/SKILL.md`. For Codex-compatible loaders, use `$CODEX_HOME/skills/jfx-journal/SKILL.md`.

Or use the in-app download: JFX Journal → Settings → Developer Tools → `Copy instructions` / `Download SKILL.md` (always the latest).

Set the key before starting the agent:

```bash
export JFX_KEY="jfx_pat_..."
export JFX_BASE="https://lwlikhjgwazyrahucatl.supabase.co/functions/v1/jfx-api"
export JFX_CTRADER_TRADE_URL="https://jfx8.vercel.app/api/ctrader/trade"
```

PowerShell:

```powershell
$env:JFX_KEY = "jfx_pat_..."
$env:JFX_BASE = "https://lwlikhjgwazyrahucatl.supabase.co/functions/v1/jfx-api"
$env:JFX_CTRADER_TRADE_URL = "https://jfx8.vercel.app/api/ctrader/trade"
```

## Quick tests

Journal (requires `trades:read`):
```bash
curl -sS -H "X-API-Key: $JFX_KEY" "${JFX_BASE:-https://lwlikhjgwazyrahucatl.supabase.co/functions/v1/jfx-api}/v1/trades?limit=1"
```

cTrader positions (requires `trades:read` or `trades:write`):
```bash
curl -sS -H "X-API-Key: $JFX_KEY" -H "Content-Type: application/json" \
  -d '{"action":"get_positions","isDemo":true}' \
  "${JFX_CTRADER_TRADE_URL:-https://jfx8.vercel.app/api/ctrader/trade}"
```

cTrader open demo trade (requires `trades:write`; `isDemo:true` for demo, `false` for live; fresh `Idempotency-Key` UUID required on every open):
```bash
curl -sS -H "X-API-Key: $JFX_KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(cat /proc/sys/kernel/random/uuid 2>/dev/null || uuidgen)" \
  -d '{"action":"open","symbol":"EURUSD","side":"buy","volume":0.01,"orderType":"market","isDemo":true}' \
  "${JFX_CTRADER_TRADE_URL:-https://jfx8.vercel.app/api/ctrader/trade}"
```

cTrader candles (GET only; `symbol` or `symbolId`; requires `trades:read`):
```bash
curl -sS -H "X-API-Key: $JFX_KEY" \
  "${JFX_CTRADER_CANDLES_URL:-https://jfx8.vercel.app/api/ctrader/candles}?symbol=EURUSD&timeframe=H1&count=50"
```

Portfolio registry (canonical ids for /v1/locks targets; requires `trades:read` or `locks:read`):
```bash
curl -sS -H "X-API-Key: $JFX_KEY" "${JFX_BASE:-https://lwlikhjgwazyrahucatl.supabase.co/functions/v1/jfx-api}/v1/portfolios"
```

Trades filters (open/closed + slim responses):
```bash
curl -sS -H "X-API-Key: $JFX_KEY" "${JFX_BASE:-https://lwlikhjgwazyrahucatl.supabase.co/functions/v1/jfx-api}/v1/trades?status=open&include=candles:false&fields=id,pair,date,entry_price,exit_price,pnl,portfolio_id"
```

## App-style chart rendering and optional monitoring

Chart Render (`POST /api/charts/render`) requires `trades:read`. Use
`style: "app"` for a portrait-friendly dark chart, with drawings and proof
markers supplied per request:

```bash
curl -sS -H "X-API-Key: $JFX_KEY" -H "Content-Type: application/json" \
  -d '{"symbol":"EURUSD","timeframe":"M5","style":"app",
       "drawings":[{"type":"horizontal","p1":{"time":1736013600,"price":1.0840},
                    "color":"#f59e0b","strokeStyle":"dashed"}],
       "events":[{"time":1736013600,"price":1.0840,"text":"FVG touched - 14:05"}]}' \
  "${JFX_CHARTS_URL:-https://jfx8.vercel.app/api/charts/render}" -o chart.png
```

Supported drawing tools: `trendline`, `ray`, `arrow`, `rect`, `horizontal`,
`vertical`, `long`, `short`, and `text` (`channel`, `fib`, `measure` are
excluded). `trades`/`executions` add Entry/Exit evidence. Drawings are not
persisted, and the chart endpoint does not monitor levels or trade. Optional
monitoring is performed by the agent: poll `/api/ctrader/candles`, apply the
user's touch/confirmation rule, then re-render with a dated `events` marker.
Use `/api/ctrader/trade` only when the user explicitly authorized execution
(`trades:write`). Optional helper: `examples/monitor-level.sh EURUSD M5 1.0840`
(`TOUCH_MODE=touch|close`, `STOP_ON_HIT=1`); it only prints alerts and never
trades. Full details: `docs/CHARTS-API.md`.

## Scopes

In Settings → Developer Tools when creating a key:
- `trades:read` — read journal trades & analytics (and cTrader `get_positions`)
- `trades:write` — **required for buy/sell** (open/close/modify cTrader positions + journal writes). Implies `trades:read`.
- `account:read` — balance, equity & margin from the connected cTrader account
- `calendar:read` — this week's economic calendar events
- `checklists:read` / `checklists:write` — strategy checklist templates and their items
- `locks:read` / `locks:write` — per-portfolio trading locks (allowed pairs, max trades/day, lot range). Lock semantics mirror the app: tightening applies now, loosening waits 24h, disabling starts a 24h cooling countdown. Also unlocks lock details in `get_portfolios`.
- `bridge:read` — MT5 bridge (`GET /v1/positions` via bridge). cTrader positions use `trades:read` instead.

If you see `403 insufficient_scope need trades:write`, recreate the key with `trades:write` checked. If you see `400 ctrader_not_connected`, connect cTrader once on the **Connect & Import** page — the API key then mints broker tokens server-side. If you see `400 no_live_account_connected`, the request used `isDemo:false` but no live account is connected — connect a live account on the Connect cTrader page or retry with `isDemo:true`.

Create the API key in JFX Journal under **Settings → Developer Tools**.
