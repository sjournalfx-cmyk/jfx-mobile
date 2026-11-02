import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftToLine,
  ArrowUpDown,
  Check,
  ChevronDown,
  Copy,
  FlaskConical,
  History,
  List,
  Lock,
  Minus,
  Palette,
  Pause,
  Play,
  Search,
  Star,
  StepBack,
  StepForward,
  Trash2,
  Unlock,
  X,
    Zap, LocateFixed } from 'lucide-react';
import { CtraderQuickTradeBar } from './CtraderQuickTradeBar';
import CustomChart, { PADDING_BOTTOM, PADDING_RIGHT } from '../CustomChart';
import Drawer from '../ui/Drawer';
import { DrawingLayer } from '../backtest/DrawingLayer';
import { DrawingToolbarV2 } from '../backtest/DrawingToolbarV2';
import {
  ColorDrawer,
  WidthDrawer,
  LineStyleDrawer,
  LineStyleKey,
} from '../backtest/DrawingStyleDrawers';
import { usePlacementCursor, PlacementCursorPoint, computeAimGap } from '../backtest/usePlacementCursor';
import { haptic } from '../../lib/haptics';
import { useLiveCandles } from '../../hooks/useLiveCandles';
import { useLocalStorage } from '../../hooks/useLocalStorage';
import { useCtraderOpenPositions } from '../../hooks/useCtraderOpenPositions';
import type { CtraderQuoteSymbol } from '../../hooks/useCtraderSymbols';
import type { Drawing, Point, ToolType } from '../../types';

interface CtraderChartViewProps {
  ctidAccountId?: string | null;
  isDemo?: boolean;
  symbolId: number;
  symbolName: string;
  /** Broker digits for exact price scaling (falls back to JPY heuristic). */
  digits?: number;
  onClose: () => void;
  /** All watchlist quotes for the hamburger switcher drawer. */
  symbols?: CtraderQuoteSymbol[];
  /** Switch the chart to another quote (parent swaps symbolId/symbolName). */
  onSymbolChange?: (symbolId: number) => void;
  isDemoMode?: boolean;
  portfolioId?: string | null;
  timezone?: string;
}

const TIMEFRAMES = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1'] as const;
// Replay speeds (TradeReplayOverlay parity) — single source for the dock
// label and the speed sheet so a drift can never mislabel either.
const REPLAY_SPEED_OPTIONS = [
  { l: '0.5x', v: 1000 },
  { l: '1.0x', v: 500 },
  { l: '2.5x', v: 200 },
  { l: '10x', v: 50 },
] as const;

const TOOL_LABELS: Record<string, string> = {
  cursor: 'Cursor',
  trendline: 'Trend Line',
  ray: 'Ray',
  arrow: 'Arrow',
  horizontal: 'Horizontal Line',
  vertical: 'Vertical Line',
  rect: 'Rectangle',
  channel: 'Channel',
  long: 'Long Position',
  short: 'Short Position',
  fib: 'Fib Retracement',
  text: 'Text',
  measure: 'Measure',
};

const LIVE_DRAWINGS_KEY = 'jfx_live_drawings_v1';
const LIVE_HISTORY_LIMIT = 50;

const WATCHLIST_CATEGORIES = ['All', 'Forex', 'Crypto', 'Indices', 'Commodities'] as const;
type WatchlistCategory = (typeof WATCHLIST_CATEGORIES)[number];

