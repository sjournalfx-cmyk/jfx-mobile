import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  LocateFixed,
  Menu,
  Minus,
  MousePointer2,
  MoveVertical,
  Pencil,
  Percent,
  Square,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import CustomChart, { PADDING_BOTTOM, PADDING_RIGHT } from '../CustomChart';
import { DrawingLayer } from '../backtest/DrawingLayer';
import { haptic } from '../../lib/haptics';
import { useLiveCandles } from '../../hooks/useLiveCandles';
import type { Drawing, Point, ToolType } from '../../types';

interface CtraderChartViewProps {
  ctidAccountId?: string | null;
  isDemo?: boolean;
  symbolId: number;
  symbolName: string;
  /** Broker digits for exact price scaling (falls back to JPY heuristic). */
  digits?: number;
  onClose: () => void;
}

const TIMEFRAMES = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1'] as const;

const DRAW_TOOLS: Array<{ id: ToolType; label: string; Icon: any }> = [
  { id: 'cursor', label: 'Cursor', Icon: MousePointer2 },
  { id: 'trendline', label: 'Trendline', Icon: TrendingUp },
  { id: 'ray', label: 'Ray', Icon: ArrowUpRight },
  { id: 'horizontal', label: 'Horizontal', Icon: Minus },
  { id: 'vertical', label: 'Vertical', Icon: MoveVertical },
  { id: 'rect', label: 'Rectangle', Icon: Square },
  { id: 'fib', label: 'Fib', Icon: Percent },
];

const LIVE_DRAWINGS_KEY = 'jfx_live_drawings_v1';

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

interface TapPoint {
  x: number;
  y: number;
  time: number;
  price: number;
}

