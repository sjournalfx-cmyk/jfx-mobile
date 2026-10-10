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
}

export type BusListener = (tick: BusTick) => void;

interface SpotBackend {
  subscribe: (accountId: number, symbolIds: number[], isDemo: boolean) => Promise<unknown>;
  unsubscribe: (accountId: number, symbolIds: number[], isDemo: boolean) => Promise<unknown>;
  addListener: (fn: (payloadType: number, payload: any, wsIsDemo: boolean) => void) => () => void;
  spotEvent: number;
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
const meta = new Map<string, { isDemo: boolean; symbolId: number }>();

async function ensureGlobalListener(be: SpotBackend): Promise<void> {
  if (globalDetach) return;
  globalDetach = be.addListener((payloadType, payload, wsIsDemo) => {
    if (payloadType !== be.spotEvent) return;
    const sid = Number(payload?.symbolId);
    if (!Number.isFinite(sid)) return;
    const tick: BusTick = { bid: payload?.bid, ask: payload?.ask };
    for (const [k, set] of listeners) {
      const m = meta.get(k);
      if (!m || m.symbolId !== sid) continue;
      if (m.isDemo !== wsIsDemo) continue;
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
  const k = refKey(accountId, isDemo, symbolId);
  let set = listeners.get(k);
  if (!set) {
    set = new Set();
    listeners.set(k, set);
    meta.set(k, { isDemo, symbolId });
  }
  set.add(listener);
  const refs = (refCounts.get(k) ?? 0) + 1;
  refCounts.set(k, refs);

  const be = await defaultBackend();
  resolvedBackend = be;
  await ensureGlobalListener(be);
  if (refs === 1) {
    // First holder pays the SUBSCRIBE; failures are swallowed — ticks may
    // already flow from an overlapping raw subscription elsewhere.
    await be.subscribe(accountId, [symbolId], isDemo).catch(() => {});
  }

  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      set!.delete(listener);
      const left = (refCounts.get(k) ?? 1) - 1;
      if (left <= 0) {
        refCounts.delete(k);
        listeners.delete(k);
        meta.delete(k);
        // Unsubscribe synchronously off the cached backend so unmount
        // cleanups can't strand (or resurrect) broker subscriptions.
        const be = resolvedBackend;
        if (be) {
          void be.unsubscribe(accountId, [symbolId], isDemo).catch(() => {});
        } else {
          void defaultBackend()
            .then((b) => b.unsubscribe(accountId, [symbolId], isDemo).catch(() => {}))
            .catch(() => {});
        }
      } else {
        refCounts.set(k, left);
      }
    },
  };
}
