import { describe, it, expect } from 'vitest';
import {
  getContractSize,
  toHumanPrice,
  calculateLivePositionProfit,
} from './ctraderPnl';

describe('ctraderPnl', () => {
  describe('getContractSize', () => {
    it('returns 100,000 for standard forex pairs', () => {
      expect(getContractSize('EURUSD')).toBe(100000);
      expect(getContractSize('GBPUSD')).toBe(100000);
      expect(getContractSize('USDJPY')).toBe(100000);
    });

    it('returns 100 for Gold / XAUUSD', () => {
      expect(getContractSize('XAUUSD')).toBe(100);
      expect(getContractSize('GOLD')).toBe(100);
    });

    it('returns 1 for indices and crypto', () => {
      expect(getContractSize('US30')).toBe(1);
      expect(getContractSize('NAS100')).toBe(1);
      expect(getContractSize('BTCUSD')).toBe(1);
    });
  });

  describe('toHumanPrice', () => {
    it('scales ProtoOA wire integers by 100000 regardless of display digits', () => {
      expect(toHumanPrice(108542, 5)).toBeCloseTo(1.08542, 5);
      expect(toHumanPrice(15235000, 3)).toBeCloseTo(152.35, 3);
      expect(toHumanPrice(265050000, 2)).toBeCloseTo(2650.50, 2);
    });

    it('handles undefined or null gracefully', () => {
      expect(toHumanPrice(undefined, 5)).toBeUndefined();
      expect(toHumanPrice(null, 5)).toBeUndefined();
    });
  });

  describe('calculateLivePositionProfit', () => {
    it('calculates live profit for BUY EURUSD when price moves up', () => {
      const pos = {
        symbol: 'EURUSD',
        tradeSide: 'buy',
        volume: 0.10, // 0.10 lots = 10,000 units
        openPrice: 1.08500,
        profit: 0,
        swap: 0,
        commission: 0,
      };
      // Live bid moves to 1.08542 (+4.2 pips)
      const res = calculateLivePositionProfit(pos, 108542, 108552, 5);
      expect(res.currentPrice).toBeCloseTo(1.08542, 5);
      // 0.00042 * 10,000 = +4.20 USD
      expect(res.liveProfit).toBeCloseTo(4.20, 2);
      expect(res.floating).toBeCloseTo(4.20, 2);
      expect(res.formattedOpenPrice).toBe('1.08500');
      expect(res.formattedCurrentPrice).toBe('1.08542');
    });

    it('calculates live loss for BUY EURUSD when price moves down', () => {
      const pos = {
        symbol: 'EURUSD',
        tradeSide: 'buy',
        volume: 0.10,
        openPrice: 1.08500,
      };
      // Live bid moves to 1.08470 (-3.0 pips)
      const res = calculateLivePositionProfit(pos, 108470, 108480, 5);
      expect(res.currentPrice).toBeCloseTo(1.08470, 5);
      // -0.00030 * 10,000 = -3.00 USD
      expect(res.liveProfit).toBeCloseTo(-3.00, 2);
      expect(res.floating).toBeCloseTo(-3.00, 2);
    });

    it('calculates live profit for SELL EURUSD when price moves down', () => {
      const pos = {
        symbol: 'EURUSD',
        tradeSide: 'sell',
        volume: 0.20, // 20,000 units
        openPrice: 1.08500,
      };
      // Live ask moves to 1.08450 (-5.0 pips) -> sell closes at ask
      const res = calculateLivePositionProfit(pos, 108440, 108450, 5);
      expect(res.currentPrice).toBeCloseTo(1.08450, 5);
      // (1.08500 - 1.08450) * 20,000 = +10.00 USD
      expect(res.liveProfit).toBeCloseTo(10.00, 2);
      expect(res.floating).toBeCloseTo(10.00, 2);
    });

    it('calculates live profit for Gold (XAUUSD)', () => {
      const pos = {
        symbol: 'XAUUSD',
        tradeSide: 'buy',
        volume: 0.05, // 0.05 lots * 100 = 5 oz
        openPrice: 2650.00,
      };
      // Live bid moves to 2652.50 (+2.50) in 10^5 wire scale
      const res = calculateLivePositionProfit(pos, 265250000, 265280000, 2);
      expect(res.currentPrice).toBeCloseTo(2652.50, 2);
      // 2.50 * 5 oz = +12.50 USD
      expect(res.liveProfit).toBeCloseTo(12.50, 2);
      expect(res.floating).toBeCloseTo(12.50, 2);
    });

    it('incorporates swap and commission into floating P&L', () => {
      const pos = {
        symbol: 'EURUSD',
        tradeSide: 'buy',
        volume: 0.10,
        openPrice: 1.08500,
        swap: -0.50,
        commission: -0.60,
      };
      const res = calculateLivePositionProfit(pos, 108542, 108552, 5);
      expect(res.liveProfit).toBeCloseTo(4.20, 2);
      // 4.20 - 0.50 - 0.60 = 3.10
      expect(res.floating).toBeCloseTo(3.10, 2);
    });

    it('falls back to server profit and open price if no spot ticks yet', () => {
      const pos = {
        symbol: 'EURUSD',
        tradeSide: 'buy',
        volume: 0.10,
        openPrice: 1.08500,
        profit: 2.50,
        swap: 0,
        commission: 0,
      };
      const res = calculateLivePositionProfit(pos, undefined, undefined, 5);
      expect(res.currentPrice).toBe(1.08500);
      expect(res.liveProfit).toBe(2.50);
      expect(res.floating).toBe(2.50);
    });

    it('normalizes openPrice if passed as a scaled wire integer', () => {
      const pos = {
        symbol: 'EURUSD',
        tradeSide: 'buy',
        volume: 0.10,
        openPrice: 108500, // scaled wire integer instead of 1.08500
        profit: 0,
      };
      const res = calculateLivePositionProfit(pos, 108542, 108552, 5);
      expect(res.currentPrice).toBeCloseTo(1.08542, 5);
      expect(res.liveProfit).toBeCloseTo(4.20, 2);
      expect(res.formattedOpenPrice).toBe('1.08500');
    });

    it('uses pos.currentPrice as fallback if live ticks are not yet available', () => {
      const pos = {
        symbol: 'EURUSD',
        tradeSide: 'buy',
        volume: 0.10,
        openPrice: 1.08500,
        currentPrice: 1.08530,
        profit: 3.00,
      };
      const res = calculateLivePositionProfit(pos, undefined, undefined, 5);
      expect(res.currentPrice).toBe(1.08530);
      expect(res.liveProfit).toBe(3.00);
      expect(res.formattedCurrentPrice).toBe('1.08530');
    });
  });
});
