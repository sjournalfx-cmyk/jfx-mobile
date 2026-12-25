# Rust migration notes (jfx-mobile)

Status of the three-step Rust evaluation for this repo. Production backend
already lives in the root `jfx8` repo (`rust/crates/jfx_api`, served via
`api/rs.rs`); the APK talks to it at `https://jfx8.vercel.app`
(`lib/capacitor.ts`).

## Step 1 — `jfx_stats` WASM wired into mobile ✅ done

- Vendored from root `rust/crates/jfx_stats` (Phase 4) into
  `rust/crates/jfx_stats/` as a standalone crate (workspace inheritance
  removed), plus the TS wrapper at `rust/wasm/jfxStats.ts` and the built
  package at `rust/crates/jfx_stats/pkg/` (**committed**, so the APK CI build
  needs no Rust toolchain). `target/` is gitignored.
- Rebuild after syncing crate changes from root:
  `wasm-pack build --target web rust/crates/jfx_stats`
  (requires Rust + `wasm32-unknown-unknown` + wasm-pack).
- Integration: `lib/jfxStats.ts` loads the WASM once (non-blocking, from
  `index.tsx`). `lib/statsUtils.ts::calculateStats` and
  `lib/trade-calculations.ts` (`calculatePnL`, `calculatePnLAtPrice`,
  `calculateRiskReward`, `getSessionFromTime`) delegate to WASM once ready
  and keep their original TS implementations as fallback for the pre-init
  window / WASM load failure. Callers are synchronous, so this facade is
  required; results are identical either way.
- Verified: `lib/jfxStatsParity.test.ts` (WASM vs TS on mixed fixtures),
  full vitest suite (335 tests), `cargo test --lib` in the crate, and
  `npm run build` (emits `jfx_stats_bg-*.wasm`, code-split chunk).
- **Sync warning:** if stats maths changes in the root crate, re-vendor
  `src/`, rebuild `pkg/`, and re-run the parity test. The two copies will
  otherwise drift.

## Step 2 — `api/**` TS mirror: decision = KEEP (do not remove/proxy yet)

Evidence gathered:

- Native APK never uses it: `lib/capacitor.ts` sends native traffic to
  `https://jfx8.vercel.app`.
- Local dev depends on parts of it: `vite.config.mjs` imports
  `api/_lib/harvesterNet.mjs` + `api/_lib/harvestCore.js` and implements
  `/api/fmp/*`, `/api/finnhub/*`, `/api/mt5/*`, `/api/economic-calendar`
  dev handlers itself; `api/_lib/*.test.ts` cover the `_lib` helpers.
- `vercel.json` in this repo still declares `api/**/*.ts` functions and a
  `/api/candles/harvest` cron. If this repo's Vercel project is still
  deployed, it serves this TS mirror as a parallel backend.
- Proxying dev `/api/ctrader/*` to production is specifically unsafe
  (single-use refresh-token chain; one live minter per user — see root
  AGENTS.md §3a). The mirror is the local-dev auth path.

Risks accepted by keeping it: the TS mirror's cTrader/candle logic can
drift from the production Rust `jfx_api`. Follow-up (needs owner call):
confirm whether the jfx-mobile Vercel project is still deployed/needed.
If not, remove the mirror + `vercel.json` functions/cron and point dev
`vite.config.mjs` handlers at the remote API (except MT5 local handlers)
in a separate change.

## Step 3 — Python companions: evaluated, do not migrate now

Inventory (not executed by the APK; shipped/copied as assets):

| File | Role |
|---|---|
| `public/jfx_bridge.py` (195 lines) | Desktop MT5 → Supabase sync client |
| `public/jfx_bridge_gui.py` (591) | Bridge GUI shell |
| `public/build_bridge.py` / `.bat`, `JournalFX_Bridge.spec` | PyInstaller build of the bridge exe |
| `public/JournalFX_Bridge.exe` | 30 MB PyInstaller exe (git-lfs) |
| `public/backtest_data_provider.py` (60) | Local MT5 bars HTTP server |
| `bar_replay.py` (161) | pandas/numpy bar-replay over MT5 |
| `mt5_headless/` | Docker headless-MT5 setup |

Usage today:

