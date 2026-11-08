import { beforeEach, describe, expect, it } from 'vitest';
import type { Drawing } from '../types';
import {
  SPLIT_ENABLED_KEY,
  SPLIT_RATIO_KEY,
  SPLIT_TIMEFRAMES_KEY,
  canFitSplit,
  clampSplitRatio,
  defaultPaneTimeframes,
  drawingSymbol,
  ensureDistinctTimeframes,
  migrateDrawingsToSymbolScope,
  readPaneTimeframes,
  readSplitEnabled,
  readSplitRatio,
  stepTimeframe,
  writePaneTimeframes,
  writeSplitEnabled,
  writeSplitRatio,
} from './chartSplit';

const drawing = (overrides: Partial<Drawing> = {}): Drawing => ({
  id: 'd1',
  type: 'trendline',
  p1: { time: 100, price: 1.1 },
  p2: { time: 200, price: 1.2 },
  color: '#2962ff',
  strokeWidth: 2,
  strokeStyle: 'solid',
  ...overrides,
});

beforeEach(() => {
  localStorage.clear();
});

describe('timeframe ladder', () => {
  it('steps up and clamps at the ends', () => {
    expect(stepTimeframe('M1', 1)).toBe('M5');
    expect(stepTimeframe('M1', -1)).toBe('M1');
    expect(stepTimeframe('W1', 1)).toBe('W1');
    expect(stepTimeframe('D1', -1)).toBe('H4');
  });

  it('builds a distinct default pair', () => {
    expect(defaultPaneTimeframes('M15')).toEqual({ a: 'M15', b: 'M30' });
    expect(defaultPaneTimeframes('W1')).toEqual({ a: 'W1', b: 'D1' });
  });

  it('forces duplicate timeframes apart', () => {
    expect(ensureDistinctTimeframes('H1', 'H1')).toEqual({ a: 'H1', b: 'H4' });
    expect(ensureDistinctTimeframes('W1', 'W1')).toEqual({ a: 'W1', b: 'D1' });
  });
});

describe('divider ratio', () => {
  it('clamps and snaps to the centre', () => {
    expect(clampSplitRatio(0.1)).toBe(0.25);
    expect(clampSplitRatio(0.9)).toBe(0.75);
    expect(clampSplitRatio(0.52)).toBe(0.5);
  });

  it('respects the minimum pane height', () => {
    // 400px container, 140px minimum -> ratio must stay in [0.35, 0.65]
    expect(clampSplitRatio(0.3, 400)).toBeCloseTo(0.35, 5);
    expect(clampSplitRatio(0.7, 400)).toBeCloseTo(0.65, 5);
  });

  it('detects viewports too short for two panes', () => {
    expect(canFitSplit(400)).toBe(true);
    expect(canFitSplit(200)).toBe(false);
    expect(canFitSplit(0)).toBe(true);
  });
});

describe('persistence', () => {
  it('round-trips the enabled flag and ratio', () => {
    expect(readSplitEnabled()).toBe(false);
    writeSplitEnabled(true);
    expect(readSplitEnabled()).toBe(true);
    expect(localStorage.getItem(SPLIT_ENABLED_KEY)).toBe('true');

    writeSplitRatio(0.62);
    expect(readSplitRatio()).toBeCloseTo(0.62, 5);
    expect(JSON.parse(localStorage.getItem(SPLIT_RATIO_KEY) || '0')).toBeCloseTo(0.62, 5);
  });

  it('round-trips per-symbol timeframes and repairs duplicates', () => {
    writePaneTimeframes('EURUSD', { a: 'H1', b: 'H1' });
    expect(readPaneTimeframes('EURUSD')).toEqual({ a: 'H1', b: 'H4' });
    expect(readPaneTimeframes('GBPUSD')).toEqual({ a: 'M1', b: 'M5' });
    expect(JSON.parse(localStorage.getItem(SPLIT_TIMEFRAMES_KEY) || '{}')).toHaveProperty('EURUSD');
  });
});

describe('drawing migration', () => {
  it('extracts the symbol from legacy origin keys', () => {
    expect(drawingSymbol('EURUSD_M15')).toBe('EURUSD');
    expect(drawingSymbol('US30_CASH_H1')).toBe('US30_CASH');
    expect(drawingSymbol('EURUSD')).toBe('EURUSD');
    expect(drawingSymbol(undefined)).toBe('');
  });

  it('marks drawings symbol-wide and dedupes identical geometry across timeframes', () => {
    const source = [
      drawing({ id: 'a', originKey: 'EURUSD_M5' }),
      drawing({ id: 'b', originKey: 'EURUSD_H1' }),
      drawing({ id: 'c', originKey: 'EURUSD_H1', p1: { time: 300, price: 1.3 } }),
      drawing({ id: 'd', originKey: 'GBPUSD_H1' }),
      drawing({ id: 'e', originKey: 'EURUSD_H1', syncAllTimeframes: true }),
    ];

    const { next, changed } = migrateDrawingsToSymbolScope(source);

    expect(changed).toBe(true);
    expect(next.map((d) => d.id)).toEqual(['a', 'c', 'd', 'e']);
    expect(next.every((d) => d.syncAllTimeframes === true)).toBe(true);
  });

  it('is a no-op when the drawings are already symbol-scoped', () => {
    const source = [drawing({ originKey: 'EURUSD_M5', syncAllTimeframes: true })];
    const { next, changed } = migrateDrawingsToSymbolScope(source);
    expect(changed).toBe(false);
    expect(next).toEqual(source);
  });
});
