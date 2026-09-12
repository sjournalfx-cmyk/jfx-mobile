import React, { useMemo } from 'react';
import { Trade, UserProfile, EASession } from '../../../types';
import { calculateStats } from '../../../lib/statsUtils';
import { getCompletedTrades } from '../../../lib/analyticsUtils';
import SessionClock from '../../SessionClock';
import DailyQuote from '../../DailyQuote';
import OpenPositions from '../../OpenPositions';
import { MobileEconomicCalendarWidget } from '../MobileEconomicCalendarWidget';

interface MobileDashboardViewProps {
  trades: Trade[];
  userProfile?: UserProfile;
  eaSession?: EASession | null;
  lastKnownBridgeBalance?: import('../../../lib/bridgeBalance').StoredBridgeBalance | number | null;
  isDarkMode?: boolean;
}

export const MobileDashboardView: React.FC<MobileDashboardViewProps> = ({
  trades,
  userProfile,
  eaSession,
  lastKnownBridgeBalance,
}) => {
  const completedTrades = useMemo(() => getCompletedTrades(trades), [trades]);
  const stats = useMemo(() => calculateStats(completedTrades), [completedTrades]);

  const currencySymbol = userProfile?.currencySymbol || '$';

  const fmt = (val: number, showSign = false): string => {
    const abs = Math.abs(val).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
    if (showSign) return val >= 0 ? `+${currencySymbol}${abs}` : `-${currencySymbol}${abs}`;
    return `${currencySymbol}${abs}`;
  };

  const totalTrades = completedTrades.length;
  const realizedPnL = stats.netProfit || 0;
  const profitFactor = (stats.profitFactor && Number.isFinite(stats.profitFactor))
    ? stats.profitFactor.toFixed(2) : '0.00';
  const winRate = stats.winRate ? Number(stats.winRate).toFixed(1) : '0.0';
  const wins = completedTrades.filter(t => t.result === 'Win').length;
  const losses = completedTrades.filter(t => t.result === 'Loss').length;

  // Balance
  const initialBal = userProfile?.initialBalance || 0;
  const rawBridgeBalance = typeof lastKnownBridgeBalance === 'number'
    ? lastKnownBridgeBalance
    : (lastKnownBridgeBalance as any)?.balance;
  const currentBalance = rawBridgeBalance ?? (initialBal + realizedPnL);

  // Live positions
  const openPositionsData = useMemo(() => {
    const raw = eaSession?.data?.openPositions || [];
    return raw.map(p => ({
      ticket: p.ticket,
      symbol: p.symbol,
      type: p.type,
      openTime: p.time ? new Date(p.time * 1000).toISOString() : new Date().toISOString(),
      openPrice: p.open_price,
      currentPrice: p.current_price,
      sl: p.sl || 0,
      tp: p.tp || 0,
      lots: p.volume,
      swap: 0,
      profit: p.profit,
      comment: p.comment,
    }));
  }, [eaSession]);

  return (
    <div className="pb-nav px-3.5 pt-3 space-y-3.5">
      {/* 1. Daily Motivation / Quote Widget */}
      <DailyQuote isDarkMode={true} />

      {/* 2. Live Global Session Clock */}
      <SessionClock isDarkMode={true} />

      {/* 3. Stats Grid — 2x2 on mobile (matches desktop) */}
      <div className="grid grid-cols-2 gap-3">
        <div className="p-4 rounded-[16px] border-0 bg-[#0a0a0a] text-white">
          <p className="text-[11px] font-bold uppercase tracking-widest opacity-40 text-left">Net PnL</p>
          <p className="text-[22px] font-black jfx-value-mono text-white mt-1">{fmt(realizedPnL, true)}</p>
        </div>
        <div className="p-4 rounded-[16px] border-0 bg-[#0a0a0a] text-white">
          <p className="text-[11px] font-bold uppercase tracking-widest opacity-40 text-left">Win Rate</p>
          <p className="text-[22px] font-black jfx-value-mono text-white mt-1">{winRate}%</p>
          <p className="text-[11px] font-medium opacity-40 mt-1">{wins}W - {losses}L</p>
        </div>
        <div className="p-4 rounded-[16px] border-0 bg-[#0a0a0a] text-white">
          <p className="text-[11px] font-bold uppercase tracking-widest opacity-40 text-left">Profit Factor</p>
          <p className="text-[22px] font-black jfx-value-mono text-white mt-1">{profitFactor}</p>
        </div>
        <div className="p-4 rounded-[16px] border-0 bg-[#0a0a0a] text-white">
          <p className="text-[11px] font-bold uppercase tracking-widest opacity-40 text-left">Total Trades</p>
          <p className="text-[22px] font-black jfx-value-mono text-white mt-1">{totalTrades}</p>
        </div>
      </div>

      {/* 4. Economic Calendar */}
      <MobileEconomicCalendarWidget />

      {/* 5. Live Positions Widget */}
      {openPositionsData.length > 0 && (
        <div className="jfx-card p-4">
          <p className="jfx-label mb-3">Bridge Open Positions</p>
          <OpenPositions positions={openPositionsData} isDarkMode={true} currencySymbol={currencySymbol} />
        </div>
      )}

      {/* 6. Account Balance */}
      <div className="jfx-card p-4">
        <p className="jfx-label mb-2">Account Balance</p>
        <p className="text-[22px] font-black jfx-value-mono text-white">{fmt(currentBalance)}</p>
        {initialBal > 0 && (
          <p className="jfx-caption mt-1.5">
            Initial {fmt(initialBal)} · {realizedPnL >= 0 ? '+' : ''}{((realizedPnL / initialBal) * 100).toFixed(1)}% ROI
          </p>
        )}
      </div>
    </div>
  );
};