- The only UI reference is the download link in
  `components/EASetup.tsx` (`/JournalFX_Bridge.exe`), but
  `DESKTOP_BRIDGE_ENABLED = false` (`config/features.ts`) hides all bridge
  entry points; bridge data handling stays for existing bridge portfolios.
- No TS code references `backtest_data_provider.py` or `bar_replay.py`.

Rust equivalents already in root: `vps_manager` (server-side MT5/broker
management) and `bar_replay` (replay engine). The blocker for a Rust
desktop bridge: MT5 access from a local Windows terminal only exists via
the Python `MetaTrader5` package — there is no official Rust binding, so
a Rust rewrite would still need a Python MT5 shim, defeating the purpose.

Recommendation: keep the Python bridge as-is while the feature flag is
off. If the bridge is ever re-enabled, first decide between (a) keeping
the Python exe and (b) replacing desktop MT5 sync with the server-side
headless MT5 in `vps_manager`. `backtest_data_provider.py` and the mobile
copy of `bar_replay.py` look orphaned and are deletion candidates in a
separate cleanup, after confirming no external docs link to them.

## 30-item sweep (2026-12-22, owner: "do them all")

Status of the follow-up sweep. Items marked ⚠️ are partial/blocked with
reasons; everything else is implemented and verified (full vitest, vite
build, `tsc`, e2e smoke, cargo tests).

