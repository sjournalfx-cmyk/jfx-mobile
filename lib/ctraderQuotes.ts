import { groupCtraderSymbol, type CtraderSymbolGroup } from './ctraderSymbolGroups';

/** ProtoOA spot/trendbar prices are always quoted as integers scaled by 10^5. */
export const CTRADER_PRICE_SCALE = 100000;

export interface CtraderSpotTick {
  /** Raw wire values (scaled integers — divide by 10^digits to display). */
  bid?: number;
  /** Raw wire values (scaled integers — divide by 10^digits to display). */
  ask?: number;
  /** Tick direction off the last changed side: 'up' | 'down', null until a second tick. */
  dir: 'up' | 'down' | null;
  /** Daily D1 low/high (raw wire values). Never accumulated from ticks without a D1 baseline. */
  lo?: number;
  hi?: number;
  /** Daily D1 open (raw wire value) — used for the daily %/points change. */
  open?: number;
  /** Time of the last real SPOT_EVENT in epoch milliseconds; 0 when only seeded. */
  time: number;
  /** True once at least one real SPOT_EVENT has been received (may be a partial tick). */
  live?: boolean;
  /** True once the D1 OHLC seed has been applied. */
  daily?: boolean;
}

export type CtraderSpotsMap = Record<string, CtraderSpotTick>;

export interface QuoteSymbolLike {
  symbolId: number;
  symbolName: string;
  digits?: number;
}

/** Default watchlist for accounts that have never stored one. */
export const DEFAULT_WATCHLIST_SYMBOLS = [
  'EURUSD',
  'GBPUSD',
  'USDJPY',
  'XAUUSD',
  'BTCUSD',
  'US30',
  'NAS100',
  'GBPJPY',
  'AUDUSD',
  'USDZAR',
] as const;

// Broker feeds add suffixes/prefixes and sometimes use index aliases. Match
// the friendly default names against those variants.
const DEFAULT_WATCHLIST_ALIASES: Record<string, string[]> = {
  EURUSD: ['EURUSD'],
  GBPUSD: ['GBPUSD'],
  USDJPY: ['USDJPY'],
  XAUUSD: ['XAUUSD', 'GOLD'],
  BTCUSD: ['BTCUSD', 'BITCOIN'],
  US30: ['US30', 'DJ30', 'DOW30', 'WS30'],
  NAS100: ['NAS100', 'USTEC', 'US100', 'USTECH', 'NASDAQ100', 'NDX100'],
  GBPJPY: ['GBPJPY'],
  AUDUSD: ['AUDUSD'],
  USDZAR: ['USDZAR'],
};

