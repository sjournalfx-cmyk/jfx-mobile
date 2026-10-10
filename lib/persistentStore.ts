import { Capacitor } from '@capacitor/core';

/**
 * Native-safe key/value store.
 *
 * Why this exists: on Android/iOS the WebView's `window.localStorage` is
 * TRANSIENT — the OS can reclaim it when low on space, and historic
 * WebView origin changes wiped it on every force-close (Capacitor #636).
 * That is exactly how cTrader imports "vanished" after an APK restart:
 * trades lived in Supabase but their portfolio assignment lived only in
 * `jfx_trade_portfolios_<userId>` in localStorage.
 *
 * Strategy (dual-write, staged reads):
 * - Web: plain localStorage (synchronous, reliable enough in browsers).
 * - Native: Capacitor Preferences (SharedPreferences/UserDefaults, survives
 *   restarts) as the durable copy + localStorage as a fast sync mirror.
 * - Reads are synchronous from the in-memory/localStorage mirror so
 *   hot paths (overlay lookups per row) never await.
 * - `hydrateFromNative()` copies Preferences -> localStorage mirror on boot,
 *   before the first Supabase fetch.
 */

const isNative = (() => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
})();

const memCache = new Map<string, string | null>();

async function preferences(): Promise<typeof import('@capacitor/preferences').Preferences | null> {
  if (!isNative) return null;
  try {
    const { Preferences } = await import('@capacitor/preferences');
    return Preferences;
  } catch {
    return null;
  }
}

export const persistentGetSync = (key: string): string | null => {
  if (memCache.has(key)) return memCache.get(key) ?? null;
  try {
    if (typeof window === 'undefined') return null;
    const v = window.localStorage.getItem(key);
    memCache.set(key, v);
    return v;
  } catch {
    return null;
  }
};

/** Dual-write: localStorage mirror (sync) + Preferences durable copy (async). */
export const persistentSet = (key: string, value: string): void => {
  memCache.set(key, value);
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(key, value);
  } catch {
    /* quota/blocked — Preferences copy below still lands */
  }
  if (isNative) {
    void preferences().then(p => p?.set({ key, value }).catch(() => {}));
  }
};

export const persistentRemove = (key: string): void => {
  memCache.delete(key);
  try {
    if (typeof window !== 'undefined') window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
  if (isNative) {
    void preferences().then(p => p?.remove({ key }).catch(() => {}));
  }
};

/**
 * Copy durable native copies into the sync mirror. Call once at boot for the
 * keys that must survive an APK kill (portfolios, overlay, offline queue).
 * Missing keys resolve to null and are skipped.
 */
export const hydrateKeysFromNative = async (keys: string[]): Promise<void> => {
  if (!isNative || keys.length === 0) return;
  const prefs = await preferences();
  if (!prefs) return;
  await Promise.all(
    keys.map(async key => {
      try {
        const { value } = await prefs.get({ key });
        if (value !== null && value !== undefined) {
          memCache.set(key, value);
          try {
            window.localStorage.setItem(key, value);
          } catch {
            /* mirror failed — sync reads still hit memCache */
          }
        }
      } catch {
        /* per-key failure must not block boot */
      }
    })
  );
};

/** All Preferences keys (native) — used to discover per-user keys to hydrate. */
export const listNativeKeys = async (): Promise<string[]> => {
  if (!isNative) return [];
  try {
    const prefs = await preferences();
    const { keys } = (await prefs?.keys()) ?? { keys: [] as string[] };
    return keys ?? [];
  } catch {
    return [];
  }
};

/**
 * Hydrate every known durable key for a user: portfolio list, active id,
 * trade-portfolio overlay, offline queue, EA session + bridge balance.
 */
export const hydrateUserKeysFromNative = async (userId: string | null): Promise<void> => {
  const uid = userId || 'guest';
  const staticKeys = [
    `jfx_trade_portfolios_${uid}`,
    `jfx_portfolios_${uid}`,
    `jfx_active_portfolio_${uid}`,
    `jfx_offline_trades_${uid}`,
    `jfx_ea_session_${uid}`,
    `jfx_last_bridge_balance_${uid}`,
  ];
  // Direct keys first (fast path when key names are stable).
  await hydrateKeysFromNative(staticKeys);
  // Then sweep any other jfx_* keys present natively but missing locally
  // (e.g. keys written by an older build under a different user id scheme).
  try {
    const nativeKeys = await listNativeKeys();
    const missing = nativeKeys.filter(
      k =>
        k.startsWith('jfx_') &&
        typeof window !== 'undefined' &&
        window.localStorage.getItem(k) === null
    );
    if (missing.length > 0) await hydrateKeysFromNative(missing.slice(0, 50));
  } catch {
    /* sweep is best-effort */
  }
};
