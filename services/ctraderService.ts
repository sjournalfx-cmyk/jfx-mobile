import { Candle, EADeal, EAPosition } from '../types';
import { supabase } from '../lib/supabase';
import { apiBaseUrl, apiUrl, isNative } from '../lib/capacitor';
import { CapacitorHttp } from '@capacitor/core';

const CTRADER_ID_BASE = 'https://id.ctrader.com';

/**
 * Wrapper around fetch/CapacitorHttp.request for calls to /api/ctrader/* endpoints.
 *
 * Inside the native WebView the origin is https://localhost which cannot pass
 * CORS preflight to https://jfx8.vercel.app. CapacitorHttp.request() routes
 * the HTTP call through Android's native layer, bypassing the browser CORS engine.
 * On web, regular fetch is used (same-origin, no CORS issue).
 */
const TRANSIENT_NATIVE_NET_RE =
  /unable to resolve host|unknownhost|no address associated|failed to connect|sockettimeout|connection reset|network is unreachable|eofexception|timed out/i;

const sleepMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function nativeFetch(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<{ ok: boolean; status: number; json: () => Promise<any> }> {
  if (isNative) {
    const method = (options.method || 'GET').toUpperCase();
    const request = {
      method,
      url,
      headers: options.headers || {},
      data: options.body ? JSON.parse(options.body) : undefined,
    };
    let response;
    try {
      response = await CapacitorHttp.request(request);
    } catch (err: any) {
      // Retry once after a brief pause on transient Android DNS/socket blips
      // (e.g. cellular tower switch or brief wake-up DNS delay).
      if (TRANSIENT_NATIVE_NET_RE.test(String(err?.message || err))) {
        await sleepMs(450);
        response = await CapacitorHttp.request(request);
      } else {
        throw err;
      }
    }
    const status = response.status;
    const ok = status >= 200 && status < 300;
    return {
      ok,
      status,
      json: async () => (typeof response.data === 'string' ? JSON.parse(response.data) : response.data),
    };
  }
  // Web: use standard fetch
  const res = await fetch(url, options);
  return {
    ok: res.ok,
    status: res.status,
    json: () => res.json(),
  };
}

// The client ID is a public OAuth identifier (safe to ship to the browser).
// Application auth uses the server proxy, so the client secret never enters
// the app bundle or the native WebView.
const CLIENT_ID = import.meta.env.VITE_CTRADER_CLIENT_ID || '';
const CTRADER_PRICE_SCALE = 100000;
const CTRADER_VOLUME_CENTS_PER_UNIT = 100;
const CTRADER_UNITS_PER_LOT = 100000;
const CTRADER_VOLUME_CENTS_PER_LOT = CTRADER_VOLUME_CENTS_PER_UNIT * CTRADER_UNITS_PER_LOT;

function moneyDivisorFor(moneyDigits: unknown): number {
  const d = Number(moneyDigits);
  return moneyDigits !== undefined && moneyDigits !== null && moneyDigits !== '' && Number.isFinite(d) && d >= 0 && d <= 12
    ? Math.pow(10, d)
    : 100;
}

function parseDigits(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 8 ? n : undefined;
}

export interface CtraderTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export interface CtraderAccount {
  ctidTraderAccountId: number;
  login: string;
  server: string;
  isDemo: boolean;
  currency: string;
  balance: number;
  equity: number;
  profit: number;
  margin: number;
  freeMargin: number;
  name: string;
  depositAssetId: number;
}

function dedupeAccountsByTraderId(accounts: CtraderAccount[]): CtraderAccount[] {
  const seen = new Map<number, CtraderAccount>();

  for (const account of accounts) {
    if (!seen.has(account.ctidTraderAccountId)) {
      seen.set(account.ctidTraderAccountId, account);
    }
  }

  return Array.from(seen.values());
}

export interface CtraderDeal {
  dealId: number;
  orderId: number;
  positionId?: string;
  symbol: string;
  symbolId?: number;
  tradeSide: 'buy' | 'sell';
  volume: number;
  price: number;
  profit: number;
  swap: number;
  commission: number;
  openTimestamp: string;
  closeTimestamp: string;
  stopLoss?: number;
  takeProfit?: number;
  entryPrice?: number;
}

export interface CtraderPosition {
  positionId: number;
  symbol: string;
  symbolId: number;
  volume: number;
  tradeSide: 'buy' | 'sell';
  openPrice: number;
  currentPrice: number;
  profit: number;
  swap: number;
  commission: number;
  openTimestamp: string;
  stopLoss?: number;
  takeProfit?: number;
}

const SCOPE = 'trading'; // Includes account data and trade execution.

// ------------------------------------------------------------------
// Token storage — memory only.
// The access token is held in a module variable (never persisted to
// localStorage/sessionStorage, so XSS cannot exfiltrate it). The long-lived
// refresh token is kept server-side in an httpOnly cookie set by
// /api/ctrader/exchange, and /api/ctrader/refresh uses that cookie to mint a
// fresh access token. After a page reload the access token is re-obtained via
// that silent refresh, so sessions survive reloads without storing secrets
// in the browser.
// ------------------------------------------------------------------
let memoryTokens: { accessToken: string; expiresAt: number } | null = null;

/** Test helper only — seeds the in-memory token store. */
export function __setTokensForTesting(tokens: { accessToken: string; expiresAt: number } | null) {
  memoryTokens = tokens;
}

// ------------------------------------------------------------------
// Session persistence marker. The access token itself stays in memory,
// but this flag records that a cTrader OAuth session exists (the server
// holds the long-lived refresh credential), so the UI can restore the
// authenticated view immediately after a reload or view switch instead
// of flashing the "Connect" screen. Cleared only by an explicit logout.
// ------------------------------------------------------------------
const SESSION_FLAG_KEY = 'jfx_ctrader_session';
const DEV_REFRESH_KEY = 'jfx_ctrader_dev_refresh';
const OAUTH_STATE_KEY = 'jfx_ctrader_oauth_state';
// Explicit-logout intent marker. Set by logout(), cleared by the next
// handleConnect()/exchangeCode(). While set, all silent auto-reconnect
// paths (mount refresh, focus listeners, session-flag init) must stay idle.
const LOGGED_OUT_KEY = 'jfx_ctrader_logged_out';

function markSession() {
  try { localStorage.setItem(SESSION_FLAG_KEY, '1'); } catch { /* blocked */ }
  try { localStorage.removeItem(LOGGED_OUT_KEY); } catch { /* blocked */ }
}

/** True when the user explicitly clicked Disconnect and hasn't reconnected. */
export function hasLoggedOut(): boolean {
  try { return localStorage.getItem(LOGGED_OUT_KEY) === '1'; } catch { return false; }
}

function markLoggedOut() {
  try { localStorage.setItem(LOGGED_OUT_KEY, '1'); } catch { /* blocked */ }
}

export function clearLoggedOut() {
  try { localStorage.removeItem(LOGGED_OUT_KEY); } catch { /* blocked */ }
}

/** True when a cTrader OAuth session exists for this browser. */
export function hasActiveSession(): boolean {
  try { return localStorage.getItem(SESSION_FLAG_KEY) === '1'; } catch { return false; }
}

function getStoredTokens(): { accessToken: string; expiresAt: number } | null {
  if (memoryTokens && Date.now() < memoryTokens.expiresAt) {
    return memoryTokens;
  }
  return null;
}

/** Refresh the access token from the server (which reads the httpOnly cookie). */
let refreshInFlight: Promise<boolean> | null = null;
async function refreshTokensFromCookie(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
  try {
    // Vercel production reads the httpOnly cookie server-side. The local
    // Vite dev middleware has no cookie jar, so a dev-only stored refresh
    // token is sent in the body as a fallback (ignored by production).
    const payload: Record<string, string> = {};
    try {
      const devRefresh = localStorage.getItem(DEV_REFRESH_KEY);
      if (devRefresh) payload.refresh_token = devRefresh;
    } catch { /* blocked */ }

    // On mobile the Capacitor WebView has no local /api backend; route
    // through the hosted Vercel deployment via apiUrl(). Also attach the
    // Supabase JWT so the server can resolve the user's stored refresh
    // token (httpOnly cookies are unavailable inside the native shell).
    let supabaseJwt: string | null = null;
    try {
      const { getSessionToken } = await import('../lib/supabase');
      supabaseJwt = await getSessionToken();
    } catch { /* session unavailable */ }

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (supabaseJwt) headers['Authorization'] = `Bearer ${supabaseJwt}`;

    const res = await nativeFetch(apiUrl('/api/ctrader/refresh'), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) return false;
    const data = await res.json();
    const accessToken = data.access_token || data.accessToken;
    if (!accessToken) return false;
    memoryTokens = {
      accessToken,
      expiresAt: Date.now() + ((data.expires_in || data.expiresIn || 2628000) * 1000),
    };
    markSession();
    // The local dev middleware returns the refresh token in the body
    // (production delivers it via httpOnly cookie / server-side store
    // instead) — keep a dev-local copy only when the server provides one.
    try {
      const rotated = data.refresh_token || data.refreshToken;
      if (rotated) localStorage.setItem(DEV_REFRESH_KEY, String(rotated));
    } catch { /* blocked */ }
    return true;
  } catch {
    return false;
  }
  })();
  try {
    return await refreshInFlight;
  } finally {
    refreshInFlight = null;
  }
}

/** Return a valid token, silently refreshing from the httpOnly cookie when needed. */
export async function getTokens(): Promise<{ accessToken: string; expiresAt: number } | null> {
  const cached = getStoredTokens();
  if (cached) return cached;
  const refreshed = await refreshTokensFromCookie();
  return refreshed ? getStoredTokens() : null;
}

/** Returns the active cTrader access token string for AI agent API use. */
export async function getActiveAccessToken(): Promise<string | null> {
  const t = await getTokens();
  return t ? t.accessToken : null;
}

