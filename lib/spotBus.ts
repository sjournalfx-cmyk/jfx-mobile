/**
 * Shared cTrader spot-price bus with reference-counted broker subscriptions.
 *
 * Problem it fixes: every consumer used to subscribe/unsubscribe directly.
 * When one screen unmounted (e.g. Quotes replaced by the Chart), its cleanup
 * sent UNSUBSCRIBE for symbols another mounted screen still needed — the
 * broker stops the feed connection-wide and the remaining screen goes dark
 * with no error. With the bus, the broker subscription lives until the LAST
 * holder releases it, and duplicate SUBSCRIBEs are coalesced.
 */
export interface BusTick {
  /** Raw wire values — usually scaled ints, occasionally ''/null on gaps. */
  bid?: number | string | null;
  ask?: number | string | null;
  /** Optional broker timestamp from the spot event (seconds or milliseconds). */
  timestamp?: number | string | null;
}

export type BusListener = (tick: BusTick) => void;
export type BatchBusListener = (symbolId: number, tick: BusTick) => void;

interface SpotBackend {
  subscribe: (accountId: number, symbolIds: number[], isDemo: boolean) => Promise<unknown>;
  unsubscribe: (accountId: number, symbolIds: number[], isDemo: boolean) => Promise<unknown>;
  addListener: (fn: (payloadType: number, payload: any, wsIsDemo: boolean) => void) => () => void;
  spotEvent: number;
  /** True when a subscribe failure means "wrong environment, retry other". */
  isCantRoute?: (e: any) => boolean;
}

let backendPromise: Promise<SpotBackend> | null = null;
let resolvedBackend: SpotBackend | null = null;
let globalDetach: (() => void) | null = null;

function defaultBackend(): Promise<SpotBackend> {
  if (!backendPromise) {
    backendPromise = import('../services/ctraderService').then((svc) => ({
      subscribe: (a, ids, d) => svc.subscribeToSpots(a, ids, d),
      unsubscribe: (a, ids, d) => svc.unsubscribeFromSpots(a, ids, d),
      addListener: (fn) => svc.addCtraderListener(fn),
      spotEvent: svc.PT.SPOT_EVENT,
      isCantRoute: (e) => svc.isCantRouteRequestError(e),
    }));
  }
  return backendPromise;
}

// Test seam: inject a fake backend (resets all bus state).
export function __configureSpotBackendForTests(
  backend: SpotBackend | null
): void {
  backendPromise = backend ? Promise.resolve(backend) : null;
  resolvedBackend = backend;
  globalDetach = null;
  refCounts.clear();
  listeners.clear();
  meta.clear();
}

const refKey = (accountId: number, isDemo: boolean, symbolId: number): string =>
  `${accountId}|${isDemo ? 'd' : 'l'}|${symbolId}`;

const refCounts = new Map<string, number>();
const listeners = new Map<string, Set<BusListener>>();
// actualDemo: env the broker subscription really lives on. Normally ===
// isDemo; set to the opposite env when the first SUBSCRIBE hits
// CANT_ROUTE_REQUEST and transparently falls back (history calls already
// do this via allowEnvironmentFallback — without it the live tail would
// sit frozen while candles load fine).
const meta = new Map<string, { isDemo: boolean; symbolId: number; actualDemo?: boolean }>();

async function ensureGlobalListener(be: SpotBackend): Promise<void> {
  if (globalDetach) return;
  globalDetach = be.addListener((payloadType, payload, wsIsDemo) => {
    if (payloadType !== be.spotEvent) return;
    const sid = Number(payload?.symbolId);
    if (!Number.isFinite(sid)) return;
    const tick: BusTick = { bid: payload?.bid, ask: payload?.ask, timestamp: payload?.timestamp };
    for (const [k, set] of listeners) {
      const m = meta.get(k);
      if (!m || m.symbolId !== sid) continue;
      if ((m.actualDemo ?? m.isDemo) !== wsIsDemo) continue;
      set.forEach((fn) => {
        try {
          fn(tick);
        } catch {
          /* a bad consumer must not break the bus */
        }
      });
    }
  });
}

export interface SpotHandle {
  /** Detach this listener; broker unsubscribes when the last holder leaves. */
  release: () => void;
}

/**
 * Hold a spot feed for one or more (account, env, symbol) entries with a single
 * batched broker SUBSCRIBE for newly needed symbols and a single batched
 * UNSUBSCRIBE when the last holders leave.
 */
