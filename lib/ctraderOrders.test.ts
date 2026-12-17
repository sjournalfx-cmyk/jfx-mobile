import { describe, expect, it } from 'vitest';
import {
  assertBrokerOrderConfirmed,
  ctraderVolumeToLots,
  describePendingOrder,
  extractOrderSymbolId,
  extractSymbolId,
  orderVolumeLots,
  resolveOrderOutcome,
  scaleWirePrice,
  symbolNameFor,
} from './ctraderOrders';

const EURUSD = { symbolId: 1, symbolName: 'EURUSD', digits: 5, lotSize: 100000 };

describe('ctraderVolumeToLots', () => {
  it('converts cents-of-units to lots (0.10 lot)', () => {
    expect(ctraderVolumeToLots(1000000)).toBeCloseTo(0.1);
    expect(ctraderVolumeToLots(100000)).toBeCloseTo(0.01);
    expect(ctraderVolumeToLots('1000000')).toBeCloseTo(0.1);
  });

  it('honours a non-FX lotSize', () => {
    // XAUUSD: 100 oz per lot -> 0.10 lot = 10 oz = 1000 cents... 10*100=1000.
    expect(ctraderVolumeToLots(1000, 100)).toBeCloseTo(0.1);
  });

  it('returns 0 for missing/invalid volumes', () => {
    expect(ctraderVolumeToLots(undefined)).toBe(0);
    expect(ctraderVolumeToLots(0)).toBe(0);
    expect(ctraderVolumeToLots('n/a')).toBe(0);
  });
});

describe('orderVolumeLots', () => {
  it('reads volume from tradeData (cents of units)', () => {
    expect(orderVolumeLots({ tradeData: { volume: 1000000 } })).toBeCloseTo(0.1);
    expect(orderVolumeLots({ tradeData: { volume: '2500000' } })).toBeCloseTo(0.25);
  });

  it('converts flat wire volume', () => {
    expect(orderVolumeLots({ volume: 1000000 })).toBeCloseTo(0.1);
  });

  it('keeps already-normalized lots', () => {
    expect(orderVolumeLots({ volume: 0.1 })).toBeCloseTo(0.1);
    expect(orderVolumeLots({ volumeLots: 0.35, volume: 3500000 })).toBeCloseTo(0.35);
  });

  it('returns 0 when no volume is present', () => {
    expect(orderVolumeLots({})).toBe(0);
    expect(orderVolumeLots(null)).toBe(0);
  });
});

describe('extractSymbolId / symbolNameFor', () => {
  it('reads tradeData.symbolId', () => {
    const order = { tradeData: { symbolId: 1 } };
    expect(extractOrderSymbolId(order)).toBe(1);
    expect(symbolNameFor(order, [EURUSD])).toBe('EURUSD');
  });

  it('compares ids as numbers (string/Long ids)', () => {
    expect(extractSymbolId({ symbolId: '1' })).toBe(1);
    expect(symbolNameFor({ symbolId: '1' }, [EURUSD])).toBe('EURUSD');
    expect(symbolNameFor({ symbol: '1' }, [EURUSD])).toBe('EURUSD');
  });

  it('never renders UNKNOWN when an id exists', () => {
    expect(symbolNameFor({ tradeData: { symbolId: 99 } }, [EURUSD])).toBe('#99');
    expect(symbolNameFor({ symbolId: 4 }, [])).toBe('#4');
  });

  it('passes explicit text names through', () => {
    expect(symbolNameFor({ symbol: 'GBPUSD' }, [])).toBe('GBPUSD');
    expect(symbolNameFor({ tradeData: { symbolName: 'AUDCAD' } }, [])).toBe('AUDCAD');
  });

  it('falls back to Unknown only with no id and no name', () => {
    expect(symbolNameFor({}, [])).toBe('Unknown');
  });
});

describe('scaleWirePrice', () => {
  it('scales wire integers and passes human prices through', () => {
    expect(scaleWirePrice(66850, 5)).toBeCloseTo(0.6685);
    expect(scaleWirePrice(0.6685, 5)).toBeCloseTo(0.6685);
    expect(scaleWirePrice(240050, 2)).toBeCloseTo(2400.5);
    expect(scaleWirePrice(2400.5, 2)).toBeCloseTo(2400.5);
  });
});

describe('describePendingOrder', () => {
  it('renders side, type, lots, price and SL/TP from a tradeData payload', () => {
    const display = describePendingOrder(
      {
        orderId: 42,
        tradeSide: 2,
        orderType: 2,
        tradeData: { symbolId: 1, volume: 1000000 },
        limitPrice: 106750,
        stopLoss: 107750,
        takeProfit: 105750,
      },
      [EURUSD]
    );
    expect(display.symbolName).toBe('EURUSD');
    expect(display.side).toBe('sell');
    expect(display.typeLabel).toBe('Limit');
    expect(display.lots).toBeCloseTo(0.1);
    expect(display.summary).toBe('Sell Limit · 0.10 @ 1.06750 · SL 1.07750 · TP 1.05750');
  });

  it('shows the id (not UNKNOWN) and 0.10 lots for an unresolved symbol', () => {
    const display = describePendingOrder(
      { tradeSide: 2, orderType: 2, tradeData: { symbolId: 4, volume: 1000000 }, limitPrice: 66850 },
      []
    );
    expect(display.symbolName).toBe('#4');
    expect(display.lots).toBeCloseTo(0.1);
    expect(display.summary).toContain('0.10');
    expect(display.summary).not.toContain('UNKNOWN');
  });
});

describe('broker execution outcomes', () => {
  it('recognizes a filled market order (position present)', () => {
    const outcome = resolveOrderOutcome({
      executionType: 2,
      position: { positionId: 777, tradeData: { symbolId: 1, volume: 1000000 } },
      deal: { dealId: 55, executionPrice: 106751 },
    });
    expect(outcome.status).toBe('filled');
    expect(outcome.positionId).toBe(777);
  });

  it('recognizes string execution types', () => {
    expect(resolveOrderOutcome({ executionType: 'ORDER_FILLED', position: { positionId: 1 } }).status).toBe('filled');
    expect(
      resolveOrderOutcome({ executionType: 'ORDER_ACCEPTED', order: { orderId: 9, orderType: 2 } }).status
    ).toBe('accepted');
  });

  it('recognizes an accepted pending order', () => {
    const outcome = resolveOrderOutcome({ executionType: 1, order: { orderId: 9, orderType: 2 } });
    expect(outcome.status).toBe('accepted');
    expect(outcome.orderId).toBe(9);
  });

  it('recognizes rejections by type and by errorCode', () => {
    expect(resolveOrderOutcome({ executionType: 6, errorCode: 'NOT_ENOUGH_MONEY' }).status).toBe('rejected');
    expect(resolveOrderOutcome({ errorCode: 'MARKET_CLOSED', description: 'Market is closed' }).status).toBe(
      'rejected'
    );
  });

  it('treats an empty response as unknown (never success)', () => {
    expect(resolveOrderOutcome({}).status).toBe('unknown');
    expect(resolveOrderOutcome(undefined).status).toBe('unknown');
    expect(() => assertBrokerOrderConfirmed({})).toThrow(/did not confirm/);
  });

  it('throws a typed error on rejection, preserving broker code/description', () => {
    try {
      assertBrokerOrderConfirmed({ executionType: 3, errorCode: 'NOT_ENOUGH_MONEY', description: 'Not enough funds' });
      expect.unreachable();
    } catch (e: any) {
      expect(e.code).toBe('NOT_ENOUGH_MONEY');
      expect(e.description).toBe('Not enough funds');
    }
  });
});
