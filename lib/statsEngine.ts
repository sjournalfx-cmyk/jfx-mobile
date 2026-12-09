/**
 * Stats engine adapter: Rust `jfx_stats` WASM when ready, original
 * TypeScript otherwise.
 *
 * Exports the same functions/signatures the app uses from
 * `lib/statsUtils.ts` and `lib/trade-calculations.ts`, plus the
 * Dashboard/widget computations the Rust crate ports (`dashboardSummary`,
 * `currentStreak`, `equityCurve`, `drawdownSeriesPct`, `momentumStreaks`,
 * `sessionBreakdown`, `hourlyBreakdown`, `hourlyRanking`) whose TS
 * fallbacks replicate the original component inline memos exactly.
 *
 * `initStatsEngine()` loads the WASM exactly once (singleton promise).
 * It starts fire-and-forget when this module is first imported, and
 * `index.tsx` awaits the same promise before the first render, so in
 * the app the first paint already computes through Rust. Until init
 * resolves — and permanently after any init/call failure — every
 * function falls back to the original TS implementation, logging once
 * via `console.warn`.
 */
import { calculateStats as tsCalculateStats } from './statsUtils';
import {
  calculatePnL as tsCalculatePnL,
  calculatePnLAtPrice as tsCalculatePnLAtPrice,
  calculateRiskReward as tsCalculateRiskReward,
  getPipSize as tsGetPipSize,
  getSessionFromTime as tsGetSessionFromTime,
} from './trade-calculations';
import { sortTradesChronologically } from './analyticsUtils';
import { getSastHourFromTrade } from './timeUtils';
import type { Trade } from '../types';
import type { TradeStatsInput } from '../rust/wasm/jfxStats';

type WasmModule = typeof import('../rust/wasm/jfxStats');

export type StatsEngineName = 'rust' | 'ts';

let activeEngine: StatsEngineName = 'ts';
let wasmMod: WasmModule | null = null;
let wasmReady = false;
let warned = false;
let initPromise: Promise<void> | null = null;

/** Which engine is currently computing stats: `'rust'` or `'ts'`. */
export function getStatsEngine(): StatsEngineName {
  return activeEngine;
}

/** True once the Rust WASM has initialised successfully. */
export function isRustStatsActive(): boolean {
  return wasmReady && activeEngine === 'rust';
}

function warnOnce(error?: unknown): void {
  if (warned) return;
  warned = true;
  console.warn('[statsEngine] Rust WASM unavailable, falling back to TypeScript stats', error ?? '');
}

function disableWasm(error?: unknown): void {
  wasmMod = null;
  wasmReady = false;
  activeEngine = 'ts';
  warnOnce(error);
}

/**
 * Load + initialise the Rust WASM once. Never rejects: on any failure
 * the engine stays on TypeScript. `index.tsx` awaits this before the
 * first render; the fire-and-forget call at the bottom of this module
 * means importing `statsEngine` is enough to start loading.
 */
export function initStatsEngine(): Promise<void> {
  if (wasmReady) return Promise.resolve();
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      // Dynamic import: keeps the WASM glue (and its `?url` asset) out
      // of test/SSR module graphs that never call init, and lets Vite
      // emit the .wasm as a bundle asset fetched from the app itself.
      const mod = await import('../rust/wasm/jfxStats');
      await mod.initJfxStats();
      wasmMod = mod;
      wasmReady = true;
      activeEngine = 'rust';
    } catch (error) {
      disableWasm(error);
    }
  })();
  return initPromise;
}

// Start loading as soon as the engine is imported (once, singleton).
// Skipped under Vitest (`MODE === 'test'`), where there is no page
// origin to fetch the .wasm asset from: tests exercise the TS
// fallback (identical results) and can await `initStatsEngine()`
// explicitly if they need the WASM path.
if ((import.meta as { env?: { MODE?: string } }).env?.MODE !== 'test') {
  void initStatsEngine();
}

/** Run `wasmFn` when ready; on any exception fall back to TS (warn once). */
function withWasm<T>(wasmFn: () => T, tsFn: () => T): T {
  if (!wasmReady || !wasmMod) return tsFn();
  try {
    return wasmFn();
  } catch (error) {
    disableWasm(error);
    return tsFn();
  }
}

