import { useEffect, useState } from 'react';
import {
  applyDailySeed,
  dailySeedFromCandle,
  mergeSpotTick,
  type CtraderSpotTick,
  type CtraderSpotsMap,
} from '../lib/ctraderQuotes';

export type { CtraderSpotTick, CtraderSpotsMap } from '../lib/ctraderQuotes';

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

const D1_PERIOD = 12;
const SEED_LOOKBACK_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Live spot prices for a batch of symbols. Subscribes to the given ids and
 * tracks bid and ask independently per symbol. cTrader's SUBSCRIBE_SPOTS_REQ
 * has no initial snapshot, so for quiet markets we seed the latest D1 OHLC
 * (daily L/H + open only — never a synthetic bid/ask pair) until a real
 * SPOT_EVENT arrives.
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

    // Seed D1 OHLC metadata for symbols that have not been seeded yet. This
    // only fills daily L/H/open — bid and ask stay undefined until a real
    // spot event arrives, so the two sides are never fabricated as equal.
    const existingCache = spotCache.get(cacheKey) ?? {};
    const missingDailyIds = ids.filter((id) => existingCache[String(id)]?.daily !== true);
    if (missingDailyIds.length > 0) {
      void (async () => {
        try {
          const svc = await import('../services/ctraderService');
          if (!alive) return;
          const now = Date.now();
          const from = now - SEED_LOOKBACK_MS;
          await Promise.allSettled(
            missingDailyIds.map(async (sid) => {
              const bars = await svc
                .getTrendbars(validAccountId, sid, D1_PERIOD, from, now, 2, 5, isDemo)
                .catch(() => []);
              if (!alive || !bars.length) return;
              const last = bars[bars.length - 1];
              const seed = dailySeedFromCandle(last);
              if (!seed) return;
              const key = String(sid);
              setTicks((prev) => {
                const next = {
                  ...prev,
                  [key]: applyDailySeed(prev[key], seed),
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
        const handle = await acquireSpots(
          validAccountId,
          isDemo,
          ids,
          (sid, { bid, ask, timestamp }) => {
            if (!alive) return;
            const key = String(sid);
            const receivedAt = Date.now();
            setTicks((prev) => {
              const nextTick = mergeSpotTick(prev[key], { bid, ask, timestamp, now: receivedAt });
              if (!nextTick) return prev;
              const next = { ...prev, [key]: nextTick };
              spotCache.set(cacheKey, next);
              return next;
            });
          }
        );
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
