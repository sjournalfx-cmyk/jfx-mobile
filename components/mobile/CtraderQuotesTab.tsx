import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, Bitcoin, Check, ChevronLeft, Coins, Globe, Lock, Plus, Trash2, Zap } from 'lucide-react';
import { haptic } from '../../lib/haptics';
import { groupCtraderSymbol, bySymbolPopularity, SYMBOL_GROUP_ORDER, type CtraderSymbolGroup } from '../../lib/ctraderSymbolGroups';
import type { CtraderQuoteSymbol } from '../../hooks/useCtraderSymbols';
import { useCtraderSpots } from '../../hooks/useCtraderSpots';
import { useCtraderOpenPositions } from '../../hooks/useCtraderOpenPositions';
import { computePositionStatusBySymbol, type PositionQuoteStatus } from '../../lib/ctraderPnl';
import {
  CTRADER_PRICE_SCALE,
  computeDailyChange,
  digitsForSymbol,
  formatRawPrice,
  formatSignedPercent,
  formatSignedPoints,
  formatSpreadPoints,
  formatTickTime,
  getSymbolVisual,
  isMarketClosed,
  isTickStale,
  parseStoredWatchlist,
  resolveWatchlistFromStorage,
  spreadInPoints,
  type CtraderSpotTick,
} from '../../lib/ctraderQuotes';
import { useToast } from '../ui/Toast';
import { isRuleActive, normalizePortfolioLocks, readPortfolioLocks, writePortfolioLocks } from '../../lib/tradingLocks';

interface CtraderQuotesTabProps {
  symbols: CtraderQuoteSymbol[];
  isLoading: boolean;
  error: string | null;
  onSelect: (symbolId: number) => void;
  onRetry?: () => void;
  /** Navigate to the existing cTrader connect flow when the session is dead. */
  onReconnect?: () => void;
  ctidAccountId?: string | null;
  isDemo?: boolean;
  portfolioId?: string | null;
  /** Currently highlighted pair (kept in sync with the sheet/trade selection). */
  selectedSymbolId?: number | null;
  /** Fired when the add-symbols browser opens/closes (hides the tab switcher). */
  onAddingChange?: (adding: boolean) => void;
}

const digitsFor = (symbol?: CtraderQuoteSymbol | null): number => digitsForSymbol(symbol);

const SideLabel: Record<'bid' | 'ask', string> = { bid: 'Bid', ask: 'Ask' };

/**
 * MT5-style price: normal prefix + LARGE pip figures + superscript fractional
 * (e.g. 1.12|21|²). Changed digits flash green/red briefly on a tick.
 */
const QuotePrice: React.FC<{
  value?: number;
  digits: number;
  side: 'bid' | 'ask';
  dimmed?: boolean;
}> = ({ value, digits, side, dimmed = false }) => {
  const hasValue = value !== undefined && Number.isFinite(value);
  const raw = hasValue ? (value as number) : null;
  const fixed = raw !== null ? formatRawPrice(raw, digits) : null;

  const prevFixedRef = useRef<string | null>(fixed);
  const prevRawRef = useRef<number | null>(raw);
  const timerRef = useRef<number | null>(null);
  const [flash, setFlash] = useState<{ dir: 'up' | 'down'; indices: Set<number> } | null>(null);

  useEffect(() => {
    const prevFixed = prevFixedRef.current;
    const prevRaw = prevRawRef.current;
    if (prevFixed !== null && fixed !== null && prevFixed !== fixed && raw !== null) {
      const changed = new Set<number>();
      if (prevFixed.length === fixed.length) {
        for (let i = 0; i < fixed.length; i++) {
          if (fixed[i] !== prevFixed[i]) changed.add(i);
        }
      } else {
        for (let i = 0; i < fixed.length; i++) changed.add(i);
      }
      const dir: 'up' | 'down' =
        prevRaw !== null && raw < prevRaw ? 'down' : 'up';
      setFlash({ dir, indices: changed });
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setFlash(null), 650);
    }
    prevFixedRef.current = fixed;
    prevRawRef.current = raw;
  }, [fixed, raw]);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  if (fixed === null) {
    return (
      <span
        aria-label={`${SideLabel[side]} —`}
        data-side={side}
        className="text-[17px] font-black tabular-nums text-zinc-700"
      >
        —
      </span>
    );
  }

  const chars = fixed.split('');
  const lastIndex = chars.length - 1;
  const split = digits > 2;
  const flashClass = (index: number) => {
    if (!flash || !flash.indices.has(index)) return '';
    return flash.dir === 'up' ? 'jfx-tick-up' : 'jfx-tick-down';
  };

  return (
    <span
      aria-label={`${SideLabel[side]} ${fixed}`}
      data-side={side}
      data-price={fixed}
      className={`inline-flex items-baseline tabular-nums text-zinc-100 ${dimmed ? 'opacity-40' : ''}`}
    >
      {chars.map((ch, index) => {
        const isSup = split && index === lastIndex;
        const isBig = split && index >= chars.length - 3 && index < lastIndex;
        const sizeClass = isSup
          ? 'text-[12px] font-black'
          : isBig
            ? 'text-[22px] font-black leading-none'
            : split
              ? 'text-[15px] font-bold'
              : 'text-[17px] font-black';
        const className = `${sizeClass} ${flashClass(index)}`.trim();
        if (isSup) {
          return (
            <sup key={index} className={className}>
              {ch}
            </sup>
          );
        }
        return (
          <span key={index} className={className}>
            {ch}
          </span>
        );
      })}
    </span>
  );
};

