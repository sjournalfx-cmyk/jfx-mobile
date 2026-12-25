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

import { useCtraderAutoSync, subscribeCtraderSyncStatus } from '../hooks/useCtraderAutoSync';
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
  batchAddTrades.mockImplementation(async (trades: any[]) => ({
    saved: trades.map(trade => ({ ...trade, id: `saved-${trade.ticketId}` })),
    failedCount: 0,
    firstError: null,
  }));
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
    // The full-range walk already covers the last 24h — no wasted pre-fetch.
    expect(getClosedDeals).not.toHaveBeenCalled();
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

  it('publishes importing status while a fresh-link history import runs', async () => {
    const midFlight: Array<{ importing: boolean; portfolioId: string | null }> = [];
    getClosedDealHistory.mockResolvedValue({ deals: [deal(1), deal(2)], complete: true, failedWindows: 0 });
    batchAddTrades.mockImplementation(async (trades: any[]) => {
      // Sample the module status synchronously *during* the batch: it must
      // read "importing" scoped to the target portfolio.
      subscribeCtraderSyncStatus(status => midFlight.push({ ...status }))();
      return {
        saved: trades.map(trade => ({ ...trade, id: `saved-${trade.ticketId}` })),
        failedCount: 0,
        firstError: null,
      };
    });

    const seen: Array<{ importing: boolean; portfolioId: string | null }> = [];
    const unsubscribe = subscribeCtraderSyncStatus(status => seen.push({ ...status }));

    await runFirstPoll();
    unsubscribe();

    expect(getClosedDealHistory).toHaveBeenCalledTimes(1);
    expect(batchAddTrades).toHaveBeenCalledTimes(1);
    // Importing flipped ON scoped to the target portfolio mid-batch…
    expect(midFlight).toEqual([{ importing: true, portfolioId: 'portfolio-1' }]);
    // …and the subscription lifecycle is: initial idle → importing → idle.
    expect(seen[0]).toEqual({ importing: false, portfolioId: null });
    expect(seen.some(s => s.importing && s.portfolioId === 'portfolio-1')).toBe(true);
    expect(seen[seen.length - 1]).toEqual({ importing: false, portfolioId: null });
  });

  it('imports the newest chunk of a long history FIRST so recent closes appear fastest', async () => {
    const total = 250; // 2 chunks of HISTORY_CHUNK=200 → the newest 200 batch before the oldest 50
    getClosedDealHistory.mockResolvedValue({
      deals: Array.from({ length: total }, (_, i) => deal(i + 1)),
      complete: true,
      failedWindows: 0,
    });

    await runFirstPoll();

    expect(batchAddTrades).toHaveBeenCalledTimes(2);
    const firstChunk: string[] = batchAddTrades.mock.calls[0][0].map((t: any) => t.ticketId);
    const secondChunk: string[] = batchAddTrades.mock.calls[1][0].map((t: any) => t.ticketId);
    // Chunk order is newest-first; order inside a single batch is irrelevant
    // because they are saved together in one call.
    expect(firstChunk).toHaveLength(200);
    expect(firstChunk[0]).toBe('51');
    expect(firstChunk[199]).toBe('250'); // the newest 250th deal is in the FIRST batch
    expect(secondChunk).toHaveLength(50);
    expect(secondChunk[0]).toBe('1'); // oldest 50 saved LAST
  });

  it('delivers BatchAddResult.saved rows via onTradesAddedBatch and skips __duplicate stubs', async () => {
    const onTradesAddedBatch = vi.fn();
    getClosedDealHistory.mockResolvedValue({ deals: [deal(1), deal(2), deal(3)], complete: true, failedWindows: 0 });
    batchAddTrades.mockResolvedValue({
      saved: [
        { ...deal(1), ticketId: '1', id: 'db-1', portfolio_id: 'portfolio-1' },
        { ...deal(2), ticketId: '2', id: 'dupe-2', portfolio_id: 'portfolio-1', __duplicate: true },
        { ...deal(3), ticketId: '3', id: 'db-3', portfolio_id: 'portfolio-1' },
      ],
      failedCount: 0,
      firstError: null,
    });

    renderHook(() =>
      useCtraderAutoSync({ portfolios: [portfolio], onTradeAdded, onTradesAddedBatch, onSynced })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(onTradesAddedBatch).toHaveBeenCalledTimes(1);
    expect(onTradesAddedBatch.mock.calls[0][0].map((t: any) => t.id)).toEqual(['db-1', 'db-3']);
    expect(onTradeAdded).not.toHaveBeenCalled();
    expect(onSynced).toHaveBeenCalledWith(2, 'Main');
    expect(storage.getItem(IMPORT_FLAG)).toBe('1');
  });

  it('keeps failed dealIds unpersisted and retries when failedCount > 0', async () => {
    getClosedDealHistory.mockResolvedValue({ deals: [deal(1), deal(2)], complete: true, failedWindows: 0 });
    batchAddTrades.mockResolvedValue({
      saved: [{ ...deal(1), ticketId: '1', id: 'db-1', portfolio_id: 'portfolio-1' }],
      failedCount: 1,
      firstError: 'timeout',
    });

    await runFirstPoll();

    expect(onTradeAdded).toHaveBeenCalledTimes(1);
    expect(onSynced).toHaveBeenCalledWith(1, 'Main');
    expect(JSON.parse(persistentGetSync(SAVED_DEALS)!)).toEqual([1]);
    expect(storage.getItem(IMPORT_FLAG)).toBeNull();
  });
});
