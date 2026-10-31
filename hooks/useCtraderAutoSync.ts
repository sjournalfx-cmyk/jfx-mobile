import { useEffect, useRef } from 'react';
import { Portfolio, Trade } from '../types';
import { dataService } from '../services/dataService';
import { persistentGetSync, persistentSet } from '../lib/persistentStore';
import { getSASTDateTime } from '../lib/timeUtils';
import { normalizeTrade } from '../lib/trade-normalization';
import { withAgentTag } from '../services/agentMarks';

const POLL_MS = 60_000;
const LOOKBACK_MS = 24 * 3600 * 1000;
const DEALS_KEY_PREFIX = 'jfx_ctrader_saved_deals_';
const AUTO_SYNC_KEY = 'jfx_ctrader_autosync';

// Listeners registered by the (at most one) mounted hook so non-hook code
// — e.g. a successful positions-card close — can pull the import forward
// instead of waiting for the next minute tick.
const syncListeners = new Set<(delayMs?: number) => void>();

export const requestCtraderAutoSync = (delayMs = 0): void => {
  syncListeners.forEach(listener => {
    try {
      listener(delayMs);
    } catch {
      /* stale listener */
    }
  });
};

interface LinkedAccount {
  scope: string;
  accountId: number;
  isDemo: boolean;
  portfolioId: string;
  portfolioName: string;
}

interface UseCtraderAutoSyncOptions {
  portfolios: Portfolio[];
  enabled?: boolean;
  onTradeAdded?: (trade: Trade) => void;
  onSynced?: (count: number, portfolioName: string) => void;
}

const savedDealsKey = (accountId: number, portfolioId: string) =>
  `${DEALS_KEY_PREFIX}${accountId}_${portfolioId}`;

const readSavedDealIds = (accountId: number, portfolioId: string): Set<number> => {
  try {
    const raw = persistentGetSync(savedDealsKey(accountId, portfolioId));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.map(Number) : []);
  } catch {
    return new Set();
  }
};

const persistSavedDealIds = (accountId: number, portfolioId: string, ids: number[]) => {
  try {
    const saved = readSavedDealIds(accountId, portfolioId);
    ids.forEach(id => saved.add(Number(id)));
    persistentSet(savedDealsKey(accountId, portfolioId), JSON.stringify(Array.from(saved).slice(-5000)));
  } catch {
    /* storage blocked */
  }
};

const isAutoSyncEnabled = (): boolean => {
  try {
    return localStorage.getItem(AUTO_SYNC_KEY) !== 'off';
  } catch {
    return true;
  }
};

const closeTimeMs = (deal: any): number => {
  const parsed = Date.parse(String(deal?.closeTimestamp || ''));
  return Number.isFinite(parsed) ? parsed : 0;
};

const buildDealTrade = (deal: any, portfolioId: string, symbolNames: Map<number, string>): Trade => {
  const netPnL = Number(((deal.profit ?? 0) + (deal.swap || 0) + (deal.commission || 0)).toFixed(2));
  const closeDate = deal.closeTimestamp ? new Date(deal.closeTimestamp) : new Date();
  const openDate = deal.openTimestamp ? new Date(deal.openTimestamp) : closeDate;
  const sastClose = getSASTDateTime(closeDate);
  const symbolId = Number(deal.symbolId);
  const pair = symbolNames.get(symbolId)
    || (deal.symbol && !Number.isFinite(Number(deal.symbol)) ? deal.symbol : '')
    || 'EURUSD';
  return normalizeTrade({
    id: '',
    ticketId: String(deal.dealId || deal.orderId || Date.now()),
    portfolio_id: portfolioId,
    pair,
    assetType: 'Forex',
    date: sastClose.date,
    time: sastClose.fullTime,
    openTime: openDate.toISOString(),
    closeTime: closeDate.toISOString(),
    direction: deal.tradeSide === 'buy' ? 'Long' : 'Short',
    entryPrice: deal.entryPrice || deal.price || 0,
    exitPrice: deal.price || 0,
    stopLoss: deal.stopLoss || 0,
    takeProfit: deal.takeProfit || 0,
    lots: deal.volume || 0.01,
    result: netPnL > 0 ? 'Win' : netPnL < 0 ? 'Loss' : 'BE',
    pnl: netPnL,
    rr: 0,
    rating: 0,
    tags: ['cTrader'],
    notes: `Synced from cTrader. Deal #${deal.dealId} | Order #${deal.orderId}`,
    planAdherence: 'No Plan',
    tradingMistake: 'None',
    mindset: 'Neutral',
  });
};