const normalizeSymbolName = (name: string): string =>
  (name || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const clampDigits = (digits: number): number => {
  const n = Number(digits);
  if (!Number.isFinite(n)) return 5;
  return Math.max(0, Math.min(8, Math.trunc(n)));
};

export const digitsForSymbol = (symbol?: { symbolName?: string; digits?: number | string | null } | null): number => {
  const d = Number(symbol?.digits);
  if (Number.isFinite(d) && d >= 0 && d <= 8) return d;
  // Fallback matches fetchCtraderCandles precedent (JPY -> 3, else 5).
  const name = (symbol?.symbolName || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (name.endsWith('JPY')) return 3;
  if (name.includes('XAU') || name.includes('GOLD') || name.includes('XAG') || name.includes('SILVER')) return 2;
  return 5;
};

/** Human-formatted price (device locale; dot decimals on English devices). */
export function formatRawPrice(
  raw: number | null | undefined,
  digits: number,
  locale?: string
): string {
  if (raw === undefined || raw === null || !Number.isFinite(raw)) return '—';
  const human = raw / CTRADER_PRICE_SCALE;
  if (!Number.isFinite(human)) return '—';
  const d = clampDigits(digits);
  return human.toLocaleString(locale, {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
}

/** Point size in raw wire units for a symbol's display digits. */
export function pointRawForDigits(digits: number): number {
  return Math.pow(10, 5 - clampDigits(digits));
}

/** Ask − bid in points (1 point = the symbol's last displayed digit). */
export function spreadInPoints(
  bidRaw: number | null | undefined,
  askRaw: number | null | undefined,
  digits: number
): number | null {
  if (
    bidRaw === undefined || bidRaw === null || !Number.isFinite(bidRaw) || bidRaw <= 0 ||
    askRaw === undefined || askRaw === null || !Number.isFinite(askRaw) || askRaw <= 0
  ) {
    return null;
  }
  const diff = askRaw - bidRaw;
  if (diff < 0) return null;
  const points = diff / pointRawForDigits(digits);
  return Number.isFinite(points) ? points : null;
}

export function formatSpreadPoints(points: number | null | undefined, locale?: string): string {
  if (points === null || points === undefined || !Number.isFinite(points)) return '—';
  const rounded = Math.round(points * 100) / 100;
  if (Math.abs(rounded - Math.round(rounded)) < 1e-9) {
    return String(Math.round(rounded));
  }
  return rounded.toLocaleString(locale, { maximumFractionDigits: 1 });
}

export interface DailyChange {
  /** Change in points (raw price difference / point size). */
  points: number;
  /** Percentage change against the D1 open. */
  percent: number;
  direction: 'up' | 'down' | 'flat';
}

export function computeDailyChange(
  currentRaw: number | null | undefined,
  openRaw: number | null | undefined,
  digits: number
): DailyChange | null {
  if (
    currentRaw === undefined || currentRaw === null || !Number.isFinite(currentRaw) || currentRaw <= 0 ||
    openRaw === undefined || openRaw === null || !Number.isFinite(openRaw) || openRaw <= 0
  ) {
    return null;
  }
  const diff = currentRaw - openRaw;
  const points = diff / pointRawForDigits(digits);
  const percent = (diff / openRaw) * 100;
  if (!Number.isFinite(points) || !Number.isFinite(percent)) return null;
  return {
    points,
    percent,
    direction: diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat',
  };
}

export function formatSignedPercent(percent: number, locale?: string): string {
  const sign = percent > 0 ? '+' : percent < 0 ? '-' : '';
  const abs = Math.abs(percent).toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sign}${abs}%`;
}

export function formatSignedPoints(points: number, locale?: string): string {
  const sign = points > 0 ? '+' : points < 0 ? '-' : '';
  const absValue = Math.abs(points);
  const rounded = Math.round(absValue * 10) / 10;
  const abs = Math.abs(rounded - Math.round(rounded)) < 1e-9
    ? Math.round(rounded).toLocaleString(locale, { maximumFractionDigits: 0 })
    : rounded.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${sign}${abs} pts`;
}

function parseRawPrice(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Accepts epoch seconds, epoch milliseconds, numeric strings or ISO strings. */
export function parseSpotTimestamp(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (raw instanceof Date) {
    const t = raw.getTime();
    return Number.isFinite(t) && t > 0 ? t : null;
  }
  let n: number;
  if (typeof raw === 'number') {
    n = raw;
  } else {
    const asNumber = Number(raw);
    if (Number.isFinite(asNumber)) {
      n = asNumber;
    } else {
      const parsed = Date.parse(String(raw));
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    }
  }
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n < 1e11) n *= 1000; // epoch seconds -> milliseconds
  return Math.round(n);
}

export interface DailySeed {
  open?: number;
  low?: number;
  high?: number;
}

/** Convert human OHLC from a D1 candle into raw wire values. */
export function dailySeedFromCandle(candle: {
  open?: unknown;
  high?: unknown;
  low?: unknown;
} | null | undefined): DailySeed | null {
  if (!candle) return null;
  const toRaw = (value: unknown): number | undefined => {
    if (value === undefined || value === null || value === '') return undefined;
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.round(n * CTRADER_PRICE_SCALE) : undefined;
  };
  const seed: DailySeed = {
    open: toRaw(candle.open),
    low: toRaw(candle.low),
    high: toRaw(candle.high),
  };
  if (seed.open === undefined && seed.low === undefined && seed.high === undefined) return null;
  return seed;
}

/**
 * Apply D1 metadata without fabricating bid/ask. A seed-only row therefore
 * renders dashes for BID/ASK until a real SPOT_EVENT arrives.
 */
export function applyDailySeed(
  prev: CtraderSpotTick | undefined,
  seed: DailySeed
): CtraderSpotTick {
  const base: CtraderSpotTick = prev ?? { dir: null, time: 0 };
  let lo = seed.low;
  let hi = seed.high;
  if (base.lo !== undefined && Number.isFinite(base.lo)) {
    lo = lo === undefined ? base.lo : Math.min(lo, base.lo);
  }
  if (base.hi !== undefined && Number.isFinite(base.hi)) {
    hi = hi === undefined ? base.hi : Math.max(hi, base.hi);
  }
  return {
    ...base,
    lo,
    hi,
    open: seed.open ?? base.open,
    daily: true,
  };
}

/**
 * Merge a real spot event. Missing bid or ask is preserved independently from
 * the previous tick — one side is never copied into the other. The daily L/H
 * only expands after a D1 baseline exists.
 */
export function mergeSpotTick(
  prev: CtraderSpotTick | undefined,
  input: { bid?: unknown; ask?: unknown; timestamp?: unknown; now?: number }
): CtraderSpotTick | null {
  const bid = parseRawPrice(input.bid);
  const ask = parseRawPrice(input.ask);
  if (bid === undefined && ask === undefined) return null;

  const now = input.now ?? Date.now();
  const time = parseSpotTimestamp(input.timestamp) ?? now;

  let dir = prev?.dir ?? null;
  if (ask !== undefined && prev?.ask !== undefined && ask !== prev.ask) {
    dir = ask > prev.ask ? 'up' : 'down';
  } else if (bid !== undefined && prev?.bid !== undefined && bid !== prev.bid) {
    dir = bid > prev.bid ? 'up' : 'down';
  }

  const next: CtraderSpotTick = {
    ...prev,
    bid: bid ?? prev?.bid,
    ask: ask ?? prev?.ask,
    dir,
    time,
    live: true,
  };

  if (prev?.daily) {
    const reference = bid ?? ask;
    if (reference !== undefined) {
      next.lo = prev.lo === undefined ? reference : Math.min(prev.lo, reference);
      next.hi = prev.hi === undefined ? reference : Math.max(prev.hi, reference);
    }
  }

  return next;
}

export const TICK_STALE_MS = 60_000;
export const MARKET_CLOSED_STALE_MS = 5 * 60_000;

/** Forex/metals/indices weekly close (Friday ~21:00 UTC → Sunday ~21:00 UTC). */
export function isWeekendMarketClosed(nowMs: number = Date.now()): boolean {
  const d = new Date(nowMs);
  const day = d.getUTCDay();
  const hour = d.getUTCHours();
  if (day === 6) return true;
  if (day === 5 && hour >= 21) return true;
  if (day === 0 && hour < 21) return true;
  return false;
}

export function isMarketClosed(
  symbolName: string,
  tick: Pick<CtraderSpotTick, 'live' | 'time'> | null | undefined,
  nowMs: number = Date.now()
): boolean {
  // Crypto is 24/7; only FX/metals/indices have the weekly close.
  if (groupCtraderSymbol(symbolName) === 'Crypto') return false;
  if (isWeekendMarketClosed(nowMs)) return true;
  if (tick?.live && tick.time > 0 && nowMs - tick.time > MARKET_CLOSED_STALE_MS) return true;
  return false;
}

export function isTickStale(
  tick: Pick<CtraderSpotTick, 'live' | 'time'> | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!tick?.live || !tick.time || tick.time <= 0) return true;
  return nowMs - tick.time > TICK_STALE_MS;
}

export function formatTickTime(timestampMs: number | null | undefined, locale?: string): string {
  if (timestampMs === null || timestampMs === undefined || !Number.isFinite(timestampMs) || timestampMs <= 0) {
    return '—';
  }
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

const CURRENCY_CODES = [
  'USD', 'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF', 'ZAR', 'TRY',
  'MXN', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'SGD', 'HKD', 'CNH', 'CNY',
];

const CURRENCY_FLAGS: Record<string, string> = {
  USD: '🇺🇸', EUR: '🇪🇺', GBP: '🇬🇧', JPY: '🇯🇵', AUD: '🇦🇺', NZD: '🇳🇿',
  CAD: '🇨🇦', CHF: '🇨🇭', ZAR: '🇿🇦', TRY: '🇹🇷', MXN: '🇲🇽', SEK: '🇸🇪',
  NOK: '🇳🇴', DKK: '🇩🇰', PLN: '🇵🇱', CZK: '🇨🇿', HUF: '🇭🇺', SGD: '🇸🇬',
  HKD: '🇭🇰', CNH: '🇨🇳', CNY: '🇨🇳',
};

function findCurrencyPair(symbolName: string): { base: string; quote: string } | null {
  const letters = (symbolName || '').toUpperCase().replace(/[^A-Z]/g, '');
  const codeSet = new Set(CURRENCY_CODES);
  for (let i = 0; i <= letters.length - 6; i++) {
    const base = letters.slice(i, i + 3);
    const quote = letters.slice(i + 3, i + 6);
    if (codeSet.has(base) && codeSet.has(quote)) {
      return { base, quote };
    }
  }
  return null;
}

export type SymbolVisual =
  | { kind: 'forex'; base: string; quote: string; baseFlag: string; quoteFlag: string }
  | { kind: 'generic'; group: CtraderSymbolGroup };

export function getSymbolVisual(symbolName: string): SymbolVisual {
  const group = groupCtraderSymbol(symbolName);
  if (group === 'Forex') {
    const pair = findCurrencyPair(symbolName);
    if (pair) {
      return {
        kind: 'forex',
        ...pair,
        baseFlag: CURRENCY_FLAGS[pair.base] ?? '🏳️',
        quoteFlag: CURRENCY_FLAGS[pair.quote] ?? '🏳️',
      };
    }
  }
  return { kind: 'generic', group };
}

export function resolveDefaultWatchlistSymbolIds(
  symbols: QuoteSymbolLike[],
  defaults: readonly string[] = DEFAULT_WATCHLIST_SYMBOLS
): number[] {
  const normalized = symbols
    .map((symbol) => ({ symbol, name: normalizeSymbolName(symbol.symbolName) }))
    .filter((entry) => Number.isFinite(Number(entry.symbol.symbolId)) && entry.name.length > 0);
  const pickedIds: number[] = [];
  const used = new Set<number>();

  const take = (symbolId: number) => {
    const id = Number(symbolId);
    if (!Number.isFinite(id) || used.has(id)) return false;
    used.add(id);
    pickedIds.push(id);
    return true;
  };

  for (const desired of defaults) {
    const aliases = DEFAULT_WATCHLIST_ALIASES[desired] ?? [normalizeSymbolName(desired)];
    let matched = false;

    for (const alias of aliases) {
      const exact = normalized.find((entry) => entry.name === alias && !used.has(Number(entry.symbol.symbolId)));
      if (exact && take(exact.symbol.symbolId)) {
        matched = true;
        break;
      }
    }
    if (matched) continue;

    for (const alias of aliases) {
      const fuzzy = normalized.find((entry) => {
        const id = Number(entry.symbol.symbolId);
        if (used.has(id)) return false;
        // Broker suffixes/prefixes: EURUSD.i, EURUSDm, mEURUSD, US30.cash.
        return (
          (entry.name.startsWith(alias) || entry.name.endsWith(alias)) &&
          entry.name.length <= alias.length + 4
        );
      });
      if (fuzzy && take(fuzzy.symbol.symbolId)) break;
    }
  }

  return pickedIds;
}

/** null means no stored key; [] means the user deliberately emptied their list. */
export function parseStoredWatchlist(raw: string | null): number[] | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(Number).filter((n) => Number.isFinite(n));
  } catch {
    return [];
  }
}

export function resolveWatchlistFromStorage(
  raw: string | null,
  symbols: QuoteSymbolLike[]
): { ids: number[]; shouldWrite: boolean } {
  const stored = parseStoredWatchlist(raw);
  if (stored !== null) return { ids: stored, shouldWrite: false };
  const defaults = resolveDefaultWatchlistSymbolIds(symbols);
  return { ids: defaults, shouldWrite: defaults.length > 0 };
}
