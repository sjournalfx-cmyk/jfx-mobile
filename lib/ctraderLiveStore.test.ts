import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CtraderPosition } from '../services/ctraderService';

const getAccountsCached: any = vi.fn();
const fetchCtraderLiveSnapshot: any = vi.fn();
const invalidateReconcileCache: any = vi.fn();
const addCtraderListener: any = vi.fn(() => () => {});

vi.mock('../services/ctraderService', () => ({
  getAccountsCached: (...args: unknown[]) => getAccountsCached(...args),
  fetchCtraderLiveSnapshot: (...args: unknown[]) => fetchCtraderLiveSnapshot(...args),
  invalidateReconcileCache: (...args: unknown[]) => invalidateReconcileCache(...args),
  addCtraderListener: (...args: unknown[]) => addCtraderListener(...args),
  PT: { EXECUTION_EVENT: 2126 },
}));

import {
  createOptimisticPosition,
  getCtraderLiveSnapshot,
  optimisticAmendPosition,
  optimisticClosePosition,
  optimisticOpenPosition,
  refreshCtraderLive,
} from './ctraderLiveStore';

const ACCOUNT = 42;
const DEMO = true;

const pos = (overrides: Partial<CtraderPosition> = {}): CtraderPosition => ({
  positionId: 1,
  symbol: 'EURUSD',
  symbolId: 7,
  volume: 1,
  tradeSide: 'buy',
  openPrice: 1.1,
  currentPrice: 1.1,
  profit: 0,
  swap: 0,
  commission: 0,
  openTimestamp: new Date().toISOString(),
  ...overrides,
});

const snapshot = (positions: CtraderPosition[]) => ({
  trader: { balance: 1000, equity: 1000 },
  positions,
  orders: [],
});

const seedAndRefresh = async (positions: CtraderPosition[]) => {
  fetchCtraderLiveSnapshot.mockResolvedValueOnce(snapshot(positions));
  await refreshCtraderLive(ACCOUNT, DEMO);
};

const refreshWith = async (positions: CtraderPosition[]) => {
  fetchCtraderLiveSnapshot.mockResolvedValueOnce(snapshot(positions));
  await refreshCtraderLive(ACCOUNT, DEMO, true);
};

beforeEach(() => {
  getAccountsCached.mockReset();
  fetchCtraderLiveSnapshot.mockReset();
  invalidateReconcileCache.mockReset();
  addCtraderListener.mockClear();
  getAccountsCached.mockResolvedValue([
    { ctidTraderAccountId: ACCOUNT, isDemo: DEMO, balance: 1000, currency: 'USD' },
  ]);
  window.dispatchEvent(new Event('ctrader_auth_logout'));
});

afterEach(() => {
  window.dispatchEvent(new Event('ctrader_auth_logout'));
});

