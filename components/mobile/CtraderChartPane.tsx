import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import CustomChart, { PADDING_RIGHT } from '../CustomChart';
import { DrawingLayer } from '../backtest/DrawingLayer';
import { useLiveCandles } from '../../hooks/useLiveCandles';
import { haptic } from '../../lib/haptics';
import { LIVE_TIMEFRAMES, type SplitPaneId } from '../../lib/chartSplit';
import { filterTradesForReplay } from '../../lib/tradeMarkers';
import type { Candle, Drawing, ToolType } from '../../types';

export interface ChartPaneContext {
  id: SplitPaneId;
  api: any;
  series: any;
  surfaceEl: HTMLDivElement | null;
  bars: Candle[];
  displayBars: Candle[];
  timeframe: string;
  follow: boolean;
  setFollow: (value: boolean) => void;
  scrollToRealtime: () => void;
  loadOlderBars: () => Promise<number>;
}

export const createChartPaneContext = (id: SplitPaneId): ChartPaneContext => ({
  id,
  api: null,
  series: null,
  surfaceEl: null,
  bars: [],
  displayBars: [],
  timeframe: 'M1',
  follow: true,
  setFollow: () => {},
  scrollToRealtime: () => {},
  loadOlderBars: async () => 0,
});

interface CtraderChartPaneProps {
  paneId: SplitPaneId;
  ctx: ChartPaneContext;
  ctidAccountId?: string | null;
  isDemo: boolean;
  symbolId: number;
  symbolName: string;
  digits: number;
  timeframe: string;
  isActive: boolean;
  showTimeframeChip: boolean;
  otherTimeframe: string;
  onTimeframeChange: (timeframe: string) => void;
  onActivate: (paneId: SplitPaneId) => void;
  onBars: (paneId: SplitPaneId, bars: Candle[]) => void;
  onOlderBarsAdded: (paneId: SplitPaneId, added: number) => void;
  drawings: Drawing[];
  trades: any[];
  activeTool: ToolType;
  isLocked: boolean;
  selectedId: string | null;
  hoveredId: string | null;
  previewDrawing: Drawing | null;
  previewMouse: { x: number; y: number } | null;
  snapIndicator: { x: number; y: number } | null;
  placementCursor: React.ComponentProps<typeof CustomChart>['placementCursor'];
  isReplayActive: boolean;
  replayCutIndex: number | null;
  isSelectBarMode: boolean;
  selectBarIndex: number | null;
  onSelectBar: (index: number) => void;
  onSelectBarMove: (index: number) => void;
  onSelectDrawing: (id: string, additive?: boolean) => void;
  onHoverDrawing: (id: string | null) => void;
  onDoubleClickDrawing?: (e: React.MouseEvent, drawing: Drawing) => void;
  onMouseDownHandle: (
    e: React.MouseEvent,
    drawingId: string,
    handle: 'p1' | 'p2' | 'move' | 'target' | 'stop' | 'entry'
  ) => void;
  surfaceProps: {
    onPointerDown: (e: React.PointerEvent) => void;
    onMouseDown: (e: React.MouseEvent) => void;
    onTouchStart: (e: React.TouchEvent) => void;
    onTouchMove: (e: React.TouchEvent) => void;
    onTouchEnd: (e: React.TouchEvent) => void;
  };
  children?: React.ReactNode;
}

/**
 * One live cTrader chart pane. Owns its own candle subscription, view state and
 * follow-live flag; the parent keeps shared drawing/replay/tool state and reads
 * this pane through the mutable `ctx` when a drawing gesture is active.
 */
