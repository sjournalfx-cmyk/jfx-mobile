import { supabase } from './supabase';

export type ApiKeyRow = {
  id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
  status: 'active' | 'revoked';
  revoked_at: string | null;
  portfolio_id: string | null;
};

const listeners = new Set<() => void>();

/** Notify listeners (e.g. usePortfolios, Agent Home) that API keys changed. */
export const notifyAgentKeysChanged = (): void => {
  listeners.forEach((fn) => {
    try { fn(); } catch { /* listener error must not break key operations */ }
  });
};

/** Subscribe to API-key create/revoke events. Returns an unsubscribe fn. */
export const subscribeAgentKeysChanged = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};

/** List the caller's API keys (throws on RPC failure so callers can surface it). */
export const listApiKeys = async (): Promise<ApiKeyRow[]> => {
  const { data, error } = await supabase.rpc('list_api_keys');
  if (error) throw new Error(error.message || 'Failed to load API keys.');
  return (data ?? []) as ApiKeyRow[];
};

/** Active keys bound to each portfolio: `{ [portfolioId]: count }`. Fails open. */
export const fetchActiveBoundKeyCounts = async (): Promise<Record<string, number>> => {
  try {
    const keys = await listApiKeys();
    const counts: Record<string, number> = {};
    for (const key of keys) {
      if (key.status !== 'active' || !key.portfolio_id) continue;
      counts[key.portfolio_id] = (counts[key.portfolio_id] || 0) + 1;
    }
    return counts;
  } catch {
    return {};
  }
};

/** Active keys bound to a specific portfolio, most recently used first. */
export const activeBoundKeysForPortfolio = (
  keys: ApiKeyRow[],
  portfolioId: string | null | undefined,
): ApiKeyRow[] => {
  if (!portfolioId) return [];
  return keys
    .filter((k) => k.status === 'active' && k.portfolio_id === portfolioId)
    .sort((a, b) => {
      const at = a.last_used_at ? Date.parse(a.last_used_at) : 0;
      const bt = b.last_used_at ? Date.parse(b.last_used_at) : 0;
      return bt - at;
    });
};

/** True when the key's expiry is in the past (or within `withinMs`). */
export const isKeyExpiringSoon = (
  key: Pick<ApiKeyRow, 'expires_at'>,
  withinMs: number = 7 * 86400000,
  now: number = Date.now(),
): boolean => {
  if (!key.expires_at) return false;
  const t = Date.parse(key.expires_at);
  if (!Number.isFinite(t)) return false;
  return t - now <= withinMs;
};

export const isKeyExpired = (
  key: Pick<ApiKeyRow, 'expires_at'>,
  now: number = Date.now(),
): boolean => {
  if (!key.expires_at) return false;
  const t = Date.parse(key.expires_at);
  return Number.isFinite(t) && t <= now;
};
