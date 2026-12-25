import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { Trade } from '../types';
import * as wasmStats from '../rust/wasm/jfxStats';
import { calculateStats, currentStreak, dashboardSummary, equityCurve } from './statsUtils';
import { calculateLivePositionProfit, getContractSize } from './ctraderPnl';
import {
  calculatePnL,
  calculatePnLAtPrice,
  calculateRiskReward,
  getSessionFromTime,
} from './trade-calculations';

/**
 * Parity between the TS implementations (used by the facades before WASM
 * init) and the vendored Rust/WASM `jfx_stats` crate. The facade modules
 * are NOT initialised here, so their exports exercise the TS path; the
 * wrapper is initialised directly from the committed pkg bytes.
 */

function createTrade(overrides: Partial<Trade>): Trade {
  return {
    id: overrides.id || 'trade-id',
    pair: overrides.pair || 'EURUSD',
    assetType: overrides.assetType || 'Forex',
    date: overrides.date || '2026-04-01',
    time: overrides.time || '09:00',
    session: overrides.session || 'London',
    direction: overrides.direction || 'Long',
    entryPrice: overrides.entryPrice ?? 1.1,
    exitPrice: overrides.exitPrice,
    stopLoss: overrides.stopLoss ?? 1.09,
    takeProfit: overrides.takeProfit ?? 1.12,
    lots: overrides.lots ?? 1,
    result: overrides.result || 'Win',
    pnl: overrides.pnl ?? 100,
    rr: overrides.rr ?? 2,
    rating: overrides.rating ?? 3,
    tags: overrides.tags || [],
    notes: overrides.notes,
    emotions: overrides.emotions,
    planAdherence: overrides.planAdherence,
    tradingMistake: overrides.tradingMistake,
    mindset: overrides.mindset,
    exitComment: overrides.exitComment,
    openTime: overrides.openTime,
    closeTime: overrides.closeTime,
    beforeScreenshot: overrides.beforeScreenshot,
    afterScreenshot: overrides.afterScreenshot,
    setupId: overrides.setupId,
    deletedAt: overrides.deletedAt,
  } as Trade;
}

const trades: Trade[] = [
  createTrade({
    id: '1', result: 'Win', pnl: 150, date: '2026-04-01', time: '10:15',
    openTime: '2026-04-01T08:00:00Z', closeTime: '2026-04-01T09:30:00Z',
  }),
  createTrade({
    id: '2', result: 'Loss', pnl: -50, date: '2026-04-01', time: '19:00',
    pair: 'USDJPY', entryPrice: 151.25, stopLoss: 151.5, takeProfit: 150.75,
    openTime: '2026-04-01T18:00:00Z', closeTime: '2026-04-01T18:20:00Z',
  }),
  createTrade({ id: '3', result: 'BE', pnl: -10, date: '2026-04-02', time: '13:00', direction: 'Short' }),
  createTrade({
    id: '4', result: 'Win', pnl: 220.5, date: '2026-04-02', time: '16:30',
    pair: 'XAUUSD', assetType: 'Commodities', direction: 'Long',
    entryPrice: 2650, stopLoss: 2640, takeProfit: 2670, lots: 0.5,
  }),
  createTrade({ id: '5', result: 'Pending', pnl: 999, date: '2026-04-03' }),
];

function expectDeepClose(actual: unknown, expected: unknown, path = '$'): void {
  if (typeof expected === 'number') {
    expect(typeof actual, path).toBe('number');
    const a = actual as number;
    if (expected === Infinity || expected === -Infinity) {
      expect(a, path).toBe(expected);
    } else {
      expect(a, path).toBeCloseTo(expected, 9);
    }
    return;
  }
  if (expected === null || typeof expected !== 'object') {
    expect(actual, path).toEqual(expected);
    return;
  }
  expect(actual, path).not.toBeNull();
  expect(Array.isArray(actual), path).toBe(Array.isArray(expected));
  const aRec = actual as Record<string, unknown>;
  const eRec = expected as Record<string, unknown>;
  expect(Object.keys(aRec).sort(), `${path} keys`).toEqual(Object.keys(eRec).sort());
  for (const key of Object.keys(eRec)) {
    expectDeepClose(aRec[key], eRec[key], `${path}.${key}`);
  }
}

beforeAll(async () => {
  // jsdom rewrites import.meta.url to an http URL, so resolve from cwd
  // (vitest is run from the project root).
  const bytes = readFileSync(
    resolve(process.cwd(), 'rust/crates/jfx_stats/pkg/jfx_stats_bg.wasm'),
  );
  await wasmStats.initJfxStats(new Uint8Array(bytes));
});

