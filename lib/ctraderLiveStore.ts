import { useCallback, useSyncExternalStore } from 'react';
import type { CtraderPosition } from '../services/ctraderService';

export interface CtraderLiveSnapshot {
  account: any | null;
  trader: any | null;
  positions: CtraderPosition[];
  orders: any[];
  error: string | null;
  updatedAt: number;
}

const POLL_MS = 10_000;
const FRESH_MS = 2_000;

const cache = new Map<string, CtraderLiveSnapshot>();
const listeners = new Map<string, Set<() => void>>();
const pollers = new Map<string, () => void>();
const inflight = new Map<string, Promise<void>>();

const keyFor = (ctidAccountId: number, isDemo: boolean) =>
  `${ctidAccountId}:${isDemo ? 'demo' : 'live'}`;

const emit = (key: string) => {
  const set = listeners.get(key);
  if (!set) return;
  set.forEach((fn) => {
    try {
      fn();
    } catch {
      /* stale listener */
    }
  });
};

export const getCtraderLiveSnapshot = (
  ctidAccountId: number | null,
  isDemo: boolean
): CtraderLiveSnapshot | null => {
  if (ctidAccountId === null) return null;
  return cache.get(keyFor(ctidAccountId, isDemo)) ?? null;
};

const NETWORK_ERROR_RE =
  /unable to resolve host|unknownhost|no address associated|failed to connect|sockettimeout|connection reset|network is unreachable|failed to fetch|load failed|networkerror|eofexception/i;

const formatLiveError = (raw: unknown): { message: string; isTransient: boolean } => {
  const msg = String((raw as any)?.message || raw || '').trim();
  if (!msg) return { message: 'Could not refresh account.', isTransient: false };
  if (NETWORK_ERROR_RE.test(msg)) {
    return { message: 'Connection interrupted — retrying…', isTransient: true };
  }
  return { message: msg, isTransient: false };
};

export const refreshCtraderLive = (
  ctidAccountId: number,
  isDemo: boolean,
  force: boolean = false
): Promise<void> => {
  const key = keyFor(ctidAccountId, isDemo);
  const pending = inflight.get(key);
  if (pending && !force) return pending;

  const run = (async () => {
    const svc = await import('../services/ctraderService');
    if (force) svc.invalidateReconcileCache(ctidAccountId);

    let loadError: string | null = null;
    let isTransientError = false;
    const [accounts, trader, snapshot] = await Promise.all([
      svc.getAccountsCached().catch(() => [] as any[]),
      svc.getTrader(ctidAccountId, isDemo).catch(() => null),
      svc.getReconcileSnapshot(ctidAccountId, isDemo).catch((e: any) => {
        const formatted = formatLiveError(e);
        loadError = formatted.message;
        isTransientError = formatted.isTransient;
        return null;
      }),
    ]);

    const prev = cache.get(key);
    const hasExistingData = Boolean(prev && (prev.account || prev.trader || prev.positions.length > 0 || prev.orders.length > 0));
    const account =
      (accounts || []).find(
        (a: any) => Number(a.ctidTraderAccountId) === Number(ctidAccountId)
      ) ?? prev?.account ?? null;

    // Don't replace healthy on-screen positions/balance with a noisy error banner
    // on a single transient DNS/network hiccup.
    const nextError = snapshot
      ? null
      : isTransientError && hasExistingData
        ? null
        : loadError ?? prev?.error ?? null;

    const next: CtraderLiveSnapshot = {
      account,
      trader: trader ?? prev?.trader ?? null,
      positions: snapshot ? snapshot.positions : prev?.positions ?? [],
      orders: snapshot ? snapshot.orders : prev?.orders ?? [],
      error: nextError,
      updatedAt: Date.now(),
    };

    cache.set(key, next);
    emit(key);
  })();

  if (!force) inflight.set(key, run);
  run
    .finally(() => {
      if (inflight.get(key) === run) inflight.delete(key);
    })
    .catch(() => {
      /* request errors are already reflected in the snapshot */
    });
  return run;
};

const startPolling = (ctidAccountId: number, isDemo: boolean) => {
  const key = keyFor(ctidAccountId, isDemo);
  if (pollers.has(key)) return;

  const cached = cache.get(key);
  if (!cached || Date.now() - cached.updatedAt > FRESH_MS) {
    void refreshCtraderLive(ctidAccountId, isDemo);
  }

  const intervalId = window.setInterval(() => {
    void refreshCtraderLive(ctidAccountId, isDemo);
  }, POLL_MS);

  let cancelled = false;
  let unsubscribe: (() => void) | null = null;
  import('../services/ctraderService')
    .then((svc) => {
      if (cancelled) return;
      unsubscribe = svc.addCtraderListener((payloadType, _payload, wsIsDemo) => {
        if (payloadType !== svc.PT.EXECUTION_EVENT) return;
        if (Boolean(wsIsDemo) !== isDemo) return;
        void refreshCtraderLive(ctidAccountId, isDemo, true);
      });
    })
    .catch(() => {
      /* offline */
    });

  pollers.set(key, () => {
    cancelled = true;
    window.clearInterval(intervalId);
    unsubscribe?.();
  });
};

export const subscribeCtraderLive = (
  ctidAccountId: number,
  isDemo: boolean,
  listener: () => void
): (() => void) => {
  const key = keyFor(ctidAccountId, isDemo);
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(listener);
  startPolling(ctidAccountId, isDemo);

  return () => {
    const current = listeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      listeners.delete(key);
      const stop = pollers.get(key);
      if (stop) {
        pollers.delete(key);
        stop();
      }
    }
  };
};

export const useCtraderLive = (
  ctidAccountId: number | null,
  isDemo: boolean
): CtraderLiveSnapshot | null => {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (ctidAccountId === null) return () => {};
      return subscribeCtraderLive(ctidAccountId, isDemo, listener);
    },
    [ctidAccountId, isDemo]
  );

  const getSnapshot = useCallback(
    () => getCtraderLiveSnapshot(ctidAccountId, isDemo),
    [ctidAccountId, isDemo]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

if (typeof window !== 'undefined') {
  window.addEventListener('ctrader_auth_logout', () => {
    for (const stop of pollers.values()) {
      try {
        stop();
      } catch {
        /* ignore cleanup error */
      }
    }
    pollers.clear();
    inflight.clear();
    cache.clear();
    listeners.forEach((_set, key) => emit(key));
  });
}
