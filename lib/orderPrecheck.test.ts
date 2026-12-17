import { describe, expect, it } from 'vitest';
import { estimateRequiredMargin, validateOrderPrecheck } from './orderPrecheck';

const EURUSD_LIMITS = {
  minVolumeLots: 0.01,
  maxVolumeLots: 100,
  stepVolumeLots: 0.01,
  lotSize: 100000,
};

describe('validateOrderPrecheck volume limits', () => {
  it('blocks volume below the minimum', () => {
    const result = validateOrderPrecheck({ volumeLots: 0.005, symbolName: 'EURUSD', symbol: EURUSD_LIMITS });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe('bad_volume');
      expect(result.code).toBe('TRADING_BAD_VOLUME');
      expect(result.message).toBe('Lot size not allowed: min 0.01, max 100, step 0.01.');
    }
  });

  it('blocks volume above the maximum', () => {
    const result = validateOrderPrecheck({ volumeLots: 150, symbolName: 'EURUSD', symbol: EURUSD_LIMITS });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.kind).toBe('bad_volume');
  });

  it('blocks volume that is not a step multiple', () => {
    const result = validateOrderPrecheck({
      volumeLots: 0.015,
      symbolName: 'EURUSD',
      symbol: { ...EURUSD_LIMITS, stepVolumeLots: 0.05 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('Lot size not allowed');
  });

  it('allows a valid step-multiple volume', () => {
    expect(
      validateOrderPrecheck({ volumeLots: 0.1, symbolName: 'EURUSD', symbol: EURUSD_LIMITS }).ok
    ).toBe(true);
  });

  it('skips the check when limits are unknown', () => {
    expect(validateOrderPrecheck({ volumeLots: 0.1, symbolName: 'EURUSD' }).ok).toBe(true);
  });
});

describe('validateOrderPrecheck margin', () => {
  it('blocks 0.10 EURUSD on a $9.84 free margin at 1:100', () => {
    const result = validateOrderPrecheck({
      volumeLots: 0.1,
      symbolName: 'EURUSD',
      symbol: EURUSD_LIMITS,
      freeMargin: 9.84,
      entryPrice: 1.06751,
      leverage: 100,
      depositAsset: 'USD',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe('not_enough_money');
      expect(result.code).toBe('NOT_ENOUGH_MONEY');
      expect(result.message).toBe('Not enough money: free margin too low for 0.10 EURUSD.');
    }
  });

  it('allows the order when free margin covers the estimate', () => {
    expect(
      validateOrderPrecheck({
        volumeLots: 0.01,
        symbolName: 'EURUSD',
        symbol: EURUSD_LIMITS,
        freeMargin: 500,
        entryPrice: 1.06751,
        leverage: 100,
        depositAsset: 'USD',
      }).ok
    ).toBe(true);
  });

  it('skips the margin check when free margin is unknown (broker decides)', () => {
    expect(
      validateOrderPrecheck({
        volumeLots: 0.1,
        symbolName: 'EURUSD',
        symbol: EURUSD_LIMITS,
        entryPrice: 1.06751,
        leverage: 100,
      }).ok
    ).toBe(true);
  });

  it('skips the margin check when no entry price is available', () => {
    expect(
      validateOrderPrecheck({
        volumeLots: 0.1,
        symbolName: 'EURUSD',
        symbol: EURUSD_LIMITS,
        freeMargin: 0,
        leverage: 100,
      }).ok
    ).toBe(true);
  });
});

describe('estimateRequiredMargin', () => {
  it('estimates EURUSD margin in USD', () => {
    const required = estimateRequiredMargin({
      volumeLots: 0.1,
      entryPrice: 1.06751,
      leverage: 100,
      symbolName: 'EURUSD',
      lotSize: 100000,
      depositAsset: 'USD',
    });
    expect(required).toBeCloseTo(106.751);
  });

  it('estimates USDJPY margin from base units', () => {
    // Base is USD (the deposit currency): margin ~ base units / leverage.
    const required = estimateRequiredMargin({
      volumeLots: 0.1,
      entryPrice: 157.262,
      leverage: 100,
      symbolName: 'USDJPY',
      lotSize: 100000,
      depositAsset: 'USD',
    });
    expect(required).toBeCloseTo(100);
  });

  it('returns null when it cannot estimate reliably', () => {
    expect(
      estimateRequiredMargin({ volumeLots: 0.1, entryPrice: 1.1, leverage: 100, symbolName: 'EURCHF', depositAsset: 'USD' })
    ).toBeNull();
    expect(estimateRequiredMargin({ volumeLots: 0.1, symbolName: 'EURUSD' })).toBeNull();
  });
});
