import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireUser } from '../_lib/auth.js';
import {
  auditApiKeyCall,
  extractRawKey,
  hashOrderParams,
  JFX_PAT_PATTERN,
  resolveSymbolId,
  suggestSymbols,
  verifyApiKey,
} from '../_lib/apiKeys.js';
import {
  loadUserCtraderAccessToken,
  openCtraderSession,
  parseIsDemo,
  type WsSession,
} from '../_lib/ctraderSession.js';
import {
  countOpensToday,
  evaluateLocks,
  fetchPortfolioRows,
  findPortfoliosForAccount,
  getUserTimezone,
  isRuleActive,
  listPortfolioDetails,
  normalizeLockDoc,
  resolvePortfolioContext,
  unlockMsRemaining,
  type PortfolioContext,
} from '../_lib/tradingLocks.js';

const TOKEN_PATTERN = JFX_PAT_PATTERN;

function getCredentials() {
  return {
    clientId: (process.env.CTRADER_CLIENT_ID || '').trim(),
    clientSecret: (process.env.CTRADER_CLIENT_SECRET || '').trim(),
    supabaseUrl: (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim().replace(/\/$/, ''),
    serviceKey: (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
  };
}

const PT = {
  APPLICATION_AUTH_REQ: 2100,
  ACCOUNT_AUTH_REQ: 2102,
  NEW_ORDER_REQ: 2106,
  CANCEL_ORDER_REQ: 2108,
  AMEND_ORDER_REQ: 2109,
  AMEND_POSITION_SLTP_REQ: 2110,
  CLOSE_POSITION_REQ: 2111,
  ASSET_LIST_REQ: 2112,
  SYMBOLS_LIST_REQ: 2114,
  SYMBOL_BY_ID_REQ: 2116,
  SYMBOLS_FOR_CONVERSION_REQ: 2118,
  TRADER_REQ: 2121,
  TRADER_UPDATE_EVENT: 2123,
  RECONCILE_REQ: 2124,
  EXECUTION_EVENT: 2126,
  SUBSCRIBE_SPOTS_REQ: 2127,
  UNSUBSCRIBE_SPOTS_REQ: 2129,
  SPOT_EVENT: 2131,
  ORDER_ERROR_EVENT: 2132,
  DEAL_LIST_REQ: 2133,
  GET_TRENDBARS_REQ: 2137,
  EXPECTED_MARGIN_REQ: 2139,
  ERROR_RES: 2142,
  CASH_FLOW_HISTORY_LIST_REQ: 2143,
  GET_TICKDATA_REQ: 2145,
  GET_ACCOUNTS_BY_TOKEN_REQ: 2149,
  GET_CTID_PROFILE_BY_TOKEN_REQ: 2151,
  GET_POSITION_UNREALIZED_PNL_REQ: 2187,
  ASSET_CLASS_LIST_REQ: 2153,
  SYMBOL_CATEGORY_REQ: 2160,
  ORDER_LIST_REQ: 2175,
  DEAL_LIST_BY_POSITION_ID_REQ: 2179,
  ORDER_LIST_BY_POSITION_ID_REQ: 2181,
  ORDER_DETAILS_REQ: 2183,
  DEAL_OFFSET_LIST_REQ: 2185,
  MARGIN_CALL_LIST_REQ: 2169,
  GET_DYNAMIC_LEVERAGE_REQ: 2177,
};

// Read-only queries allowed through action='proxy'. Write payloads
// (2106, 2108, 2109, 2110, 2111) must use dedicated actions so server-side
// trading locks, validation, and idempotency cannot be bypassed.
const BROWSER_PROXY_PAYLOAD_TYPES = new Set<number>([
  PT.SYMBOLS_LIST_REQ,
  PT.SYMBOL_BY_ID_REQ,
  PT.SYMBOLS_FOR_CONVERSION_REQ,
  PT.ASSET_LIST_REQ,
  PT.ASSET_CLASS_LIST_REQ,
  PT.SYMBOL_CATEGORY_REQ,
  PT.TRADER_REQ,
  PT.RECONCILE_REQ,
  PT.DEAL_LIST_REQ,
  PT.ORDER_LIST_REQ,
  PT.DEAL_LIST_BY_POSITION_ID_REQ,
  PT.ORDER_LIST_BY_POSITION_ID_REQ,
  PT.ORDER_DETAILS_REQ,
  PT.DEAL_OFFSET_LIST_REQ,
  PT.MARGIN_CALL_LIST_REQ,
  PT.GET_DYNAMIC_LEVERAGE_REQ,
  PT.GET_POSITION_UNREALIZED_PNL_REQ,
  PT.GET_TRENDBARS_REQ,
  PT.GET_TICKDATA_REQ,
  PT.EXPECTED_MARGIN_REQ,
  PT.CASH_FLOW_HISTORY_LIST_REQ,
  PT.GET_CTID_PROFILE_BY_TOKEN_REQ,
]);

const CTRADER_PRICE_SCALE = 100000;
const CTRADER_VOLUME_CENTS_PER_LOT = 10000000;
const CTRADER_VOLUME_CENTS_PER_UNIT = 100;

function toVolumeCents(volume: number, unit?: unknown): number {
  const v = Number(volume);
  if (!Number.isFinite(v) || v <= 0) throw new Error('Invalid volume');
  const norm = typeof unit === 'string' ? unit.trim().toLowerCase() : '';
  if (norm === 'lots' || norm === 'lot') {
    return Math.round(v * CTRADER_VOLUME_CENTS_PER_LOT);
  }
  if (norm === 'units' || norm === 'unit') {
    return Math.round(v * CTRADER_VOLUME_CENTS_PER_UNIT);
  }
  if (v >= 500) {
    return Math.round(v * CTRADER_VOLUME_CENTS_PER_UNIT);
  }
  return Math.round(v * CTRADER_VOLUME_CENTS_PER_LOT);
}

function parseOptionalPrice(raw: unknown, field: string): { present: boolean; value?: number; error?: string } {
  if (raw === undefined || raw === null || raw === '') return { present: false };
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    return { present: true, error: `Invalid ${field}: must be a non-negative finite number` };
  }
  return { present: true, value: n };
}

function moneyDivisorFor(value: unknown): number {
  const d = Number(value);
  return Number.isFinite(d) && d >= 0 && d <= 12 ? Math.pow(10, d) : 100;
}

/* parseIsDemo, hashing, broker-session and token-loader helpers live in
 * api/_lib/ctraderSession.ts and api/_lib/apiKeys.ts (shared). */

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const startTime = Date.now();
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, X-Access-Token, Idempotency-Key');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const { clientId, clientSecret, supabaseUrl, serviceKey } = getCredentials();
  if (!clientId || !clientSecret) {
    res.status(503).json({ error: 'cTrader credentials not configured on server' });
    return;
  }

  const rawKey = extractRawKey(req.headers);

  const body = (typeof req.body === 'object' && req.body !== null) ? req.body : {};
  const action = String(body.action || req.query.action || (req.method === 'GET' ? 'get_positions' : 'open')).toLowerCase();
  const READ_ACTIONS = new Set([
    'get_positions', 'positions',
    'get_accounts', 'accounts',
    'get_portfolios', 'portfolios',
    'check_auth', 'auth_status',
    'account_summary', 'get_trader',
    'snapshot', 'live_snapshot',
  ]);
  const isReadAction = READ_ACTIONS.has(action) || req.method === 'GET';
  const isBrowserProxy = action === 'proxy' || action === 'stream_spots';
  // Balance/equity is broker-account data — gated behind its own scope so a
  // journal-reading key never sees account levels by accident.
  const requiredScope = (!isReadAction && !isBrowserProxy)
    ? 'trades:write'
    : (action === 'account_summary' || action === 'get_trader') ? 'account:read' : 'trades:read';

  let accessToken = '';
  let authenticatedUserId: string | null = null;
  let keyId: string | null = null;
  let isBrowserSession = false;
  let defaultAccountId: number | null = null;
  let defaultIsDemo = true;

  if (action === 'logout') {
    res.setHeader('Set-Cookie', 'jfx_ctrader_refresh=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax');
    const auth = await requireUser(req.headers);
    if (auth.ok && auth.userId && supabaseUrl && serviceKey) {
      try {
        await fetch(`${supabaseUrl}/rest/v1/user_ctrader_tokens?user_id=eq.${encodeURIComponent(auth.userId)}`, {
          method: 'DELETE',
          headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
        });
        await fetch(`${supabaseUrl}/rest/v1/service_config?key=eq.ctrader_refresh_${encodeURIComponent(auth.userId)}`, {
          method: 'DELETE',
          headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
        });
      } catch (err) {
        console.error('[cTrader] logout DB cleanup failed:', err);
      }
    }
    res.status(200).json({ ok: true });
    return;
  }

  // ---------------------------------------------------------------------------
  // AUTHENTICATION STRATEGY:
  // 1. Verified Supabase session -> user's server-stored cTrader credential
  // 2. JFX Personal API Key (X-API-Key: jfx_pat_...) -> user's server-stored credential
  // 3. Direct cTrader Access Token (Authorization: Bearer <raw_token>) -> BACKWARD COMPAT
  // ---------------------------------------------------------------------------
  try {
  const sessionAuth = TOKEN_PATTERN.test(rawKey) ? null : await requireUser(req.headers);
  if (sessionAuth?.ok && sessionAuth.userId) {
    if (!supabaseUrl || !serviceKey) {
      res.status(503).json({ error: 'Database service not configured' });
      return;
    }
    const connected = await loadUserCtraderAccessToken({
      supabaseUrl, serviceKey, clientId, clientSecret, userId: sessionAuth.userId,
    });
    if (!connected) {
      res.status(400).json({
        error: 'ctrader_not_connected',
        message: 'Connect cTrader before requesting account data.',
      });
      return;
    }
    accessToken = connected.accessToken;
    defaultAccountId = connected.defaultAccountId;
    defaultIsDemo = connected.defaultIsDemo;
    authenticatedUserId = sessionAuth.userId;
    isBrowserSession = true;
  } else if (TOKEN_PATTERN.test(rawKey)) {
    // JFX Personal API Key — shared verifier (expiry + revocation + scope
    // + rate limit + last_used touch). See api/_lib/apiKeys.ts.
    const verified = await verifyApiKey({
      supabaseUrl,
      serviceKey,
      rawKey,
      requiredScope,
    });
    if (!verified.ok) {
      const fail = verified as { status: number; error: string; need?: string; have?: string[]; hint?: string };
      if (fail.status === 429) res.setHeader('Retry-After', '60');
      const payload: Record<string, unknown> = { error: fail.error };
      if (fail.need) payload.need = fail.need;
      if (fail.have) payload.have = fail.have;
      if (fail.error === 'insufficient_scope' && fail.hint) payload.hint = fail.hint;
      if (fail.error === 'rate_limiter_unavailable') {
        payload.message = 'Rate-limiter check failed on the server. Try again shortly.';
      }
      if (fail.error === 'rate_limited') payload.retry_after = 60;
      res.status(fail.status).json(payload);
      return;
    }

    authenticatedUserId = verified.identity.userId;
    keyId = verified.identity.keyId;

    // Resolve the user's token via the cached/lease-guarded loader. A global
    // service token is never used for a different user's account.
    const connected = await loadUserCtraderAccessToken({
      supabaseUrl, serviceKey, clientId, clientSecret, userId: authenticatedUserId,
    });
    if (!connected) {
      res.status(400).json({
        error: 'ctrader_not_connected',
        message: 'Your JFX API key is valid, but your cTrader account has not been connected yet. Please connect cTrader once on the Connect & Import page in the web app.',
      });
      return;
    }
    accessToken = connected.accessToken;
    defaultAccountId = connected.defaultAccountId;
    defaultIsDemo = connected.defaultIsDemo;
  } else if (rawKey) {
    if (!isReadAction) {
      res.status(401).json({
        error: 'user_session_required',
        message: 'A signed-in user session or JFX API key is required for trading and proxy actions.',
      });
      return;
    }
    // Direct cTrader access token (read-only backward compatibility)
    accessToken = rawKey;
  } else {
    res.status(401).json({ error: 'Missing X-API-Key or Authorization header' });
    return;
  }
  } catch (e: any) {
    console.error('[trade] auth error', e);
    if (!res.headersSent && e?.message === 'ctrader_refresh_in_progress') {
      res.setHeader('Retry-After', '1');
      res.status(503).json({ error: 'ctrader_refresh_in_progress', message: 'cTrader is refreshing this account. Retry in a moment.' });
      return;
    }
    if (!res.headersSent) res.status(500).json({ error: 'auth_failed', message: e?.message || String(e) });
    return;
  }

  // NB: parseIsDemo handles string "false" correctly (Boolean("false") === true bug fix).
  // explicitAccountId tracks whether the caller named an account — used for
  // unknown-account 400s with suggestions instead of bare broker 500s.
  const explicitAccountId =
    Number(body.ctidTraderAccountId || req.query.ctidTraderAccountId) || null;
  let accountId = explicitAccountId || defaultAccountId || null;
  const isDemo = parseIsDemo(body.isDemo !== undefined ? body.isDemo : req.query.isDemo, defaultIsDemo);
  const host = isDemo ? 'demo.ctraderapi.com' : 'live.ctraderapi.com';

  let session: WsSession | null = null;

  const auditLog = async (status: number) => {
    auditApiKeyCall({
      supabaseUrl,
      serviceKey,
      keyId,
      userId: authenticatedUserId,
      method: req.method || 'POST',
      path: '/api/ctrader/trade',
      status,
      durationMs: Date.now() - startTime,
      userAgent: String(req.headers['user-agent'] || 'AI Agent'),
    });
  };

  // Agent provenance: the app's deal-import reads these rows (RLS: select
  // own) and tags matching journal trades with the 'Agent' tag so the journal
  // renders the robot badge. Fire-and-forget — never blocks the response.
  const recordAgentMark = (row: {
    action: 'open' | 'close' | 'close_all';
    positionId?: number | string | null;
    orderId?: number | string | null;
    symbol?: string | null;
    volumeCents?: number | null;
  }) => {
    // Only stamp agent provenance for API-key calls (manual app/web trades must not get the robot badge).
    if (!keyId || !authenticatedUserId || !supabaseUrl || !serviceKey) return;
    void fetch(`${supabaseUrl}/rest/v1/agent_trade_marks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': serviceKey,
        'Authorization': `Bearer ${serviceKey}`,
      },
      body: JSON.stringify({
        user_id: authenticatedUserId,
        action: row.action,
        ...(row.positionId !== undefined && row.positionId !== null ? { position_id: String(row.positionId) } : {}),
        ...(row.orderId !== undefined && row.orderId !== null ? { order_id: String(row.orderId) } : {}),
        ...(row.symbol ? { symbol: String(row.symbol).toUpperCase() } : {}),
        ...(row.volumeCents !== undefined && row.volumeCents !== null ? { volume_cents: Math.round(Number(row.volumeCents)) } : {}),
      }),
    }).catch(() => {});
  };

  /**
   * Order idempotency (agent opens): a retried request with the same
   * Idempotency-Key + identical order params replays the stored result
   * instead of opening a second position. Same key + different params is
   * a 409. The store is fail-open when the migration hasn't landed.
   */
  const readIdempotencyKey = (): string =>
    String(
      (req.headers['idempotency-key'] as string) ||
        (req.headers['Idempotency-Key'] as string) ||
        (body as any).idempotencyKey ||
        (body as any).idempotency_key ||
        '',
    ).trim().slice(0, 128);

  const lookupIdempotency = async (idemKey: string): Promise<any | null> => {
    try {
      const r = await fetch(
        `${supabaseUrl}/rest/v1/api_order_idempotency?key=eq.${encodeURIComponent(idemKey)}&select=key,user_id,account_id,params_hash,status,result`,
        { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } },
      );
      if (!r.ok) return null;
      const rows = await r.json().catch(() => []);
      return Array.isArray(rows) ? rows[0] || null : null;
    } catch {
      return null;
    }
  };

  const storeIdempotency = async (row: {
    key: string;
    user_id: string;
    account_id: number;
    params_hash: string;
    status: string;
    result: unknown;
  }): Promise<void> => {
    try {
      await fetch(`${supabaseUrl}/rest/v1/api_order_idempotency`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          Prefer: 'resolution=merge-duplicates',
        },
        body: JSON.stringify(row),
      });
    } catch (e: any) {
      console.warn('[trade] idempotency store failed (fail-open):', e?.message);
    }
  };

  /**
   * Broker account ids visible to this credential on one host. Opens a bare
   * (account-less) session, lists, closes. Throws on broker failure.
   */
  const listBrokerAccounts = async (listHost: string): Promise<Array<Record<string, any>>> => {
    const bare = await openCtraderSession(listHost, clientId, clientSecret, 0, accessToken);
    try {
      const accListRes = await bare.send(PT.GET_ACCOUNTS_BY_TOKEN_REQ, { accessToken });
      return ((accListRes.ctidTraderAccount || []) as Array<Record<string, any>>)
        .filter((a) => Number.isFinite(Number(a?.ctidTraderAccountId)) && Number(a?.ctidTraderAccountId) > 0);
    } finally {
      bare.close();
    }
  };

  /**
   * Agent-facing warnings derived from portfolio context.Lets callers tell
   * "no rules apply" apart from "this account isn't protected / couldn't
   * be checked".
   */
  const contextWarnings = (ctx: PortfolioContext): string[] => {
    const warnings: string[] = [];
    if (!authenticatedUserId) return warnings;
    if (!ctx.portfolioId) warnings.push('account_not_linked_to_portfolio');
    if (ctx.locksUnchecked) warnings.push('locks_unchecked');
    if (ctx.portfolioIds.length > 1) warnings.push('multiple_portfolios_linked');
    return warnings;
  };

  const portfolioFields = (ctx: PortfolioContext) => ({
    portfolioId: ctx.portfolioId,
    portfolioName: ctx.portfolioName,
    ...(ctx.portfolioIds.length > 1 ? { portfolioIds: ctx.portfolioIds } : {}),
  });

  try {
    // If accountId is not provided, try to find a linked portfolio account first
    if (!accountId && authenticatedUserId && supabaseUrl && serviceKey) {
      try {
        const portRows = await fetchPortfolioRows({ supabaseUrl, serviceKey }, authenticatedUserId);
        for (const p of portRows || []) {
          if (p.is_archived) continue;
          const found = (p.accounts || []).find((a: any) => a.provider === 'ctrader' && a.externalAccountId);
          if (found && Number(found.externalAccountId)) {
            accountId = Number(found.externalAccountId);
            break;
          }
        }
      } catch {}
    }

    // If accountId is still not provided, query cTrader for the user's accounts
    if (!accountId) {
      session = await openCtraderSession(host, clientId, clientSecret, 0, accessToken);
      const accListRes = await session.send(PT.GET_ACCOUNTS_BY_TOKEN_REQ, { accessToken });
      const accounts = accListRes.ctidTraderAccount || [];
      // Live requests must fail with an actionable error when no live account
      // was ever connected — cTrader's bare "Cannot route request" helps nobody.
      const hasLiveAccount = accounts.some((a: any) => a.isLive === true);
      if (!isDemo && !hasLiveAccount) {
        session.close();
        await auditLog(400);
        res.status(400).json({
          error: 'no_live_account_connected',
          message: 'This request used isDemo:false, but this user has no live cTrader account connected. Connect a live account on the Connect cTrader page (Connect & Import) and try again.',
        });
        return;
      }
      if (accounts.length === 0) {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: 'No cTrader accounts found for this user' });
        return;
      }
      // Host parity matters: an account on the other host answers every
      // request with "Cannot route request". Filter to matching side first.
      const matching = accounts.filter((a: any) => (isDemo ? a.isLive !== true : a.isLive === true));
      const chosen = (matching.length > 0 ? matching : accounts)[0];
      accountId = Number(chosen.ctidTraderAccountId);
      session.close();
    }

    // -------------------------------------------------------------------------
    // 0a. GET PORTFOLIOS — discovery for agents (no broker session needed).
    // -------------------------------------------------------------------------
    if (action === 'get_portfolios' || action === 'portfolios') {
      if (!authenticatedUserId || !supabaseUrl || !serviceKey) {
        await auditLog(400);
        res.status(400).json({
          error: 'user_context_required',
          message: 'Portfolio listing needs a JFX API key or app session, not a raw broker token.',
        });
        return;
      }
      const details = await listPortfolioDetails({ supabaseUrl, serviceKey }, authenticatedUserId);
      await auditLog(200);
      res.status(200).json({ ok: true, portfolios: details });
      return;
    }

    // -------------------------------------------------------------------------
    // 0b. GET ACCOUNTS — real broker inventory across demo+live with bindings.
    // -------------------------------------------------------------------------
    if (action === 'get_accounts' || action === 'accounts') {
      const deps = authenticatedUserId && supabaseUrl && serviceKey
        ? { supabaseUrl, serviceKey }
        : null;
      const envs = [
        { envIsDemo: true, envHost: 'demo.ctraderapi.com' },
        { envIsDemo: false, envHost: 'live.ctraderapi.com' },
      ];
      const accounts: Array<Record<string, unknown>> = [];
      const hostErrors: string[] = [];
      for (const env of envs) {
        try {
          const rows = await listBrokerAccounts(env.envHost);
          for (const row of rows) {
            const id = Number(row.ctidTraderAccountId);
            let portfolioId: string | null = null;
            let portfolioName: string | null = null;
            let portfolioIds: string[] = [];
            if (deps && authenticatedUserId) {
              const bindings = await findPortfoliosForAccount(deps, authenticatedUserId, id);
              portfolioIds = bindings.map((b) => b.id);
              portfolioId = bindings[0]?.id ?? null;
              portfolioName = bindings[0]?.name ?? null;
            }
            accounts.push({
              ctidTraderAccountId: id,
              isDemo: env.envIsDemo,
              isDefault: id === defaultAccountId && env.envIsDemo === defaultIsDemo,
              ...(row.depositAssetId !== undefined && row.depositAssetId !== null ? { depositAssetId: Number(row.depositAssetId) } : {}),
              ...(row.currency ? { currency: String(row.currency) } : {}),
              ...(row.brokerTitleShort || row.brokerName ? { broker: String(row.brokerTitleShort || row.brokerName) } : {}),
              ...(row.traderLogin !== undefined && row.traderLogin !== null ? { traderLogin: Number(row.traderLogin) } : {}),
              portfolioId,
              portfolioName,
              ...(portfolioIds.length > 1 ? { portfolioIds } : {}),
            });
          }
        } catch (e: any) {
          hostErrors.push(`${env.envHost}: ${e?.message || String(e)}`);
        }
      }
      // Default first, then demo before live, then id — deterministic order.
      accounts.sort((a, b) => {
        if (!!a.isDefault !== !!b.isDefault) return a.isDefault ? -1 : 1;
        if (!!a.isDemo !== !!b.isDemo) return a.isDemo ? -1 : 1;
        return Number(a.ctidTraderAccountId) - Number(b.ctidTraderAccountId);
      });
      if (accounts.length === 0) {
        await auditLog(hostErrors.length > 0 ? 500 : 400);
        res.status(hostErrors.length > 0 ? 500 : 400).json({
          error: hostErrors.length > 0 ? 'Trading request failed' : 'No cTrader accounts found for this user',
          ...(hostErrors.length > 0 ? { details: hostErrors } : {}),
        });
        return;
      }
      await auditLog(200);
      res.status(200).json({
        ok: true,
        defaultAccountId,
        defaultIsDemo,
        accounts,
        ...(hostErrors.length > 0 ? { warnings: hostErrors.map((h) => `host_unreachable:${h}`) } : {}),
      });
      return;
    }

    try {
      session = await openCtraderSession(host, clientId, clientSecret, accountId, accessToken);
    } catch (e: any) {
      // Named-but-unknown account: 400 with suggestions instead of a bare
      // broker 500 so agents can self-correct (or flip isDemo).
      if (explicitAccountId) {
        try {
          const [demoRows, liveRows] = await Promise.all([
            listBrokerAccounts('demo.ctraderapi.com').catch((): Array<Record<string, any>> => []),
            listBrokerAccounts('live.ctraderapi.com').catch((): Array<Record<string, any>> => []),
          ]);
          const demoIds = demoRows.map((a) => Number(a.ctidTraderAccountId));
          const liveIds = liveRows.map((a) => Number(a.ctidTraderAccountId));
          const known = [...demoIds, ...liveIds];
          if (!known.includes(accountId!)) {
            const onOtherHost = (isDemo ? liveIds : demoIds).includes(accountId!);
            await auditLog(400);
            res.status(400).json({
              error: 'unknown_account',
              message: onOtherHost
                ? `Account ${accountId} exists on the ${isDemo ? 'live' : 'demo'} host — retry with isDemo: ${!isDemo}.`
                : `Account ${accountId} is not visible to this credential.`,
              ...(known.length > 0 ? { suggestions: [...new Set(known)] } : {}),
            });
            return;
          }
        } catch {
          // Inventory failed — fall through to the original broker error.
        }
      }
      throw e;
    }

    // -------------------------------------------------------------------------
    // ACCOUNT SUMMARY — live balance / equity / margin (scope: account:read).
    // -------------------------------------------------------------------------
    if (action === 'account_summary' || action === 'get_trader') {
      const traderRes = await session.send(PT.TRADER_REQ, { ctidTraderAccountId: accountId });
      const trader = traderRes?.trader || traderRes || {};
      const moneyDigits = Number.isFinite(Number(trader.moneyDigits)) ? Number(trader.moneyDigits) : 2;
      const moneyDivisor = moneyDivisorFor(moneyDigits);
      const toUnits = (v: unknown): number | null => {
        if (v === undefined || v === null || v === '') return null;
        const n = Number(v);
        return !Number.isFinite(n) ? null : n / moneyDivisor;
      };
      session.close();
      await auditLog(200);
      res.status(200).json({
        ok: true,
        accountId,
        isDemo,
        balance: toUnits(trader.balance),
        equity: toUnits(trader.equity),
        margin: toUnits(trader.margin),
        moneyDigits,
        leverageInCents: trader.leverageInCents !== undefined && trader.leverageInCents !== null ? Number(trader.leverageInCents) : null,
        depositAssetId: trader.depositAssetId !== undefined && trader.depositAssetId !== null ? Number(trader.depositAssetId) : null,
        swapFree: trader.swapFree === true,
        traderLogin: trader.traderLogin !== undefined && trader.traderLogin !== null ? Number(trader.traderLogin) : null,
        broker: trader.brokerName || trader.brokerTitleShort || null,
      });
      return;
    }

    // -------------------------------------------------------------------------
    // LIVE SNAPSHOT — trader + reconcile + unrealized PnL over ONE session.
    // Mirrors the production Rust handler so local dev has the same single
    // round-trip live refresh.
    // -------------------------------------------------------------------------
    if (action === 'snapshot' || action === 'live_snapshot') {
      const account = { ctidTraderAccountId: accountId };
      const [traderRes, reconcileRes, pnlRes] = await Promise.allSettled([
        session.send(PT.TRADER_REQ, account),
        session.send(PT.RECONCILE_REQ, account),
        session.send(PT.GET_POSITION_UNREALIZED_PNL_REQ, account),
      ]);
      // Reconcile is the load-bearing payload; trader and PnL are best-effort
      // (same tolerance as the client's Promise.all wrappers).
      if (reconcileRes.status === 'rejected') throw reconcileRes.reason;
      const reconcile = reconcileRes.value || {};
      const traderRaw = traderRes.status === 'fulfilled' ? traderRes.value : null;
      const trader = traderRaw ? (traderRaw.trader ?? traderRaw) : null;
      const pnl = pnlRes.status === 'fulfilled' ? pnlRes.value : { positionUnrealizedPnL: [] };
      const rawDigits = trader?.moneyDigits;
      const moneyDigits = rawDigits !== undefined && rawDigits !== null
        && Number.isFinite(Number(rawDigits))
        && Number(rawDigits) >= 0 && Number(rawDigits) <= 12
        ? Number(rawDigits)
        : 2;
      session.close();
      await auditLog(200);
      res.status(200).json({
        ok: true,
        accountId,
        isDemo,
        moneyDigits,
        trader,
        reconcile,
        positionUnrealizedPnL: pnl,
      });
      return;
    }

    // -------------------------------------------------------------------------
    // READ-ONLY PROXY — browser/mobile queries (writes blocked here).
    // -------------------------------------------------------------------------
    if (action === 'proxy') {
      if (!isBrowserSession) {
        session.close();
        await auditLog(403);
        res.status(403).json({ error: 'A signed-in web session is required for proxy requests.' });
        return;
      }
      const payloadType = Number(body.payloadType);
      if (!Number.isSafeInteger(payloadType) || !BROWSER_PROXY_PAYLOAD_TYPES.has(payloadType)) {
        session.close();
        await auditLog(403);
        res.status(403).json({ error: `Payload type ${body.payloadType} is not allowed via proxy. Use dedicated trading actions for mutations.` });
        return;
      }
      const reqPayload = (body.payload && typeof body.payload === 'object') ? { ...body.payload } : {};
      if (payloadType !== PT.GET_CTID_PROFILE_BY_TOKEN_REQ) {
        reqPayload.ctidTraderAccountId = accountId;
      }
      const result = await session.send(payloadType, reqPayload);
      session.close();
      await auditLog(200);
      res.status(200).json({ ok: true, accountId, isDemo, result });
      return;
    }

    // -------------------------------------------------------------------------
    // STREAM SPOTS — SSE bridge for browser/mobile live ticks & events.
    // -------------------------------------------------------------------------
    if (action === 'stream_spots') {
      if (!isBrowserSession) {
        session.close();
        await auditLog(403);
        res.status(403).json({ error: 'A signed-in web session is required for spot streaming.' });
        return;
      }
      const rawIds = Array.isArray(body.payload?.symbolIds) ? body.payload.symbolIds : [];
      const symbolIds: number[] = [];
      for (const item of rawIds) {
        const n = Number(item);
        if (Number.isSafeInteger(n) && n > 0 && !symbolIds.includes(n)) {
          symbolIds.push(n);
        }
        if (symbolIds.length >= 50) break;
      }
      if (symbolIds.length === 0) {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: 'At least one valid symbol id is required.' });
        return;
      }

      // Subscribe to the session's event stream BEFORE sending
      // SUBSCRIBE_SPOTS_REQ: the broker starts pushing SPOT_EVENT frames as
      // soon as it processes the subscribe, and attaching the listener
      // afterwards dropped the first ticks. Frames that arrive before the SSE
      // headers are ready are buffered and flushed right after `ready`.
      const backlog: Array<{ event: string; data: unknown }> = [];
      let writeEvent: ((event: string, data: unknown) => void) | null = null;
      const activeSession = session;
      session = null; // Ownership transferred to SSE close handler.
      const detach = activeSession.onEvent((payloadType: number, payload: Record<string, any>) => {
        let event = '';
        if (payloadType === PT.SPOT_EVENT) {
          const sid = Number(payload?.symbolId);
          if (!symbolIds.includes(sid)) return;
          event = 'spot';
        } else if (payloadType === PT.EXECUTION_EVENT) {
          event = 'execution';
        } else if (payloadType === PT.ORDER_ERROR_EVENT) {
          event = 'order_error';
        } else if (payloadType === PT.TRADER_UPDATE_EVENT) {
          event = 'trader_update';
        } else if (payloadType === PT.ERROR_RES) {
          event = 'error';
        } else {
          return;
        }
        if (writeEvent) writeEvent(event, payload);
        else if (backlog.length < 256) backlog.push({ event, data: payload });
      });

      try {
        await activeSession.send(PT.SUBSCRIBE_SPOTS_REQ, {
          ctidTraderAccountId: accountId,
          symbolId: symbolIds,
        });
      } catch (e) {
        detach();
        activeSession.close();
        throw e;
      }

      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      if (typeof (res as any).flushHeaders === 'function') (res as any).flushHeaders();

      writeEvent = (event: string, data: unknown) => {
        if ((res as any).writableEnded) return;
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      writeEvent('ready', { accountId, isDemo, symbolIds });
      for (const item of backlog.splice(0)) writeEvent(item.event, item.data);

      const keepalive = setInterval(() => {
        writeEvent!('keepalive', {});
      }, 10_000);

      await new Promise<void>((resolve) => {
        const cleanup = () => {
          clearInterval(keepalive);
          detach();
          activeSession.close();
          resolve();
        };
        req.on('close', cleanup);
        req.on('error', cleanup);
      });
      await auditLog(200);
      return;
    }

    // -------------------------------------------------------------------------
    // 1. GET POSITIONS & PENDING ORDERS
    // -------------------------------------------------------------------------
    if (isReadAction) {
      const portfolioCtx = authenticatedUserId && supabaseUrl && serviceKey
        ? await resolvePortfolioContext({ supabaseUrl, serviceKey }, authenticatedUserId, accountId!)
        : null;
      const reconcile = await session.send(PT.RECONCILE_REQ, { ctidTraderAccountId: accountId });
      const rawPositions = reconcile.position || [];
      const rawOrders = reconcile.order || [];

      // RECONCILE often omits tradeData.symbolName — resolve every touched
      // symbolId to its broker-facing name + price digits from the symbols
      // list (agents used to see raw ids like symbol:"4").
      const symbolIds = new Set<number>();
      for (const pos of rawPositions) {
        const sid = Number(pos?.tradeData?.symbolId || pos?.symbolId);
        if (Number.isSafeInteger(sid) && sid > 0) symbolIds.add(sid);
      }
      for (const ord of rawOrders) {
        const sid = Number(ord?.symbolId);
        if (Number.isSafeInteger(sid) && sid > 0) symbolIds.add(sid);
      }
      let symbolNames: Record<string, string> = {};
      let symbolDigits: Record<string, number> = {};
      if (symbolIds.size > 0) {
        try {
          const symbolsRes = await session.send(PT.SYMBOLS_LIST_REQ, { ctidTraderAccountId: accountId });
          for (const s of symbolsRes.symbol || []) {
            const id = Number((s as any).symbolId);
            if (id > 0) {
              symbolNames[id] = String((s as any).symbolName || (s as any).name || id);
              symbolDigits[id] = Number.isFinite(Number((s as any).digits))
                ? Number((s as any).digits)
                : /JPY/i.test(symbolNames[id]) ? 3 : 5;
            }
          }
        } catch (e: any) {
          console.warn('[trade] symbols list failed (positions keep raw ids):', e?.message);
        }
      }
      const digitsFor = (sid: number): number =>
        symbolDigits[String(sid)] ?? (/JPY/.test(String(symbolNames[String(sid)])) ? 3 : 5);

      // Live P/L: subscribe to spots for the touched symbols, collect one
      // mid sample per symbol inside a bounded window.
      const mids: Record<string, number> = {};
      if (symbolIds.size > 0) {
        try {
          const spotListener = session.onEvent((payloadType: number, payload: Record<string, any>) => {
            if (payloadType !== PT.SPOT_EVENT) return;
            const sid = Number(payload.symbolId);
            const bid = Number(payload.bid);
            const ask = Number(payload.ask);
            if (!(Number.isSafeInteger(sid) && sid > 0)) return;
            const bidVal = Number.isFinite(bid) && bid > 0 ? bid : null;
            const askVal = Number.isFinite(ask) && ask > 0 ? ask : null;
            if (bidVal === null && askVal === null) return;
            const mid = (bidVal !== null && askVal !== null) ? (bidVal + askVal) / 2 : (bidVal ?? askVal);
            mids[String(sid)] = mid! / CTRADER_PRICE_SCALE;
          });
          await session.send(PT.SUBSCRIBE_SPOTS_REQ, {
            ctidTraderAccountId: accountId,
            symbolId: [...symbolIds],
          });
          await new Promise((r) => setTimeout(r, 1500));
          spotListener();
        } catch (e: any) {
          console.warn('[trade] spot subscription failed (positions keep broker prices):', e?.message);
        }
      }
      const profitCurrencyFor = (name: string): string | null => {
        const clean = String(name || '').replace(/[^A-Z]/gi, '').toUpperCase();
        return /^[A-Z]{6}$/.test(clean) ? clean.slice(3, 6) : null;
      };

      const positions = rawPositions.map((pos: any) => {
        const tradeData = pos.tradeData || pos;
        const symbolId = Number(tradeData.symbolId);
        const digits = digitsFor(symbolId);
        const name = symbolNames[String(symbolId)] || tradeData.symbolName || tradeData.symbol || String(symbolId || '');
        const openPrice = Number(pos.price ?? tradeData.openPrice ?? 0);
        const liveMid = mids[String(symbolId)];
        // Broker profit arrives in deposit-asset units scaled by moneyDigits;
        // when RECONCILE omits it, fall back to a clearly-labelled estimate.
        const posMoneyDivisor = moneyDivisorFor(pos.moneyDigits);
        const hasBrokerProfit = pos.profit !== undefined && pos.profit !== null && pos.profit !== '' && Number.isFinite(Number(pos.profit));
        let profit: number | null = hasBrokerProfit ? Number(pos.profit) / posMoneyDivisor : null;
        let profitEstimated = false;
        let profitCurrency: string | null = null;
        if (profit === null && liveMid !== undefined && openPrice > 0) {
          const volumeLots = Number(tradeData.volume ?? 0) / 10000000;
          const quoteCcy = profitCurrencyFor(name);
          if (volumeLots > 0 && quoteCcy) {
            const delta = (tradeData.tradeSide === 1 ? liveMid - openPrice : openPrice - liveMid);
            profit = Math.round(delta * volumeLots * 100000 * 100) / 100;
            profitEstimated = true;
            profitCurrency = quoteCcy;
          }
        }
        return {
          positionId: Number(pos.positionId),
          symbol: name,
          symbolId,
          volumeLots: Number(tradeData.volume ?? 0) / 10000000,
          tradeSide: tradeData.tradeSide === 1 ? 'buy' : 'sell',
          openPrice,
          currentPrice: liveMid !== undefined ? Number(liveMid.toFixed(digits)) : Number(pos.currentPrice ?? 0),
          profit,
          profitEstimated,
          profitCurrency,
          stopLoss: pos.stopLoss ? Number(pos.stopLoss) : null,
          takeProfit: pos.takeProfit ? Number(pos.takeProfit) : null,
          openTimestamp: new Date(Number(tradeData.openTimestamp ?? Date.now())).toISOString(),
        };
      });

      const orders = rawOrders.map((ord: any) => {
        const symbolId = Number(ord.symbolId);
        const name = symbolNames[String(symbolId)] || ord.symbolName || ord.symbol || String(symbolId || '');
        return {
          orderId: Number(ord.orderId),
          symbol: name,
          symbolId,
          volumeLots: Number(ord.volume ?? 0) / 10000000,
          tradeSide: ord.tradeSide === 1 ? 'buy' : 'sell',
          orderType: ord.orderType === 1 ? 'market' : ord.orderType === 2 ? 'limit' : ord.orderType === 3 ? 'stop' : 'stop_limit',
          limitPrice: ord.limitPrice ? Number(ord.limitPrice) : null,
          stopPrice: ord.stopPrice ? Number(ord.stopPrice) : null,
          stopLoss: ord.stopLoss ? Number(ord.stopLoss) : null,
          takeProfit: ord.takeProfit ? Number(ord.takeProfit) : null,
        };
      });

      session.close();
      await auditLog(200);
      res.status(200).json({
        ok: true,
        accountId,
        isDemo,
        ...(portfolioCtx ? { ...portfolioFields(portfolioCtx) } : {}),
        ...((portfolioCtx && contextWarnings(portfolioCtx).length > 0)
          ? { warnings: contextWarnings(portfolioCtx) }
          : {}),
        symbolNames,
        positions,
        orders,
      });
      return;
    }

    // -------------------------------------------------------------------------
    // 2. OPEN NEW ORDER (aliases: buy/sell also accepted for agent ergonomics)
    // -------------------------------------------------------------------------
    if (action === 'open' || action === 'new_order' || action === 'order' || action === 'buy' || action === 'sell') {
      // If action itself is buy/sell and no side specified, infer side from action
      if ((action === 'buy' || action === 'sell') && !body.side && !body.tradeSide) {
        (body as any).side = action;
      }
      // Alias common field names agents use
      const rawSymbol = body.symbol || body.pair || body.instrument || body.ticker;
      let symbolId = Number(body.symbolId);

      if (body.symbolId !== undefined && body.symbolId !== null && body.symbolId !== '') {
        if (!Number.isSafeInteger(symbolId) || symbolId <= 0) {
          session.close();
          await auditLog(400);
          res.status(400).json({ error: 'Invalid symbolId: must be a positive integer' });
          return;
        }
      }

      if (!symbolId && rawSymbol) {
        const symbolsRes = await session.send(PT.SYMBOLS_LIST_REQ, { ctidTraderAccountId: accountId });
        // Exact broker listing wins over fuzzy matches (EURUSD must not
        // resolve to EURUSDm when EURUSD exists). See api/_lib/apiKeys.ts.
        const resolved = resolveSymbolId(symbolsRes.symbol || [], rawSymbol);
        if (resolved) {
          symbolId = resolved.symbolId;
        } else {
          const suggestions = suggestSymbols(symbolsRes.symbol || [], rawSymbol);
          session.close();
          await auditLog(400);
          res.status(400).json({
            error: `Symbol '${rawSymbol}' not found on account ${accountId}`,
            ...(suggestions.length > 0 ? { suggestions } : {}),
          });
          return;
        }
      }

      if (!Number.isSafeInteger(symbolId) || symbolId <= 0) {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: 'Missing symbol or symbolId' });
        return;
      }

      const rawVolume = body.volume !== undefined ? body.volume : body.volumeLots;
      if (rawVolume === undefined || rawVolume === null || rawVolume === '') {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: 'Missing volume' });
        return;
      }
      let volumeCents: number;
      try {
        volumeCents = toVolumeCents(Number(rawVolume), body.volumeUnit);
      } catch {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: 'Invalid volume' });
        return;
      }
      const volumeLotsForLocks = volumeCents / CTRADER_VOLUME_CENTS_PER_LOT;

      const rawSide = String(body.side || body.tradeSide || 'buy').toLowerCase();
      const tradeSide = rawSide === 'sell' ? 2 : 1;
      const rawType = String(body.orderType || 'market').toLowerCase();
      let orderType = 1;
      if (rawType === 'limit') orderType = 2;
      else if (rawType === 'stop') orderType = 3;
      else if (rawType === 'stop_limit') orderType = 4;

      const limitParsed = parseOptionalPrice(body.limitPrice, 'limitPrice');
      const stopParsed = parseOptionalPrice(body.stopPrice, 'stopPrice');
      const slParsed = parseOptionalPrice(body.stopLoss, 'stopLoss');
      const tpParsed = parseOptionalPrice(body.takeProfit, 'takeProfit');
      const priceError = limitParsed.error || stopParsed.error || slParsed.error || tpParsed.error;
      if (priceError) {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: priceError });
        return;
      }

      // Idempotency: retries with the same key + identical params replay the
      // stored result instead of opening a second position. API-key callers
      // MUST send Idempotency-Key (header or body); app sessions may omit it.
      const paramsHash = hashOrderParams({
        accountId: accountId!,
        symbolId,
        side: rawSide,
        orderType,
        volumeCents,
        limitPrice: limitParsed.present ? limitParsed.value! : null,
        stopPrice: stopParsed.present ? stopParsed.value! : null,
        stopLoss: slParsed.present ? slParsed.value! : null,
        takeProfit: tpParsed.present ? tpParsed.value! : null,
      });
      const idemKey = readIdempotencyKey();
      if (keyId) {
        if (!idemKey) {
          session.close();
          await auditLog(400);
          res.status(400).json({
            error: 'idempotency_key_required',
            message: 'Send a unique Idempotency-Key header (or idempotencyKey body field) with every open order so network retries cannot double-open positions. Reuse the same key only when retrying the identical order.',
          });
          return;
        }
        const prior = authenticatedUserId ? await lookupIdempotency(idemKey) : null;
        if (prior) {
          if (String(prior.user_id) !== String(authenticatedUserId)) {
            session.close();
            await auditLog(409);
            res.status(409).json({
              error: 'idempotency_conflict',
              message: 'This Idempotency-Key is already in use. Generate a fresh key for new orders.',
            });
            return;
          }
          if (prior.params_hash === paramsHash && prior.status === 'completed') {
            session.close();
            await auditLog(200);
            res.status(200).json({ ...(prior.result as object), deduplicated: true });
            return;
          }
          session.close();
          await auditLog(409);
          res.status(409).json({
            error: 'idempotency_conflict',
            message: 'This Idempotency-Key was already used for a different order. Generate a fresh key for new orders.',
          });
          return;
        }
      }

      // Trading locks: portfolio hard limits bind every new-risk order path
      // (agents, PATs, apps). Closes/modifies are never gated. Unlinked
      // accounts warn-but-allow; unreachable lock rows warn-but-allow;
      // skipped entirely for raw-token calls (no user).
      let portfolioCtx: PortfolioContext | null = null;
      if (authenticatedUserId && supabaseUrl && serviceKey) {
        try {
          const deps = { supabaseUrl, serviceKey };
          portfolioCtx = await resolvePortfolioContext(deps, authenticatedUserId, accountId!);
          if (!portfolioCtx.portfolioId) {
            session.close();
            await auditLog(400);
            res.status(400).json({
              ok: false,
              error: 'account_not_linked',
              message: 'This cTrader account is not linked to any portfolio. Link it to a portfolio before trading so discipline rules can be enforced.',
            });
            return;
          }
          if (portfolioCtx.portfolioIds.length > 1) {
            session.close();
            await auditLog(400);
            res.status(400).json({
              ok: false,
              error: 'multiple_portfolios_linked',
              message: 'This cTrader account is linked to multiple portfolios. A broker account must only belong to one portfolio.',
              portfolioIds: portfolioCtx.portfolioIds,
            });
            return;
          }
          const locks = portfolioCtx.locks;
          if (locks) {
            const volumeLots = volumeLotsForLocks;
            let fillsToday: number | null = 0;
            if (isRuleActive(locks.maxTrades)) {
              const tz = await getUserTimezone(deps, authenticatedUserId);
              // Fail closed (count_unavailable) when the count cannot be
              // confirmed — mirrors Rust prod + client gate. Never guess 0.
              fillsToday = await countOpensToday(session, accountId!, tz);
            }
            const verdict = evaluateLocks(locks, { symbolId, volumeLots, fillsToday });
            if (verdict.allowed === false) {
              const context: Record<string, unknown> = {};
              if (verdict.rule === 'pairWhitelist') {
                context.allowedSymbolIds = (locks.pairWhitelist?.symbolIds || []).map(Number);
              } else if (verdict.rule === 'maxTrades') {
                if (fillsToday === null) {
                  context.reason = 'count_unavailable';
                } else {
                  const max = Math.max(1, Math.floor(Number(locks.maxTrades?.maxPerDay) || 1));
                  context.maxPerDay = max;
                  context.fillsToday = fillsToday;
                }
              } else {
                if (locks.lotGuard?.minLots !== undefined) context.minLots = Number(locks.lotGuard.minLots);
                if (locks.lotGuard?.maxLots !== undefined) context.maxLots = Number(locks.lotGuard.maxLots);
                context.volumeLots = volumeLots;
              }
              const cooldownMsRemaining = Math.max(
                0,
                unlockMsRemaining(
                  locks[verdict.rule]?.unlockRequestedAt ?? null
                )
              );
              // Server-side block record (parity with Rust prod): best-effort,
              // never blocks the 403 response.
              if (supabaseUrl && serviceKey && portfolioCtx.portfolioId) {
                void fetch(`${supabaseUrl}/rest/v1/lock_blocks`, {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    apikey: serviceKey,
                    Authorization: `Bearer ${serviceKey}`,
                  },
                  body: JSON.stringify({
                    user_id: authenticatedUserId,
                    portfolio_id: portfolioCtx.portfolioId,
                    rule: verdict.rule,
                  }),
                  signal: AbortSignal.timeout(2500),
                }).catch(() => {});
              }
              session.close();
              await auditLog(403);
              res.status(403).json({
                ok: false,
                error: 'locked_by_rule',
                rule: verdict.rule,
                message: verdict.message,
                portfolioId: portfolioCtx.portfolioId,
                portfolioName: portfolioCtx.portfolioName,
                accountId,
                isDemo,
                context,
                ...(cooldownMsRemaining > 0 ? { cooldownMsRemaining } : {}),
              });
              return;
            }
          }
        } catch (e: any) {
          // Lock checks must never break trading on infra failure.
          console.warn('[trade] lock check failed (fail-open):', e?.message);
          portfolioCtx = {
            portfolioId: null,
            portfolioName: null,
            portfolioIds: [],
            locksUnchecked: true,
            locks: null,
          };
        }
      }
      // Trading-lock gate runs AFTER idempotency replay: a retry of an
      // already-placed order must replay its stored result even if the
      // daily limit filled in the meantime.

      const payload: Record<string, any> = {
        ctidTraderAccountId: accountId,
        symbolId,
        orderType,
        tradeSide,
        volume: volumeCents,
      };

      if (limitParsed.present && limitParsed.value! > 0) payload.limitPrice = limitParsed.value;
      if (stopParsed.present && stopParsed.value! > 0) payload.stopPrice = stopParsed.value;
      if (slParsed.present && slParsed.value! > 0) payload.stopLoss = slParsed.value;
      if (tpParsed.present && tpParsed.value! > 0) payload.takeProfit = tpParsed.value;
      if (body.comment) payload.comment = String(body.comment);

      const result = await session.send(PT.NEW_ORDER_REQ, payload);
      session.close();
      // Agent opened this position — stamp provenance for the journal badge.
      recordAgentMark({
        action: 'open',
        orderId: (result as any)?.orderId ?? null,
        symbol: rawSymbol || null,
        volumeCents,
      });
      const openWarnings = portfolioCtx ? contextWarnings(portfolioCtx) : [];
      const responseBody = {
        ok: true,
        message: 'Order submitted',
        accountId,
        isDemo,
        ...(portfolioCtx ? { ...portfolioFields(portfolioCtx) } : {}),
        ...(openWarnings.length > 0 ? { warnings: openWarnings } : {}),
        result,
      };
      if (idemKey && authenticatedUserId) {
        await storeIdempotency({
          key: idemKey,
          user_id: authenticatedUserId,
          account_id: accountId!,
          params_hash: paramsHash,
          status: 'completed',
          result: responseBody,
        });
      }
      if (authenticatedUserId && accountId && supabaseUrl && serviceKey) {
        void fetch(`${supabaseUrl}/rest/v1/user_ctrader_tokens?user_id=eq.${encodeURIComponent(authenticatedUserId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
          body: JSON.stringify({ default_account_id: accountId, is_demo: isDemo, updated_at: new Date().toISOString() }),
        }).catch(() => {});
      }
      await auditLog(200);
      res.status(200).json(responseBody);
      return;
    }

    // -------------------------------------------------------------------------
    // 3. CLOSE POSITION
    // -------------------------------------------------------------------------
    if (action === 'close' || action === 'close_position') {
      const positionId = Number(body.positionId);
      if (!Number.isSafeInteger(positionId) || positionId <= 0) {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: 'Missing or invalid positionId' });
        return;
      }

      let volumeCents: number;
      const hasVolume = body.volume !== undefined && body.volume !== null && body.volume !== '';
      const hasVolumeLots = body.volumeLots !== undefined && body.volumeLots !== null && body.volumeLots !== '';
      if (hasVolume || hasVolumeLots) {
        try {
          volumeCents = toVolumeCents(Number(hasVolume ? body.volume : body.volumeLots), body.volumeUnit);
        } catch {
          session.close();
          await auditLog(400);
          res.status(400).json({ error: 'Invalid volume' });
          return;
        }
      } else {
        const rec = await session.send(PT.RECONCILE_REQ, { ctidTraderAccountId: accountId });
        const pos = (rec.position || []).find((p: any) => Number(p.positionId) === positionId);
        if (!pos) {
          session.close();
          await auditLog(404);
          res.status(404).json({ error: `Position ${positionId} not found on account ${accountId}` });
          return;
        }
        const posVolume = Math.round(Number(pos?.tradeData?.volume ?? pos?.volume ?? 0));
        if (!Number.isFinite(posVolume) || posVolume <= 0) {
          session.close();
          await auditLog(400);
          res.status(400).json({ error: `Position ${positionId} has invalid volume` });
          return;
        }
        volumeCents = posVolume;
      }

      const result = await session.send(PT.CLOSE_POSITION_REQ, {
        ctidTraderAccountId: accountId,
        positionId,
        volume: volumeCents,
      });

      session.close();
      recordAgentMark({ action: 'close', positionId, volumeCents });
      await auditLog(200);
      res.status(200).json({ ok: true, message: 'Position closed', accountId, isDemo, result });
      return;
    }

    // -------------------------------------------------------------------------
    // 3b. CLOSE ALL POSITIONS
    // -------------------------------------------------------------------------
    if (action === 'close_all') {
      const rec = await session.send(PT.RECONCILE_REQ, { ctidTraderAccountId: accountId });
      const rawPositions = rec.position || [];
      const closed: Array<{ positionId: number; volume: number; result: unknown }> = [];
      const failed: Array<{ positionId: number | null; error: string }> = [];

      for (const pos of rawPositions) {
        const positionId = Math.round(Number(pos?.positionId));
        const volumeCents = Math.round(Number(pos?.tradeData?.volume ?? pos?.volume ?? 0));
        if (!Number.isSafeInteger(positionId) || positionId <= 0 || !Number.isFinite(volumeCents) || volumeCents <= 0) {
          failed.push({
            positionId: Number.isSafeInteger(positionId) && positionId > 0 ? positionId : null,
            error: 'Invalid positionId or volume in reconcile payload',
          });
          continue;
        }
        try {
          const result = await session.send(PT.CLOSE_POSITION_REQ, {
            ctidTraderAccountId: accountId,
            positionId,
            volume: volumeCents,
          });
          recordAgentMark({ action: 'close_all', positionId, volumeCents });
          closed.push({ positionId, volume: volumeCents, result });
        } catch (err: any) {
          failed.push({ positionId, error: err?.message || 'Failed to close position' });
        }
      }

      session.close();
      await auditLog(200);
      res.status(200).json({ ok: failed.length === 0, accountId, isDemo, closed, failed });
      return;
    }

    // -------------------------------------------------------------------------
    // 4. MODIFY POSITION SL / TP
    // -------------------------------------------------------------------------
    if (action === 'modify_position' || action === 'modify_sltp') {
      const positionId = Number(body.positionId);
      if (!Number.isSafeInteger(positionId) || positionId <= 0) {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: 'Missing or invalid positionId' });
        return;
      }

      const slParsed = parseOptionalPrice(body.stopLoss, 'stopLoss');
      const tpParsed = parseOptionalPrice(body.takeProfit, 'takeProfit');
      const priceError = slParsed.error || tpParsed.error;
      if (priceError) {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: priceError });
        return;
      }

      const payload: Record<string, any> = {
        ctidTraderAccountId: accountId,
        positionId,
        guaranteedStopLoss: Boolean(body.guaranteedStopLoss),
      };

      if (slParsed.present) payload.stopLoss = slParsed.value;
      if (tpParsed.present) payload.takeProfit = tpParsed.value;

      const result = await session.send(PT.AMEND_POSITION_SLTP_REQ, payload);
      session.close();
      await auditLog(200);
      res.status(200).json({ ok: true, message: 'Position SL/TP modified', accountId, isDemo, result });
      return;
    }

    // -------------------------------------------------------------------------
    // 5. MODIFY PENDING ORDER
    // -------------------------------------------------------------------------
    if (action === 'modify_order' || action === 'amend_order') {
      const orderId = Number(body.orderId);
      if (!Number.isSafeInteger(orderId) || orderId <= 0) {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: 'Missing or invalid orderId' });
        return;
      }

      const limitParsed = parseOptionalPrice(body.limitPrice, 'limitPrice');
      const stopParsed = parseOptionalPrice(body.stopPrice, 'stopPrice');
      const slParsed = parseOptionalPrice(body.stopLoss, 'stopLoss');
      const tpParsed = parseOptionalPrice(body.takeProfit, 'takeProfit');
      const priceError = limitParsed.error || stopParsed.error || slParsed.error || tpParsed.error;
      if (priceError) {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: priceError });
        return;
      }

      const payload: Record<string, any> = {
        ctidTraderAccountId: accountId,
        orderId,
      };

      const hasVolume = body.volume !== undefined && body.volume !== null && body.volume !== '';
      const hasVolumeLots = body.volumeLots !== undefined && body.volumeLots !== null && body.volumeLots !== '';
      if (hasVolume || hasVolumeLots) {
        try {
          payload.volume = toVolumeCents(Number(hasVolume ? body.volume : body.volumeLots), body.volumeUnit);
        } catch {
          session.close();
          await auditLog(400);
          res.status(400).json({ error: 'Invalid volume' });
          return;
        }
        // Amending volume creates risk at the new size: bind an active
        // lotGuard (price-only amends never reach here). Fail-open on infra.
        if (authenticatedUserId && supabaseUrl && serviceKey) {
          try {
            const deps = { supabaseUrl, serviceKey };
            const pctx = await resolvePortfolioContext(deps, authenticatedUserId, accountId!);
            const guard = pctx.locks ? normalizeLockDoc(pctx.locks).lotGuard : undefined;
            if (pctx.portfolioId && guard && isRuleActive(guard)) {
              const amendedLots = Number(payload.volume) / CTRADER_VOLUME_CENTS_PER_LOT;
              const min = guard.minLots !== undefined ? Number(guard.minLots) : undefined;
              const max = guard.maxLots !== undefined ? Number(guard.maxLots) : undefined;
              const invalid = min !== undefined && max !== undefined && min > max;
              if (invalid || (min !== undefined && amendedLots < min) || (max !== undefined && amendedLots > max)) {
                void fetch(`${supabaseUrl}/rest/v1/lock_blocks`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
                  body: JSON.stringify({ user_id: authenticatedUserId, portfolio_id: pctx.portfolioId, rule: 'lotGuard' }),
                  signal: AbortSignal.timeout(2500),
                }).catch(() => {});
                session.close();
                await auditLog(403);
                res.status(403).json({
                  ok: false,
                  error: 'locked_by_rule',
                  rule: 'lotGuard',
                  message: invalid ? 'Lot limits are invalid (min above max). Fix them in Trading Locks.' : `Lot size ${amendedLots} is outside the allowed range.`,
                  portfolioId: pctx.portfolioId,
                  portfolioName: pctx.portfolioName,
                  accountId,
                  isDemo,
                  context: {
                    ...(min !== undefined ? { minLots: min } : {}),
                    ...(max !== undefined ? { maxLots: max } : {}),
                    volumeLots: amendedLots,
                  },
                });
                return;
              }
            }
          } catch (e: any) {
            console.warn('[trade] lot guard check failed (fail-open):', e?.message);
          }
        }
      }
      if (limitParsed.present && limitParsed.value! > 0) payload.limitPrice = limitParsed.value;
      if (stopParsed.present && stopParsed.value! > 0) payload.stopPrice = stopParsed.value;
      if (slParsed.present) payload.stopLoss = slParsed.value;
      if (tpParsed.present) payload.takeProfit = tpParsed.value;
      if (body.expirationTimestamp !== undefined && body.expirationTimestamp !== null && body.expirationTimestamp !== '') {
        const exp = Number(body.expirationTimestamp);
        if (!Number.isSafeInteger(exp) || exp <= 0) {
          session.close();
          await auditLog(400);
          res.status(400).json({ error: 'Invalid expirationTimestamp' });
          return;
        }
        payload.expirationTimestamp = exp;
      }

      const result = await session.send(PT.AMEND_ORDER_REQ, payload);
      session.close();
      await auditLog(200);
      res.status(200).json({ ok: true, message: 'Pending order modified', accountId, isDemo, result });
      return;
    }

    // -------------------------------------------------------------------------
    // 6. CANCEL PENDING ORDER
    // -------------------------------------------------------------------------
    if (action === 'cancel_order' || action === 'cancel') {
      const orderId = Number(body.orderId);
      if (!orderId) {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: 'Missing orderId' });
        return;
      }

      const result = await session.send(PT.CANCEL_ORDER_REQ, {
        ctidTraderAccountId: accountId,
        orderId,
      });

      session.close();
      await auditLog(200);
      res.status(200).json({ ok: true, message: 'Pending order cancelled', accountId, isDemo, result });
      return;
    }

    session.close();
    await auditLog(400);
    res.status(400).json({ error: `Unknown action '${action}'` });
  } catch (err: any) {
    if (session) session.close();
    await auditLog(500);
    res.status(500).json({ error: err?.message || 'Trading request failed' });
  }
}
