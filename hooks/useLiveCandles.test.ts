import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchCtraderCandles: any = vi.fn();
const acquireSpot: any = vi.fn(async () => ({ release: vi.fn() }));

vi.mock('../services/ctraderService', () => ({
  fetchCtraderCandles: (...args: unknown[]) => fetchCtraderCandles(...args),
}));

vi.mock('../lib/spotBus', () => ({
  acquireSpot: (...args: unknown[]) => acquireSpot(...args),
}));

import { clearLiveCandleHistoryCache, useLiveCandles } from './useLiveCandles';

const bar = (time: number, close = 1.1) => ({
  time,
  open: close,
  high: close,
  low: close,
  close,
});

beforeEach(() => {
  clearLiveCandleHistoryCache();
  fetchCtraderCandles.mockReset();
  acquireSpot.mockClear();
});

afterEach(() => {
  clearLiveCandleHistoryCache();
});

describe('useLiveCandles history cache', () => {
  it('renders cached history instantly on remount and skips a fresh refetch', async () => {
    fetchCtraderCandles.mockResolvedValue([bar(100), bar(200)]);

    const first = renderHook(() => useLiveCandles(1, true, 7, 'EURUSD', 5, 'H1'));
    await waitFor(() => expect(first.result.current.isLoading).toBe(false));
    expect(first.result.current.bars).toHaveLength(2);
    expect(fetchCtraderCandles).toHaveBeenCalledTimes(1);
    first.unmount();

    const second = renderHook(() => useLiveCandles(1, true, 7, 'EURUSD', 5, 'H1'));
    expect(second.result.current.isLoading).toBe(false);
    expect(second.result.current.bars).toHaveLength(2);
    await Promise.resolve();
    expect(fetchCtraderCandles).toHaveBeenCalledTimes(1);
    second.unmount();

    clearLiveCandleHistoryCache();
    const third = renderHook(() => useLiveCandles(1, true, 7, 'EURUSD', 5, 'H1'));
    await waitFor(() => expect(fetchCtraderCandles).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(third.result.current.isLoading).toBe(false));
    third.unmount();
  });

  it('clears the previous symbol bars while the new symbol history loads', async () => {
    fetchCtraderCandles
      .mockResolvedValueOnce([bar(100)])
      .mockImplementationOnce(() => new Promise(() => {}));

    const { result, rerender, unmount } = renderHook(
      ({ symbolId }) => useLiveCandles(1, true, symbolId, 'EURUSD', 5, 'H1'),
      { initialProps: { symbolId: 7 } }
    );
    await waitFor(() => expect(result.current.bars).toHaveLength(1));

    rerender({ symbolId: 8 });
    await waitFor(() => expect(result.current.isLoading).toBe(true));
    expect(result.current.bars).toEqual([]);
    unmount();
  });
});
