/* tslint:disable */
/* eslint-disable */

/**
 * `calculatePnLAtPrice(trade, exitPrice)`.
 */
export function calculate_pnl_at_price_json(trade_json: string, exit_price: number): number;

/**
 * `calculatePnL(trade)`.
 */
export function calculate_pnl_json(trade_json: string): number;

/**
 * `calculateRiskReward(formData)` → `{risk, reward, rr}` JSON.
 */
export function calculate_risk_reward_json(form_json: string): string;

/**
 * `calculateStats(trades)` → TS-identical stats object as JSON.
 */
export function calculate_stats_json(trades_json: string): string;

/**
 * Dashboard current streak, or the JSON literal `null`.
 */
export function current_streak_json(trades_json: string): string;

/**
 * Dashboard quick summary (all-trades denominator, PF string cap).
 */
export function dashboard_summary_json(trades_json: string): string;

/**
 * %-drawdown series from a starting balance.
 */
export function drawdown_series_pct_json(trades_json: string, starting_balance: number): string;

/**
 * Dashboard equity curve (starts at 0).
 */
export function equity_curve_json(trades_json: string): string;

/**
 * `getPipSize(assetType?, pair?)`.
 */
export function get_pip_size(asset_type?: string | null, pair?: string | null): number;

/**
 * `getSessionFromTime(time)` — trade-calculations labels.
 */
export function get_session_from_time(time: string): string;

/**
 * Hourly breakdown rows (hours with trades).
 */
export function hourly_breakdown_json(trades_json: string): string;

/**
 * Hourly ranking rows (count ≥ 3, best first).
 */
export function hourly_ranking_json(trades_json: string): string;

/**
 * Momentum streaks (setupId-grouped).
 */
export function momentum_streaks_json(trades_json: string): string;

/**
 * `getSastHourFromTrade` (default SAST) as a nullable number JSON string:
 * `"null"` or the hour.
 */
export function sast_hour_from_trade_json(trade_json: string): string;

/**
 * Fixed four-bucket session breakdown.
 */
export function session_breakdown_json(trades_json: string): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly calculate_pnl_at_price_json: (a: number, b: number, c: number) => [number, number, number];
    readonly calculate_pnl_json: (a: number, b: number) => [number, number, number];
    readonly calculate_risk_reward_json: (a: number, b: number) => [number, number, number, number];
    readonly calculate_stats_json: (a: number, b: number) => [number, number, number, number];
    readonly current_streak_json: (a: number, b: number) => [number, number, number, number];
    readonly dashboard_summary_json: (a: number, b: number) => [number, number, number, number];
    readonly drawdown_series_pct_json: (a: number, b: number, c: number) => [number, number, number, number];
    readonly equity_curve_json: (a: number, b: number) => [number, number, number, number];
    readonly get_pip_size: (a: number, b: number, c: number, d: number) => number;
    readonly get_session_from_time: (a: number, b: number) => [number, number];
    readonly hourly_breakdown_json: (a: number, b: number) => [number, number, number, number];
    readonly hourly_ranking_json: (a: number, b: number) => [number, number, number, number];
    readonly momentum_streaks_json: (a: number, b: number) => [number, number, number, number];
    readonly sast_hour_from_trade_json: (a: number, b: number) => [number, number, number, number];
    readonly session_breakdown_json: (a: number, b: number) => [number, number, number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
