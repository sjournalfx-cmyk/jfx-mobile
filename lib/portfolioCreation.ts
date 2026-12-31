import type { Portfolio, PortfolioSource } from '../types';
import { DESKTOP_BRIDGE_ENABLED } from '../config/features';

export type ViewAfterPortfolioCreate = 'log-trade' | 'ea-setup' | 'dashboard' | null;

/**
 * Where to land after creating a portfolio.
 *
 * Manual portfolios stay where they were. cTrader portfolios go straight to
 * the connector (the Ready-for-the-next-step gate replaced the chooser hop);
 * the bridge keeps its old connector jump only while the feature is enabled.
 * Agent portfolios land on Home (the Agent status / activity view).
 */
export const viewAfterPortfolioCreate = (
  source: PortfolioSource | undefined,
): ViewAfterPortfolioCreate => {
  if (source === 'ctrader') return 'ea-setup';
  if (source === 'bridge' && DESKTOP_BRIDGE_ENABLED) return 'ea-setup';
  if (source === 'agent') return 'dashboard';
  return null;
};

/**
 * A cTrader portfolio that exists but holds no linked account can adopt a new
 * connection instead of stacking up empty slots.
 */
export const findReusableCtraderPortfolio = (
  portfolios: Portfolio[] = [],
): Portfolio | undefined =>
  portfolios.find((p) => p.source === 'ctrader' && !(p.accounts && p.accounts.length));

/** Auto-name for a fresh cTrader portfolio: "cTrader", "cTrader 2", … */
export const nextCtraderPortfolioName = (
  portfolios: Portfolio[] = [],
): string => {
  const base = 'cTrader';
  const taken = new Set(portfolios.map((p) => (p.name || '').trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base} ${i}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${base} ${Date.now()}`;
};

/** Auto-name for a fresh Agent portfolio: "Agent", "Agent 2", … */
export const nextAgentPortfolioName = (
  portfolios: Portfolio[] = [],
): string => {
  const base = 'Agent';
  const taken = new Set(portfolios.map((p) => (p.name || '').trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${base} ${i}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${base} ${Date.now()}`;
};
