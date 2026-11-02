import { describe, expect, it } from 'vitest';
import { DEAL_HISTORY_WINDOW_MS, buildDealHistoryWindows } from '../services/ctraderService';

describe('buildDealHistoryWindows', () => {
  it('splits a range shorter than one window into exactly one window', () => {
    const end = 25_000_000_000;
    const start = end - 10 * 24 * 3600 * 1000;
    expect(buildDealHistoryWindows(start, end)).toEqual([
      { s: start, e: end },
    ]);
  });

  it('splits a long range into oldest-first contiguous windows', () => {
    const windowMs = 100;
    const end = 1000;
    const start = 0;
    const windows = buildDealHistoryWindows(start, end, windowMs);
    expect(windows.length).toBe(Math.ceil(end / windowMs));
    expect(windows[0]).toEqual({ s: start + 1, e: windowMs });
    expect(windows[windows.length - 1]).toEqual({ s: end - windowMs + 1, e: end });
    for (let i = 1; i < windows.length; i++) {
      expect(windows[i].s).toBe(windows[i - 1].e + 1);
      expect(windows[i].e).toBeLessThanOrEqual(end);
      expect(windows[i].s).toBeGreaterThan(windows[i - 1].s);
    }
  });

  it('keeps start boundary inclusive and never yields an empty window', () => {
    const end = 350;
    const start = end - 299;
    const windows = buildDealHistoryWindows(start, end, 100);
    expect(windows[0].s).toBe(start);
    expect(windows.every(w => w.s <= w.e)).toBe(true);
  });

  it('returns no windows when end <= start', () => {
    expect(buildDealHistoryWindows(500, 500, 100)).toEqual([]);
    expect(buildDealHistoryWindows(600, 500, 100)).toEqual([]);
  });
});
