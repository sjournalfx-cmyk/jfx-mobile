import React, { useCallback, useEffect, useMemo } from 'react';
import { haptic } from '../../lib/haptics';
import { CtraderPositionRow } from '../CtraderPositionRow';
import { useCtraderSpots } from '../../hooks/useCtraderSpots';
import { requestCtraderAutoSync } from '../../hooks/useCtraderAutoSync';
import { calculateLivePositionProfit } from '../../lib/ctraderPnl';
import { notifyPositionClosed, notifyPositionModified, notifyMarginWarning, handleExecutionFailure } from '../../lib/tradingNotifications';
import type { CtraderQuoteSymbol } from '../../hooks/useCtraderSymbols';
import {
  optimisticAmendPosition,
  optimisticClosePosition,
  refreshCtraderLive,
  useCtraderLive,
} from '../../lib/ctraderLiveStore';

interface CtraderAccountCardProps {
  ctidAccountId?: string | null;
  isDemo?: boolean;
  symbols?: CtraderQuoteSymbol[];
  onGoConnect?: () => void;
}

const symbolNameFor = (p: { symbol?: unknown; symbolId?: unknown }, symbols: CtraderQuoteSymbol[]): string => {
  if (typeof p.symbol === 'string' && p.symbol && Number.isNaN(Number(p.symbol))) return p.symbol;
  const targetId = p.symbolId !== undefined ? p.symbolId : p.symbol;
  if (targetId !== undefined && targetId !== null) {
    const found = symbols.find((s) => String(s.symbolId) === String(targetId));
    if (found?.symbolName) return found.symbolName;
  }
  return p.symbol ? String(p.symbol) : 'Unknown';
};

const digitsFor = (symbolId: number, symbols: CtraderQuoteSymbol[]): number | undefined => {
  const d = Number(symbols.find((s) => Number(s.symbolId) === Number(symbolId))?.digits);
  return Number.isFinite(d) && d >= 0 && d <= 8 ? d : undefined;
};

/**
 * MT5-style Trade tab: account summary (broker, leverage, balance row) plus
 * the opened positions list (pending orders inline). Market execution lives
 * only in the quote-tap detail page — closes and SL/TP edits stay available here.
 */
