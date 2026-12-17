import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildLockBlockContent,
  classifyExecutionFailure,
  notifyElapsedLockChanges,
  notifyLockBlock,
} from './tradingNotifications';
import {
  blankPortfolioLocks,
  LOCK_UNLOCK_COOLDOWN_MS,
  writePortfolioLocks,
} from './tradingLocks';

describe('lock block notifications', () => {
  it('names the rule and explains the concrete block', () => {
    expect(buildLockBlockContent({ rule: 'pairWhitelist', symbolName: 'EURUSD' })).toMatchObject({
      title: 'Trade blocked by Allowed pairs',
      message: 'EURUSD not in allowed pairs',
    });
    expect(
      buildLockBlockContent({ rule: 'maxTrades', context: { maxPerDay: 2, fillsToday: 2 } })
    ).toMatchObject({ title: 'Trade blocked by Max trades per day', message: 'Max 2 trades/day reached (2/2 today)' });
    expect(
      buildLockBlockContent({ rule: 'lotGuard', context: { minLots: 0.01, maxLots: 1, volumeLots: 2 } })
    ).toMatchObject({ title: 'Trade blocked by Lot size limits', message: 'Lot size 2 is outside 0.01–1 lots' });
  });

  it('keeps the count-unavailable explanation', () => {
    const content = buildLockBlockContent({
      rule: 'maxTrades',
      message: "Couldn't confirm today's trade count. Try again in a moment.",
      context: { reason: 'count_unavailable' },
    });
    expect(content.message).toContain("Couldn't confirm today's trade count");
  });

  it('shows an error toast when a block occurs', () => {
    const addToast = vi.fn();
    notifyLockBlock(
      { rule: 'pairWhitelist', symbolName: 'EURUSD' },
      { addToast, browserNotifications: false }
    );
    expect(addToast).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', title: 'Trade blocked by Allowed pairs' })
    );
  });
});

describe('elapsed lock change notifications', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('fires exactly once per elapsed pending change', () => {
    const portfolioId = 'notify-portfolio';
    const locks = blankPortfolioLocks();
    locks.maxTrades = {
      enabled: true,
      maxPerDay: 2,
      unlockRequestedAt: null,
      pendingChange: {
        value: { maxPerDay: 5 },
        requestedAt: new Date(Date.now() - LOCK_UNLOCK_COOLDOWN_MS - 1_000).toISOString(),
      },
    };
    writePortfolioLocks(portfolioId, locks);

    const addToast = vi.fn();
    const first = notifyElapsedLockChanges(portfolioId, addToast);
    expect(first).toHaveLength(1);
    expect(first[0].title).toBe('Lock change now active');
    expect(first[0].message).toBe('Max trades per day is now 5');
    expect(addToast).toHaveBeenCalledTimes(1);

    expect(notifyElapsedLockChanges(portfolioId, addToast)).toHaveLength(0);
    expect(addToast).toHaveBeenCalledTimes(1);
  });
});

describe('execution failure classifier', () => {
  it('maps NOT_ENOUGH_MONEY with symbol and volume', () => {
    const classified = classifyExecutionFailure(
      { code: 'NOT_ENOUGH_MONEY', description: 'Not enough funds' },
      { symbol: 'EURUSD', volume: 0.1 }
    );
    expect(classified.kind).toBe('not_enough_money');
    expect(classified.title).toBe('Not Enough Money / Insufficient Funds');
    expect(classified.message).toBe('Not enough money: free margin too low for 0.10 EURUSD.');
    expect(classified.toastType).toBe('error');
  });

  it('maps TRADING_BAD_VOLUME with min/max/step limits', () => {
    const classified = classifyExecutionFailure(
      { errorCode: 'TRADING_BAD_VOLUME' },
      { symbol: 'EURUSD', volume: 0.015, minVolume: 0.01, maxVolume: 100, stepVolume: 0.05 }
    );
    expect(classified.kind).toBe('bad_volume');
    expect(classified.message).toBe('Lot size not allowed: min 0.01, max 100, step 0.05.');
  });

  it('maps MARKET_CLOSED', () => {
    const classified = classifyExecutionFailure(
      { description: 'MARKET_CLOSED' },
      { symbol: 'EURUSD' }
    );
    expect(classified.kind).toBe('market_closed');
    expect(classified.message).toContain('Market is closed for EURUSD');
  });

  it('maps invalid stops, not-found, disabled and timeout errors', () => {
    expect(classifyExecutionFailure({ code: 'TRADING_BAD_STOPS' }).kind).toBe('invalid_stops');
    expect(classifyExecutionFailure({ code: 'POSITION_NOT_FOUND' }).kind).toBe('position_not_found');
    expect(classifyExecutionFailure({ code: 'ORDER_NOT_FOUND' }).kind).toBe('order_not_found');
    expect(classifyExecutionFailure({ code: 'ACCOUNT_DISABLED' }).kind).toBe('account_disabled');
    expect(
      classifyExecutionFailure({ code: 'TRADING_DISABLED' }, { symbol: 'EURUSD' }).kind
    ).toBe('trading_disabled');
    expect(classifyExecutionFailure(new Error('Request timed out')).kind).toBe('timeout');
    expect(classifyExecutionFailure({ code: 'OFF_QUOTES' }).kind).toBe('off_quotes');
  });

  it('maps unknown errors to "Order rejected: <description>", never success', () => {
    const classified = classifyExecutionFailure({ description: 'Boom goes the broker' });
    expect(classified.kind).toBe('unknown');
    expect(classified.title).toBe('Order Rejected');
    expect(classified.message).toBe('Order rejected: Boom goes the broker');
    expect(classified.toastType).toBe('error');
  });

  it('reads HTTP proxy error shapes (data.errorCode)', () => {
    const classified = classifyExecutionFailure(
      { message: 'cTrader request failed (HTTP 422)', data: { errorCode: 'NOT_ENOUGH_MONEY' } },
      { symbol: 'EURUSD', volume: 0.1 }
    );
    expect(classified.kind).toBe('not_enough_money');
  });
});
