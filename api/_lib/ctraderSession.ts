/**
 * Shared cTrader broker-session helpers (extracted verbatim from
 * api/ctrader/trade.ts so new agent routes reuse one copy):
 * WS session open, refresh-token mint, and the cached/lease-guarded
 * per-user access-token loader.
 */
import WebSocket from 'ws';
import { setCtraderRefreshLease } from './ctraderTokenLock.js';
import { persistRotatedCtraderToken } from './ctraderTokens.js';

const CTRADER_TOKEN_URL = 'https://openapi.ctrader.com/apps/token';

export interface WsSession {
  send: (payloadType: number, payload: Record<string, any>) => Promise<any>;
  /** Subscribe to server-push events (e.g. 2131 spot ticks). Returns an unsubscribe fn. */
  onEvent: (listener: (payloadType: number, payload: Record<string, any>) => void) => () => void;
  close: () => void;
}

/** Parse isDemo safely — Boolean("false") === true, so handle strings explicitly. */
export function parseIsDemo(value: unknown, defaultValue = true): boolean {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const s = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'y', 'demo', 'paper'].includes(s)) return true;
  if (['false', '0', 'no', 'n', 'live', 'real'].includes(s)) return false;
  return defaultValue;
}

export function openCtraderSession(
  host: string,
  clientId: string,
  clientSecret: string,
  ctidTraderAccountId: number,
  accessToken: string,
  timeoutMs: number = 25000,
): Promise<WsSession> {
  return new Promise((resolve, reject) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(`wss://${host}:5036`);
    } catch (e) {
      return reject(e);
    }

    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { ws.close(); } catch {}
        reject(new Error(`Connection timeout to ${host}`));
      }
    }, timeoutMs);

    let msgId = 0;
    const pending = new Map<
      string,
      { resolve: (v: any) => void; reject: (err: any) => void; timer: ReturnType<typeof setTimeout> }
    >();
    const eventListeners = new Set<(payloadType: number, payload: Record<string, any>) => void>();

    const failAllPending = (err: Error) => {
      for (const [, p] of pending) {
        clearTimeout(p.timer);
        p.reject(err);
      }
      pending.clear();
    };

    const send = (payloadType: number, payload: Record<string, any>, reqTimeoutMs = 30000): Promise<any> =>
      new Promise((res, rej) => {
        if (ws.readyState !== WebSocket.OPEN) {
          rej(new Error('cTrader session closed'));
          return;
        }
        const clientMsgId = `api_${++msgId}_${Date.now()}`;
        const reqTimer = setTimeout(() => {
          pending.delete(clientMsgId);
          rej(new Error(`Request timed out (payloadType ${payloadType})`));
        }, reqTimeoutMs);
        pending.set(clientMsgId, { resolve: res, reject: rej, timer: reqTimer });
        ws.send(JSON.stringify({ clientMsgId, payloadType, payload }), (err) => {
          if (err) {
            clearTimeout(reqTimer);
            pending.delete(clientMsgId);
            rej(err);
          }
        });
      });

    const onEvent = (listener: (payloadType: number, payload: Record<string, any>) => void) => {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    };

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.clientMsgId && pending.has(msg.clientMsgId)) {
          const p = pending.get(msg.clientMsgId)!;
          pending.delete(msg.clientMsgId);
          clearTimeout(p.timer);
          if (msg.payloadType === 2142 || msg.payloadType === 2132) {
            const desc = msg.payload?.description || msg.payload?.errorCode || 'cTrader Error';
            p.reject(new Error(desc));
          } else {
            p.resolve(msg.payload);
          }
          return;
        }
        // Server-push events (or unmatched execution/error events): fan out once.
        const ptNum = Number(msg.payloadType);
        if (!msg.clientMsgId || ptNum === 2131 || ptNum === 2126 || ptNum === 2132 || ptNum === 2123) {
          for (const listener of eventListeners) {
            try { listener(ptNum, msg.payload || {}); } catch { /* listener isolation */ }
          }
        }
      } catch {}
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      failAllPending(err instanceof Error ? err : new Error(String(err)));
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    ws.on('close', () => {
      clearTimeout(timer);
      const err = new Error('cTrader session closed');
      failAllPending(err);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    ws.on('open', async () => {
      try {
        await send(2100, { clientId, clientSecret });
        if (ctidTraderAccountId && ctidTraderAccountId > 0) {
          await send(2102, { ctidTraderAccountId, accessToken });
        }

        clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve({
            send,
            onEvent,
            close: () => {
              try { ws.close(); } catch {}
            },
          });
        }
      } catch (err) {
        clearTimeout(timer);
        try { ws.close(); } catch {}
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    });
  });
}

/**
 * Mint a fresh cTrader access token from a refresh token. Returns the
 * rotated token pair — callers must persist the replacement refresh token
 * via persistRotatedCtraderToken (upsert, throwing on failure) because
 * cTrader refresh tokens are single-use.
 */