interface SpotStream {
  symbols: Set<number>;
  controller: AbortController;
  version: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  reconnectAttempt: number;
}

const spotStreams = new Map<string, SpotStream>();
const spotStreamKey = (accountId: number, isDemo: boolean) => `${isDemo ? 'demo' : 'live'}:${accountId}`;

const stopSpotStream = (stream: SpotStream) => {
  if (stream.reconnectTimer !== null) {
    clearTimeout(stream.reconnectTimer);
    stream.reconnectTimer = null;
  }
  stream.controller.abort();
};

async function getSupabaseJwt(): Promise<string> {
  const sessionRes = await supabase.auth.getSession();
  const jwt = sessionRes?.data?.session?.access_token;
  if (!jwt) throw new Error('Sign in again before using cTrader.');
  return jwt;
}

// Payload types from cTrader ProtoOAPayloadType — official proto values
// Source: https://github.com/spotware/openapi-proto-messages/blob/main/OpenApiModelMessages.proto
export const PT = {
  APPLICATION_AUTH_REQ: 2100,
  APPLICATION_AUTH_RES: 2101,
  ACCOUNT_AUTH_REQ: 2102,
  ACCOUNT_AUTH_RES: 2103,
  VERSION_REQ: 2104,
  VERSION_RES: 2105,
  NEW_ORDER_REQ: 2106,
  TRAILING_SL_CHANGED_EVENT: 2107,
  CANCEL_ORDER_REQ: 2108,
  AMEND_ORDER_REQ: 2109,
  AMEND_POSITION_SLTP_REQ: 2110,
  CLOSE_POSITION_REQ: 2111,
  ASSET_LIST_REQ: 2112,
  ASSET_LIST_RES: 2113,
  SYMBOLS_LIST_REQ: 2114,
  SYMBOLS_LIST_RES: 2115,
  SYMBOL_BY_ID_REQ: 2116,
  SYMBOL_BY_ID_RES: 2117,
  SYMBOLS_FOR_CONVERSION_REQ: 2118,
  SYMBOLS_FOR_CONVERSION_RES: 2119,
  SYMBOL_CHANGED_EVENT: 2120,
  TRADER_REQ: 2121,
  TRADER_RES: 2122,
  TRADER_UPDATE_EVENT: 2123,
  RECONCILE_REQ: 2124,
  RECONCILE_RES: 2125,
  EXECUTION_EVENT: 2126,
  SUBSCRIBE_SPOTS_REQ: 2127,
  SUBSCRIBE_SPOTS_RES: 2128,
  UNSUBSCRIBE_SPOTS_REQ: 2129,
  UNSUBSCRIBE_SPOTS_RES: 2130,
  SPOT_EVENT: 2131,
  ORDER_ERROR_EVENT: 2132,
  DEAL_LIST_REQ: 2133,
  DEAL_LIST_RES: 2134,
  GET_TRENDBARS_REQ: 2137,
  GET_TRENDBARS_RES: 2138,
  EXPECTED_MARGIN_REQ: 2139,
  EXPECTED_MARGIN_RES: 2140,
  MARGIN_CHANGED_EVENT: 2141,
  ERROR_RES: 2142,
  CASH_FLOW_HISTORY_LIST_REQ: 2143,
  CASH_FLOW_HISTORY_LIST_RES: 2144,
  GET_TICKDATA_REQ: 2145,
  GET_TICKDATA_RES: 2146,
  ACCOUNTS_TOKEN_INVALIDATED_EVENT: 2147,
  CLIENT_DISCONNECT_EVENT: 2148,
  GET_ACCOUNTS_BY_ACCESS_TOKEN_REQ: 2149,
  GET_ACCOUNTS_BY_ACCESS_TOKEN_RES: 2150,
  GET_CTID_PROFILE_BY_TOKEN_REQ: 2151,
  GET_CTID_PROFILE_BY_TOKEN_RES: 2152,
  GET_POSITION_UNREALIZED_PNL_REQ: 2187,
  GET_POSITION_UNREALIZED_PNL_RES: 2188,
  HEARTBEAT_EVENT: 51,
};

export type CtraderEventListener = (payloadType: number, payload: any, isDemo: boolean) => void;
const eventListeners = new Set<CtraderEventListener>();

export function addCtraderListener(listener: CtraderEventListener) {
  eventListeners.add(listener);
  return () => {
    eventListeners.delete(listener);
  };
}

function dispatchStreamEvent(event: string, rawData: string, isDemo: boolean): void {
  let payloadType: number | null = null;
  if (event === 'spot') payloadType = PT.SPOT_EVENT;
  else if (event === 'execution') payloadType = PT.EXECUTION_EVENT;
  else if (event === 'order_error') payloadType = PT.ORDER_ERROR_EVENT;
  else if (event === 'trader_update') payloadType = PT.TRADER_UPDATE_EVENT;
  else if (event === 'error') payloadType = PT.ERROR_RES;
  if (payloadType === null || !rawData) return;
  try {
    const payload = JSON.parse(rawData);
    for (const listener of eventListeners) {
      try { listener(payloadType, payload, isDemo); } catch { /* listener isolation */ }
    }
  } catch { /* ignore malformed stream frame */ }
}

const SPOT_RECONNECT_MAX_ATTEMPTS = 6;
const SPOT_RECONNECT_BASE_MS = 1000;
const SPOT_RECONNECT_MAX_MS = 30000;
// Serverless SSE responses are capped (~60s on Vercel) and end cleanly. A
// clean EOF is not a failure — reconnect almost immediately instead of
// leaving the live feed dark for a full backoff second every minute.
const SPOT_RECONNECT_FAST_MS = 150;

function scheduleSpotReconnect(accountId: number, isDemo: boolean, version: number, fast: boolean = false): void {
  const key = spotStreamKey(accountId, isDemo);
  const stream = spotStreams.get(key);
  if (!stream || stream.version !== version || stream.symbols.size === 0) return;
  let delay: number;
  if (fast) {
    stream.reconnectAttempt = 0;
    delay = SPOT_RECONNECT_FAST_MS;
  } else {
    if (stream.reconnectAttempt >= SPOT_RECONNECT_MAX_ATTEMPTS) return;
    delay = Math.min(SPOT_RECONNECT_MAX_MS, SPOT_RECONNECT_BASE_MS * Math.pow(2, stream.reconnectAttempt));
    stream.reconnectAttempt += 1;
  }
  if (stream.reconnectTimer !== null) clearTimeout(stream.reconnectTimer);
  stream.reconnectTimer = setTimeout(() => {
    const cur = spotStreams.get(key);
    if (!cur || cur.version !== version || cur.symbols.size === 0) return;
    cur.reconnectTimer = null;
    void startSpotStream(accountId, isDemo).catch(() => {
      scheduleSpotReconnect(accountId, isDemo, version);
    });
  }, delay);
}