/** Compact D1 L/H line under the prices (MT5 layout). */
const RangeLine: React.FC<{ lo?: number; hi?: number; digits: number }> = ({ lo, hi, digits }) => {
  const hasRange =
    lo !== undefined && hi !== undefined && Number.isFinite(lo) && Number.isFinite(hi);
  return (
    <span className="block min-h-[12px] text-right text-[10px] tabular-nums text-zinc-500 leading-tight mt-0.5">
      {hasRange ? (
        <>L: {formatRawPrice(lo, digits)}&nbsp;&nbsp;H: {formatRawPrice(hi, digits)}</>
      ) : null}
    </span>
  );
};

const DailyChangeLine: React.FC<{ tick?: CtraderSpotTick; digits: number }> = ({ tick, digits }) => {
  const current = tick?.bid ?? tick?.ask;
  const change = computeDailyChange(current, tick?.open, digits);
  if (!change) {
    return (
      <span className="block h-[13px] mb-0.5 text-[10px] leading-none text-zinc-600">—</span>
    );
  }
  const tone =
    change.direction === 'up'
      ? 'text-[#22c55e]'
      : change.direction === 'down'
        ? 'text-[#e5484d]'
        : 'text-zinc-500';
  return (
    <span
      data-direction={change.direction}
      className={`block h-[13px] mb-0.5 whitespace-nowrap text-[10px] font-bold tabular-nums leading-none ${tone}`}
    >
      {formatSignedPercent(change.percent)} · {formatSignedPoints(change.points)}
    </span>
  );
};

const GenericSymbolIcon: React.FC<{ group: CtraderSymbolGroup }> = ({ group }) => {
  const Icon =
    group === 'Indices'
      ? BarChart3
      : group === 'Crypto'
        ? Bitcoin
        : group === 'Commodities'
          ? Coins
          : Globe;
  return (
    <span
      className="inline-flex w-[22px] h-[22px] shrink-0 items-center justify-center rounded-full bg-white/[0.06] text-zinc-400"
      aria-hidden="true"
    >
      <Icon size={13} />
    </span>
  );
};

const SymbolBadge: React.FC<{ symbolName: string }> = ({ symbolName }) => {
  const visual = useMemo(() => getSymbolVisual(symbolName), [symbolName]);
  if (visual.kind === 'forex') {
    return (
      <span className="relative inline-flex items-center w-[27px] h-[20px] shrink-0" aria-hidden="true">
        <span className="absolute left-0 top-1/2 -translate-y-1/2 w-[18px] h-[18px] rounded-full bg-zinc-800 border border-white/20 flex items-center justify-center text-[9px] leading-none overflow-hidden">
          {visual.baseFlag}
        </span>
        <span className="absolute left-[8px] top-1/2 -translate-y-1/2 w-[18px] h-[18px] rounded-full bg-zinc-800 border border-white/30 flex items-center justify-center text-[9px] leading-none overflow-hidden shadow-md shadow-black/40">
          {visual.quoteFlag}
        </span>
      </span>
    );
  }
  return <GenericSymbolIcon group={visual.group} />;
};

