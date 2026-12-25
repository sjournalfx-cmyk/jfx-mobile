import { Trade } from '../types';
import { calculatePnLAtPrice } from './trade-calculations';
import { getCompletedTrades, sortTradesChronologically } from './analyticsUtils';
import { jfxStatsWasm } from './jfxStats';

const toFiniteNumber = (value: unknown, fallback = 0): number => {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const safeDateKey = (date: string | undefined): string | null => {
  if (!date || typeof date !== 'string') return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
};

const calculateStatsTs = (trades: Trade[]) => {
  const safeTrades = getCompletedTrades(trades || []);
  const wins = safeTrades.filter(t => t.result === 'Win');
  const losses = safeTrades.filter(t => t.result === 'Loss');
  const totalCount = safeTrades.length;
  
  const grossProfit = safeTrades.filter(t => toFiniteNumber(t.pnl, 0) > 0).reduce((acc, t) => acc + toFiniteNumber(t.pnl, 0), 0);
  const grossLoss = Math.abs(safeTrades.filter(t => toFiniteNumber(t.pnl, 0) < 0).reduce((acc, t) => acc + toFiniteNumber(t.pnl, 0), 0));
  const netProfit = safeTrades.reduce((acc, t) => acc + toFiniteNumber(t.pnl, 0), 0);
  
  const winRate = totalCount > 0 ? (wins.length / totalCount) * 100 : 0;
  const profitFactor = grossLoss > 0 ? (grossProfit / grossLoss) : (grossProfit > 0 ? Infinity : 0);
  
  const totalCommissions = safeTrades.reduce((acc, t) => acc + (t.commissions || 0), 0);
  const totalFees = safeTrades.reduce((acc, t) => acc + (t.fees || 0), 0);
  const totalSwap = safeTrades.reduce((acc, t) => acc + (t.swap || 0), 0);

  const avgWin = wins.length > 0 ? grossProfit / wins.length : 0;
  const avgLoss = losses.length > 0 ? grossLoss / losses.length : 0;
  const riskRewardRatio = avgLoss > 0 ? (avgWin / avgLoss) : 0;

  // Streak calculations
  let maxWins = 0;
  let maxLosses = 0;
  let currentWins = 0;
  let currentLosses = 0;

  const sortedByTime = sortTradesChronologically(safeTrades);

  sortedByTime.forEach(t => {
    if (t.result === 'Win') {
      currentWins++;
      currentLosses = 0;
      if (currentWins > maxWins) maxWins = currentWins;
    } else if (t.result === 'Loss') {
      currentLosses++;
      currentWins = 0;
      if (currentLosses > maxLosses) maxLosses = currentLosses;
    } else {
      currentWins = 0;
      currentLosses = 0;
    }
  });

  // Hold time calculations (in minutes)
  const calculateHoldTime = (t: Trade) => {
    if (t.openTime && t.closeTime) {
      const start = new Date(t.openTime).getTime();
      const end = new Date(t.closeTime).getTime();
      const holdTime = (end - start) / (1000 * 60);
      return Number.isFinite(holdTime) ? holdTime : null;
    }
    return null;
  };

  const holdTimes = safeTrades.map(calculateHoldTime).filter((h): h is number => h !== null);
  const winHoldTimes = wins.map(calculateHoldTime).filter((h): h is number => h !== null);
  const lossHoldTimes = losses.map(calculateHoldTime).filter((h): h is number => h !== null);
  const beHoldTimes = safeTrades.filter(t => t.result === 'BE').map(calculateHoldTime).filter((h): h is number => h !== null);

  const avgHoldTime = holdTimes.length > 0 ? holdTimes.reduce((a, b) => a + b, 0) / holdTimes.length : 0;
  const avgWinHoldTime = winHoldTimes.length > 0 ? winHoldTimes.reduce((a, b) => a + b, 0) / winHoldTimes.length : 0;
  const avgLossHoldTime = lossHoldTimes.length > 0 ? lossHoldTimes.reduce((a, b) => a + b, 0) / lossHoldTimes.length : 0;
  const avgBEHoldTime = beHoldTimes.length > 0 ? beHoldTimes.reduce((a, b) => a + b, 0) / beHoldTimes.length : 0;

  // Daily Stats
  const dailyPnL: Record<string, number> = {};
  safeTrades.forEach(t => {
    const key = safeDateKey(t.date);
    if (!key) return;
    dailyPnL[key] = (dailyPnL[key] || 0) + toFiniteNumber(t.pnl, 0);
  });

  const dailyStats = Object.values(dailyPnL);
  const winningDays = dailyStats.filter(p => p > 0);
  const losingDays = dailyStats.filter(p => p < 0);
  const breakevenDays = dailyStats.filter(p => p === 0);

  const avgDailyPnL = dailyStats.length > 0 ? netProfit / dailyStats.length : 0;
  const avgWinningDay = winningDays.length > 0 ? winningDays.reduce((a, b) => a + b, 0) / winningDays.length : 0;
  const avgLosingDay = losingDays.length > 0 ? Math.abs(losingDays.reduce((a, b) => a + b, 0) / losingDays.length) : 0;


  const largestProfit = Math.max(0, ...safeTrades.map(t => toFiniteNumber(t.pnl, 0)));
  const largestLoss = Math.min(0, ...safeTrades.map(t => toFiniteNumber(t.pnl, 0)));
  
  const largestWinDay = Math.max(0, ...dailyStats);
  const largestLossDay = Math.min(0, ...dailyStats);

  // Daily Streaks
  let maxWinDays = 0;
  let maxLossDays = 0;
  let currentWinDays = 0;
  let currentLossDays = 0;

  const sortedDates = Object.keys(dailyPnL).sort();
  sortedDates.forEach(date => {
    const pnl = dailyPnL[date];
    if (pnl > 0) {
      currentWinDays++;
      currentLossDays = 0;
      if (currentWinDays > maxWinDays) maxWinDays = currentWinDays;
    } else if (pnl < 0) {
      currentLossDays++;
      currentWinDays = 0;
      if (currentLossDays > maxLossDays) maxLossDays = currentLossDays;
    } else {
      currentWinDays = 0;
      currentLossDays = 0;
    }
  });

  // Drawdown — peak tracks highest equity; initialised to 0 (PnL relative baseline).
  // NOTE: for accurate percentage drawdown callers should pass the account starting balance.
  let peak = 0;
  let currentEquity = 0;
  let maxDD = 0;
  let totalDD = 0;
  let ddCount = 0;

  sortedByTime.forEach(t => {
    currentEquity += toFiniteNumber(t.pnl, 0);
    if (currentEquity > peak) {
      peak = currentEquity;
    }
    const dd = peak - currentEquity;
    if (dd > 0) {
      if (dd > maxDD) maxDD = dd;
      totalDD += dd;
      ddCount++;
    }
  });

  // Pair Stats
  const pairStats: Record<string, { pnl: number, trades: number, wins: number }> = {};
  safeTrades.forEach(t => {
    const pair = (t.pair || 'UNKNOWN').toUpperCase();
    if (!pairStats[pair]) pairStats[pair] = { pnl: 0, trades: 0, wins: 0 };
    pairStats[pair].pnl += toFiniteNumber(t.pnl, 0);
    pairStats[pair].trades += 1;
    if (t.result === 'Win') pairStats[pair].wins += 1;
  });

  const sortedPairs = Object.entries(pairStats).sort((a, b) => b[1].pnl - a[1].pnl);
  const bestPair = sortedPairs[0] ? { symbol: sortedPairs[0][0], pnl: sortedPairs[0][1].pnl } : null;
  const worstPair = sortedPairs[sortedPairs.length - 1] ? { symbol: sortedPairs[sortedPairs.length - 1][0], pnl: sortedPairs[sortedPairs.length - 1][1].pnl } : null;

  return {
    netProfit,
    grossProfit,
    grossLoss,
    winRate,
    profitFactor,
    avgWin,
    avgLoss,
    rrRatio: riskRewardRatio,
    totalTrades: safeTrades.length,
    numWins: wins.length,
    numLosses: losses.length,
    numBE: safeTrades.filter(t => t.result === 'BE').length,
    maxConsecutiveWins: maxWins,
    maxConsecutiveLosses: maxLosses,
    largestProfit,
    largestLoss,
    totalCommissions,
    totalFees,
    totalSwap,
    avgHoldTime,
    avgWinHoldTime,
    avgLossHoldTime,
    avgBEHoldTime,
    avgTradePnL: totalCount > 0 ? netProfit / totalCount : 0,
    
    // Column 2
    openTrades: trades.filter(t => t.result === 'Pending').length,
    totalTradingDays: Object.keys(dailyPnL).length,
    winningDays: winningDays.length,
    losingDays: losingDays.length,
    breakevenDays: breakevenDays.length,
    avgDailyPnL,
    avgWinningDay,
    avgLosingDay,
    largestWinDay,
    largestLossDay,
    tradeExpectancy: totalCount > 0 ? (winRate/100 * avgWin) - ((1 - winRate/100) * avgLoss) : 0,
    maxDrawdown: maxDD,
    avgDrawdown: ddCount > 0 ? totalDD / ddCount : 0,
    maxConsecutiveWinDays: maxWinDays,
    maxConsecutiveLossDays: maxLossDays,
    
    // Pair Stats for AI Snapshot
    pairStats,
    bestPair,
    worstPair,
    
    avgPlannedR: totalCount > 0 ? safeTrades.reduce((acc, t) => acc + toFiniteNumber(t.rr, 0), 0) / totalCount : 0,
    avgRealizedR: (() => {
      const realizedRs = safeTrades
        .map((trade) => {
          const riskAmount = Math.abs(calculatePnLAtPrice(trade, toFiniteNumber(trade.stopLoss, NaN)));
          if (!Number.isFinite(riskAmount) || riskAmount <= 0) {
            return null;
          }
          return toFiniteNumber(trade.pnl, 0) / riskAmount;
        })
        .filter((value): value is number => value !== null);

      return realizedRs.length > 0 ? realizedRs.reduce((acc, value) => acc + value, 0) / realizedRs.length : 0;
    })(),
    // Number of trades that had a valid Stop Loss — used to show 'N/A' vs '0.00R' in the UI
    validRealizedRCount: safeTrades.filter(t => {
      const sl = toFiniteNumber(t.stopLoss, NaN);
      return Number.isFinite(sl) && sl > 0;
    }).length,
  };
};

/**
 * Canonical `calculateStats`: delegates to the Rust/WASM `jfx_stats` crate
 * once initialised (see lib/jfxStats.ts), otherwise uses the TS
 * implementation above. Both produce identical results (parity-tested).
 */
export const calculateStats = (trades: Trade[]) => {
  const wasm = jfxStatsWasm();
  if (wasm) {
    try {
      return wasm.calculateStats(trades as any) as ReturnType<typeof calculateStatsTs>;
    } catch {
      // fall through to the TS implementation
    }
  }
  return calculateStatsTs(trades);
};

/** Shape of the Dashboard quick-stats memo (totalPnL + string profit factor). */
export interface DashboardSummaryResult {
  totalPnL: number;
  numWins: number;
  numLosses: number;
  winRate: number;
  profitFactor: string;
}

const dashboardSummaryTs = (trades: Trade[]): DashboardSummaryResult => {
  const list = trades || [];
  const totalPnL = list.reduce((acc, t) => acc + (Number.isFinite(Number(t.pnl)) ? Number(t.pnl) : 0), 0);
  const wins = list.filter(t => t.result === 'Win');
  const losses = list.filter(t => t.result === 'Loss');
  const grossProfit = wins.reduce((acc, t) => acc + toFiniteNumber(t.pnl, 0), 0);
  const grossLoss = Math.abs(losses.reduce((acc, t) => acc + toFiniteNumber(t.pnl, 0), 0));
  const profitFactor = grossLoss > 0 ? (grossProfit / grossLoss).toFixed(2) : (grossProfit > 0 ? '9.9' : '0.00');
  // winRate denominator is ALL passed trades (incl. BE/Pending), matching
  // the Rust port; Dashboard itself only consumes totalPnL/profitFactor.
  return {
    totalPnL,
    numWins: wins.length,
    numLosses: losses.length,
    winRate: list.length > 0 ? parseFloat(((wins.length / list.length) * 100).toFixed(1)) : 0,
    profitFactor,
  };
};

/** Dashboard quick-stats memo, WASM-preferred (see calculateStats). */
export const dashboardSummary = (trades: Trade[]): DashboardSummaryResult => {
  const wasm = jfxStatsWasm();
  if (wasm) {
    try { return wasm.dashboardSummary(trades as any) as DashboardSummaryResult; } catch { /* TS fallback */ }
  }
  return dashboardSummaryTs(trades);
};

const equityCurveTs = (trades: Trade[]): number[] => {
  let cumulative = 0;
  const data = [0];
  sortTradesChronologically(trades || []).forEach(t => {
    cumulative += Number.isFinite(Number(t.pnl)) ? Number(t.pnl) : 0;
    data.push(cumulative);
  });
  return data;
};

/** Dashboard equity-curve memo, WASM-preferred. */
export const equityCurve = (trades: Trade[]): number[] => {
  const wasm = jfxStatsWasm();
  if (wasm) {
    try { return wasm.equityCurve(trades as any); } catch { /* TS fallback */ }
  }
  return equityCurveTs(trades);
};

export interface CurrentStreakResult { count: number; type: 'Win' | 'Loss' }

const currentStreakTs = (trades: Trade[]): CurrentStreakResult | null => {
  if (!trades || trades.length === 0) return null;
  const sorted = sortTradesChronologically([...trades]);
  let count = 0;
  let type: 'Win' | 'Loss' | null = null;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const r = sorted[i].result;
    if (r !== 'Win' && r !== 'Loss') break;
    if (type === null) { type = r as 'Win' | 'Loss'; count = 1; }
    else if (r === type) count++;
    else break;
  }
  return type ? { count, type } : null;
};

/** Dashboard trailing-streak memo, WASM-preferred. */
export const currentStreak = (trades: Trade[]): CurrentStreakResult | null => {
  const wasm = jfxStatsWasm();
  if (wasm) {
    try { return wasm.currentStreak(trades as any) as CurrentStreakResult | null; } catch { /* TS fallback */ }
  }
  return currentStreakTs(trades);
};
