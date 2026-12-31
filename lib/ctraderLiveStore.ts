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
const OPTIMISTIC_TTL_MS = 15_000;
const VOLUME_EPSILON = 1e-6;

// serverCache: last payload confirmed by the backend.
// cache: what consumers read = serverCache with optimistic overlays applied
// (close/amend/open take effect immediately, roll back on failure, and are
// pruned as soon as a server refresh confirms or expires after the TTL).
const serverCache = new Map<string, CtraderLiveSnapshot>();
const cache = new Map<string, CtraderLiveSnapshot>();
const listeners = new Map<string, Set<() => void>>();
const pollers = new Map<string, () => void>();
const inflight = new Map<string, Promise<void>>();
const refreshSeq = new Map<string, number>();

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

type TradeSide = 'buy' | 'sell';

interface AddOverlay {
  id: number;
  kind: 'add';
  createdAt: number;
  expiresAt: number;
  position: CtraderPosition;
  match: { symbolId: number; tradeSide: TradeSide; volume: number };
}

interface CloseOverlay {
  id: number;
  kind: 'close';
  createdAt: number;
  expiresAt: number;
  positionId: number;
  volume: number;
  /** Displayed volume this close targets (server <= target ⇒ confirmed). */
  targetVolume: number;
}

interface AmendOverlay {
  id: number;
  kind: 'amend';
  createdAt: number;
  expiresAt: number;
  positionId: number;
  stopLoss?: number;
  takeProfit?: number;
}

type OptimisticOverlay = AddOverlay | CloseOverlay | AmendOverlay;

const overlays = new Map<string, OptimisticOverlay[]>();
let overlaySeq = 0;
let tempPositionSeq = 0;

const sideOf = (value: unknown): TradeSide => {
  const s = String(value ?? '').toLowerCase();
  return s === 'sell' || Number(value) === 2 ? 'sell' : 'buy';
};

const levelOrUndefined = (value: unknown): number | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

const levelsEqual = (a: unknown, b: unknown): boolean => {
  const x = levelOrUndefined(a);
  const y = levelOrUndefined(b);
  if (x === undefined || y === undefined) return x === y;
  return Math.abs(x - y) <= Math.max(1e-9, Math.abs(x) * 1e-9);
};

const matchesAdd = (
  position: CtraderPosition,
  match: { symbolId: number; tradeSide: TradeSide; volume: number }
): boolean =>
  Number(position.symbolId) === Number(match.symbolId) &&
  sideOf(position.tradeSide) === match.tradeSide &&
  Math.abs(Number(position.volume) - match.volume) <= 1e-4;

const emptySnapshot = (): CtraderLiveSnapshot => ({
  account: null,
  trader: null,
  positions: [],
  orders: [],
  error: null,
  updatedAt: Date.now(),
});

/**
 * Recompute the displayed snapshot from serverCache + live optimistic
 * overlays, pruning confirmed/expired operations and notifying listeners.
 */