const toWasmTrades = (trades: readonly Trade[]): TradeStatsInput[] =>
  trades as unknown as TradeStatsInput[];

// --- lib/statsUtils.ts ----------------------------------------------------

export const calculateStats = (trades: Trade[]): ReturnType<typeof tsCalculateStats> =>
  withWasm(
    () => wasmMod!.calculateStats(toWasmTrades(trades)) as ReturnType<typeof tsCalculateStats>,
    () => tsCalculateStats(trades),
  );

// --- lib/trade-calculations.ts --------------------------------------------

export const calculatePnL = (trade: Partial<Trade>): number =>
  withWasm(
    () => wasmMod!.calculatePnL(trade as TradeStatsInput),
    () => tsCalculatePnL(trade),
  );

export const calculatePnLAtPrice = (trade: Partial<Trade>, exitPrice: number): number =>
  withWasm(
    () => wasmMod!.calculatePnLAtPrice(trade as TradeStatsInput, exitPrice),
    () => tsCalculatePnLAtPrice(trade, exitPrice),
  );

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const calculateRiskReward = (formData: any): ReturnType<typeof tsCalculateRiskReward> =>
  withWasm(
    () => wasmMod!.calculateRiskReward(formData) as ReturnType<typeof tsCalculateRiskReward>,
    () => tsCalculateRiskReward(formData),
  );

export const getSessionFromTime = (time: string): string =>
  withWasm(
    () => wasmMod!.getSessionFromTime(time),
    () => tsGetSessionFromTime(time),
  );

export const getPipSize = (assetType?: string, pair?: string): number =>
  withWasm(
    () => wasmMod!.getPipSize(assetType, pair),
    () => tsGetPipSize(assetType, pair),
  );

// --- Dashboard / widget computations (TS fallbacks = original memos) ------

const safePnL = (value: unknown): number => {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
};

/** `components/Dashboard.tsx` quick-stats memo (+ winRate/counts). */
export function dashboardSummary(trades: Trade[]): {
  totalPnL: number;
  numWins: number;
  numLosses: number;
  winRate: number;
  profitFactor: string;
} {
  return withWasm(
    () => wasmMod!.dashboardSummary(toWasmTrades(trades)),
    () => {
      const list = trades ?? [];
      const pnl = list.reduce((acc, t) => acc + (Number.isFinite(Number(t.pnl)) ? Number(t.pnl) : 0), 0);
      const w = list.filter(t => t.result === 'Win');
      const l = list.filter(t => t.result === 'Loss');
      const wr = list.length > 0 ? ((w.length / list.length) * 100).toFixed(1) : 0;
      const grossProfit = w.reduce((acc, t) => acc + safePnL(t.pnl), 0);
      const grossLoss = Math.abs(l.reduce((acc, t) => acc + safePnL(t.pnl), 0));
      const pf = grossLoss > 0 ? (grossProfit / grossLoss).toFixed(2) : grossProfit > 0 ? '9.9' : '0.00';
      return {
        totalPnL: pnl,
        numWins: w.length,
        numLosses: l.length,
        winRate: typeof wr === 'string' ? Number(wr) : wr,
        profitFactor: pf,
      };
    },
  );
}

/** `components/Dashboard.tsx` current streak (null when none). */
export function currentStreak(trades: Trade[]): { count: number; type: string } | null {
  return withWasm(
    () => wasmMod!.currentStreak(toWasmTrades(trades)),
    () => {
      const list = trades ?? [];
      if (list.length === 0) return null;
      const sorted = sortTradesChronologically([...list]);
      let currentStreakCount = 0;
      let currentType: string | null = null;
      for (let i = sorted.length - 1; i >= 0; i--) {
        const r = sorted[i].result;
        if (r !== 'Win' && r !== 'Loss') break;
        if (currentType === null) {
          currentType = r;
          currentStreakCount = 1;
        } else if (r === currentType) {
          currentStreakCount++;
        } else break;
      }
      if (!currentType) return null;
      return { count: currentStreakCount, type: currentType };
    },
  );
}

