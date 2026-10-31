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
  findPortfoliosForAccount,
  getUserTimezone,
  isRuleActive,
  listPortfolioDetails,
  resolvePortfolioContext,
  toLots,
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
  SYMBOLS_LIST_REQ: 2114,
  TRADER_REQ: 2121,
  RECONCILE_REQ: 2124,
  SUBSCRIBE_SPOTS_REQ: 2127,
  UNSUBSCRIBE_SPOTS_REQ: 2129,
  GET_ACCOUNTS_BY_TOKEN_REQ: 2149,
  ERROR_RES: 2142,
};

const CTRADER_VOLUME_CENTS_PER_LOT = 10000000;
const CTRADER_VOLUME_CENTS_PER_UNIT = 100;

function toVolumeCents(volume: number): number {
  const v = Number(volume);
  if (!Number.isFinite(v) || v <= 0) throw new Error('Invalid volume');
  if (v >= 500) {
    return Math.round(v * CTRADER_VOLUME_CENTS_PER_UNIT);
  }
  return Math.round(v * CTRADER_VOLUME_CENTS_PER_LOT);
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
  const isReadAction = action === 'get_positions' || action === 'positions' || action === 'get_accounts' || action === 'accounts' || action === 'get_portfolios' || action === 'portfolios' || action === 'check_auth' || action === 'auth_status' || action === 'account_summary' || action === 'get_trader' || req.method === 'GET';

  let accessToken = '';
  let authenticatedUserId: string | null = null;
  let keyId: string | null = null;
  let defaultAccountId: number | null = null;
  let defaultIsDemo = true;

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
  } else if (TOKEN_PATTERN.test(rawKey)) {
    // JFX Personal API Key — shared verifier (expiry + revocation + scope
    // + rate limit + last_used touch). See api/_lib/apiKeys.ts.
    const verified = await verifyApiKey({
      supabaseUrl,
      serviceKey,
      rawKey,
      // Balance/equity is broker-account data — gated behind its own scope so
      // a journal-reading key never sees account levels by accident.
      requiredScope:
        !isReadAction
          ? 'trades:write'
          : action === 'account_summary' || action === 'get_trader'
          ? 'account:read'
          : 'trades:read',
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
    // Direct cTrader access token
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
    if (!authenticatedUserId || !supabaseUrl || !serviceKey) return;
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
  const listBrokerAccounts = async (listHost: string): Promise<number[]> => {
    const bare = await openCtraderSession(listHost, clientId, clientSecret, 0, accessToken);
    try {
      const accListRes = await bare.send(PT.GET_ACCOUNTS_BY_TOKEN_REQ, { accessToken });
      return ((accListRes.ctidTraderAccount || []) as any[])
        .map((a: any) => Number(a?.ctidTraderAccountId))
        .filter((n: number) => Number.isFinite(n) && n > 0);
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
    // If accountId is not provided, query cTrader for the user's accounts
    if (!accountId) {
      session = await openCtraderSession(host, clientId, clientSecret, 0, accessToken);
      const accListRes = await session.send(PT.GET_ACCOUNTS_BY_TOKEN_REQ, { accessToken });
      const accounts = accListRes.ctidTraderAccount || [];
      if (accounts.length === 0) {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: 'No cTrader accounts found for this user' });
        return;
      }
      accountId = Number(accounts[0].ctidTraderAccountId);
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
          const ids = await listBrokerAccounts(env.envHost);
          for (const id of ids) {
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
          const [demoIds, liveIds] = await Promise.all([
            listBrokerAccounts('demo.ctraderapi.com').catch((): number[] => []),
            listBrokerAccounts('live.ctraderapi.com').catch((): number[] => []),
          ]);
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
    // 0c. ACCOUNT SUMMARY — live balance / equity / margin (scope: account:read).
    // -------------------------------------------------------------------------
    if (action === 'account_summary' || action === 'get_trader') {
      const traderRes = await session.send(PT.TRADER_REQ, { ctidTraderAccountId: accountId });
      const trader = traderRes?.trader || traderRes || {};
      // ProtoOA monetary fields arrive in cents (deposit asset) — normalize
      // once here so agents see account-currency units.
      const toUnits = (v: unknown): number | null => {
        const n = Number(v);
        return v === undefined || v === null || !Number.isFinite(n) ? null : n / 100;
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
        depositAssetId: trader.depositAssetId !== undefined && trader.depositAssetId !== null ? Number(trader.depositAssetId) : null,
        swapFree: trader.swapFree === true,
        traderLogin: trader.traderLogin !== undefined && trader.traderLogin !== null ? Number(trader.traderLogin) : null,
        broker: trader.brokerName || trader.brokerTitleShort || null,
      });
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

      const positions = rawPositions.map((pos: any) => {
        const tradeData = pos.tradeData || pos;
        return {
          positionId: Number(pos.positionId),
          symbol: tradeData.symbolName || tradeData.symbol || String(tradeData.symbolId || ''),
          symbolId: Number(tradeData.symbolId),
          volumeLots: Number(tradeData.volume ?? 0) / 10000000,
          tradeSide: tradeData.tradeSide === 1 ? 'buy' : 'sell',
          openPrice: Number(pos.price ?? tradeData.openPrice ?? 0),
          currentPrice: Number(pos.currentPrice ?? 0),
          profit: Number(pos.profit ?? 0) / 100,
          stopLoss: pos.stopLoss ? Number(pos.stopLoss) : null,
          takeProfit: pos.takeProfit ? Number(pos.takeProfit) : null,
          openTimestamp: new Date(Number(tradeData.openTimestamp ?? Date.now())).toISOString(),
        };
      });

      const orders = rawOrders.map((ord: any) => ({
        orderId: Number(ord.orderId),
        symbol: ord.symbolName || ord.symbol || String(ord.symbolId || ''),
        symbolId: Number(ord.symbolId),
        volumeLots: Number(ord.volume ?? 0) / 10000000,
        tradeSide: ord.tradeSide === 1 ? 'buy' : 'sell',
        orderType: ord.orderType === 1 ? 'market' : ord.orderType === 2 ? 'limit' : ord.orderType === 3 ? 'stop' : 'stop_limit',
        limitPrice: ord.limitPrice ? Number(ord.limitPrice) : null,
        stopPrice: ord.stopPrice ? Number(ord.stopPrice) : null,
        stopLoss: ord.stopLoss ? Number(ord.stopLoss) : null,
        takeProfit: ord.takeProfit ? Number(ord.takeProfit) : null,
      }));

      // Enrich positions with broker symbol names (RECONCILE only carries raw
      // ctidTrader ids like "3") and a live currentPrice snapshot so agents do
      // not have to parse ids, plus an estimated unrealized profit when the
      // broker omits one.
      const symbolIds = [
        ...new Set(
          [
            ...rawPositions.map((pos: any) => Number((pos.tradeData || pos).symbolId)),
            ...rawOrders.map((ord: any) => Number(ord.symbolId)),
          ].filter((id) => Number.isSafeInteger(id) && id > 0)
        ),
      ];

      const symbolNames: Record<string, string> = {};
      let symbolMeta: any[] = [];
      if (symbolIds.length > 0) {
        try {
          const symbolsRes = await session.send(PT.SYMBOLS_LIST_REQ, { ctidTraderAccountId: accountId });
          symbolMeta = symbolMeta.concat(symbolsRes.symbol || []);
        } catch {
          // Non-fatal: fall back to symbolId keys already present.
        }
        for (const sym of symbolMeta) {
          const id = Number(sym.symbolId);
          if (symbolIds.includes(id)) {
            symbolNames[String(id)] = String(sym.symbolName || sym.displayName || '');
          }
        }

        // Scale prices by broker digits (spot payloads carry price × 10^digits).
        const digitsById: Record<string, number> = {};
        for (const sym of symbolMeta) {
          const digits = Number(sym.digits);
          if (Number.isFinite(digits) && digits > 0) digitsById[String(sym.symbolId)] = digits;
        }
        const midBySymbol: Record<string, number> = {};
        try {
          await session.send(PT.SUBSCRIBE_SPOTS_REQ, { ctidTraderAccountId: accountId, symbolId: symbolIds });
          await new Promise<void>((resolve) => {
            const remove = session.onEvent((payloadType: number, payload: Record<string, any>) => {
              if (payloadType !== 2131) return;
              const id = String(payload.symbolId);
              const digits = digitsById[id] || (/(jpy|nzd|huf)$/i.test(String(symbolNames[id] || '')) ? 3 : 5);
              const scale = Math.pow(10, digits);
              const bid = Number(payload.bid);
              const ask = Number(payload.ask);
              if (Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask > 0) {
                midBySymbol[id] = (bid + ask) / (2 * scale);
              }
            });
            setTimeout(() => {
              remove();
              resolve();
            }, 1400);
          });
        } catch {
          // Non-fatal: keep broker-provided currentPrice values.
        }
        for (const pos of positions) {
          const liveMid = midBySymbol[String(pos.symbolId)];
          if (liveMid && liveMid > 0) {
            pos.currentPrice = liveMid;
          }
          if ((!pos.profit || Math.abs(pos.profit) < 1e-9) && pos.currentPrice > 0 && pos.openPrice > 0) {
            const dir = pos.tradeSide === 'buy' ? 1 : -1;
            const units = pos.volumeLots * 100000;
            pos.profit = (pos.currentPrice - pos.openPrice) * dir * units;
            pos.profitEstimated = true;
            const name = String(symbolNames[String(pos.symbolId)] || pos.symbol || '');
            if (name.length >= 6) pos.profitCurrency = name.slice(3, 6);
          }
        }
      }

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
        positions,
        orders,
        ...(Object.keys(symbolNames).length > 0 ? { symbolNames } : {}),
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

      if (!symbolId) {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: 'Missing symbol or symbolId' });
        return;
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
          const locks = portfolioCtx.locks;
          if (portfolioCtx.portfolioId && locks) {
            const volumeLots = toLots(body.volume ?? body.volumeLots ?? 0.01);
            let fillsToday = 0;
            if (isRuleActive(locks.maxTrades)) {
              const tz = await getUserTimezone(deps, authenticatedUserId);
              const counted = await countOpensToday(session, accountId!, tz);
              fillsToday = counted ?? 0;
            }
            const verdict = evaluateLocks(locks, { symbolId, volumeLots, fillsToday });
            if (verdict.allowed === false) {
              const context: Record<string, unknown> = {};
              if (verdict.rule === 'pairWhitelist') {
                context.allowedSymbolIds = (locks.pairWhitelist?.symbolIds || []).map(Number);
              } else if (verdict.rule === 'maxTrades') {
                const max = Math.max(1, Math.floor(Number(locks.maxTrades?.maxPerDay) || 1));
                context.maxPerDay = max;
                context.fillsToday = fillsToday;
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

      const rawSide = String(body.side || body.tradeSide || 'buy').toLowerCase();
      const tradeSide = rawSide === 'sell' ? 2 : 1;
      const rawType = String(body.orderType || 'market').toLowerCase();
      let orderType = 1;
      if (rawType === 'limit') orderType = 2;
      else if (rawType === 'stop') orderType = 3;
      else if (rawType === 'stop_limit') orderType = 4;

      const volumeLots = Number(body.volume || body.volumeLots || 0.01);
      const volumeCents = toVolumeCents(volumeLots);

      // Idempotency: retries with the same key + identical params replay the
      // stored result instead of opening a second position. API-key callers
      // MUST send Idempotency-Key (header or body); app sessions may omit it.
      const paramsHash = hashOrderParams({
        accountId: accountId!,
        symbolId,
        side: rawSide,
        orderType,
        volumeCents,
        limitPrice: body.limitPrice !== undefined ? Number(body.limitPrice) : null,
        stopPrice: body.stopPrice !== undefined ? Number(body.stopPrice) : null,
        stopLoss: body.stopLoss !== undefined ? Number(body.stopLoss) : null,
        takeProfit: body.takeProfit !== undefined ? Number(body.takeProfit) : null,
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
        if (prior && String(prior.user_id) === String(authenticatedUserId)) {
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

      const payload: Record<string, any> = {
        ctidTraderAccountId: accountId,
        symbolId,
        orderType,
        tradeSide,
        volume: volumeCents,
      };

      if (body.limitPrice) payload.limitPrice = Number(body.limitPrice);
      if (body.stopPrice) payload.stopPrice = Number(body.stopPrice);
      if (body.stopLoss) payload.stopLoss = Number(body.stopLoss);
      if (body.takeProfit) payload.takeProfit = Number(body.takeProfit);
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
      await auditLog(200);
      res.status(200).json(responseBody);
      return;
    }

    // -------------------------------------------------------------------------
    // 3. CLOSE POSITION
    // -------------------------------------------------------------------------
    if (action === 'close' || action === 'close_position') {
      const positionId = Number(body.positionId);
      if (!positionId) {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: 'Missing positionId' });
        return;
      }

      let volumeCents: number;
      if (body.volume || body.volumeLots) {
        volumeCents = toVolumeCents(Number(body.volume || body.volumeLots));
      } else {
        const rec = await session.send(PT.RECONCILE_REQ, { ctidTraderAccountId: accountId });
        const pos = (rec.position || []).find((p: any) => Number(p.positionId) === positionId);
        volumeCents = Number(pos?.tradeData?.volume || pos?.volume || 10000000);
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
    // 4. MODIFY POSITION SL / TP
    // -------------------------------------------------------------------------
    if (action === 'modify_position' || action === 'modify_sltp') {
      const positionId = Number(body.positionId);
      if (!positionId) {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: 'Missing positionId' });
        return;
      }

      const payload: Record<string, any> = {
        ctidTraderAccountId: accountId,
        positionId,
        guaranteedStopLoss: false,
      };

      if (body.stopLoss !== undefined) payload.stopLoss = Number(body.stopLoss);
      if (body.takeProfit !== undefined) payload.takeProfit = Number(body.takeProfit);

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
      if (!orderId) {
        session.close();
        await auditLog(400);
        res.status(400).json({ error: 'Missing orderId' });
        return;
      }

      const payload: Record<string, any> = {
        ctidTraderAccountId: accountId,
        orderId,
      };

      if (body.volume || body.volumeLots) payload.volume = toVolumeCents(Number(body.volume || body.volumeLots));
      if (body.limitPrice) payload.limitPrice = Number(body.limitPrice);
      if (body.stopPrice) payload.stopPrice = Number(body.stopPrice);
      if (body.stopLoss !== undefined) payload.stopLoss = Number(body.stopLoss);
      if (body.takeProfit !== undefined) payload.takeProfit = Number(body.takeProfit);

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
