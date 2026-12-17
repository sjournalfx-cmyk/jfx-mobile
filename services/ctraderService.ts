import { Candle, EADeal, EAPosition } from '../types';
import { supabase } from '../lib/supabase';
import { apiBaseUrl, apiUrl, isNative } from '../lib/capacitor';
import { CapacitorHttp } from '@capacitor/core';
import {
  assertBrokerOrderConfirmed,
  assertNoBrokerExecutionError,
  extractOrderSide,
  extractOrderType,
  extractSymbolId,
  normalizeCtraderSymbol,
  orderVolumeLots,
  type NormalizedCtraderSymbol,
} from '../lib/ctraderOrders';

const CTRADER_ID_BASE = 'https://id.ctrader.com';

/**
 * Wrapper around fetch/CapacitorHttp.request for calls to /api/ctrader/* endpoints.
 *
 * Inside the native WebView the origin is https://localhost which cannot pass
 * CORS preflight to https://www.jfxjournal.site. CapacitorHttp.request() routes
 * the HTTP call through Android's native layer, bypassing the browser CORS engine.
 * On web, regular fetch is used (same-origin, no CORS issue).
 */
async function nativeFetch(
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<{ ok: boolean; status: number; json: () => Promise<any> }> {
  if (isNative) {
    const method = (options.method || 'GET').toUpperCase();
    const response = await CapacitorHttp.request({
      method,
      url,
      headers: options.headers || {},
      data: options.body ? JSON.parse(options.body) : undefined,
    });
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
const CTRADER_VOLUME_CENTS_PER_UNIT = 100;
const CTRADER_UNITS_PER_LOT = 100000;
const CTRADER_VOLUME_CENTS_PER_LOT = CTRADER_VOLUME_CENTS_PER_UNIT * CTRADER_UNITS_PER_LOT;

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

function lotsToCtraderVolume(volumeLots: number): number {
  return Math.round(volumeLots * CTRADER_VOLUME_CENTS_PER_LOT);
}

function unitsToCtraderVolume(volumeUnits: number): number {
  return Math.round(volumeUnits * CTRADER_VOLUME_CENTS_PER_UNIT);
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
}

const spotStreams = new Map<string, SpotStream>();
const spotStreamKey = (accountId: number, isDemo: boolean) => `${isDemo ? 'demo' : 'live'}:${accountId}`;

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

async function startSpotStream(accountId: number, isDemo: boolean): Promise<void> {
  const key = spotStreamKey(accountId, isDemo);
  const stream = spotStreams.get(key);
  if (!stream || stream.symbols.size === 0) return;

  const version = stream.version;
  const symbolIds = [...stream.symbols];
  stream.controller.abort();
  const controller = new AbortController();
  stream.controller = controller;

  let jwt: string;
  try {
    jwt = await getSupabaseJwt();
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

    void (async () => {
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';
          for (const frame of frames) {
            const event = /^event:\s*([^\n]+)/m.exec(frame)?.[1];
            const rawData = /^data:\s*(.+)$/m.exec(frame)?.[1];
            if (event !== 'spot' || !rawData) continue;
            try {
              const payload = JSON.parse(rawData);
              for (const listener of eventListeners) {
                try { listener(PT.SPOT_EVENT, payload, isDemo); } catch { /* listener isolation */ }
              }
            } catch { /* ignore malformed stream frame */ }
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) console.warn('cTrader spot stream disconnected:', error);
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
  const state = isNative ? 'jfx-native' : random;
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
    // The installed app uses its registered deep-link state. Store it so the
    // callback host can route the return trip and the client can recognize
    // the flow later.
    url.searchParams.set('state', 'jfx-native');
    try { localStorage.setItem(OAUTH_STATE_KEY, 'jfx-native'); } catch { /* blocked */ }
  } else {
    // One-time CSRF state for the web redirect flow, verified in exchangeCode.
    const state = (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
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
    const isStateValid = Boolean(state && (state === expectedState || (isNative && state.startsWith('jfx-native'))));
    if (!isStateValid) {
      return { ok: false, error: 'Invalid or expired cTrader authorization state. Please try connecting again.' };
    }
    try { localStorage.removeItem(OAUTH_STATE_KEY); } catch { /* blocked */ }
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
  for (const stream of spotStreams.values()) stream.controller.abort();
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

/** How long to wait for the broker to confirm an order placement. */
export const BROKER_ORDER_TIMEOUT_MS = 20000;

/**
 * Wait for a broker response with a timeout. On expiry the request may
 * still land broker-side, so callers must surface a timeout error (never
 * success) and tell the user to check positions before retrying.
 */
export async function withBrokerTimeout<T>(
  promise: Promise<T>,
  ms: number = BROKER_ORDER_TIMEOUT_MS
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const err = new Error(
        `Broker did not confirm the order within ${Math.round(ms / 1000)}s. Check open positions before retrying.`
      ) as Error & { code?: string; description?: string };
      err.code = 'ORDER_TIMEOUT';
      err.description = err.message;
      reject(err);
    }, ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
export interface CtraderPositionUnrealizedPnL {
  positionId: number;
  grossUnrealizedPnL: number;
  netUnrealizedPnL: number;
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
    const list = data?.positionUnrealizedPnL || [];
    return list.map((item: any) => ({
      positionId: Number(item.positionId),
      grossUnrealizedPnL: Number(item.grossUnrealizedPnL ?? 0),
      netUnrealizedPnL: Number(item.netUnrealizedPnL ?? 0),
    }));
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
  const pnlMap = new Map<number, { gross: number; net: number }>();
  for (const item of pnlList) {
    pnlMap.set(item.positionId, { gross: item.grossUnrealizedPnL, net: item.netUnrealizedPnL });
  }

  return (data?.position || []).map((pos: any) => {
    // cTrader positions have nested tradeData for symbol/volume/side
    const tradeData = pos.tradeData || pos;
    const posId = Number(pos.positionId);
    const pnl = pnlMap.get(posId);
    const moneyDigits = pos.moneyDigits !== undefined && Number.isFinite(Number(pos.moneyDigits)) ? Number(pos.moneyDigits) : 2;
    const moneyDivisor = Math.pow(10, moneyDigits);
    const serverProfit = pnl ? pnl.gross / moneyDivisor : Number(pos.profit ?? 0) / moneyDivisor;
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

export function mapReconcileOrders(data: any): CtraderOrder[] {
  return (data?.order || []).map((ord: any) => {
    // Orders nest symbol/volume/side/type under tradeData just like
    // positions do; flat fields are the fallback for older payloads.
    const td = ord?.tradeData && typeof ord.tradeData === 'object' ? ord.tradeData : ord;
    const symbolId = extractSymbolId(ord);
    const volumeLots = orderVolumeLots(ord);
    const rawPrice = (value: unknown) => {
      const n = Number(value);
      return Number.isFinite(n) && n > 0 ? n : undefined;
    };
    return {
      orderId: Number(ord.orderId),
      symbolId,
      symbol:
        td.symbolName || ord.symbolName || td.symbol || ord.symbol || (symbolId ? String(symbolId) : ''),
      volume: volumeLots,
      volumeLots,
      tradeSide: extractOrderSide(ord),
      orderType: extractOrderType(ord),
      limitPrice: rawPrice(td.limitPrice ?? ord.limitPrice),
      stopPrice: rawPrice(td.stopPrice ?? ord.stopPrice),
      stopLoss: rawPrice(td.stopLoss ?? ord.stopLoss),
      takeProfit: rawPrice(td.takeProfit ?? ord.takeProfit),
    } as CtraderOrder;
  });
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
      price: scalePrice(deal.executionPrice ?? deal.price ?? 0, symbolId, digitsById, deal.symbolName || tradeData.symbolName),
      profit: Number(deal.closePositionDetail?.grossProfit ?? deal.profit ?? 0) / 100,
      swap: Number(deal.closePositionDetail?.swap ?? deal.swap ?? 0) / 100,
      commission: Number(deal.commission ?? 0) / 100,
      openTimestamp: openTime ? new Date(openTime).toISOString() : '',
      closeTimestamp: closeTime ? new Date(closeTime).toISOString() : '',
      stopLoss: deal.closePositionDetail?.stopLoss
        ? scalePrice(deal.closePositionDetail.stopLoss, symbolId, digitsById, deal.symbolName || tradeData.symbolName)
        : undefined,
      takeProfit: deal.closePositionDetail?.takeProfit
        ? scalePrice(deal.closePositionDetail.takeProfit, symbolId, digitsById, deal.symbolName || tradeData.symbolName)
        : undefined,
      entryPrice: deal.closePositionDetail?.entryPrice
        ? scalePrice(deal.closePositionDetail.entryPrice, symbolId, digitsById, deal.symbolName || tradeData.symbolName)
        : undefined,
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

  // fromTimestamp=1ms sidesteps the falsy-check that would drop 0.
  try {
    const range = await getClosedDeals(ctidTraderAccountId, 1, undefined, isDemo, digitsById);
    takeNewDeals(seen, collected, range);
    onProgress?.(1);
    return { deals: sortDealsByClose(collected), complete: true, failedWindows: 0 };
  } catch (error) {
    console.warn('[cTrader] full-range deal list rejected, walking windows instead:', (error as any)?.message || error);
  }

  const windows = buildDealHistoryWindows(0, Math.min(Date.now(), DEAL_HISTORY_TS_CEILING));
  const BATCH_SIZE = 4;
  let failed: Array<{ s: number; e: number }> = [];
  const walkWindow = (w: { s: number; e: number }): Promise<CtraderDeal[]> =>
    getClosedDeals(ctidTraderAccountId, w.s, w.e, isDemo, digitsById);

  for (let i = 0; i < windows.length; i += BATCH_SIZE) {
    const batch = windows.slice(i, i + BATCH_SIZE);
    const results = await Promise.allSettled(batch.map(walkWindow));
    for (let j = 0; j < batch.length; j++) {
      const res = results[j];
      if (res.status === 'fulfilled') takeNewDeals(seen, collected, res.value);
      else failed.push(batch[j]);
    }
    onProgress?.(Math.min(1, (i + BATCH_SIZE) / Math.max(1, windows.length)));
  }

  // One gentle retry pass (sequential) for windows that failed in the batch.
  const retried: Array<{ s: number; e: number }> = [];
  for (const w of failed) {
    try {
      takeNewDeals(seen, collected, await walkWindow(w));
    } catch {
      retried.push(w);
    }
  }
  failed = retried;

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
    ((data?.depositWithdraw || data?.depositWithdrawal || data?.depositWithdrawals) || []).forEach((entry: any) => {
      const depositId = Number(entry.depositId);
      if (!Number.isFinite(depositId)) return;
      if (merged.has(depositId)) return;

      // Amount arrives in cents — convert to major units and sign by type
      // (deposits positive, withdrawals negative) to match CashTransaction norms.
      const rawAmount = Number(entry.amount ?? 0) / 100;
      const isWithdrawal = Number(entry.operationType) === 1;
      const ts = Number(entry.timestamp ?? entry.createTimestamp ?? 0);

      merged.set(depositId, {
        depositId,
        transactionId: String(entry.transactionId || ''),
        operationType: isWithdrawal ? 'withdrawal' : 'deposit',
        amount: isWithdrawal ? -Math.abs(rawAmount) : Math.abs(rawAmount),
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
  for (const stream of spotStreams.values()) stream.controller.abort();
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
  /** Volume in lots (normalized at the reconcile boundary). */
  volume: number;
  volumeLots?: number;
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

export async function getTrader(ctidTraderAccountId: number, isDemo: boolean = true): Promise<any> {
  const data = await authenticatedRequest(ctidTraderAccountId, PT.TRADER_REQ, {
    ctidTraderAccountId,
  }, isDemo, { allowEnvironmentFallback: true });
  // ProtoOA monetary fields arrive in cents — normalize once at the boundary
  // so every consumer (UI display, balance resolution) sees account currency.
  const trader = data.trader || {};
  return {
    ...trader,
    balance: trader.balance !== undefined ? Number(trader.balance) / 100 : undefined,
    equity: trader.equity !== undefined ? Number(trader.equity) / 100 : undefined,
    margin: trader.margin !== undefined ? Number(trader.margin) / 100 : undefined,
  };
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

  let orderType = 1; // 1=MARKET, 2=LIMIT, 3=STOP, 4=STOP_LIMIT
  if (limitPrice && stopPrice) orderType = 4;
  else if (limitPrice) orderType = 2;
  else if (stopPrice) orderType = 3;

  // Auto-detect lots vs units: volumes >= 500 are units; < 500 are lots.
  const volumeCents = volume >= 500 ? unitsToCtraderVolume(volume) : lotsToCtraderVolume(volume);

  const payload: Record<string, any> = {
    ctidTraderAccountId,
    symbolId,
    orderType,
    tradeSide: tradeSide === 'buy' ? 1 : 2,
    volume: volumeCents,
  };

  if (limitPrice) payload.limitPrice = limitPrice;
  if (stopPrice) payload.stopPrice = stopPrice;
  if (stopLoss) payload.stopLoss = stopLoss;
  if (takeProfit) payload.takeProfit = takeProfit;
  if (comment) payload.comment = comment;

  const result = await withBrokerTimeout(
    authenticatedRequest(ctidTraderAccountId, PT.NEW_ORDER_REQ, payload, isDemo)
  );
  // The proxy resolves HTTP 200 even when the broker rejects the order
  // (executionType ORDER_REJECTED / errorCode on a 200 body). Only a
  // broker-confirmed fill (ORDER_FILLED) or acceptance (ORDER_ACCEPTED,
  // pending orders) may be treated as success — anything else throws a
  // typed error carrying the broker code/description for the classifier.
  assertBrokerOrderConfirmed(result);
  invalidateReconcileCache(ctidTraderAccountId);
  return result;
}

/**
 * Closes an open position, fully or partially.
 *
 * volume: how many lots (e.g. 0.01) or units (e.g. 1000) to close.
 *
 * ProtoOA: ProtoOAClosePositionReq (payloadType 2111)
 */
export async function closePosition(
  ctidTraderAccountId: number,
  positionId: number,
  volume: number,
  isDemo: boolean = true
): Promise<any> {
  const volumeCents = volume >= 500 ? unitsToCtraderVolume(volume) : lotsToCtraderVolume(volume);
  const result = await authenticatedRequest(ctidTraderAccountId, PT.CLOSE_POSITION_REQ, {
    ctidTraderAccountId,
    positionId,
    volume: volumeCents,
  }, isDemo);
  assertNoBrokerExecutionError(result);
  invalidateReconcileCache(ctidTraderAccountId);
  return result;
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
  const result = await authenticatedRequest(ctidTraderAccountId, PT.CANCEL_ORDER_REQ, {
    ctidTraderAccountId,
    orderId,
  }, isDemo);
  assertNoBrokerExecutionError(result);
  invalidateReconcileCache(ctidTraderAccountId);
  return result;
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

  const payload: Record<string, any> = {
    ctidTraderAccountId,
    positionId,
    guaranteedStopLoss,
  };

  // Only include SL/TP when explicitly provided.
  // Passing 0 removes the level; omitting the field leaves it unchanged.
  if (stopLoss !== undefined) payload.stopLoss = stopLoss;
  if (takeProfit !== undefined) payload.takeProfit = takeProfit;

  const result = await authenticatedRequest(ctidTraderAccountId, PT.AMEND_POSITION_SLTP_REQ, payload, isDemo);
  assertNoBrokerExecutionError(result);
  invalidateReconcileCache(ctidTraderAccountId);
  return result;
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

  const payload: Record<string, any> = {
    ctidTraderAccountId,
    orderId,
  };

  if (volumeLots !== undefined) payload.volume = lotsToCtraderVolume(volumeLots);
  if (limitPrice !== undefined) payload.limitPrice = limitPrice;
  if (stopPrice !== undefined) payload.stopPrice = stopPrice;
  if (stopLoss !== undefined) payload.stopLoss = stopLoss;
  if (takeProfit !== undefined) payload.takeProfit = takeProfit;
  if (expirationTimestamp !== undefined) payload.expirationTimestamp = expirationTimestamp;

  const result = await authenticatedRequest(ctidTraderAccountId, PT.AMEND_ORDER_REQ, payload, isDemo);
  assertNoBrokerExecutionError(result);
  invalidateReconcileCache(ctidTraderAccountId);
  return result;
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
    stream = { controller: new AbortController(), symbols: new Set(), version: 0 };
    spotStreams.set(key, stream);
  }
  const previous = new Set(stream.symbols);
  const symbolIds = Array.isArray(symbolId) ? symbolId : [symbolId];
  symbolIds.forEach(id => stream!.symbols.add(id));
  stream.version += 1;
  try {
    await startSpotStream(ctidTraderAccountId, isDemo);
    return {};
  } catch (error) {
    const current = spotStreams.get(key);
    if (current === stream) {
      current.symbols = previous;
      current.version += 1;
      if (current.symbols.size === 0) {
        current.controller.abort();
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
  if (stream.symbols.size === 0) {
    stream.controller.abort();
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
  return authenticatedRequest(ctidTraderAccountId, PT.EXPECTED_MARGIN_REQ, {
    ctidTraderAccountId,
    symbolId,
    volume: volume * 100,
  }, isDemo, { allowEnvironmentFallback: true });
}

export function mapTimeframeToCtraderPeriod(tf: string): number {
  const norm = tf.toUpperCase().trim();
  switch (norm) {
    case 'M1': case '1M': case '1m': case 'm1': return 1;
    case 'M2': case '2M': return 2;
    case 'M3': case '3M': return 3;
    case 'M4': case '4M': return 4;
    case 'M5': case '5M': case '5m': case 'm5': return 5;
    case 'M10': case '10M': return 6;
    case 'M15': case '15M': case '15m': case 'm15': return 7;
    case 'M30': case '30M': case '30m': case 'm30': return 8;
    case 'H1': case '1H': case '1h': case 'h1': return 9;
    case 'H4': case '4H': case '4h': case 'h4': return 10;
    case 'D1': case '1D': case '1d': case 'd1': return 11;
    case 'W1': case '1W': case '1w': case 'w1': return 12;
    case 'MN1': case '1MN': case 'MN': return 13;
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

  // cTrader trendbar prices are integers scaled by the symbol's digits
  // (same as deal prices). Use 10^digits — NOT a hardcoded 100000 — so
  // synthetic indices (digits=2) and JPY pairs (digits=3) convert correctly.
  const divisor = Math.pow(10, digits);
  const trendbars = res.trendbar || [];

  const candles: Candle[] = trendbars.map((bar: any) => {
    const lowPrice = Number(bar.low || 0) / divisor;
    const deltaOpen = Number(bar.deltaOpen || 0) / divisor;
    const deltaHigh = Number(bar.deltaHigh || 0) / divisor;
    const deltaClose = Number(bar.deltaClose || 0) / divisor;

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
// account in memory for 10 minutes (symbol definitions rarely change).
const symbolsListCache = new Map<number, { at: number; symbols: any[] }>();
const SYMBOLS_LIST_TTL_MS = 10 * 60 * 1000;

export function clearCtraderCaches(): void {
  accountsCache = null;
  reconcileCache.clear();
  symbolsListCache.clear();
  symbolByIdCache.clear();
}

export async function getCachedSymbolsList(ctidTraderAccountId: number, isDemo: boolean = true): Promise<any[]> {
  const hit = symbolsListCache.get(ctidTraderAccountId);
  if (hit && Date.now() - hit.at < SYMBOLS_LIST_TTL_MS) return hit.symbols;
  const symbols = await getSymbolsList(ctidTraderAccountId, isDemo);
  symbolsListCache.set(ctidTraderAccountId, { at: Date.now(), symbols });
  return symbols;
}

const symbolByIdCache = new Map<string, any>();
const symbolByIdKey = (ctidTraderAccountId: number, isDemo: boolean, symbolId: number) =>
  `${ctidTraderAccountId}:${isDemo ? 1 : 0}:${symbolId}`;

/**
 * Fetch one symbol by id (ProtoOASymbolByIdReq) and cache it. Used when a
 * held position/pending order references a symbol that is not in the loaded
 * symbols list yet, so the UI can show its real name (and lot limits)
 * instead of falling back to the raw id. Returns null on any failure —
 * callers keep showing the `#id` fallback.
 */
export async function getSymbolById(
  ctidTraderAccountId: number,
  symbolId: number,
  isDemo: boolean = true
): Promise<NormalizedCtraderSymbol | null> {
  const id = Number(symbolId);
  if (!Number.isFinite(id) || id <= 0) return null;
  const key = symbolByIdKey(ctidTraderAccountId, isDemo, id);
  const cached = symbolByIdCache.get(key);
  if (cached) return normalizeCtraderSymbol(cached);

  const listHit = symbolsListCache.get(ctidTraderAccountId)?.symbols.find(
    (s: any) => Number(s?.symbolId ?? s?.id) === id
  );
  if (listHit) {
    symbolByIdCache.set(key, listHit);
    return normalizeCtraderSymbol(listHit);
  }

  try {
    const data = await authenticatedRequest(
      ctidTraderAccountId,
      PT.SYMBOL_BY_ID_REQ,
      { ctidTraderAccountId, symbolId: id },
      isDemo,
      { allowEnvironmentFallback: true }
    );
    const raw = Array.isArray(data?.symbol) ? data.symbol[0] : (data?.symbol ?? data);
    if (!raw || typeof raw !== 'object' || Number(raw.symbolId ?? raw.id) !== id) return null;
    symbolByIdCache.set(key, raw);
    const entry = symbolsListCache.get(ctidTraderAccountId);
    if (entry && !entry.symbols.some((s: any) => Number(s?.symbolId ?? s?.id) === id)) {
      entry.symbols = [...entry.symbols, raw];
    }
    return normalizeCtraderSymbol(raw);
  } catch {
    return null;
  }
}

export async function fetchCtraderCandles(
  ctidTraderAccountId: number,
  symbolName: string,
  timeframe: string,
  count: number = 500,
  isDemo: boolean = true,
  maxRetries: number = 3,
  fromTimestamp?: number,
  toTimestamp?: number
): Promise<Candle[]> {
  let lastError: any;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const symbols = await getCachedSymbolsList(ctidTraderAccountId, isDemo);
      const cleanSym = symbolName.toUpperCase().replace('/', '').replace('_', '');
      const match = symbols.find((s: any) => {
        const sName = (s.symbolName || s.name || '').toUpperCase().replace('/', '').replace('_', '');
        return sName === cleanSym || sName.includes(cleanSym);
      });

      const symbolId = match?.symbolId ? Number(match.symbolId) : 1;
      const digits = match?.digits ? Number(match.digits) : (cleanSym.includes('JPY') ? 3 : 5);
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