/** `components/Dashboard.tsx` equity curve (starts at 0). */
export function equityCurve(trades: Trade[]): number[] {
  return withWasm(
    () => wasmMod!.equityCurve(toWasmTrades(trades)),
    () => {
      let cumulative = 0;
      const data = [0];
      sortTradesChronologically(trades ?? []).forEach(t => {
        cumulative += Number.isFinite(Number(t.pnl)) ? Number(t.pnl) : 0;
        data.push(cumulative);
      });
      return data;
    },
  );
}

/** `DrawdownOverTimeWidget` %-drawdown series. */
export function drawdownSeriesPct(
  trades: Trade[],
  startingBalance: number,
): { balance: number; drawdown: number }[] {
  return withWasm(
    () => wasmMod!.drawdownSeriesPct(toWasmTrades(trades), startingBalance),
    () => {
      if (!trades?.length) return [];
      const sortedTrades = sortTradesChronologically(trades);
      let currentBalance = startingBalance || 0;
      let peak = currentBalance;
      return sortedTrades.map(t => {
        currentBalance += Number.isFinite(Number(t.pnl)) ? Number(t.pnl) : 0;
        if (currentBalance > peak) peak = currentBalance;
        const drawdown = peak > 0 ? ((peak - currentBalance) / peak) * 100 : 0;
        return { balance: currentBalance, drawdown };
      });
    },
  );
}

/** `MomentumStreakWidget` streak computation (`recent` = result strings). */
export function momentumStreaks(trades: Trade[]): {
  longestWin: number;
  longestLoss: number;
  currentStreakType: string | null;
  currentStreakValue: number;
  recent: string[];
} {
  return withWasm(
    () => wasmMod!.momentumStreaks(toWasmTrades(trades)),
    () => {
      const sortedTrades = [...(trades ?? [])].sort(
        (a, b) => new Date(`${a.date}T${a.time || '00:00'}`).getTime() - new Date(`${b.date}T${b.time || '00:00'}`).getTime(),
      );

      const groupedRecent: { result: string }[] = [];
      let j = 0;
      while (j < sortedTrades.length) {
        const current = sortedTrades[j];
        const setupId = current.setupId;
        const result = current.result;

        if (setupId) {
          let count = 1;
          while (j + count < sortedTrades.length && sortedTrades[j + count].setupId === setupId && sortedTrades[j + count].result === result) {
            count++;
          }
          groupedRecent.push({ result });
          j += count;
        } else {
          groupedRecent.push({ result });
          j++;
        }
      }

      let longestWin = 0;
      let longestLoss = 0;
      let tempWin = 0;
      let tempLoss = 0;

      groupedRecent.forEach(item => {
        if (item.result === 'Win') {
          tempWin++;
          tempLoss = 0;
          if (tempWin > longestWin) longestWin = tempWin;
        } else if (item.result === 'Loss') {
          tempLoss++;
          tempWin = 0;
          if (tempLoss > longestLoss) longestLoss = tempLoss;
        } else {
          tempWin = 0;
          tempLoss = 0;
        }
      });

      let currentStreakValue = 0;
      let currentStreakType: string | null = null;

      const lastGroups = [...groupedRecent].reverse();
      if (lastGroups.length > 0) {
        currentStreakType = lastGroups[0].result;
        for (const item of lastGroups) {
          if (item.result === currentStreakType) {
            currentStreakValue++;
          } else {
            break;
          }
        }
      }

      return {
        longestWin,
        longestLoss,
        currentStreakType,
        currentStreakValue,
        recent: groupedRecent.slice(-12).map(g => g.result),
      };
    },
  );
}

// `SessionWidgets.tsx` session label (explicit session wins, else SAST hour).
const getTradeSessionLabel = (trade: Trade): string => {
  const session = (trade.session && trade.session !== 'Session' ? trade.session : '') || '';
  if (session) return session;
  const hour = getSastHourFromTrade(trade);
  if (hour === null) return 'Unknown';
  if (hour >= 0 && hour < 9) return 'Asian';
  if (hour >= 9 && hour < 15) return 'London';
  if (hour >= 15 && hour < 18) return 'Overlap';
  if (hour >= 18) return 'New York';
  return 'Unknown';
};

