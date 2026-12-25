import { useEffect, useState } from 'react';

export interface CtraderQuoteSymbol {
  symbolId: number;
  symbolName: string;
  digits?: number;
  description?: string;
  /** Raw cTrader volume constraints in volume cents (10^7 = 1.0 lot). */
  minVolume?: number;
  maxVolume?: number;
  stepVolume?: number;
}

interface UseCtraderSymbolsResult {
  isDemo: boolean;
  symbols: CtraderQuoteSymbol[];
  isLoading: boolean;
  error: string | null;
  reload: () => void;
}

interface SymbolsCacheEntry {
  symbols: CtraderQuoteSymbol[];
  isDemo: boolean;
  at: number;
}

const SYMBOLS_FRESH_MS = 2 * 60 * 1000;
const symbolsCache = new Map<number, SymbolsCacheEntry>();
const pendingLoads = new Map<number, Promise<SymbolsCacheEntry>>();

export function clearSymbolsCache(): void {
  symbolsCache.clear();
  pendingLoads.clear();
}

if (typeof window !== 'undefined') {
  window.addEventListener('ctrader_auth_logout', () => {
    clearSymbolsCache();
  });
}

const loadSymbols = (accountId: number, forceAccounts: boolean = false): Promise<SymbolsCacheEntry> => {
  const pending = pendingLoads.get(accountId);
  if (pending) return pending;

  const load = (async (): Promise<SymbolsCacheEntry> => {
    const svc = await import('../services/ctraderService');
    let demo = true;
    try {
      const accs = await svc.getAccountsCached(forceAccounts);
      const match = (accs || []).find((a: any) => Number(a.ctidTraderAccountId) === accountId);
      if (match) demo = Boolean((match as any).isDemo);
    } catch {
      /* account list best-effort; default to demo socket */
    }

    const list = await svc.getCachedSymbolsList(accountId, demo);
    const finitePos = (v: unknown): number | undefined => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? n : undefined;
    };
    const symbols: CtraderQuoteSymbol[] = (list || [])
      .map((s: any) => ({
        symbolId: Number(s.symbolId ?? s.id),
        symbolName: String(s.symbolName ?? s.name ?? `ID ${s.symbolId ?? s.id}`),
        digits: s.digits !== undefined && s.digits !== null && s.digits !== '' ? Number(s.digits) : undefined,
        description: s.description ? String(s.description) : undefined,
        minVolume: finitePos(s.minVolume),
        maxVolume: finitePos(s.maxVolume),
        stepVolume: finitePos(s.stepVolume),
      }))
      .filter((s: CtraderQuoteSymbol) => Number.isFinite(s.symbolId) && s.symbolName)
      .sort((a: CtraderQuoteSymbol, b: CtraderQuoteSymbol) => a.symbolName.localeCompare(b.symbolName));

    const entry: SymbolsCacheEntry = { symbols, isDemo: demo, at: Date.now() };
    symbolsCache.set(accountId, entry);
    return entry;
  })().finally(() => {
    pendingLoads.delete(accountId);
  });

  pendingLoads.set(accountId, load);
  return load;
};

/**
 * Shared cTrader symbol loading: resolves demo/live from the account list,
 * then loads the account's symbols. Results are cached per account so tab
 * switches paint instantly and refresh in the background.
 */
export const useCtraderSymbols = (ctidAccountId?: string | null): UseCtraderSymbolsResult => {
  const numericAccountId = Number(ctidAccountId);
  const validAccountId = Number.isFinite(numericAccountId) && numericAccountId > 0 ? numericAccountId : null;

  const initial = validAccountId !== null ? symbolsCache.get(validAccountId) : undefined;
  const [isDemo, setIsDemo] = useState(initial?.isDemo ?? true);
  const [symbols, setSymbols] = useState<CtraderQuoteSymbol[]>(initial?.symbols ?? []);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadSignal, setReloadSignal] = useState(0);

  useEffect(() => {
    let cancelled = false;
    if (validAccountId === null) {
      setSymbols([]);
      setError(null);
      setIsLoading(false);
      return;
    }

    const cached = symbolsCache.get(validAccountId);
    if (cached) {
      setSymbols(cached.symbols);
      setIsDemo(cached.isDemo);
      setError(null);
    } else {
      setSymbols([]);
      setError(null);
    }

    const isFresh = !!cached && Date.now() - cached.at < SYMBOLS_FRESH_MS;
    if (isFresh && reloadSignal === 0) {
      setIsLoading(false);
      return;
    }

    setIsLoading(!cached);
    loadSymbols(validAccountId, reloadSignal > 0)
      .then((entry) => {
        if (cancelled) return;
        setSymbols(entry.symbols);
        setIsDemo(entry.isDemo);
        setError(null);
      })
      .catch((e: any) => {
        if (!cancelled) setError(e?.message || 'Could not load symbols. Reconnect cTrader and retry.');
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [validAccountId, reloadSignal]);

  return {
    isDemo,
    symbols,
    isLoading,
    error,
    reload: () => setReloadSignal((s) => s + 1),
  };
};
