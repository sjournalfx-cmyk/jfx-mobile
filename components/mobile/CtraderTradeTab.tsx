import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, Loader2, Lock, Minus, Plus } from 'lucide-react';
import { useToast } from '../ui/Toast';
import { haptic } from '../../lib/haptics';
import { evaluateTicketRisk, pipSizeFor } from '../../lib/orderTicketMath';
import {
  notifyElapsedLockChanges,
  notifyLockBlock,
  notifyPositionOpened,
  handleExecutionFailure,
  notifyTradeContextBusy,
  syncNativeLockChangeNotifications,
} from '../../lib/tradingNotifications';
import { useCtraderSymbols, type CtraderQuoteSymbol } from '../../hooks/useCtraderSymbols';
import {
  bumpLockStat,
  countOpensToday,
  dayKeyInTz,
  evaluateLocks,
  isRuleActive,
  readPortfolioLocks,
} from '../../lib/tradingLocks';

interface CtraderTradeTabProps {
  /** Linked/selected cTrader account id (string from localStorage / portfolio link). */
  ctidAccountId?: string | null;
  isDemoMode?: boolean;
  onGoConnect?: () => void;
  /** Shared symbol list (from useCtraderSymbols). Falls back to own fetch when omitted. */
  symbols?: CtraderQuoteSymbol[];
  /** Resolved demo/live env matching `symbols`. Falls back to own resolve when omitted. */
  isDemo?: boolean;
  isLoadingSymbols?: boolean;
  symbolsError?: string | null;
  /** Controlled selection (Quotes picker). Falls back to internal state when omitted. */
  symbolId?: number | null;
  onSymbolChange?: (id: number | null) => void;
  onRefreshSymbols?: () => void;
  /** Compact chrome for embedding in the full-screen detail page (no nav offset). */
  compact?: boolean;
  /** Portfolio scope for trading locks (per-portfolio rules). */
  portfolioId?: string | null;
  timezone?: string;
}

/** Quick-pick sizes (lots) shown as chips under the size field. */
const VOLUME_PRESETS = [0.01, 0.05, 0.1, 0.5, 1];

const CTRADER_PRICE_SCALE = 100000;
const CTRADER_VOLUME_CENTS_PER_LOT = 10_000_000;

const sanitizeDecimal = (raw: string): string => {
  const cleaned = raw.replace(/[^0-9.]/g, '');
  const dot = cleaned.indexOf('.');
  return dot === -1 ? cleaned : cleaned.slice(0, dot + 1) + cleaned.slice(dot + 1).replace(/\./g, '');
};

const toDisplayPrice = (value: number | null | undefined, _digits: number): number | null => {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  // ProtoOASpotEvent bid/ask values are always scaled by 100000 (10^5).
  return value / CTRADER_PRICE_SCALE;
};

const formatPrice = (value: number | null | undefined, digits: number): string => {
  const human = toDisplayPrice(value, digits);
  if (human === null || !Number.isFinite(human)) return '—';
  return human.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
};

const digitsFor = (symbol?: CtraderQuoteSymbol | null): number | null => {
  const d = Number(symbol?.digits);
  if (Number.isFinite(d) && d >= 0 && d <= 8) return d;
  // No known digits: return null so prices render as dashes instead of
  // garbage (matches fetchCtraderCandles: JPY → 3, else 5 once resolved).
  const name = (symbol?.symbolName || '').toUpperCase().replace('/', '');
  if (!name) return null;
  if (name.endsWith('JPY')) return 3;
  if (name.includes('XAU') || name.includes('GOLD')) return 2;
  return 5;
};