const rebuild = (key: string, prevServer?: CtraderLiveSnapshot | null) => {
  const server = serverCache.get(key) ?? null;
  const now = Date.now();
  const livePending = (overlays.get(key) ?? []).filter((op) => op.expiresAt > now);
  const keep: OptimisticOverlay[] = [];

  // Latest pending amend per position+field wins; earlier amends touching the
  // same field are superseded (not failures) and must not linger on top of a
  // newer server snapshot.
  const latestAmend = new Map<number, { stopLoss?: number; takeProfit?: number }>();
  for (const op of livePending) {
    if (op.kind !== 'amend') continue;
    const entry = latestAmend.get(op.positionId) ?? {};
    if (op.stopLoss !== undefined) entry.stopLoss = op.id;
    if (op.takeProfit !== undefined) entry.takeProfit = op.id;
    latestAmend.set(op.positionId, entry);
  }

  const prevIds = prevServer
    ? new Set(prevServer.positions.map((p) => Number(p.positionId)))
    : null;
  const consumedAddIds = new Set<number>();

  for (const op of livePending) {
    if (op.kind === 'add') {
      if (server) {
        // Confirm an optimistic open only when the server snapshot contains a
        // matching position that is new relative to the previous snapshot
        // (or, on a cold store, was opened no earlier than the optimistic
        // order). Comparing counts alone breaks when two identical orders
        // are opened back-to-back before the first refresh returns.
        const candidate = server.positions.find((p) => {
          if (!matchesAdd(p, op.match)) return false;
          const pid = Number(p.positionId);
          if (consumedAddIds.has(pid)) return false;
          if (prevIds && prevIds.has(pid)) return false;
          if (!prevIds) {
            const openMs = Date.parse(String(p.openTimestamp || ''));
            if (Number.isFinite(openMs) && openMs < op.createdAt - 5000) return false;
          }
          return true;
        });
        if (candidate) {
          consumedAddIds.add(Number(candidate.positionId));
          continue; // confirmed by server
        }
      }
      keep.push(op);
      continue;
    }
    if (op.kind === 'close') {
      if (server) {
        const current = server.positions.find((p) => Number(p.positionId) === op.positionId);
        if (!current) continue; // confirmed closed
        if (Number(current.volume) <= op.targetVolume + VOLUME_EPSILON) continue; // server reflects the close
      }
      keep.push(op);
      continue;
    }
    // Amend overlay.
    if (server) {
      const current = server.positions.find((p) => Number(p.positionId) === op.positionId);
      if (!current) continue; // position gone — amend is moot
      const latest = latestAmend.get(op.positionId);
      const activeSl = op.stopLoss !== undefined && latest?.stopLoss === op.id ? op.stopLoss : undefined;
      const activeTp = op.takeProfit !== undefined && latest?.takeProfit === op.id ? op.takeProfit : undefined;
      if (activeSl === undefined && activeTp === undefined) continue; // superseded by a newer amend
      const slDone = activeSl === undefined || levelsEqual(activeSl, current.stopLoss);
      const tpDone = activeTp === undefined || levelsEqual(activeTp, current.takeProfit);
      if (slDone && tpDone) continue; // confirmed by server
      keep.push({ ...op, stopLoss: activeSl, takeProfit: activeTp });
      continue;
    }
    keep.push(op);
  }

  if (keep.length === 0) overlays.delete(key);
  else overlays.set(key, keep);

  if (!server && keep.length === 0) {
    if (cache.delete(key)) emit(key);
    return;
  }

  let positions: CtraderPosition[] = server ? server.positions.slice() : [];
  for (const op of keep) {
    if (op.kind === 'add') {
      positions = [...positions, op.position];
    } else if (op.kind === 'close') {
      positions = positions.flatMap((p) => {
        if (Number(p.positionId) !== op.positionId) return [p];
        const remaining = Number(p.volume) - op.volume;
        if (remaining <= VOLUME_EPSILON) return [];
        return [{ ...p, volume: remaining }];
      });
    } else {
      positions = positions.map((p) => {
        if (Number(p.positionId) !== op.positionId) return p;
        const next = { ...p };
        if (op.stopLoss !== undefined) {
          next.stopLoss = op.stopLoss > 0 ? op.stopLoss : undefined;
        }
        if (op.takeProfit !== undefined) {
          next.takeProfit = op.takeProfit > 0 ? op.takeProfit : undefined;
        }
        return next;
      });
    }
  }

  const base = server ?? emptySnapshot();
  const next: CtraderLiveSnapshot = { ...base, positions };
  cache.set(key, next);
  emit(key);
};

