import { createClient } from '@supabase/supabase-js';

/**
 * Database-backed sliding-window rate limiter for the paid API proxies.
 *
 * State lives in Supabase (`consume_proxy_rate_limit` RPC) so the limit
 * holds across serverless instances. Fails closed: when the database or
 * RPC is unavailable callers must return 503 instead of serving unlimited
 * traffic.
 */
export async function rateLimit(
  key: string,
  limit: number,
  windowMs = 60_000,
): Promise<{ allowed: boolean; retryAfterMs?: number; unavailable?: boolean }> {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim().replace(/\/$/, '');
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!supabaseUrl || !serviceKey || !Number.isFinite(limit) || limit < 1 || windowMs < 1) {
    return { allowed: false, unavailable: true };
  }

  try {
    const supabase = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await supabase.rpc('consume_proxy_rate_limit', {
      p_key: key,
      p_limit: Math.floor(limit),
      p_window_seconds: Math.max(1, Math.ceil(windowMs / 1000)),
    });
    if (error || !Array.isArray(data) || data.length !== 1) {
      console.error('Global rate limiter failed:', error?.message || 'empty result');
      return { allowed: false, unavailable: true };
    }

    const result = data[0] as { allowed?: boolean; retry_after_seconds?: number };
    return {
      allowed: result.allowed === true,
      retryAfterMs: Math.max(0, Number(result.retry_after_seconds || 0) * 1000),
    };
  } catch (error) {
    console.error('Global rate limiter failed:', error);
    return { allowed: false, unavailable: true };
  }
}