interface DragState {
  id: string;
  handle: 'p1' | 'p2' | 'move';
  startTime: number;
  startPrice: number;
  p1: Point;
  p2?: Point;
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
 * Drawing tools (trendline/ray/horizontal/vertical/rect/fib): arm from the
 * pencil menu, tap two points, drag endpoints to adjust, persisted per
 * symbol+timeframe.
 */
export const CtraderChartView: React.FC<CtraderChartViewProps> = ({
  ctidAccountId,
  isDemo = true,
  symbolId,
  symbolName,
  digits,
  onClose,
}) => {
  const [timeframe, setTimeframe] = useState<string>('M1');
  const [follow, setFollow] = useState(true);
  const [tfOpen, setTfOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const { bars, isLoading, error, isStale, reload } = useLiveCandles(
    ctidAccountId,
    isDemo,
    symbolId,
    symbolName,
    digitsFor(symbolName, digits),
    timeframe
  );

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
  const [toolsOpen, setToolsOpen] = useState(false);
  const [pendingTap, setPendingTap] = useState<TapPoint | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const visibleDrawings = drawings.filter((d) => d.originKey === originKey || (!d.originKey && d.syncAllTimeframes));

  const persistDrawings = (next: Drawing[]) => {
    setDrawings(next);
    try {
      localStorage.setItem(LIVE_DRAWINGS_KEY, JSON.stringify(next.slice(-200)));
    } catch {
      /* storage blocked */
    }
  };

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

  const coordsAt = useCallback(
    (clientX: number, clientY: number): TapPoint | null => {
      const el = surfaceRef.current;
      const { chart, series } = api;
      if (!el || !chart || !series) return null;
      const rect = el.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      if (x < 0 || y < 0 || x > rect.width - PADDING_RIGHT || y > rect.height - PADDING_BOTTOM) return null;
      let time: number;
      let price: number;
      try {
        time = chart.coordinateToTime(x);
        price = series.coordinateToPrice(y);
      } catch {
        return null;
      }
      if (!Number.isFinite(time) || !Number.isFinite(price)) return null;
      return { x, y, time, price };
    },
    [api]
  );

  const disarm = useCallback(() => {
    setActiveTool('cursor');
    setPendingTap(null);
  }, []);

  const createDrawing = useCallback(
    (a: TapPoint, b: TapPoint) => {
      const type = activeTool;
      if (type === 'cursor') return;
      const p1: Point = { time: a.time, price: a.price };
      let p2: Point = { time: b.time, price: b.price };
      // Axis locks (TradingView parity): horizontals span time at one
      // price, verticals span price at one time.
      if (type === 'horizontal') p2 = { time: b.time, price: a.price };
      else if (type === 'vertical') p2 = { time: a.time, price: b.price };
      const drawing: Drawing = {
        id: `live_${Date.now()}`,
        type,
        p1,
        p2,
        color: '#2962ff',
        strokeWidth: 2,
        originKey,
      };
      const next = [...drawingsRef.current, drawing];
      persistDrawings(next);
      setSelectedId(drawing.id);
      setPendingTap(null);
      setTick((t) => t + 1);
    },
    [activeTool, originKey]
  );

  const handleSurfaceTap = useCallback(
    (e: React.MouseEvent) => {
      if (activeTool === 'cursor') return;
      const c = coordsAt(e.clientX, e.clientY);
      if (!c) return;
      try {
        haptic.selection();
      } catch {}
      if (!pendingTap) setPendingTap(c);
      else createDrawing(pendingTap, c);
    },
    [activeTool, coordsAt, pendingTap, createDrawing]
  );

  const deleteSelected = useCallback(() => {
    if (!selectedId) return;
    persistDrawings(drawingsRef.current.filter((d) => d.id !== selectedId));
    setSelectedId(null);
    setTick((t) => t + 1);
  }, [selectedId]);

  // Endpoint / body dragging (mouse + touch via synthesized events).
  const handleMouseDownHandle = useCallback(
    (e: React.MouseEvent, id: string, handle: 'p1' | 'p2' | 'move' | 'target' | 'stop' | 'entry') => {
      if (handle !== 'p1' && handle !== 'p2' && handle !== 'move') return;
      const d = drawingsRef.current.find((x) => x.id === id);
      const c = coordsAt(e.clientX, e.clientY);
      if (!d || !c) return;
      setSelectedId(id);
      const st: DragState = {
        id,
        handle,
        startTime: c.time,
        startPrice: c.price,
        p1: { ...d.p1 },
        p2: d.p2 ? { ...d.p2 } : undefined,
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
      };
      dragRef.current = st;
      setDrag(st);
    },
    [coordsAt]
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
        time = chart.coordinateToTime(x);
        price = series.coordinateToPrice(y);
      } catch {
        return;
      }
      if (!Number.isFinite(time) || !Number.isFinite(price)) return;
      if (!st.moved && Math.hypot(e.clientX - st.startX, e.clientY - st.startY) < 4) return;
      st.moved = true;
      const dTime = time - st.startTime;
      const dPrice = price - st.startPrice;
      const next = drawingsRef.current.map((d) => {
        if (d.id !== st.id) return d;
        const out = { ...d };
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
        } else if (st.handle === 'p1') {
          if (d.type === 'horizontal') out.p1 = { ...st.p1, price };
          else if (d.type === 'vertical') out.p1 = { time, price: st.p1.price };
          else out.p1 = { time, price };
        } else {
          if (d.type === 'horizontal') out.p2 = st.p2 ? { ...st.p2, price } : { time, price };
          else out.p2 = { time, price };
        }
        return out;
      });
      persistDrawings(next);
      setTick((t) => t + 1);
    };
    const onUp = () => {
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
  }, [drag !== null, api]);

  // Preserve the visible time window across timeframe switches.
  const pendingRange = useRef<{ from: number; to: number } | null>(null);
  const prevTimeframe = useRef(timeframe);
  useEffect(() => {
    if (prevTimeframe.current !== timeframe) {
      prevTimeframe.current = timeframe;
      try {
        pendingRange.current = apiRef.current?.getVisibleRange?.() ?? null;
      } catch {
        pendingRange.current = null;
      }
    }
  }, [timeframe]);
  useEffect(() => {
    if (!isLoading && bars.length > 0 && pendingRange.current) {
      try {
        apiRef.current?.setVisibleRange?.(pendingRange.current);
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
        apiRef.current?.scrollToRealtime?.();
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
      apiRef.current?.scrollToRealtime?.();
    } catch {
      /* chart not ready */
    }
  };

  const fitContent = () => {
    try {
      haptic.selection();
    } catch {}
    setMenuOpen(false);
    try {
      apiRef.current?.fitContent?.();
    } catch {
      /* chart not ready */
    }
  };

  const refresh = () => {
    try {
      haptic.selection();
    } catch {}
    setMenuOpen(false);
    void reload();
  };

  const tap = (fn: () => void) => () => {
    try {
      haptic.selection();
    } catch {}
    fn();
  };

  const toolLabel = DRAW_TOOLS.find((t) => t.id === activeTool)?.label ?? activeTool;

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#000000]">
      {/* Top bar: back + symbol + live state ... follow + TF + tools + menu */}
      <div className="shrink-0 flex items-center gap-1.5 px-2 pt-2">
        <button
          type="button"
          onClick={() => {
            try {
              haptic.selection();
            } catch {}
            onClose();
          }}
          aria-label="Back to quotes"
          className="h-11 min-w-[44px] px-1 rounded-lg flex items-center gap-0.5 text-[15px] font-bold text-zinc-200 active:scale-95 shrink-0"
        >
          <ChevronLeft size={22} />
          <span className="truncate max-w-[64px]">{symbolName}</span>
        </button>
        <span
          title={isStale ? 'No ticks recently — delayed' : 'Live ticks'}
          className={`w-2 h-2 rounded-full shrink-0 ${
            isStale ? 'bg-amber-400' : 'bg-emerald-400 animate-pulse'
          }`}
        />

        <div className="flex-1" />

        {/* Follow (target): orange while pinning to live */}
        <button
          type="button"
          onClick={() => (follow ? setFollowBoth(false) : goLive())}
          aria-label={follow ? 'Stop following live' : 'Follow live'}
          title={follow ? 'Following live (tap to lock view)' : 'View locked (tap to follow live)'}
          className={`flex items-center justify-center w-11 h-11 min-w-[44px] rounded-lg border transition-all shrink-0 active:scale-95 ${
            follow
              ? 'bg-[#FF4F01]/15 text-[#FF4F01] border-[#FF4F01]/40'
              : 'bg-white/[0.06] text-zinc-500 border-transparent'
          }`}
        >
          <LocateFixed size={17} />
        </button>

        {/* Timeframe dropdown */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={tap(() => {
              setMenuOpen(false);
              setToolsOpen(false);
              setTfOpen((v) => !v);
            })}
            aria-haspopup="menu"
            aria-expanded={tfOpen}
            className="flex items-center gap-1 h-11 px-3 rounded-lg text-[12px] font-black uppercase tracking-widest bg-white/[0.06] text-zinc-200 active:scale-95 transition-all"
          >
            {timeframe}
            <ChevronDown size={14} className="text-zinc-500" />
          </button>
          {tfOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setTfOpen(false)} aria-hidden />
              <div
                role="menu"
                aria-label="Switch timeframe"
                className="absolute right-0 top-12 z-50 rounded-xl border border-white/10 bg-zinc-950/95 shadow-2xl overflow-hidden min-w-[120px] animate-sheet-fade"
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
                    className={`flex w-full items-center px-4 min-h-[44px] text-[12px] font-black uppercase tracking-widest transition-colors ${
                      tf === timeframe ? 'bg-[#FF4F01]/15 text-[#FF4F01]' : 'text-zinc-400 active:bg-white/10'
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        {/* Drawing tools */}
        <button
          type="button"
          onClick={tap(() => {
            setTfOpen(false);
            setMenuOpen(false);
            setToolsOpen(true);
          })}
          aria-label="Drawing tools"
          title="Drawing tools"
          className={`flex items-center justify-center w-11 h-11 min-w-[44px] rounded-lg transition-all shrink-0 active:scale-95 ${
            activeTool !== 'cursor'
              ? 'bg-[#FF4F01]/15 text-[#FF4F01]'
              : 'bg-white/[0.06] text-zinc-300'
          }`}
        >
          <Pencil size={17} />
        </button>

        {/* Menu: go live / fit / refresh */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={tap(() => {
              setTfOpen(false);
              setToolsOpen(false);
              setMenuOpen((v) => !v);
            })}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label="Chart options"
            className="flex items-center justify-center w-11 h-11 min-w-[44px] rounded-lg bg-white/[0.06] text-zinc-300 active:scale-95 transition-all"
          >
            <Menu size={17} />
          </button>
          {menuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} aria-hidden />
              <div
                role="menu"
                aria-label="Chart options"
                className="absolute right-0 top-12 z-50 rounded-xl border border-white/10 bg-zinc-950/95 shadow-2xl overflow-hidden min-w-[160px] animate-sheet-fade"
              >
                {[
                  { label: 'Go to live', fn: goLive },
                  { label: 'Fit content', fn: fitContent },
                  { label: 'Refresh data', fn: refresh },
                ].map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    role="menuitem"
                    onClick={item.fn}
                    className="flex w-full items-center px-4 min-h-[44px] text-[12px] font-bold text-zinc-300 active:bg-white/10 transition-colors"
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Armed-tool chip */}
      {activeTool !== 'cursor' && (
        <div className="shrink-0 flex justify-center px-3 pt-1.5">
          <div className="flex items-center gap-2 h-9 pl-3 pr-1.5 rounded-full bg-[#FF4F01]/15 border border-[#FF4F01]/40">
            <span className="text-[11px] font-bold text-[#FF4F01]">
              {pendingTap ? `Tap 2nd point · ${toolLabel}` : `Tap 2 points · ${toolLabel}`}
            </span>
            <button
              type="button"
              onClick={tap(disarm)}
              aria-label="Cancel drawing tool"
              className="w-7 h-7 rounded-full flex items-center justify-center text-[#FF4F01] active:scale-90"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* Chart surface */}
      <div ref={surfaceRef} className="flex-1 min-h-0 relative">
        {bars.length > 0 && (
          <CustomChart
            data={bars}
            trades={[]}
            drawings={visibleDrawings}
            isDarkMode
            showGrid
            disablePan={activeTool !== 'cursor'}
            tradingView
            showScrollToRealtime
            symbol={symbolName}
            timeframe={timeframe}
            selectedIds={selectedId ? [selectedId] : []}
            selectedDrawingId={selectedId}
            hoveredDrawingId={hoveredId}
            onCoordinatesChange={(chart, series) => {
              apiRef.current = chart;
              setApi((prev) => (prev.chart === chart ? prev : { chart, series }));
            }}
            onViewStateChange={(vs) => {
              if (vs && typeof vs.offsetX === 'number') {
                offsetXRef.current = vs.offsetX;
                // User dragged back in time: tap-to-lock, like replay.
                if (vs.offsetX < -20 && followRef.current) setFollowBoth(false);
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
              isSelectBarMode={false}
              onMouseDownHandle={handleMouseDownHandle}
              onSelectDrawing={(id) => setSelectedId(id)}
              onHoverDrawing={setHoveredId}
              tick={tick}
              isLocked={false}
              isDarkMode
            />
          </CustomChart>
        )}
        {/* Tap catcher while a tool is armed (creation wins over pan/select) */}
        {bars.length > 0 && activeTool !== 'cursor' && (
          <div
            className="absolute inset-0 z-20 touch-none"
            onClick={handleSurfaceTap}
            aria-label={`Tap chart to place ${toolLabel}`}
          />
        )}
        {/* Pending first-tap marker */}
        {bars.length > 0 && pendingTap && activeTool !== 'cursor' && (
          <div
            className="absolute z-20 w-3 h-3 -ml-1.5 -mt-1.5 rounded-full bg-[#FF4F01] pointer-events-none"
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

      {/* Drawing tools sheet */}
      {toolsOpen && (
        <div className="fixed inset-0 z-[240]">
          <div
            className="absolute inset-0 bg-black/70 backdrop-blur-sm animate-sheet-fade"
            onClick={() => setToolsOpen(false)}
            aria-label="Close drawing tools"
          />
          <div className="absolute bottom-0 left-0 right-0 bg-[#1a1a1a] rounded-t-[20px] pt-2 pb-[calc(1rem+env(safe-area-inset-bottom))] animate-sheet-up">
            <div className="mx-auto my-1 h-1 w-10 rounded-full bg-white/15" />
            <p className="px-5 pt-2 pb-3 text-[15px] font-bold text-zinc-300">Drawing tools</p>
            <div className="grid grid-cols-4 gap-2 px-4">
              {DRAW_TOOLS.map(({ id, label, Icon }) => {
                const active = activeTool === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={tap(() => {
                      if (id === 'cursor') setSelectedId(null);
                      setActiveTool(id);
                      setPendingTap(null);
                      setToolsOpen(false);
                    })}
                    className={`flex flex-col items-center gap-1.5 py-3 rounded-xl transition-all active:scale-95 ${
                      active ? 'bg-[#FF4F01]/15 text-[#FF4F01]' : 'bg-white/[0.05] text-zinc-300'
                    }`}
                  >
                    <Icon size={20} />
                    <span className="text-[10px] font-bold">{label}</span>
                  </button>
                );
              })}
              <button
                type="button"
                disabled={!selectedId}
                onClick={tap(() => {
                  deleteSelected();
                  setToolsOpen(false);
                })}
                className={`flex flex-col items-center gap-1.5 py-3 rounded-xl transition-all active:scale-95 ${
                  selectedId ? 'bg-red-500/15 text-red-400' : 'bg-white/[0.03] text-zinc-700'
                }`}
              >
                <Trash2 size={20} />
                <span className="text-[10px] font-bold">Delete</span>
              </button>
            </div>
            <p className="px-5 pt-3 text-[11px] text-zinc-600">
              {activeTool === 'cursor'
                ? 'Pick a tool, then tap two points on the chart. Drag endpoints to adjust.'
                : `${toolLabel} armed — tap two points on the chart.`}
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
