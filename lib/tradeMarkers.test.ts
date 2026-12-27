import { describe, expect, it } from 'vitest';
import type { Candle } from '../types';
import {
  filterTradesForReplay,
  findContainingCandleIndex,
  getReplayStartIndex,
  getTradeMarkerIndices,
  isLongTrade,
  parseTradeTimeSec,
  resolveTradeTimes,
  sessionMarkerToChartTrade,
  stripTradeExitFields,
} from './tradeMarkers';

const sec = (iso: string) => Date.parse(iso) / 1000;

const bar = (iso: string): Candle => ({
  time: sec(iso),
  open: 100,
  high: 101,
  low: 99,
  close: 100.5,
});

// M15 bars: 10:00, 10:15, 10:30, 10:45
const M15 = [
  bar('2026-01-05T10:00:00Z'),
  bar('2026-01-05T10:15:00Z'),
  bar('2026-01-05T10:30:00Z'),
  bar('2026-01-05T10:45:00Z'),
];

describe('parseTradeTimeSec / resolveTradeTimes', () => {
  it('parses ISO strings, Dates, epoch seconds and milliseconds', () => {
    const expected = sec('2026-01-05T10:40:00Z');
    expect(parseTradeTimeSec('2026-01-05T10:40:00Z')).toBe(expected);
    expect(parseTradeTimeSec(new Date(expected * 1000))).toBe(expected);
    expect(parseTradeTimeSec(expected)).toBe(expected);
    expect(parseTradeTimeSec(expected * 1000)).toBe(expected);
    expect(parseTradeTimeSec('')).toBeNull();
    expect(parseTradeTimeSec(null)).toBeNull();
  });

  it('resolves every entry/exit alias used by the app', () => {
    expect(resolveTradeTimes({ openTime: '2026-01-05T10:00:00Z', closeTime: '2026-01-05T10:15:00Z' })).toEqual({
      entrySec: sec('2026-01-05T10:00:00Z'),
      exitSec: sec('2026-01-05T10:15:00Z'),
    });
    expect(resolveTradeTimes({ open_time: '2026-01-05T10:00:00Z', close_time: '2026-01-05T10:15:00Z' })).toEqual({
      entrySec: sec('2026-01-05T10:00:00Z'),
      exitSec: sec('2026-01-05T10:15:00Z'),
    });
    // Imported / cTrader-shaped rows fall back to time / entry_time / exit_time.
    expect(resolveTradeTimes({ entry_time: '2026-01-05T10:00:00Z', exit_time: '2026-01-05T10:15:00Z' })).toEqual({
      entrySec: sec('2026-01-05T10:00:00Z'),
      exitSec: sec('2026-01-05T10:15:00Z'),
    });
    expect(resolveTradeTimes({ time: new Date(sec('2026-01-05T10:00:00Z') * 1000), closeTime: null })).toEqual({
      entrySec: sec('2026-01-05T10:00:00Z'),
      exitSec: null,
    });
  });
});

describe('findContainingCandleIndex', () => {
  it('picks the candle containing the timestamp, not the nearest open', () => {
    // 10:40 is 10m after the 10:30 bar open and 5m before 10:45; it belongs to 10:30.
    expect(findContainingCandleIndex(M15, sec('2026-01-05T10:40:00Z'))).toBe(2);
    expect(findContainingCandleIndex(M15, sec('2026-01-05T10:34:59Z'))).toBe(2);
  });

  it('maps exact bar opens to that bar and accepts the last bar interval', () => {
    expect(findContainingCandleIndex(M15, sec('2026-01-05T10:30:00Z'))).toBe(2);
    expect(findContainingCandleIndex(M15, sec('2026-01-05T10:45:00Z'))).toBe(3);
    expect(findContainingCandleIndex(M15, sec('2026-01-05T10:59:59Z'))).toBe(3);
  });

  it('returns -1 outside the loaded range instead of pinning to an edge bar', () => {
    expect(findContainingCandleIndex(M15, sec('2026-01-05T09:59:59Z'))).toBe(-1);
    expect(findContainingCandleIndex(M15, sec('2026-01-05T11:00:00Z'))).toBe(-1);
    // 50 bars beyond the last candle used to snap to the last bar.
    expect(findContainingCandleIndex(M15, sec('2026-01-05T23:00:00Z'))).toBe(-1);
    expect(findContainingCandleIndex(M15, null)).toBe(-1);
    expect(findContainingCandleIndex([], sec('2026-01-05T10:30:00Z'))).toBe(-1);
  });

  it('resolves entry/exit indices through all timestamp aliases', () => {
    const trade = { entry_time: '2026-01-05T10:40:00Z', exit_time: '2026-01-05T10:50:00Z' };
    expect(getTradeMarkerIndices(M15, trade)).toEqual({ entryIdx: 2, exitIdx: 3 });
  });
});

