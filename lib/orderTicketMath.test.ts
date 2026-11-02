import { describe, it, expect } from 'vitest';
import { pipSizeFor, priceDistance, evaluateTicketRisk } from './orderTicketMath';

describe('orderTicketMath', () => {
  describe('pipSizeFor', () => {
    it('uses 0.0001 for standard FX pairs', () => {
      expect(pipSizeFor('EURUSD')).toBe(0.0001);
      expect(pipSizeFor('EUR/USD')).toBe(0.0001);
      expect(pipSizeFor('GBPAUD', 5)).toBe(0.0001);
    });

    it('uses 0.01 for JPY-quoted FX pairs', () => {
      expect(pipSizeFor('USDJPY')).toBe(0.01);
      expect(pipSizeFor('EUR/JPY', 3)).toBe(0.01);
    });

    it('uses whole points for indices and 0.10 for metals', () => {
      expect(pipSizeFor('US30', 1)).toBe(1);
      expect(pipSizeFor('NAS100', 0)).toBe(1);
      expect(pipSizeFor('XAUUSD', 2)).toBe(0.1);
    });

    it('falls back to 0.0001 for unknown symbols', () => {
      expect(pipSizeFor(undefined, undefined)).toBe(0.0001);
      expect(pipSizeFor('BTCUSD', 2)).toBe(0.1);
    });
  });

  describe('priceDistance', () => {
    it('converts a price gap into pips', () => {
      expect(priceDistance(1.0843, 1.0833, 0.0001)).toBeCloseTo(10, 6);
    });

    it('ignores direction', () => {
      expect(priceDistance(1.0833, 1.0843, 0.0001)).toBeCloseTo(10, 6);
    });

    it('guards against a zero pip size', () => {
      expect(priceDistance(1.0843, 1.0833, 0)).toBeCloseTo(10, 4);
    });
  });

  describe('evaluateTicketRisk', () => {
    it('computes distances and the reward:risk ratio for a long', () => {
      const risk = evaluateTicketRisk({
        side: 'buy',
        entry: 1.0843,
        stopLoss: 1.0833,
        takeProfit: 1.0863,
        pipSize: 0.0001,
      });
      expect(risk.stopDistance).toBeCloseTo(10, 6);
      expect(risk.targetDistance).toBeCloseTo(20, 6);
      expect(risk.ratio).toBeCloseTo(2, 6);
      expect(risk.stopSideValid).toBe(true);
      expect(risk.targetSideValid).toBe(true);
    });

    it('computes distances and the reward:risk ratio for a short', () => {
      const risk = evaluateTicketRisk({
        side: 'sell',
        entry: 1.0843,
        stopLoss: 1.0853,
        takeProfit: 1.0823,
        pipSize: 0.0001,
      });
      expect(risk.stopDistance).toBeCloseTo(10, 6);
      expect(risk.targetDistance).toBeCloseTo(20, 6);
      expect(risk.ratio).toBeCloseTo(2, 6);
      expect(risk.stopSideValid).toBe(true);
      expect(risk.targetSideValid).toBe(true);
    });

    it('flags a stop on the wrong side of entry', () => {
      const risk = evaluateTicketRisk({
        side: 'buy',
        entry: 1.0843,
        stopLoss: 1.0853,
        takeProfit: 1.0863,
        pipSize: 0.0001,
      });
      expect(risk.stopSideValid).toBe(false);
      expect(risk.stopDistance).toBeCloseTo(10, 6);
    });

    it('flags a target on the wrong side of entry', () => {
      const risk = evaluateTicketRisk({
        side: 'buy',
        entry: 1.0843,
        stopLoss: 1.0833,
        takeProfit: 1.0833,
        pipSize: 0.0001,
      });
      expect(risk.targetSideValid).toBe(false);
    });

    it('returns no ratio when the stop is missing or zero-width', () => {
      const missing = evaluateTicketRisk({
        side: 'buy',
        entry: 1.0843,
        stopLoss: null,
        takeProfit: 1.0863,
        pipSize: 0.0001,
      });
      expect(missing.stopDistance).toBeNull();
      expect(missing.ratio).toBeNull();

      const zeroWidth = evaluateTicketRisk({
        side: 'buy',
        entry: 1.0843,
        stopLoss: 1.0843,
        takeProfit: 1.0863,
        pipSize: 0.0001,
      });
      expect(zeroWidth.ratio).toBeNull();
    });

    it('returns empty results without an entry price', () => {
      const risk = evaluateTicketRisk({
        side: 'buy',
        entry: null,
        stopLoss: 1.0833,
        takeProfit: 1.0863,
        pipSize: 0.0001,
      });
      expect(risk.stopDistance).toBeNull();
      expect(risk.targetDistance).toBeNull();
      expect(risk.ratio).toBeNull();
    });
  });
});
