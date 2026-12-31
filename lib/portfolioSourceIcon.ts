import type { ElementType } from 'react';
import { Pencil, Link2, Radio, Bot } from 'lucide-react';
import type { PortfolioSource } from '../types';

/** Icons used on the Portfolios page for each portfolio source. */
export const PORTFOLIO_SOURCE_ICON: Record<PortfolioSource, ElementType> = {
  manual: Pencil,
  ctrader: Link2,
  bridge: Radio,
  agent: Bot,
};

export const portfolioSourceIcon = (source?: string | null): ElementType =>
  PORTFOLIO_SOURCE_ICON[(source as PortfolioSource) || 'manual'] || Pencil;