describe('jfx_stats WASM parity with TS originals', () => {
  it('calculateStats matches on a mixed trade set', () => {
    expectDeepClose(wasmStats.calculateStats(trades as any), calculateStats(trades));
  });

  it('calculateStats matches on empty input', () => {
    expectDeepClose(wasmStats.calculateStats([]), calculateStats([]));
  });

  it('calculatePnL / calculatePnLAtPrice match', () => {
    for (const trade of trades) {
      expect(wasmStats.calculatePnL(trade as any)).toBeCloseTo(calculatePnL(trade), 9);
      expect(wasmStats.calculatePnLAtPrice(trade as any, trade.entryPrice + 0.01))
        .toBeCloseTo(calculatePnLAtPrice(trade, trade.entryPrice + 0.01), 9);
    }
  });

  it('calculateRiskReward matches', () => {
    const form = {
      entryPrice: '1.1000', stopLoss: '1.0900', takeProfit: '1.1200',
      exitPrice: '', lots: '1', assetType: 'Forex', pair: 'EURUSD', direction: 'Long',
    };
    expectDeepClose(wasmStats.calculateRiskReward(form), calculateRiskReward(form));
    expectDeepClose(
      wasmStats.calculateRiskReward({ entryPrice: '', stopLoss: '', takeProfit: '' }),
      calculateRiskReward({ entryPrice: '', stopLoss: '', takeProfit: '' }),
    );
  });

  it('dashboardSummary matches the Dashboard quick-stats memo', () => {
    expectDeepClose(wasmStats.dashboardSummary(trades as any), dashboardSummary(trades));
    expectDeepClose(wasmStats.dashboardSummary([]), dashboardSummary([]));
  });

  it('equityCurve matches the Dashboard equity memo', () => {
    expectDeepClose(wasmStats.equityCurve(trades as any), equityCurve(trades));
    expectDeepClose(wasmStats.equityCurve([]), equityCurve([]));
  });

  it('currentStreak matches the Dashboard trailing-streak memo', () => {
    expectDeepClose(wasmStats.currentStreak(trades as any), currentStreak(trades));
    const streaky = [
      createTrade({ id: 's1', result: 'Loss', pnl: -10, date: '2026-04-01' }),
      createTrade({ id: 's2', result: 'Win', pnl: 10, date: '2026-04-02' }),
      createTrade({ id: 's3', result: 'Win', pnl: 20, date: '2026-04-03' }),
      createTrade({ id: 's4', result: 'Win', pnl: 30, date: '2026-04-04' }),
    ];
    expectDeepClose(wasmStats.currentStreak(streaky as any), currentStreak(streaky));
    expectDeepClose(wasmStats.currentStreak([]), currentStreak([]));
  });

  it('ctraderContractSize matches getContractSize table', () => {
    for (const sym of ['EURUSD', 'XAUUSD', 'XAGUSD', 'BTCUSD', 'NAS100', 'USOIL', 'eur/usd', '', 'GBPJPY']) {
      expect(wasmStats.ctraderContractSize(sym)).toBe(getContractSize(sym));
    }
  });

  it('ctraderLiveGrossProfit matches calculateLivePositionProfit tick maths', () => {
    const cases = [
      // [pos, liveBidRaw, liveAskRaw, digits, isBuy, openHuman, currentHuman]
      [{ symbol: 'EURUSD', tradeSide: 'buy', volume: 1, openPrice: 1.1 }, 110020, undefined, 5, true, 1.1, 1.1002],
      [{ symbol: 'USDJPY', tradeSide: 'sell', volume: 1, openPrice: 151.25 }, undefined, 15135000, 3, false, 151.25, 151.35],
      [{ symbol: 'XAUUSD', tradeSide: 'buy', volume: 2, openPrice: 2650 }, 265050000, undefined, 2, true, 2650, 2650.5],
      [{ symbol: 'GBPUSD', tradeSide: 'buy', volume: 1, openPrice: 1.27 }, 127005, undefined, 5, true, 1.27, 1.27005],
      [{ symbol: 'EURCAD', tradeSide: 'sell', volume: 1, openPrice: 1.45 }, undefined, 145010, 5, false, 1.45, 1.4501],
    ] as const;
    for (const [pos, bid, ask, digits, isBuy, openHuman, currentHuman] of cases) {
      const ts = calculateLivePositionProfit(pos as any, bid, ask, digits);
      const wasm = wasmStats.ctraderLiveGrossProfit(pos.symbol, isBuy, openHuman, currentHuman, pos.volume);
      expect(wasm).toBeCloseTo(ts.liveProfit, 9);
    }
  });

  it('getSessionFromTime matches across the day', () => {
    for (const t of ['00:00', '08:59', '09:00', '14:59', '15:00', '17:59', '18:00', '23:59', 'bad']) {
      expect(wasmStats.getSessionFromTime(t)).toBe(getSessionFromTime(t));
    }
  });
});