export async function mintAccessToken(
  clientId: string,
  clientSecret: string,
  refreshToken: string,
): Promise<{ accessToken: string; refreshToken: string | null; expiresInSeconds: number }> {
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId,
    client_secret: clientSecret,
  });

  // Bound the mint (see refresh.ts): an unbounded fetch that hangs until the
  // invocation is killed orphans the refresh lease with no clean failure.
  // Use POST form body so client_secret/refresh_token never sit in query logs.
  const res = await fetch(CTRADER_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
    signal: AbortSignal.timeout(25000),
  });

  const body = await res.json().catch(() => ({}));
  const accessToken = body.accessToken || body.access_token;
  const newRefreshToken = body.refreshToken || body.refresh_token;
  if (!res.ok || body.errorCode || body.error || !accessToken) {
    const msg = body.description || body.error_description || body.errorCode || body.error || `cTrader refresh failed (HTTP ${res.status})`;
    throw new Error(msg);
  }

  return {
    accessToken: String(accessToken),
    refreshToken: newRefreshToken ? String(newRefreshToken) : null,
    expiresInSeconds: Number.isFinite(Number(body.expiresIn ?? body.expires_in))
      ? Math.max(60, Number(body.expiresIn ?? body.expires_in))
      : 300,
  };
}

/**
 * Resolve a user's cTrader access token server-side: reuse the cached
 * access token while valid, otherwise mint under a short DB lease so
 * concurrent requests serialize instead of burning single-use grants.
 */
export async function loadUserCtraderAccessToken({
  supabaseUrl,
  serviceKey,
  clientId,
  clientSecret,
  userId,
}: {
  supabaseUrl: string;
  serviceKey: string;
  clientId: string;
  clientSecret: string;
  userId: string;
}): Promise<{ accessToken: string; defaultAccountId: number | null; defaultIsDemo: boolean } | null> {
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
  type StoredToken = {
    refresh_token?: string;
    default_account_id?: number | string | null;
    is_demo?: boolean | string | null;
    access_token?: string | null;
    access_token_expires_at?: string | null;
  };
  const loadStoredToken = async (): Promise<StoredToken | null> => {
    const response = await fetch(`${supabaseUrl}/rest/v1/user_ctrader_tokens?user_id=eq.${userId}&select=refresh_token,default_account_id,is_demo,access_token,access_token_expires_at`, { headers });
    if (!response.ok) throw new Error('ctrader_token_store_unavailable');
    const rows = await response.json().catch(() => []);
    return Array.isArray(rows) ? rows[0] || null : null;
  };
  const readDefaults = (stored: StoredToken | null) => ({
    defaultAccountId: stored?.default_account_id ? Number(stored.default_account_id) : null,
    defaultIsDemo: stored?.is_demo !== undefined ? parseIsDemo(stored.is_demo, true) : true,
  });
  const cacheIsValid = (stored: StoredToken | null) => {
    const expiresAt = stored?.access_token_expires_at ? Date.parse(stored.access_token_expires_at) : Number.NaN;
    return Boolean(stored?.access_token && Number.isFinite(expiresAt) && expiresAt > Date.now() + 60_000);
  };

  let stored = await loadStoredToken();
  if (cacheIsValid(stored)) {
    return { accessToken: String(stored!.access_token), ...readDefaults(stored) };
  }

  const leaseAcquired = await setCtraderRefreshLease(supabaseUrl, serviceKey, userId, true);
  if (!leaseAcquired) throw new Error('ctrader_refresh_in_progress');

  try {
    // Read after acquiring the lease so a caller that waited behind another
    // rotation uses the replacement token rather than the stale one.
    stored = await loadStoredToken();
    if (cacheIsValid(stored)) {
      return { accessToken: String(stored!.access_token), ...readDefaults(stored) };
    }

    let refreshToken = stored?.refresh_token ? String(stored.refresh_token) : '';
    const { defaultAccountId, defaultIsDemo } = readDefaults(stored);

    // Support the pre-token-table, per-user storage key during migration. A
    // global service token must never be used for a different user's account.
    if (!refreshToken) {
      const legacyRes = await fetch(`${supabaseUrl}/rest/v1/service_config?key=eq.ctrader_refresh_${userId}&select=value`, { headers });
      if (legacyRes.ok) {
        const rows = await legacyRes.json().catch(() => []);
        refreshToken = Array.isArray(rows) ? String(rows[0]?.value || '') : '';
      }
    }

    if (!refreshToken) return null;

    const minted = await mintAccessToken(clientId, clientSecret, refreshToken);
    if (!minted.refreshToken) throw new Error('cTrader did not return a replacement refresh token.');
    await persistRotatedCtraderToken({
      supabaseUrl,
      serviceKey,
      userId,
      newRefreshToken: minted.refreshToken,
      newAccessToken: minted.accessToken,
      accessTokenExpiresAt: new Date(Date.now() + minted.expiresInSeconds * 1000).toISOString(),
    });

    return { accessToken: minted.accessToken, defaultAccountId, defaultIsDemo };
  } finally {
    await setCtraderRefreshLease(supabaseUrl, serviceKey, userId, false).catch(() => undefined);
  }
}