const removeOverlay = (key: string, opId: number) => {
  const list = overlays.get(key);
  if (!list) return;
  const next = list.filter((op) => op.id !== opId);
  if (next.length === 0) overlays.delete(key);
  else overlays.set(key, next);
  rebuild(key);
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
  if (!force) {
    const pending = inflight.get(key);
    if (pending) return pending;
  }

  // Per-key sequence guard: a slow older refresh must never overwrite a
  // newer force refresh (post-trade / execution event).
  const seq = (refreshSeq.get(key) ?? 0) + 1;
  refreshSeq.set(key, seq);

  const run = (async () => {
    const svc = await import('../services/ctraderService');
    if (force) svc.invalidateReconcileCache(ctidAccountId);

    let loadError: string | null = null;
    let isTransientError = false;
    const [accounts, snapshot] = await Promise.all([
      svc.getAccountsCached().catch(() => [] as any[]),
      svc.fetchCtraderLiveSnapshot(ctidAccountId, isDemo).catch((e: any) => {
        const formatted = formatLiveError(e);
        loadError = formatted.message;
        isTransientError = formatted.isTransient;
        return null;
      }),
    ]);
    if (refreshSeq.get(key) !== seq) return;

    const prevServer = serverCache.get(key) ?? null;
    const prev = cache.get(key) ?? prevServer;
    const hasExistingData = Boolean(
      prev && (prev.account || prev.trader || prev.positions.length > 0 || prev.orders.length > 0)
    );
    const account =
      (accounts || []).find(
        (a: any) => Number(a.ctidTraderAccountId) === Number(ctidAccountId)
      ) ??
      prevServer?.account ??
      prev?.account ??
      null;

    // Don't replace healthy on-screen positions/balance with a noisy error
    // banner on a single transient DNS/network hiccup.
    const nextError = snapshot
      ? null
      : isTransientError && hasExistingData
        ? null
        : loadError ?? prevServer?.error ?? prev?.error ?? null;

    const next: CtraderLiveSnapshot = {
      account,
      trader: snapshot?.trader ?? prevServer?.trader ?? prev?.trader ?? null,
      positions: snapshot ? snapshot.positions : prevServer?.positions ?? prev?.positions ?? [],
      orders: snapshot ? snapshot.orders : prevServer?.orders ?? prev?.orders ?? [],
      error: nextError,
      updatedAt: Date.now(),
    };

    serverCache.set(key, next);
    rebuild(key, prevServer);
  })();

  inflight.set(key, run);
  run
    .finally(() => {
      if (inflight.get(key) === run) inflight.delete(key);
    })
    .catch(() => {
      /* request errors are already reflected in the snapshot */
    });
  return run;
};

/**
 * Build the placeholder position shown immediately after a market order is
 * accepted, until the next live snapshot swaps in the broker's real record.
 */
export const createOptimisticPosition = (input: {
  symbol: string;
  symbolId: number;
  tradeSide: TradeSide;
  volume: number;
  openPrice?: number;
  currentPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  openTimestamp?: string;
}): CtraderPosition => {
  tempPositionSeq -= 1; // negative ids never collide with broker position ids
  const openRaw = Number(input.openPrice);
  const openPrice = Number.isFinite(openRaw) && openRaw > 0 ? openRaw : 0;
  const currentRaw = Number(input.currentPrice);
  const currentPrice = Number.isFinite(currentRaw) && currentRaw > 0 ? currentRaw : openPrice;
  return {
    positionId: tempPositionSeq,
    symbol: input.symbol,
    symbolId: Number(input.symbolId),
    volume: Number(input.volume),
    tradeSide: input.tradeSide,
    openPrice,
    currentPrice,
    profit: 0,
    swap: 0,
    commission: 0,
    openTimestamp: input.openTimestamp ?? new Date().toISOString(),
    stopLoss: input.stopLoss && input.stopLoss > 0 ? input.stopLoss : undefined,
    takeProfit: input.takeProfit && input.takeProfit > 0 ? input.takeProfit : undefined,
  };
};

/**
 * Show a newly opened position immediately. Confirmed (and overlay dropped)
 * as soon as a server snapshot contains the matching real position, or
 * expires after OPTIMISTIC_TTL_MS. Returns a rollback callback.
 */
