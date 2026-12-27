/**
 * Shared trade-marker resolution helpers.
 *
 * CustomChart (marker drawing), TradeReplayOverlay (replay reveal gating),
 * TradeChartView (marker diagnostics) and the mobile cTrader chart pane all
 * need the exact same answers to:
 *   - which timestamp field holds the entry / exit time,
 *   - which candle CONTAINS that time,
 *   - which fields must be stripped to render an entry-only marker,
 *   - whether a trade is Long or Short.
 *
 * Keeping one implementation here prevents the replay gate and the renderer
 * from drifting apart (off-by-one bars, aliases only one side understands,
 * markers pinned to an edge bar out of range, etc.).
 */

import type { Candle } from '../types';

export interface TradeMarkerTimes {
  entrySec: number | null;
  exitSec: number | null;
}

export interface TradeMarkerIndices {
  entryIdx: number;
  exitIdx: number;
}

/** Parse trade timestamps (ISO strings, epoch seconds/ms, Date) to seconds. Null when missing/invalid. */
export const parseTradeTimeSec = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    return value > 1e11 ? Math.floor(value / 1000) : Math.floor(value);
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
    const alt = Date.parse(trimmed.replace(/\./g, '/'));
    if (!Number.isFinite(alt)) return null;
    return Math.floor(alt / 1000);
  }
  return null;
};

/**
 * Resolve entry/exit timestamps from every field alias used across the app.
 * `time`/`entry_time` and `exit_time` come from imported / cTrader-shaped rows.
 */
export const resolveTradeTimes = (trade: any): TradeMarkerTimes => ({
  entrySec: parseTradeTimeSec(
    trade?.openTime ??
      trade?.open_time ??
      trade?.time ??
      trade?.entry_time ??
      trade?.entryTime
  ),
  exitSec: parseTradeTimeSec(
    trade?.closeTime ??
      trade?.close_time ??
      trade?.exit_time ??
      trade?.exitTime
  ),
});

/**
 * Return the index of the candle CONTAINING `targetSec`: the last candle whose
 * open time is <= targetSec. That is the chart convention for OHLC bars: a
 * 10:40 fill on M15 bars belongs to the 10:30 candle, not the 10:45 one.
 *
 * Returns -1 when the target is missing or outside the loaded candle range
 * (before the first bar, or after the end of the last bar). We deliberately
 * do NOT snap out-of-range timestamps to the first/last bar: that would pin a
 * marker to a wrong bar and drag it along the edge as older bars load.
 */
export const findContainingCandleIndex = (
  candles: { time: number }[],
  targetSec: number | null
): number => {
  if (targetSec === null || candles.length === 0) return -1;
  const first = candles[0]?.time;
  const last = candles[candles.length - 1]?.time;
  if (!Number.isFinite(first) || !Number.isFinite(last)) return -1;
  if (candles.length < 2) return targetSec === first ? 0 : -1;

  // Bar duration from the most recent pair (fallback to the first pair).
  let interval = last - candles[candles.length - 2].time;
  if (!(interval > 0)) interval = candles[1].time - first;
  if (!(interval > 0)) interval = 0;

  if (targetSec < first) return -1;
  if (interval > 0 && targetSec >= last + interval) return -1;

  // Binary search for the last candle whose open time <= targetSec.
  let lo = 0;
  let hi = candles.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = candles[mid].time;
    if (!Number.isFinite(t)) {
      lo = mid + 1;
      continue;
    }
    if (t <= targetSec) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
};

/** Entry/exit candle indices for a trade against the given candle set. */
export const getTradeMarkerIndices = (
  candles: { time: number }[],
  trade: any
): TradeMarkerIndices => {
  const { entrySec, exitSec } = resolveTradeTimes(trade);
  return {
    entryIdx: findContainingCandleIndex(candles, entrySec),
    exitIdx: findContainingCandleIndex(candles, exitSec),
  };
};

/** Return a copy of the trade with every exit alias removed (entry-only marker). */
export const stripTradeExitFields = <T extends Record<string, any>>(trade: T): T => {
  const next: Record<string, any> = { ...trade };
  delete next.closeTime;
  delete next.close_time;
  delete next.exit_time;
  delete next.exitTime;
  delete next.exitPrice;
  delete next.exit;
  return next as T;
};

/**
 * Filter trade markers for replay up to (and including) the last visible bar.
 * - Entries not yet visible are omitted entirely (no future leak).
 * - Entries visible while exits are still in the future are stripped to
 *   entry-only (all exit aliases cleared).
 * - Exit-only markers (partial-close clones without an entry time) appear
 *   once their exit bar is visible.
 */
export const filterTradesForReplay = <T extends Record<string, any>>(
  trades: T[],
  visibleCandles: Candle[]
): T[] => {
  if (!trades || trades.length === 0 || visibleCandles.length === 0) return [];
  const out: T[] = [];
  for (const trade of trades) {
    if (!trade) continue;
    const { entryIdx, exitIdx } = getTradeMarkerIndices(visibleCandles, trade);
    if (entryIdx < 0 && exitIdx < 0) continue;
    if (entryIdx >= 0 && exitIdx < 0) {
      out.push(stripTradeExitFields(trade));
      continue;
    }
    out.push(trade);
  }
  return out;
};

export interface SessionTradeMarker {
  positionId?: string;
  symbolId: number;
  direction: 'Long' | 'Short';
  entryPrice: number;
  openTime: string;
  exitPrice?: number;
  closeTime?: string;
  closed: boolean;
  exitOnly?: boolean;
}

/**
 * Map a live session marker to CustomChart's Trade-lite marker shape.
 * Partial-close clones (`exitOnly`) omit openTime so no duplicate entry arrow
 * is drawn — only the exit arrow for that closing deal.
 */
export const sessionMarkerToChartTrade = (key: string, m: SessionTradeMarker) => ({
  id: `live_${key}`,
  direction: m.direction,
  entryPrice: m.entryPrice,
  openTime: m.exitOnly ? undefined : m.openTime,
  exitPrice: m.exitPrice,
  closeTime: m.closeTime,
});

/**
 * Case-insensitive long/short resolution. Accepts journal values
 * ("Long"/"Short") as well as broker-style sides ("BUY"/"SELL"/"buy"/"sell").
 */
export const isLongTrade = (trade: any): boolean => {
  const raw = typeof trade?.direction === 'string' ? trade.direction.trim().toLowerCase() : '';
  if (raw === 'long' || raw === 'buy') return true;
  if (raw === 'short' || raw === 'sell') return false;
  const sideRaw = trade?.type ?? trade?.tradeSide;
  const side = typeof sideRaw === 'string' ? sideRaw.trim().toLowerCase() : '';
  if (side === 'buy' || side === 'long') return true;
  if (side === 'sell' || side === 'short') return false;
  return true;
};

/**
 * Replay start index: ~50 bars of context before entry, clamped. When the
 * entry time is unusable, start near the beginning of the series — never on
 * the final bar (which would leave Play/Step with nothing to advance).
 */
export const getReplayStartIndex = (
  candles: { time: number }[],
  trade: any
): number => {
  if (!candles || candles.length === 0) return 0;
  const { entrySec } = resolveTradeTimes(trade);
  const entryIdx = findContainingCandleIndex(candles, entrySec);
  if (entryIdx >= 0) {
    return Math.max(0, Math.min(candles.length - 1, entryIdx - 50));
  }
  return Math.min(50, Math.floor((candles.length - 1) / 2));
};
