import { describe, it, expect } from 'vitest';
import { getPipSize, repairCtraderTradeDirections } from './tradeDirectionRepair';
import { Trade } from '../types';

describe('tradeDirectionRepair', () => {
  it('correctly calculates pip size for indices like GER40 to match cTrader (0.1 points per pip)', () => {
    expect(getPipSize('GER40')).toBe(0.1);
    expect(getPipSize('DE40')).toBe(0.1);
    expect(getPipSize('US30')).toBe(0.1);
    expect(getPipSize('NAS100')).toBe(0.1);
    expect(getPipSize('EURUSD')).toBe(0.0001);
    expect(getPipSize('USDJPY')).toBe(0.01);
    expect(getPipSize('XAUUSD')).toBe(0.01);
  });

  it('calculates the exact cTrader pip movement of -14439.4 for GER40 trade DID25297536', () => {
    const entry = 25091.64;
    const exit = 26535.58;
    const pipSize = getPipSize('GER40');

    // For a Short trade:
    const shortPips = (entry - exit) / pipSize;
    expect(shortPips).toBeCloseTo(-14439.4, 1);
  });

  it('repairs inverted GER40 trade direction from Long to Short', () => {
    const invertedTrade: Partial<Trade> = {
      id: 'trade-ger40',
      pair: 'GER40',
      direction: 'Long',
      entryPrice: 25091.64,
      exitPrice: 26535.58,
      pnl: -16.81,
      lots: 0.01,
      tags: ['cTrader'],
      notes: 'Synced from cTrader. Deal #25297536',
    };

    const { trades, changed } = repairCtraderTradeDirections([invertedTrade as Trade]);
    expect(changed.length).toBe(1);
    expect(trades[0].direction).toBe('Short');
  });

  it('repairs inverted cTrader trade even if tags are lowercase or in notes', () => {
    const tradeWithNotes: Partial<Trade> = {
      id: 'trade-notes',
      pair: 'GER40',
      direction: 'Long',
      entryPrice: 25091.64,
      exitPrice: 26535.58,
      pnl: -16.81,
      lots: 0.01,
      tags: [],
      notes: 'Synced from cTrader. Deal #25297536',
    };

    const { trades, changed } = repairCtraderTradeDirections([tradeWithNotes as Trade]);
    expect(changed.length).toBe(1);
    expect(trades[0].direction).toBe('Short');
  });

  it('does not alter legitimate winning trades', () => {
    const winningTrade: Partial<Trade> = {
      id: 'trade-win',
      pair: 'GER40',
      direction: 'Long',
      entryPrice: 25000.00,
      exitPrice: 25500.00,
      pnl: 50.00,
      lots: 0.01,
      tags: ['cTrader'],
    };

    const { trades, changed } = repairCtraderTradeDirections([winningTrade as Trade]);
    expect(changed.length).toBe(0);
    expect(trades[0].direction).toBe('Long');
  });
});