export async function acquireSpots(
  accountId: number,
  isDemo: boolean,
  symbolIds: number[],
  listener: BatchBusListener
): Promise<SpotHandle> {
  const uniqueIds = [...new Set(symbolIds.map(Number).filter((n) => Number.isFinite(n) && n > 0))];
  if (uniqueIds.length === 0) {
    return { release: () => {} };
  }

  const perSymbol = new Map<number, { key: string; set: Set<BusListener>; wrapped: BusListener }>();
  const toSubscribe: number[] = [];

  for (const symbolId of uniqueIds) {
    const k = refKey(accountId, isDemo, symbolId);
    let set = listeners.get(k);
    if (!set) {
      set = new Set();
      listeners.set(k, set);
      meta.set(k, { isDemo, symbolId });
    }
    const wrapped: BusListener = (tick) => listener(symbolId, tick);
    set.add(wrapped);
    const refs = (refCounts.get(k) ?? 0) + 1;
    refCounts.set(k, refs);
    perSymbol.set(symbolId, { key: k, set, wrapped });
    if (refs === 1) toSubscribe.push(symbolId);
  }

  const isStillHeld = (symbolId: number): boolean => {
    const entry = perSymbol.get(symbolId);
    return Boolean(entry && refCounts.has(entry.key) && listeners.get(entry.key) === entry.set && entry.set.has(entry.wrapped));
  };

  const cleanupEntry = (symbolId: number): { unsubEnv: boolean | null } => {
    const entry = perSymbol.get(symbolId);
    if (!entry) return { unsubEnv: null };
    if (!entry.set.delete(entry.wrapped)) return { unsubEnv: null };
    const left = (refCounts.get(entry.key) ?? 1) - 1;
    if (left <= 0) {
      refCounts.delete(entry.key);
      if (listeners.get(entry.key) === entry.set) listeners.delete(entry.key);
      // Read the real env BEFORE dropping meta so UNSUBSCRIBE targets the
      // socket the subscription actually lives on.
      const env = meta.get(entry.key)?.actualDemo ?? isDemo;
      meta.delete(entry.key);
      return { unsubEnv: env };
    }
    refCounts.set(entry.key, left);
    return { unsubEnv: null };
  };

  const be = await defaultBackend();
  resolvedBackend = be;
  await ensureGlobalListener(be);

  let released = false;
  const unsubscribeGrouped = (idsByEnv: Map<boolean, number[]>) => {
    for (const [env, ids] of idsByEnv) {
      if (ids.length === 0) continue;
      void be.unsubscribe(accountId, ids, env).catch(() => {});
    }
  };

  if (toSubscribe.length > 0) {
    try {
      await be.subscribe(accountId, toSubscribe, isDemo);
      const staleIds = toSubscribe.filter((id) => !isStillHeld(id));
      if (staleIds.length > 0) {
        void be.unsubscribe(accountId, staleIds, isDemo).catch(() => {});
      }
    } catch (e) {
      const cantRoute = be.isCantRoute
        ? be.isCantRoute(e)
        : String((e as any)?.message || e).includes('CANT_ROUTE_REQUEST');
      if (cantRoute) {
        const stillNeeded = toSubscribe.filter((id) => isStillHeld(id));
        if (stillNeeded.length > 0) {
          try {
            await be.subscribe(accountId, stillNeeded, !isDemo);
            const staleFallback: number[] = [];
            for (const id of stillNeeded) {
              const entry = perSymbol.get(id)!;
              if (isStillHeld(id)) {
                meta.set(entry.key, { isDemo, symbolId: id, actualDemo: !isDemo });
              } else {
                staleFallback.push(id);
              }
            }
            if (staleFallback.length > 0) {
              void be.unsubscribe(accountId, staleFallback, !isDemo).catch(() => {});
            }
          } catch {
            // Both envs failed: drop failed entries so future mounts can retry.
            for (const id of stillNeeded) cleanupEntry(id);
            released = true;
          }
        }
      } else {
        // Non-routing subscribe error: clean up refs/listeners/meta for the
        // failed subscription instead of stranding refCount=1 forever.
        for (const id of toSubscribe) cleanupEntry(id);
        released = true;
      }
    }
  }

  return {
    release: () => {
      if (released) return;
      released = true;
      const byEnv = new Map<boolean, number[]>();
      for (const symbolId of uniqueIds) {
        const { unsubEnv } = cleanupEntry(symbolId);
        if (unsubEnv !== null) {
          const list = byEnv.get(unsubEnv) ?? [];
          list.push(symbolId);
          byEnv.set(unsubEnv, list);
        }
      }
      if (byEnv.size > 0) {
        const active = resolvedBackend;
        if (active) {
          for (const [env, ids] of byEnv) {
            void active.unsubscribe(accountId, ids, env).catch(() => {});
          }
        } else {
          unsubscribeGrouped(byEnv);
        }
      }
    },
  };
}

/**
 * Hold a spot feed for one (account, env, symbol). The broker SUBSCRIBE is
 * sent once for the first holder and UNSUBSCRIBE once for the last release.
 * The returned release is idempotent and safe to call after unmount races.
 */
export async function acquireSpot(
  accountId: number,
  isDemo: boolean,
  symbolId: number,
  listener: BusListener
): Promise<SpotHandle> {
  return acquireSpots(accountId, isDemo, [symbolId], (_sid, tick) => listener(tick));
}
