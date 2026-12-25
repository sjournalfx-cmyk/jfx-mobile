import { CapacitorHttp } from '@capacitor/core';
import { Candle } from '../types';
import { apiUrl, isNative } from './capacitor';

// Client helper for the SHARED candle store (server-harvested cTrader history
// published to Supabase via /api/candles/harvest). Lets the Backtest Lab load
// charts without any personal cTrader connection.

export const normSymbol = (s: string) => s.toUpperCase().replace(/[/_]/g, '');

async function getJson(url: string): Promise<{ ok: boolean; data: any }> {
  if (isNative) {
    const res = await CapacitorHttp.request({ method: 'GET', url });
    const ok = res.status >= 200 && res.status < 300;
    const data = ok
      ? (typeof res.data === 'string' ? JSON.parse(res.data) : res.data)
      : null;
    return { ok, data };
  }
  const res = await fetch(url);
  if (!res.ok) return { ok: false, data: null };
  return { ok: true, data: await res.json() };
}

/**
 * Fetch a shared series. Returns null when the store doesn't have it yet or
 * the network fails — callers fall back to the personal cTrader flow.
 * `since` (unix seconds) limits the response to bars newer than the caller's
 * newest local bar, for incremental top-ups.
 */
export async function fetchSharedCandles(
  symbol: string,
  timeframe: string,
  since?: number
): Promise<Candle[] | null> {
  try {
    const params = new URLSearchParams({
      symbol: normSymbol(symbol),
      timeframe: timeframe.toUpperCase(),
    });
    if (since && since > 0) params.set('since', String(since));
    const { ok, data } = await getJson(apiUrl(`/api/candles?${params.toString()}`));
    if (!ok || !data) return null;
    if (!Array.isArray(data.bars) || data.bars.length === 0) return null;
    const candles: Candle[] = data.bars.filter(
      (b: any) =>
        b &&
        typeof b.time === 'number' && isFinite(b.time) &&
        typeof b.open === 'number' && typeof b.high === 'number' &&
        typeof b.low === 'number' && typeof b.close === 'number'
    );
    return candles.length > 0 ? candles : null;
  } catch {
    return null;
  }
}

/** Metadata-only probe: does the shared store hold this series at all? */
export async function sharedSeriesExists(symbol: string, timeframe: string): Promise<boolean> {
  try {
    const params = new URLSearchParams({ symbol: normSymbol(symbol), timeframe: timeframe.toUpperCase() });
    const { ok } = await getJson(apiUrl(`/api/candles?${params.toString()}`));
    return ok;
  } catch {
    return false;
  }
}
