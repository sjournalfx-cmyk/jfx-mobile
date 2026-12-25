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
// One-time full-history import marker per account+portfolio. Same key format
// the old EASetup guided-import flow used, so both world states agree.
const IMPORTED_FLAG_PREFIX = 'jfx_ctrader_imported_';
const HISTORY_CHUNK = 200;

const importedFlagKey = (accountId: number, portfolioId: string) =>
  `${IMPORTED_FLAG_PREFIX}${accountId}_${portfolioId}`;

const readImportedFlag = (accountId: number, portfolioId: string): boolean => {
  try {
    return localStorage.getItem(importedFlagKey(accountId, portfolioId)) === '1';
  } catch {
    return false;
  }
};

const writeImportedFlag = (accountId: number, portfolioId: string): void => {
  try {
    localStorage.setItem(importedFlagKey(accountId, portfolioId), '1');
  } catch {
    /* storage blocked */
  }
};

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

// --- Import status pub/sub (journal "Importing…" indicator) ---
export interface CtraderSyncStatus {
  importing: boolean;
  /** Portfolio the import is writing into, when known. */
  portfolioId: string | null;
}

let syncStatus: CtraderSyncStatus = { importing: false, portfolioId: null };
const statusListeners = new Set<(status: CtraderSyncStatus) => void>();

const setSyncStatus = (next: CtraderSyncStatus): void => {
  if (syncStatus.importing === next.importing && syncStatus.portfolioId === next.portfolioId) return;
  syncStatus = next;
  statusListeners.forEach(listener => {
    try {
      listener(next);
    } catch {
      /* stale listener */
    }
  });
};

