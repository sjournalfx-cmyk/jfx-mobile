import { useEffect, useState } from 'react';

export interface CtraderSpotTick {
  /** Raw wire values (scaled integers — divide by 10^digits to display). */
  bid?: number;
  /** Raw wire values (scaled integers — divide by 10^digits to display). */
  ask?: number;
  /** Tick direction off ask: 'up' | 'down', null until the second tick. */
  dir: 'up' | 'down' | null;
  /** Session-observed extremes (raw wire values) for the MT5-style L/H line. */
  lo?: number;
  hi?: number;
  time: number;
}

export type CtraderSpotsMap = Record<string, CtraderSpotTick>;

const spotCache = new Map<string, CtraderSpotsMap>();
const spotKey = (accountId: number, isDemo: boolean) => `${accountId}:${isDemo ? 1 : 0}`;

export function clearSpotsCache(): void {
  spotCache.clear();
}

if (typeof window !== 'undefined') {
  window.addEventListener('ctrader_auth_logout', () => {
    clearSpotsCache();
  });
}

const CTRADER_PRICE_SCALE = 100000;
const SEED_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Live spot prices for a batch of symbols. Subscribes to the given ids,
 * tracks bid/ask + tick direction per symbol, and unsubscribes the previous
 * set whenever ids/account/env change or on unmount.
 *
 * cTrader's SUBSCRIBE_SPOTS_REQ does not return an initial snapshot, so on
 * quiet/closed markets (weekends, holidays) we also seed missing symbols from
 * the latest trendbar close until a real SPOT_EVENT arrives.
 */
export const useCtraderSpots = (
  ctidAccountId: string | number | null | undefined,
  isDemo: boolean,
  symbolIds: number[]
): CtraderSpotsMap => {
  const numericAccountId =
    ctidAccountId === null || ctidAccountId === undefined || ctidAccountId === ''
      ? null
      : Number(ctidAccountId);
  const validAccountId =
    numericAccountId !== null && Number.isFinite(numericAccountId) && numericAccountId > 0
      ? numericAccountId
      : null;

  const [ticks, setTicks] = useState<CtraderSpotsMap>(() =>
    validAccountId === null ? {} : spotCache.get(spotKey(validAccountId, isDemo)) ?? {}
  );

  // Stable key for the id set so the effect only reruns on real changes.
  const idsKey = [...symbolIds]
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b)
    .join(',');

  useEffect(() => {
    if (validAccountId === null || idsKey === '') {
      setTicks({});
      return;
    }
    const ids = idsKey.split(',').map(Number);
    let alive = true;
    let release: (() => void) | null = null;
    const cacheKey = spotKey(validAccountId, isDemo);

    // Seed any symbols that don't yet have a cached bid/ask from the latest
    // trendbar close so rows never sit stuck on "—" when no tick has arrived.
    const existingCache = spotCache.get(cacheKey) ?? {};
    const missingIds = ids.filter((id) => {
      const entry = existingCache[String(id)];
      return !entry || (entry.bid === undefined && entry.ask === undefined);
    });
    if (missingIds.length > 0) {
      void (async () => {
        try {
          const svc = await import('../services/ctraderService');
          if (!alive) return;
          const now = Date.now();
          const from = now - SEED_LOOKBACK_MS;
          await Promise.allSettled(
            missingIds.map(async (sid) => {
              let bars = await svc.getTrendbars(validAccountId, sid, 1, from, now, 1, 5, isDemo).catch(() => []);
              if (!bars.length) {
                bars = await svc.getTrendbars(validAccountId, sid, 9, from, now, 1, 5, isDemo).catch(() => []);
              }
              if (!alive || !bars.length) return;
              const last = bars[bars.length - 1];
              const rawClose = Math.round(Number(last.close) * CTRADER_PRICE_SCALE);
              if (!Number.isFinite(rawClose) || rawClose <= 0) return;
              const rawLow = Number.isFinite(Number(last.low)) ? Math.round(Number(last.low) * CTRADER_PRICE_SCALE) : undefined;
              const rawHigh = Number.isFinite(Number(last.high)) ? Math.round(Number(last.high) * CTRADER_PRICE_SCALE) : undefined;
              const key = String(sid);
              setTicks((prev) => {
                const existing = prev[key];
                if (existing && (existing.bid !== undefined || existing.ask !== undefined)) {
                  return prev;
                }
                const next = {
                  ...prev,
                  [key]: {
                    bid: rawClose,
                    ask: rawClose,
                    dir: null,
                    lo: rawLow,
                    hi: rawHigh,
                    time: Date.now(),
                  },
                };
                spotCache.set(cacheKey, next);
                return next;
              });
            })
          );
        } catch {
          /* offline / expired session: rows keep placeholders */
        }
      })();
    }

    // Single batched reference-counted bus subscription: avoids aborting and
    // reopening the SSE spot stream once per symbol in the watchlist.
    void (async () => {
      try {
        const { acquireSpots } = await import('../lib/spotBus');
        if (!alive) return;
        const handle = await acquireSpots(validAccountId, isDemo, ids, (sid, { bid: rawBid, ask: rawAsk }) => {
          if (!alive) return;
          const key = String(sid);
          const bid = rawBid !== undefined && rawBid !== null && rawBid !== '' ? Number(rawBid) : NaN;
          const ask = rawAsk !== undefined && rawAsk !== null && rawAsk !== '' ? Number(rawAsk) : NaN;
          setTicks((prev) => {
            const prevTick = prev[key];
            const prevAsk = prevTick?.ask;
            let dir = prevTick?.dir ?? null;
            if (Number.isFinite(ask) && Number.isFinite(prevAsk) && ask !== prevAsk) {
              dir = ask > (prevAsk as number) ? 'up' : 'down';
            }
            // Session L/H off bid (both raw wire values).
            const prevLo = prevTick?.lo;
            const prevHi = prevTick?.hi;
            const lo = Number.isFinite(bid) ? (prevLo === undefined ? bid : Math.min(prevLo, bid)) : prevLo;
            const hi = Number.isFinite(bid) ? (prevHi === undefined ? bid : Math.max(prevHi, bid)) : prevHi;
            const next = {
              ...prev,
              [key]: {
                bid: Number.isFinite(bid) ? bid : prevTick?.bid,
                ask: Number.isFinite(ask) ? ask : prevTick?.ask,
                dir,
                lo,
                hi,
                time: Date.now(),
              },
            };
            spotCache.set(cacheKey, next);
            return next;
          });
        });
        if (!alive) handle.release();
        else release = handle.release;
      } catch {
        /* offline / expired session: rows keep placeholders */
      }
    })();

    setTicks(spotCache.get(cacheKey) ?? {});

    return () => {
      alive = false;
      if (release) {
        release();
        release = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [validAccountId, isDemo, idsKey]);

  return ticks;
};
