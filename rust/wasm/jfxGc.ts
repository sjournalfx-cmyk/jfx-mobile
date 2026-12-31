/**
 * Typed TS wrapper over the `jfx_gc` WASM build.
 *
 * Mirrors the cache-eviction, TTL-expiration, and stale-key pruning policies
 * from `lib/cacheService.ts`, `lib/candleStore.ts`, and `lib/tradingLocks.ts`.
 * Falls back transparently to identical pure JS when WASM hasn't initialized yet.
 *
 * Build the WASM with:
 *   wasm-pack build --target web rust/crates/jfx_gc
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
import * as wasmPkg from '../crates/jfx_gc/pkg/jfx_gc.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const wasm = wasmPkg as any;

export interface TimedKey {
  key: string;
  at: number;
}

let ready = false;
let initPromise: Promise<void> | null = null;

export const initJfxGc = async (): Promise<void> => {
  if (ready) return;
  if (!initPromise) {
    initPromise = Promise.resolve()
      .then(() => wasm.default?.())
      .then(() => {
        ready = true;
      })
      .catch(() => {
        initPromise = null;
      });
  }
  await initPromise;
};

export const isJfxGcReady = (): boolean => ready;

export const ttlExpiredKeys = (entries: TimedKey[], nowMs = Date.now()): string[] => {
  if (ready) {
    return JSON.parse(wasm.ttl_expired_keys_json(JSON.stringify(entries), nowMs)) as string[];
  }
  return entries.filter((e) => nowMs > e.at).map((e) => e.key);
};

export const selectMemoryEvictionKey = (
  keysInOrder: string[],
  maxEntries: number,
  incomingKey: string,
): string | null => {
  if (ready) {
    return JSON.parse(
      wasm.select_memory_eviction_key_json(JSON.stringify(keysInOrder), maxEntries, incomingKey),
    ) as string | null;
  }
  if (keysInOrder.length < maxEntries || keysInOrder.includes(incomingKey)) return null;
  return keysInOrder[0] ?? null;
};

export const selectCandleLruQuarter = (entries: TimedKey[], keepKey: string): string[] => {
  if (ready) {
    return JSON.parse(wasm.select_candle_lru_quarter_json(JSON.stringify(entries), keepKey)) as string[];
  }
  const candidates = entries.filter((e) => e.key !== keepKey).sort((a, b) => a.at - b.at);
  if (candidates.length === 0) return [];
  const count = Math.max(1, Math.floor(candidates.length / 4));
  return candidates.slice(0, count).map((e) => e.key);
};

export const selectCandleBudgetExcess = (entries: TimedKey[], maxKeys: number): string[] => {
  if (ready) {
    return JSON.parse(wasm.select_candle_budget_excess_json(JSON.stringify(entries), maxKeys)) as string[];
  }
  if (entries.length <= maxKeys) return [];
  return [...entries]
    .sort((a, b) => a.at - b.at)
    .slice(0, entries.length - maxKeys)
    .map((e) => e.key);
};

export const selectStaleLockStatKeys = (
  keys: string[],
  statsPrefix: string,
  statsCutoffDay: string,
): string[] => {
  if (ready) {
    return JSON.parse(
      wasm.select_stale_lock_stat_keys_json(JSON.stringify(keys), statsPrefix, statsCutoffDay),
    ) as string[];
  }
  return keys.filter((key) => {
    if (!key.startsWith(statsPrefix) || key.length < 10) return false;
    const day = key.slice(-10);
    return /^\d{4}-\d{2}-\d{2}$/.test(day) && day < statsCutoffDay;
  });
};

export const selectStaleNoticeKeys = (
  noticeEntries: TimedKey[],
  noticeCutoffMs: number,
): string[] => {
  if (ready) {
    return JSON.parse(
      wasm.select_stale_notice_keys_json(JSON.stringify(noticeEntries), noticeCutoffMs),
    ) as string[];
  }
  return noticeEntries
    .filter((e) => Number.isFinite(e.at) && e.at < noticeCutoffMs)
    .map((e) => e.key);
};