async function startSpotStream(accountId: number, isDemo: boolean): Promise<void> {
  const key = spotStreamKey(accountId, isDemo);
  const stream = spotStreams.get(key);
  if (!stream || stream.symbols.size === 0) return;

  const version = stream.version;
  const symbolIds = [...stream.symbols];
  stopSpotStream(stream);
  const controller = new AbortController();
  stream.controller = controller;

  let jwt: string;
  try {
    jwt = await getSupabaseJwt();
    // Native CapacitorHttp buffers full responses and cannot stream SSE chunks,
    // so keep using fetch() for the event stream (backend allows CORS *).
    const response = await fetch(apiUrl('/api/ctrader/trade'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${jwt}`,
      },
      body: JSON.stringify({
        action: 'stream_spots',
        ctidTraderAccountId: accountId,
        isDemo,
        payload: { symbolIds },
      }),
      signal: controller.signal,
    });
    if (stream.version !== version) {
      controller.abort();
      return;
    }
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data?.message || data?.error || `Spot stream failed (HTTP ${response.status})`);
    }
    if (!response.body) throw new Error('Spot stream returned no response body.');
    stream.reconnectAttempt = 0;

    void (async () => {
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let shouldReconnect = false;
      let cleanEnd = false;
      let receivedFrame = false;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            cleanEnd = !controller.signal.aborted;
            shouldReconnect = cleanEnd;
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';
          for (const frame of frames) {
            const event = /^event:\s*([^\r\n]+)/m.exec(frame)?.[1]?.trim() || '';
            const dataLines = frame
              .split(/\r?\n/)
              .filter((line) => line.startsWith('data:'))
              .map((line) => line.slice(5).trimStart());
            if (!event || dataLines.length === 0) continue;
            receivedFrame = true;
            // Any frame from the server (the stream starts with `ready`)
            // proves the socket is healthy — reset error backoff.
            if (stream.version === version) stream.reconnectAttempt = 0;
            dispatchStreamEvent(event, dataLines.join('\n'), isDemo);
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          shouldReconnect = true;
          console.warn('cTrader spot stream disconnected:', error);
        }
      } finally {
        if (shouldReconnect && stream.version === version && stream.symbols.size > 0) {
          // Fast path only for a healthy server-capped stream (got frames);
          // an immediate empty EOF backs off instead of hot-looping.
          scheduleSpotReconnect(accountId, isDemo, version, cleanEnd && receivedFrame);
        }
      }
    })();
  } catch (error) {
    controller.abort();
    throw error;
  }
}

/** OAuth redirect target registered in the Spotware app settings.
 * Web: same-origin callback. Native: the WebView origin (https://localhost)
 * is NOT registered with Spotware, so always use the hosted callback. The
 * callback recognises the native random state prefix and bounces back via
 * deep link. */
export function getCallbackUri(): string {
  if (isNative) return `${apiBaseUrl}/api/ctrader/callback`;
  return `${window.location.origin}/api/ctrader/callback`;
}

export function getAuthorizeUrl(): string {
  if (!CLIENT_ID) throw new Error('cTrader client ID is not configured (VITE_CTRADER_CLIENT_ID).');
  const redirectUri = getCallbackUri();
  const url = new URL(`${CTRADER_ID_BASE}/my/settings/openapi/grantingaccess/`);
  const random = (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const state = isNative ? `jfx-native:${random}` : random;
  try {
    localStorage.setItem(OAUTH_STATE_KEY, state);
  } catch {
    throw new Error('Browser storage is required to start cTrader authorization.');
  }
  url.searchParams.set('client_id', CLIENT_ID);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', SCOPE);
  url.searchParams.set('product', 'web');
  if (isNative) {
    // Store a per-flow nonce with the native prefix so the callback routes
    // back via deep link and exchangeCode enforces exact CSRF state match.
    url.searchParams.set('state', state);
  } else {
    // One-time CSRF state for the web redirect flow, verified in exchangeCode.
    // Reuse the `state` already stored in localStorage above — generating a
    // second value here (kept only in sessionStorage) made the URL state
    // never match the localStorage value exchangeCode checks, so every web
    // connect failed with "Invalid or expired authorization state".
    try {
      sessionStorage.setItem(OAUTH_STATE_KEY, state);
    } catch {
      throw new Error('Browser storage is required to start cTrader authorization.');
    }
    url.searchParams.set('state', state);
  }
  return url.toString();
}

export async function exchangeCode(code: string, state: string | null = null): Promise<{ ok: boolean; error?: string }> {
  const redirectUri = getCallbackUri();
  try {
    // Every flow uses a one-time CSRF state stored before redirect. The
    // callback must present the exact value, including in the native app.
    let expectedState: string | null = null;
    try { expectedState = localStorage.getItem(OAUTH_STATE_KEY); } catch { /* blocked */ }
    // Web flows started before the getAuthorizeUrl fix kept the URL state
    // only in sessionStorage — accept it there too so in-flight logins land.
    if (!expectedState) {
      try { expectedState = sessionStorage.getItem(OAUTH_STATE_KEY); } catch { /* blocked */ }
    }
    const isStateValid = Boolean(state && expectedState && state === expectedState);
    if (!isStateValid) {
      return { ok: false, error: 'Invalid or expired cTrader authorization state. Please try connecting again.' };
    }
    try { localStorage.removeItem(OAUTH_STATE_KEY); } catch { /* blocked */ }
    try { sessionStorage.removeItem(OAUTH_STATE_KEY); } catch { /* blocked */ }
    const sessionRes = await supabase.auth.getSession();
    const jwt = sessionRes?.data?.session?.access_token;
    if (!jwt) return { ok: false, error: 'Sign in again before connecting cTrader.' };
    const headers: Record<string, string> = { Authorization: `Bearer ${jwt}` };

    const res = await nativeFetch(apiUrl(`/api/ctrader/exchange?code=${encodeURIComponent(code)}&redirect_uri=${encodeURIComponent(redirectUri)}${state ? `&state=${encodeURIComponent(state)}` : ''}`), { headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error || data?.errorCode || `HTTP ${res.status}`;
      console.warn('[cTrader] exchange failed:', msg, data);
      return { ok: false, error: String(msg) };
    }
    if (data.ok === true) {
      // Production: tokens stay server-side. Pull a short-lived token into
      // memory for the account-list endpoint; broker traffic uses the proxy.
      markSession();
      const refreshed = await refreshTokensFromCookie().catch(() => false);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ctrader_auth_success', { detail: { ok: true } }));
      }
      if (!refreshed) {
        return { ok: false, error: 'Connected, but the trading session could not be established. Please try again.' };
      }
      return { ok: true };
    }
    if (data.accessToken) {
      // The refresh token is stored server-side in an httpOnly cookie by the exchange endpoint.
      memoryTokens = {
        accessToken: data.accessToken,
        expiresAt: Date.now() + (data.expiresIn || 2628000) * 1000,
      };
      // Dev middleware returns the refresh token in the body (production
      // delivers it via httpOnly cookie instead) — keep a dev-local copy.
      try {
        if (data.refreshToken) localStorage.setItem(DEV_REFRESH_KEY, String(data.refreshToken));
      } catch { /* blocked */ }
      markSession();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ctrader_auth_success', { detail: { ok: true } }));
      }
      return { ok: true };
    }
    return { ok: false, error: data?.error || 'No tokens in response' };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Network error' };
  }
}


export function isAuthenticated(): boolean {
  return getStoredTokens() !== null;
}

export async function refreshToken(): Promise<boolean> {
  return refreshTokensFromCookie();
}

const SELECTED_ACCOUNT_KEY = 'jfx_ctrader_selected_account';

/** Persist the user's preferred cTrader account so it survives redirects. */
export function setSelectedAccountId(id: number) {
  try { localStorage.setItem(SELECTED_ACCOUNT_KEY, String(id)); } catch { /* blocked */ }
}

/** Read the previously selected cTrader account id, or null. */
export function getSelectedAccountId(): number | null {
  try {
    const raw = localStorage.getItem(SELECTED_ACCOUNT_KEY);
    return raw ? Number(raw) : null;
  } catch { return null; }
}

/** Clear the persisted cTrader account id. */
export function clearSelectedAccountId() {
  try { localStorage.removeItem(SELECTED_ACCOUNT_KEY); } catch { /* blocked */ }
}

export async function logout(): Promise<void> {
  clearCtraderCaches();
  memoryTokens = null;
  clearSelectedAccountId();
  try { localStorage.removeItem(SESSION_FLAG_KEY); } catch { /* blocked */ }
  try { localStorage.removeItem(DEV_REFRESH_KEY); } catch { /* blocked */ }
  try { localStorage.removeItem(OAUTH_STATE_KEY); } catch { /* blocked */ }
  try { sessionStorage.removeItem(OAUTH_STATE_KEY); } catch { /* blocked */ }
  try { localStorage.removeItem('ctrader_just_authorized'); } catch { /* blocked */ }
  try { sessionStorage.removeItem('ctrader_just_authorized'); } catch { /* blocked */ }
  // Clear any cached balance keys so balance doesn't persist after logout
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith('jfx_ctrader_last_balance_')) keys.push(key);
    }
    keys.forEach(k => localStorage.removeItem(k));
  } catch { /* storage blocked */ }
  markLoggedOut();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('ctrader_auth_logout'));
  }
  // Clear the server-side refresh credential (httpOnly cookie + Supabase
  // user_ctrader_tokens row). Best-effort — local state is already cleared
  // so the UI stays logged out even if the network call fails.
  try {
    let supabaseJwt: string | null = null;
    try {
      const { getSessionToken } = await import('../lib/supabase');
      supabaseJwt = await getSessionToken();
    } catch { /* session unavailable */ }
    const headers: Record<string, string> = {};
    if (supabaseJwt) headers['Authorization'] = `Bearer ${supabaseJwt}`;
    await nativeFetch(apiUrl('/api/ctrader/trade?action=logout'), { method: 'POST', headers });
  } catch { /* ignore */ }
  for (const stream of spotStreams.values()) stopSpotStream(stream);
  spotStreams.clear();
}

export async function getAccounts(): Promise<CtraderAccount[]> {
  const data = await ctraderApiRequest({ action: 'get_accounts' });
  const accounts = (data.accounts || []).map((account: any) => {
    const accountId = account.accountId ?? account.ctidTraderAccountId;
    return {
      ctidTraderAccountId: Number(accountId),
      login: String(account.traderLogin || account.login || accountId),
      server: String(account.broker || account.server || ''),
      isDemo: account.isDemo !== undefined ? Boolean(account.isDemo) : !account.isLive,
      currency: String(account.currency || 'USD'),
      balance: Number(account.balance || 0),
      equity: Number(account.equity || 0),
      profit: Number(account.profit || 0),
      margin: Number(account.margin || 0),
      freeMargin: Number(account.freeMargin || 0),
      name: String(account.name || `Account #${account.traderLogin || account.login || accountId}`),
      depositAssetId: Number(account.depositAssetId || 0),
    };
  });
  return dedupeAccountsByTraderId(accounts as CtraderAccount[]);
}

const ACCOUNTS_TTL_MS = 60 * 1000;
let accountsCache: { at: number; accounts: CtraderAccount[] } | null = null;

export async function getAccountsCached(force: boolean = false): Promise<CtraderAccount[]> {
  if (!force && accountsCache && Date.now() - accountsCache.at < ACCOUNTS_TTL_MS) {
    return accountsCache.accounts;
  }
  const accounts = await getAccounts();
  accountsCache = { at: Date.now(), accounts };
  return accounts;
}

export function invalidateAccountsCache(): void {
  accountsCache = null;
}

const isCantRouteError = (e: any) => {
  const text = `${String(e?.message || e)} ${String(e?.code || '')} ${JSON.stringify(e?.data || {})}`;
  return text.includes('CANT_ROUTE_REQUEST');
};

/**
 * Public predicate: the request reached the wrong cTrader host (demo vs
 * live). The spot bus uses it to retry a subscription on the opposite
 * environment.
 */
export const isCantRouteRequestError = (e: any): boolean => isCantRouteError(e);

interface ProxyError extends Error {
  code?: string;
  status?: number;
  data?: unknown;
}

