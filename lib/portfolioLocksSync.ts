import {
  normalizePortfolioLocks,
  readPortfolioLocks,
  writePortfolioLocks,
  type PortfolioLocks,
} from './tradingLocks';

/**
 * Single cloud/local merge for trading locks (previously copy-pasted in
 * TradingLocks, CtraderTradeTab and CtraderQuickTradeBar, where the copies
 * could diverge). Cloud is the source of truth and the newest `updatedAt`
 * wins; the local stamp is server time after a successful save so a skewed
 * device clock cannot shadow newer cloud locks forever.
 *
 * `isStale` lets screens with an in-flight-edit guard (TradingLocks'
 * persistSeq) abort without clobbering a change made during the load.
 */
const hasConfiguredLocks = (locks: PortfolioLocks): boolean =>
  locks.pairWhitelist.enabled ||
  locks.maxTrades.enabled ||
  locks.lotGuard.enabled ||
  !!locks.pairWhitelist.pendingChange ||
  !!locks.maxTrades.pendingChange ||
  !!locks.lotGuard.pendingChange ||
  locks.pairWhitelist.symbolIds.length > 0 ||
  locks.lotGuard.minLots !== undefined ||
  locks.lotGuard.maxLots !== undefined ||
  locks.maxTrades.maxPerDay !== 2;

export const loadAndSyncPortfolioLocks = async (
  portfolioId: string | null | undefined,
  opts?: { isStale?: () => boolean }
): Promise<PortfolioLocks> => {
  const local = readPortfolioLocks(portfolioId);
  if (!portfolioId || portfolioId === 'default') return local;
  try {
    const m = await import('../services/dataService');
    const remote = await m.dataService.loadPortfolioLocks(portfolioId);
    if (opts?.isStale?.()) return readPortfolioLocks(portfolioId);
    if (!remote) {
      if (hasConfiguredLocks(local)) {
        const ts = await m.dataService.savePortfolioLocks(portfolioId, local).catch(() => null);
        if (ts && !opts?.isStale?.()) writePortfolioLocks(portfolioId, local, ts);
      }
      return readPortfolioLocks(portfolioId);
    }
    const currentLocal = readPortfolioLocks(portfolioId);
    const remoteAt = Date.parse(remote.updatedAt || '') || 0;
    const localAt = Date.parse(currentLocal.updatedAt || '') || 0;
    if (remoteAt > localAt) {
      const normalized = normalizePortfolioLocks(remote);
      writePortfolioLocks(portfolioId, normalized);
      return normalized;
    }
    if (localAt > remoteAt) {
      const ts = await m.dataService.savePortfolioLocks(portfolioId, currentLocal).catch(() => null);
      if (ts && !opts?.isStale?.()) writePortfolioLocks(portfolioId, currentLocal, ts);
      return readPortfolioLocks(portfolioId);
    }
    return currentLocal;
  } catch {
    // Cloud unavailable: keep the local cache.
    return readPortfolioLocks(portfolioId);
  }
};
