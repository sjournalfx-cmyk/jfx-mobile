/**
 * Typed TS wrapper over the vendored `bar_replay` WASM build (deterministic
 * bar-replay engine ported in Phase 1 of the Rust migration).
 *
 * This exposes the *scenario* runner only: given bars + a legacy command
 * batch (`b` buy, `s` sell, `c` close, `n` next bar, comma-separated), it
 * returns the engine's JSON summary. It is intentionally NOT wired into
 * the BacktestLab UI yet — that screen is a manual drawing/replay tool
 * with no strategy commands to feed this runner. Wiring point when wanted:
 * a "simulate" action that collects bars + commands and renders the
 * summary (trades/final_balance) from here.
 *
 * Build the WASM with:
 *   wasm-pack build --target web rust/crates/bar_replay
 * (output lands in rust/crates/bar_replay/pkg, committed).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
import * as wasmPkg from '../crates/bar_replay/pkg/bar_replay.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const wasm = wasmPkg as any;

export interface ReplayBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface ReplayScenarioResult {
  initial_balance: number;
  final_balance: number;
  equity: number;
  trades: Array<Record<string, unknown>>;
  open_position: Record<string, unknown> | null;
  warnings: string[];
}

let ready = false;

/** Load + initialise the WASM module (web target). Idempotent. */
export async function initBarReplay(
  input?: BufferSource | URL | RequestInfo,
): Promise<void> {
  if (ready) return;
  await wasm.default(input);
  ready = true;
}

function ensureReady(): void {
  if (!ready) {
    throw new Error('barReplay: call await initBarReplay() before use');
  }
}

/** Run a deterministic scenario: bars + comma-separated command batch. */
export function runReplayScenario(args: {
  symbol: string;
  initialBalance: number;
  bars: ReplayBar[];
  commands: string;
  lots: number;
}): ReplayScenarioResult {
  ensureReady();
  return JSON.parse(
    wasm.run_scenario_json(
      args.symbol,
      args.initialBalance,
      JSON.stringify(args.bars),
      args.commands,
      args.lots,
    ),
  ) as ReplayScenarioResult;
}
