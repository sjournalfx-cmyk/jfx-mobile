import { useCallback, useRef } from 'react';
import { Portfolio, MAX_PORTFOLIOS } from '../types';
import { findReusableCtraderPortfolio, nextCtraderPortfolioName } from '../lib/portfolioCreation';
import { useToast } from '../components/ui/Toast';

export interface GatePortfolioInput {
  name: string;
  description?: string;
  purpose?: Portfolio['purpose'];
  source?: Portfolio['source'];
  startingBalance?: number;
  currency?: string;
}

interface UseGateConnectOptions {
  isDemoMode?: boolean;
  portfolios?: Portfolio[];
  canAddPortfolio?: boolean;
  onSelectPortfolioId?: (id: string) => void;
  onAddPortfolio?: (input: GatePortfolioInput) => Promise<Portfolio>;
  onViewChange: (view: string) => void;
}

/**
 * Shared "Ready for the next step?" → Connect cTrader action. Used by both
 * the in-app connection gate and the final onboarding gate: adopt an unlinked
 * cTrader portfolio or create one, make it active, and open its connector.
 */
export const useGateConnect = ({
  isDemoMode,
  portfolios,
  canAddPortfolio,
  onSelectPortfolioId,
  onAddPortfolio,
  onViewChange,
}: UseGateConnectOptions) => {
  const { addToast } = useToast();
  const connectingCtraderRef = useRef(false);

  return useCallback(async () => {
    if (connectingCtraderRef.current) return;
    if (isDemoMode) {
      addToast({ type: 'info', title: 'Demo mode', message: 'Switch back to your real journal before connecting accounts.', duration: 5000 });
      return;
    }
    const existing = findReusableCtraderPortfolio(portfolios || []);
    if (existing) {
      onSelectPortfolioId?.(existing.id);
      onViewChange('ea-setup');
      return;
    }
    if (!onAddPortfolio) {
      addToast({ type: 'error', title: 'Portfolios unavailable', message: 'Try again in a moment — the portfolio service is still loading.', duration: 5000 });
      return;
    }
    if (!canAddPortfolio) {
      addToast({
        type: 'warning',
        title: 'Portfolio slots full',
        message: `All ${MAX_PORTFOLIOS} portfolio slots are used. Remove one in Portfolios, then connect again.`,
        duration: 7000,
      });
      return;
    }
    connectingCtraderRef.current = true;
    try {
      await onAddPortfolio({ name: nextCtraderPortfolioName(portfolios || []), source: 'ctrader', purpose: 'Journal' });
      // App routes to the connector itself (viewAfterPortfolioCreate → ea-setup).
    } catch (e: any) {
      addToast({ type: 'error', title: 'Could not create portfolio', message: e?.message || 'Try again in a moment.', duration: 6000 });
    } finally {
      connectingCtraderRef.current = false;
    }
  }, [isDemoMode, portfolios, canAddPortfolio, onSelectPortfolioId, onAddPortfolio, onViewChange, addToast]);
};