export const CtraderChartPane: React.FC<CtraderChartPaneProps> = ({
  paneId,
  ctx,
  ctidAccountId,
  isDemo,
  symbolId,
  symbolName,
  digits,
  timeframe,
  isActive,
  showTimeframeChip,
  otherTimeframe,
  onTimeframeChange,
  onActivate,
  onBars,
  onOlderBarsAdded,
  drawings,
  trades,
  activeTool,
  isLocked,
  selectedId,
  hoveredId,
  previewDrawing,
  previewMouse,
  snapIndicator,
  placementCursor,
  isReplayActive,
  replayCutIndex,
  isSelectBarMode,
  selectBarIndex,
  onSelectBar,
  onSelectBarMove,
  onSelectDrawing,
  onHoverDrawing,
  onDoubleClickDrawing,
  onMouseDownHandle,
  surfaceProps,
  children,
}) => {
  const { bars, isLoading, error, reload, loadOlderBars } = useLiveCandles(
    ctidAccountId,
    isDemo,
    symbolId,
    symbolName,
    digits,
    timeframe
  );

  const apiRef = useRef<any>(null);
  const seriesRef = useRef<any>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const offsetXRef = useRef(0);
  const followRef = useRef(true);
  const [follow, setFollowState] = useState(true);
  const [chipOpen, setChipOpen] = useState(false);
  const pendingRange = useRef<{ from: number; to: number } | null>(null);
  const prevTimeframe = useRef(timeframe);
  const prevSymbol = useRef(symbolName);
  const lastBarsSigRef = useRef<string>('');
  const [surfaceSize, setSurfaceSize] = useState({ w: 0, h: 0 });

  const setFollow = useCallback((value: boolean) => {
    followRef.current = value;
    setFollowState(value);
  }, []);

  const scrollToRealtime = useCallback(() => {
    try {
      const ts = typeof apiRef.current?.timeScale === 'function' ? apiRef.current.timeScale() : apiRef.current;
      ts?.scrollToRealtime?.();
    } catch {
      /* chart not ready */
    }
  }, []);

  const displayBars = useMemo(() => {
    if (!isReplayActive || replayCutIndex === null || replayCutIndex < 0) return bars;
    return bars.slice(0, Math.min(bars.length, replayCutIndex + 1));
  }, [bars, isReplayActive, replayCutIndex]);

  // During bar replay, markers must respect the cut: hide entries that happen
  // after the cut bar and strip exits until their bar is revealed, otherwise
  // the chart leaks future trade outcomes.
  const visibleTrades = useMemo(() => {
    if (!isReplayActive || replayCutIndex === null || replayCutIndex < 0) return trades;
    return filterTradesForReplay(trades, displayBars);
  }, [trades, displayBars, isReplayActive, replayCutIndex]);

  const loadOlderAnchored = useCallback(async () => {
    const added = await loadOlderBars();
    if (added > 0) onOlderBarsAdded(paneId, added);
  }, [loadOlderBars, onOlderBarsAdded, paneId]);

  const handleViewStateChange = useCallback(
    (viewState: any) => {
      if (!viewState || typeof viewState.offsetX !== 'number') return;
      offsetXRef.current = viewState.offsetX;
      if (viewState.offsetX < -20 && followRef.current) setFollow(false);
      const width = surfaceRef.current?.clientWidth ?? 0;
      if (
        typeof viewState.scaleX === 'number' &&
        viewState.scaleX > 0 &&
        width > 0 &&
        displayBars.length > 0
      ) {
        const chartWidth = width - PADDING_RIGHT;
        const leftmost = displayBars.length - 1 - (chartWidth - viewState.offsetX) / viewState.scaleX;
        if (leftmost <= 2) void loadOlderAnchored();
      }
    },
    [displayBars.length, loadOlderAnchored, setFollow]
  );

  // Keep each pane glued to the live edge while it is following.
  useEffect(() => {
    if (followRef.current && bars.length > 0 && offsetXRef.current < -20) {
      scrollToRealtime();
    }
  }, [bars, scrollToRealtime]);

  // Preserve the visible time window across that pane's timeframe switches.
  useEffect(() => {
    if (prevTimeframe.current === timeframe) return;
    prevTimeframe.current = timeframe;
    try {
      const ts = typeof apiRef.current?.timeScale === 'function' ? apiRef.current.timeScale() : apiRef.current;
      pendingRange.current = ts?.getVisibleRange?.() ?? null;
    } catch {
      pendingRange.current = null;
    }
  }, [timeframe]);

  useEffect(() => {
    if (!isLoading && bars.length > 0 && pendingRange.current) {
      try {
        const ts = typeof apiRef.current?.timeScale === 'function' ? apiRef.current.timeScale() : apiRef.current;
        ts?.setVisibleRange?.(pendingRange.current);
      } catch {
        /* new series too short — keep the default view */
      }
      pendingRange.current = null;
    }
  }, [isLoading, bars]);

  // Symbol changes reset the pane to live (each pane keeps its timeframe).
  useEffect(() => {
    if (prevSymbol.current === symbolName) return;
    prevSymbol.current = symbolName;
    setFollow(true);
    offsetXRef.current = 0;
  }, [symbolName, setFollow]);

  useEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const update = () => setSurfaceSize({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Only hand bars up to the parent when the series shape changes (initial
  // history, older bars, new bar boundary, symbol/timeframe swap). Intra-bar
  // OHLC ticks keep updating this pane's own chart without re-rendering the
  // whole ChartView (replay state lives in the parent and only needs bars on
  // structure changes).
  useEffect(() => {
    const first = bars.length > 0 ? bars[0] : null;
    const last = bars.length > 0 ? bars[bars.length - 1] : null;
    const sig = `${paneId}|${symbolId}|${timeframe}|${bars.length}|${first ? Number(first.time) : 0}|${last ? Number(last.time) : 0}`;
    if (lastBarsSigRef.current === sig) return;
    lastBarsSigRef.current = sig;
    onBars(paneId, bars);
  }, [paneId, symbolId, timeframe, bars, onBars]);

  const setSurfaceRef = useCallback(
    (el: HTMLDivElement | null) => {
      surfaceRef.current = el;
      ctx.surfaceEl = el;
    },
    [ctx]
  );

  const handleCoordinatesChange = useCallback(
    (chart: any, series: any) => {
      apiRef.current = chart;
      seriesRef.current = series;
      ctx.api = chart;
      ctx.series = series;
    },
    [ctx]
  );

  // Publish the live context for the parent's drawing engine.
  ctx.id = paneId;
  ctx.api = apiRef.current;
  ctx.series = seriesRef.current;
  ctx.bars = bars;
  ctx.displayBars = displayBars;
  ctx.timeframe = timeframe;
  ctx.follow = follow;
  ctx.setFollow = setFollow;
  ctx.scrollToRealtime = scrollToRealtime;
  ctx.loadOlderBars = loadOlderBars;

  const paneActive = isActive;

  return (
    <div className="relative min-h-0 min-w-0 overflow-hidden bg-[#000000]">
      <div
        ref={setSurfaceRef}
        className="absolute inset-0"
        onPointerDownCapture={() => onActivate(paneId)}
        onTouchStartCapture={() => onActivate(paneId)}
        {...surfaceProps}
      >
        {displayBars.length > 0 && (
          <CustomChart
            data={displayBars}
            trades={visibleTrades as any}
            drawings={drawings}
            isDarkMode
            showGrid
            disablePan={paneActive && activeTool !== 'cursor'}
            tradingView
            showOhlcLegend={false}
            showScrollToRealtime={!isReplayActive}
            symbol={symbolName}
            timeframe={timeframe}
            isSelectBarMode={isSelectBarMode}
            selectBarIndex={selectBarIndex}
            onSelectBar={onSelectBar}
            onSelectBarMove={onSelectBarMove}
            selectedIds={selectedId ? [selectedId] : []}
            selectedDrawingId={selectedId}
            hoveredDrawingId={paneActive ? hoveredId : null}
            previewDrawing={paneActive ? previewDrawing : null}
            previewMouse={paneActive ? previewMouse : null}
            snapIndicator={paneActive ? snapIndicator : null}
            placementCursor={paneActive ? placementCursor : null}
            onCoordinatesChange={handleCoordinatesChange}
            onViewStateChange={handleViewStateChange}
          >
            <DrawingLayer
              drawings={drawings}
              currentDrawing={null}
              selectedDrawingId={selectedId}
              selectedIds={selectedId ? [selectedId] : []}
              mousePos={null}
              chart={null}
              series={null}
              containerWidth={Math.max(100, surfaceSize.w - PADDING_RIGHT)}
              containerHeight={Math.max(100, surfaceSize.h)}
              activeTool={activeTool}
              hoveredDrawingId={hoveredId}
              isSelectBarMode={isSelectBarMode}
              onMouseDownHandle={onMouseDownHandle}
              onSelectDrawing={onSelectDrawing}
              onHoverDrawing={onHoverDrawing}
              onDoubleClickDrawing={onDoubleClickDrawing}
              tick={0}
              isLocked={isLocked}
              isDarkMode
            />
          </CustomChart>
        )}

        {paneActive && children}

        {(isLoading || (error && bars.length === 0)) && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 px-8 bg-[#000000]/60">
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

        {paneActive && (
          <div className="pointer-events-none absolute inset-0 z-20 ring-1 ring-inset ring-[#FF4F01]/30" />
        )}

        {showTimeframeChip && (
          <div className="absolute left-1.5 top-1.5 z-40">
            <button
              type="button"
              onClick={() => {
                try {
                  haptic.selection();
                } catch {}
                setChipOpen((open) => !open);
              }}
              aria-haspopup="menu"
              aria-expanded={chipOpen}
              aria-label={`Change ${paneId === 'a' ? 'top' : 'bottom'} chart timeframe (${timeframe})`}
              className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-bold backdrop-blur-xl transition-colors ${
                chipOpen
                  ? 'bg-[#FF4F01] border-[#FF4F01] text-white'
                  : 'bg-black/70 border-white/10 text-zinc-200'
              }`}
            >
              <span>{timeframe}</span>
              <ChevronDown size={10} />
            </button>
            {chipOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setChipOpen(false)} aria-hidden />
                <div
                  role="menu"
                  aria-label="Switch chart timeframe"
                  className="absolute left-0 top-full z-[60] mt-1 w-16 rounded-2xl border border-white/10 bg-black/90 p-1.5 shadow-2xl backdrop-blur-xl"
                >
                  {LIVE_TIMEFRAMES.map((tf) => {
                    // Never disable: picking the other pane's timeframe swaps
                    // the pair in the parent (see setPaneTimeframe), so every
                    // button — including M5 — always responds.
                    void otherTimeframe;
                    return (
                      <button
                        key={tf}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setChipOpen(false);
                          if (tf !== timeframe) onTimeframeChange(tf);
                        }}
                        className={`flex w-full items-center justify-center gap-1 rounded-xl px-1 py-2 transition-colors ${
                          tf === timeframe
                            ? 'bg-[#FF4F01] text-white'
                            : 'text-zinc-400 hover:bg-white/5 hover:text-white'
                        }`}
                      >
                        <span className="text-[11px] font-bold">{tf}</span>
                        {tf === timeframe && <Check size={12} className="shrink-0 text-white" />}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