export const optimisticOpenPosition = (
  ctidAccountId: number,
  isDemo: boolean,
  position: CtraderPosition,
  match?: Partial<{ symbolId: number; tradeSide: TradeSide; volume: number }>
): (() => void) => {
  const key = keyFor(ctidAccountId, isDemo);
  const m = {
    symbolId: Number(match?.symbolId ?? position.symbolId),
    tradeSide: sideOf(match?.tradeSide ?? position.tradeSide),
    volume: Number(match?.volume ?? position.volume),
  };
  const now = Date.now();
  const op: AddOverlay = {
    id: ++overlaySeq,
    kind: 'add',
    createdAt: now,
    expiresAt: now + OPTIMISTIC_TTL_MS,
    position,
    match: m,
  };
  const list = overlays.get(key) ?? [];
  list.push(op);
  overlays.set(key, list);
  rebuild(key);
  return () => removeOverlay(key, op.id);
};

/**
 * Remove (or shrink, for a partial close) a position from the displayed
 * snapshot right away. Returns a rollback callback for failures.
 */
export const optimisticClosePosition = (
  ctidAccountId: number,
  isDemo: boolean,
  positionId: number,
  volume: number
): (() => void) => {
  const key = keyFor(ctidAccountId, isDemo);
  const id = Number(positionId);
  const vol = Number(volume);
  if (!Number.isFinite(id) || id <= 0 || !Number.isFinite(vol) || vol <= 0) {
    return () => {};
  }
  const serverPos = serverCache.get(key)?.positions.find((p) => Number(p.positionId) === id);
  const displayedPos = cache.get(key)?.positions.find((p) => Number(p.positionId) === id);
  // Target the currently displayed volume (which already subtracts earlier
  // pending close overlays) so back-to-back partial closes compose correctly.
  const baseVol = Number(displayedPos?.volume ?? serverPos?.volume ?? vol);
  const safeBase = Number.isFinite(baseVol) && baseVol > 0 ? baseVol : vol;
  const now = Date.now();
  const op: CloseOverlay = {
    id: ++overlaySeq,
    kind: 'close',
    createdAt: now,
    expiresAt: now + OPTIMISTIC_TTL_MS,
    positionId: id,
    volume: vol,
    targetVolume: Math.max(0, safeBase - vol),
  };
  const list = overlays.get(key) ?? [];
  list.push(op);
  overlays.set(key, list);
  rebuild(key);
  return () => removeOverlay(key, op.id);
};

/**
 * Apply SL/TP changes to the displayed position immediately. `0` removes the
 * level, `undefined` leaves it unchanged (same convention as amendPositionSltp).
 */
export const optimisticAmendPosition = (
  ctidAccountId: number,
  isDemo: boolean,
  positionId: number,
  levels: { stopLoss?: number; takeProfit?: number }
): (() => void) => {
  const key = keyFor(ctidAccountId, isDemo);
  const id = Number(positionId);
  if (!Number.isFinite(id) || id <= 0) return () => {};
  if (levels.stopLoss === undefined && levels.takeProfit === undefined) return () => {};
  const now = Date.now();
  const op: AmendOverlay = {
    id: ++overlaySeq,
    kind: 'amend',
    createdAt: now,
    expiresAt: now + OPTIMISTIC_TTL_MS,
    positionId: id,
    stopLoss: levels.stopLoss,
    takeProfit: levels.takeProfit,
  };
  const list = overlays.get(key) ?? [];
  list.push(op);
  overlays.set(key, list);
  rebuild(key);
  return () => removeOverlay(key, op.id);
};

const startPolling = (ctidAccountId: number, isDemo: boolean) => {
  const key = keyFor(ctidAccountId, isDemo);
  if (pollers.has(key)) return;

  const cached = serverCache.get(key);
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
    refreshSeq.clear();
    overlays.clear();
    serverCache.clear();
    cache.clear();
    listeners.forEach((_set, key) => emit(key));
  });
}
