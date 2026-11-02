import { useMemo } from 'react';
import type { CtraderPosition } from '../services/ctraderService';
import { useCtraderLive } from '../lib/ctraderLiveStore';

export interface UseCtraderOpenPositionsResult {
  positions: CtraderPosition[];
  isLoading: boolean;
  error: string | null;
}

/**
 * Read-only open positions for one cTrader account. Backed by the shared
 * live store so the Quotes watchlist, Trade tab, and any other consumer
 * share one poll/stream instead of racing their own requests.
 */
export const useCtraderOpenPositions = (
  ctidAccountId: string | number | null | undefined,
  isDemo: boolean
): UseCtraderOpenPositionsResult => {
  const numericAccountId = useMemo(() => {
    const n = Number(ctidAccountId);
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [ctidAccountId]);

  const snapshot = useCtraderLive(numericAccountId, isDemo);

  return {
    positions: snapshot?.positions ?? [],
    isLoading: numericAccountId !== null && snapshot === null,
    error: snapshot?.error ?? null,
  };
};
