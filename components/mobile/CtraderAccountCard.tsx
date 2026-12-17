import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { haptic } from '../../lib/haptics';
import { CtraderPositionRow } from '../CtraderPositionRow';
import { useCtraderSpots } from '../../hooks/useCtraderSpots';
import { requestCtraderAutoSync } from '../../hooks/useCtraderAutoSync';
import { calculateLivePositionProfit } from '../../lib/ctraderPnl';
import { describePendingOrder, extractSymbolId, symbolNameFor } from '../../lib/ctraderOrders';
import { notifyPositionClosed, notifyPositionModified, notifyOrderCancelled, notifyMarginWarning, handleExecutionFailure } from '../../lib/tradingNotifications';
import type { CtraderQuoteSymbol } from '../../hooks/useCtraderSymbols';
import { refreshCtraderLive, useCtraderLive } from '../../lib/ctraderLiveStore';

interface CtraderAccountCardProps {
  ctidAccountId?: string | null;
  isDemo?: boolean;
  symbols?: CtraderQuoteSymbol[];
  onGoConnect?: () => void;
}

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

  // Symbols referenced by held positions/orders but missing from the loaded
  // list (e.g. pending orders carrying tradeData.symbolId) are fetched by
  // id and cached locally, so rows never render "UNKNOWN" for a known id.
  const [extraSymbols, setExtraSymbols] = useState<Record<number, CtraderQuoteSymbol>>({});
  const attemptedSymbolIds = useRef<Set<number>>(new Set());
  const displaySymbols = useMemo(() => {
    const known = new Set(symbols.map((s) => Number(s.symbolId)));
    const extra = Object.values(extraSymbols).filter((s) => !known.has(Number(s.symbolId)));
    return extra.length > 0 ? [...symbols, ...extra] : symbols;
  }, [symbols, extraSymbols]);

  useEffect(() => {
    if (numericAccountId === null) return;
    const missing = [...positions, ...orders]
      .map((o: any) => extractSymbolId(o))
      .filter(
        (id): id is number =>
          id !== undefined &&
          !displaySymbols.some((s) => Number(s.symbolId) === id) &&
          !attemptedSymbolIds.current.has(id)
      );
    if (missing.length === 0) return;
    missing.forEach((id) => attemptedSymbolIds.current.add(id));
    let alive = true;
    void (async () => {
      try {
        const svc = await import('../../services/ctraderService');
        for (const id of missing) {
          const sym = await svc.getSymbolById(numericAccountId, id, isDemo);
          if (sym && alive) {
            setExtraSymbols((prev) =>
              prev[sym.symbolId] ? prev : { ...prev, [sym.symbolId]: sym as CtraderQuoteSymbol }
            );
          }
        }
      } catch {
        /* offline: rows keep the #id fallback */
      }
    })();
    return () => {
      alive = false;
    };
  }, [positions, orders, numericAccountId, isDemo, displaySymbols]);

  const refreshPositions = useCallback(async () => {
    if (numericAccountId === null) return;
    await refreshCtraderLive(numericAccountId, isDemo, true);
  }, [numericAccountId, isDemo]);

  const handleClosePosition = useCallback(
    async (pos: any) => {
      if (numericAccountId === null) throw new Error('No cTrader account selected.');
      const sName = symbolNameFor(pos, displaySymbols);
      try {
        const svc = await import('../../services/ctraderService');
        await svc.closePosition(numericAccountId, Number(pos.positionId), Number(pos.volume) || 0, isDemo);
        // Pull the journal auto-sync forward so the closed trade shows in
        // Trade History within seconds (debounced with the ws event path).
        requestCtraderAutoSync(1500);
        notifyPositionClosed({
          symbol: sName,
          side: pos.tradeSide === 2 || pos.tradeSide === 'sell' ? 'sell' : 'buy',
          volume: Number(pos.volume) || 0,
          pnl: pos.pnl ?? pos.unrealizedPnl,
        });
        await refreshPositions();
      } catch (e: any) {
        handleExecutionFailure(e, { symbol: sName });
      }
    },
    [numericAccountId, isDemo, refreshPositions, displaySymbols]
  );

  const handleSaveSltp = useCallback(
    async (pos: any, stopLoss?: number, takeProfit?: number) => {
      if (numericAccountId === null) throw new Error('No cTrader account selected.');
      const sName = symbolNameFor(pos, displaySymbols);
      try {
        const svc = await import('../../services/ctraderService');
        await svc.amendPositionSltp(numericAccountId, Number(pos.positionId), { stopLoss, takeProfit, isDemo });
        notifyPositionModified({
          symbol: sName,
          positionId: pos.positionId,
          stopLoss,
          takeProfit,
        });
        await refreshPositions();
      } catch (e: any) {
        handleExecutionFailure(e, { symbol: sName });
      }
    },
    [numericAccountId, isDemo, refreshPositions, displaySymbols]
  );

  const [cancellingOrderId, setCancellingOrderId] = useState<number | null>(null);

  const handleCancelOrder = useCallback(
    async (order: any) => {
      if (numericAccountId === null) return;
      const display = describePendingOrder(order, displaySymbols);
      if (display.orderId === undefined || cancellingOrderId !== null) return;
      setCancellingOrderId(display.orderId);
      try {
        try {
          haptic.selection();
        } catch {}
        const svc = await import('../../services/ctraderService');
        await svc.cancelOrder(numericAccountId, display.orderId, isDemo);
        notifyOrderCancelled({ symbol: display.symbolName, orderId: display.orderId });
        await refreshPositions();
      } catch (e: any) {
        handleExecutionFailure(e, { symbol: display.symbolName });
      } finally {
        setCancellingOrderId(null);
      }
    },
    [numericAccountId, isDemo, refreshPositions, displaySymbols, cancellingOrderId]
  );

  const heldKey = useMemo(
    () =>
      [
        ...new Set(
          [...positions, ...orders]
            .map((p: any) => extractSymbolId(p))
            .filter((n): n is number => n !== undefined)
        ),
      ]
        .sort((a, b) => a - b)
        .join(','),
    [positions, orders]
  );
  // Live spot ticks for all held symbols — used for real-time P/L in rows.
  const heldIds = useMemo(() => (heldKey === '' ? [] : heldKey.split(',').map(Number)), [heldKey]);
  const spotTicks = useCtraderSpots(ctidAccountId, isDemo, heldIds);

  const balance = Number(trader?.balance ?? (account as any)?.balance ?? 0);
  // Compute live floating P/L from spot ticks to derive real-time equity.
  const liveFloatingTotal = useMemo(() => {
    let total = 0;
    for (const pos of positions) {
      const posSymbolId = extractSymbolId(pos);
      const symDigits = (posSymbolId !== undefined ? digitsFor(posSymbolId, displaySymbols) : undefined) ?? 5;
      const tick = posSymbolId !== undefined ? spotTicks[String(posSymbolId)] : undefined;
      const res = calculateLivePositionProfit(pos, tick?.bid, tick?.ask, symDigits);
      total += res.floating;
    }
    return total;
  }, [positions, spotTicks, displaySymbols]);
  const equity = positions.length > 0 ? balance + liveFloatingTotal : Number(trader?.equity ?? (account as any)?.equity ?? 0);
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
  const depositAsset = trader?.depositAsset || (account as any)?.currency || 'USD';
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
                <div className="max-h-[320px] overflow-y-auto custom-scrollbar">
                  {positions.map((p, idx) => {
                    const posSymbolId = extractSymbolId(p);
                    const tick = posSymbolId !== undefined ? spotTicks[String(posSymbolId)] : undefined;
                    return (
                      <CtraderPositionRow
                        key={`pos_${p.positionId ?? idx}`}
                        position={p}
                        symbolName={symbolNameFor(p, displaySymbols)}
                        digits={posSymbolId !== undefined ? digitsFor(posSymbolId, displaySymbols) : undefined}
                        liveBid={tick?.bid}
                        liveAsk={tick?.ask}
                        onClose={handleClosePosition}
                        onSaveSltp={handleSaveSltp}
                      />
                    );
                  })}
                  {orders.length > 0 && <p className="text-[10px] font-semibold text-zinc-500 pt-2 pb-0.5">Pending ({orders.length})</p>}
                  {orders.map((o: any, idx: number) => {
                    const display = describePendingOrder(o, displaySymbols);
                    const isCancelling = display.orderId !== undefined && cancellingOrderId === display.orderId;
                    return (
                      <div key={`ord_${display.orderId ?? idx}`} className="flex items-center justify-between py-2 border-b border-white/5 last:border-0">
                        <div className="min-w-0 pr-3 flex-1">
                          <h3 className="text-[13px] font-bold uppercase tracking-tight leading-tight text-white truncate">
                            {display.symbolName}
                          </h3>
                          <p className="text-[11px] leading-tight mt-0.5 text-zinc-500">
                            {display.summary}
                          </p>
                        </div>
                        {display.orderId !== undefined && (
                          <button
                            type="button"
                            onClick={() => void handleCancelOrder(o)}
                            disabled={isCancelling}
                            aria-label={`Cancel pending ${display.symbolName} order`}
                            className="h-8 min-w-[32px] px-2 grid place-items-center rounded-lg bg-white/[0.06] text-zinc-400 active:scale-95 transition-all disabled:opacity-50 shrink-0 touch-manipulation"
                          >
                            {isCancelling ? '…' : <X size={14} />}
                          </button>
                        )}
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
