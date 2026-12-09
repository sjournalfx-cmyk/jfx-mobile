# Task: wire the Rust jfx_stats WASM into the JFX mobile app (branch rust-stats only)

Context: rust/crates/jfx_stats is a finished Rust port of lib/statsUtils.ts and lib/trade-calculations.ts (2337/2337 parity vs the TS, about 6x faster). rust/wasm/jfxStats.ts is its typed TS wrapper with the same signatures as the TS originals. Nothing in the app uses it yet. This is a Capacitor + Vite + React app that builds an Android APK.

Goal: make Analytics and the Dashboard compute their statistics through the WASM, with the existing TypeScript as an automatic fallback, so the APK built from this branch runs the Rust stats.

Steps:
1. Build the WASM: `cd rust && wasm-pack build --target web crates/jfx_stats`. COMMIT the generated rust/crates/jfx_stats/pkg folder (it must not be gitignored), so the normal APK build (Node only, no Rust) works.
2. Make Vite load the .wasm correctly in dev, production and the Capacitor Android WebView (offline, file served from the app bundle, no network fetch). Use a `?url` import of jfx_stats_bg.wasm passed to init, or vite-plugin-wasm if needed. Fix rust/wasm/jfxStats.ts import paths if needed.
3. Add one adapter module, lib/statsEngine.ts: it calls initJfxStats() once at app start; exports the same functions/signatures the app already uses from lib/statsUtils.ts and lib/trade-calculations.ts; uses WASM when ready and falls back to the original TS on any init error or exception (log once via console.warn). Add a small exported flag/getter saying which engine is active.
4. Switch the stats imports in components/Analytics.tsx, components/analytics/ComparisonView.tsx, components/mobile/views/MobileDashboardView.tsx and the Dashboard widgets to lib/statsEngine.ts. Do not change any UI, layout, styles, or other behaviour. Do not touch API, auth, cTrader, Supabase or trading code.
5. Show which engine is active in one discreet place only: a tiny "Stats engine: Rust" / "Stats engine: TS" text in the Settings or About screen.
6. Verify: `cd rust && cargo test -p jfx_stats` passes; `bash rust/parity_stats.sh` passes (fix paths if the script assumes another layout); `npm run build` (vite) succeeds; existing tests (`npx vitest run` if present) still pass; `npx tsc --noEmit` has no NEW errors.
7. Do not modify .github/workflows/build-apk.yml. Never commit .env files or secrets. Do not touch main.

At the end, print a short report: files changed, test/parity/build results, anything incomplete.