/** `MarketSessionWidget` aggregation. */
export function sessionBreakdown(trades: Trade[]): {
  name: string;
  pnl: number;
  winRate: number;
  count: number;
}[] {
  return withWasm(
    () => wasmMod!.sessionBreakdown(toWasmTrades(trades)),
    () => {
      const stats: Record<string, { pnl: number; wins: number; count: number }> = {
        Asian: { pnl: 0, wins: 0, count: 0 },
        London: { pnl: 0, wins: 0, count: 0 },
        Overlap: { pnl: 0, wins: 0, count: 0 },
        'New York': { pnl: 0, wins: 0, count: 0 },
      };
      (trades ?? []).forEach(trade => {
        const session = getTradeSessionLabel(trade);
        let key = 'New York';
        if (/Asia|Tokyo|Sydney/i.test(session)) key = 'Asian';
        else if (/London/i.test(session)) key = 'London';
        else if (/Overlap/i.test(session)) key = 'Overlap';
        else if (/York/i.test(session)) key = 'New York';
        stats[key].pnl += safePnL(trade.pnl);
        stats[key].count += 1;
        if (trade.result === 'Win') stats[key].wins += 1;
      });
      return Object.entries(stats).map(([name, d]) => ({
        name,
        pnl: d.pnl,
        winRate: d.count > 0 ? (d.wins / d.count) * 100 : 0,
        count: d.count,
      }));
    },
  );
}

const tsCalculateHoldMinutes = (trade: Trade): number | null => {
  if (!trade.openTime || !trade.closeTime) return null;
  const start = new Date(trade.openTime).getTime();
  const end = new Date(trade.closeTime).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return (end - start) / (1000 * 60);
};

type HourlyBucket = { count: number; wins: number; pnl: number; holdMinutes: number; holdCount: number };

const tsHourlyBuckets = (trades: Trade[]): Record<number, HourlyBucket> => {
  const stats: Record<number, HourlyBucket> = {};
  Array.from({ length: 24 }).forEach((_, i) => {
    stats[i] = { pnl: 0, count: 0, wins: 0, holdMinutes: 0, holdCount: 0 };
  });
  (trades ?? []).forEach(t => {
    const hour = getSastHourFromTrade(t);
    if (hour !== null) {
      const holdMinutes = tsCalculateHoldMinutes(t);
      stats[hour].pnl += safePnL(t.pnl);
      stats[hour].count += 1;
      if (t.result === 'Win') stats[hour].wins += 1;
      if (holdMinutes !== null) {
        stats[hour].holdMinutes += holdMinutes;
        stats[hour].holdCount += 1;
      }
    }
  });
  return stats;
};

/** `HourlyPerformanceWidget` main hourly rows. */
export function hourlyBreakdown(trades: Trade[]): {
  hour: number;
  label: string;
  pnl: number;
  count: number;
  avgHoldMinutes: number;
}[] {
  return withWasm(
    () => wasmMod!.hourlyBreakdown(toWasmTrades(trades)),
    () =>
      Object.entries(tsHourlyBuckets(trades))
        .map(([hour, d]) => ({
          hour: parseInt(hour),
          label: `${hour}:00`,
          pnl: d.pnl,
          count: d.count,
          avgHoldMinutes: d.holdCount > 0 ? d.holdMinutes / d.holdCount : 0,
        }))
        .filter(d => d.count > 0),
  );
}

/** `HourlyPerformanceWidget` ranking rows (best first). */
export function hourlyRanking(trades: Trade[]): {
  hour: number;
  label: string;
  count: number;
  wins: number;
  winRate: number;
  avgHoldMinutes: number;
  avgPnL: number;
}[] {
  return withWasm(
    () => wasmMod!.hourlyRanking(toWasmTrades(trades)),
    () =>
      Object.entries(tsHourlyBuckets(trades))
        .map(([hour, d]) => ({
          hour: parseInt(hour),
          label: `${hour}:00`,
          count: d.count,
          wins: d.wins,
          winRate: d.count > 0 ? (d.wins / d.count) * 100 : 0,
          avgHoldMinutes: d.holdCount > 0 ? d.holdMinutes / d.holdCount : 0,
          avgPnL: d.count > 0 ? d.pnl / d.count : 0,
        }))
        .filter(d => d.count >= 3)
        .sort((a, b) => b.winRate - a.winRate || b.avgPnL - a.avgPnL || b.count - a.count),
  );
}
