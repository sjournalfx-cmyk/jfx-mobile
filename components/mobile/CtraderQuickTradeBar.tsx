import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Minus, Plus, X, Check } from 'lucide-react';
import { useToast } from '../ui/Toast';
import { haptic } from '../../lib/haptics';
import type { Candle } from '../../types';
import {
  notifyElapsedLockChanges,
  notifyLockBlock,
  notifyPositionOpened,
  handleExecutionFailure,
  notifyTradeContextBusy,
  syncNativeLockChangeNotifications,
} from '../../lib/tradingNotifications';
import { formatWirePrice, resolveOrderOutcome, type NormalizedCtraderSymbol } from '../../lib/ctraderOrders';
import { validateOrderPrecheck } from '../../lib/orderPrecheck';
import { useCtraderLive } from '../../lib/ctraderLiveStore';
import {
  bumpLockStat,
  countOpensToday,
  dayKeyInTz,
  evaluateLocks,
  readPortfolioLocks,
} from '../../lib/tradingLocks';

interface CtraderQuickTradeBarProps {
  ctidAccountId?: string | number | null;
  isDemo?: boolean;
  isDemoMode?: boolean;
  symbolId: number;
  symbolName: string;
  digits?: number;
  portfolioId?: string | null;
  timezone?: string;
  lastBar?: Candle | null;
}

const LOT_STORAGE_KEY = 'jfx_quick_trade_lot_v1';
const PRESET_LOTS = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1.0, 2.0];

