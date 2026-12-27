import { describe, expect, it } from 'vitest';
import {
  applyDailySeed,
  computeDailyChange,
  DEFAULT_WATCHLIST_SYMBOLS,
  dailySeedFromCandle,
  formatRawPrice,
  formatSignedPercent,
  formatSignedPoints,
  formatSpreadPoints,
  getSymbolVisual,
  isMarketClosed,
  isTickStale,
  isWeekendMarketClosed,
  mergeSpotTick,
  parseSpotTimestamp,
  parseStoredWatchlist,
  resolveDefaultWatchlistSymbolIds,
  resolveWatchlistFromStorage,
  spreadInPoints,
  type CtraderSpotTick,
} from './ctraderQuotes';

const MONDAY_NOON = Date.UTC(2026, 11, 28, 12, 0, 0); // 2026-12-28 Monday
const SUNDAY_NOON = Date.UTC(2026, 11, 27, 12, 0, 0); // 2026-12-27 Sunday

const symbols = [
  { symbolId: 1, symbolName: 'EURUSD.i' },
  { symbolId: 2, symbolName: 'GBPUSD' },
  { symbolId: 3, symbolName: 'USDJPY' },
  { symbolId: 4, symbolName: 'XAUUSD' },
  { symbolId: 5, symbolName: 'BTCUSD' },
  { symbolId: 6, symbolName: 'US30.cash' },
  { symbolId: 7, symbolName: 'USTEC' }, // NAS100 broker alias
  { symbolId: 8, symbolName: 'GBPJPY' },
  { symbolId: 9, symbolName: 'AUDUSD' },
  { symbolId: 10, symbolName: 'USDZAR' },
  { symbolId: 11, symbolName: 'EURUSDT' }, // must not steal EURUSD
];

describe('D1 seed + live spot state', () => {
  it('seeds daily L/H/open without fabricating bid or ask', () => {
    const seeded = applyDailySeed(undefined, {
      open: 107000,
      low: 106900,
      high: 107100,
    });
    expect(seeded.bid).toBeUndefined();
    expect(seeded.ask).toBeUndefined();
    expect(seeded.open).toBe(107000);
    expect(seeded.lo).toBe(106900);
    expect(seeded.hi).toBe(107100);
    expect(seeded.daily).toBe(true);
    expect(seeded.time).toBe(0);
    expect(seeded.live).toBeUndefined();
  });

  it('converts a D1 candle to raw wire values without close-as-price', () => {
    const seed = dailySeedFromCandle({ open: 1.07, low: 1.069, high: 1.071 });
    expect(seed).toEqual({ open: 107000, low: 106900, high: 107100 });
  });

  it('keeps bid and ask independent on partial ticks', () => {
    const both = mergeSpotTick(undefined, { bid: 107027, ask: 107030, now: MONDAY_NOON });
    expect(both?.bid).toBe(107027);
    expect(both?.ask).toBe(107030);

    const bidOnly = mergeSpotTick(undefined, { bid: 107027, now: MONDAY_NOON });
    expect(bidOnly?.bid).toBe(107027);
    expect(bidOnly?.ask).toBeUndefined();

    const askOnly = mergeSpotTick(undefined, { ask: 107030, now: MONDAY_NOON });
    expect(askOnly?.ask).toBe(107030);
    expect(askOnly?.bid).toBeUndefined();

    const nextBidOnly = mergeSpotTick(both, { bid: 107028, now: MONDAY_NOON + 1000 });
    expect(nextBidOnly?.bid).toBe(107028);
    expect(nextBidOnly?.ask).toBe(107030);

    const nextAskOnly = mergeSpotTick(both, { ask: 107031, now: MONDAY_NOON + 2000 });
    expect(nextAskOnly?.bid).toBe(107027);
    expect(nextAskOnly?.ask).toBe(107031);
  });

  it('uses D1 as the daily range baseline and only expands it with later live ticks', () => {
    const live = mergeSpotTick(undefined, { bid: 108500, ask: 108502, now: MONDAY_NOON });
    // Before D1 arrives, no session-only L/H is exposed.
    expect(live?.lo).toBeUndefined();
    expect(live?.hi).toBeUndefined();

    const seeded = applyDailySeed(live, { open: 107000, low: 106900, high: 107100 });
    expect(seeded.bid).toBe(108500);
    expect(seeded.ask).toBe(108502);
    expect(seeded.lo).toBe(106900);
    expect(seeded.hi).toBe(107100);

    // A later tick outside the D1 range extends the live daily high.
    const expanded = mergeSpotTick(seeded, { bid: 107200, ask: 107202, now: MONDAY_NOON + 1000 });
    expect(expanded?.lo).toBe(106900);
    expect(expanded?.hi).toBe(107200);

    // A tick inside the range leaves it untouched.
    const inside = mergeSpotTick(expanded, { bid: 107050, ask: 107052, now: MONDAY_NOON + 2000 });
    expect(inside?.lo).toBe(106900);
    expect(inside?.hi).toBe(107200);
  });

  it('parses broker timestamps in seconds, milliseconds, ISO and rejects invalid values', () => {
    expect(parseSpotTimestamp(1700000000)).toBe(1700000000000);
    expect(parseSpotTimestamp(1700000000000)).toBe(1700000000000);
    expect(parseSpotTimestamp('1700000000')).toBe(1700000000000);
    expect(parseSpotTimestamp('2026-12-28T12:00:00Z')).toBe(MONDAY_NOON);
    expect(parseSpotTimestamp('')).toBeNull();
    expect(parseSpotTimestamp(null)).toBeNull();
    expect(parseSpotTimestamp('not-a-date')).toBeNull();
  });
});