describe('stripTradeExitFields', () => {
  it('removes every exit alias without mutating the source', () => {
    const trade: any = {
      id: 't1',
      openTime: '2026-01-05T10:30:00Z',
      closeTime: '2026-01-05T10:45:00Z',
      close_time: '2026-01-05T10:45:00Z',
      exit_time: '2026-01-05T10:45:00Z',
      exitTime: '2026-01-05T10:45:00Z',
      entryPrice: 100,
      exitPrice: 105,
      exit: 105,
      direction: 'Long',
    };
    const stripped = stripTradeExitFields(trade);
    expect(stripped.openTime).toBe('2026-01-05T10:30:00Z');
    expect(stripped.entryPrice).toBe(100);
    expect(stripped.direction).toBe('Long');
    expect(stripped.closeTime).toBeUndefined();
    expect(stripped.close_time).toBeUndefined();
    expect(stripped.exit_time).toBeUndefined();
    expect(stripped.exitTime).toBeUndefined();
    expect(stripped.exitPrice).toBeUndefined();
    expect(stripped.exit).toBeUndefined();
    // Source untouched.
    expect(trade.exitPrice).toBe(105);
    expect(trade.close_time).toBe('2026-01-05T10:45:00Z');
  });
});

describe('filterTradesForReplay', () => {
  const visibleAt1030 = M15.slice(0, 3); // bars through 10:30

  it('hides entries that occur after the cut bar closes', () => {
    // Visible through the 10:30 bar, whose interval ends at 10:45.
    const futureEntry = { id: 'future', openTime: '2026-01-05T10:50:00Z', entryPrice: 100 };
    expect(filterTradesForReplay([futureEntry], visibleAt1030)).toEqual([]);
    // A 10:40 fill is contained in the displayed 10:30 bar and stays visible.
    const insideCutBar = { id: 'inside', openTime: '2026-01-05T10:40:00Z', entryPrice: 100 };
    expect(filterTradesForReplay([insideCutBar], visibleAt1030)).toHaveLength(1);
  });

  it('keeps a visible entry but strips the future exit (all aliases)', () => {
    const trade: any = {
      id: 'open',
      openTime: '2026-01-05T10:20:00Z',
      entryPrice: 100,
      closeTime: '2026-01-05T10:50:00Z',
      close_time: '2026-01-05T10:50:00Z',
      exit_time: '2026-01-05T10:50:00Z',
      exitPrice: 105,
    };
    const visible = filterTradesForReplay([trade], visibleAt1030);
    expect(visible).toHaveLength(1);
    expect(visible[0].openTime).toBe('2026-01-05T10:20:00Z');
    expect(visible[0].exitPrice).toBeUndefined();
    expect(visible[0].closeTime).toBeUndefined();
    expect(visible[0].close_time).toBeUndefined();
    expect(visible[0].exit_time).toBeUndefined();
  });

  it('reveals the exit once its bar is visible and keeps exit-only clones gated', () => {
    const closed: any = {
      id: 'closed',
      openTime: '2026-01-05T10:20:00Z',
      entryPrice: 100,
      closeTime: '2026-01-05T10:50:00Z',
      exitPrice: 105,
    };
    const clone: any = {
      id: 'live_1x9',
      direction: 'Long',
      entryPrice: 100,
      openTime: undefined,
      closeTime: '2026-01-05T10:50:00Z',
      exitPrice: 105,
    };
    // Visible through 10:30: exit-only clone not revealed yet.
    expect(filterTradesForReplay([clone], visibleAt1030)).toEqual([]);
    // Full M15 series: clone appears as exit-only (still no openTime).
    const visible = filterTradesForReplay([closed, clone], M15);
    expect(visible).toHaveLength(2);
    expect(visible.find((t) => t.id === 'closed')?.exitPrice).toBe(105);
    expect(visible.find((t) => t.id === 'live_1x9')?.openTime).toBeUndefined();
    expect(visible.find((t) => t.id === 'live_1x9')?.exitPrice).toBe(105);
  });
});