async function ctraderApiRequest(body: Record<string, unknown>): Promise<any> {
  const jwt = await getSupabaseJwt();
  const res = await nativeFetch(apiUrl('/api/ctrader/trade'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${jwt}`,
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(
      data?.message || data?.error || `cTrader request failed (HTTP ${res.status})`
    ) as ProxyError;
    error.code = typeof data?.error === 'string' ? data.error : undefined;
    error.status = res.status;
    error.data = data;
    throw error;
  }
  return data;
}

async function proxyRequest(
  ctidTraderAccountId: number,
  payloadType: number,
  payload: Record<string, any>,
  isDemo: boolean
): Promise<any> {
  const data = await ctraderApiRequest({
    action: 'proxy',
    ctidTraderAccountId,
    isDemo,
    payloadType,
    payload,
  });
  return data.result;
}

async function authenticatedRequest(
  ctidTraderAccountId: number,
  payloadType: number,
  payload: Record<string, any>,
  isDemo: boolean,
  options: { allowEnvironmentFallback?: boolean } = {}
): Promise<any> {
  try {
    return await proxyRequest(ctidTraderAccountId, payloadType, payload, isDemo);
  } catch (e) {
    if (!options.allowEnvironmentFallback || !isCantRouteError(e)) throw e;
    return proxyRequest(ctidTraderAccountId, payloadType, payload, !isDemo);
  }
}
export interface CtraderPositionUnrealizedPnL {
  positionId: number;
  grossUnrealizedPnL: number;
  netUnrealizedPnL: number;
  moneyDigits?: number;
}

function mapPositionUnrealizedPnL(data: any): CtraderPositionUnrealizedPnL[] {
  const raw = data?.positionUnrealizedPnL;
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.positionUnrealizedPnL)
      ? raw.positionUnrealizedPnL
      : Array.isArray(data)
        ? data
        : [];
  const topMoneyDigits = data?.moneyDigits !== undefined && Number.isFinite(Number(data.moneyDigits))
    ? Number(data.moneyDigits)
    : undefined;
  return list.map((item: any) => ({
    positionId: Number(item.positionId),
    grossUnrealizedPnL: Number(item.grossUnrealizedPnL ?? 0),
    netUnrealizedPnL: Number(item.netUnrealizedPnL ?? 0),
    moneyDigits: item.moneyDigits !== undefined && Number.isFinite(Number(item.moneyDigits))
      ? Number(item.moneyDigits)
      : topMoneyDigits,
  }));
}

export async function getPositionUnrealizedPnL(
  ctidTraderAccountId: number,
  isDemo: boolean = true
): Promise<CtraderPositionUnrealizedPnL[]> {
  try {
    const data = await authenticatedRequest(
      ctidTraderAccountId,
      PT.GET_POSITION_UNREALIZED_PNL_REQ,
      { ctidTraderAccountId },
      isDemo,
      { allowEnvironmentFallback: false }
    );
    return mapPositionUnrealizedPnL(data);
  } catch {
    return [];
  }
}

const RECONCILE_MEMO_MS = 750;
const reconcileCache = new Map<string, { at: number; data: any }>();
const reconcileInflight = new Map<string, Promise<any>>();
let reconcileGeneration = 0;

const reconcileKey = (ctidTraderAccountId: number, isDemo: boolean) =>
  `${ctidTraderAccountId}:${isDemo ? 1 : 0}`;

export function invalidateReconcileCache(ctidTraderAccountId?: number, isDemo?: boolean): void {
  reconcileGeneration += 1;
  if (ctidTraderAccountId === undefined) {
    reconcileCache.clear();
    reconcileInflight.clear();
    return;
  }
  if (isDemo === undefined) {
    const prefix = `${ctidTraderAccountId}:`;
    for (const key of Array.from(reconcileCache.keys())) {
      if (key.startsWith(prefix)) reconcileCache.delete(key);
    }
    for (const key of Array.from(reconcileInflight.keys())) {
      if (key.startsWith(prefix)) reconcileInflight.delete(key);
    }
    return;
  }
  const key = reconcileKey(ctidTraderAccountId, isDemo);
  reconcileCache.delete(key);
  reconcileInflight.delete(key);
}

async function getReconcileData(ctidTraderAccountId: number, isDemo: boolean): Promise<any> {
  const key = reconcileKey(ctidTraderAccountId, isDemo);
  const hit = reconcileCache.get(key);
  if (hit && Date.now() - hit.at < RECONCILE_MEMO_MS) return hit.data;

  const pending = reconcileInflight.get(key);
  if (pending) return pending;

  const generation = reconcileGeneration;
  const request = (async () => {
    const data = await authenticatedRequest(ctidTraderAccountId, PT.RECONCILE_REQ, {
      ctidTraderAccountId,
    }, isDemo, { allowEnvironmentFallback: true });
    if (generation === reconcileGeneration) {
      reconcileCache.set(key, { at: Date.now(), data });
    }
    return data;
  })();

  reconcileInflight.set(key, request);
  request
    .finally(() => {
      if (reconcileInflight.get(key) === request) reconcileInflight.delete(key);
    })
    .catch(() => {
      /* callers handle request failures */
    });
  return request;
}

function mapReconcilePositions(data: any, pnlList: CtraderPositionUnrealizedPnL[]): CtraderPosition[] {
  const pnlMap = new Map<number, { gross: number; net: number; moneyDigits?: number }>();
  for (const item of pnlList) {
    pnlMap.set(item.positionId, {
      gross: item.grossUnrealizedPnL,
      net: item.netUnrealizedPnL,
      moneyDigits: item.moneyDigits,
    });
  }

  return (data?.position || []).map((pos: any) => {
    // cTrader positions have nested tradeData for symbol/volume/side
    const tradeData = pos.tradeData || pos;
    const posId = Number(pos.positionId);
    const pnl = pnlMap.get(posId);
    const moneyDivisor = moneyDivisorFor(pos.moneyDigits);
    const pnlDivisor = pnl ? moneyDivisorFor(pnl.moneyDigits ?? pos.moneyDigits) : moneyDivisor;
    const serverProfit = pnl ? pnl.gross / pnlDivisor : Number(pos.profit ?? 0) / moneyDivisor;
    const openPrice = Number(pos.price ?? tradeData.openPrice ?? 0);
    const currentPrice = Number(pos.currentPrice ?? pos.price ?? tradeData.openPrice ?? 0);

    return {
      positionId: posId,
      symbol: tradeData.symbolName || tradeData.symbol || String(tradeData.symbolId || ''),
      symbolId: Number(tradeData.symbolId),
      volume: Number(tradeData.volume ?? 0) / 10000000,
      tradeSide: tradeData.tradeSide === 1 ? 'buy' : 'sell',
      openPrice,
      currentPrice,
      profit: serverProfit,
      swap: Number(pos.swap ?? 0) / moneyDivisor,
      commission: Number(pos.commission ?? 0) / moneyDivisor,
      openTimestamp: new Date(Number(tradeData.openTimestamp ?? Date.now())).toISOString(),
      stopLoss: pos.stopLoss ? Number(pos.stopLoss) : undefined,
      takeProfit: pos.takeProfit ? Number(pos.takeProfit) : undefined,
    };
  });
}

function mapReconcileOrders(data: any): CtraderOrder[] {
  return (data?.order || []).map((ord: any) => ({
    orderId: Number(ord.orderId),
    symbolId: ord.symbolId !== undefined ? Number(ord.symbolId) : undefined,
    symbol: ord.symbolName || ord.symbol || String(ord.symbolId || ''),
    volume: Number(ord.volume ?? 0) / 10000000,
    tradeSide: ord.tradeSide === 1 ? 'buy' : 'sell',
    orderType: ord.orderType === 1 ? 'market' : ord.orderType === 2 ? 'limit' : ord.orderType === 3 ? 'stop' : 'stop_limit',
    limitPrice: ord.limitPrice ? Number(ord.limitPrice) : undefined,
    stopPrice: ord.stopPrice ? Number(ord.stopPrice) : undefined,
    stopLoss: ord.stopLoss ? Number(ord.stopLoss) : undefined,
    takeProfit: ord.takeProfit ? Number(ord.takeProfit) : undefined,
  })) as CtraderOrder[];
}

export async function getPositions(ctidTraderAccountId: number, isDemo: boolean = true): Promise<CtraderPosition[]> {
  const [data, pnlList] = await Promise.all([
    getReconcileData(ctidTraderAccountId, isDemo),
    getPositionUnrealizedPnL(ctidTraderAccountId, isDemo).catch(() => [] as CtraderPositionUnrealizedPnL[]),
  ]);
  return mapReconcilePositions(data, pnlList);
}

export async function getReconcileSnapshot(
  ctidTraderAccountId: number,
  isDemo: boolean = true
): Promise<{ positions: CtraderPosition[]; orders: CtraderOrder[] }> {
  const [data, pnlList] = await Promise.all([
    getReconcileData(ctidTraderAccountId, isDemo),
    getPositionUnrealizedPnL(ctidTraderAccountId, isDemo).catch(() => [] as CtraderPositionUnrealizedPnL[]),
  ]);
  return {
    positions: mapReconcilePositions(data, pnlList),
    orders: mapReconcileOrders(data),
  };
}

export interface CtraderLiveSnapshotPayload {
  trader: any | null;
  positions: CtraderPosition[];
  orders: CtraderOrder[];
}

/**
 * One-request live refresh: the backend `snapshot` action multiplexes
 * TRADER_REQ + RECONCILE_REQ + GET_POSITION_UNREALIZED_PNL_REQ over a single
 * broker session, collapsing what used to be 3-4 full HTTP/WebSocket round
 * trips into one. Seeds the reconcile cache so immediate follow-up reads
 * (positions/orders) reuse the same payload.
 */
export async function fetchCtraderLiveSnapshot(
  ctidTraderAccountId: number,
  isDemo: boolean = true
): Promise<CtraderLiveSnapshotPayload> {
  const generation = reconcileGeneration;
  const data = await ctraderApiRequest({
    action: 'snapshot',
    ctidTraderAccountId,
    isDemo,
  });
  const reconcile = data?.reconcile ?? null;
  if (reconcile && generation === reconcileGeneration) {
    reconcileCache.set(reconcileKey(ctidTraderAccountId, isDemo), {
      at: Date.now(),
      data: reconcile,
    });
  }
  const pnlList = mapPositionUnrealizedPnL(data?.positionUnrealizedPnL);
  const rawTrader = data?.trader ?? null;
  return {
    trader: rawTrader ? normalizeTrader({ trader: rawTrader }) : null,
    positions: mapReconcilePositions(reconcile, pnlList),
    orders: mapReconcileOrders(reconcile),
  };
}

// ---------------------------------------------------------------------------
// cTrader ProtoOA absolute prices are integers scaled by the symbol's "digits"
// (e.g. EURUSD 5 digits → 108245 means 1.08245; JPY pairs 3 digits).
// Monetary fields (profit/swap/commission/balance/equity) arrive in cents and
// are divided by 100 at their respective map sites.
// ---------------------------------------------------------------------------
export type SymbolDigitsMap = Map<number, number>;

export const buildDigitsMap = (symbols: any[]): SymbolDigitsMap => {
  const map: SymbolDigitsMap = new Map();
  (symbols || []).forEach((s: any) => {
    if (s && s.symbolId !== undefined) {
      const digits = Number(s.digits);
      if (Number.isFinite(digits)) map.set(Number(s.symbolId), digits);
    }
  });
  return map;
};

export const scalePrice = (
  raw: unknown,
  symbolId: unknown,
  digitsById: SymbolDigitsMap | undefined,
  symbolName?: string
): number => {
  const n = Number(raw ?? 0);
  if (!Number.isFinite(n)) return 0;
  let digits = symbolId !== undefined && symbolId !== null && digitsById
    ? digitsById.get(Number(symbolId))
    : undefined;
  if (digits === undefined) {
    // Fallback heuristic matching the chart helper: JPY quote → 3, else 5.
    const clean = (symbolName || '').toUpperCase().replace('/', '');
    digits = clean.endsWith('JPY') ? 3 : 5;
  }
  return n / Math.pow(10, digits);
};

const parseMapTimestamp = (value: unknown): number | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  const numericValue = Number(value);
  const timestamp = Number.isFinite(numericValue) ? numericValue : new Date(String(value)).getTime();
  return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : undefined;
};

const mapRawDealRows = (rawDeals: any[], digitsById?: SymbolDigitsMap): CtraderDeal[] => {
  const getPositionId = (deal: any): string | undefined => {
    const positionId = deal.positionId ?? deal.tradeData?.positionId ?? deal.closePositionDetail?.positionId;
    return positionId === undefined || positionId === null ? undefined : String(positionId);
  };

  // A close deal's createTimestamp is often the same as its execution time.
  // Build an index from all returned position deals so a close can use the
  // position's first execution as its opening time instead.
  const earliestPositionExecution = new Map<string, number>();
  rawDeals.forEach((deal: any) => {
    const positionId = getPositionId(deal);
    const executionTime = parseMapTimestamp(deal.executionTimestamp ?? deal.createTimestamp);
    if (!positionId || !executionTime) return;
    const currentEarliest = earliestPositionExecution.get(positionId);
    if (!currentEarliest || executionTime < currentEarliest) {
      earliestPositionExecution.set(positionId, executionTime);
    }
  });

  // cTrader returns every execution deal, including position-opening deals.
  // Opening deals carry no closePositionDetail (no grossProfit/swap), so they
  // would surface as commission-only rows in the history. Keep them for the
  // earliest-execution index above, but exclude them from the results.
  const closingDeals = rawDeals.filter((deal: any) => {
    const detail = deal.closePositionDetail;
    return !!detail && typeof detail === 'object' && Object.keys(detail).length > 0;
  });

  return closingDeals.map((deal: any) => {
    const tradeData = deal.tradeData || {};
    const closePositionDetail = deal.closePositionDetail || {};
    const rawSymbolId = deal.symbolId ?? tradeData.symbolId ?? deal.closePositionDetail?.symbolId;
    const symbolId = rawSymbolId !== undefined && rawSymbolId !== null ? Number(rawSymbolId) : undefined;
    const positionOpenTime = earliestPositionExecution.get(getPositionId(deal) || '');
    const openTime = parseMapTimestamp(
      closePositionDetail.entryTimestamp ??
      closePositionDetail.openTimestamp ??
      tradeData.openTimestamp ??
      deal.openTimestamp
    ) ?? positionOpenTime ?? parseMapTimestamp(deal.createTimestamp);
    const closeTime = parseMapTimestamp(deal.executionTimestamp) ?? parseMapTimestamp(deal.createTimestamp);
    const moneyDivisor = moneyDivisorFor(deal.moneyDigits ?? closePositionDetail.moneyDigits);
    const humanPrice = (v: unknown): number | undefined => {
      if (v === undefined || v === null || v === '') return undefined;
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? n : undefined;
    };

    return {
      dealId: Number(deal.dealId),
      orderId: Number(deal.orderId ?? 0),
      positionId: getPositionId(deal),
      symbol: deal.symbolName || deal.symbol || tradeData.symbolName || tradeData.symbol || '',
      symbolId: typeof symbolId === 'number' && Number.isFinite(symbolId) ? symbolId : undefined,
      // Closing deals: tradeSide is the execution side (opposite of position).
      // tradeSide=1 (buy-to-close) → position was 'sell' (short).
      // tradeSide=2 (sell-to-close) → position was 'buy' (long).
      tradeSide: deal.tradeSide === 1 ? 'sell' : 'buy',
      volume: Number(deal.filledVolume ?? deal.volume ?? 0) / 10000000,
      // ProtoOA executionPrice/entryPrice/stopLoss/takeProfit are already decimal doubles.
      price: humanPrice(deal.executionPrice ?? deal.price) ?? 0,
      profit: Number(closePositionDetail.grossProfit ?? deal.profit ?? 0) / moneyDivisor,
      swap: Number(closePositionDetail.swap ?? deal.swap ?? 0) / moneyDivisor,
      commission: Number(deal.commission ?? 0) / moneyDivisor,
      openTimestamp: openTime ? new Date(openTime).toISOString() : '',
      closeTimestamp: closeTime ? new Date(closeTime).toISOString() : '',
      stopLoss: humanPrice(closePositionDetail.stopLoss),
      takeProfit: humanPrice(closePositionDetail.takeProfit),
      entryPrice: humanPrice(closePositionDetail.entryPrice),
    };
  });
};

export async function getClosedDeals(ctidTraderAccountId: number, fromTimestamp?: number, toTimestamp?: number, isDemo: boolean = true, digitsById?: SymbolDigitsMap): Promise<CtraderDeal[]> {
  const payload: Record<string, any> = {
    ctidTraderAccountId,
  };
  // cTrader expects timestamps in MILLISECONDS
  if (fromTimestamp) payload.fromTimestamp = fromTimestamp;
  if (toTimestamp) payload.toTimestamp = toTimestamp;

  const data = await authenticatedRequest(ctidTraderAccountId, PT.DEAL_LIST_REQ, payload, isDemo, { allowEnvironmentFallback: true });

  return mapRawDealRows(data.deal || [], digitsById);
}

// ---------------------------------------------------------------------------
// One-time full closed-deal history (auto-import on connect)
// ---------------------------------------------------------------------------

export const DEAL_HISTORY_WINDOW_MS = 30 * 24 * 3600 * 1000;
const DEAL_HISTORY_TS_CEILING = 2147483646000; // 19 Jan 2038 — server-enforced ceiling

/** Oldest-first, non-overlapping windows between startMs and endMs (pure; tested). */
export const buildDealHistoryWindows = (
  startMs: number,
  endMs: number,
  maxWindowMs: number = DEAL_HISTORY_WINDOW_MS
): Array<{ s: number; e: number }> => {
  const windows: Array<{ s: number; e: number }> = [];
  for (let windowEnd = endMs; windowEnd > startMs; windowEnd -= maxWindowMs) {
    windows.push({ s: Math.max(startMs, windowEnd - maxWindowMs + 1), e: windowEnd });
  }
  return windows.reverse();
};

const sortDealsByClose = (deals: CtraderDeal[]): CtraderDeal[] =>
  deals.slice().sort((a, b) => (a.closeTimestamp || '').localeCompare(b.closeTimestamp || ''));

const takeNewDeals = (seen: Set<number>, collected: CtraderDeal[], deals: CtraderDeal[]): void => {
  deals.forEach(deal => {
    if (!Number.isFinite(deal.dealId) || Number(deal.dealId) <= 0 || seen.has(deal.dealId)) return;
    seen.add(deal.dealId);
    collected.push(deal);
  });
};

export interface DealHistoryResult {
  deals: CtraderDeal[];
  /** false ⇒ some windows failed to fetch; the caller must NOT mark import complete. */
  complete: boolean;
  failedWindows: number;
}

/**
 * Fetches ALL closed deals for an account — the one-time auto-import source
 * after connecting. Fast path: single full-range DEAL_LIST_REQ (what the
 * manual "All" import used). Brokers that enforce a per-request span fall
 * back to a windowed 30-day walk, deduped by dealId, batched gently.
 * Per-window failures are non-fatal so partial history still lands; the
 * caller re-runs on a later poll until `complete` is true.
 */
export async function getClosedDealHistory(
  ctidTraderAccountId: number,
  isDemo: boolean = true,
  digitsById?: SymbolDigitsMap,
  onProgress?: (fraction: number) => void
): Promise<DealHistoryResult> {
  const seen = new Set<number>();
  const collected: CtraderDeal[] = [];

  const endMs = Math.min(Date.now(), DEAL_HISTORY_TS_CEILING);

  // Fast path: single full-range DEAL_LIST_REQ with explicit toTimestamp
  // (some brokers reject missing toTimestamp while accepting a full span).
  try {
    const range = await getClosedDeals(ctidTraderAccountId, 1, endMs, isDemo, digitsById);
    takeNewDeals(seen, collected, range);
    onProgress?.(1);
    return { deals: sortDealsByClose(collected), complete: true, failedWindows: 0 };
  } catch (error) {
    console.warn('[cTrader] full-range deal list rejected, walking windows instead:', (error as any)?.message || error);
  }

  // Fallback: walk 30-day windows newest-first in parallel batches of 12
  // (instead of 16 slow sequential batches of 4 from oldest-first).
  // If 2 full consecutive 12-month waves return zero deals and zero errors,
  // stop early instead of hammering 3+ empty years on new accounts.
  const startMs = Math.max(0, endMs - 5 * 365 * 24 * 60 * 60 * 1000);
  const windows = buildDealHistoryWindows(startMs, endMs).reverse();
  const BATCH_SIZE = 12;
  let failed: Array<{ s: number; e: number }> = [];
  let consecutiveEmptyWaves = 0;
  const walkWindow = (w: { s: number; e: number }): Promise<CtraderDeal[]> =>
    getClosedDeals(ctidTraderAccountId, w.s, w.e, isDemo, digitsById);

  for (let i = 0; i < windows.length; i += BATCH_SIZE) {
    const batch = windows.slice(i, i + BATCH_SIZE);
    const beforeCount = collected.length;
    const beforeFailed = failed.length;
    const results = await Promise.allSettled(batch.map(walkWindow));
    for (let j = 0; j < batch.length; j++) {
      const res = results[j];
      if (res.status === 'fulfilled') takeNewDeals(seen, collected, res.value);
      else failed.push(batch[j]);
    }
    onProgress?.(Math.min(1, (i + BATCH_SIZE) / Math.max(1, windows.length)));

    const foundNewDeals = collected.length > beforeCount;
    const hadFailure = failed.length > beforeFailed;
    if (!foundNewDeals && !hadFailure) {
      consecutiveEmptyWaves += 1;
      if (consecutiveEmptyWaves >= 2) break;
    } else {
      consecutiveEmptyWaves = 0;
    }
  }

  // Retry any failed windows in parallel instead of sequentially.
  if (failed.length > 0) {
    const retryResults = await Promise.allSettled(failed.map(walkWindow));
    const retried: Array<{ s: number; e: number }> = [];
    for (let j = 0; j < failed.length; j++) {
      const res = retryResults[j];
      if (res.status === 'fulfilled') takeNewDeals(seen, collected, res.value);
      else retried.push(failed[j]);
    }
    failed = retried;
  }

  return { deals: sortDealsByClose(collected), complete: failed.length === 0, failedWindows: failed.length };
}

export interface CtraderCashFlow {
  depositId: number;
  transactionId: string;
  operationType: 'deposit' | 'withdrawal';
  amount: number;
  timestamp: string;
  creditFacility: boolean;
}

/**
 * Fetches the deposit/withdrawal history (ProtoOACashFlowHistoryListReq/Res,
 * payload types 2143/2144) for an account.
 *
 * Protocol constraints (per help.ctrader.com/open-api/messages):
 *  - fromTimestamp AND toTimestamp are REQUIRED
 *  - each window may span at most 604800000 ms (7 days)
 *  - response repeated field is `depositWithdraw`
 *
 * We therefore walk backwards in 7-day windows (batched), dedupe by depositId,
 * and — because CANT_ROUTE_REQUEST almost always means the account lives on the
 * OTHER environment (demo vs live host) — automatically retry once on the
 * opposite host before giving up.
 */
export async function getCashFlowHistory(
  ctidTraderAccountId: number,
  fromTimestamp?: number,
  toTimestamp?: number,
  isDemo: boolean = true
): Promise<CtraderCashFlow[]> {
  const MAX_WINDOW_MS = 604800000; // 7 days — server-enforced maximum
  const MAX_TO_TIMESTAMP = 2147483646000; // 19 Jan 2038 — server-enforced ceiling
  const BATCH_SIZE = 10;

  const end = Math.min(toTimestamp ?? Date.now(), MAX_TO_TIMESTAMP);
  const start = Math.max(fromTimestamp ?? end - 3 * 365 * 24 * 60 * 60 * 1000, 0);

  const merged = new Map<number, CtraderCashFlow>();

  const collectEntries = (data: any) => {
    const topMoneyDigits = data?.moneyDigits;
    ((data?.depositWithdraw || data?.depositWithdrawal || data?.depositWithdrawals) || []).forEach((entry: any) => {
      const rawId = entry.balanceHistoryId ?? entry.depositId;
      const depositId = Number(rawId);
      if (!Number.isFinite(depositId)) return;
      if (merged.has(depositId)) return;

      const moneyDivisor = moneyDivisorFor(entry.moneyDigits ?? topMoneyDigits);
      const rawVal = entry.delta !== undefined && entry.delta !== null
        ? Number(entry.delta)
        : Number(entry.amount ?? 0);
      const scaled = Number.isFinite(rawVal) ? rawVal / moneyDivisor : 0;
      const opType = Number(entry.operationType);
      // ProtoOAChangeBalanceType: BALANCE_DEPOSIT=0, BALANCE_WITHDRAW=1; also treat negative delta as withdrawal.
      const isWithdrawal = opType === 1 || scaled < 0;
      const ts = Number(entry.changeBalanceTimestamp ?? entry.timestamp ?? entry.createTimestamp ?? 0);

      merged.set(depositId, {
        depositId,
        transactionId: String(entry.transactionId || ''),
        operationType: isWithdrawal ? 'withdrawal' : 'deposit',
        amount: isWithdrawal ? -Math.abs(scaled) : Math.abs(scaled),
        timestamp: ts > 0 ? new Date(ts).toISOString() : new Date(end).toISOString(),
        creditFacility: Boolean(entry.creditFacility),
      });
    });
  };

  // Individual window requests have no built-in timeout; cap them so one hung
  // response can't stall the entire history walk.
  const withTimeout = <T,>(p: Promise<T>, ms: number = 20000): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Cash flow window request timed out')), ms);
      p.then(
        value => { clearTimeout(timer); resolve(value); },
        err => { clearTimeout(timer); reject(err); }
      );
    });

  const buildWindowPayload = (windowStart: number, windowEnd: number) => ({
    ctidTraderAccountId,
    fromTimestamp: Math.max(windowStart, 0),
    toTimestamp: Math.min(windowEnd, MAX_TO_TIMESTAMP),
  });

  const isRoutingError = (e: any) => String(e?.message || e).includes('CANT_ROUTE_REQUEST');

  // Probes the newest window first so a misrouted/unsupported account fails
  // fast instead of after hundreds of requests.
  const runOnEnvironment = async (envIsDemo: boolean): Promise<void> => {
    const windows: Array<{ s: number; e: number }> = [];
    for (let windowEnd = end; windowEnd > start; windowEnd -= MAX_WINDOW_MS) {
      windows.push({ s: Math.max(start, windowEnd - MAX_WINDOW_MS + 1), e: windowEnd });
    }

    const [first, ...rest] = windows;
    await withTimeout(authenticatedRequest(
      ctidTraderAccountId,
      PT.CASH_FLOW_HISTORY_LIST_REQ,
      buildWindowPayload(first.s, first.e),
      envIsDemo,
      { allowEnvironmentFallback: false }
    )).then(collectEntries);

    for (let i = 0; i < rest.length; i += BATCH_SIZE) {
      const batch = rest.slice(i, i + BATCH_SIZE);
      const results = await Promise.allSettled(
        batch.map(w => withTimeout(authenticatedRequest(
          ctidTraderAccountId,
          PT.CASH_FLOW_HISTORY_LIST_REQ,
          buildWindowPayload(w.s, w.e),
          envIsDemo,
          { allowEnvironmentFallback: false }
        )))
      );
      results.forEach(res => {
        if (res.status === 'fulfilled') collectEntries(res.value);
        else console.warn(`[cTrader] cash flow window failed (${envIsDemo ? 'demo' : 'live'}):`, (res.reason as any)?.message || res.reason);
      });
    }
  };

  try {
    await runOnEnvironment(isDemo);
  } catch (error) {
    if (!isRoutingError(error)) {
      // Transient/window errors were logged above; only surface a total failure.
      if (merged.size === 0) {
        throw new Error(`${String((error as any)?.message || error)} (while fetching cash-flow history for account ${ctidTraderAccountId})`);
      }
    } else {
      // CANT_ROUTE_REQUEST ⇒ almost always a demo/live host mismatch.
      // Retry the opposite environment once before giving up.
      try {
        await runOnEnvironment(!isDemo);
      } catch (altError) {
        if (merged.size === 0) {
          throw new Error(
            `CANT_ROUTE_REQUEST: could not reach the deposit/withdrawal history endpoint for account ${ctidTraderAccountId} on either cTrader environment. ${(altError as any)?.message || altError}`
          );
        }
      }
    }
  }

  return Array.from(merged.values()).sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

export function disconnect() {
  for (const stream of spotStreams.values()) stopSpotStream(stream);
  spotStreams.clear();
}

// Maps a cTrader position to the app's EAPosition shape.
// Note: volume/profit/swap/commission arrive already converted from cents
// by getPositions() above, so no further division is needed here.
export function mapCtraderPositionToEAPosition(pos: CtraderPosition): EAPosition {
  return {
    ticket: pos.positionId,
    symbol: pos.symbol,
    volume: pos.volume,
    type: pos.tradeSide === 'buy' ? 'BUY' : 'SELL',
    open_price: pos.openPrice,
    current_price: pos.currentPrice,
    profit: pos.profit,
    comment: undefined,
    magic: undefined,
    time: new Date(pos.openTimestamp).getTime(),
  };
}

// Maps a cTrader deal to the app's EADeal shape.
// Note: volume/profit/swap/commission arrive already converted from cents
// by getClosedDeals() above, so no further division is needed here.
export function mapCtraderDealToEADeal(deal: CtraderDeal): EADeal {
  return {
    ticket: deal.dealId,
    order: deal.orderId,
    time: new Date(deal.closeTimestamp).getTime() / 1000,
    symbol: deal.symbol,
    type: deal.tradeSide === 'buy' ? 'BUY' : 'SELL',
    entry: 0,
    price: deal.price,
    volume: deal.volume,
    profit: deal.profit,
    swap: deal.swap,
    commission: deal.commission,
    entry_time: deal.openTimestamp ? new Date(deal.openTimestamp).getTime() / 1000 : undefined,
    entry_price: deal.entryPrice,
    sl: deal.stopLoss,
    tp: deal.takeProfit,
  };
}

export interface CtraderOrder {
  orderId: number;
  symbolId?: number;
  symbol: string;
  volume: number;
  tradeSide: 'buy' | 'sell';
  orderType: 'market' | 'limit' | 'stop' | 'stop_limit';
  limitPrice?: number;
  stopPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
}

export async function getCtidProfile(): Promise<any> {
  const accounts = await getAccounts();
  const selectedId = getSelectedAccountId();
  const account = accounts.find(a => a.ctidTraderAccountId === selectedId) || accounts[0];
  if (!account) throw new Error('No cTrader accounts are available.');
  const data = await authenticatedRequest(
    account.ctidTraderAccountId,
    PT.GET_CTID_PROFILE_BY_TOKEN_REQ,
    {},
    account.isDemo
  );
  return data.profile;
}

/**
 * ProtoOA monetary fields scale by moneyDigits (default 2) — normalize once
 * at the boundary so every consumer sees account-currency units. Accepts
 * either a raw TRADER_RES payload (`{ trader }`) or the inner trader object.
 */
export function normalizeTrader(data: any): any {
  const trader = data && typeof data === 'object' && 'trader' in data
    ? (data.trader ?? {})
    : (data ?? {});
  const moneyDivisor = moneyDivisorFor(trader.moneyDigits);
  return {
    ...trader,
    balance: trader.balance !== undefined ? Number(trader.balance) / moneyDivisor : undefined,
    equity: trader.equity !== undefined ? Number(trader.equity) / moneyDivisor : undefined,
    margin: trader.margin !== undefined ? Number(trader.margin) / moneyDivisor : undefined,
  };
}

export async function getTrader(ctidTraderAccountId: number, isDemo: boolean = true): Promise<any> {
  const data = await authenticatedRequest(ctidTraderAccountId, PT.TRADER_REQ, {
    ctidTraderAccountId,
  }, isDemo, { allowEnvironmentFallback: true });
  return normalizeTrader(data);
}

export async function getPendingOrders(ctidTraderAccountId: number, isDemo: boolean = true): Promise<CtraderOrder[]> {
  const data = await getReconcileData(ctidTraderAccountId, isDemo);
  return mapReconcileOrders(data);
}

/**
 * Opens a new order on a cTrader account.
 *
 * Supports market (orderType 1), limit (2), stop (3), and stop-limit (4) orders.
 * Volume is in lots (1 lot = 100,000 units). Optional stopLoss / takeProfit are
 * absolute prices (e.g. 1.08000 for EURUSD).
 *
 * ProtoOA: ProtoOANewOrderReq (payloadType 2106)
 */
export async function createNewOrder(
  ctidTraderAccountId: number,
  symbolId: number,
  tradeSide: 'buy' | 'sell',
  volume: number,
  optionsOrLimitPrice?: {
    limitPrice?: number;
    stopPrice?: number;
    stopLoss?: number;
    takeProfit?: number;
    isDemo?: boolean;
    comment?: string;
  } | number,
  legacyStopPrice?: number,
  legacyIsDemo?: boolean
): Promise<any> {
  const isOptionsObj = typeof optionsOrLimitPrice === 'object' && optionsOrLimitPrice !== null;
  const limitPrice = isOptionsObj ? optionsOrLimitPrice.limitPrice : optionsOrLimitPrice;
  const stopPrice = isOptionsObj ? optionsOrLimitPrice.stopPrice : legacyStopPrice;
  const stopLoss = isOptionsObj ? optionsOrLimitPrice.stopLoss : undefined;
  const takeProfit = isOptionsObj ? optionsOrLimitPrice.takeProfit : undefined;
  const isDemo = isOptionsObj ? (optionsOrLimitPrice.isDemo ?? true) : (legacyIsDemo ?? true);
  const comment = isOptionsObj ? optionsOrLimitPrice.comment : undefined;

  let orderType = 'market';
  if (limitPrice && stopPrice) orderType = 'stop_limit';
  else if (limitPrice) orderType = 'limit';
  else if (stopPrice) orderType = 'stop';

  if (!Number.isFinite(volume) || volume <= 0) {
    throw new Error('Volume must be a positive number of lots.');
  }

  const body: Record<string, any> = {
    action: 'open',
    ctidTraderAccountId,
    isDemo,
    symbolId,
    orderType,
    side: tradeSide,
    volume,
    volumeUnit: 'lots',
  };

  if (limitPrice !== undefined) body.limitPrice = limitPrice;
  if (stopPrice !== undefined) body.stopPrice = stopPrice;
  if (stopLoss !== undefined) body.stopLoss = stopLoss;
  if (takeProfit !== undefined) body.takeProfit = takeProfit;
  if (comment) body.comment = comment;

  const data = await ctraderApiRequest(body);
  invalidateReconcileCache(ctidTraderAccountId);
  return data?.result ?? data;
}

/**
 * Closes an open position, fully or partially.
 *
 * volume: how many lots (e.g. 0.01) to close.
 *
 * ProtoOA: ProtoOAClosePositionReq (payloadType 2111)
 */
export async function closePosition(
  ctidTraderAccountId: number,
  positionId: number,
  volume: number,
  isDemo: boolean = true
): Promise<any> {
  if (!Number.isFinite(volume) || volume <= 0) {
    throw new Error('Close volume must be a positive number of lots.');
  }
  const data = await ctraderApiRequest({
    action: 'close',
    ctidTraderAccountId,
    isDemo,
    positionId,
    volume,
    volumeUnit: 'lots',
  });
  invalidateReconcileCache(ctidTraderAccountId);
  return data?.result ?? data;
}

/**
 * Cancels a pending (limit/stop) order.
 *
 * ProtoOA: ProtoOACancelOrderReq (payloadType 2108)
 */
export async function cancelOrder(
  ctidTraderAccountId: number,
  orderId: number,
  isDemo: boolean = true
): Promise<any> {
  const data = await ctraderApiRequest({
    action: 'cancel_order',
    ctidTraderAccountId,
    isDemo,
    orderId,
  });
  invalidateReconcileCache(ctidTraderAccountId);
  return data?.result ?? data;
}

/**
 * Modifies the Stop Loss and/or Take Profit on an open position.
 *
 * Prices must be absolute (e.g. 1.08000 for EURUSD), not relative pips.
 * Pass undefined to leave an existing SL or TP unchanged, or 0 to remove it.
 *
 * ProtoOA: ProtoOAAmendPositionSLTPReq (payloadType 2110)
 */
export async function amendPositionSltp(
  ctidTraderAccountId: number,
  positionId: number,
  options: {
    stopLoss?: number;
    takeProfit?: number;
    guaranteedStopLoss?: boolean;
    isDemo?: boolean;
  } = {}
): Promise<any> {
  const { stopLoss, takeProfit, guaranteedStopLoss = false, isDemo = true } = options;

  const body: Record<string, any> = {
    action: 'modify_position',
    ctidTraderAccountId,
    isDemo,
    positionId,
    guaranteedStopLoss,
  };

  // Only include SL/TP when explicitly provided.
  // Passing 0 removes the level; omitting the field leaves it unchanged.
  if (stopLoss !== undefined) body.stopLoss = stopLoss;
  if (takeProfit !== undefined) body.takeProfit = takeProfit;

  const data = await ctraderApiRequest(body);
  invalidateReconcileCache(ctidTraderAccountId);
  return data?.result ?? data;
}

/**
 * Modifies a pending (limit/stop) order — volume, prices, SL, or TP.
 *
 * Supply only the fields you want to change. Unspecified optional fields are
 * left at their current values by the cTrader backend.
 *
 * ProtoOA: ProtoOAAmendOrderReq (payloadType 2109)
 */
export async function amendOrder(
  ctidTraderAccountId: number,
  orderId: number,
  options: {
    volumeLots?: number;
    limitPrice?: number;
    stopPrice?: number;
    stopLoss?: number;
    takeProfit?: number;
    expirationTimestamp?: number;
    isDemo?: boolean;
  } = {}
): Promise<any> {
  const { volumeLots, limitPrice, stopPrice, stopLoss, takeProfit, expirationTimestamp, isDemo = true } = options;

  const body: Record<string, any> = {
    action: 'modify_order',
    ctidTraderAccountId,
    isDemo,
    orderId,
  };

  if (volumeLots !== undefined) {
    if (!Number.isFinite(volumeLots) || volumeLots <= 0) {
      throw new Error('Volume must be a positive number of lots.');
    }
    body.volume = volumeLots;
    body.volumeUnit = 'lots';
  }
  if (limitPrice !== undefined) body.limitPrice = limitPrice;
  if (stopPrice !== undefined) body.stopPrice = stopPrice;
  if (stopLoss !== undefined) body.stopLoss = stopLoss;
  if (takeProfit !== undefined) body.takeProfit = takeProfit;
  if (expirationTimestamp !== undefined) body.expirationTimestamp = expirationTimestamp;

  const data = await ctraderApiRequest(body);
  invalidateReconcileCache(ctidTraderAccountId);
  return data?.result ?? data;
}

export async function getSymbolsList(ctidTraderAccountId: number, isDemo: boolean = true): Promise<any[]> {
  const data = await authenticatedRequest(ctidTraderAccountId, PT.SYMBOLS_LIST_REQ, {
    ctidTraderAccountId,
  }, isDemo, { allowEnvironmentFallback: true });
  return data.symbol || [];
}

export async function subscribeToSpots(ctidTraderAccountId: number, symbolId: number | number[], isDemo: boolean = true): Promise<any> {
  const key = spotStreamKey(ctidTraderAccountId, isDemo);
  let stream = spotStreams.get(key);
  if (!stream) {
    stream = { controller: new AbortController(), symbols: new Set(), version: 0, reconnectTimer: null, reconnectAttempt: 0 };
    spotStreams.set(key, stream);
  }
  const previous = new Set(stream.symbols);
  const symbolIds = Array.isArray(symbolId) ? symbolId : [symbolId];
  symbolIds.forEach(id => stream!.symbols.add(id));
  stream.version += 1;
  stream.reconnectAttempt = 0;
  try {
    await startSpotStream(ctidTraderAccountId, isDemo);
    return {};
  } catch (error) {
    const current = spotStreams.get(key);
    if (current === stream) {
      current.symbols = previous;
      current.version += 1;
      if (current.symbols.size === 0) {
        stopSpotStream(current);
        spotStreams.delete(key);
      } else {
        await startSpotStream(ctidTraderAccountId, isDemo).catch(() => {});
      }
    }
    throw error;
  }
}

export async function unsubscribeFromSpots(ctidTraderAccountId: number, symbolId: number | number[], isDemo: boolean = true): Promise<any> {
  const key = spotStreamKey(ctidTraderAccountId, isDemo);
  const stream = spotStreams.get(key);
  if (!stream) return {};
  const symbolIds = Array.isArray(symbolId) ? symbolId : [symbolId];
  symbolIds.forEach(id => stream.symbols.delete(id));
  stream.version += 1;
  stream.reconnectAttempt = 0;
  if (stream.symbols.size === 0) {
    stopSpotStream(stream);
    spotStreams.delete(key);
    return {};
  }
  await startSpotStream(ctidTraderAccountId, isDemo);
  return {};
}

export async function getExpectedMargin(
  ctidTraderAccountId: number,
  symbolId: number,
  volume: number,
  isDemo: boolean = true
): Promise<any> {
  // ProtoOAExpectedMarginReq expects `volume` as repeated int64 in volume cents.
  const volumeCents = Math.round(Number(volume) * CTRADER_VOLUME_CENTS_PER_UNIT);
  if (!Number.isFinite(volumeCents) || volumeCents <= 0) {
    throw new Error('Volume must be positive to calculate expected margin.');
  }
  return authenticatedRequest(ctidTraderAccountId, PT.EXPECTED_MARGIN_REQ, {
    ctidTraderAccountId,
    symbolId,
    volume: [volumeCents],
  }, isDemo, { allowEnvironmentFallback: true });
}

export function mapTimeframeToCtraderPeriod(tf: string): number {
  const norm = tf.toUpperCase().trim();
  switch (norm) {
    case 'M1': case '1M': return 1;
    case 'M2': case '2M': return 2;
    case 'M3': case '3M': return 3;
    case 'M4': case '4M': return 4;
    case 'M5': case '5M': return 5;
    case 'M10': case '10M': return 6;
    case 'M15': case '15M': return 7;
    case 'M30': case '30M': return 8;
    case 'H1': case '1H': return 9;
    case 'H4': case '4H': return 10;
    case 'H12': case '12H': return 11;
    case 'D1': case '1D': return 12;
    case 'W1': case '1W': return 13;
    case 'MN1': case '1MN': case 'MN': return 14;
    default: return 9;
  }
}

export async function getTrendbars(
  ctidTraderAccountId: number,
  symbolId: number,
  period: number,
  fromTimestamp?: number,
  toTimestamp?: number,
  count?: number,
  digits: number = 5,
  isDemo: boolean = true
): Promise<Candle[]> {
  const payload: Record<string, any> = {
    ctidTraderAccountId,
    symbolId,
    period,
  };
  if (fromTimestamp) payload.fromTimestamp = fromTimestamp;
  if (toTimestamp) payload.toTimestamp = toTimestamp;
  if (count) payload.count = count;

  const res = await authenticatedRequest(ctidTraderAccountId, PT.GET_TRENDBARS_REQ, payload, isDemo, { allowEnvironmentFallback: true });

  // ProtoOATrendbar prices (`low`, `deltaOpen`, `deltaHigh`, `deltaClose`) are
  // always scaled by 100000 (10^5), regardless of the symbol's display digits.
  const trendbars = res.trendbar || [];

  const candles: Candle[] = trendbars.map((bar: any) => {
    const lowPrice = Number(bar.low || 0) / CTRADER_PRICE_SCALE;
    const deltaOpen = Number(bar.deltaOpen || 0) / CTRADER_PRICE_SCALE;
    const deltaHigh = Number(bar.deltaHigh || 0) / CTRADER_PRICE_SCALE;
    const deltaClose = Number(bar.deltaClose || 0) / CTRADER_PRICE_SCALE;

    let timeInSeconds = 0;
    if (bar.utcTimestampInMinutes) {
      timeInSeconds = Number(bar.utcTimestampInMinutes) * 60;
    } else if (bar.utcTimestamp) {
      timeInSeconds = Math.floor(Number(bar.utcTimestamp) / 1000);
    } else if (bar.timestamp) {
      timeInSeconds = Math.floor(Number(bar.timestamp) / 1000);
    } else {
      timeInSeconds = Math.floor(Date.now() / 1000);
    }

    return {
      time: timeInSeconds,
      open: Number((lowPrice + deltaOpen).toFixed(digits)),
      high: Number((lowPrice + deltaHigh).toFixed(digits)),
      low: Number(lowPrice.toFixed(digits)),
      close: Number((lowPrice + deltaClose).toFixed(digits)),
    };
  });

  return candles.sort((a, b) => a.time - b.time);
}

// Resolving a symbol costs a full GET_SYMBOLS round-trip on every candle
// fetch, which made timeframe switches feel sluggish. Cache the list per
// environment + account in memory for 10 minutes and dedupe concurrent loads.
const symbolsListCache = new Map<string, { at: number; symbols: any[] }>();
const symbolsListInflight = new Map<string, Promise<any[]>>();
const SYMBOLS_LIST_TTL_MS = 10 * 60 * 1000;
const symbolsListKey = (ctidTraderAccountId: number, isDemo: boolean) =>
  `${isDemo ? 'demo' : 'live'}:${ctidTraderAccountId}`;

export function clearCtraderCaches(): void {
  accountsCache = null;
  reconcileCache.clear();
  reconcileInflight.clear();
  symbolsListCache.clear();
  symbolsListInflight.clear();
  void import('../hooks/useCtraderSymbols').then((m) => m.clearSymbolsCache?.()).catch(() => {});
  void import('../hooks/useCtraderSpots').then((m) => m.clearSpotsCache?.()).catch(() => {});
}

export async function getCachedSymbolsList(ctidTraderAccountId: number, isDemo: boolean = true): Promise<any[]> {
  const key = symbolsListKey(ctidTraderAccountId, isDemo);
  const hit = symbolsListCache.get(key);
  if (hit && Date.now() - hit.at < SYMBOLS_LIST_TTL_MS) return hit.symbols;
  const pending = symbolsListInflight.get(key);
  if (pending) return pending;
  const promise = getSymbolsList(ctidTraderAccountId, isDemo)
    .then((symbols) => {
      symbolsListCache.set(key, { at: Date.now(), symbols });
      return symbols;
    })
    .finally(() => {
      if (symbolsListInflight.get(key) === promise) symbolsListInflight.delete(key);
    });
  symbolsListInflight.set(key, promise);
  return promise;
}

export async function fetchCtraderCandles(
  ctidTraderAccountId: number,
  symbolName: string,
  timeframe: string,
  count: number = 500,
  isDemo: boolean = true,
  maxRetries: number = 3,
  fromTimestamp?: number,
  toTimestamp?: number,
  symbolIdHint?: number
): Promise<Candle[]> {
  let lastError: any;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const symbols = await getCachedSymbolsList(ctidTraderAccountId, isDemo);
      const cleanSym = symbolName.toUpperCase().replace('/', '').replace('_', '');

      // A caller that already resolved the symbol id (live chart) passes it
      // as a hint: history must use the SAME id the spot tail subscribes to,
      // not a second name-based resolution that can pick a different symbol.
      const hintedId = symbolIdHint !== undefined && Number.isFinite(Number(symbolIdHint)) && Number(symbolIdHint) > 0
        ? Number(symbolIdHint)
        : null;
      let symbolId: number;
      let digits: number;
      if (hintedId !== null) {
        symbolId = hintedId;
        const byId = symbols.find((s: any) => Number(s.symbolId) === hintedId);
        digits = parseDigits(byId?.digits) ?? (cleanSym.includes('JPY') ? 3 : 5);
      } else {
        // Exact match first (an includes() hit can pick e.g. "EURUSDm"
        // listed before "EURUSD"), then the loose broker-suffix fallback.
        // No match at all must fail loudly: the old `|| 1` fallback silently
        // returned EURUSD candles for any unknown symbol.
        const cleanName = (s: any) => (s.symbolName || s.name || '').toUpperCase().replace('/', '').replace('_', '');
        const match = symbols.find((s: any) => cleanName(s) === cleanSym)
          || symbols.find((s: any) => cleanSym !== '' && cleanName(s).includes(cleanSym));
        if (!match?.symbolId) {
          throw new Error(`Symbol '${symbolName}' not found on account ${ctidTraderAccountId}.`);
        }
        symbolId = Number(match.symbolId);
        digits = parseDigits(match.digits) ?? (cleanSym.includes('JPY') ? 3 : 5);
      }
      const period = mapTimeframeToCtraderPeriod(timeframe);

      return await getTrendbars(ctidTraderAccountId, symbolId, period, fromTimestamp, toTimestamp, count, digits, isDemo);
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        // Exponential backoff delay (1s, 2s, 4s...)
        await new Promise((res) => setTimeout(res, 1000 * Math.pow(2, attempt - 1)));
      }
    }
  }
  throw lastError;
}