| # | Item | Status |
|---|---|---|
| 1 | Wire remaining `jfx_stats` exports (dashboardSummary/equityCurve/currentStreak) into Dashboard | ✅ `statsUtils` facades + Dashboard wired; parity-tested (winRate semantics aligned to WASM) |
| 2 | Remove TS fallback duplication after gating | ⚠️ First render now gated on WASM init (3s bounded wait in `index.tsx`); TS math retained **only** as load-failure fallback — deleting it would blank stats on any WASM load failure |
| 3 | Port `ctraderPnl` live maths to WASM | ✅ New `ctrader_pnl` Rust module (`contract_size`, `live_gross_profit`) + wrapper + TS delegation + parity tests. Wire-scaling (`toHumanPrice`) stays TS |
| 4 | `build:wasm` script + CI pkg sync check | ✅ npm script; `build-apk.yml` rebuilds pkg to a temp dir and diffs |
| 5 | BacktestLab core → Rust `bar_replay` WASM | ⚠️ Library-level done: vendored crate + stateless `run_scenario` WASM runner + wrapper + tests (native + TS). **Not wired into the BacktestLab UI** — it's a manual drawing tool with no strategy commands to feed the runner; wire a future "simulate" action to `runReplayScenario` |
| 6 | Cherry-pick premium-polish dead-file commit | ⚠️ Head commit alone is unsafe (most files still referenced; branch's earlier commits changed routing). Deleted the provably-orphaned subset instead: `lib/ea/*`, `lib/economicCalendar.js`, `services/mt5PythonService.ts`, `LargestWinLossWidget`, `OutcomeDistributionWidget`, `MobileTimeMetricsView` |
| 7 | Tracked junk removal | ✅ `.cache/esbuild/esbuild.exe`, root dup mp4/icon (public copies kept), unused `public/landing-hero-poster.jpg` |
| 8 | `mt5setup.exe` (22 MB) out of git | ✅ Converted to git-lfs pointer (`.gitattributes`); Dockerfile flow unchanged (needs `git lfs pull` on fresh clones). LFS object is local until pushed |
| 9 | Stale `.old` dirs | ✅ `dist.old`, `build.old`, `assets.old` deleted (needed sudo — owned by previous user `hark`) |
| 10 | Orphan Python | ✅ `public/backtest_data_provider.py`, root `bar_replay.py` deleted |
| 11 | Retire `api/**` mirror + vercel functions/cron | ⚠️ **Blocked**: cannot verify whether this repo's Vercel project is still deployed (helper `/tmp/opencode/mcp_vercel.py` absent on this machine). Non-native web uses same-origin `/api`, so removing functions could break a live deployment. Owner check: Vercel dashboard → jfx-mobile project → last deployment date. If dead/stale, delete mirror + functions/cron and repoint vite dev (`harvesterNet`/`harvestCore` imports) in a separate change |
| 12 | Reconcile `experiment/mobile-apk` | ⚠️ Assessed, not merged: local branch has 3 unique commits (`ab35504`, `4ef123e`, `055652a` — not patch-equivalent to remote, which carries the CI commits also on `main`). Merge via PR after the WASM/sweep work is committed; don't force it through a dirty tree |
| 13 | Lazy-load heavy views | ✅ `Settings` now `safeLazy` (AIChat/BacktestLab/Analytics/ChartGrid/Notes already were) |
| 14 | Lazy-load TipTap | ✅ `React.lazy` in both trade-form steps; removed unused import in `LogTrade.tsx`. `vendor-tiptap` now loads on demand |
| 15 | Virtualize Journal list | ✅ Already implemented (`visibleGroupCount`, `GROUP_PAGE_SIZE = 60`, Show-more in desktop + mobile branches) — verified, no change needed |
| 16 | Bundle budget in CI | ✅ `scripts/check-bundle.mjs` (700 KB gzip main-chunk budget) + workflow step |
| 17 | Compress landing media | ✅ Hero mp4 re-encoded 2.18 MB → 0.52 MB (720p, CRF 30); unused poster deleted (#7) |
| 18 | Split `dataService.ts` | ✅ 241-line shared layer extracted to `services/dataServiceShared.ts` (error classification, column sets, overlay); public API unchanged via re-exports |
| 19 | Split `BacktestLab.tsx` | ✅ Pure helpers/constants (65 lines) → `components/backtest/labUtils.ts` |
| 20 | Split `AIChat.tsx` | ✅ Utility/parser block (128 lines) → `lib/aiChatUtils.ts`; `parseStructuredBlocks` re-exported for existing tests |
| 21 | Split `EASetup.tsx` / dead bridge UI | ⚠️ Extracted `MethodChoice` + `AccountBrokerLogo` (256 lines) → `components/MethodChoice.tsx`. Bridge code **kept**: `DESKTOP_BRIDGE_ENABLED=false` is a reversible flag and existing bridge portfolios still use the handling paths |
| 22 | Chart dedupe | ✅ `cloneDrawing(s)`/`stripLogicalAnchors` deduped: `CtraderChartView` now imports from `backtest/labUtils` (identical impls, same underlying `Drawing` type) |
| 23 | Fix `npm run lint` OOM | ✅ Script now runs `node --max-old-space-size=8192 …/tsc` (cross-platform) |
| 24 | Expand `dataService` tests | ✅ +14 tests (FK violation, portfolio matching, overlay round-trip, cash signature); 24 total in file |
| 25 | Playwright e2e smoke | ✅ `@playwright/test` + config + boot spec; passing in headless Chromium against the dev server |
| 26 | Unused-dep audit | ✅ Removed 9 packages (camera plugin, generative-ai, transformers, agentation, confetti ×2, mermaid, openai, react-window) after verifying zero imports; cleaned vite `manualChunks`/`optimizeDeps` listings. Kept false positives: `@capacitor/android`, Tailwind/PostCSS devDeps |
| 27 | Pin toolchain versions | ✅ `.nvmrc` (22) + `engines.node >=22` |
| 28 | CI cargo/parity jobs | ✅ `build-apk.yml`: Rust setup, `cargo test` for vendored `jfx_stats`, WASM pkg sync diff |
| 29 | PostHog TODO | ✅ Re-enabled via lazy dynamic import with fully guarded no-op stub (blocked requests can't surface errors); pageview effect restored |
| 30 | Root `AGENTS.md` Rust paths | ✅ Callout added at §3 + helper-absence note in §2 (root repo, uncommitted) |

**Sync warning (extended):** `bar_replay` is vendored the same way as
`jfx_stats` — rebuild `pkg/` (`npm run build:wasm` covers only jfx_stats;
run `wasm-pack build --target web rust/crates/bar_replay` for it) and
re-run `lib/barReplayParity.test.ts` after any root-crate change. Vendored
divergences to re-apply after re-vendoring: `bar_replay/src/wasm.rs`,
`pub mod wasm;` in its `lib.rs`, standalone `Cargo.toml`s, committed
`pkg/`s, and `rust/fixtures/bars.csv` (the upstream `loads_fixture_bars`
test expects `../../fixtures/bars.csv`).
