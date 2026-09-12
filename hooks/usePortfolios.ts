import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Portfolio, MAX_PORTFOLIOS } from '../types';
import {
  fetchPortfolios,
  insertPortfolio,
  patchPortfolio,
  deletePortfolioRow,
  reassignTradesPortfolio,
  backfillNullTradesToPortfolio,
} from '../services/dataService';

const cacheKey = (userId: string | null) => `jfx_portfolios_${userId || 'guest'}`;
const activeKey = (userId: string | null) => `jfx_active_portfolio_${userId || 'guest'}`;

const nowIso = () => new Date().toISOString();

export const seedDefaultPortfolio = (): Portfolio => ({
  id: 'default',
  name: 'Default Portfolio',
  description: 'Main Trading Journal',
  purpose: 'Journal',
  source: 'manual',
  isDefault: true,
  createdAt: '2020-01-01T00:00:00.000Z', // pinned old so it stays the default after merges
});

const readCache = (userId: string | null): Portfolio[] => {
  try {
    const raw = localStorage.getItem(cacheKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const readActive = (userId: string | null): string | null => {
  try {
    return localStorage.getItem(activeKey(userId));
  } catch {
    return null;
  }
};

/** Oldest non-archived portfolio is the Default (can't be deleted, owns legacy trades). */
export const resolveDefaultId = (list: Portfolio[]): string | null => {
  const live = list.filter(p => !p.isArchived);
  if (!live.length) return null;
  const flagged = live.find(p => p.isDefault);
  if (flagged) return flagged.id;
  return [...live].sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0].id;
};

export const usePortfolios = (userId: string | null) => {
  const [portfolios, setPortfolios] = useState<Portfolio[]>(() => {
    const cached = readCache(userId);
    return cached.length ? cached : [seedDefaultPortfolio()];
  });
  const [activeId, setActiveIdState] = useState<string | null>(() => readActive(userId));
  const [isLoading, setIsLoading] = useState(false);
  const userRef = useRef<string | null>(userId);
  const syncedOnce = useRef(false);

  // Persist cache + active selection per user.
  useEffect(() => {
    try {
      localStorage.setItem(cacheKey(userId), JSON.stringify(portfolios));
    } catch { /* storage blocked */ }
  }, [portfolios, userId]);

  useEffect(() => {
    try {
      if (activeId) localStorage.setItem(activeKey(userId), activeId);
      else localStorage.removeItem(activeKey(userId));
    } catch { /* storage blocked */ }
  }, [activeId, userId]);

  // Reload when the account changes (login / logout / switch).
  useEffect(() => {
    if (userRef.current === userId && syncedOnce.current) return;
    userRef.current = userId;
    syncedOnce.current = false;
    const cached = readCache(userId);
    setPortfolios(cached.length ? cached : [seedDefaultPortfolio()]);
    setActiveIdState(readActive(userId));
    setIsLoading(false);
    void syncWithServer(userId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const syncWithServer = useCallback(async (uid: string | null) => {
    if (!uid || syncedOnce.current) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    syncedOnce.current = true;
    setIsLoading(true);
    try {
      const server = await fetchPortfolios(uid);
      if (!server.length) {
        // First run: provision Default on the server (or adopt local customs).
        const local = readCache(uid).filter(p => !p.isArchived && p.id !== 'default');
        let list: Portfolio[];
        if (local.length) {
          const pushed: Portfolio[] = [];
          for (const p of local) {
            try {
              pushed.push(await insertPortfolio(uid, { ...p, isDefault: false }));
            } catch {
              pushed.push(p); // stays local-only until next sync
            }
          }
          try {
            const def = await insertPortfolio(uid, { ...seedDefaultPortfolio(), id: undefined, isDefault: true });
            list = [def, ...pushed];
          } catch {
            list = [seedDefaultPortfolio(), ...pushed];
          }
        } else {
          try {
            const def = await insertPortfolio(uid, { ...seedDefaultPortfolio(), id: undefined, isDefault: true });
            list = [def];
          } catch {
            list = [seedDefaultPortfolio()];
          }
        }
        setPortfolios(list);
        const defId = resolveDefaultId(list);
        if (defId) {
          await backfillNullTradesToPortfolio(uid, defId);
          setActiveIdState(prev => prev || defId);
        }
      } else {
        // Server wins; keep local-only rows (created offline) alongside.
        const serverIds = new Set(server.map(p => p.id));
        const localOnly = readCache(uid).filter(p => !serverIds.has(p.id) && !p.isArchived);
        // Flush offline-created rows to the server (client UUIDs stay stable).
        const flushed: Portfolio[] = [];
        for (const p of localOnly) {
          if (p.id === 'default') continue; // seed superseded by real Default
          try {
            flushed.push(await insertPortfolio(uid, p));
          } catch {
            flushed.push(p);
          }
        }
        const merged = [...server, ...flushed];
        // Collapse duplicate defaults: if the seed survived and server has a
        // real default, drop the seed.
        const realDefault = merged.find(p => p.id !== 'default' && p.isDefault) || merged.find(p => p.id !== 'default');
        const finalList = realDefault ? merged.filter(p => p.id !== 'default') : merged;
        setPortfolios(finalList);
        const defId = resolveDefaultId(finalList);
        if (defId) {
          await backfillNullTradesToPortfolio(uid, defId);
          setActiveIdState(prev => (prev && finalList.some(p => p.id === prev) ? prev : defId));
        }
      }
    } catch {
      // PORTFOLIO_OFFLINE or network: local cache keeps the UI working.
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void syncWithServer(userId);
  }, [userId, syncWithServer]);

  const defaultId = useMemo(() => resolveDefaultId(portfolios), [portfolios]);
  const livePortfolios = useMemo(() => portfolios.filter(p => !p.isArchived), [portfolios]);
  const canAdd = livePortfolios.length < MAX_PORTFOLIOS;
  const activePortfolio: Portfolio | null = useMemo(
    () => portfolios.find(p => p.id === activeId && !p.isArchived)
      || portfolios.find(p => p.id === defaultId)
      || livePortfolios[0]
      || null,
    [portfolios, activeId, defaultId, livePortfolios]
  );
  const activePortfolioId = activePortfolio?.id || null;

  const setActiveId = useCallback((id: string) => setActiveIdState(id), []);

  const addPortfolio = useCallback(async (input: {
    name: string;
    description?: string;
    purpose?: Portfolio['purpose'];
    source?: Portfolio['source'];
    startingBalance?: number;
    currency?: string;
  }): Promise<Portfolio> => {
    const name = (input.name || '').trim().slice(0, 80);
    if (!name) {
      const err = new Error('Name your portfolio first.');
      (err as any).code = 'PORTFOLIO_NAME_REQUIRED';
      throw err;
    }
    if (!canAdd) {
      const err = new Error(`Portfolio slots full (${MAX_PORTFOLIOS}/${MAX_PORTFOLIOS}). Archive one to make room.`);
      (err as any).code = 'PORTFOLIO_LIMIT';
      throw err;
    }
    const draft: Portfolio = {
      id: (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
        ? crypto.randomUUID()
        : `local_${Date.now()}_${Math.floor(Math.random() * 1e6)}`,
      name,
      description: (input.description || '').trim().slice(0, 280) || undefined,
      purpose: input.purpose || 'Journal',
      source: input.source || 'manual',
      startingBalance: input.startingBalance,
      currency: input.currency,
      createdAt: nowIso(),
    };
    setPortfolios(prev => [...prev, draft]);
    setActiveIdState(draft.id);
    if (userId) {
      try {
        const saved = await insertPortfolio(userId, draft);
        // Server may normalize (or mint its own id if ours was non-UUID).
        setPortfolios(prev => prev.map(p => (p.id === draft.id ? { ...saved, createdAt: draft.createdAt } : p)));
        setActiveIdState(prev => (prev === draft.id ? saved.id : prev));
        return { ...saved, createdAt: draft.createdAt };
      } catch {
        // stays local-only; flushed on next sync
      }
    }
    return draft;
  }, [canAdd, userId]);

  const updatePortfolio = useCallback(async (id: string, patch: Partial<Portfolio>) => {
    const { id: _drop, isDefault: _keep, createdAt: _pin, ...safe } = patch;
    setPortfolios(prev => prev.map(p => (p.id === id ? { ...p, ...safe, updatedAt: nowIso() } : p)));
    if (userId && id !== 'default') {
      try {
        await patchPortfolio(id, safe);
      } catch { /* local-only for now */ }
    }
  }, [userId]);

  /**
   * Delete a portfolio. Trades are reassigned to Default first (server +
   * caller remaps local trade state via the returned ids).
   */
  const removePortfolio = useCallback(async (id: string): Promise<{ from: string; to: string | null }> => {
    const target = portfolios.find(p => p.id === id);
    if (!target || target.isDefault || id === defaultId) {
      const err = new Error('The Default portfolio cannot be deleted.');
      (err as any).code = 'PORTFOLIO_DEFAULT_LOCKED';
      throw err;
    }
    const to = defaultId;
    if (userId) {
      try {
        if (to) await reassignTradesPortfolio(userId, id, to);
        if (id !== 'default') await deletePortfolioRow(id);
      } catch { /* local state still updates; server reconciles next sync */ }
    }
    setPortfolios(prev => prev.filter(p => p.id !== id));
    setActiveIdState(prev => (prev === id ? to : prev));
    return { from: id, to };
  }, [portfolios, defaultId, userId]);

  /** True when an external account is already linked to another portfolio. */
  const findLinkCollision = useCallback((provider: string, externalAccountId: string, excludeId?: string) => {
    const needle = `${provider}:${externalAccountId}`.toLowerCase();
    return portfolios.find(p =>
      p.id !== excludeId &&
      !p.isArchived &&
      (p.accounts || []).some(a =>
        `${a.provider}:${a.externalAccountId || ''}`.toLowerCase() === needle
      )
    ) || null;
  }, [portfolios]);

  return {
    portfolios: livePortfolios,
    allPortfolios: portfolios,
    activePortfolio,
    activePortfolioId,
    defaultId,
    canAdd,
    maxPortfolios: MAX_PORTFOLIOS,
    isLoading,
    setActiveId,
    addPortfolio,
    updatePortfolio,
    removePortfolio,
    findLinkCollision,
    refresh: () => syncWithServer(userId),
  };
};