export const CtraderQuickTradeBar: React.FC<CtraderQuickTradeBarProps> = ({
  ctidAccountId,
  isDemo = true,
  isDemoMode = false,
  symbolId,
  symbolName,
  digits = 5,
  portfolioId,
  timezone,
  lastBar,
}) => {
  const { addToast } = useToast();

  const numericAccountId = useMemo(() => {
    const n = Number(ctidAccountId);
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [ctidAccountId]);

  // Live account state for the pre-send margin check (free margin/leverage).
  const live = useCtraderLive(numericAccountId, isDemo);

  // Volume / Lot size state
  const [volume, setVolume] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(LOT_STORAGE_KEY);
      const parsed = Number(saved);
      if (Number.isFinite(parsed) && parsed >= 0.01 && parsed <= 100) {
        return parsed;
      }
    } catch {}
    return 0.01;
  });

  const [lotModalOpen, setLotModalOpen] = useState(false);
  const [customLotInput, setCustomLotInput] = useState(volume.toString());

  // Save volume preference
  const updateVolume = useCallback((val: number) => {
    const clamped = Math.max(0.01, Math.min(100, Math.round(val * 100) / 100));
    setVolume(clamped);
    try {
      localStorage.setItem(LOT_STORAGE_KEY, clamped.toString());
    } catch {}
  }, []);

  const adjustVolume = useCallback(
    (delta: number) => {
      try {
        haptic.selection();
      } catch {}
      updateVolume(volume + delta);
    },
    [volume, updateVolume]
  );

  // Live spot ticks (wire scaled integers)
  const [rawBid, setRawBid] = useState<number | null>(null);
  const [rawAsk, setRawAsk] = useState<number | null>(null);
  const [isPlacing, setIsPlacing] = useState<'buy' | 'sell' | null>(null);

  // Subscribe to live spot feed via shared bus
  useEffect(() => {
    if (numericAccountId === null || !Number.isFinite(symbolId)) return;
    let alive = true;
    let release: (() => void) | null = null;
    const target = Number(symbolId);

    void (async () => {
      try {
        const { acquireSpot } = await import('../../lib/spotBus');
        if (!alive) return;
        const handle = await acquireSpot(numericAccountId, isDemo, target, ({ bid: bRaw, ask: aRaw }) => {
          if (!alive) return;
          if (bRaw !== undefined && bRaw !== null && bRaw !== '') {
            const b = Number(bRaw);
            if (Number.isFinite(b)) setRawBid(b);
          }
          if (aRaw !== undefined && aRaw !== null && aRaw !== '') {
            const a = Number(aRaw);
            if (Number.isFinite(a)) setRawAsk(a);
          }
        });
        if (!alive) handle.release();
        else release = handle.release;
      } catch {
        /* offline / spot unavailable */
      }
    })();

    setRawBid(null);
    setRawAsk(null);

    return () => {
      alive = false;
      if (release) release();
    };
  }, [numericAccountId, symbolId, isDemo]);

  // Trading locks & fills today
  const [locks, setLocks] = useState(() => readPortfolioLocks(portfolioId));
  useEffect(() => {
    if (portfolioId) notifyElapsedLockChanges(portfolioId, addToast);
    const local = readPortfolioLocks(portfolioId);
    if (portfolioId) syncNativeLockChangeNotifications(portfolioId, local);
    setLocks(local);
  }, [addToast, portfolioId]);

  const [fillsToday, setFillsToday] = useState(0);
  const refreshFills = useCallback(async () => {
    if (numericAccountId === null) {
      setFillsToday(0);
      return;
    }
    const n = await countOpensToday(numericAccountId, isDemo, timezone);
    setFillsToday(n);
  }, [numericAccountId, isDemo, timezone]);

  useEffect(() => {
    void refreshFills();
  }, [refreshFills]);

  // Price formatting
  const divisor = useMemo(() => Math.pow(10, digits), [digits]);

  const sellPriceDisplay = useMemo(() => {
    if (rawBid !== null && Number.isFinite(rawBid)) {
      return (rawBid / divisor).toFixed(digits);
    }
    if (lastBar && Number.isFinite(lastBar.close)) {
      return lastBar.close.toFixed(digits);
    }
    return '—';
  }, [rawBid, divisor, digits, lastBar]);

  const buyPriceDisplay = useMemo(() => {
    if (rawAsk !== null && Number.isFinite(rawAsk)) {
      return (rawAsk / divisor).toFixed(digits);
    }
    if (lastBar && Number.isFinite(lastBar.close)) {
      return lastBar.close.toFixed(digits);
    }
    return '—';
  }, [rawAsk, divisor, digits, lastBar]);

  // Market Order Execution
  const executeOrder = useCallback(
    async (side: 'buy' | 'sell') => {
      if (isPlacing) {
        notifyTradeContextBusy();
        return;
      }

      if (numericAccountId === null) {
        addToast({
          type: 'warning',
          title: 'No cTrader Account',
          message: 'Please link your cTrader account to execute trades.',
          duration: 4000,
        });
        return;
      }

      if (isDemoMode) {
        addToast({
          type: 'info',
          title: 'Demo Mode',
          message: 'Live cTrader orders are disabled in demo mode.',
          duration: 4000,
        });
        return;
      }

      // Check trading locks
      const verdict = evaluateLocks(locks, { symbolId, volumeLots: volume, fillsToday });
      if (verdict.allowed === false) {
        bumpLockStat(portfolioId, dayKeyInTz(Date.now(), timezone), 'blocks');
        notifyLockBlock(
          {
            rule: verdict.rule,
            message: verdict.message,
            context: {
              reason: verdict.reason,
              maxPerDay: locks.maxTrades?.maxPerDay,
              fillsToday,
              minLots: locks.lotGuard?.minLots,
              maxLots: locks.lotGuard?.maxLots,
              volumeLots: volume,
            },
            symbolName,
            volumeLots: volume,
          },
          { addToast }
        );
        return;
      }

      setIsPlacing(side);
      let checkedSymbol: NormalizedCtraderSymbol | null = null;
      try {
        try {
          haptic.selection();
        } catch {}

        const svc = await import('../../services/ctraderService');

        // Client-side pre-check (broker stays authoritative): symbol volume
        // limits + free-margin estimate, same messages as broker rejects.
        checkedSymbol = await svc.getSymbolById(numericAccountId, Number(symbolId), isDemo);
        const liveTrader: any = live?.trader ?? null;
        const liveAccount: any = live?.account ?? null;
        const liveEquity = Number(liveTrader?.equity ?? liveAccount?.equity);
        const liveMargin = Number(liveTrader?.margin ?? liveAccount?.margin);
        const freeMargin =
          Number.isFinite(liveEquity) && Number.isFinite(liveMargin) && (liveTrader || liveAccount)
            ? liveEquity - liveMargin
            : Number.isFinite(Number(liveAccount?.freeMargin))
              ? Number(liveAccount.freeMargin)
              : null;
        const leverage = liveTrader?.leverageInCents ? Number(liveTrader.leverageInCents) / 100 : null;
        const entryRaw = side === 'buy' ? rawAsk : rawBid;
        const entryPrice =
          entryRaw !== null && entryRaw !== undefined && Number.isFinite(entryRaw)
            ? entryRaw / divisor
            : lastBar && Number.isFinite(lastBar.close)
              ? lastBar.close
              : null;
        const precheck = validateOrderPrecheck({
          volumeLots: volume,
          symbolName,
          symbol: checkedSymbol,
          freeMargin,
          entryPrice,
          leverage,
          depositAsset: liveTrader?.depositAsset || liveAccount?.currency || 'USD',
        });
        if (!precheck.ok) {
          handleExecutionFailure(
            { code: precheck.code, description: precheck.message },
            {
              symbol: symbolName,
              volume,
              minVolume: checkedSymbol?.minVolumeLots,
              maxVolume: checkedSymbol?.maxVolumeLots,
              stepVolume: checkedSymbol?.stepVolumeLots,
            }
          );
          return;
        }

        const result = await svc.createNewOrder(numericAccountId, Number(symbolId), side, volume, {
          isDemo,
          comment: 'jfx-mobile',
        });

        // createNewOrder only resolves on broker confirmation (throws typed
        // errors on rejection/timeout). Claim the fill only when confirmed;
        // an accepted-but-unfilled response leaves the toast to the pushed
        // execution event.
        const outcome = resolveOrderOutcome(result);
        const priceStr = side === 'buy' ? buyPriceDisplay : sellPriceDisplay;
        if (outcome.status === 'filled') {
          notifyPositionOpened({
            symbol: symbolName,
            side,
            volume,
            price:
              (outcome.executionPrice !== undefined
                ? formatWirePrice(outcome.executionPrice, digits)
                : undefined) ?? priceStr,
            positionId: outcome.positionId,
            dealId: outcome.dealId,
          });
          void refreshFills();
        } else if (outcome.status === 'rejected' || outcome.status === 'unknown') {
          handleExecutionFailure(
            { code: outcome.errorCode, description: outcome.description },
            { symbol: symbolName, volume }
          );
        }
      } catch (err: any) {
        if (err?.code === 'locked_by_rule' || err?.data?.error === 'locked_by_rule') {
          notifyLockBlock(
            {
              rule: err.data?.rule,
              message: err?.message || 'Order blocked by trading lock.',
              context: err.data?.context,
              symbolName,
              volumeLots: volume,
              portfolioName: err.data?.portfolioName,
            },
            { addToast }
          );
          return;
        }
        handleExecutionFailure(err, {
          symbol: symbolName,
          volume,
          minVolume: checkedSymbol?.minVolumeLots,
          maxVolume: checkedSymbol?.maxVolumeLots,
          stepVolume: checkedSymbol?.stepVolumeLots,
        });
      } finally {
        setIsPlacing(null);
      }
    },
    [
      isPlacing,
      numericAccountId,
      isDemoMode,
      locks,
      symbolId,
      volume,
      fillsToday,
      portfolioId,
      timezone,
      isDemo,
      buyPriceDisplay,
      sellPriceDisplay,
      symbolName,
      addToast,
      refreshFills,
      live,
      rawAsk,
      rawBid,
      divisor,
      digits,
      lastBar,
    ]
  );

  return (
    <>
      {/* Quick Trade Bar docked below the time scale */}
      <div className="shrink-0 w-full bg-[#000000] px-3 pt-1.5 pb-[calc(0.5rem+env(safe-area-inset-bottom))] border-t border-white/[0.06] select-none">
        <div className="flex items-center gap-2.5 w-full">
          {/* SELL BUTTON */}
          <button
            type="button"
            disabled={isPlacing !== null}
            onClick={() => executeOrder('sell')}
            aria-label={`Sell ${symbolName} at ${sellPriceDisplay}`}
            className="flex-1 h-[54px] rounded-xl bg-[#bc3e49] hover:bg-[#a83540] active:scale-[0.98] transition-all flex flex-col items-center justify-center text-white shadow-sm touch-manipulation disabled:opacity-60"
          >
            {isPlacing === 'sell' ? (
              <Loader2 className="animate-spin text-white" size={20} />
            ) : (
              <>
                <span className="text-[17px] font-bold text-white leading-tight tracking-tight">
                  {sellPriceDisplay}
                </span>
                <span className="text-[11px] font-bold text-white/90 uppercase tracking-wider leading-tight">
                  SELL
                </span>
              </>
            )}
          </button>

          {/* LOT SIZE / VOLUME CONTROL */}
          <div className="flex-[1.1] h-[54px] rounded-xl bg-zinc-900 flex items-center justify-between px-2 text-white shadow-sm">
            {/* Minus Button */}
            <button
              type="button"
              disabled={volume <= 0.01 || isPlacing !== null}
              onClick={() => adjustVolume(-0.01)}
              aria-label="Decrease lot size"
              className="w-9 h-9 flex items-center justify-center text-white/80 hover:text-white active:scale-90 transition-all rounded-lg active:bg-white/10 disabled:opacity-30 touch-manipulation"
            >
              <Minus size={18} strokeWidth={2.5} />
            </button>

            {/* Lot display / quick sheet button */}
            <button
              type="button"
              onClick={() => {
                try {
                  haptic.selection();
                } catch {}
                setCustomLotInput(volume.toString());
                setLotModalOpen(true);
              }}
              title="Change lot size"
              aria-label="Change lot size"
              className="flex flex-col items-center justify-center min-w-[56px] py-0.5 px-2 rounded-lg active:bg-white/10 transition-all touch-manipulation"
            >
              <span className="text-[17px] font-bold text-white leading-tight tracking-tight">
                {volume.toFixed(2)}
              </span>
              <span className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wide leading-tight">
                Lots
              </span>
            </button>

            {/* Plus Button */}
            <button
              type="button"
              disabled={volume >= 100 || isPlacing !== null}
              onClick={() => adjustVolume(0.01)}
              aria-label="Increase lot size"
              className="w-9 h-9 flex items-center justify-center text-white/80 hover:text-white active:scale-90 transition-all rounded-lg active:bg-white/10 disabled:opacity-30 touch-manipulation"
            >
              <Plus size={18} strokeWidth={2.5} />
            </button>
          </div>

          {/* BUY BUTTON */}
          <button
            type="button"
            disabled={isPlacing !== null}
            onClick={() => executeOrder('buy')}
            aria-label={`Buy ${symbolName} at ${buyPriceDisplay}`}
            className="flex-1 h-[54px] rounded-xl bg-[#108a73] hover:bg-[#0d7562] active:scale-[0.98] transition-all flex flex-col items-center justify-center text-white shadow-sm touch-manipulation disabled:opacity-60"
          >
            {isPlacing === 'buy' ? (
              <Loader2 className="animate-spin text-white" size={20} />
            ) : (
              <>
                <span className="text-[17px] font-bold text-white leading-tight tracking-tight">
                  {buyPriceDisplay}
                </span>
                <span className="text-[11px] font-bold text-white/90 uppercase tracking-wider leading-tight">
                  BUY
                </span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* LOT SIZE SELECTION SHEET */}
      {lotModalOpen && (
        <div className="fixed inset-0 z-[250] flex flex-col justify-end">
          <div
            className="absolute inset-0 bg-black/75 backdrop-blur-xs animate-sheet-fade"
            onClick={() => setLotModalOpen(false)}
            aria-label="Close lot size modal"
          />
          <div className="relative bg-[#18181b] rounded-t-2xl border-t border-white/10 p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] animate-sheet-up shadow-2xl flex flex-col gap-4">
            {/* Grab handle */}
            <div className="w-10 h-1 bg-white/20 rounded-full mx-auto" />

            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-white">Order Volume</h3>
                <p className="text-xs text-zinc-400">Set lot size for one-click trading</p>
              </div>
              <button
                type="button"
                onClick={() => setLotModalOpen(false)}
                className="w-8 h-8 rounded-full flex items-center justify-center bg-white/5 text-zinc-400 hover:text-white"
              >
                <X size={16} />
              </button>
            </div>

            {/* Custom input */}
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  max="100"
                  inputMode="decimal"
                  value={customLotInput}
                  onChange={(e) => setCustomLotInput(e.target.value)}
                  className="w-full h-12 px-4 rounded-xl bg-zinc-900 border border-white/10 text-white font-bold text-lg focus:outline-none focus:border-[#FF4F01]"
                  placeholder="0.01"
                />
                <span className="absolute right-4 top-1/2 -translate-y-1/2 text-xs font-semibold text-zinc-500 uppercase">
                  Lots
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  const val = parseFloat(customLotInput);
                  if (Number.isFinite(val) && val >= 0.01) {
                    updateVolume(val);
                    setLotModalOpen(false);
                  }
                }}
                className="h-12 px-5 rounded-xl bg-[#FF4F01] text-white font-bold text-sm active:scale-95 transition-all flex items-center gap-1.5"
              >
                <Check size={16} />
                Set
              </button>
            </div>

            {/* Step buttons */}
            <div className="grid grid-cols-4 gap-2">
              {[-0.1, -0.01, +0.01, +0.1].map((delta) => (
                <button
                  key={delta}
                  type="button"
                  onClick={() => {
                    const current = parseFloat(customLotInput) || volume;
                    const next = Math.max(0.01, Math.min(100, Math.round((current + delta) * 100) / 100));
                    setCustomLotInput(next.toString());
                  }}
                  className="h-10 rounded-xl bg-white/5 hover:bg-white/10 text-zinc-300 font-bold text-xs active:scale-95 transition-all"
                >
                  {delta > 0 ? `+${delta}` : delta}
                </button>
              ))}
            </div>

            {/* Preset chips */}
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-zinc-500 mb-2">
                Quick Presets
              </p>
              <div className="grid grid-cols-4 gap-2">
                {PRESET_LOTS.map((preset) => {
                  const isSelected = Math.abs(volume - preset) < 0.001;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        try {
                          haptic.selection();
                        } catch {}
                        updateVolume(preset);
                        setCustomLotInput(preset.toString());
                        setLotModalOpen(false);
                      }}
                      className={`h-11 rounded-xl font-bold text-xs active:scale-95 transition-all ${
                        isSelected
                          ? 'bg-[#FF4F01] text-white shadow-md'
                          : 'bg-white/5 hover:bg-white/10 text-zinc-200'
                      }`}
                    >
                      {preset}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