/**
 * Watchlist row: swipe right / tap opens the quote drawer (New Order /
 * Chart), swipe left reveals a trash action that must be tapped to remove
 * the pair. Vertical scroll always wins over horizontal swipe.
 */
const SWIPE_ACTION_WIDTH = 76;

export interface WatchRowProps {
  symbol: CtraderQuoteSymbol;
  tick?: CtraderSpotTick;
  digits: number;
  locked: boolean;
  status: PositionQuoteStatus | null;
  selected?: boolean;
  /** Injectable clock for deterministic closed/stale rendering in tests. */
  now?: number;
  onOpen: () => void;
  onRemove: () => void;
}

export const WatchRow: React.FC<WatchRowProps> = ({
  symbol: s,
  tick,
  digits,
  locked,
  status,
  selected = false,
  now,
  onOpen,
  onRemove,
}) => {
  const [swipeX, setSwipeX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const swipeXRef = useRef(0);
  const touchStartX = useRef<number | null>(null);
  const touchStartY = useRef<number | null>(null);
  const touchStartSwipeX = useRef(0);
  const touchMoved = useRef(false);

  const currentNow = now ?? Date.now();
  const marketClosed = isMarketClosed(s.symbolName, tick, currentNow);
  const stale = isTickStale(tick, currentNow);
  const dimmed = marketClosed || stale;

  const setSwipe = (x: number) => {
    swipeXRef.current = x;
    setSwipeX(x);
  };

  const fire = (action: 'open' | 'remove') => {
    try {
      haptic.selection();
    } catch {}
    setSwipe(0);
    if (action === 'open') onOpen();
    else onRemove();
  };

  const statusTone =
    status === 'profit'
      ? 'bg-[#5b8def]/[0.08] border-[#5b8def]/25'
      : status === 'loss'
        ? 'bg-[#e5484d]/[0.08] border-[#e5484d]/25'
        : 'bg-[#0A0A0A] border-white/[0.07]';
  const cardTone = selected
    ? 'bg-[#FF4F01]/10 border-[#FF4F01]/65 shadow-[0_0_0_1px_rgba(255,79,1,0.18)]'
    : statusTone;

  const spread = spreadInPoints(tick?.bid, tick?.ask, digits);
  const tickTimeLabel = tick?.live && tick.time > 0 ? formatTickTime(tick.time) : '—';

  return (
    <div className="relative overflow-hidden rounded-xl">
      {/* Swipe right → trade page (left well) */}
      {swipeX > 0 && (
        <div className="absolute left-0 top-0 bottom-0 w-[76px] flex items-center justify-start pl-1">
          <div className="w-[60px] h-[44px] rounded-xl bg-[#FF4F01] text-white flex items-center justify-center shadow-lg">
            <Zap size={18} />
          </div>
        </div>
      )}
      {/* Swipe left → remove action (right well); tap the trash to delete */}
      {swipeX < 0 && (
        <div className="absolute right-0 top-0 bottom-0 w-[76px] flex items-center justify-end pr-1">
          <button
            type="button"
            aria-label={`Remove ${s.symbolName} from watchlist`}
            onClick={(e) => {
              e.stopPropagation();
              fire('remove');
            }}
            className="w-[60px] h-[44px] rounded-xl bg-[#e5484d] text-white flex items-center justify-center shadow-lg active:scale-95 transition-transform"
          >
            <Trash2 size={18} />
          </button>
        </div>
      )}
      <div
        style={{ transform: `translateX(${swipeX}px)` }}
        onClick={() => {
          if (touchMoved.current) {
            touchMoved.current = false;
            return;
          }
          if (swipeXRef.current !== 0) {
            setSwipe(0);
            return;
          }
          onOpen();
        }}
        onTouchStart={(e) => {
          touchStartX.current = e.touches[0].clientX;
          touchStartY.current = e.touches[0].clientY;
          touchStartSwipeX.current = swipeXRef.current;
          touchMoved.current = false;
          setDragging(true);
        }}
        onTouchMove={(e) => {
          if (touchStartX.current === null || touchStartY.current === null) return;
          const dx = e.touches[0].clientX - touchStartX.current;
          const dy = e.touches[0].clientY - touchStartY.current;
          if (Math.abs(dx) > 10 || Math.abs(dy) > 10) touchMoved.current = true;
          if (Math.abs(dy) > Math.abs(dx)) {
            setSwipe(touchStartSwipeX.current);
            return;
          }
          const next = touchStartSwipeX.current + dx;
          setSwipe(Math.max(-SWIPE_ACTION_WIDTH, Math.min(SWIPE_ACTION_WIDTH, next)));
        }}
        onTouchEnd={() => {
          touchStartX.current = null;
          touchStartY.current = null;
          setDragging(false);
          const start = touchStartSwipeX.current;
          const current = swipeXRef.current;
          if (start < 0) {
            setSwipe(current > -SWIPE_ACTION_WIDTH / 2 ? 0 : -SWIPE_ACTION_WIDTH);
            return;
          }
          if (current <= -60) {
            try {
              haptic.selection();
            } catch {}
            setSwipe(-SWIPE_ACTION_WIDTH);
            return;
          }
          if (current >= 60) {
            fire('open');
            return;
          }
          setSwipe(0);
        }}
        data-testid={`watch-row-${s.symbolName}`}
        aria-current={selected ? 'true' : undefined}
        aria-label={`${locked ? `${s.symbolName} locked by trading lock` : `Trade ${s.symbolName}`}${
          selected ? ', selected' : ''
        }${status ? `, open positions in ${status === 'profit' ? 'profit' : 'loss'}` : ''}`}
        className={`relative z-10 w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border select-none touch-manipulation active:scale-[0.99] ${
          dragging ? '' : 'transition-all duration-200'
        } ${cardTone} ${locked ? 'opacity-50' : ''}`}
      >
        {selected && (
          <span
            className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-[#FF4F01]"
            aria-hidden="true"
          />
        )}
        <div className="min-w-0 flex-1">
          <DailyChangeLine tick={tick} digits={digits} />
          <div className="flex items-center gap-1.5 min-w-0">
            <SymbolBadge symbolName={s.symbolName} />
            {locked && <Lock size={13} className="shrink-0 text-zinc-600" />}
            <span
              className={`text-[17px] font-bold tracking-tight truncate ${
                locked
                  ? 'text-zinc-600'
                  : selected
                    ? 'text-white'
                    : status === 'profit'
                      ? 'text-[#5b8def]'
                      : status === 'loss'
                        ? 'text-[#e5484d]'
                        : 'text-zinc-200'
              }`}
            >
              {s.symbolName}
            </span>
          </div>
        </div>
        <div className="shrink-0 flex flex-col items-end">
          <div className="flex items-start gap-2.5">
            <QuotePrice value={tick?.bid} digits={digits} side="bid" dimmed={dimmed} />
            <QuotePrice value={tick?.ask} digits={digits} side="ask" dimmed={dimmed} />
          </div>
          <RangeLine lo={tick?.lo} hi={tick?.hi} digits={digits} />
          <div className="mt-0.5 flex items-center justify-end gap-1.5 leading-none">
            {marketClosed && (
              <span
                data-testid="market-closed"
                className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[9px] font-bold uppercase tracking-wide"
              >
                Market closed
              </span>
            )}
            <span className="text-[9px] tabular-nums text-zinc-500">{tickTimeLabel}</span>
            <span className="text-[9px] tabular-nums text-zinc-500">
              Spread {formatSpreadPoints(spread)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};

/**
 * MT5-style Quotes picker: category pills (Forex/Crypto/Indices/Commodities)
 * + scrollable pair list. Tapping a pair selects it for the Trade tab.
 */
export const CtraderQuotesTab: React.FC<CtraderQuotesTabProps> = ({
  symbols,
  isLoading,
  error,
  onSelect,
  onRetry,
  onReconnect,
  ctidAccountId,
  isDemo = true,
  portfolioId,
  selectedSymbolId,
  onAddingChange,
}) => {
  const { addToast } = useToast();

  // Auth/session failures can't be fixed by retrying the same request.
  const showReconnect = !!onReconnect && /access[_ ]denied|not authenticated|sign in again|signed out|session[\s\S]{0,40}expired|disconnected|reconnect ctrader/i.test(error || '');

  // Pair whitelist for this portfolio (greyed locked rows, never hidden).
  // Cloud is source of truth; newest updatedAt wins over the local cache.
  const [whitelist, setWhitelist] = useState(() => readPortfolioLocks(portfolioId).pairWhitelist);
  React.useEffect(() => {
    let alive = true;
    const local = readPortfolioLocks(portfolioId);
    setWhitelist(local.pairWhitelist);
    if (!portfolioId) {
      return () => { alive = false; };
    }
    void (async () => {
      try {
        const m = await import('../../services/dataService');
        const remote = await m.dataService.loadPortfolioLocks(portfolioId);
        if (!alive || !remote) return;
        const currentLocal = readPortfolioLocks(portfolioId);
        const remoteAt = Date.parse(remote.updatedAt || '') || 0;
        const localAt = Date.parse(currentLocal.updatedAt || '') || 0;
        if (remoteAt > localAt) {
          const normalized = normalizePortfolioLocks(remote);
          writePortfolioLocks(portfolioId, normalized);
          setWhitelist(normalized.pairWhitelist);
        }
      } catch {
        // Cloud unavailable: keep local cache.
      }
    })();
    return () => { alive = false; };
  }, [portfolioId]);
  const whitelistActive = isRuleActive(whitelist);
  const isLockedSymbol = (id: number) =>
    whitelistActive && !whitelist.symbolIds.map(Number).includes(Number(id));

  const grouped = useMemo(() => {
    const map = new Map<CtraderSymbolGroup, CtraderQuoteSymbol[]>();
    for (const s of symbols) {
      const g = groupCtraderSymbol(s.symbolName);
      const arr = map.get(g) ?? [];
      arr.push(s);
      map.set(g, arr);
    }
    return map;
  }, [symbols]);

  // Personal watchlist: persisted per cTrader account. New accounts get the
  // default MT5-style watchlist; a deliberately stored [] stays empty.
  const numericWatchId = (() => {
    const n = Number(ctidAccountId);
    return Number.isFinite(n) && n > 0 ? n : null;
  })();
  const watchKey = `jfx_quotes_watchlist_${numericWatchId ?? 'none'}`;
  const [watchlist, setWatchlist] = useState<number[]>(() => {
    try {
      return parseStoredWatchlist(localStorage.getItem(watchKey)) ?? [];
    } catch {
      return [];
    }
  });
  const [localSelectedId, setLocalSelectedId] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  React.useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  React.useEffect(() => {
    try {
      setWatchlist(parseStoredWatchlist(localStorage.getItem(watchKey)) ?? []);
    } catch {
      setWatchlist([]);
    }
    setLocalSelectedId(null);
    setAdding(false);
    onAddingChange?.(false);
  }, [watchKey]);

  // Seed defaults only when the key is absent and symbols are ready. A stored
  // empty array is a deliberate user choice and must not be overwritten.
  React.useEffect(() => {
    if (isLoading || symbols.length === 0) return;
    let raw: string | null;
    try {
      raw = localStorage.getItem(watchKey);
    } catch {
      return;
    }
    const { ids, shouldWrite } = resolveWatchlistFromStorage(raw, symbols);
    if (!shouldWrite) return;
    setWatchlist(ids);
    try {
      localStorage.setItem(watchKey, JSON.stringify(ids));
    } catch {
      /* storage blocked */
    }
  }, [symbols, isLoading, watchKey]);

  const toggleWatch = (id: number) => {
    try {
      haptic.selection();
    } catch {}
    const n = Number(id);
    setWatchlist((prev) => {
      const next = prev.includes(n) ? prev.filter((x) => x !== n) : [...prev, n];
      try {
        localStorage.setItem(watchKey, JSON.stringify(next));
      } catch {
        /* storage blocked */
      }
      return next;
    });
  };

  // Browser mode (add symbols): full searchable list grouped by category.
  const [adding, setAdding] = useState(false);
  const [browseGroup, setBrowseGroup] = useState<CtraderSymbolGroup>('Forex');
  const [browseQuery, setBrowseQuery] = useState('');
  const browseList = useMemo(() => {
    const base = grouped.get(browseGroup) ?? [];
    const q = browseQuery.trim().toUpperCase();
    const list = q ? base.filter((s) => s.symbolName.toUpperCase().includes(q)) : base;
    // Lead with the most popular pairs (search results too)
    return [...list].sort((a, b) => bySymbolPopularity(a.symbolName, b.symbolName));
  }, [grouped, browseGroup, browseQuery]);

  // Watchlist rows in the user's order; live prices for those only.
  const watchRows = useMemo(
    () =>
      watchlist
        .map((id) => symbols.find((s) => Number(s.symbolId) === Number(id)))
        .filter((s): s is CtraderQuoteSymbol => !!s),
    [watchlist, symbols]
  );
  const visibleIds = useMemo(() => (adding ? [] : watchRows.map((s) => Number(s.symbolId))), [adding, watchRows]);
  const ticks = useCtraderSpots(ctidAccountId, isDemo, visibleIds);
  const inWatchlist = (id: number | null | undefined) =>
    id !== null && id !== undefined && watchRows.some((s) => Number(s.symbolId) === Number(id));
  const selectedId = inWatchlist(localSelectedId)
    ? Number(localSelectedId)
    : inWatchlist(selectedSymbolId)
      ? Number(selectedSymbolId)
      : watchRows[0]
        ? Number(watchRows[0].symbolId)
        : null;

  // Open live positions drive the row tint: net floating P&L above zero is
  // blue (profit), below zero red (loss), no position/break-even stays dark.
  const { positions: openPositions } = useCtraderOpenPositions(ctidAccountId, isDemo);
  const digitsBySymbolId = useMemo(
    () => new Map<number, number>(symbols.map((s) => [Number(s.symbolId), digitsFor(s)] as [number, number])),
    [symbols]
  );
  const positionStatus = useMemo(
    () => computePositionStatusBySymbol(openPositions, ticks, digitsBySymbolId),
    [openPositions, ticks, digitsBySymbolId]
  );

  const openBrowser = () => {
    try {
      haptic.selection();
    } catch {}
    setBrowseQuery('');
    setAdding(true);
    onAddingChange?.(true);
  };

  const closeBrowser = () => {
    try {
      haptic.selection();
    } catch {}
    setAdding(false);
    onAddingChange?.(false);
  };

  const pickSymbol = (id: number, name: string) => {
    try {
      haptic.selection();
    } catch {}
    if (isLockedSymbol(id)) {
      addToast({ type: 'error', title: 'Pair locked', message: `${name} isn't on your allowed-pairs list. Adjust in Trading Locks.`, duration: 4000 });
      return;
    }
    setLocalSelectedId(Number(id));
    onSelect(id);
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar bg-[#000000]">
      {adding ? (
        <>
          {/* Add-symbols browser header (sticky) */}
          <div className="sticky top-0 z-10 px-2 py-1 bg-[#000000]">
            <div className="flex items-center gap-2 mb-1">
              <button
                type="button"
                onClick={closeBrowser}
                aria-label="Back to my pairs"
                className="h-9 px-2 rounded-lg flex items-center gap-1 text-[13px] font-bold text-zinc-300 active:scale-95 shrink-0"
              >
                <ChevronLeft size={18} /> Back
              </button>
              <div className="relative flex-1">
                <input
                  value={browseQuery}
                  onChange={(e) => setBrowseQuery(e.target.value)}
                  placeholder="Search pairs…"
                  aria-label="Search all pairs"
                  className="w-full h-9 rounded-lg border bg-[#000000] border-[#27272a] px-3 text-[12px] text-white placeholder:text-zinc-600 outline-none focus:border-[#FF4F01]"
                />
              </div>
            </div>
            <div className="flex items-center rounded border border-[#262626] bg-[#131313] overflow-x-auto no-scrollbar" role="tablist" aria-label="Symbol groups">
              {SYMBOL_GROUP_ORDER.map((g) => {
                const isActive = g === browseGroup;
                return (
                  <button
                    key={g}
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => {
                      try {
                        haptic.selection();
                      } catch {}
                      setBrowseGroup(g);
                    }}
                    className={`flex-1 whitespace-nowrap h-6 px-2 rounded text-[11px] font-bold transition-all touch-manipulation active:scale-95 ${
                      isActive
                        ? 'bg-[#333333] text-white border border-[#3d3d3d] shadow'
                        : 'text-zinc-500 border border-transparent'
                    }`}
                  >
                    {g}
                  </button>
                );
              })}
            </div>
          </div>

          {/* All pairs with add toggles */}
          <div className="px-2 py-2 pb-28 space-y-1.5">
            {isLoading && symbols.length === 0 ? (
              <div className="py-10 text-center">
                <p className="text-[13px] font-medium text-zinc-500">Loading symbols…</p>
              </div>
            ) : error && symbols.length === 0 ? (
              <div className="py-10 text-center px-6">
                <p className="text-[13px] font-medium text-rose-400">{error}</p>
                {onRetry && (
                  <button
                    onClick={onRetry}
                    className="mt-3 h-11 px-5 rounded-xl bg-[#FF4F01] text-white text-xs font-bold active:scale-95 transition-all"
                  >
                    Retry
                  </button>
                )}
                {showReconnect && (
                  <button
                    onClick={onReconnect}
                    className="mt-3 ml-2 h-11 px-5 rounded-xl border border-[#FF4F01] text-[#FF4F01] text-xs font-bold active:scale-95 transition-all"
                  >
                    Reconnect cTrader
                  </button>
                )}
              </div>
            ) : browseList.length === 0 ? (
              <div className="py-10 text-center">
                <p className="text-[13px] font-medium text-zinc-500">No {browseGroup} symbols on this account.</p>
              </div>
            ) : (
              browseList.map((s) => {
                const added = watchlist.map(Number).includes(Number(s.symbolId));
                return (
                  <button
                    key={s.symbolId}
                    onClick={() => toggleWatch(s.symbolId)}
                    aria-label={added ? `Remove ${s.symbolName} from my pairs` : `Add ${s.symbolName} to my pairs`}
                    className={`w-full flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl transition-all touch-manipulation active:scale-[0.99] ${
                      added ? 'bg-[#FF4F01]/15' : ''
                    }`}
                  >
                    <span className={`text-[17px] font-bold tracking-tight truncate ${added ? 'text-[#FF4F01]' : 'text-zinc-200'}`}>
                      {s.symbolName}
                    </span>
                    <span
                      className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                        added ? 'bg-[#FF4F01] text-white' : 'bg-white/[0.06] text-zinc-300'
                      }`}
                    >
                      {added ? <Check size={16} /> : <Plus size={16} />}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </>
      ) : (
        <>
          {/* Watchlist header (sticky) */}
          <div className="sticky top-0 z-10 px-2 py-1 bg-[#000000]">
            <button
              type="button"
              onClick={openBrowser}
              className="w-full h-11 rounded-xl bg-[#2B7FFF]/10 text-white text-[15px] font-bold flex items-center justify-center gap-2 active:scale-[0.99] transition-all touch-manipulation"
            >
              <Plus size={18} /> Add symbols
            </button>
          </div>

          {/* My pairs */}
          <div className="px-2 py-2 pb-28 space-y-1.5">
            {isLoading && symbols.length === 0 ? (
              <div className="py-10 text-center">
                <p className="text-[13px] font-medium text-zinc-500">Loading symbols…</p>
              </div>
            ) : error && symbols.length === 0 ? (
              <div className="py-10 text-center px-6">
                <p className="text-[13px] font-medium text-rose-400">{error}</p>
                {onRetry && (
                  <button
                    onClick={onRetry}
                    className="mt-3 h-11 px-5 rounded-xl bg-[#FF4F01] text-white text-xs font-bold active:scale-95 transition-all"
                  >
                    Retry
                  </button>
                )}
              </div>
            ) : watchRows.length === 0 ? (
              <div className="py-14 text-center px-8">
                <p className="text-[15px] font-bold text-zinc-300">No pairs yet</p>
                <p className="text-[12px] text-zinc-500 mt-1">Tap + Add symbols above to add the pairs you trade.</p>
              </div>
            ) : (
              watchRows.map((s) => {
                const tick = ticks[String(s.symbolId)];
                const digits = digitsFor(s);
                const locked = isLockedSymbol(s.symbolId);
                const status = positionStatus[Number(s.symbolId)] ?? null;
                return (
                  <WatchRow
                    key={s.symbolId}
                    symbol={s}
                    tick={tick}
                    digits={digits}
                    locked={locked}
                    status={status}
                    selected={selectedId !== null && Number(selectedId) === Number(s.symbolId)}
                    now={nowMs}
                    onOpen={() => pickSymbol(s.symbolId, s.symbolName)}
                    onRemove={() => toggleWatch(s.symbolId)}
                  />
                );
              })
            )}
          </div>
        </>
      )}
    </div>
  );
};