export const CtraderTradeTab: React.FC<CtraderTradeTabProps> = ({
  ctidAccountId,
  isDemoMode = false,
  onGoConnect,
  symbols: symbolsProp,
  isDemo: isDemoProp,
  isLoadingSymbols: isLoadingProp,
  symbolsError: symbolsErrorProp,
  symbolId: symbolIdProp,
  onSymbolChange,
  onRefreshSymbols,
  compact = false,
  portfolioId,
  timezone,
}) => {
  const { addToast } = useToast();
  const numericAccountId = useMemo(() => {
    const n = Number(ctidAccountId);
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [ctidAccountId]);

  // Shared list when provided; otherwise fall back to own fetch.
  const fallback = useCtraderSymbols(symbolsProp === undefined ? ctidAccountId : null);
  const symbols = symbolsProp ?? fallback.symbols;
  const isDemo = isDemoProp ?? fallback.isDemo;
  const isLoadingSymbols = isLoadingProp ?? fallback.isLoading;
  const symbolsError = symbolsErrorProp ?? fallback.error;
  const refreshSymbols = onRefreshSymbols ?? fallback.reload;

  // Controlled selection when provided; otherwise internal state.
  const [internalSymbolId, setInternalSymbolId] = useState<number | null>(null);
  const symbolId = symbolIdProp !== undefined ? symbolIdProp : internalSymbolId;
  const setSymbolId = useCallback(
    (id: number | null) => {
      if (onSymbolChange) onSymbolChange(id);
      else setInternalSymbolId(id);
    },
    [onSymbolChange]
  );
  const [bid, setBid] = useState<number | null>(null);
  const [ask, setAsk] = useState<number | null>(null);
  const [volume, setVolume] = useState(0.01);
  // Armed side of the ticket — drives the accent, the CTA and the price the
  // stop/target distances are measured from (buy fills at ask, sell at bid).
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  // Text mirror of `volume` so the field can be typed into freely.
  const [volumeDraft, setVolumeDraft] = useState('0.01');
  const [stopLoss, setStopLoss] = useState<string>('');
  const [takeProfit, setTakeProfit] = useState<string>('');
  const [isPlacing, setIsPlacing] = useState<null | 'buy' | 'sell'>(null);
  const [lastResult, setLastResult] = useState<string | null>(null);

  /** Haptic + action helper for every tappable control in the ticket. */
  const press = useCallback((fn: () => void) => () => {
    try { haptic.selection(); } catch {}
    fn();
  }, []);

  const activeSymbol = useMemo(
    () => symbols.find((s) => Number(s.symbolId) === Number(symbolId)) ?? null,
    [symbols, symbolId]
  );
  const resolvedDigits = digitsFor(activeSymbol);
  // Stepping falls back to 5-digit math; DISPLAY shows dashes until the
  // real digits resolve so wire integers never render as garbage prices.
  const digits = resolvedDigits ?? 5;
  const priceStep = useMemo(() => 10 / Math.pow(10, digits), [digits]);
  const { minLots, maxLots, stepLots, lotDecimals } = useMemo(() => {
    const rawMin = Number(activeSymbol?.minVolume);
    const rawMax = Number(activeSymbol?.maxVolume);
    const rawStep = Number(activeSymbol?.stepVolume);
    const min = Number.isFinite(rawMin) && rawMin > 0 ? rawMin / CTRADER_VOLUME_CENTS_PER_LOT : 0.01;
    const max = Number.isFinite(rawMax) && rawMax > 0 ? Math.max(min, rawMax / CTRADER_VOLUME_CENTS_PER_LOT) : 100;
    const step = Number.isFinite(rawStep) && rawStep > 0 ? rawStep / CTRADER_VOLUME_CENTS_PER_LOT : 0.01;
    const decimals = Math.max(2, Math.min(4, Math.ceil(-Math.log10(step))));
    return { minLots: min, maxLots: max, stepLots: step, lotDecimals: Number.isFinite(decimals) ? decimals : 2 };
  }, [activeSymbol]);

  // Default to the first symbol when uncontrolled and nothing selected yet.
  useEffect(() => {
    if (symbolIdProp !== undefined) return;
    if (internalSymbolId !== null) return;
    if (symbols.length === 0) return;
    setInternalSymbolId(symbols[0].symbolId);
  }, [symbolIdProp, internalSymbolId, symbols]);

  // Clear selection when the account disconnects.
  useEffect(() => {
    if (numericAccountId === null) setInternalSymbolId(null);
  }, [numericAccountId]);

  // Trading locks for this portfolio. Cloud is the source of truth; the
  // local cache is the fallback and the newest updatedAt wins the merge.
  const [locks, setLocks] = useState(() => readPortfolioLocks(portfolioId));
  useEffect(() => {
    let alive = true;
    if (portfolioId) notifyElapsedLockChanges(portfolioId, addToast);
    const local = readPortfolioLocks(portfolioId);
    if (portfolioId) syncNativeLockChangeNotifications(portfolioId, local);
    setLocks(local);
    if (!portfolioId) {
      return () => {
        alive = false;
      };
    }
    void (async () => {
      const { loadAndSyncPortfolioLocks } = await import('../../lib/portfolioLocksSync');
      const effective = await loadAndSyncPortfolioLocks(portfolioId, { isStale: () => !alive });
      if (!alive) return;
      syncNativeLockChangeNotifications(portfolioId, effective);
      setLocks(effective);
    })();
    return () => {
      alive = false;
    };
  }, [addToast, portfolioId]);

  // Fills opened today (account scope) for the max-trades rule.
  // null = unknown; never treat a failed count as zero.
  const [fillsToday, setFillsToday] = useState<number | null>(null);
  const refreshFills = useCallback(async () => {
    if (numericAccountId === null) {
      setFillsToday(null);
      return;
    }
    const n = await countOpensToday(numericAccountId, isDemo, timezone);
    setFillsToday(n);
  }, [numericAccountId, isDemo, timezone]);
  useEffect(() => {
    void refreshFills();
  }, [refreshFills]);

  // Current selection against the locks (drives button lock states + banner).
  const lockVerdict = useMemo(
    () => evaluateLocks(locks, { symbolId, volumeLots: volume, fillsToday, timezone }),
    [locks, symbolId, volume, fillsToday, timezone]
  );
  const anyLockActive =
    isRuleActive(locks.pairWhitelist) || isRuleActive(locks.maxTrades) || isRuleActive(locks.lotGuard);

  // Live spots for the selected symbol via the shared refcounted bus —
  // a co-mounted screen (positions, chart) never loses its feed to our
  // unmount cleanup, and vice versa.
  useEffect(() => {
    if (numericAccountId === null || symbolId === null) return;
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
            if (Number.isFinite(b)) setBid(b);
          }
          if (aRaw !== undefined && aRaw !== null && aRaw !== '') {
            const a = Number(aRaw);
            if (Number.isFinite(a)) setAsk(a);
          }
        });
        if (!alive) handle.release();
        else release = handle.release;
      } catch {
        /* offline / expired session: prices stay dashed */
      }
    })();
    setBid(null);
    setAsk(null);
    return () => {
      alive = false;
      if (release) release();
    };
  }, [numericAccountId, symbolId, isDemo]);

  const setVolumeValue = useCallback((next: number) => {
    const snapped = stepLots > 0 ? Math.round((next - minLots) / stepLots) * stepLots + minLots : next;
    const clamped = Math.max(minLots, Math.min(maxLots, Number(snapped.toFixed(lotDecimals))));
    setVolume(clamped);
    setVolumeDraft(clamped.toFixed(lotDecimals));
  }, [minLots, maxLots, stepLots, lotDecimals]);

  const adjustVolume = useCallback((delta: number) => {
    try {
      haptic.selection();
    } catch {}
    setVolumeValue(volume + delta);
  }, [volume, setVolumeValue]);

  const onVolumeDraftChange = useCallback((text: string) => {
    const cleaned = sanitizeDecimal(text);
    setVolumeDraft(cleaned);
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed) && parsed > 0) {
      setVolume(Math.max(minLots, Math.min(maxLots, parsed)));
    }
  }, [minLots, maxLots]);

  // Keep selected volume inside the active symbol's lot bounds when switching pairs.
  useEffect(() => {
    if (!activeSymbol) return;
    if (volume < minLots || volume > maxLots) {
      setVolumeValue(volume);
    }
  }, [activeSymbol, minLots, maxLots, volume, setVolumeValue]);

  const stepPrice = useCallback(
    (setter: React.Dispatch<React.SetStateAction<string>>, dir: 1 | -1, base: number | null) => {
      try {
        haptic.selection();
      } catch {}
      setter((prev) => {
        const current = prev === '' ? base : Number(prev);
        const anchor = Number.isFinite(current as number) ? (current as number) : base;
        if (anchor === null || anchor === undefined || !Number.isFinite(anchor)) return prev;
        const next = anchor + dir * priceStep;
        return next.toFixed(digits);
      });
    },
    [digits, priceStep]
  );

  const placeOrder = useCallback(
    async (side: 'buy' | 'sell') => {
      if (isPlacing) {
        notifyTradeContextBusy();
        return;
      }
      if (numericAccountId === null || symbolId === null) return;
      if (isDemoMode) {
        addToast({ type: 'info', title: 'Demo mode', message: 'Live cTrader orders are disabled in demo mode.', duration: 4000 });
        return;
      }
      // Trading locks gate NEW risk only — closes and SL/TP edits never pass here.
      const verdict = evaluateLocks(locks, { symbolId, volumeLots: volume, fillsToday, timezone });
      if (verdict.allowed === false) {
        bumpLockStat(portfolioId, dayKeyInTz(Date.now(), timezone), 'blocks');
        setLastResult(`Locked: ${verdict.message}`);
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
            symbolName: activeSymbol?.symbolName,
            volumeLots: volume,
          },
          { addToast }
        );
        return;
      }
      setIsPlacing(side);
      setLastResult(null);
      try {
        try {
          haptic.selection();
        } catch {}
        const svc = await import('../../services/ctraderService');
        const sl = stopLoss.trim() === '' ? undefined : Number(stopLoss);
        const tp = takeProfit.trim() === '' ? undefined : Number(takeProfit);
        if (sl !== undefined && !Number.isFinite(sl)) throw new Error('Stop loss must be a valid price.');
        if (tp !== undefined && !Number.isFinite(tp)) throw new Error('Take profit must be a valid price.');
        await svc.createNewOrder(numericAccountId, Number(symbolId), side, volume, {
          stopLoss: sl,
          takeProfit: tp,
          isDemo,
          comment: 'jfx-mobile',
        });
        const currentPrice = side === 'buy' ? ask : bid;
        const currentHuman = currentPrice !== null && currentPrice !== undefined && resolvedDigits !== null ? toDisplayPrice(currentPrice, resolvedDigits) : null;
        const currentPriceFormatted = currentHuman !== null && resolvedDigits !== null ? currentHuman.toFixed(resolvedDigits) : undefined;
        notifyPositionOpened({
          symbol: activeSymbol?.symbolName ?? `#${symbolId}`,
          side,
          volume,
          price: currentPriceFormatted,
        });
        const msg = `${side === 'buy' ? 'Buy' : 'Sell'} ${volume.toFixed(lotDecimals)} ${activeSymbol?.symbolName ?? ''} placed`;
        setLastResult(msg);
        void import('../../lib/ctraderLiveStore')
          .then((m) => m.refreshCtraderLive(numericAccountId, isDemo, true))
          .catch(() => {});
        void refreshFills();
      } catch (e: any) {
        const msg = e?.message || 'Order failed. Check connection and retry.';
        setLastResult(msg);
        if (e?.code === 'locked_by_rule' || e?.data?.error === 'locked_by_rule') {
          notifyLockBlock(
            {
              rule: e.data?.rule,
              message: msg,
              context: e.data?.context,
              symbolName: activeSymbol?.symbolName,
              volumeLots: volume,
              portfolioName: e.data?.portfolioName,
            },
            { addToast }
          );
          return;
        }
        handleExecutionFailure(e, { symbol: activeSymbol?.symbolName, volume });
      } finally {
        setIsPlacing(null);
      }
    },
    [numericAccountId, symbolId, volume, lotDecimals, stopLoss, takeProfit, isDemo, isDemoMode, activeSymbol, addToast, locks, fillsToday, portfolioId, timezone, refreshFills, isPlacing, ask, bid, resolvedDigits]
  );

  if (numericAccountId === null) {
    return (
      <div className="px-4 pt-6 pb-28">
        <div className="p-6 rounded-2xl bg-zinc-900/30 text-center">
          <p className="text-[15px] font-bold text-white">No cTrader account linked</p>
          <p className="text-[12px] text-zinc-500 mt-1">Link this portfolio to trade live from here.</p>
          <button
            onClick={() => {
              try {
                haptic.selection();
              } catch {}
              onGoConnect?.();
            }}
            className="mt-4 h-11 px-5 rounded-xl bg-[#FF4F01] text-white text-xs font-bold active:scale-95 transition-all shadow-md shadow-[#FF4F01]/20"
          >
            Connect cTrader
          </button>
        </div>
      </div>
    );
  }

  const midRaw = bid ?? ask;
  // Human-price seed for the SL/TP steppers (null until digits resolve).
  const mid = resolvedDigits === null || midRaw === null || midRaw === undefined ? null : toDisplayPrice(midRaw, resolvedDigits);

  // Live prices as human values — a buy fills at ask, a sell at bid.
  const bidHuman = resolvedDigits === null || bid === null ? null : toDisplayPrice(bid, resolvedDigits);
  const askHuman = resolvedDigits === null || ask === null ? null : toDisplayPrice(ask, resolvedDigits);
  const entryPrice = side === 'buy' ? askHuman : bidHuman;
  const pipSize = pipSizeFor(activeSymbol?.symbolName, resolvedDigits);
  const stopPrice = stopLoss.trim() === '' ? null : Number(stopLoss);
  const targetPrice = takeProfit.trim() === '' ? null : Number(takeProfit);
  const risk = evaluateTicketRisk({
    side,
    entry: entryPrice,
    stopLoss: stopPrice,
    takeProfit: targetPrice,
    pipSize,
  });
  // FX pairs are quoted in pips; indices/metals/crypto in plain price steps.
  const symbolKey = (activeSymbol?.symbolName || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const distanceUnit =
    /^[A-Z]{6}$/.test(symbolKey) && (resolvedDigits === 5 || resolvedDigits === 3) ? 'pips' : 'points';

  const spreadInfo = useMemo(() => {
    if (bidHuman === null || askHuman === null || resolvedDigits === null) return null;
    const diff = Math.max(0, askHuman - bidHuman);
    if (pipSize > 0) {
      const pips = diff / pipSize;
      return `${pips.toFixed(1)} ${distanceUnit}`;
    }
    return `${diff.toFixed(resolvedDigits)} ${distanceUnit}`;
  }, [bidHuman, askHuman, resolvedDigits, pipSize, distanceUnit]);

  return (
    <div className={`px-4 pt-2 bg-[#000000] ${compact ? 'pb-4' : 'pb-28'}`}>
      {/* Standalone Symbol Header (only shown if not in compact detail view) */}
      {!compact && (
        <div className="flex items-center justify-between pb-3 pt-1">
          <div className="relative min-w-0 flex-1">
            <select
              id="ctrader-trade-symbol"
              value={symbolId ?? ''}
              onChange={(e) => setSymbolId(e.target.value === '' ? null : Number(e.target.value))}
              aria-label="Select trading instrument"
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
            >
              {symbols.map((s) => (
                <option key={s.symbolId} value={s.symbolId} className="bg-black text-white">
                  {s.symbolName} — {s.description || s.symbolName}
                </option>
              ))}
            </select>
            <div className="flex items-center gap-1.5">
              <span className="text-[20px] font-black tracking-tight text-white truncate leading-tight">
                {activeSymbol?.symbolName ?? 'Select symbol'}
              </span>
              <ChevronDown size={16} className="text-zinc-500 shrink-0" />
            </div>
            <p className="text-[12px] font-medium text-zinc-500 truncate mt-0.5">
              {isLoadingSymbols
                ? 'Loading symbols…'
                : activeSymbol?.description || (activeSymbol?.symbolName ?? 'Market ticket')}
            </p>
          </div>
        </div>
      )}

      {symbolsError && <p className="mb-2 text-[12px] font-medium text-rose-400">{symbolsError}</p>}

      {/* Borderless Diagonal Split Buy & Sell Card */}
      <div className="relative w-full h-24 rounded-2xl overflow-hidden select-none">
        {/* SELL Button (Red Half) */}
        <button
          type="button"
          onClick={press(() => setSide('sell'))}
          aria-pressed={side === 'sell'}
          aria-label={`Sell ${activeSymbol?.symbolName ?? ''} at ${resolvedDigits === null ? 'market' : formatPrice(bid, resolvedDigits)}`}
          className={`absolute inset-0 flex flex-col justify-center items-start pl-7 text-left transition-all active:scale-[0.99] touch-manipulation ${
            side === 'sell'
              ? 'bg-[#DC2626] text-white z-10'
              : 'bg-[#991B1B] text-white/80 hover:bg-[#B91C1C]'
          }`}
          style={{ clipPath: 'polygon(0 0, 61% 0, 39% 100%, 0 100%)' }}
        >
          <span className="text-[28px] font-black tracking-tight leading-none">
            Sell
          </span>
          <span className="text-[13px] font-bold tabular-nums text-white/95 mt-1.5">
            {resolvedDigits === null ? '—' : formatPrice(bid, resolvedDigits)}
          </span>
        </button>

        {/* BUY Button (Blue Half) */}
        <button
          type="button"
          onClick={press(() => setSide('buy'))}
          aria-pressed={side === 'buy'}
          aria-label={`Buy ${activeSymbol?.symbolName ?? ''} at ${resolvedDigits === null ? 'market' : formatPrice(ask, resolvedDigits)}`}
          className={`absolute inset-0 flex flex-col justify-center items-end pr-7 text-right transition-all active:scale-[0.99] touch-manipulation ${
            side === 'buy'
              ? 'bg-[#2563EB] text-white z-10'
              : 'bg-[#1E40AF] text-white/80 hover:bg-[#1D4ED8]'
          }`}
          style={{ clipPath: 'polygon(60.5% 0, 100% 0, 100% 100%, 38.5% 100%)' }}
        >
          <span className="text-[28px] font-black tracking-tight leading-none">
            Buy
          </span>
          <span className="text-[13px] font-bold tabular-nums text-white/95 mt-1.5">
            {resolvedDigits === null ? '—' : formatPrice(ask, resolvedDigits)}
          </span>
        </button>
      </div>

      {/* Spread Indicator */}
      {spreadInfo && (
        <div className="mt-2 flex items-center justify-center">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/[0.04] text-[10px] font-semibold text-zinc-400 tabular-nums">
            <span className="w-1 h-1 rounded-full bg-zinc-500" />
            Spread: {spreadInfo}
          </span>
        </div>
      )}

      {/* Order Size Section */}
      <div className="mt-3.5 rounded-2xl bg-zinc-900/30 p-4">
        <div className="flex items-center justify-between mb-2.5">
          <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
            Order Size
          </span>
          <span className="text-[11px] font-semibold text-zinc-400">
            {volume.toFixed(2)} {volume === 1 ? 'Lot' : 'Lots'}
          </span>
        </div>

        {/* Stepper bar */}
        <div className="flex items-center justify-between gap-3 bg-black/50 rounded-xl p-1.5">
          <button
            type="button"
            onClick={() => adjustVolume(-stepLots)}
            disabled={volume <= minLots}
            aria-label="Decrease lot size"
            className="h-11 w-11 grid place-items-center rounded-lg bg-white/[0.05] hover:bg-white/[0.08] text-zinc-200 active:scale-95 disabled:opacity-20 transition-all touch-manipulation"
          >
            <Minus size={16} />
          </button>
          <div className="flex-1 text-center">
            <input
              id="ctrader-volume-input"
              name="volume"
              inputMode="decimal"
              value={volumeDraft}
              onChange={(e) => onVolumeDraftChange(e.target.value)}
              onBlur={() => setVolumeValue(volume)}
              aria-label="Order volume in lots"
              className="w-full bg-transparent text-center text-[22px] font-black tabular-nums text-white outline-none focus:text-[#FF4F01] transition-colors"
            />
          </div>
          <button
            type="button"
            onClick={() => adjustVolume(stepLots)}
            disabled={volume >= maxLots}
            aria-label="Increase lot size"
            className="h-11 w-11 grid place-items-center rounded-lg bg-white/[0.05] hover:bg-white/[0.08] text-zinc-200 active:scale-95 disabled:opacity-20 transition-all touch-manipulation"
          >
            <Plus size={16} />
          </button>
        </div>

        {/* Quick presets */}
        <div className="mt-2.5 grid grid-cols-5 gap-1.5">
          {VOLUME_PRESETS.map((preset) => {
            const isActive = Math.abs(volume - preset) < 0.001;
            return (
              <button
                key={preset}
                type="button"
                onClick={press(() => setVolumeValue(preset))}
                aria-pressed={isActive}
                className={`h-6 rounded-md text-[11px] font-bold transition-all active:scale-95 touch-manipulation ${
                  isActive
                    ? 'bg-[#FF4F01]/15 text-[#FF7A38] font-black'
                    : 'bg-white/[0.04] hover:bg-white/[0.07] text-zinc-400'
                }`}
              >
                {preset}
              </button>
            );
          })}
        </div>
      </div>

      {/* Protection (Risk Management) */}
      <div className="mt-3.5 rounded-2xl bg-zinc-900/30 p-4">
        <div className="flex items-center justify-between mb-3">
          <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
            Protection
          </span>
          {risk.ratio !== null ? (
            <span className="px-2 py-0.5 rounded-full bg-white/[0.05] text-zinc-300 text-[10px] font-semibold uppercase tracking-wider">
              1 : {risk.ratio.toFixed(2)} R:R
            </span>
          ) : (
            <span className="text-[11px] font-medium text-zinc-600">Optional</span>
          )}
        </div>

        {/* Stop Loss */}
        <div className="flex items-center justify-between gap-3 py-1.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="px-1.5 py-0.5 rounded bg-white/[0.05] text-[10px] font-bold uppercase text-zinc-400">
                SL
              </span>
              <label htmlFor="ctrader-sl-input" className="text-[13px] font-semibold text-zinc-300">
                Stop Loss
              </label>
            </div>
            {risk.stopDistance !== null ? (
              <span className={`block text-[11px] font-medium tabular-nums mt-0.5 ${
                risk.stopSideValid ? 'text-zinc-500' : 'text-rose-400'
              }`}>
                {risk.stopDistance.toFixed(1)} {distanceUnit}
              </span>
            ) : (
              <span className="block text-[11px] text-zinc-600 mt-0.5">Not set</span>
            )}
          </div>

          <div className="flex items-center gap-1 bg-black/50 rounded-xl p-1">
            <button
              type="button"
              onClick={() => stepPrice(setStopLoss, -1, mid)}
              aria-label="Decrease stop loss"
              className="h-9 w-9 grid place-items-center rounded-lg bg-white/[0.05] hover:bg-white/[0.08] text-zinc-300 active:scale-95 touch-manipulation transition-all"
            >
              <Minus size={14} />
            </button>
            <input
              id="ctrader-sl-input"
              name="stopLoss"
              inputMode="decimal"
              placeholder="Price"
              value={stopLoss}
              onChange={(e) => setStopLoss(sanitizeDecimal(e.target.value))}
              className="w-24 text-center bg-transparent text-[14px] font-bold tabular-nums text-white placeholder:text-zinc-700 outline-none"
            />
            <button
              type="button"
              onClick={() => stepPrice(setStopLoss, 1, mid)}
              aria-label="Increase stop loss"
              className="h-9 w-9 grid place-items-center rounded-lg bg-white/[0.05] hover:bg-white/[0.08] text-zinc-300 active:scale-95 touch-manipulation transition-all"
            >
              <Plus size={14} />
            </button>
          </div>
        </div>

        {/* Subtle Separator */}
        <div className="my-2 h-px bg-white/[0.03]" />

        {/* Take Profit */}
        <div className="flex items-center justify-between gap-3 py-1.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="px-1.5 py-0.5 rounded bg-white/[0.05] text-[10px] font-bold uppercase text-zinc-400">
                TP
              </span>
              <label htmlFor="ctrader-tp-input" className="text-[13px] font-semibold text-zinc-300">
                Take Profit
              </label>
            </div>
            {risk.targetDistance !== null ? (
              <span className={`block text-[11px] font-medium tabular-nums mt-0.5 ${
                risk.targetSideValid ? 'text-zinc-500' : 'text-rose-400'
              }`}>
                {risk.targetDistance.toFixed(1)} {distanceUnit}
              </span>
            ) : (
              <span className="block text-[11px] text-zinc-600 mt-0.5">Not set</span>
            )}
          </div>

          <div className="flex items-center gap-1 bg-black/50 rounded-xl p-1">
            <button
              type="button"
              onClick={() => stepPrice(setTakeProfit, -1, mid)}
              aria-label="Decrease take profit"
              className="h-9 w-9 grid place-items-center rounded-lg bg-white/[0.05] hover:bg-white/[0.08] text-zinc-300 active:scale-95 touch-manipulation transition-all"
            >
              <Minus size={14} />
            </button>
            <input
              id="ctrader-tp-input"
              name="takeProfit"
              inputMode="decimal"
              placeholder="Price"
              value={takeProfit}
              onChange={(e) => setTakeProfit(sanitizeDecimal(e.target.value))}
              className="w-24 text-center bg-transparent text-[14px] font-bold tabular-nums text-white placeholder:text-zinc-700 outline-none"
            />
            <button
              type="button"
              onClick={() => stepPrice(setTakeProfit, 1, mid)}
              aria-label="Increase take profit"
              className="h-9 w-9 grid place-items-center rounded-lg bg-white/[0.05] hover:bg-white/[0.08] text-zinc-300 active:scale-95 touch-manipulation transition-all"
            >
              <Plus size={14} />
            </button>
          </div>
        </div>
      </div>

      {lastResult && (
        <p className="mt-3 text-center text-[12px] font-medium text-zinc-300 px-4">{lastResult}</p>
      )}

      {lockVerdict.allowed === false && (
        <div className="mt-3 flex items-start gap-2 rounded-xl bg-amber-500/10 px-3 py-2.5">
          <Lock size={14} className="text-amber-300 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-bold text-amber-200 leading-snug">
              {lockVerdict.reason === 'count_unavailable'
                ? lockVerdict.message
                : `Locked: ${lockVerdict.message} Adjust in Rules & Checklists.`}
            </p>
            {lockVerdict.reason === 'count_unavailable' && (
              <button
                type="button"
                onClick={() => void refreshFills()}
                className="mt-1.5 text-[11px] font-black text-amber-200 underline active:scale-95"
              >
                Retry
              </button>
            )}
          </div>
        </div>
      )}

      {/* Market execution CTA — label/color follow the side armed on the split card */}
      <button
        type="button"
        onClick={() => void placeOrder(side)}
        disabled={isPlacing !== null || symbolId === null || !lockVerdict.allowed}
        aria-label={`${side === 'buy' ? 'Buy' : 'Sell'} ${volume.toFixed(2)} ${activeSymbol?.symbolName ?? ''} by market`}
        className={`mt-4 w-full py-3.5 rounded-2xl flex flex-col items-center justify-center gap-0.5 select-none active:scale-[0.98] transition-all disabled:opacity-40 touch-manipulation ${
          side === 'buy' ? 'bg-[#128F7A]' : 'bg-[#DC2626]'
        }`}
      >
        <span className="text-[20px] font-extrabold tracking-tight text-white leading-none">
          {side === 'buy' ? 'Buy' : 'Sell'} {volume.toFixed(2)} {activeSymbol?.symbolName ?? ''}
        </span>
        <span className="text-[11px] font-bold tracking-[0.12em] uppercase text-white/70 tabular-nums leading-none mt-1">
          Market · {side === 'buy'
            ? (resolvedDigits === null ? '—' : formatPrice(ask, resolvedDigits))
            : (resolvedDigits === null ? '—' : formatPrice(bid, resolvedDigits))}
        </span>
      </button>
      {anyLockActive && lockVerdict.allowed && (
        <p className="mt-2 text-center text-[10px] font-medium text-zinc-600">
          Trading locks on for this portfolio · {fillsToday ?? '…'} trade(s) opened today
        </p>
      )}
    </div>
  );
};
