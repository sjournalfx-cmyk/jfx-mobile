import { describe, it, expect } from 'vitest';
import {
  viewAfterPortfolioCreate,
  findReusableCtraderPortfolio,
  nextCtraderPortfolioName,
  nextAgentPortfolioName,
} from '../lib/portfolioCreation';
import type { Portfolio } from '../types';
import { DESKTOP_BRIDGE_ENABLED } from '../config/features';

const portfolio = (overrides: Partial<Portfolio> = {}): Portfolio => ({
  id: 'p1',
  name: 'Default Portfolio',
  source: 'manual',
  isDefault: true,
  createdAt: '2020-01-01T00:00:00.000Z',
  ...overrides,
});

describe('viewAfterPortfolioCreate', () => {
  it('routes cTrader portfolios straight to the connector', () => {
    expect(viewAfterPortfolioCreate('ctrader')).toBe('ea-setup');
  });

  it('keeps manual portfolios in place', () => {
    expect(viewAfterPortfolioCreate('manual')).toBeNull();
    expect(viewAfterPortfolioCreate(undefined)).toBeNull();
  });

  it('routes agent portfolios to Home', () => {
    expect(viewAfterPortfolioCreate('agent')).toBe('dashboard');
  });

  it('keeps the bridge jump gated behind the feature flag', () => {
    if (DESKTOP_BRIDGE_ENABLED) {
      expect(viewAfterPortfolioCreate('bridge')).toBe('ea-setup');
    } else {
      expect(viewAfterPortfolioCreate('bridge')).toBeNull();
    }
  });
});

describe('findReusableCtraderPortfolio', () => {
  it('finds an unlinked cTrader portfolio', () => {
    const linked = portfolio({ id: 'linked', source: 'ctrader', accounts: [{ provider: 'ctrader', externalAccountId: '1' }] });
    const reusable = portfolio({ id: 'unlinked', name: 'cTrader', source: 'ctrader' });
    expect(findReusableCtraderPortfolio([portfolio(), linked, reusable])?.id).toBe('unlinked');
  });

  it('ignores manual and bridge portfolios', () => {
    const list = [portfolio(), portfolio({ id: 'b', source: 'bridge' })];
    expect(findReusableCtraderPortfolio(list)).toBeUndefined();
  });

  it('ignores cTrader portfolios that already hold an account', () => {
    const list = [
      portfolio({
        id: 'linked',
        source: 'ctrader',
        accounts: [{ provider: 'ctrader', externalAccountId: '42' }],
      }),
    ];
    expect(findReusableCtraderPortfolio(list)).toBeUndefined();
  });
});

describe('nextCtraderPortfolioName', () => {
  it('uses the bare name when free', () => {
    expect(nextCtraderPortfolioName([portfolio()])).toBe('cTrader');
  });

  it('increments past taken names (case-insensitive)', () => {
    const list = [portfolio({ name: 'my journal' }), portfolio({ name: 'ctrader' })];
    expect(nextCtraderPortfolioName(list)).toBe('cTrader 2');
    const list2 = [
      portfolio({ name: 'cTrader' }),
      portfolio({ name: 'ctrader 2' }),
    ];
    expect(nextCtraderPortfolioName(list2)).toBe('cTrader 3');
  });
});

describe('nextAgentPortfolioName', () => {
  it('uses the bare name when free', () => {
    expect(nextAgentPortfolioName([portfolio()])).toBe('Agent');
  });

  it('increments past taken names (case-insensitive)', () => {
    expect(nextAgentPortfolioName([portfolio({ name: 'agent' })])).toBe('Agent 2');
    const list2 = [portfolio({ name: 'Agent' }), portfolio({ name: 'Agent 2' })];
    expect(nextAgentPortfolioName(list2)).toBe('Agent 3');
  });
});