const categorizeSymbol = (name: string): WatchlistCategory => {
  const upper = name.toUpperCase();
  if (['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'ADA', 'LTC', 'BNB', 'AVAX', 'DOT', 'MATIC', 'LINK', 'SHIB', 'UNI', 'CRYPTO'].some((c) => upper.includes(c))) {
    return 'Crypto';
  }
  if (['US30', 'NAS100', 'USTEC', 'SPX500', 'US500', 'GER40', 'DE40', 'UK100', 'JP225', 'RUT', 'FRA40', 'EUSTX50', 'HK50', 'INDEX'].some((c) => upper.includes(c))) {
    return 'Indices';
  }
  if (['XAU', 'XAG', 'GOLD', 'SILVER', 'OIL', 'BRENT', 'WTI', 'GAS', 'COPPER', 'PLATINUM'].some((c) => upper.includes(c))) {
    return 'Commodities';
  }
  return 'Forex';
};

const cloneDrawing = (d: Drawing): Drawing => ({
  ...d,
  p1: { ...d.p1 },
  p2: d.p2 ? { ...d.p2 } : undefined,
});
const cloneDrawings = (arr: Drawing[]): Drawing[] => arr.map(cloneDrawing);

const digitsFor = (symbolName: string, digits?: number): number => {
  const d = Number(digits);
  if (Number.isFinite(d) && d >= 0 && d <= 8) return d;
  const name = (symbolName || '').toUpperCase().replace('/', '');
  if (name.endsWith('JPY')) return 3;
  if (name.includes('XAU') || name.includes('GOLD')) return 2;
  return 5;
};

const readLiveDrawings = (): Drawing[] => {
  try {
    const raw = localStorage.getItem(LIVE_DRAWINGS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) return [];
    return arr.filter((d: any) => d && typeof d.id === 'string' && d.p1 && Number.isFinite(Number(d.p1.time)));
  } catch {
    return [];
  }
};

const stripLogicalAnchors = (list: Drawing[]): Drawing[] =>
  list.map((d) => ({
    ...d,
    p1: { time: d.p1.time, price: d.p1.price },
    p2: d.p2 ? { time: d.p2.time, price: d.p2.price } : undefined,
  }));

interface TapPoint {
  x: number;
  y: number;
  time: number;
  price: number;
}

interface DragState {
  id: string;
  handle: 'p1' | 'p2' | 'move' | 'target' | 'stop' | 'entry';
  startTime: number;
  startPrice: number;
  p1: Point;
  p2?: Point;
  initialEntry?: number;
  initialTarget?: number;
  initialStop?: number;
  startX: number;
  startY: number;
  moved: boolean;
}

/**
 * Full-screen live chart for a Quotes symbol (opened from the quote drawer).
 * Trendbar history over the connected browser WS + a spot-driven live tail
 * (mid price, reference-counted bus feed) folded in by useLiveCandles,
 * rendered on the shared CustomChart canvas.
 *
 * MT5 behavior: follows live until the user scrolls back (tap the target
 * button to resume), timeframe switches preserve the visible window.
 * Drawing tools: Backtest Lab vertical rail (DrawingToolbarV2) — same tools,
 * icons and behavior as Backtest Lab (tap 1-2 points, magnet/lock/sticky,
 * undo/redo, persisted per symbol+timeframe).
 */
export const CtraderChartView: React.FC<CtraderChartViewProps> = ({
  ctidAccountId,
  isDemo = true,
  symbolId,
  symbolName,
  digits,
  onClose,
  symbols = [],
  onSymbolChange,
  isDemoMode = false,
  portfolioId,
  timezone,
}) => {
  const [timeframe, setTimeframe] = useState<string>('M1');
  const [follow, setFollow] = useState(true);
  const [tfOpen, setTfOpen] = useState(false);
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [watchlistCategory, setWatchlistCategory] = useState<WatchlistCategory>('All');
  const [watchlistQuery, setWatchlistQuery] = useState('');
  const [starredSymbolIds, setStarredSymbolIds] = useState<number[]>(() => {
    try {
      const raw = localStorage.getItem('jfx_ctrader_starred_symbols');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const toggleStarSymbol = useCallback((id: number, e?: React.MouseEvent) => {
    e?.stopPropagation();
    try {
      haptic.selection();
    } catch {}
    setStarredSymbolIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      try {
        localStorage.setItem('jfx_ctrader_starred_symbols', JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const filteredSymbols = useMemo(() => {
    let list = symbols;
    if (watchlistCategory !== 'All') {
      list = list.filter((s) => categorizeSymbol(s.symbolName) === watchlistCategory);
    }
    if (watchlistQuery.trim()) {
      const q = watchlistQuery.trim().toLowerCase();
      list = list.filter(
        (s) =>
          s.symbolName.toLowerCase().includes(q) ||
          (s.description && s.description.toLowerCase().includes(q))
      );
    }
    // Starred symbols pinned to top (Backtest Lab parity)
    return [...list].sort((a, b) => {
      const aStar = starredSymbolIds.includes(Number(a.symbolId));
      const bStar = starredSymbolIds.includes(Number(b.symbolId));
      if (aStar && !bStar) return -1;
      if (!aStar && bStar) return 1;
      return a.symbolName.localeCompare(b.symbolName);
    });
  }, [symbols, watchlistCategory, watchlistQuery, starredSymbolIds]);
  const [quickTradeVisible, setQuickTradeVisible] = useState(true);
  const { bars, isLoading, error, isStale, reload, loadOlderBars, isLoadingOlder } = useLiveCandles(
    ctidAccountId,
    isDemo,
    symbolId,
    symbolName,
    digitsFor(symbolName, digits),
    timeframe
  );

  // --- TradingView Bar Replay State ---------------------------------------
  const [isReplayActive, setIsReplayActive] = useState(false);
  const [isSelectBarMode, setIsSelectBarMode] = useState(false);
  const [selectBarIndex, setSelectBarIndex] = useState<number | null>(null);
  const [replayCutIndex, setReplayCutIndex] = useState<number | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playSpeed, setPlaySpeed] = useState<number>(500); // ms per step

  // Effective bars for the chart: sliced if replay is active
  const displayBars = useMemo(() => {
    if (!isReplayActive || replayCutIndex === null || replayCutIndex < 0) {
      return bars;
    }
    return bars.slice(0, Math.min(bars.length, replayCutIndex + 1));
  }, [bars, isReplayActive, replayCutIndex]);

  // Step forward in replay
  const stepForward = useCallback(() => {
    try { haptic.selection(); } catch {}
    setReplayCutIndex((prev) => {
      if (prev === null) return bars.length - 1;
      if (prev >= bars.length - 1) {
        setIsPlaying(false);
        return prev;
      }
      return prev + 1;
    });
  }, [bars.length]);

  // Step backward in replay
  const stepBackward = useCallback(() => {
    try { haptic.selection(); } catch {}
    setReplayCutIndex((prev) => {
      if (prev === null || prev <= 0) return 0;
      return prev - 1;
    });
  }, []);

  // Auto-play interval
  useEffect(() => {
    if (!isPlaying || !isReplayActive) return;
    const interval = setInterval(() => {
      setReplayCutIndex((prev) => {
        if (prev === null) return bars.length - 1;
        if (prev >= bars.length - 1) {
          setIsPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, playSpeed);
    return () => clearInterval(interval);
  }, [isPlaying, isReplayActive, playSpeed, bars.length]);

  // Enter/Exit replay
  const handleToggleReplay = useCallback(() => {
    try { haptic.selection(); } catch {}
    if (isReplayActive) {
      // Exit replay mode back to live
      setIsReplayActive(false);
      setIsSelectBarMode(false);
      setSelectBarIndex(null);
      setReplayCutIndex(null);
      setIsPlaying(false);
    } else {
      // Start bar selection mode (like TradingView)
      setIsReplayActive(true);
      setIsSelectBarMode(true);
      setSelectBarIndex(Math.max(0, bars.length - 20));
      setReplayCutIndex(bars.length - 1);
    }
  }, [isReplayActive, bars.length]);

  // Handle bar selection commit
  const handleSelectBarCommit = useCallback((idx: number) => {
    try { haptic.selection(); } catch {}
    setReplayCutIndex(idx);
    setIsSelectBarMode(false);
  }, []);

  // Replay glass-dock plumbing (TradeReplayOverlay parity: Zap opens a
  // bottom-sheet speed picker, dock auto-dims after 3s idle, Back
  // long-press = restart).
  const [isSpeedSheetOpen, setIsSpeedSheetOpen] = useState(false);
  const [dockFaded, setDockFaded] = useState(false);
  const dockIdleTimer = useRef<number | null>(null);
  const pokeDock = useCallback(() => {
    setDockFaded(false);
    if (dockIdleTimer.current) window.clearTimeout(dockIdleTimer.current);
    // While the cut line is active the dock stays fully awake — a
    // half-faded pill fights the user hunting for a bar to tap.
    if (isSelectBarMode) return;
    dockIdleTimer.current = window.setTimeout(() => setDockFaded(true), 3000);
  }, [isSelectBarMode]);
  useEffect(() => {
    pokeDock();
    return () => { if (dockIdleTimer.current) window.clearTimeout(dockIdleTimer.current); };
  }, [pokeDock, replayCutIndex, isPlaying]);
  const dockLpTimer = useRef<number | null>(null);
  const dockLpFired = useRef(false);
  const clearDockLp = useCallback(() => {
    if (dockLpTimer.current !== null) { window.clearTimeout(dockLpTimer.current); dockLpTimer.current = null; }
  }, []);
  useEffect(() => () => { clearDockLp(); }, [clearDockLp]);

  // Long-press Back on the dock: restart replay from its first bar
  // (mirrors TradeReplayOverlay.resetReplay).
  const resetReplay = useCallback(() => {
    try { haptic.selection(); } catch {}
    setIsPlaying(false);
    setReplayCutIndex(0);
  }, []);

  const loadOlderAnchored = useCallback(async () => {
    const cutIdx = isReplayActive ? replayCutIndex : null;
    const selIdx = isReplayActive && isSelectBarMode ? selectBarIndex : null;
    const added = await loadOlderBars();
    if (added > 0) {
      if (cutIdx !== null) setReplayCutIndex((prev) => (prev === null ? prev : prev + added));
      if (selIdx !== null) setSelectBarIndex((prev) => (prev === null ? prev : prev + added));
    }
  }, [isReplayActive, replayCutIndex, isSelectBarMode, selectBarIndex, loadOlderBars]);

  // Timeframe switched mid-replay: bar indices now refer to the new
  // timeframe's bars, so resync the replay to the live edge with the cut
  // line 20 bars back (TV resets replay on TF change).
  const prevTfReplayRef = useRef(timeframe);
  useEffect(() => {
    if (prevTfReplayRef.current === timeframe) return;
    prevTfReplayRef.current = timeframe;
    if (!isReplayActive) return;
    setIsPlaying(false);
    setReplayCutIndex(bars.length > 0 ? bars.length - 1 : null);
    setSelectBarIndex(bars.length > 0 ? Math.max(0, bars.length - 20) : null);
  }, [timeframe, isReplayActive, bars.length]);

  // ── Session trade markers (MT5/TradingView parity) ───────────────────────
  // A colored arrow is drawn at the price/time every trade for this symbol
  // was opened or closed: open positions render entry-only, and a vanished
  // position is resolved into entry+exit via the account's closing deals.
  // Session-scoped by design — nothing persists after the chart unmounts
  // and no history is fetched when the chart opens.
  type SessionMarker = {
    symbolId: number;
    direction: 'Long' | 'Short';
    entryPrice: number;
    openTime: string;   // ISO
    exitPrice?: number; // set once resolved from closing deals
    closeTime?: string; // set once resolved from closing deals
    closed: boolean;
  };
  const { positions, error: positionsError } = useCtraderOpenPositions(ctidAccountId, isDemo);
  const markersRef = useRef<Record<string, SessionMarker>>({});
  const [sessionMarkers, setSessionMarkers] = useState<Record<string, SessionMarker>>({});
  // Position ids that left the open list, waiting for their closing deal.
  const pendingCloseRef = useRef<Record<string, { snap: SessionMarker; seenAt: number }>>({});
  const closeAttemptsRef = useRef<Record<string, number>>({});

  // Snapshots merged into the marker map (helps TS on partial updates).
  const commitMarkers = useCallback((record: Record<string, SessionMarker>) => {
    markersRef.current = { ...markersRef.current, ...record };
    setSessionMarkers(markersRef.current);
  }, []);

  // Resolve pending closes: fetch the account's recent closing deals and
  // match them to vanished positions. DEAL_LIST carries no usable
  // positionId in its mapped result, so matching is by symbolId + position
  // side + a close-time window starting at the moment we last saw the
  // position open. Partial closes yield one marker per closing deal.
  const resolvePendingCloses = useCallback(async () => {
    const pending = pendingCloseRef.current;
    const ids = Object.keys(pending);
    if (ids.length === 0) return;
    const acct = Number(ctidAccountId);
    if (!Number.isFinite(acct) || acct <= 0) return;
    try {
      const svc = await import('../../services/ctraderService');
      let fromMs = Infinity;
      for (const id of ids) {
        const t = Date.parse(pending[id].snap.openTime);
        if (Number.isFinite(t) && t < fromMs) fromMs = t;
      }
      if (!Number.isFinite(fromMs)) fromMs = Date.now() - 30 * 60_000;
      const deals = await svc.getClosedDeals(acct, fromMs - 5 * 60_000, Date.now() + 60_000, isDemo, svc.buildDigitsMap(symbols));
      const used = new Set<number>();
      const resolved: Record<string, SessionMarker> = {};
      const remaining: Record<string, { snap: SessionMarker; seenAt: number }> = {};
      for (const id of ids) {
        const { snap, seenAt } = pending[id];
        const side = snap.direction === 'Long' ? 'buy' : 'sell';
        const nowMs = Date.now();
        const matches = deals
          .filter((d) => {
            if (d.symbolId !== snap.symbolId || d.tradeSide !== side) return false;
            const closeT = Date.parse(d.closeTimestamp);
            return Number.isFinite(closeT) &&
              closeT >= seenAt - 2 * 60_000 &&
              closeT <= nowMs + 2 * 60_000 &&
              !used.has(d.dealId);
          })
          .sort((a, b) => Date.parse(a.closeTimestamp) - Date.parse(b.closeTimestamp));
        if (matches.length > 0) {
          if (matches.length === 1) {
            const d = matches[0];
            used.add(d.dealId);
            resolved[id] = { ...snap, exitPrice: d.price, closeTime: d.closeTimestamp, closed: true };
          } else {
            // Partial exits: single entry point, one exit arrow per deal.
            resolved[`${id}x${matches[0].dealId}`] = { ...snap, exitPrice: matches[0].price, closeTime: matches[0].closeTimestamp, closed: true };
            used.add(matches[0].dealId);
            for (let i = 1; i < matches.length; i++) {
              const d = matches[i];
              used.add(d.dealId);
              resolved[`${id}x${d.dealId}`] = { ...snap, exitPrice: d.price, closeTime: d.closeTimestamp, closed: true };
            }
            // Replace the vanished (now fully closed) position marker key.
            resolved[id] = { ...snap, closed: true };
          }
        } else {
          const attempts = (closeAttemptsRef.current[id] ?? 0) + 1;
          closeAttemptsRef.current[id] = attempts;
          if (attempts >= 5) {
            // Deal never surfaced — settle as entry-only so the arrow
            // doesn't vanish when the queue entry is dropped.
            resolved[id] = { ...snap, closed: true };
            delete closeAttemptsRef.current[id];
          } else {
            remaining[id] = { snap, seenAt };
          }
        }
      }
      pendingCloseRef.current = remaining;
      if (Object.keys(resolved).length > 0) commitMarkers(resolved);
    } catch {
      // Failed deal fetch: keep the entry arrows and retry on the next poll
      // (10s), but still count the attempt so a dead endpoint settles as
      // entry-only instead of retrying forever.
      const remaining = { ...pendingCloseRef.current };
      const settled: Record<string, SessionMarker> = {};
      for (const id of Object.keys(remaining)) {
        const attempts = (closeAttemptsRef.current[id] ?? 0) + 1;
        closeAttemptsRef.current[id] = attempts;
        if (attempts >= 5) {
          settled[id] = { ...remaining[id].snap, closed: true };
          delete closeAttemptsRef.current[id];
          delete remaining[id];
        }
      }
      pendingCloseRef.current = remaining;
      if (Object.keys(settled).length > 0) commitMarkers(settled);
    }
  }, [ctidAccountId, isDemo, symbols, commitMarkers]);

  // Sync markers with the latest open positions (filtered to this symbol).
  // Skips when the fetch failed so a bad poll never closes markers.
  useEffect(() => {
    if (positionsError) return;
    const mine = positions.filter((p) => p.symbolId === symbolId);
    const next = { ...markersRef.current };
    for (const p of mine) {
      const key = String(p.positionId);
      if (next[key]?.closed) continue; // closed markers are immutable
      next[key] = {
        symbolId: p.symbolId,
        direction: p.tradeSide === 'buy' ? 'Long' : 'Short',
        entryPrice: p.openPrice,
        openTime: p.openTimestamp,
        closed: false,
      };
    }
    markersRef.current = next;
    setSessionMarkers(next);
    // Vanished non-closed positions queue a closing-deal lookup; positions
    // that reappeared after a transient vanish cancel any queued close so a
    // flaky poll never attaches a false exit marker to a live position.
    const openIds = new Set(mine.map((p) => String(p.positionId)));
    for (const key of Object.keys(next)) {
      if (next[key].closed || next[key].symbolId !== symbolId) continue;
      if (openIds.has(key)) {
        if (pendingCloseRef.current[key]) delete pendingCloseRef.current[key];
        if (closeAttemptsRef.current[key]) delete closeAttemptsRef.current[key];
      } else if (!pendingCloseRef.current[key]) {
        pendingCloseRef.current[key] = { snap: { ...next[key] }, seenAt: Date.now() };
      }
    }
    if (Object.keys(pendingCloseRef.current).length > 0) void resolvePendingCloses();
  }, [positions, positionsError, symbolId, resolvePendingCloses]);

  // CustomChart's marker engine (arrows + labels + dashed connector + y-range
  // fitting) consumes a Trade-lite shape; a closed trade without resolved
  // deal fields simply renders entry-only.
  const liveTradeMarkers = useMemo(() => {
    return Object.entries(sessionMarkers)
      .filter(([, m]) => m.symbolId === symbolId)
      .sort(([, a], [, b]) => Date.parse(a.openTime) - Date.parse(b.openTime))
      .map(([key, m]) => ({
        id: `live_${key}`,
        direction: m.direction,
        entryPrice: m.entryPrice,
        openTime: m.openTime,
        exitPrice: m.exitPrice,
        closeTime: m.closeTime,
      }));
  }, [sessionMarkers, symbolId]);

  // ── Select-bar tap-to-cut (host-owned, BacktestLab parity) ────────────────
  // CustomChart only parks the cut line while dragging on touch (TradingView
  // confirm model). A clean tap must be confirmed here on touch-end or the
  // cut never commits on the mobile APK.
  const selectTapRef = useRef<{ x: number; y: number; t: number; moved: boolean } | null>(null);

  const handleSelectTapStart = useCallback((e: React.TouchEvent) => {
    if (!isSelectBarMode || e.touches.length !== 1) {
      selectTapRef.current = null;
      return;
    }
    const t = e.touches[0];
    selectTapRef.current = { x: t.clientX, y: t.clientY, t: Date.now(), moved: false };
  }, [isSelectBarMode]);

  const handleSelectTapMove = useCallback((e: React.TouchEvent) => {
    const st = selectTapRef.current;
    if (!st) return;
    const t = e.touches[0];
    if (t && Math.hypot(t.clientX - st.x, t.clientY - st.y) > 10) st.moved = true;
  }, []);

  const handleSelectTapEnd = useCallback((e: React.TouchEvent) => {
    if (!isSelectBarMode) {
      selectTapRef.current = null;
      return;
    }
    const st = selectTapRef.current;
    selectTapRef.current = null;
    // Multi-touch (pinch) contaminates the gesture — never cut.
    if (!st || e.touches.length !== 0) return;
    // Drag-and-release only parks the line; long holds are not taps.
    if (st.moved || Date.now() - st.t > 1500) return;
    if (selectBarIndex === null || selectBarIndex === undefined) return;
    handleSelectBarCommit(selectBarIndex);
  }, [isSelectBarMode, selectBarIndex, handleSelectBarCommit]);

  // Chart API + time-scroll tracking (for follow mode).
  const apiRef = useRef<any>(null);
  const [api, setApi] = useState<{ chart: any; series: any }>({ chart: null, series: null });
  const followRef = useRef(true);
  const offsetXRef = useRef(0);
  const setFollowBoth = (v: boolean) => {
    followRef.current = v;
    setFollow(v);
  };

  // --- Drawings ------------------------------------------------------------
  const originKey = `${symbolName}_${timeframe}`;
  const [drawings, setDrawings] = useState<Drawing[]>(() => readLiveDrawings());
  const drawingsRef = useRef(drawings);
  drawingsRef.current = drawings;
  const [activeTool, setActiveTool] = useState<ToolType>('cursor');
  const [pendingTap, setPendingTap] = useState<TapPoint | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);

  // Backtest Lab parity state (live-namespaced keys so backtest prefs don't clash).
  const [magnetMode, setMagnetMode] = useLocalStorage<boolean>('jfx_live_magnet', false);
  // The global "lock everything" toggle is deliberately SESSION-scoped: it
  // used to persist in localStorage, so a lock left on in a previous session
  // silently blocked every drawing tool on the live chart (no aim cursor,
  // taps did nothing) until the user found the padlock. Per-drawing locks
  // still persist with the drawings themselves.
  const [isLocked, setIsLocked] = useState(false);
  useEffect(() => {
    try { localStorage.removeItem('jfx_live_locked'); } catch { /* storage blocked */ }
  }, []);
  const [stickyMode, setStickyMode] = useLocalStorage<boolean>('jfx_live_tool_sticky', false);
  const [currentColor, setCurrentColor] = useLocalStorage<string>('jfx_live_color', '#2962ff');
  const [toolDefaults, setToolDefaults] = useLocalStorage<Record<string, any>>('jfx_live_tool_defaults', {
    trendline: { color: '#2962ff', strokeWidth: 2, strokeStyle: 'solid' },
    ray: { color: '#2962ff', strokeWidth: 2, strokeStyle: 'solid' },
    arrow: { color: '#2962ff', strokeWidth: 2, strokeStyle: 'solid' },
    rect: { color: '#2962ff', strokeWidth: 2, strokeStyle: 'solid' },
    vertical: { color: '#2962ff', strokeWidth: 2, strokeStyle: 'solid' },
    horizontal: { color: '#2962ff', strokeWidth: 2, strokeStyle: 'solid' },
    long: { color: '#10b981', strokeWidth: 2, strokeStyle: 'solid' },
    short: { color: '#ef4444', strokeWidth: 2, strokeStyle: 'solid' },
    fib: { color: '#2962ff', strokeWidth: 2, strokeStyle: 'solid' },
    channel: { color: '#2962ff', strokeWidth: 2, strokeStyle: 'solid' },
    text: { color: '#2962ff', fontSize: 14 },
    measure: { color: '#2962ff', strokeWidth: 2, strokeStyle: 'solid' },
  });
  const [toolbarOrientation, setToolbarOrientation] = useLocalStorage<'horizontal' | 'vertical'>(
    'jfx_live_toolbar_orientation_v2',
    'vertical'
  );
  // Selection edit menu (Backtest Lab parity): which style bottom-sheet is open.
  const [styleDrawer, setStyleDrawer] = useState<'color' | 'width' | 'style' | null>(null);

  // Undo/redo history (in-memory snapshots, same pattern as Backtest Lab).
  const [historyStates, setHistoryStates] = useState<Drawing[][]>([]);
  const [historyPointer, setHistoryPointer] = useState(-1);
  const historyStatesRef = useRef<Drawing[][]>([]);
  const historyPointerRef = useRef(-1);
  historyStatesRef.current = historyStates;
  historyPointerRef.current = historyPointer;

  const symbolPrefix = `${symbolName}_`;
  const visibleDrawings = drawings.filter((d) => {
    const key = d.originKey || originKey;
    if (!key.startsWith(symbolPrefix)) return false;
    if (d.syncAllTimeframes === false) return key === originKey;
    return true;
  });

  const persistOnly = useCallback((next: Drawing[]) => {
    setDrawings(next);
    try {
      localStorage.setItem(LIVE_DRAWINGS_KEY, JSON.stringify(next.slice(-200)));
    } catch {
      /* storage blocked */
    }
  }, []);

  useEffect(() => {
    const hasLogical = drawingsRef.current.some(
      (d) => d.p1?.logical !== undefined || d.p2?.logical !== undefined
    );
    if (!hasLogical) return;
    persistOnly(stripLogicalAnchors(drawingsRef.current));
  }, [timeframe, symbolName, persistOnly]);

  const pushToHistory = useCallback((snapshot: Drawing[]) => {
    const cloned = cloneDrawings(snapshot);
    const nextHistory = [...historyStatesRef.current.slice(0, historyPointerRef.current + 1), cloned];
    const trimmed =
      nextHistory.length > LIVE_HISTORY_LIMIT
        ? nextHistory.slice(nextHistory.length - LIVE_HISTORY_LIMIT)
        : nextHistory;
    const nextPointer = trimmed.length - 1;
    historyStatesRef.current = trimmed;
    historyPointerRef.current = nextPointer;
    setHistoryStates(trimmed);
    setHistoryPointer(nextPointer);
  }, []);

  const applyDrawings = useCallback(
    (next: Drawing[]) => {
      persistOnly(next);
      pushToHistory(next);
      setTick((t) => t + 1);
    },
    [persistOnly, pushToHistory]
  );

  const selectedDrawing = useMemo(
    () => visibleDrawings.find((d) => d.id === selectedId) || null,
    [visibleDrawings, selectedId]
  );
  const currentStrokeWidth =
    (selectedDrawing as any)?.strokeWidth || (toolDefaults as any)[activeTool]?.strokeWidth || 2;
  const currentStrokeStyle =
    (selectedDrawing as any)?.strokeStyle || (toolDefaults as any)[activeTool]?.strokeStyle || 'solid';
  const currentToolbarColor =
    (selectedDrawing as any)?.color || currentColor || (toolDefaults as any)[activeTool]?.color || '#2962ff';

  const toolbarLocked = isLocked || visibleDrawings.some((d) => d.isLocked);

  // Locked drawings are click-through: drop them from selection.
  useEffect(() => {
    if (!selectedId) return;
    if (isLocked) {
      setSelectedId(null);
      return;
    }
    const d = drawingsRef.current.find((x) => x.id === selectedId);
    if (d?.isLocked) setSelectedId(null);
  }, [isLocked, drawings, selectedId]);

  // Measured plot size for the DrawingLayer overlay.
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [plotSize, setPlotSize] = useState({ w: 320, h: 480 });
  useEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const update = () =>
      setPlotSize({
        w: Math.max(200, el.clientWidth - PADDING_RIGHT),
        h: Math.max(200, el.clientHeight),
      });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keep hit-testing glued on live ticks + pan/zoom.
  useEffect(() => {
    setTick((t) => t + 1);
  }, [bars]);

  const isCoarsePointer = useMemo(
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches,
    []
  );

  const [snapIndicator, setSnapIndicator] = useState<{ x: number; y: number } | null>(null);
  const snapHapticOnRef = useRef(false);
  const SNAP_PX = isCoarsePointer ? 24 : 14;

  /** Magnet snap: pixel proximity to closest OHLC level (TradingView / Backtest parity). */
  const snapPoint = useCallback(
    (sx: number, sy: number, time: number, price: number, logical?: number): { point: Point; snapped: boolean; snapY?: number } => {
      if (!magnetMode || bars.length === 0) return { point: { time, price, logical }, snapped: false };
      const { series } = api;
      const idx = Math.max(0, Math.min(bars.length - 1, Math.round(logical ?? 0)));
      const candle = bars[idx];
      if (!candle || !series) return { point: { time, price, logical }, snapped: false };
      const levels = [candle.open, candle.high, candle.low, candle.close].filter((v) => Number.isFinite(v));
      let best = price;
      let bestDist = SNAP_PX;
      let snapY: number | undefined;
      for (const lv of levels) {
        let ly: number | null = null;
        try {
          ly = series.priceToCoordinate(lv);
        } catch {}
        if (ly === null || ly === undefined || !Number.isFinite(ly)) continue;
        const dist = Math.abs(ly - sy);
        if (dist < bestDist) {
          bestDist = dist;
          best = lv;
          snapY = ly;
        }
      }
      const snapped = snapY !== undefined;
      return { point: { time: (candle as any).time ?? time, price: best, logical: idx }, snapped, snapY };
    },
    [magnetMode, bars, api, SNAP_PX]
  );

  const noteAimSnap = useCallback((c: PlacementCursorPoint | null) => {
    if (!c) return;
    if (c.snapped && !snapHapticOnRef.current) {
      snapHapticOnRef.current = true;
      try { haptic.selection(); } catch {}
    }
    if (!c.snapped) snapHapticOnRef.current = false;
  }, []);

  const [mousePos, setMousePos] = useState<{ x: number; y: number } | null>(null);
  const pointerStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const lastDrawCommitRef = useRef<number>(0);

  const coordsAt = useCallback(
    (clientX: number, clientY: number): (TapPoint & { logical?: number }) | null => {
      const el = surfaceRef.current;
      const { chart, series } = api;
      if (!el || !chart || !series) return null;
      const rect = el.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      if (x < 0 || y < 0 || x > rect.width - PADDING_RIGHT || y > rect.height - PADDING_BOTTOM) return null;
      let time: number;
      let price: number;
      let logical: number | undefined;
      try {
        const timeScale = typeof chart.timeScale === 'function' ? chart.timeScale() : chart;
        time = typeof timeScale.coordinateToTime === 'function' ? timeScale.coordinateToTime(x) : chart.coordinateToTime(x);
        logical = typeof timeScale.coordinateToLogical === 'function' ? timeScale.coordinateToLogical(x) : undefined;
        price = series.coordinateToPrice(y);
      } catch {
        return null;
      }
      if (!Number.isFinite(time) || !Number.isFinite(price)) return null;
      return { x, y, time, price, logical };
    },
    [api]
  );

  // ── Placement cursor (TradingView-mobile aim model) ─────────────────────────
  const resolvePlacementCursor = useCallback(
    (x: number, y: number): PlacementCursorPoint | null => {
      const el = surfaceRef.current;
      const { chart, series } = api;
      if (!el || !chart || !series) return null;
      const rect = el.getBoundingClientRect();
      const clientX = rect.left + x;
      const clientY = rect.top + y;
      const c = coordsAt(clientX, clientY);
      if (!c) return null;
      const r = snapPoint(x, y, c.time, c.price, c.logical);
      let cx = x;
      if (r.snapped) {
        try {
          const timeScale = typeof chart.timeScale === 'function' ? chart.timeScale() : chart;
          const idx = Math.round((r.point as any).logical ?? (c.logical as number) ?? 0);
          const bx = typeof timeScale.logicalToCoordinate === 'function' ? timeScale.logicalToCoordinate(idx) : chart.timeToCoordinate(r.point.time);
          if (typeof bx === 'number' && Number.isFinite(bx)) cx = bx;
        } catch {}
      }
      return {
        x: cx,
        y: r.snapped && r.snapY !== undefined ? r.snapY : y,
        time: (r.point as any).time,
        price: (r.point as any).price,
        logical: (r.point as any).logical ?? (c.logical as number) ?? 0,
        snapped: r.snapped,
      };
    },
    [api, coordsAt, snapPoint]
  );

  const {
    cursor: aimCursor, phase: aimPhase, cursorRef: aimCursorRef, phaseRef: aimPhaseRef,
    beginAim, moveAim, endAim, setPhase: setAimPhase, setCursor: setAimCursor, reset: resetAim,
  } = usePlacementCursor(
    resolvePlacementCursor,
    (fingerYPx: number) => computeAimGap(fingerYPx, plotSize.h),
  );

  const activePlacementCursor = useMemo(() => {
    if (activeTool === 'cursor') return null;
    if (aimCursor) return aimCursor;
    if (mousePos) {
      const el = surfaceRef.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const c = coordsAt(mousePos.x + rect.left, mousePos.y + rect.top);
      if (!c) return null;
      const r = snapPoint(mousePos.x, mousePos.y, c.time, c.price, c.logical);
      return {
        x: mousePos.x,
        y: r.snapped && r.snapY !== undefined ? r.snapY : mousePos.y,
        time: r.point.time,
        price: r.point.price,
        logical: r.point.logical ?? c.logical ?? 0,
        snapped: r.snapped,
      };
    }
    return null;
  }, [activeTool, aimCursor, mousePos, coordsAt, snapPoint]);

  const previewDrawing = useMemo(() => {
    if (!pendingTap || activeTool === 'cursor') return null;
    const toolStyle = (toolDefaults as any)[activeTool] || {};
    const cur = activePlacementCursor;
    return {
      id: 'preview',
      type: activeTool,
      p1: { time: pendingTap.time, price: pendingTap.price, logical: (pendingTap as any).logical },
      p2: cur ? { time: cur.time, price: cur.price, logical: cur.logical } : undefined,
      color: toolStyle.color || currentColor || '#2962ff',
      strokeWidth: toolStyle.strokeWidth ?? 2,
      strokeStyle: toolStyle.strokeStyle || 'solid',
    } as Drawing;
  }, [pendingTap, activeTool, toolDefaults, currentColor, activePlacementCursor]);

  const disarm = useCallback(() => {
    setActiveTool('cursor');
    setPendingTap(null);
    setSnapIndicator(null);
    resetAim();
  }, [resetAim]);

  const finishToolAfterDraw = useCallback(() => {
    if (!stickyMode) {
      setActiveTool('cursor');
      resetAim();
    } else {
      setAimPhase('aim-p1');
    }
    setPendingTap(null);
    setSnapIndicator(null);
  }, [stickyMode, resetAim, setAimPhase]);

  const avgBarRange = useCallback(() => {
    if (!bars.length) return 0;
    const recent = bars.slice(Math.max(0, bars.length - 20));
    const avg = recent.reduce((s, c) => s + (c.high - c.low), 0) / Math.max(1, recent.length);
    return Number.isFinite(avg) && avg > 0 ? avg : 0;
  }, [bars]);

  const createDrawing = useCallback(
    (a: TapPoint & { logical?: number }, b: TapPoint & { logical?: number }) => {
      const type = activeTool;
      if (type === 'cursor') return;
      if (isLocked) return;
      const toolStyle = (toolDefaults as any)[type] || {};
      const sa = snapPoint(a.x ?? 0, a.y ?? 0, a.time, a.price, a.logical).point;
      const sb = snapPoint(b.x ?? 0, b.y ?? 0, b.time, b.price, b.logical).point;
      const p1: Point = { time: sa.time, price: sa.price, logical: sa.logical ?? a.logical };
      let p2: Point = { time: sb.time, price: sb.price, logical: sb.logical ?? b.logical };
      // Axis locks (TradingView parity): horizontals span time at one
      // price, verticals span price at one time.
      if (type === 'horizontal') p2 = { time: sb.time, price: sa.price, logical: sb.logical ?? b.logical };
      else if (type === 'vertical') p2 = { time: sa.time, price: sb.price, logical: sa.logical ?? a.logical };
      const drawing: Drawing = {
        id: `live_${Date.now()}`,
        type,
        p1,
        p2,
        color: toolStyle.color || currentColor || '#2962ff',
        strokeWidth: toolStyle.strokeWidth ?? 2,
        strokeStyle: toolStyle.strokeStyle || 'solid',
        originKey,
      } as Drawing;
      if (type === 'long' || type === 'short') {
        const isLong = type === 'long';
        const entryPrice = sa.price;
        const risk = avgBarRange() || Math.abs(entryPrice) * 0.005 || 1;
        (drawing as any).entry = entryPrice;
        (drawing as any).target = isLong ? entryPrice + risk * 2 : entryPrice - risk * 2;
        (drawing as any).stop = isLong ? entryPrice - risk : entryPrice + risk;
      }
      if (type === 'text') {
        (drawing as any).text = (drawing as any).text || 'Text';
        (drawing as any).fontSize = toolStyle.fontSize || 14;
      }
      const next = [...drawingsRef.current, drawing];
      applyDrawings(next);
      setSelectedId(drawing.id);
      finishToolAfterDraw();
    },
    [activeTool, isLocked, toolDefaults, currentColor, originKey, snapPoint, avgBarRange, applyDrawings, finishToolAfterDraw]
  );

  /** Single-tap tools (Backtest parity): horizontal / vertical / text place immediately. */
  const createSingleTapDrawing = useCallback(
    (c: TapPoint & { logical?: number }) => {
      const type = activeTool;
      if (type !== 'horizontal' && type !== 'vertical' && type !== 'text') return false;
      createDrawing(c, c);
      return true;
    },
    [activeTool, createDrawing]
  );

  // Mobile touch handlers with TV aim model
  const handleTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (activeTool === 'cursor' || isLocked) return;
      if (e.touches.length === 2) {
        disarm();
        try { haptic.selection(); } catch {}
        return;
      }
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      const el = surfaceRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const x = touch.clientX - rect.left;
      const y = touch.clientY - rect.top;
      snapHapticOnRef.current = false;
      const ac = beginAim(touch.identifier, x, y);
      if (ac) {
        setMousePos({ x: ac.x, y: ac.y });
        setSnapIndicator(ac.snapped ? { x: ac.x, y: ac.y } : null);
        noteAimSnap(ac);
      }
    },
    [activeTool, isLocked, disarm, beginAim, noteAimSnap]
  );

  const handleTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (activeTool === 'cursor' || isLocked) return;
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      const el = surfaceRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const x = touch.clientX - rect.left;
      const y = touch.clientY - rect.top;
      const mc = moveAim(touch.identifier, x, y);
      if (mc) {
        setMousePos({ x: mc.x, y: mc.y });
        setSnapIndicator(mc.snapped ? { x: mc.x, y: mc.y } : null);
        noteAimSnap(mc);
      }
    },
    [activeTool, isLocked, moveAim, noteAimSnap]
  );

  const handleTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      if (activeTool === 'cursor' || isLocked) return;
      const lift = e.changedTouches[0];
      const el = surfaceRef.current;
      if (!lift || !el) return;
      const rect = el.getBoundingClientRect();
      const x = lift.clientX - rect.left;
      const y = lift.clientY - rect.top;
      const kind = endAim(lift.identifier, x, y);

      // Only commit if this was a tap (not a drag-aim) and all fingers lifted
      if (kind && e.touches.length === 0) {
        let cur = aimCursorRef.current;
        if (!cur) {
          // The aim cursor could not be resolved on touch-down (chart API not
          // ready yet, or the press landed outside the plot area). Resolve
          // once more at the lift position — same thumb-gap offset — so the
          // tap still places a point instead of dying silently.
          const gap = computeAimGap(y, plotSize.h);
          const fallback = resolvePlacementCursor(x, Math.max(y - gap, 12));
          if (fallback) {
            aimCursorRef.current = fallback;
            setAimCursor(fallback);
            cur = fallback;
          }
        }
        if (!cur) return;
        try { haptic.selection(); } catch {}

        const pt: TapPoint & { logical?: number } = {
          x: cur.x,
          y: cur.y,
          time: cur.time,
          price: cur.price,
          logical: cur.logical,
        };

        if (createSingleTapDrawing(pt)) {
          setSnapIndicator(null);
          finishToolAfterDraw();
          return;
        }

        if (!pendingTap) {
          setPendingTap(pt);
          setAimPhase('aim-p2');
        } else {
          createDrawing(pendingTap, pt);
          setSnapIndicator(null);
          finishToolAfterDraw();
        }
      }
    },
    [activeTool, isLocked, endAim, aimCursorRef, setAimCursor, resolvePlacementCursor, plotSize.h, createSingleTapDrawing, pendingTap, createDrawing, finishToolAfterDraw, setAimPhase]
  );

  // Desktop mouse handlers
  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (activeTool === 'cursor' || isLocked) return;
      const el = surfaceRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      setMousePos({ x, y });
      pointerStartRef.current = { x: e.clientX, y: e.clientY, time: Date.now() };
    },
    [activeTool, isLocked]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (activeTool === 'cursor') return;
      const el = surfaceRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      setMousePos({ x, y });
      const c = coordsAt(e.clientX, e.clientY);
      if (c) {
        const r = snapPoint(x, y, c.time, c.price, c.logical);
        setSnapIndicator(r.snapped && r.snapY !== undefined ? { x, y: r.snapY } : null);
        if (r.snapped) {
          try { haptic.selection(); } catch {}
        }
      }
    },
    [activeTool, coordsAt, snapPoint]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (activeTool === 'cursor' || isLocked) return;
      const currentCoords = coordsAt(e.clientX, e.clientY);
      if (!currentCoords) return;

      try { haptic.selection(); } catch {}

      if (createSingleTapDrawing(currentCoords)) {
        setSnapIndicator(null);
        finishToolAfterDraw();
        return;
      }

      if (!pendingTap) {
        setPendingTap(currentCoords);
      } else {
        createDrawing(pendingTap, currentCoords);
        setSnapIndicator(null);
        finishToolAfterDraw();
      }
    },
    [activeTool, isLocked, coordsAt, createSingleTapDrawing, pendingTap, createDrawing, finishToolAfterDraw]
  );

  const deleteSelected = useCallback(() => {
    if (!selectedId) return;
    const next = drawingsRef.current.filter((d) => d.id !== selectedId);
    applyDrawings(next);
    setSelectedId(null);
  }, [selectedId, applyDrawings]);

  const clearDrawings = useCallback(() => {
    const ids = new Set(visibleDrawings.map((d) => d.id));
    if (!ids.size) return;
    const next = drawingsRef.current.filter((d) => !ids.has(d.id));
    applyDrawings(next);
    setSelectedId(null);
  }, [visibleDrawings, applyDrawings]);

  const handleUndo = useCallback(() => {
    if (historyPointerRef.current > 0) {
      const nextStep = historyPointerRef.current - 1;
      historyPointerRef.current = nextStep;
      setHistoryPointer(nextStep);
      persistOnly(cloneDrawings(historyStatesRef.current[nextStep]));
      setTick((t) => t + 1);
    } else if (historyPointerRef.current === 0) {
      historyPointerRef.current = -1;
      setHistoryPointer(-1);
      persistOnly([]);
      setSelectedId(null);
      setTick((t) => t + 1);
    }
  }, [persistOnly]);

  const handleRedo = useCallback(() => {
    if (historyPointerRef.current < historyStatesRef.current.length - 1) {
      const nextStep = historyPointerRef.current + 1;
      historyPointerRef.current = nextStep;
      setHistoryPointer(nextStep);
      persistOnly(cloneDrawings(historyStatesRef.current[nextStep]));
      setTick((t) => t + 1);
    }
  }, [persistOnly]);

  const updateDrawingProperty = useCallback(
    (id: string, updates: Partial<Drawing>) => {
      let drawingType: string | undefined;
      const next = drawingsRef.current.map((d) => {
        if (d.id === id) {
          drawingType = d.type;
          return { ...d, ...updates };
        }
        return d;
      });
      applyDrawings(next);
      if (drawingType && ((updates as any).color || (updates as any).strokeWidth || (updates as any).strokeStyle)) {
        setToolDefaults((prev: any) => ({
          ...prev,
          [drawingType as string]: {
            ...(prev?.[drawingType as string] || {}),
            ...(updates as any).color !== undefined ? { color: (updates as any).color } : {},
            ...(updates as any).strokeWidth !== undefined ? { strokeWidth: (updates as any).strokeWidth } : {},
            ...(updates as any).strokeStyle !== undefined ? { strokeStyle: (updates as any).strokeStyle } : {},
          },
        }));
      }
      if ((updates as any).color) setCurrentColor((updates as any).color);
    },
    [applyDrawings, setToolDefaults, setCurrentColor]
  );

  const handleToolbarColorChange = useCallback(
    (color: string) => {
      if (selectedId) {
        updateDrawingProperty(selectedId, { color } as Partial<Drawing>);
        return;
      }
      setCurrentColor(color);
      if (activeTool !== 'cursor') {
        setToolDefaults((prev: any) => ({
          ...prev,
          [activeTool]: { ...(prev?.[activeTool] || {}), color },
        }));
      }
    },
    [selectedId, updateDrawingProperty, setCurrentColor, setToolDefaults, activeTool]
  );

  const handleToolbarStrokeWidthChange = useCallback(
    (strokeWidth: number) => {
      if (selectedId) {
        updateDrawingProperty(selectedId, { strokeWidth } as Partial<Drawing>);
        return;
      }
      if (activeTool === 'cursor') return;
      setToolDefaults((prev: any) => ({
        ...prev,
        [activeTool]: { ...(prev?.[activeTool] || {}), strokeWidth },
      }));
    },
    [selectedId, updateDrawingProperty, setToolDefaults, activeTool]
  );

  const handleToolbarStrokeStyleChange = useCallback(
    (strokeStyle: 'solid' | 'dashed' | 'dotted') => {
      if (selectedId) {
        updateDrawingProperty(selectedId, { strokeStyle } as Partial<Drawing>);
        return;
      }
      if (activeTool === 'cursor') return;
      setToolDefaults((prev: any) => ({
        ...prev,
        [activeTool]: { ...(prev?.[activeTool] || {}), strokeStyle },
      }));
    },
    [selectedId, updateDrawingProperty, setToolDefaults, activeTool]
  );

  // Batch style edit for the style drawers: applies to the selection with a
  // SINGLE history entry (Backtest Lab parity). Mirrors toolDefaults fan-out.
  const applyStyleToSelection = useCallback(
    (updates: { color?: string; strokeWidth?: number; strokeStyle?: LineStyleKey }) => {
      if (!selectedId) return;
      const target = drawingsRef.current.find((d) => d.id === selectedId);
      if (!target) return;
      const next = drawingsRef.current.map((d) => (d.id === selectedId ? { ...d, ...updates } : d));
      applyDrawings(next);
      if (updates.color || updates.strokeWidth || updates.strokeStyle) {
        setToolDefaults((prev: any) => ({
          ...prev,
          [target.type]: { ...(prev?.[target.type] || {}), ...updates },
        }));
      }
      if (typeof updates.color === 'string') setCurrentColor(updates.color);
    },
    [selectedId, applyDrawings, setToolDefaults, setCurrentColor]
  );

  const duplicateSelected = useCallback(() => {
    if (!selectedId) return;
    const src = drawingsRef.current.find((d) => d.id === selectedId);
    if (!src) return;
    const copy: Drawing = {
      ...cloneDrawing(src),
      id: `live_${Date.now()}`,
      isLocked: false,
    };
    const next = [...drawingsRef.current, copy];
    applyDrawings(next);
    setSelectedId(copy.id);
  }, [selectedId, applyDrawings]);

  // Double-tap a drawing selects it (Backtest Lab parity; touch double-tap
  // detector in DrawingLayer forwards here since dblclick is unreliable).
  const handleDoubleClickDrawing = useCallback((_e: React.MouseEvent, drawing: Drawing) => {
    if (drawing.isLocked || isLocked) return;
    setSelectedId(drawing.id);
  }, [isLocked]);

  // Close the style drawer when the selection becomes invalid / locked.
  useEffect(() => {
    if (!styleDrawer) return;
    if (isLocked || !selectedId) {
      setStyleDrawer(null);
      return;
    }
    const d = drawingsRef.current.find((x) => x.id === selectedId);
    if (!d || d.isLocked) setStyleDrawer(null);
  }, [isLocked, drawings, selectedId, styleDrawer]);

  const toggleMagnetModeCb = useCallback(() => setMagnetMode((v: boolean) => !v), [setMagnetMode]);
  const toggleLockedCb = useCallback(() => {
    if (isLocked) {
      const next = drawingsRef.current.map((d) => (d.isLocked ? { ...d, isLocked: false } : d));
      persistOnly(next);
      pushToHistory(next);
      setSelectedId(null);
      setIsLocked(false);
      try { haptic.success(); } catch {}
    } else if (drawingsRef.current.some((d) => d.isLocked)) {
      const next = drawingsRef.current.map((d) => (d.isLocked ? { ...d, isLocked: false } : d));
      persistOnly(next);
      pushToHistory(next);
      setSelectedId(null);
    } else {
      setSelectedId(null);
      setIsLocked(true);
      // Locking must not leave a half-armed tool behind: while the lock is
      // on, no drawing can be created, so an armed tool would silently do
      // nothing (this state is persisted, so it used to survive app restarts
      // and kill drawing until the user found the padlock).
      setActiveTool('cursor');
      setPendingTap(null);
      resetAim();
      try { haptic.notification('warning'); } catch {}
    }
  }, [isLocked, persistOnly, pushToHistory, setIsLocked, resetAim]);
  const toggleToolbarOrientationCb = useCallback(
    () => setToolbarOrientation((prev) => (prev === 'horizontal' ? 'vertical' : 'horizontal')),
    [setToolbarOrientation]
  );

  const handleSelectDrawing = useCallback(
    (id: string, additive?: boolean) => {
      if (!id) {
        setSelectedId(null);
        return;
      }
      if (isLocked) return;
      const d = drawingsRef.current.find((x) => x.id === id);
      if (d?.isLocked) return;
      if (additive) {
        setSelectedId((prev) => (prev === id ? null : id));
      } else {
        setSelectedId(id);
      }
    },
    [isLocked]
  );

  // Clicking / tapping anywhere on empty canvas deselects active drawing (Backtest Lab parity)
  const handleCanvasInteraction = useCallback(
    (e: React.PointerEvent | React.MouseEvent | React.TouchEvent) => {
      if (activeTool !== 'cursor') return;
      const target = e.target as Element | null;
      const startedOnDrawing = target?.closest?.('[data-drawing-hit]');
      const startedOnToolbar = target?.closest?.('[role="toolbar"], [data-drawing-toolbar]');
      const startedOnControl = target?.closest?.('button, input, select, textarea, [role="button"], [data-sheet]');
      if (startedOnDrawing || startedOnToolbar || startedOnControl) return;
      if (selectedId) {
        setSelectedId(null);
        setStyleDrawer(null);
      }
    },
    [activeTool, selectedId]
  );

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedId(null);
        setStyleDrawer(null);
        if (activeTool !== 'cursor') {
          setActiveTool('cursor');
          setPendingTap(null);
          resetAim();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTool, resetAim]);

  // Endpoint / body dragging (mouse + touch via synthesized events).
  const handleMouseDownHandle = useCallback(
    (e: React.MouseEvent, id: string, handle: 'p1' | 'p2' | 'move' | 'target' | 'stop' | 'entry') => {
      if (isLocked) return;
      // Creation wins over dragging: while a tool is armed, presses fall
      // through to the chart so the NEW drawing starts (Backtest parity).
      if (activeTool !== 'cursor') return;
      const d = drawingsRef.current.find((x) => x.id === id);
      const c = coordsAt(e.clientX, e.clientY);
      if (!d || !c) return;
      if (d.isLocked) return;
      setSelectedId(id);
      const st: DragState = {
        id,
        handle,
        startTime: c.time,
        startPrice: c.price,
        p1: { ...d.p1 },
        p2: d.p2 ? { ...d.p2 } : undefined,
        initialEntry: (d as any).entry,
        initialTarget: (d as any).target,
        initialStop: (d as any).stop,
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
      };
      dragRef.current = st;
      setDrag(st);
    },
    [coordsAt, isLocked, activeTool]
  );

  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      const st = dragRef.current;
      if (!st) return;
      const el = surfaceRef.current;
      const { chart, series } = api;
      if (!el || !chart || !series) return;
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (x < 0 || y < 0 || x > rect.width - PADDING_RIGHT || y > rect.height - PADDING_BOTTOM) return;
      let time: number;
      let price: number;
      try {
        const timeScale = typeof chart.timeScale === 'function' ? chart.timeScale() : chart;
        time = typeof timeScale.coordinateToTime === 'function' ? timeScale.coordinateToTime(x) : chart.coordinateToTime(x);
        price = series.coordinateToPrice(y);
      } catch {
        return;
      }
      if (!Number.isFinite(time) || !Number.isFinite(price)) return;
      if (!st.moved && Math.hypot(e.clientX - st.startX, e.clientY - st.startY) < 4) return;
      st.moved = true;
      if (magnetMode) {
        const sn = snapPoint(x, y, time, price).point;
        time = sn.time;
        price = sn.price;
      }
      const dTime = time - st.startTime;
      const dPrice = price - st.startPrice;
      const next = drawingsRef.current.map((d) => {
        if (d.id !== st.id) return d;
        const out = { ...d } as any;
        if (st.handle === 'move') {
          const lockTime = d.type === 'horizontal';
          const lockPrice = d.type === 'vertical';
          out.p1 = {
            time: lockTime ? st.p1.time : st.p1.time + dTime,
            price: lockPrice ? st.p1.price : st.p1.price + dPrice,
          };
          if (st.p2) {
            out.p2 = {
              time: lockTime ? st.p2.time : st.p2.time + dTime,
              price: lockPrice ? st.p2.price : st.p2.price + dPrice,
            };
          }
          if (d.type === 'long' || d.type === 'short') {
            if (typeof st.initialEntry === 'number') out.entry = st.initialEntry + dPrice;
            if (typeof st.initialTarget === 'number') out.target = st.initialTarget + dPrice;
            if (typeof st.initialStop === 'number') out.stop = st.initialStop + dPrice;
          }
        } else if (st.handle === 'p1') {
          if (d.type === 'horizontal') out.p1 = { ...st.p1, price };
          else if (d.type === 'vertical') out.p1 = { time, price: st.p1.price };
          else out.p1 = { time, price };
          if ((d.type === 'long' || d.type === 'short') && typeof st.initialEntry === 'number') {
            out.entry = price;
          }
        } else if (st.handle === 'target') {
          out.target = price;
        } else if (st.handle === 'stop') {
          out.stop = price;
        } else if (st.handle === 'entry') {
          out.entry = price;
        } else {
          if (d.type === 'horizontal') out.p2 = st.p2 ? { ...st.p2, price } : { time, price };
          else out.p2 = { time, price };
        }
        return out;
      });
      persistOnly(next);
      setTick((t) => t + 1);
    };
    const onUp = () => {
      // Only snapshot undo history when the drawing actually moved — a plain
      // tap on a selected drawing leaves history untouched (Backtest parity).
      if (dragRef.current?.moved) {
        pushToHistory(drawingsRef.current);
      }
      dragRef.current = null;
      setDrag(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag !== null, api, magnetMode, snapPoint, persistOnly, pushToHistory]);

  // Preserve the visible time window across timeframe switches.
  const pendingRange = useRef<{ from: number; to: number } | null>(null);
  const prevTimeframe = useRef(timeframe);
  useEffect(() => {
    if (prevTimeframe.current !== timeframe) {
      prevTimeframe.current = timeframe;
      try {
        const ts = typeof apiRef.current?.timeScale === 'function' ? apiRef.current.timeScale() : apiRef.current;
        pendingRange.current = ts?.getVisibleRange?.() ?? null;
      } catch {
        pendingRange.current = null;
      }
    }
  }, [timeframe]);
  useEffect(() => {
    if (!isLoading && bars.length > 0 && pendingRange.current) {
      try {
        const ts = typeof apiRef.current?.timeScale === 'function' ? apiRef.current.timeScale() : apiRef.current;
        ts?.setVisibleRange?.(pendingRange.current);
      } catch {
        /* new series too short — keep default view */
      }
      pendingRange.current = null;
    }
  }, [isLoading, bars]);

  // Follow mode: while ON and the user drifted back in time, pin back to
  // the live edge as new bars arrive. Never touches the view otherwise,
  // so manual price zoom is preserved.
  useEffect(() => {
    if (followRef.current && bars.length > 0 && offsetXRef.current < -20) {
      try {
        const ts = typeof apiRef.current?.timeScale === 'function' ? apiRef.current.timeScale() : apiRef.current;
        ts?.scrollToRealtime?.();
      } catch {
        /* chart not ready */
      }
    }
  }, [bars]);

  const goLive = () => {
    try {
      haptic.selection();
    } catch {}
    setFollowBoth(true);
    try {
      const ts = typeof apiRef.current?.timeScale === 'function' ? apiRef.current.timeScale() : apiRef.current;
      ts?.scrollToRealtime?.();
    } catch {
      /* chart not ready */
    }
  };

  const tap = (fn: () => void) => () => {
    try {
      haptic.selection();
    } catch {}
    fn();
  };

  const toolLabel = TOOL_LABELS[activeTool] ?? activeTool;

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#000000] safe-area-inset-top">
      {/* Top bar: Backtest Lab matching styling & layout */}
      <div className="h-12 sm:h-16 shrink-0 border-b flex items-center justify-between px-2.5 sm:px-6 z-50 relative shadow-sm gap-2 sm:gap-4 overflow-visible border-[#1f1f1f] bg-[#0a0a0a]/95 backdrop-blur-sm text-zinc-200">
        {/* Left Section: Symbol Name fully displayed without dots/truncation */}
        <div className="flex items-center gap-2 shrink-0 min-w-0">
          <span className="text-[14px] sm:text-[15px] font-black tracking-tight text-white whitespace-nowrap">
            {symbolName}
          </span>
          <span
            title={isStale ? 'No ticks recently — delayed' : 'Live ticks'}
            className={`w-2 h-2 rounded-full shrink-0 ${isStale ? 'bg-amber-400' : 'bg-emerald-400 animate-pulse'}`}
          />
        </div>

        {/* Center: Flex spacer (no progress scrubber needed) */}
        <div className="flex-1" />

        {/* Right Section: Back button, Quick Trade toggle, Timeframe, Watchlist (Backtest Lab parity) */}
        <div className="flex items-center gap-1 sm:gap-1.5 justify-end shrink-0 min-w-0">
          {/* Back button (positioned on the right just like Backtest Lab) */}
          <button
            type="button"
            onClick={() => {
              try {
                haptic.selection();
              } catch {}
              onClose();
            }}
            title="Back to quotes"
            aria-label="Back to quotes"
            className="p-1.5 rounded-lg transition-all shrink-0 text-zinc-400 hover:text-white hover:bg-white/10 active:scale-95"
          >
            <ArrowLeftToLine size={16} />
          </button>

          {/* Follow (target): orange while pinning to live */}
          <button
            type="button"
            onClick={() => (follow ? setFollowBoth(false) : goLive())}
            title={follow ? 'Following live (tap to lock view)' : 'View locked (tap to follow live)'}
            aria-label={follow ? 'Stop following live' : 'Follow live'}
            className={`p-1.5 rounded-lg transition-all shrink-0 active:scale-95 ${
              follow
                ? 'bg-[#FF4F01]/15 text-[#FF4F01]'
                : 'text-zinc-400 hover:text-white hover:bg-white/10'
            }`}
          >
            <LocateFixed size={16} />
          </button>

          {/* TradingView Bar Replay button — same flask glyph as the History
              tab's Replay Trade (TradeChartView/TradeReplayOverlay parity) */}
          <button
            type="button"
            onClick={handleToggleReplay}
            title={isReplayActive ? 'Exit Replay (Live)' : 'Bar Replay (Backtest)'}
            aria-label={isReplayActive ? 'Exit Replay' : 'Bar Replay'}
            className={`p-1.5 rounded-lg transition-all shrink-0 active:scale-95 ${
              isReplayActive
                ? 'bg-[#FF4F01] text-white shadow-[0_2px_8px_rgba(255,79,1,0.4)]'
                : 'text-zinc-400 hover:text-white hover:bg-white/10'
            }`}
          >
            <FlaskConical size={16} />
          </button>

          {/* Quick Trade toggle (buy, sell, lot size): minimal, no orange, no border lines */}
          <button
            type="button"
            onClick={tap(() => setQuickTradeVisible((v) => !v))}
            aria-label={quickTradeVisible ? 'Hide quick trade' : 'Show quick trade'}
            title={quickTradeVisible ? 'Quick trade active (tap to hide)' : 'Quick trade hidden (tap to show)'}
            className={`p-1.5 rounded-lg transition-all shrink-0 active:scale-95 ${
              quickTradeVisible
                ? 'bg-white/15 text-white'
                : 'text-zinc-400 hover:text-white hover:bg-white/10'
            }`}
          >
            <ArrowUpDown size={16} />
          </button>

          <div className="w-px h-5 shrink-0 bg-zinc-800" />

          {/* Timeframe selector pill (left of watchlist, exactly like Backtest Lab) */}
          <div className="relative group/tf shrink-0">
            <button
              type="button"
              onClick={tap(() => {
                setQuoteOpen(false);
                setTfOpen((v) => !v);
              })}
              aria-haspopup="menu"
              aria-expanded={tfOpen}
              className="flex items-center gap-1 px-1.5 py-1 rounded-lg text-[10px] sm:text-xs font-bold transition-all text-zinc-300 hover:text-white hover:bg-white/5 active:scale-95"
            >
              <span>{timeframe}</span>
              <ChevronDown size={11} className="text-zinc-400" />
            </button>
            {tfOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setTfOpen(false)} aria-hidden />
                <div
                  role="menu"
                  aria-label="Switch timeframe"
                  className="absolute top-full left-1/2 -translate-x-1/2 mt-2 w-16 rounded-2xl border shadow-2xl p-1.5 z-[100] backdrop-blur-xl animate-sheet-fade origin-top bg-black/85 border-white/10"
                >
                  {TIMEFRAMES.map((tf) => (
                    <button
                      key={tf}
                      type="button"
                      role="menuitem"
                      onClick={tap(() => {
                        setTfOpen(false);
                        if (tf !== timeframe) setTimeframe(tf);
                      })}
                      className={`w-full flex items-center justify-center gap-1 px-1 py-2 rounded-xl transition-colors ${
                        tf === timeframe ? 'bg-[#FF4F01] text-white' : 'text-zinc-400 hover:bg-white/5 hover:text-white'
                      }`}
                    >
                      <span className="text-[11px] font-bold">{tf}</span>
                      {timeframe === tf && <Check size={12} className="text-white shrink-0" />}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          {/* Watchlist Drawer Toggle Button (List icon matching Backtest Lab) */}
          <button
            type="button"
            onClick={tap(() => {
              setTfOpen(false);
              setQuoteOpen(!quoteOpen);
            })}
            aria-haspopup="dialog"
            aria-expanded={quoteOpen}
            aria-label="Toggle watchlist drawer"
            title="Toggle Watchlist Drawer"
            className={`p-1.5 rounded-lg shrink-0 transition-colors touch-manipulation active:scale-95 ${
              quoteOpen
                ? 'bg-[#FF4F01] text-white'
                : 'hover:bg-zinc-900 text-zinc-400'
            }`}
          >
            <List size={18} />
          </button>
        </div>
      </div>

      {/* Chart surface */}
      <div
        ref={surfaceRef}
        className="flex-1 min-h-0 relative"
        onPointerDown={handleCanvasInteraction}
        onTouchStart={(e) => { handleCanvasInteraction(e); handleSelectTapStart(e); }}
        onTouchMove={handleSelectTapMove}
        onTouchEnd={handleSelectTapEnd}
        onMouseDown={handleCanvasInteraction}
      >
        {bars.length > 0 && (
          <>
            <DrawingToolbarV2
              activeTool={activeTool}
              setActiveTool={(t) => {
                if (t === 'cursor') setSelectedId(null);
                setActiveTool(t);
                setPendingTap(null);
              }}
              clearDrawings={clearDrawings}
              magnetMode={magnetMode}
              toggleMagnetMode={toggleMagnetModeCb}
              isLocked={toolbarLocked}
              toggleLocked={toggleLockedCb}
              orientation={toolbarOrientation}
              toggleOrientation={toggleToolbarOrientationCb}
              isDarkMode
              onUndo={handleUndo}
              onRedo={handleRedo}
              canUndo={historyPointer > 0}
              canRedo={historyPointer < historyStates.length - 1}
              currentColor={currentToolbarColor}
              setCurrentColor={handleToolbarColorChange}
              currentStrokeWidth={currentStrokeWidth}
              currentStrokeStyle={currentStrokeStyle}
              setStrokeWidth={handleToolbarStrokeWidthChange}
              setStrokeStyle={handleToolbarStrokeStyleChange}
              selectedDrawingId={selectedId}
              selectedIds={selectedId ? [selectedId] : []}
              onDeleteSelected={deleteSelected}
              drawingsCount={visibleDrawings.length}
              stickyMode={stickyMode}
              toggleStickyMode={() => setStickyMode((v: boolean) => !v)}
            />
            {/* Armed-tool chip (Backtest Lab parity) */}
            {activeTool !== 'cursor' && (
              <div
                className={`absolute top-2 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 pl-3 pr-1.5 py-1 rounded-full text-white shadow-lg shadow-black/40 max-w-[calc(100%-120px)] ${
                  isLocked ? 'bg-amber-500/95' : 'bg-[#2962ff]'
                }`}
              >
                <span className="text-[11px] font-bold whitespace-nowrap overflow-hidden text-ellipsis">
                  {isLocked ? (
                    <>Locked — tap the padlock to draw</>
                  ) : (
                    <>
                      {toolLabel} —{' '}
                      {activeTool === 'horizontal' || activeTool === 'vertical' || activeTool === 'text'
                        ? 'drag to aim · tap to place'
                        : pendingTap
                          ? 'drag to aim · tap point 2/2'
                          : 'drag to aim · tap point 1/2'}
                    </>
                  )}
                </span>
                <button
                  type="button"
                  onClick={tap(disarm)}
                  aria-label="Cancel drawing tool"
                  className="w-7 h-7 grid place-items-center rounded-full bg-white/20 hover:bg-white/30 active:scale-95 touch-manipulation shrink-0"
                >
                  <X size={13} strokeWidth={2.5} />
                </button>
              </div>
            )}
            {/* Selection quick-actions edit menu (Backtest Lab parity) */}
            {selectedDrawing && activeTool === 'cursor' && !styleDrawer && (
              <div
                data-drawing-toolbar
                onMouseDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                className="absolute top-2 left-1/2 -translate-x-1/2 z-40 flex items-center gap-0.5 p-1 rounded-2xl border shadow-xl backdrop-blur-xl overflow-x-auto no-scrollbar bg-black/85 border-white/10"
              >
                <button
                  type="button"
                  onClick={tap(() => setStyleDrawer('color'))}
                  title="Line color"
                  aria-label="Line color"
                  className="min-w-[44px] min-h-[44px] px-2 shrink-0 flex flex-col items-center justify-center gap-0.5 rounded-xl active:scale-95 touch-manipulation text-zinc-300 hover:bg-white/10"
                >
                  <Palette size={16} />
                  <span className="text-[8px] font-bold leading-none">Color</span>
                </button>
                {selectedDrawing.type !== 'text' && (
                  <button
                    type="button"
                    onClick={tap(() => setStyleDrawer('width'))}
                    title="Line width"
                    aria-label="Line width"
                    className="min-w-[44px] min-h-[44px] px-2 shrink-0 flex flex-col items-center justify-center gap-0.5 rounded-xl active:scale-95 touch-manipulation text-zinc-300 hover:bg-white/10"
                  >
                    <Minus
                      size={16}
                      strokeWidth={Math.min(4, Math.max(1.5, (selectedDrawing as any).strokeWidth || 1))}
                    />
                    <span className="text-[8px] font-bold leading-none">Width</span>
                  </button>
                )}
                {selectedDrawing.type !== 'text' && (
                  <button
                    type="button"
                    onClick={tap(() => setStyleDrawer('style'))}
                    title="Line style"
                    aria-label="Line style"
                    className="min-w-[44px] min-h-[44px] px-2 shrink-0 flex flex-col items-center justify-center gap-0.5 rounded-xl active:scale-95 touch-manipulation text-zinc-300 hover:bg-white/10"
                  >
                    <span
                      className={`w-4 border-t-[3px] border-current ${
                        (selectedDrawing as any).strokeStyle === 'dashed'
                          ? 'border-dashed'
                          : (selectedDrawing as any).strokeStyle === 'dotted'
                            ? 'border-dotted'
                            : 'border-solid'
                      }`}
                    />
                    <span className="text-[8px] font-bold leading-none">Line</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={tap(() =>
                    updateDrawingProperty(selectedDrawing.id, {
                      isLocked: !selectedDrawing.isLocked,
                    } as Partial<Drawing>)
                  )}
                  title={selectedDrawing.isLocked ? 'Unlock' : 'Lock'}
                  aria-label={selectedDrawing.isLocked ? 'Unlock' : 'Lock'}
                  className="min-w-[44px] min-h-[44px] px-2 shrink-0 flex flex-col items-center justify-center gap-0.5 rounded-xl active:scale-95 touch-manipulation text-zinc-300 hover:bg-white/10"
                >
                  {selectedDrawing.isLocked ? <Lock size={16} /> : <Unlock size={16} />}
                  <span className="text-[8px] font-bold leading-none">
                    {selectedDrawing.isLocked ? 'Locked' : 'Lock'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={tap(duplicateSelected)}
                  title="Duplicate"
                  aria-label="Duplicate drawing"
                  className="min-w-[44px] min-h-[44px] px-2 shrink-0 flex flex-col items-center justify-center gap-0.5 rounded-xl active:scale-95 touch-manipulation text-zinc-300 hover:bg-white/10"
                >
                  <Copy size={16} />
                  <span className="text-[8px] font-bold leading-none">Copy</span>
                </button>
                <button
                  type="button"
                  onClick={tap(() => {
                    deleteSelected();
                    setStyleDrawer(null);
                  })}
                  title="Delete"
                  aria-label="Delete drawing"
                  className="min-w-[44px] min-h-[44px] px-2 shrink-0 flex flex-col items-center justify-center gap-0.5 rounded-xl text-rose-500 hover:bg-rose-500/10 active:scale-95 touch-manipulation"
                >
                  <Trash2 size={16} />
                  <span className="text-[8px] font-bold leading-none">Delete</span>
                </button>
                <button
                  type="button"
                  onClick={tap(() => {
                    setSelectedId(null);
                    setStyleDrawer(null);
                  })}
                  title="Deselect"
                  aria-label="Deselect drawing"
                  className="min-w-[40px] min-h-[44px] px-1 shrink-0 flex flex-col items-center justify-center gap-0.5 rounded-xl active:scale-95 touch-manipulation text-zinc-500 hover:bg-white/10"
                >
                  <X size={16} />
                  <span className="text-[8px] font-bold leading-none">Close</span>
                </button>
              </div>
            )}
          </>
        )}
        {displayBars.length > 0 && (
          <CustomChart
            data={displayBars}
            trades={liveTradeMarkers as any}
            drawings={visibleDrawings}
            isDarkMode
            showGrid
            disablePan={activeTool !== 'cursor'}
            tradingView
            showScrollToRealtime={!isReplayActive}
            symbol={symbolName}
            timeframe={timeframe}
            isSelectBarMode={isSelectBarMode}
            selectBarIndex={selectBarIndex}
            onSelectBar={handleSelectBarCommit}
            onSelectBarMove={(idx) => setSelectBarIndex(idx)}
            selectedIds={selectedId ? [selectedId] : []}
            selectedDrawingId={selectedId}
            hoveredDrawingId={hoveredId}
            previewDrawing={previewDrawing}
            previewMouse={mousePos}
            snapIndicator={snapIndicator}
            placementCursor={activePlacementCursor}
            onCoordinatesChange={(chart, series) => {
              apiRef.current = chart;
              setApi((prev) => (prev.chart === chart ? prev : { chart, series }));
            }}
            onViewStateChange={(vs) => {
              if (vs && typeof vs.offsetX === 'number') {
                offsetXRef.current = vs.offsetX;
                // User dragged back in time: tap-to-lock, like replay.
                if (vs.offsetX < -20 && followRef.current) setFollowBoth(false);
                if (
                  typeof vs.scaleX === 'number' &&
                  vs.scaleX > 0 &&
                  plotSize.w > 0 &&
                  displayBars.length > 0
                ) {
                  const chartWidth = plotSize.w - PADDING_RIGHT;
                  const leftmost = (displayBars.length - 1) - (chartWidth - vs.offsetX) / vs.scaleX;
                  if (leftmost <= 2) void loadOlderAnchored();
                }
              }
              setTick((t) => t + 1);
            }}
          >
            <DrawingLayer
              drawings={visibleDrawings}
              currentDrawing={null}
              selectedDrawingId={selectedId}
              selectedIds={selectedId ? [selectedId] : []}
              mousePos={null}
              chart={null}
              series={null}
              containerWidth={plotSize.w}
              containerHeight={plotSize.h}
              activeTool={activeTool}
              hoveredDrawingId={hoveredId}
              isSelectBarMode={isSelectBarMode}
              onMouseDownHandle={handleMouseDownHandle}
              onSelectDrawing={handleSelectDrawing}
              onHoverDrawing={setHoveredId}
              onDoubleClickDrawing={handleDoubleClickDrawing}
              tick={tick}
              isLocked={isLocked}
              isDarkMode
            />
          </CustomChart>
        )}
        {/* Tap catcher while a tool is armed (creation wins over pan/select).
            While the global lock is on no drawing can be created, so the
            catcher is removed — otherwise it would swallow every chart touch
            and leave the chart un-pannable with no visible reason. */}
        {bars.length > 0 && activeTool !== 'cursor' && !isLocked && (
          <div
            className="absolute inset-0 z-20 touch-none cursor-crosshair"
            style={{ touchAction: 'none' }}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            aria-label={`Tap chart to place ${toolLabel}`}
          />
        )}
        {/* Pending first-tap marker */}
        {bars.length > 0 && pendingTap && activeTool !== 'cursor' && (
          <div
            className="absolute z-20 w-3 h-3 -ml-1.5 -mt-1.5 rounded-full bg-[#2962ff] ring-2 ring-white shadow-md pointer-events-none"
            style={{ left: pendingTap.x, top: pendingTap.y }}
          />
        )}
        {(isLoading || (error && bars.length === 0)) && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-8 bg-[#000000]/60">
            <p className={`text-[13px] font-medium ${error ? 'text-rose-400' : 'text-zinc-500'}`}>
              {isLoading ? `Loading ${symbolName} · ${timeframe}…` : error}
            </p>
            {!isLoading && error && (
              <button
                type="button"
                onClick={() => void reload()}
                className="h-11 px-5 rounded-xl bg-[#FF4F01] text-white text-xs font-bold active:scale-95 transition-all"
              >
                Retry
              </button>
            )}
          </div>
        )}
      </div>

      {/* In-flow spacer reserves layout space so the fixed dock below never
          covers the chart's time axis or Quick Trade bar (TradeReplayOverlay parity). */}
      {isReplayActive && (
        <div className="h-[60px] [@media(orientation:landscape)]:h-[48px] shrink-0" aria-hidden />
      )}
      {/* ── Bar Replay Dock (TradeReplayOverlay parity: liquid-glass island,
          same Bar/Back/Play/Step/Speed order, same time-axis gap) ── */}
      {isReplayActive && (
        <div className="fixed bottom-0 left-0 right-0 z-[100] pointer-events-none select-none safe-area-inset-bottom pb-3 [@media(orientation:landscape)]:pb-2">
          <nav
            className="mx-3.5 [@media(orientation:landscape)]:mx-auto [@media(orientation:landscape)]:max-w-[440px] pointer-events-auto"
            onPointerDown={pokeDock}
            onTouchStart={pokeDock}
          >
            <div className={`flex items-center justify-between px-2 py-1 rounded-[28px] bg-white/[0.08] backdrop-blur-2xl border border-white/[0.10] shadow-[0_12px_40px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.08)] transition-opacity duration-500 ${dockFaded ? 'opacity-40' : 'opacity-100'}`}>
              <button
                type="button"
                onClick={() => {
                  try { haptic.selection(); } catch {}
                  // Entering select-bar mode always re-arms the cut line at
                  // the current cut edge so it stays visible and a clean tap
                  // always has a bar to confirm (TradingView re-arm parity).
                  if (!isSelectBarMode) {
                    const fallback = replayCutIndex ?? Math.max(0, bars.length - 20);
                    setSelectBarIndex(Math.max(0, Math.min(bars.length - 1, fallback)));
                    setIsSelectBarMode(true);
                  } else {
                    setIsSelectBarMode(false);
                  }
                }}
                aria-label="Select bar"
                className="flex flex-col items-center justify-center gap-1 flex-1 py-1.5 px-1 rounded-[20px] transition-all min-h-[44px] touch-manipulation text-zinc-400"
              >
                <ArrowLeftToLine size={17} strokeWidth={2} />
                <span className="text-[10px] tracking-tight leading-none font-medium">Bar</span>
              </button>
              <button
                type="button"
                onClick={() => { if (!dockLpFired.current) stepBackward(); dockLpFired.current = false; }}
                onTouchStart={() => {
                  dockLpFired.current = false;
                  clearDockLp();
                  dockLpTimer.current = window.setTimeout(() => {
                    dockLpFired.current = true;
                    resetReplay();
                  }, 600);
                }}
                onTouchEnd={clearDockLp}
                onTouchMove={clearDockLp}
                disabled={replayCutIndex !== null && replayCutIndex <= 0}
                aria-label="Step back (long-press = restart)"
                className="flex flex-col items-center justify-center gap-1 flex-1 py-1.5 px-1 rounded-[20px] transition-all min-h-[44px] touch-manipulation text-zinc-400 disabled:opacity-40"
              >
                <StepBack size={17} strokeWidth={2} />
                <span className="text-[10px] tracking-tight leading-none font-medium">Back</span>
              </button>
              <button
                type="button"
                onClick={() => setIsPlaying(v => !v)}
                disabled={bars.length === 0}
                title={isPlaying ? 'Pause' : 'Play'}
                aria-label={isPlaying ? 'Pause' : 'Play'}
                className="flex flex-col items-center justify-center gap-1 flex-1 py-1.5 px-1 rounded-[20px] transition-all min-h-[44px] touch-manipulation bg-[#FF4F01] text-white shadow-[0_2px_12px_rgba(255,79,1,0.35)] font-bold disabled:opacity-50"
              >
                {isPlaying ? <Pause size={17} strokeWidth={2.5} fill="currentColor" /> : <Play size={17} strokeWidth={2.5} fill="currentColor" />}
                <span className="text-[10px] tracking-tight leading-none font-bold">{isPlaying ? 'Pause' : 'Play'}</span>
              </button>
              <button
                type="button"
                onClick={stepForward}
                disabled={bars.length === 0 || (replayCutIndex !== null && replayCutIndex >= bars.length - 1)}
                aria-label="Step forward"
                className="flex flex-col items-center justify-center gap-1 flex-1 py-1.5 px-1 rounded-[20px] transition-all min-h-[44px] touch-manipulation text-zinc-400 disabled:opacity-50"
              >
                <StepForward size={17} strokeWidth={2} />
                <span className="text-[10px] tracking-tight leading-none font-medium">Step</span>
              </button>
              <button
                type="button"
                onClick={() => setIsSpeedSheetOpen(true)}
                aria-label="Replay speed"
                className="flex flex-col items-center justify-center gap-1 flex-1 py-1.5 px-1 rounded-[20px] transition-all min-h-[44px] touch-manipulation text-zinc-400"
              >
                <Zap size={17} strokeWidth={2} />
                <span className="text-[10px] tracking-tight leading-none font-medium">
                  {REPLAY_SPEED_OPTIONS.find((o) => o.v === playSpeed)?.l ?? '1.0x'}
                </span>
              </button>
            </div>
          </nav>
        </div>
      )}

      {/* Quick Trade Bar docked below the time scale */}
      {quickTradeVisible && (
        <CtraderQuickTradeBar
          ctidAccountId={ctidAccountId}
          isDemo={isDemo}
          isDemoMode={isDemoMode}
          symbolId={symbolId}
          symbolName={symbolName}
          digits={digitsFor(symbolName, digits)}
          portfolioId={portfolioId}
          timezone={timezone}
          lastBar={bars.length > 0 ? bars[bars.length - 1] : null}
        />
      )}

      {/* Selection-pill style drawers (Backtest Lab parity) */}
      <ColorDrawer
        open={styleDrawer === 'color'}
        onClose={() => setStyleDrawer(null)}
        isDarkMode
        subtitle={selectedDrawing ? TOOL_LABELS[selectedDrawing.type] || selectedDrawing.type : undefined}
        value={(selectedDrawing as any)?.color || '#2962ff'}
        onPick={(color) => applyStyleToSelection({ color })}
        buzz={() => {
          try {
            haptic.selection();
          } catch {}
        }}
      />
      <WidthDrawer
        open={styleDrawer === 'width'}
        onClose={() => setStyleDrawer(null)}
        isDarkMode
        subtitle={selectedDrawing ? TOOL_LABELS[selectedDrawing.type] || selectedDrawing.type : undefined}
        value={(selectedDrawing as any)?.strokeWidth || 2}
        onPick={(strokeWidth) => {
          applyStyleToSelection({ strokeWidth });
          setStyleDrawer(null);
          try {
            haptic.selection();
          } catch {}
        }}
      />
      <LineStyleDrawer
        open={styleDrawer === 'style'}
        onClose={() => setStyleDrawer(null)}
        isDarkMode
        subtitle={selectedDrawing ? TOOL_LABELS[selectedDrawing.type] || selectedDrawing.type : undefined}
        value={(selectedDrawing as any)?.strokeStyle || 'solid'}
        onPick={(strokeStyle) => {
          applyStyleToSelection({ strokeStyle });
          setStyleDrawer(null);
          try {
            haptic.selection();
          } catch {}
        }}
      />

      {/* Mobile speed picker sheet (tap Zap on the replay dock) — TradeReplayOverlay parity */}
      <Drawer
        open={isSpeedSheetOpen}
        onClose={() => setIsSpeedSheetOpen(false)}
        title="Replay speed"
        isDarkMode
        maxHeight="max-h-[60dvh]"
      >
        <div className="grid grid-cols-4 gap-2">
          {REPLAY_SPEED_OPTIONS.map((opt) => (
            <button
              key={opt.v}
              onClick={() => {
                setPlaySpeed(opt.v);
                setIsSpeedSheetOpen(false);
                try {
                  haptic.selection();
                } catch {}
              }}
              className={`min-h-[52px] rounded-2xl text-sm font-black flex items-center justify-center gap-1.5 touch-manipulation active:scale-95 transition-colors ${
                playSpeed === opt.v ? 'bg-[#FF4F01] text-white' : 'bg-white/[0.06] text-zinc-200'
              }`}
            >
              {opt.l}
              {playSpeed === opt.v && <Check size={14} />}
            </button>
          ))}
        </div>
      </Drawer>

      {/* TradingView-style Watchlist Sidebar Drawer (Backtest Lab parity) */}
      {quoteOpen && (
        <div
          className="fixed inset-0 z-[240] bg-black/60 backdrop-blur-[2px] animate-sheet-fade"
          onClick={() => setQuoteOpen(false)}
          aria-hidden
        />
      )}
      <div
        className={`${
          quoteOpen ? 'translate-x-0' : 'translate-x-full'
        } fixed inset-y-0 right-0 z-[250] w-[85vw] max-w-[320px] [@media(orientation:landscape)]:w-[70vw] [@media(orientation:landscape)]:max-w-[280px] border-l flex flex-col overflow-hidden transition-transform duration-300 shadow-[0_0_44px_rgba(0,0,0,0.55)] bg-black/95 backdrop-blur-2xl border-white/10`}
      >
        {/* Header */}
        <div className="p-4 border-b border-white/10 shrink-0 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <h3 className="font-bold text-sm text-white">Watchlist</h3>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/10 text-zinc-400">
              {filteredSymbols.length}
            </span>
          </div>
          <button
            type="button"
            onClick={tap(() => setQuoteOpen(false))}
            aria-label="Close watchlist"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-zinc-400 hover:text-white active:bg-white/10 transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        {/* Category filter tabs */}
        <div className="flex p-2 gap-1 overflow-x-auto border-b border-white/10 no-scrollbar shrink-0">
          {WATCHLIST_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={tap(() => setWatchlistCategory(cat))}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors ${
                watchlistCategory === cat
                  ? 'bg-[#FF4F01] text-white shadow-[0_2px_8px_rgba(255,79,1,0.35)]'
                  : 'hover:bg-white/5 text-zinc-400'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        {/* Search bar */}
        <div className="px-3 pt-2.5 pb-1 shrink-0">
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={watchlistQuery}
              onChange={(e) => setWatchlistQuery(e.target.value)}
              placeholder="Search symbol..."
              className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg bg-white/[0.05] border border-white/10 text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#FF4F01]/50"
            />
          </div>
        </div>

        {/* Symbol list */}
        <div className="flex-1 overflow-y-auto custom-scrollbar p-2 space-y-1">
          {filteredSymbols.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-xs text-zinc-500 font-medium">No quotes found</p>
              {watchlistQuery && (
                <button
                  type="button"
                  onClick={() => setWatchlistQuery('')}
                  className="mt-2 text-[11px] text-[#FF4F01] hover:underline"
                >
                  Clear search
                </button>
              )}
            </div>
          ) : (
            filteredSymbols.map((s) => {
              const id = Number(s.symbolId);
              const active = id === Number(symbolId);
              const isStarred = starredSymbolIds.includes(id);

              return (
                <button
                  key={id}
                  type="button"
                  onClick={tap(() => {
                    setQuoteOpen(false);
                    if (!active) onSymbolChange?.(id);
                  })}
                  className={`w-full flex items-center justify-between p-3 rounded-lg text-left group transition-all ${
                    active
                      ? 'bg-[#FF4F01]/10 text-[#FF4F01]'
                      : 'hover:bg-white/5 text-zinc-300'
                  }`}
                >
                  <div className="min-w-0 flex-1 pr-2">
                    <span className="font-bold text-sm block truncate leading-tight">
                      {s.symbolName}
                    </span>
                    {s.description && (
                      <span className="text-[10px] text-zinc-500 block truncate leading-tight mt-0.5">
                        {s.description}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {active && <Check size={15} className="text-[#FF4F01] shrink-0" />}
                    <div
                      onClick={(e) => toggleStarSymbol(id, e)}
                      aria-label={isStarred ? `Unstar ${s.symbolName}` : `Star ${s.symbolName}`}
                      className={`p-1 rounded hover:bg-white/10 transition-colors ${
                        isStarred ? 'text-amber-400 opacity-100' : 'opacity-0 group-hover:opacity-100 text-zinc-600'
                      }`}
                    >
                      <Star size={14} fill={isStarred ? 'currentColor' : 'none'} />
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