export const CtraderAccountCard: React.FC<CtraderAccountCardProps> = ({
  ctidAccountId,
  isDemo = true,
  symbols = [],
  onGoConnect,
}) => {
  const numericAccountId = useMemo(() => {
    const n = Number(ctidAccountId);
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [ctidAccountId]);

  const live = useCtraderLive(numericAccountId, isDemo);
  const account = live?.account ?? null;
  const trader = live?.trader ?? null;
  const positions = useMemo(() => live?.positions ?? [], [live]);
  const orders = live?.orders ?? [];
  const isLoading = numericAccountId !== null && live === null;
  const error = live?.error ?? null;

  const handleClosePosition = useCallback(
    async (pos: any) => {
      if (numericAccountId === null) throw new Error('No cTrader account selected.');
      const sName = symbolNameFor(pos, symbols);
      const vol = Number(pos.volume);
      if (!Number.isFinite(vol) || vol <= 0) {
        const err = new Error('Position volume is invalid.');
        handleExecutionFailure(err, { symbol: sName });
        throw err;
      }
      const posId = Number(pos.positionId);
      if (!Number.isFinite(posId) || posId <= 0) {
        // Optimistic placeholder not yet confirmed by the broker.
        await refreshCtraderLive(numericAccountId, isDemo, true);
        return;
      }
      const rollback = optimisticClosePosition(numericAccountId, isDemo, posId, vol);
      try {
        const svc = await import('../../services/ctraderService');
        await svc.closePosition(numericAccountId, posId, vol, isDemo);
        // Pull the journal auto-sync forward so the closed trade shows in
        // Trade History within seconds (debounced with the ws event path).
        requestCtraderAutoSync(1500);
        const closedPnl = typeof pos.profit === 'number' && Number.isFinite(pos.profit)
          ? pos.profit
          : undefined;
        notifyPositionClosed({
          symbol: sName,
          side: pos.tradeSide === 2 || pos.tradeSide === 'sell' ? 'sell' : 'buy',
          volume: vol,
          pnl: closedPnl,
        });
        void refreshCtraderLive(numericAccountId, isDemo, true).catch(() => {});
      } catch (e: any) {
        rollback();
        handleExecutionFailure(e, { symbol: sName });
        throw e;
      }
    },
    [numericAccountId, isDemo, symbols]
  );

  const handleSaveSltp = useCallback(
    async (pos: any, stopLoss?: number, takeProfit?: number) => {
      if (numericAccountId === null) throw new Error('No cTrader account selected.');
      const sName = symbolNameFor(pos, symbols);
      const posId = Number(pos.positionId);
      if (!Number.isFinite(posId) || posId <= 0) {
        // Optimistic placeholder not confirmed by the broker yet.
        await refreshCtraderLive(numericAccountId, isDemo, true);
        throw new Error('Position is still syncing — try again in a moment.');
      }
      const rollback = optimisticAmendPosition(numericAccountId, isDemo, posId, { stopLoss, takeProfit });
      try {
        const svc = await import('../../services/ctraderService');
        await svc.amendPositionSltp(numericAccountId, posId, { stopLoss, takeProfit, isDemo });
        notifyPositionModified({
          symbol: sName,
          positionId: pos.positionId,
          stopLoss,
          takeProfit,
        });
        void refreshCtraderLive(numericAccountId, isDemo, true).catch(() => {});
      } catch (e: any) {
        rollback();
        handleExecutionFailure(e, { symbol: sName });
        throw e;
      }
    },
    [numericAccountId, isDemo, symbols]
  );

  const heldKey = useMemo(
    () =>
      [...new Set(positions.map((p) => Number(p.symbolId)).filter((n) => Number.isFinite(n)))]
        .sort((a, b) => a - b)
        .join(','),
    [positions]
  );
  // Live spot ticks for all held symbols — used for real-time P/L in rows.
  const heldIds = useMemo(() => (heldKey === '' ? [] : heldKey.split(',').map(Number)), [heldKey]);
  const spotTicks = useCtraderSpots(ctidAccountId, isDemo, heldIds);

  const balance = Number(trader?.balance ?? (account as any)?.balance ?? 0);
  // Compute live floating P/L from spot ticks to derive real-time equity.
  const liveFloatingTotal = useMemo(() => {
    let total = 0;
    for (const pos of positions) {
      const symDigits = digitsFor(Number(pos.symbolId), symbols) ?? 5;
      const tick = spotTicks[String(pos.symbolId)];
      const res = calculateLivePositionProfit(pos, tick?.bid, tick?.ask, symDigits);
      total += res.floating;
    }
    return total;
  }, [positions, spotTicks, symbols]);
  const equity = positions.length > 0 ? balance + liveFloatingTotal : Number(trader?.equity ?? (account as any)?.equity ?? balance);
  const margin = Number(trader?.margin ?? 0);

  useEffect(() => {
    if (margin > 0 && equity > 0) {
      const marginLevel = (equity / margin) * 100;
      if (marginLevel <= 100) {
        notifyMarginWarning({ marginLevel, equity, margin });
      }
    }
  }, [margin, equity]);

  if (numericAccountId === null) {
    return (
      <div className="px-4 pt-4 pb-28">
        <div className="p-5 rounded-2xl border bg-[#0a0a0a] border-zinc-800/80 text-center">
          <p className="text-[15px] font-bold text-white">No cTrader account linked</p>
          <p className="text-[12px] text-zinc-500 mt-1">Link this portfolio to see your account here.</p>
          <button
            onClick={() => {
              try {
                haptic.selection();
              } catch {}
              onGoConnect?.();
            }}
            className="mt-3 h-11 px-5 rounded-xl bg-[#FF4F01] text-white text-xs font-bold active:scale-95 transition-all"
          >
            Connect cTrader
          </button>
        </div>
      </div>
    );
  }

  const server = (account as any)?.server || trader?.brokerName || 'cTrader';
  const leverage = trader?.leverageInCents ? trader.leverageInCents / 100 : 100;
  const depositAsset = trader?.depositAsset || (account as any)?.currency || (trader?.depositAssetId ? `Asset #${trader.depositAssetId}` : 'USD');
  const level = margin > 0 && equity > 0 ? `${Math.round((equity / margin) * 100)}%` : '—';

  return (
    <div className="px-2.5 pt-2 pb-28">
      <div className="rounded-lg border border-white/5 bg-white/[0.01] overflow-hidden">
        {/* Broker row */}
        <div className="px-3 py-2.5 border-b border-white/5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[10px] text-zinc-500 leading-tight">Broker Server</p>
              <p className="text-xs font-semibold text-white truncate leading-tight mt-px">{server}</p>
              <p className="text-[10px] text-zinc-500 leading-tight mt-1">Deposit Currency</p>
              <p className="text-xs font-semibold text-white truncate leading-tight mt-px">{depositAsset}</p>
            </div>
            <div className="text-right shrink-0">
              <span className={`text-[9px] font-bold uppercase tracking-wide ${isDemo ? 'text-amber-300' : 'text-emerald-300'}`}>
                {isDemo ? 'Demo' : 'Live'}
              </span>
              <p className="text-[10px] text-zinc-500 leading-tight mt-1">Leverage</p>
              <p className="text-xs font-semibold text-white leading-tight mt-px">1:{leverage}</p>
              <p className="text-[10px] text-zinc-500 leading-tight mt-1">Hedging Enabled</p>
              <p className="text-xs font-semibold text-white leading-tight mt-px">{trader?.isHedgingEnabled ? 'Yes' : 'No'}</p>
            </div>
          </div>
        </div>

        {/* Balance row */}
        <div className="grid grid-cols-4 border-b border-white/5">
          {[
            { label: 'Balance', value: balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }), tone: 'text-white' },
            { label: 'Equity', value: equity.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }), tone: equity > 0 ? 'text-white' : 'text-[#e5484d]' },
            { label: 'Margin', value: margin.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }), tone: 'text-white' },
            { label: 'Level', value: level, tone: 'text-white' },
          ].map((c) => (
            <div key={c.label} className="p-2 border-r border-white/5 last:border-0">
              <span className="text-[9px] uppercase tracking-wide text-zinc-500">{c.label}</span>
              <p className={`text-[13px] font-bold mt-px tabular-nums truncate ${c.tone}`}>{c.value}</p>
            </div>
          ))}
        </div>

        <div className="px-2.5 pb-2.5 pt-1">
          <div>
              {isLoading && positions.length === 0 && orders.length === 0 ? (
                <p className="text-[11px] text-zinc-500 text-center py-6">Loading account…</p>
              ) : positions.length === 0 && orders.length === 0 ? (
                <p className="text-[11px] text-zinc-500 text-center py-6 leading-relaxed">
                  No open positions. Tap any pair in Quotes to open the trade screen.
                </p>
              ) : (
                <div className="max-h-[420px] overflow-y-auto custom-scrollbar pb-1">
                  {positions.map((p, idx) => {
                    const tick = spotTicks[String(p.symbolId)];
                    return (
                      <CtraderPositionRow
                        key={`pos_${p.positionId ?? idx}`}
                        position={p}
                        symbolName={symbolNameFor(p, symbols)}
                        digits={digitsFor(Number(p.symbolId), symbols)}
                        liveBid={tick?.bid}
                        liveAsk={tick?.ask}
                        onClose={handleClosePosition}
                        onSaveSltp={handleSaveSltp}
                      />
                    );
                  })}
                  {orders.length > 0 && <p className="text-[10px] font-semibold text-zinc-500 pt-2 pb-0.5">Pending ({orders.length})</p>}
                  {orders.map((o: any, idx: number) => {
                    const trigger = o.limitPrice ?? o.stopPrice;
                    return (
                      <div key={`ord_${o.orderId ?? idx}`} className="flex items-center justify-between py-2 border-b border-white/5 last:border-0">
                        <div className="min-w-0 pr-3 flex-1">
                          <h3 className="text-[13px] font-bold uppercase tracking-tight leading-tight text-white truncate">
                            {symbolNameFor(o, symbols)}
                          </h3>
                          <p className="text-[11px] leading-tight mt-0.5 text-zinc-500 capitalize">
                            {o.tradeSide === 'sell' ? 'Sell' : 'Buy'} {String(o.orderType || '').replace('_', ' ')} · {Number(o.volume || 0).toFixed(2)}
                          </p>
                        </div>
                        <span className="text-[11px] font-semibold tabular-nums text-zinc-500 shrink-0">
                          {trigger !== undefined ? `@ ${trigger}` : 'Market'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
              {error && <p className="text-[11px] font-medium text-rose-400 pt-1">{error}</p>}
          </div>
        </div>
      </div>
    </div>
  );
};
