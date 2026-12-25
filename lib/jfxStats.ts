/**
 * Bridge to the vendored `jfx_stats` Rust/WASM crate (`rust/crates/jfx_stats`,
 * copied from the root jfx8 repo's Phase 4 migration; TS wrapper in
 * `rust/wasm/jfxStats.ts`).
 *
 * The existing callers (`calculateStats`, `calculatePnL`, …) are synchronous
 * and render immediately, while WASM init is async. So the canonical
 * modules (`statsUtils.ts`, `trade-calculations.ts`) delegate to WASM only
 * once it is ready and keep their original TS implementations as a fallback
 * for the brief pre-init window (and for environments where WASM fails to
 * load, e.g. very old WebViews). Values are identical either way — see
 * `lib/jfxStatsParity.test.ts`.
 *
 * Initialised once from `index.tsx`, which gates first render on it
 * (bounded wait). Rebuild the WASM with:
 *   wasm-pack build --target web rust/crates/jfx_stats
 */

type JfxStatsModule = typeof import('../rust/wasm/jfxStats');

let wasmModule: JfxStatsModule | null = null;
let wasmReady = false;
let initPromise: Promise<void> | null = null;

/** Load + initialise the WASM module. Idempotent; never rejects. */
export function initJfxStatsWasm(): Promise<void> {
  if (wasmReady) return Promise.resolve();
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const mod = await import('../rust/wasm/jfxStats');
      await mod.initJfxStats(
        new URL('../rust/crates/jfx_stats/pkg/jfx_stats_bg.wasm', import.meta.url),
      );
      wasmModule = mod;
      wasmReady = true;
    } catch {
      // Fallback path stays active; stats remain correct via the TS impls.
      wasmModule = null;
      wasmReady = false;
    }
  })();
  return initPromise;
}

/** The initialised WASM module, or null when not (yet) ready. */
export function jfxStatsWasm(): JfxStatsModule | null {
  return wasmReady ? wasmModule : null;
}

export function isJfxStatsWasmReady(): boolean {
  return wasmReady;
}