/** Subscribes to import status; fires immediately with the current state. */
export const subscribeCtraderSyncStatus = (
  listener: (status: CtraderSyncStatus) => void
): (() => void) => {
  statusListeners.add(listener);
  listener(syncStatus);
  return () => {
    statusListeners.delete(listener);
  };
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
  onTradesAddedBatch?: (trades: Trade[]) => void;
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

/**
 * One-time full-history import for a freshly linked account+portfolio:
 * walks all closed deals (getClosedDealHistory), imports them chunked via
 * batchAddTrades (server-side ticket dedupe + __duplicate guard make it
 * idempotent), tags agent-executed deals for the robot badge, reports the
 * total once done, and marks the flag only on a fully complete walk so
 * failed windows retry on a later poll.
 */
const runInitialHistoryImport = async (
  item: LinkedAccount,
  symbols: any[],
  symbolNames: Map<number, string>,
  known: Set<number>,
  notifyAdded: (trade: Trade) => void,
  notifyAddedBatch: ((trades: Trade[]) => void) | undefined,
  notifySynced: (count: number, portfolioName: string) => void
): Promise<boolean> => {
  const svc = await import('../services/ctraderService');
  setSyncStatus({ importing: true, portfolioId: item.portfolioId });
  try {
    const result = await svc.getClosedDealHistory(item.accountId, item.isDemo, svc.buildDigitsMap(symbols));
    const deals = result.deals.filter(deal => {
      const id = Number(deal.dealId);
      return Number.isFinite(id) && !known.has(id);
    });
    let added = 0;
    let failed = 0;
    // Import NEWEST-first (deals are sorted oldest-first): recent closures
    // save in the very first chunk instead of after the whole history, so
    // the journal stops showing "Importing…" within seconds and older
    // history fills in behind it.
    for (let end = deals.length; end > 0; end -= HISTORY_CHUNK) {
      const chunk = deals.slice(Math.max(0, end - HISTORY_CHUNK), end);
      const built = await Promise.all(
        chunk.map(deal => withAgentTag(buildDealTrade(deal, item.portfolioId, symbolNames), deal))
      );
      const res = await dataService.batchAddTrades(built as Trade[]);
      // dataService.batchAddTrades returns BatchAddResult ({ saved, failedCount, firstError });
      // also tolerate bare arrays for backwards compatibility with older mocks/callers.
      const rows: Array<Trade & { __duplicate?: boolean }> = Array.isArray(res)
        ? res
        : Array.isArray((res as any)?.saved)
          ? (res as any).saved
          : [];
      failed += Array.isArray(res) ? 0 : Number((res as any)?.failedCount || 0);
      const confirmedTickets = new Set<string>();
      const newRows: Trade[] = [];
      for (const row of rows) {
        const ticket = String(row?.ticketId || '').trim();
        if (ticket) confirmedTickets.add(ticket);
        if (row?.__duplicate || String(row?.id || '').startsWith('dupe-')) continue;
        newRows.push(row as Trade);
      }
      if (newRows.length > 0) {
        added += newRows.length;
        if (notifyAddedBatch) {
          notifyAddedBatch(newRows);
        } else {
          for (const row of newRows) notifyAdded(row);
        }
      }
      const confirmedDealIds = chunk
        .filter(deal => confirmedTickets.size === 0 ? failed === 0 : confirmedTickets.has(String(deal.dealId).trim()))
        .map(deal => Number(deal.dealId))
        .filter(id => Number.isFinite(id));
      if (confirmedDealIds.length > 0) {
        persistSavedDealIds(item.accountId, item.portfolioId, confirmedDealIds);
        confirmedDealIds.forEach(id => known.add(id));
      }
    }
    if (added > 0) {
      notifySynced(added, item.portfolioName);
    }
    if (result.complete && failed === 0) {
      writeImportedFlag(item.accountId, item.portfolioId);
      return true;
    } else {
      console.warn(
        `[cTrader] history import incomplete for account ${item.accountId} (${result.failedWindows} window(s) failed, ${failed} trade(s) failed); will retry`
      );
      return false;
    }
  } catch (error) {
    console.warn('[cTrader] initial history import failed; will retry next poll:', error);
    return false;
  } finally {
    setSyncStatus({ importing: false, portfolioId: null });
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
    || (Number.isFinite(symbolId) && symbolId > 0 ? `Symbol #${symbolId}` : '');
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
  onTradesAddedBatch,
  onSynced,
}: UseCtraderAutoSyncOptions): void => {
  const portfoliosRef = useRef(portfolios);
  const tradeAddedRef = useRef(onTradeAdded);
  const tradesAddedBatchRef = useRef(onTradesAddedBatch);
  const syncedRef = useRef(onSynced);
  const seededRef = useRef(new Set<string>());
  const knownRef = useRef(new Map<string, Set<number>>());
  const runningRef = useRef(false);

  portfoliosRef.current = portfolios;
  tradeAddedRef.current = onTradeAdded;
  tradesAddedBatchRef.current = onTradesAddedBatch;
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
      // Show the importing spinner immediately if a freshly linked portfolio
      // still needs its one-time initial history import, even while accounts
      // and symbols are still resolving.
      const pendingInitial = (portfoliosRef.current || []).flatMap<LinkedAccount>(portfolio => {
        const account = (portfolio.accounts || []).find(item => item.provider === 'ctrader' && item.externalAccountId);
        const accountId = Number(account?.externalAccountId);
        if (!Number.isFinite(accountId)) return [];
        const scope = `${accountId}_${portfolio.id}`;
        if (seededRef.current.has(scope) || readImportedFlag(accountId, portfolio.id)) return [];
        return [{ scope, accountId, isDemo: false, portfolioId: portfolio.id, portfolioName: portfolio.name }];
      });
      if (pendingInitial.length > 0) {
        setSyncStatus({ importing: true, portfolioId: pendingInitial[0].portfolioId });
      }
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
          const digitsById = svc.buildDigitsMap(symbols);

          if (!seededRef.current.has(item.scope)) {
            // Replay previously imported ids from storage so re-mounts don't re-add.
            readSavedDealIds(item.accountId, item.portfolioId).forEach(id => known.add(id));
            if (isAutoSyncEnabled() && !readImportedFlag(item.accountId, item.portfolioId)) {
              // Freshly linked: import ALL closed deals once (full history).
              // No 24h pre-fetch — the full-range walk already covers it;
              // fetching both back-to-back just doubles the wait.
              const ok = await runInitialHistoryImport(
                item,
                symbols,
                symbolNames,
                known,
                trade => tradeAddedRef.current?.(trade),
                tradesAddedBatchRef.current,
                (count, name) => syncedRef.current?.(count, name)
              );
              if (ok) seededRef.current.add(item.scope);
              continue;
            }
            const seedDeals = await svc.getClosedDeals(
              item.accountId,
              Date.now() - LOOKBACK_MS,
              undefined,
              item.isDemo,
              digitsById
            );
            if (cancelled) return;
            seedDeals.forEach(deal => known.add(Number(deal.dealId)));
            seededRef.current.add(item.scope);
            continue;
          }

          const deals = await svc.getClosedDeals(
            item.accountId,
            Date.now() - LOOKBACK_MS,
            undefined,
            item.isDemo,
            digitsById
          );
          if (cancelled) return;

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
        setSyncStatus({ importing: false, portfolioId: null });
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