export const useCtraderAutoSync = ({
  portfolios,
  enabled = true,
  onTradeAdded,
  onSynced,
}: UseCtraderAutoSyncOptions): void => {
  const portfoliosRef = useRef(portfolios);
  const tradeAddedRef = useRef(onTradeAdded);
  const syncedRef = useRef(onSynced);
  const seededRef = useRef(new Set<string>());
  const knownRef = useRef(new Map<string, Set<number>>());
  const runningRef = useRef(false);

  portfoliosRef.current = portfolios;
  tradeAddedRef.current = onTradeAdded;
  syncedRef.current = onSynced;

  const linked = (portfolios || []).flatMap<LinkedAccount>(portfolio => {
    const account = (portfolio.accounts || []).find(item => item.provider === 'ctrader' && item.externalAccountId);
    if (!account) return [];
    const accountId = Number(account.externalAccountId);
    if (!Number.isFinite(accountId)) return [];
    return [{
      scope: `${accountId}_${portfolio.id}`,
      accountId,
      isDemo: false,
      portfolioId: portfolio.id,
      portfolioName: portfolio.name,
    }];
  });
  const signature = linked.map(item => item.scope).join('|');

  useEffect(() => {
    if (!enabled || linked.length === 0) {
      seededRef.current.clear();
      knownRef.current.clear();
      return;
    }
    let cancelled = false;

    const poll = async () => {
      if (runningRef.current || cancelled || !isAutoSyncEnabled()) return;
      runningRef.current = true;
      try {
        const svc = await import('../services/ctraderService');
        const accounts = await svc.getAccounts();
        const byId = new Map(accounts.map(account => [Number(account.ctidTraderAccountId), account]));
        const currentLinked = (portfoliosRef.current || []).flatMap<LinkedAccount>(portfolio => {
          const account = (portfolio.accounts || []).find(item => item.provider === 'ctrader' && item.externalAccountId);
          const accountId = Number(account?.externalAccountId);
          if (!Number.isFinite(accountId)) return [];
          const broker = byId.get(accountId);
          if (!broker) return [];
          return [{
            scope: `${accountId}_${portfolio.id}`,
            accountId,
            isDemo: Boolean(broker.isDemo),
            portfolioId: portfolio.id,
            portfolioName: portfolio.name,
          }];
        });

        for (const item of currentLinked) {
          if (cancelled) return;
          const known = knownRef.current.get(item.scope) || new Set<number>();
          knownRef.current.set(item.scope, known);
          const symbols = await svc.getCachedSymbolsList(item.accountId, item.isDemo).catch(() => []);
          const symbolNames = new Map<number, string>(
            symbols.map((symbol: any) => [Number(symbol.symbolId), String(symbol.symbolName || '')])
          );
          const deals = await svc.getClosedDeals(
            item.accountId,
            Date.now() - LOOKBACK_MS,
            undefined,
            item.isDemo,
            svc.buildDigitsMap(symbols)
          );
          if (cancelled) return;

          if (!seededRef.current.has(item.scope)) {
            seededRef.current.add(item.scope);
            deals.forEach(deal => known.add(Number(deal.dealId)));
            continue;
          }

          const fresh = deals.filter(deal => {
            const id = Number(deal.dealId);
            return Number.isFinite(id) && !known.has(id) && closeTimeMs(deal) >= Date.now() - LOOKBACK_MS;
          });
          if (fresh.length === 0) continue;

          let added = 0;
          for (const deal of fresh) {
            try {
              const result = await dataService.addTrade(
                await withAgentTag(buildDealTrade(deal, item.portfolioId, symbolNames), deal)
              );
              known.add(Number(deal.dealId));
              persistSavedDealIds(item.accountId, item.portfolioId, [Number(deal.dealId)]);
              if (!(result as Trade & { __duplicate?: boolean }).__duplicate) {
                added += 1;
                tradeAddedRef.current?.(result);
              }
            } catch (error) {
              console.warn('cTrader auto-sync failed for deal', deal.dealId, error);
            }
          }
          if (added > 0) syncedRef.current?.(added, item.portfolioName);
        }
      } catch {
        /* not connected or offline; try again on the next poll */
      } finally {
        runningRef.current = false;
      }
    };

    void poll();
    const interval = window.setInterval(() => void poll(), POLL_MS);

    // Immediate-sync trigger: debounced scheduling so a burst of websocket
    // execution events (or a close + its execution event) collapses into a
    // single import run a couple of seconds later, once the deal has
    // settled server-side.
    let triggerTimer: number | null = null;
    const trigger = (delayMs = 0) => {
      if (triggerTimer !== null) window.clearTimeout(triggerTimer);
      triggerTimer = window.setTimeout(() => {
        triggerTimer = null;
        void poll();
      }, Math.max(0, delayMs));
    };
    syncListeners.add(trigger);

    // Closing a position from this app, the cTrader app, or an SL/TP hit
    // fires an EXECUTION_EVENT on the open websocket: schedule the import
    // so the closed trade reaches the journal within seconds.
    let unsubEvents: (() => void) | null = null;
    import('../services/ctraderService').then(svc => {
      if (cancelled) return;
      unsubEvents = svc.addCtraderListener((payloadType, _payload, _wsIsDemo) => {
        if (payloadType === svc.PT.EXECUTION_EVENT) trigger(2000);
      });
    });

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      syncListeners.delete(trigger);
      if (triggerTimer !== null) window.clearTimeout(triggerTimer);
      if (unsubEvents) unsubEvents();
    };
    // linked is derived from signature so remounting on unrelated portfolio
    // edits does not reset the seeded/known deal state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, signature]);
};