describe('spread, daily change and locale formatting', () => {
  it('computes spread in points for 5-digit FX and 3-digit JPY', () => {
    expect(spreadInPoints(107027, 107030, 5)).toBe(3);
    expect(formatSpreadPoints(spreadInPoints(107027, 107030, 5))).toBe('3');

    // USDJPY 150.123 / 150.126 => 0.003 = 3 points (raw 15012300 / 15012600).
    expect(spreadInPoints(15012300, 15012600, 3)).toBe(3);
    expect(spreadInPoints(107030, 107027, 5)).toBeNull();
    expect(formatSpreadPoints(spreadInPoints(undefined, 107030, 5))).toBe('—');
  });

  it('computes daily change as percent + points against the D1 open', () => {
    const up = computeDailyChange(107030, 107000, 5);
    expect(up).not.toBeNull();
    expect(up!.direction).toBe('up');
    expect(up!.points).toBe(30);
    expect(up!.percent).toBeCloseTo(0.028037, 4);
    expect(formatSignedPercent(up!.percent, 'en-US')).toBe('+0.03%');
    expect(formatSignedPoints(up!.points, 'en-US')).toBe('+30 pts');

    const down = computeDailyChange(106970, 107000, 5);
    expect(down!.direction).toBe('down');
    expect(formatSignedPercent(down!.percent, 'en-US')).toBe('-0.03%');
    expect(formatSignedPoints(down!.points, 'en-US')).toBe('-30 pts');

    expect(computeDailyChange(undefined, 107000, 5)).toBeNull();
  });

  it('formats prices with dot decimals for English and device locale otherwise', () => {
    expect(formatRawPrice(107027, 5, 'en-US')).toBe('1.07027');
    expect(formatRawPrice(107027, 5, 'de-DE')).toBe('1,07027');
    expect(formatRawPrice(undefined, 5, 'en-US')).toBe('—');
  });
});

describe('market state', () => {
  it('detects the weekend market close for FX but not crypto', () => {
    expect(isWeekendMarketClosed(SUNDAY_NOON)).toBe(true);
    expect(isWeekendMarketClosed(MONDAY_NOON)).toBe(false);
    expect(isMarketClosed('EURUSD', undefined, SUNDAY_NOON)).toBe(true);
    expect(isMarketClosed('BTCUSD', undefined, SUNDAY_NOON)).toBe(false);
    expect(isMarketClosed('EURUSD', { live: true, time: MONDAY_NOON - 1000 }, MONDAY_NOON)).toBe(false);
  });

  it('marks a stale live tick as market closed / dimmed', () => {
    const fresh: Pick<CtraderSpotTick, 'live' | 'time'> = { live: true, time: MONDAY_NOON - 30_000 };
    const stale: Pick<CtraderSpotTick, 'live' | 'time'> = { live: true, time: MONDAY_NOON - 6 * 60_000 };
    expect(isTickStale(fresh, MONDAY_NOON)).toBe(false);
    expect(isTickStale({ live: true, time: MONDAY_NOON - 61_000 }, MONDAY_NOON)).toBe(true);
    expect(isTickStale(undefined, MONDAY_NOON)).toBe(true);
    expect(isMarketClosed('EURUSD', fresh, MONDAY_NOON)).toBe(false);
    expect(isMarketClosed('EURUSD', stale, MONDAY_NOON)).toBe(true);
  });
});

describe('default watchlist + symbol visuals', () => {
  it('resolves default watchlist names against broker suffixes and aliases, in order', () => {
    const ids = resolveDefaultWatchlistSymbolIds(symbols);
    expect(ids).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(ids).toHaveLength(DEFAULT_WATCHLIST_SYMBOLS.length);
    // Must not pick EURUSDT when EURUSD exists.
    expect(ids).not.toContain(11);
  });

  it('seeds defaults only when no key exists and preserves a deliberately empty list', () => {
    const fresh = resolveWatchlistFromStorage(null, symbols);
    expect(fresh.shouldWrite).toBe(true);
    expect(fresh.ids).toHaveLength(10);

    const emptied = resolveWatchlistFromStorage('[]', symbols);
    expect(emptied.shouldWrite).toBe(false);
    expect(emptied.ids).toEqual([]);

    const stored = resolveWatchlistFromStorage('[2,5]', symbols);
    expect(stored.shouldWrite).toBe(false);
    expect(stored.ids).toEqual([2, 5]);

    expect(parseStoredWatchlist(null)).toBeNull();
    expect(parseStoredWatchlist('[]')).toEqual([]);
  });

  it('gives FX pairs two currency flags and generic categories for metals/indices/crypto', () => {
    expect(getSymbolVisual('EURUSD.i')).toEqual({
      kind: 'forex',
      base: 'EUR',
      quote: 'USD',
      baseFlag: '🇪🇺',
      quoteFlag: '🇺🇸',
    });
    expect(getSymbolVisual('mGBPJPY')).toMatchObject({ kind: 'forex', base: 'GBP', quote: 'JPY' });
    expect(getSymbolVisual('XAUUSD')).toEqual({ kind: 'generic', group: 'Commodities' });
    expect(getSymbolVisual('US30.cash')).toEqual({ kind: 'generic', group: 'Indices' });
    expect(getSymbolVisual('BTCUSD')).toEqual({ kind: 'generic', group: 'Crypto' });
  });
});
