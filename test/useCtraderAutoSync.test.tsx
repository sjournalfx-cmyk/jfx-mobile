import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Portfolio } from '../types';

const getAccounts = vi.fn();
const getClosedDeals = vi.fn();
const getClosedDealHistory = vi.fn();
const addTrade = vi.fn();
const batchAddTrades = vi.fn();
const addCtraderListener = vi.fn();
const onTradeAdded = vi.fn();
const onSynced = vi.fn();

vi.mock('../services/ctraderService', () => ({
  getAccounts: (...args: unknown[]) => getAccounts(...args),
  getClosedDeals: (...args: unknown[]) => getClosedDeals(...args),
  getClosedDealHistory: (...args: unknown[]) => getClosedDealHistory(...args),
  getCachedSymbolsList: vi.fn(async () => []),
  buildDigitsMap: vi.fn(() => new Map()),
  addCtraderListener: (...args: unknown[]) => addCtraderListener(...args),
  PT: { EXECUTION_EVENT: 'EXECUTION_EVENT' },
}));

vi.mock('../services/dataService', () => ({
  dataService: {
    addTrade: (...args: unknown[]) => addTrade(...args),
    batchAddTrades: (...args: unknown[]) => batchAddTrades(...args),
  },
}));

vi.mock('../services/agentMarks', () => ({
  withAgentTag: async (trade: unknown) => trade,
}));

vi.mock('../lib/trade-normalization', () => ({
  normalizeTrade: (trade: unknown) => trade,
}));

import { useCtraderAutoSync } from '../hooks/useCtraderAutoSync';
import { persistentGetSync, persistentSet } from '../lib/persistentStore';

class MemoryStorage {
  private data = new Map<string, string>();
  getItem(key: string): string | null { return this.data.has(key) ? this.data.get(key)! : null; }
  setItem(key: string, value: string): void { this.data.set(key, String(value)); }
  removeItem(key: string): void { this.data.delete(key); }
  clear(): void { this.data.clear(); }
  key(index: number): string | null { return Array.from(this.data.keys())[index] ?? null; }
  get length(): number { return this.data.size; }
}

const storage = new MemoryStorage();

const portfolio = {
  id: 'portfolio-1',
  name: 'Main',
  source: 'ctrader',
  accounts: [{ provider: 'ctrader', externalAccountId: '101' }],
} as Portfolio;

const deal = (dealId: number) => ({
  dealId,
  orderId: dealId + 1,
  symbol: 'EURUSD',
  tradeSide: 'buy',
  volume: 0.1,
  price: 1.1,
  profit: 10,
  swap: 0,
  commission: -1,
  openTimestamp: new Date(Date.now() - 3600_000).toISOString(),
  closeTimestamp: new Date().toISOString(),
});

const IMPORT_FLAG = 'jfx_ctrader_imported_101_portfolio-1';
const SAVED_DEALS = 'jfx_ctrader_saved_deals_101_portfolio-1';

beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', storage);
  (globalThis as any).window.localStorage = storage;
  vi.useFakeTimers();
  persistentSet('jfx_ctrader_autosync', 'on');
  persistentSet(SAVED_DEALS, '[]');
  [getAccounts, getClosedDeals, getClosedDealHistory, addTrade, batchAddTrades].forEach(fn => fn.mockReset());
  [onTradeAdded, onSynced, addCtraderListener].forEach(fn => fn.mockReset());
  getAccounts.mockResolvedValue([{ ctidTraderAccountId: 101, isDemo: false }]);
  addCtraderListener.mockReturnValue(() => {});
  addTrade.mockImplementation(async (trade: any) => ({ ...trade, id: 'saved-trade' }));
  batchAddTrades.mockImplementation(async (trades: any[]) =>
    trades.map(trade => ({ ...trade, id: 'saved-trade' }))
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function runFirstPoll() {
  renderHook(() => useCtraderAutoSync({ portfolios: [portfolio], onTradeAdded, onSynced }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe('useCtraderAutoSync', () => {
  it('imports the FULL closed-deal history once on a fresh link, chunked via batchAddTrades', async () => {
    getClosedDeals.mockResolvedValue([deal(1), deal(2)]);
    getClosedDealHistory.mockResolvedValue({ deals: [deal(1), deal(2), deal(3)], complete: true, failedWindows: 0 });

    await runFirstPoll();

    expect(getClosedDealHistory).toHaveBeenCalledTimes(1);
    expect(batchAddTrades).toHaveBeenCalledTimes(1);
    expect(batchAddTrades.mock.calls[0][0].map((trade: any) => trade.ticketId)).toEqual(['1', '2', '3']);
    expect(batchAddTrades.mock.calls[0][0][0]).toMatchObject({ portfolio_id: 'portfolio-1' });
    expect(onTradeAdded).toHaveBeenCalledTimes(3);
    expect(onSynced).toHaveBeenCalledTimes(1);
    expect(onSynced).toHaveBeenCalledWith(3, 'Main');
    expect(storage.getItem(IMPORT_FLAG)).toBe('1');
    expect(JSON.parse(persistentGetSync(SAVED_DEALS)!).sort()).toEqual([1, 2, 3]);
    expect(addTrade).not.toHaveBeenCalled();
  });

  it('later polls with the flag set only import brand-new closes via addTrade', async () => {
    getClosedDealHistory.mockResolvedValue({ deals: [deal(1)], complete: true, failedWindows: 0 });
    await runFirstPoll();

    getClosedDeals.mockResolvedValue([deal(1), deal(2)]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(getClosedDealHistory).toHaveBeenCalledTimes(1);
    expect(addTrade).toHaveBeenCalledTimes(1);
    expect(addTrade.mock.calls[0][0]).toMatchObject({
      ticketId: '2',
      portfolio_id: 'portfolio-1',
    });
    expect(onTradeAdded).toHaveBeenCalledTimes(2);
    expect(onSynced).toHaveBeenCalledTimes(2);
    expect(onSynced).toHaveBeenLastCalledWith(1, 'Main');
    expect(JSON.parse(persistentGetSync(SAVED_DEALS)!).sort()).toEqual([1, 2]);
  });

  it('does not write the flag on an incomplete walk so it retries on the next mount', async () => {
    getClosedDealHistory.mockResolvedValue({ deals: [deal(1)], complete: false, failedWindows: 1 });
    await runFirstPoll();

    expect(batchAddTrades).toHaveBeenCalledTimes(1);
    expect(onTradeAdded).toHaveBeenCalledTimes(1);
    expect(onSynced).toHaveBeenCalledWith(1, 'Main');
    expect(storage.getItem(IMPORT_FLAG)).toBeNull();

    // Fresh mount (flag still absent): the walker runs again.
    getClosedDealHistory.mockResolvedValue({ deals: [deal(1), deal(2)], complete: true, failedWindows: 0 });
    renderHook(() => useCtraderAutoSync({ portfolios: [portfolio], onTradeAdded, onSynced }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(getClosedDealHistory).toHaveBeenCalledTimes(2);
    expect(storage.getItem(IMPORT_FLAG)).toBe('1');
  });

  it('auto-sync off (or the saved flag) keeps the history walk off for re-mounts', async () => {
    storage.setItem(IMPORT_FLAG, '1');
    getClosedDeals.mockResolvedValue([deal(1)]);
    getClosedDealHistory.mockResolvedValue({ deals: [deal(1), deal(2)], complete: true, failedWindows: 0 });

    await runFirstPoll();

    expect(getClosedDealHistory).not.toHaveBeenCalled();
    expect(batchAddTrades).not.toHaveBeenCalled();
    expect(addTrade).not.toHaveBeenCalled();
    expect(onSynced).not.toHaveBeenCalled();
  });
});