describe('ctraderLiveStore optimistic overlays', () => {
  it('shows an optimistic open immediately and replaces it when confirmed', async () => {
    await seedAndRefresh([]);
    const placeholder = createOptimisticPosition({
      symbol: 'EURUSD',
      symbolId: 7,
      tradeSide: 'buy',
      volume: 0.1,
      openPrice: 1.1,
      currentPrice: 1.1,
    });
    optimisticOpenPosition(ACCOUNT, DEMO, placeholder);

    let current = getCtraderLiveSnapshot(ACCOUNT, DEMO);
    expect(current?.positions).toHaveLength(1);
    expect(current?.positions[0].positionId).toBeLessThan(0);

    await refreshWith([pos({ positionId: 101, volume: 0.1 })]);
    current = getCtraderLiveSnapshot(ACCOUNT, DEMO);
    expect(current?.positions).toHaveLength(1);
    expect(current?.positions[0].positionId).toBe(101);
  });

  it('confirms two identical back-to-back opens one per server position', async () => {
    await seedAndRefresh([]);
    for (let i = 0; i < 2; i += 1) {
      const p = createOptimisticPosition({
        symbol: 'EURUSD',
        symbolId: 7,
        tradeSide: 'sell',
        volume: 0.2,
        openPrice: 1.1,
        currentPrice: 1.1,
      });
      optimisticOpenPosition(ACCOUNT, DEMO, p);
    }
    expect(getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions).toHaveLength(2);

    // First broker position confirmed: one placeholder must remain so the
    // user never sees the second order vanish.
    await refreshWith([pos({ positionId: 201, tradeSide: 'sell', volume: 0.2 })]);
    let current = getCtraderLiveSnapshot(ACCOUNT, DEMO);
    expect(current?.positions).toHaveLength(2);
    expect(current?.positions.filter((p) => p.positionId < 0)).toHaveLength(1);

    await refreshWith([
      pos({ positionId: 201, tradeSide: 'sell', volume: 0.2 }),
      pos({ positionId: 202, tradeSide: 'sell', volume: 0.2 }),
    ]);
    current = getCtraderLiveSnapshot(ACCOUNT, DEMO);
    expect(current?.positions.map((p) => p.positionId).sort()).toEqual([201, 202]);
  });

  it('removes a closing position immediately and rolls back on failure', async () => {
    await seedAndRefresh([pos({ positionId: 1, volume: 1 })]);
    const rollback = optimisticClosePosition(ACCOUNT, DEMO, 1, 1);
    expect(getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions).toEqual([]);

    rollback();
    expect(getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions).toHaveLength(1);
    expect(getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions[0].positionId).toBe(1);
  });

  it('composes partial closes and prunes them as the server reflects each one', async () => {
    await seedAndRefresh([pos({ positionId: 1, volume: 1 })]);
    optimisticClosePosition(ACCOUNT, DEMO, 1, 0.28);
    expect(getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions[0].volume).toBeCloseTo(0.72, 6);

    optimisticClosePosition(ACCOUNT, DEMO, 1, 0.28);
    expect(getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions[0].volume).toBeCloseTo(0.44, 6);

    // Server confirms only the first close: the second overlay still applies.
    await refreshWith([pos({ positionId: 1, volume: 0.72 })]);
    expect(getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions[0].volume).toBeCloseTo(0.44, 6);

    // Server confirms the second close: no overlay left to double-subtract.
    await refreshWith([pos({ positionId: 1, volume: 0.44 })]);
    expect(getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions[0].volume).toBeCloseTo(0.44, 6);
  });

  it('applies SL/TP amends immediately, keeps the latest value, and confirms it', async () => {
    await seedAndRefresh([pos({ positionId: 1 })]);
    optimisticAmendPosition(ACCOUNT, DEMO, 1, { stopLoss: 1.05 });
    expect(getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions[0].stopLoss).toBe(1.05);

    optimisticAmendPosition(ACCOUNT, DEMO, 1, { stopLoss: 1.08, takeProfit: 1.2 });
    expect(getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions[0].stopLoss).toBe(1.08);
    expect(getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions[0].takeProfit).toBe(1.2);

    // Server only shows the earlier SL = 1.05: the latest SL/TP must still win.
    await refreshWith([pos({ positionId: 1, stopLoss: 1.05 })]);
    expect(getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions[0].stopLoss).toBe(1.08);
    expect(getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions[0].takeProfit).toBe(1.2);

    // Server catches up: overlays are pruned and the server values stand.
    await refreshWith([pos({ positionId: 1, stopLoss: 1.08, takeProfit: 1.2 })]);
    expect(getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions[0].stopLoss).toBe(1.08);
    expect(getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions[0].takeProfit).toBe(1.2);
  });

  it('removes SL/TP when amended to 0 and rolls back failed edits', async () => {
    await seedAndRefresh([pos({ positionId: 1, stopLoss: 1.05, takeProfit: 1.2 })]);
    const rollback = optimisticAmendPosition(ACCOUNT, DEMO, 1, { stopLoss: 0, takeProfit: 0 });
    let current = getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions[0];
    expect(current?.stopLoss).toBeUndefined();
    expect(current?.takeProfit).toBeUndefined();

    rollback();
    current = getCtraderLiveSnapshot(ACCOUNT, DEMO)?.positions[0];
    expect(current?.stopLoss).toBe(1.05);
    expect(current?.takeProfit).toBe(1.2);
  });

  it('ignores close overlays for invalid/placeholder position ids', () => {
    const rollback = optimisticClosePosition(ACCOUNT, DEMO, -3, 0.1);
    rollback();
    // No throw and no snapshot mutation.
    expect(getCtraderLiveSnapshot(ACCOUNT, DEMO)).toBeNull();
  });
});
