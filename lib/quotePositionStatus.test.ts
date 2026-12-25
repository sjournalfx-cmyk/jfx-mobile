import { describe, it, expect } from 'vitest';
import { computePositionStatusBySymbol } from './ctraderPnl';

const eurusd = (overrides: Record<string, unknown> = {}) => ({
  symbolId: 1,
  symbol: 'EURUSD',
  tradeSide: 'buy',
  volume: 0.1,
  openPrice: 1.085,
  profit: 0,
  swap: 0,
  commission: 0,
  ...overrides,
});

const digits = new Map<number, number>([[1, 5]]);

describe('computePositionStatusBySymbol', () => {
  it('marks a symbol in profit when the buy position is up', () => {
    const statuses = computePositionStatusBySymbol([eurusd()], { '1': { bid: 108542, ask: 108552 } }, digits);
    expect(statuses[1]).toBe('profit');
  });

  it('marks a symbol in loss when the buy position is down', () => {
    const statuses = computePositionStatusBySymbol([eurusd()], { '1': { bid: 108470, ask: 108480 } }, digits);
    expect(statuses[1]).toBe('loss');
  });

  it('aggregates every open position on the same symbol (net positive)', () => {
    const buy = eurusd(); // +4.20
    const sell = eurusd({ tradeSide: 'sell', volume: 0.05 }); // -2.60
    const statuses = computePositionStatusBySymbol([buy, sell], { '1': { bid: 108542, ask: 108552 } }, digits);
    expect(statuses[1]).toBe('profit');
  });

  it('aggregates every open position on the same symbol (net negative)', () => {
    const buy = eurusd(); // +4.20
    const sell = eurusd({ tradeSide: 'sell' }); // -5.20
    const statuses = computePositionStatusBySymbol([buy, sell], { '1': { bid: 108542, ask: 108552 } }, digits);
    expect(statuses[1]).toBe('loss');
  });

  it('omits symbols without open positions', () => {
    const statuses = computePositionStatusBySymbol([], { '1': { bid: 108542, ask: 108552 } }, digits);
    expect(statuses).toEqual({});
  });

  it('omits break-even symbols', () => {
    const statuses = computePositionStatusBySymbol([eurusd()], { '1': { bid: 108500, ask: 108500 } }, digits);
    expect(statuses[1]).toBeUndefined();
  });

  it('falls back to the server profit when no spot tick is available', () => {
    const winner = computePositionStatusBySymbol([eurusd({ profit: 2.5 })], {}, digits);
    expect(winner[1]).toBe('profit');
    const loser = computePositionStatusBySymbol([eurusd({ profit: -2.5 })], {}, digits);
    expect(loser[1]).toBe('loss');
  });

  it('ignores positions without a valid symbolId', () => {
    const statuses = computePositionStatusBySymbol([eurusd({ symbolId: undefined })], { '1': { bid: 108542, ask: 108552 } }, digits);
    expect(statuses).toEqual({});
  });

  it('infers digits from the symbol name when the map has no entry', () => {
    const gold = { symbolId: 77, symbol: 'XAUUSD', tradeSide: 'buy', volume: 0.05, openPrice: 2650 };
    const statuses = computePositionStatusBySymbol([gold], { '77': { bid: 265250000, ask: 265280000 } });
    expect(statuses[77]).toBe('profit');
  });
});