describe('sessionMarkerToChartTrade', () => {
  it('omits openTime for partial-close exit-only clones', () => {
    const clone = sessionMarkerToChartTrade('pos1xdeal1', {
      symbolId: 1,
      direction: 'Long',
      entryPrice: 100,
      openTime: '2026-01-05T10:20:00Z',
      exitPrice: 105,
      closeTime: '2026-01-05T10:50:00Z',
      closed: true,
      exitOnly: true,
    });
    expect(clone.openTime).toBeUndefined();
    expect(clone.exitPrice).toBe(105);
    expect(clone.closeTime).toBe('2026-01-05T10:50:00Z');

    const base = sessionMarkerToChartTrade('pos1', {
      symbolId: 1,
      direction: 'Long',
      entryPrice: 100,
      openTime: '2026-01-05T10:20:00Z',
      closed: true,
    });
    expect(base.openTime).toBe('2026-01-05T10:20:00Z');
    expect(base.exitPrice).toBeUndefined();
  });
});

describe('isLongTrade', () => {
  it('handles journal and broker casing/sides', () => {
    expect(isLongTrade({ direction: 'Long' })).toBe(true);
    expect(isLongTrade({ direction: 'long' })).toBe(true);
    expect(isLongTrade({ direction: 'BUY' })).toBe(true);
    expect(isLongTrade({ direction: 'buy' })).toBe(true);
    expect(isLongTrade({ direction: 'Short' })).toBe(false);
    expect(isLongTrade({ direction: 'short' })).toBe(false);
    expect(isLongTrade({ direction: 'SELL' })).toBe(false);
    expect(isLongTrade({ direction: 'sell' })).toBe(false);
  });

  it('falls back to type/tradeSide and defaults unknown directions to Long', () => {
    expect(isLongTrade({ direction: undefined, type: 'BUY' })).toBe(true);
    expect(isLongTrade({ direction: '', tradeSide: 'sell' })).toBe(false);
    expect(isLongTrade({})).toBe(true);
  });
});

describe('getReplayStartIndex', () => {
  it('starts 50 bars before entry when available and clamps to 0 near the start', () => {
    const many = Array.from({ length: 200 }, (_, i) => ({
      time: sec('2026-01-05T00:00:00Z') + i * 900,
    }));
    const entryAt100 = many[100].time * 1000; // ms epoch also accepted
    expect(getReplayStartIndex(many, { openTime: entryAt100 })).toBe(50);
    expect(getReplayStartIndex(many, { openTime: new Date(many[10].time * 1000) })).toBe(0);
  });

  it('never starts on the final bar when entry time is unresolved or data is short', () => {
    const shortSeries = M15.slice(0, 4); // length 4, last index 3
    const start = getReplayStartIndex(shortSeries, {});
    expect(start).toBe(1); // floor((4 - 1) / 2)
    expect(start).toBeLessThan(shortSeries.length - 1);

    const tiny = [M15[0], M15[1]];
    expect(getReplayStartIndex(tiny, { openTime: 'not-a-date' })).toBe(0);

    const many = Array.from({ length: 200 }, (_, i) => ({
      time: sec('2026-01-05T00:00:00Z') + i * 900,
    }));
    expect(getReplayStartIndex(many, {})).toBe(50);
    expect(getReplayStartIndex([], {})).toBe(0);
  });
});
