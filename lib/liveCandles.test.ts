import { describe, expect, it } from 'vitest';
import { applyTick, bucketTime, LIVE_TF_SECONDS, mergeHistory, midPrice } from './liveCandles';
import type { Candle } from '../types';

const bar = (time: number, o: number, h: number, l: number, c: number): Candle => ({
  time, open: o, high: h, low: l, close: c,
});

describe('midPrice', () => {
  it('averages bid/ask and scales by digits', () => {
    // 1.08500 / 1.08520 (digits 5) -> 1.08510
    expect(midPrice({ bid: 108500, ask: 108520 }, 5)).toBe(1.0851);
  });
  it('falls back to one-sided ticks, null when empty', () => {
    expect(midPrice({ bid: 108500 }, 5)).toBe(1.085);
    expect(midPrice({ ask: 108520 }, 5)).toBe(1.0852);
    expect(midPrice({}, 5)).toBeNull();
    expect(midPrice({ bid: NaN, ask: undefined }, 5)).toBeNull();
  });
  it('scales JPY (3) and XAU (2) wire ticks by 100000 and rounds to digits', () => {
    expect(midPrice({ bid: 15710000, ask: 15712000 }, 3)).toBe(157.11);
    expect(midPrice({ bid: 265010000, ask: 265030000 }, 2)).toBe(2650.2);
  });
});

describe('bucketTime', () => {
  it('floors to the bar open', () => {
    // 2026-01-01T00:00:30Z -> M1 bucket opens at :00
    const nowMs = Date.UTC(2026, 0, 1, 0, 0, 30);
    expect(bucketTime(nowMs, 60)).toBe(Date.UTC(2026, 0, 1, 0, 0, 0) / 1000);
    expect(bucketTime(nowMs, LIVE_TF_SECONDS.H1)).toBe(Date.UTC(2026, 0, 1, 0, 0, 0) / 1000);
  });
});

describe('applyTick', () => {
  const t0 = Date.UTC(2026, 0, 1, 12, 0, 10); // 12:00:10
  it('seeds the first bar from a tick', () => {
    const out = applyTick([], { bid: 108500, ask: 108520 }, t0, 'M1', 5);
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual(bar(Date.UTC(2026, 0, 1, 12, 0, 0) / 1000, 1.0851, 1.0851, 1.0851, 1.0851));
  });
  it('updates high/low/close within the same bucket without growing', () => {
    let bars = applyTick([], { bid: 108500, ask: 108520 }, t0, 'M1', 5);
    bars = applyTick(bars, { bid: 108400, ask: 108420 }, t0 + 5000, 'M1', 5);
    bars = applyTick(bars, { bid: 108600, ask: 108620 }, t0 + 9000, 'M1', 5);
    expect(bars).toHaveLength(1);
    expect(bars[0].open).toBe(1.0851);
    expect(bars[0].low).toBe(1.0841);
    expect(bars[0].high).toBe(1.0861);
    expect(bars[0].close).toBe(1.0861);
  });
  it('rolls a new bar on bucket change and preserves the old close', () => {
    let bars = applyTick([], { bid: 108500, ask: 108520 }, t0, 'M1', 5);
    const next = t0 + 60000; // 12:01:10
    bars = applyTick(bars, { bid: 108700, ask: 108720 }, next, 'M1', 5);
    expect(bars).toHaveLength(2);
    expect(bars[0].close).toBe(1.0851);
    expect(bars[1].open).toBe(1.0871);
  });
  it('ignores empty and out-of-order ticks, trims to cap', () => {
    let bars = applyTick([], { bid: 108500, ask: 108520 }, t0, 'M1', 5);
    expect(applyTick(bars, {}, t0 + 1000, 'M1', 5)).toBe(bars);
    expect(applyTick(bars, { bid: 1, ask: 2 }, t0 - 120000, 'M1', 5)).toBe(bars);
    let many: Candle[] = [];
    for (let i = 0; i < 10; i++) {
      many = applyTick(many, { bid: 108500 + i, ask: 108520 + i }, t0 + i * 60000, 'M1', 5, 4);
    }
    expect(many).toHaveLength(4);
  });
});

describe('mergeHistory', () => {
  it('dedupes by time with fetched bars winning, keeps order + cap', () => {
    const live = [bar(3, 3, 3, 3, 3), bar(4, 4, 4, 4, 4)];
    const hist = [bar(1, 1, 1, 1, 1), bar(2, 2, 2, 2, 2), bar(3, 30, 30, 30, 30)];
    const out = mergeHistory(live, hist);
    expect(out.map((b) => b.time)).toEqual([1, 2, 3, 4]);
    expect(out[2].open).toBe(30);
    expect(mergeHistory(live, hist, 2).map((b) => b.time)).toEqual([3, 4]);
  });
});
