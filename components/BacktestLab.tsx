import React, { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
    Play, Pause, ChevronRight, ChevronLeft, RotateCcw,
    TrendingUp, TrendingDown, XCircle, X,
    Zap, ArrowLeftToLine, StepForward, ChevronDown,
    Trash2, Lock, Unlock, Check, Search, Download, FileUp, RefreshCw,
    ZoomIn, ZoomOut, Calendar, List, Star, Loader2, Monitor, Smartphone, SlidersHorizontal,
    Maximize, Minimize
} from 'lucide-react';
import { useToast } from './ui/Toast';
import { DrawingToolbarV2 } from './backtest/DrawingToolbarV2';
import { DrawingLayer } from './backtest/DrawingLayer';
import { Drawing, Point, ToolType } from './backtest/types';
import { timeToNearestBarIndex } from './backtest/utils';
import { useMT5Bridge } from '../hooks/useMT5Bridge';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { MT5_BRIDGE_URL } from '../lib/constants';
import { isNative as isNativePlatform } from '../lib/capacitor';
import { ChartErrorBoundary } from './ChartErrorBoundary';
import { UserProfile, BacktestSession, Trade, BacktestTrade, Candle } from '../types';
import { loadSeries, saveSeries, mergeBars, peekMeta, listCachedSeries, CachedSeriesInfo } from '../lib/candleStore';
import { dataService } from '../services/dataService';
import { fetchCtraderCandles, isAuthenticated as isCtraderAuthenticated, getAccounts as getCtraderAccounts, refreshToken as refreshCtraderToken, getSelectedAccountId } from '../services/ctraderService';
import { fetchSharedCandles } from '../lib/sharedCandles';
import { ORIENTATION_OPTIONS, getOrientationLock, lockOrientation, orientationLabel, type OrientationLock } from '../lib/orientation';
import CustomChart from './CustomChart';
import CtraderAuthModal from './backtest/CtraderAuthModal';
import StartScreen from './backtest/StartScreen';
import { APP_CONSTANTS, normalizePlan } from '../lib/constants';
import { Waves, LayoutDashboard, Target } from 'lucide-react';

interface BacktestLabProps {
    isDarkMode: boolean;
    userProfile: UserProfile;
    onUpdateProfile: (profile: UserProfile) => Promise<void>;
    onChartOpenChange?: (isChartOpen: boolean) => void;
}

const BACKTEST_HISTORY_LIMIT = 50;

const cloneDrawing = (drawing: Drawing): Drawing => ({
    ...drawing,
    p1: { ...drawing.p1 },
    p2: drawing.p2 ? { ...drawing.p2 } : undefined
});

const cloneDrawings = (drawings: Drawing[]) => drawings.map(cloneDrawing);

// When new data is loaded (e.g. another timeframe), the bar-index (logical)
// anchors of existing drawings are stale. TradingView-style: keep every drawing
// pinned to its original timestamp/price and drop the stale index so it renders
// correctly on the newly loaded bars.
const stripLogicalAnchors = (drawings: Drawing[]): Drawing[] =>
    drawings.map(d => ({
        ...d,
        p1: { time: d.p1.time, price: d.p1.price },
        p2: d.p2 ? { time: d.p2.time, price: d.p2.price } : undefined,
    }));

const getReplayIndexKey = (symbol: string, timeframe: string) => `jfx_backtest_currentIndex_${symbol}_${timeframe}`;
const optimizeCandleData = (data: any[]) => data.map(d => ({
    time: d.time,
    open: Number(d.open.toFixed(5)),
    high: Number(d.high.toFixed(5)),
    low: Number(d.low.toFixed(5)),
    close: Number(d.close.toFixed(5))
}));

const BACKTEST_TF_SECONDS: Record<string, number> = {
    'M1': 60, 'M5': 300, 'M15': 900, 'M30': 1800, 'H1': 3600, 'H4': 14400, 'D1': 86400
};
const BACKTEST_TFS = Object.keys(BACKTEST_TF_SECONDS);

// TradingView-style watchlist (same data as ChartGrid)
export const WATCHLISTS: Record<string, string[]> = {    'Forex': [
        'FX:EURUSD', 'FX:GBPUSD', 'FX:USDJPY', 'FX:AUDUSD', 'FX:USDCAD', 'FX:USDCHF', 'FX:NZDUSD',
        'FX:EURGBP', 'FX:EURJPY', 'FX:GBPJPY', 'FX:CADJPY', 'FX:AUDJPY', 'FX:CHFJPY',
        'FX:EURAUD', 'FX:GBPAUD', 'FX:EURCAD', 'FX:GBPCAD', 'FX:AUDNZD', 'FX:NZDJPY'
    ],
    'Crypto': [
        'BINANCE:BTCUSD', 'BINANCE:ETHUSD', 'BINANCE:SOLUSD', 'BINANCE:XRPUSD', 'BINANCE:BNBUSD',
        'BINANCE:ADAUSD', 'BINANCE:DOGEUSD', 'BINANCE:AVAXUSD', 'BINANCE:DOTUSD',
        'BINANCE:MATICUSD', 'BINANCE:LINKUSD', 'BINANCE:LTCUSD', 'BINANCE:SHIBUSD', 'BINANCE:UNIUSD'
    ],
    'Indices': [
        'OANDA:SPX500USD', 'OANDA:NAS100USD', 'TVC:US30', 'TVC:RUT',
        'TVC:DE40', 'TVC:UK100', 'TVC:FR40', 'TVC:EU50',
        'TVC:JP225', 'TVC:HSI', 'OANDA:AU200AUD', 'TVC:CN50'
    ],
    'Commodities': [
        'OANDA:XAUUSD', 'OANDA:XAGUSD', 'TVC:PLATINUM', 'TVC:PALLADIUM',
        'TVC:USOIL', 'TVC:UKOIL', 'TVC:NG1!',
        'TVC:HG1!', 'TVC:ZC1!', 'TVC:ZW1!'
    ]
};

const BacktestLab: React.FC<BacktestLabProps> = ({ isDarkMode, userProfile, onUpdateProfile, onChartOpenChange }) => {
    const chartContainerRef = useRef<HTMLDivElement>(null);
    const chartRef = useRef<any>(null);
    const candlestickSeriesRef = useRef<any>(null);
    const { addToast } = useToast();

    // MT5 Bridge & Data
    const [symbol, setSymbol] = useLocalStorage<string>('jfx_backtest_symbol', 'EURUSD');
    const [timeframe, setTimeframe] = useLocalStorage<string>('jfx_backtest_tf', 'H1');
    const {
        isFetching,
        allData, setAllData, currentIndex, setCurrentIdx, fetchData
    } = useMT5Bridge(symbol, timeframe);

    // Persist currentIndex
    useEffect(() => {
        localStorage.setItem(getReplayIndexKey(symbol, timeframe), currentIndex.toString());
    }, [currentIndex, symbol, timeframe]);

    // Restore currentIndex on mount if data exists
    useEffect(() => {
        const saved = localStorage.getItem(getReplayIndexKey(symbol, timeframe));
        if (saved && allData.length > 0) {
            const idx = parseInt(saved);
            if (!isNaN(idx) && idx < allData.length) {
                setCurrentIdx(idx);
            }
        }
    }, [allData.length, symbol, timeframe, setCurrentIdx]);

    // UI State
    const [dataSource, setDataSource] = useLocalStorage<'live' | 'cache' | 'ctrader' | 'none'>('jfx_backtest_data_source', 'none');
    // Explicit user-facing data source so timeframe/symbol changes never route
    // to the wrong backend (e.g. MT5 bridge errors while connected to cTrader).
    // Shared/cTrader history is primary; MT5 localhost bridge is an explicit
    // opt-in fallback only (see handleFetchMT5Data).
    const [activeSource, setActiveSource] = useLocalStorage<'mt5' | 'ctrader'>('jfx_backtest_active_source', 'ctrader');
    const [isCtraderFetching, setIsCtraderFetching] = useState(false);
    // Chart-area loading feedback: while a pair/timeframe load is in flight,
    // dim the previous candles under a "Loading SYM · TF" overlay so users
    // always see why nothing appears to happen yet. The label only becomes
    // visible after a short delay so instant cache hits / fast MT5 responses
    // never flash the overlay.
    const [chartLoadingLabel, setChartLoadingLabel] = useState<string | null>(null);
    const chartLoadingTimerRef = useRef<number | null>(null);
    // Monotonic sequence for user-initiated data loads: a slow response from a
    // previously selected pair must never overwrite or dismiss a newer one.
    const activeFetchSeqRef = useRef(0);
    const beginChartLoading = useCallback((label: string) => {
        if (chartLoadingTimerRef.current) window.clearTimeout(chartLoadingTimerRef.current);
        chartLoadingTimerRef.current = window.setTimeout(() => setChartLoadingLabel(label), 350);
    }, []);
    const endChartLoading = useCallback(() => {
        if (chartLoadingTimerRef.current) {
            window.clearTimeout(chartLoadingTimerRef.current);
            chartLoadingTimerRef.current = null;
        }
        setChartLoadingLabel(null);
    }, []);
    useEffect(() => () => {
        if (chartLoadingTimerRef.current) window.clearTimeout(chartLoadingTimerRef.current);
    }, []);
    const [showCtraderAuthModal, setShowCtraderAuthModal] = useState(false);
    // Live cTrader auth status: re-checked on an interval and when the tab
    // regains focus, so returning from the cTrader OAuth flow (Settings or the
    // Connect modal) is picked up automatically without a manual refresh.
    const [ctraderConnected, setCtraderConnected] = useState<boolean>(() => isCtraderAuthenticated());

    // TradingView-style watchlist sidebar
    const [isWatchlistOpen, setIsWatchlistOpen] = useState(false);
    const [watchlistCategory, setWatchlistCategory] = useState<string>('Forex');
    const [starredSymbols, setStarredSymbols] = useLocalStorage<string[]>('jfx_watchlist_starred', []);

    // Screen-rotation lock (header icon between timeframe switcher and
    // watchlist). Native APK uses the ScreenOrientation plugin; web uses the
    // Screen Orientation API with graceful fallback. Persisted so the chart
    // stays in the chosen orientation across sessions.
    const [isRotateMenuOpen, setIsRotateMenuOpen] = useState(false);
    const [orientationLock, setOrientationLock] = useState<OrientationLock>(() => getOrientationLock());

    const handleOrientationSelect = useCallback(async (mode: OrientationLock) => {
        setIsRotateMenuOpen(false);
        try {
            await lockOrientation(mode);
            setOrientationLock(mode);
            addToast({
                type: 'success',
                title: mode === 'auto' ? 'Auto-rotate on' : `Locked: ${orientationLabel(mode)}`,
                message: mode === 'auto' ? 'Screen follows device rotation.' : 'Backtest chart stays in this orientation.',
            });
        } catch (err: any) {
            addToast({
                type: 'warning',
                title: 'Rotation not supported',
                message: err?.message || 'This browser cannot lock orientation. Rotate the device manually.',
            });
        }
    }, [addToast]);

    useEffect(() => {
        let mounted = true;
        const check = async () => {
            let authed = isCtraderAuthenticated();
            if (!authed) {
                // Returning from the OAuth callback may have set an httpOnly
                // cookie; try a silent refresh to re-establish the session.
                try { await refreshCtraderToken(); } catch { /* keep status */ }
                authed = isCtraderAuthenticated();
            }
            if (mounted) setCtraderConnected(authed);
        };
        check();
        const interval = window.setInterval(check, 5000);
        const onFocus = () => check();
        window.addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onFocus);
        return () => {
            mounted = false;
            window.clearInterval(interval);
            window.removeEventListener('focus', onFocus);
            document.removeEventListener('visibilitychange', onFocus);
        };
    }, []);

    // cTrader Historical Date Configuration
    const [ctraderFetchSymbol, setCtraderFetchSymbol] = useState(symbol);
    const [ctraderFetchTimeframe, setCtraderFetchTimeframe] = useState(timeframe);
    const [ctraderFetchDate, setCtraderFetchDate] = useState(() => {
        const d = new Date();
        d.setDate(d.getDate() - 30);
        return d.toISOString().slice(0, 10);
    });
    const [ctraderFetchTime, setCtraderFetchTime] = useState('00:00');
    const [ctraderFetchCount, setCtraderFetchCount] = useState(500);
    const [ctraderStartReplayAtFirst, setCtraderStartReplayAtFirst] = useState(true);

    useEffect(() => {
        setCtraderFetchSymbol(symbol);
    }, [symbol]);

    useEffect(() => {
        setCtraderFetchTimeframe(timeframe);
    }, [timeframe]);

    // Check for cached data at initialization to prevent flash
    const hasCachedData = (() => {
        if (dataSource === 'cache') {
            const stored = localStorage.getItem('jfx_backtest_cached_chart');
            if (stored) {
                try {
                    const parsed = JSON.parse(stored);
                    return parsed && parsed.data && parsed.data.length > 0;
                } catch { return false; }
            }
        }
        return false;
    })();

    const [showWelcome, setShowWelcome] = useState(!hasCachedData);
    // Fullscreen canvas (landscape): hides the top header and floats the
    // replay dock + this toggle over the chart. Auto-exits on lab menu.
    const [isFullscreenCanvas, setIsFullscreenCanvas] = useState(false);
    useEffect(() => {
        if (showWelcome) setIsFullscreenCanvas(false);
    }, [showWelcome]);
    // Chart open = a chart is on screen (welcome/lab menu dismissed).
    // Parent (MobileLayout) uses this to hide the global MobileDock and
    // show the replay dock instead. Restored when the back button sets
    // showWelcome back to true.
    const isChartOpen = !showWelcome;
    useEffect(() => {
        onChartOpenChange?.(isChartOpen);
    }, [isChartOpen, onChartOpenChange]);
    // Load cached chart data when dataSource is cache
    useEffect(() => {
        if (dataSource === 'cache') {
            const storedData = localStorage.getItem('jfx_backtest_cached_chart');
            if (storedData) {
                try {
                    const parsed = JSON.parse(storedData);
                    if (parsed && parsed.data && parsed.data.length > 0) {
                        setAllData(parsed.data);
                        setCurrentIdx(parsed.index || 0);
                    }
                } catch (e) {
                    console.error('Failed to load cached chart data', e);
                }
            }
        }
    }, [dataSource]);

    const [bridgeStatus, setBridgeStatus] = useState<'online' | 'offline' | 'checking' | 'error'>('checking');
    const [bridgeError, setBridgeError] = useState<string | null>(null);

    // Bridge Heartbeat (web/desktop only). On the native APK localhost is the
    // phone itself, never the PC running MT5 — skip the ping and stay offline
    // so all loads serve shared/cTrader history without failing localhost calls.
    useEffect(() => {
        if (isNativePlatform) {
            setBridgeStatus('offline');
            setBridgeError('Bridge Offline');
            return;
        }
        let cancelled = false;
        const checkBridge = async () => {
            try {
                // no-cors avoids CSP blocking localhost; opaque response = server is reachable
                await fetch(`${MT5_BRIDGE_URL}/ping`, { mode: 'no-cors' });
                if (cancelled) return;
                setBridgeStatus(prev => prev !== 'online' ? 'online' : prev);
                setBridgeError(null);
            } catch {
                if (cancelled) return;
                setBridgeStatus(prev => prev !== 'offline' ? 'offline' : prev);
                setBridgeError(prev => prev !== 'Bridge Offline' ? 'Bridge Offline' : prev);
            }
        };
        checkBridge();
        const interval = setInterval(checkBridge, 10000);
        return () => { cancelled = true; clearInterval(interval); };
    }, []);

    // One-time migration: previous default was 'mt5', so browsers with no
    // explicit choice still route every symbol/TF change through the localhost
    // bridge and surface "MT5 Sync Failed". When the bridge is offline, move
    // those implicit users to the shared/cTrader path (explicit MT5 selection
    // while the bridge is online is left untouched).
    useEffect(() => {
        if (activeSource === 'mt5' && bridgeStatus === 'offline') {
            setActiveSource('ctrader');
        }
    }, [activeSource, bridgeStatus, setActiveSource]);

    // Replay State
    const [isPlaying, setIsPlaying] = useState(false);
    const [isAutoFollow, setIsAutoFollow] = useLocalStorage<boolean>('jfx_backtest_autofollow', true);
    const [history, setHistory] = useLocalStorage<BacktestTrade[]>('jfx_backtest_history', []);
    const [playSpeed, setPlaySpeed] = useLocalStorage<number>('jfx_backtest_playSpeed', 500);
    const [isSpeedMenuOpen, setIsSpeedMenuOpen] = useState(false);
    const [zoomLevel, setZoomLevel] = useLocalStorage<number>('jfx_backtest_zoom', 100);

    // Zoom handlers
    const handleZoomIn = useCallback(() => {
        if (!chartRef.current) return;
        const currentBarSpacing = chartRef.current.timeScale().width ? (chartRef.current.timeScale().width() / 100) : 10; // Fallback or use current if possible
        // Actually we can just track zoomLevel and calculate a factor
        const newZoom = Math.min(500, zoomLevel + 10);
        setZoomLevel(newZoom);
        
        // Calculate new barSpacing based on zoomLevel (100% = 10px)
        const newBarSpacing = (newZoom / 100) * 10;
        chartRef.current.timeScale().applyOptions({ barSpacing: newBarSpacing });
    }, [zoomLevel, setZoomLevel]);

    const handleZoomOut = useCallback(() => {
        if (!chartRef.current) return;
        const newZoom = Math.max(10, zoomLevel - 10);
        setZoomLevel(newZoom);
        
        const newBarSpacing = (newZoom / 100) * 10;
        chartRef.current.timeScale().applyOptions({ barSpacing: newBarSpacing });
    }, [zoomLevel, setZoomLevel]);

    const handleResetView = useCallback(() => {
        if (!chartRef.current) return;
        setZoomLevel(100);
        chartRef.current.timeScale().applyOptions({ barSpacing: 10 });
        chartRef.current.timeScale().scrollToRealtime();
        addToast({ type: 'info', title: 'View Reset', message: 'Chart zoom and position restored.', duration: 1500 });
    }, [setZoomLevel, addToast]);


    // Tools State
    const [activeTool, setActiveTool] = useState<ToolType>('cursor');
    const [isLocked, setIsLocked] = useLocalStorage<boolean>('jfx_backtest_locked', false);
    const [drawings, setDrawings] = useLocalStorage<Drawing[]>('jfx_backtest_drawings', []);
    const [toolDefaults, setToolDefaults] = useLocalStorage<Record<string, any>>('jfx_tool_defaults', {
        trendline: { color: '#2962ff', strokeWidth: 1, strokeStyle: 'solid' },
        ray: { color: '#2962ff', strokeWidth: 1, strokeStyle: 'solid' },
        arrow: { color: '#2962ff', strokeWidth: 1, strokeStyle: 'solid' },
        rect: { color: '#2962ff', strokeWidth: 1, strokeStyle: 'solid' },
        vertical: { color: '#2962ff', strokeWidth: 1, strokeStyle: 'solid' },
        horizontal: { color: '#2962ff', strokeWidth: 1, strokeStyle: 'solid' },
        long: { color: '#10b981', strokeWidth: 1, strokeStyle: 'solid', rr2: 2, rr3: 3 },
        short: { color: '#ef4444', strokeWidth: 1, strokeStyle: 'solid', rr2: 2, rr3: 3 },
        fib: { color: '#2962ff', strokeWidth: 1, strokeStyle: 'solid' },
        channel: { color: '#2962ff', strokeWidth: 1, strokeStyle: 'solid' },
        text: { color: '#2962ff', fontSize: 14 },
    });
    const [currentDrawing, setCurrentDrawing] = useState<Drawing | null>(null);
    const [mousePos, setMousePos] = useState<{ x: number, y: number } | null>(null);
    const [magnetMode, setMagnetMode] = useLocalStorage<boolean>('jfx_backtest_magnet', false);
    const [currentColor, setCurrentColor] = useLocalStorage<string>('jfx_backtest_color', '#2962ff');
    // Selection & Edit State
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const selectedDrawingId = selectedIds.length ? selectedIds[selectedIds.length - 1] : null;
    const [stickyMode, setStickyMode] = useLocalStorage<boolean>('jfx_tool_sticky', false);
    const [snapIndicator, setSnapIndicator] = useState<{ x: number, y: number } | null>(null);
    const [drawingSettings, setDrawingSettings] = useState<{ x: number, y: number, id: string } | null>(null);


    const [hoveredDrawingId, setHoveredDrawingId] = useState<string | null>(null);
    const [dragState, setDragState] = useState<{ drawingId: string, handle: 'p1' | 'p2' | 'move' | 'target' | 'stop' | 'entry' } | null>(null);
    const [dragStartPos, setDragStartPos] = useState<{ time: number, price: number, logical?: number } | null>(null);

    const selectedDrawing = useMemo(() => drawings.find(d => d.id === selectedDrawingId) || null, [drawings, selectedDrawingId]);
    const currentStrokeWidth = selectedDrawing?.strokeWidth || toolDefaults[activeTool]?.strokeWidth || 1;
    const currentStrokeStyle = selectedDrawing?.strokeStyle || toolDefaults[activeTool]?.strokeStyle || 'solid';
    const currentToolbarColor = selectedDrawing?.color || currentColor || toolDefaults[activeTool]?.color || '#2962ff';

    const [chartViewState, setChartViewState] = useLocalStorage<any>(`jfx_backtest_viewstate_${symbol}_${timeframe}`, null);

    const handleViewStateChange = useCallback((state: any) => {
        setChartViewState(state);
        // Sync zoomLevel percentage (100% = 10px scaleX)
        if (state.scaleX !== undefined) {
            const newZoom = Math.round((state.scaleX / 10) * 100);
            if (newZoom !== zoomLevel) {
                setZoomLevel(newZoom);
            }
        }
    }, [zoomLevel, setZoomLevel, setChartViewState, symbol, timeframe]);

    // Toolbar State (docked V2: left rail or top bar — no free-floating drag).
    // V1's fixed+drag overlay forced the chart canvas to recomposite every
    // pointermove (shadow-2xl layer over a GPU-resident canvas + backdrop-blur
    // churn), which is what made dragging feel slow/laggy. V2 is a static
    // flex sibling of the chart: zero window listeners, zero transforms,
    // zero overlap — the chart lays out once beside it and never repaints
    // because of the toolbar.
    // Stable toolbar props (perf): BacktestLab re-renders on every
    // chart mousemove (mousePos) and replay tick. Fresh inline props defeated
    // the toolbar's React.memo, re-rendering 25+ buttons per mousemove and
    // saturating the main thread. These stay referentially stable, so the
    // toolbar only renders when something it displays actually changes.
    const [toolbarOrientation, setToolbarOrientation] = useLocalStorage<'horizontal' | 'vertical'>('jfx_backtest_toolbar_orientation_v2', 'vertical');
    const toggleMagnetModeCb = useCallback(() => setMagnetMode((v: boolean) => !v), [setMagnetMode]);
    const toggleLockedCb = useCallback(() => setIsLocked((v: boolean) => !v), [setIsLocked]);
    const toggleToolbarOrientationCb = useCallback(() => setToolbarOrientation(prev => (prev === 'horizontal' ? 'vertical' : 'horizontal')), [setToolbarOrientation]);

// Replay Modes
    const [isSelectBarMode, setIsSelectBarMode] = useState(false);
    // TradingView-style replay cut: draggable vertical selector snapped to bar index
    const [selectBarIndex, setSelectBarIndex] = useState<number | null>(null);

    // Keep selector anchored when entering select-bar mode
    useEffect(() => {
        if (isSelectBarMode) {
            setSelectBarIndex(currentIndex);
        } else {
            setSelectBarIndex(null);
        }
    }, [isSelectBarMode]);
    // Keep selector clamped when data length changes
    useEffect(() => {
        if (isSelectBarMode && selectBarIndex !== null && allData.length > 0) {
            if (selectBarIndex < 0) setSelectBarIndex(0);
            if (selectBarIndex >= allData.length) setSelectBarIndex(allData.length - 1);
        }
    }, [allData.length]);
    const [isTFMenuOpen, setIsTFMenuOpen] = useState(false);
    const [isSourceMenuOpen, setIsSourceMenuOpen] = useState(false);
    const [isHistoryFetchOpen, setIsHistoryFetchOpen] = useState(false);

    const [contextMenu, setContextMenu] = useState<{ x: number, y: number, drawing: Drawing } | null>(null);
    const [clipboard, setClipboard] = useState<Drawing | null>(null);

    const resetDrawingInteractionState = useCallback(() => {
        setSelectedIds([]);
        setHoveredDrawingId(null);
        setCurrentDrawing(null);
        setContextMenu(null);
        setClipboard(null);
        setDragState(null);
        setDragStartPos(null);
    }, []);

// Undo/Redo State
    const [historyStates, setHistoryStates] = useLocalStorage<Drawing[][]>('jfx_backtest_drawing_states', []);
    const [historyPointer, setHistoryStep] = useLocalStorage<number>('jfx_backtest_drawing_pointer', -1);
    const historyStatesRef = useRef<Drawing[][]>([]);
    const historyPointerRef = useRef(-1);

    const [isImporting, setIsImporting] = useState(false);
    const importTimeoutRef = useRef<number | null>(null);

useEffect(() => {
        historyStatesRef.current = historyStates;
    }, [historyStates]);

    useEffect(() => {
        historyPointerRef.current = historyPointer;
    }, [historyPointer]);

    // Only persist for cache mode (import json / recent session), not for live sync
    useEffect(() => {
        if (dataSource === 'live') {
            setHistory([]);
            setHistoryStates([]);
            setHistoryStep(-1);
        }
    }, [dataSource]);

    useEffect(() => {
        return () => {
            if (importTimeoutRef.current !== null) {
                window.clearTimeout(importTimeoutRef.current);
            }
        };
    }, []);

    const centerChart = useCallback(() => {
        if (!chartRef.current) return;
        chartRef.current.timeScale().fitContent();
    }, []);

    // Persistent incremental history: fetched bars are merged into the store
    // (dedupe by bar open time) so deep history accumulates across sessions
    // instead of being replaced by each fetch window.
    const saveToLocalCache = useCallback((data: any[], overrideSymbol?: string, overrideTimeframe?: string) => {
        try {
            const activeSymbol = overrideSymbol || symbol;
            const activeTF = overrideTimeframe || timeframe;
            const merged = mergeBars(loadSeries(activeSymbol, activeTF), (Array.isArray(data) ? data : []) as Candle[]);
            if (merged.length === 0) return;
            saveSeries(activeSymbol, activeTF, merged);
            // Legacy global blob used by the welcome-screen restore.
            localStorage.setItem('jfx_backtest_cached_chart', JSON.stringify({
                data: optimizeCandleData(merged),
                index: Math.min(merged.length - 1, 50)
            }));
        } catch (e) {
            console.error('Failed to cache data', e);
        }
    }, [symbol, timeframe]);

    // Staleness never blocks display: any stored series renders instantly and
    // the network only ever tops up bars newer than the last saved one.
    const loadFromLocalCache = useCallback((overrideSymbol?: string, overrideTimeframe?: string, options?: { notify?: boolean, cursorTime?: number | null }) => {
        const activeSymbol = overrideSymbol || symbol;
        const activeTF = overrideTimeframe || timeframe;
        const data = loadSeries(activeSymbol, activeTF);
        if (!data) return false;

        setAllData(data);
        // TradingView-style: land on the same market moment the user
        // was looking at, not blindly on bar 50.
        const mappedIdx = timeToNearestBarIndex(data, options?.cursorTime) ?? Math.min(data.length - 1, 50);
        setCurrentIdx(mappedIdx);
        // Persist immediately so the restore effect cannot clobber
        // this with a stale index from a previous session.
        localStorage.setItem(getReplayIndexKey(activeSymbol, activeTF), String(mappedIdx));
        setDataSource('cache');
        localStorage.setItem('jfx_backtest_cached_chart', JSON.stringify({ data, index: Math.min(data.length - 1, 50) }));
        setDrawings(prev => stripLogicalAnchors(prev));
        setHistory([]);
        historyStatesRef.current = [];
        historyPointerRef.current = -1;
        setHistoryStates([]);
        setHistoryStep(-1);
        resetDrawingInteractionState();
        if (options?.notify !== false) {
            addToast({ type: 'info', title: 'Loaded from History', message: `Restored ${data.length} stored bars for ${activeSymbol}` });
        }
        return true;
    }, [symbol, timeframe, setAllData, setCurrentIdx, setDataSource, addToast]);

    // Incremental top-up: fetch ONLY bars at/after the last saved bar and
    // merge them into the persistent store. Returns the merged series and how
    // many bars were added, or null when nothing is stored / nothing is new /
    // the request failed — callers keep their current chart state then.
    const ctraderTopUpInFlight = useRef<Set<string>>(new Set());
    const topUpCtraderSeries = useCallback(async (activeSymbol?: string, activeTF?: string): Promise<{ merged: Candle[]; added: number } | null> => {
        const sym = activeSymbol || symbol;
        const tf = activeTF || timeframe;
        if (!sym || !tf) return null;
        const key = `${sym}_${tf}`;
        if (ctraderTopUpInFlight.current.has(key)) return null;
        const meta = peekMeta(sym, tf);
        if (!meta) return null;
        ctraderTopUpInFlight.current.add(key);
        try {
            const accounts = await getCtraderAccounts();
            const savedAccountId = getSelectedAccountId();
            const account = accounts.find(a => a.ctidTraderAccountId === savedAccountId) || accounts[0];
            if (!account) return null;
            // Inclusive fromTimestamp so the still-open live bar gets its
            // final values; 300 bars comfortably covers any short absence.
            const fresh = await fetchCtraderCandles(account.ctidTraderAccountId, sym, tf, 300, account.isDemo, 2, meta.lastTime * 1000);
            const existing = loadSeries(sym, tf) || [];
            const merged = mergeBars(existing, fresh);
            if (merged.length === 0) return null;
            saveSeries(sym, tf, merged);
            return { merged, added: merged.length - existing.length };
        } catch { /* silent — background sync */ return null; }
        finally { ctraderTopUpInFlight.current.delete(key); }
    }, [symbol, timeframe]);

    // Shared-store top-up: same contract as topUpCtraderSeries but reads the
    // server-harvested candle store, so it works with NO personal cTrader
    // connection. Returns null when nothing is stored / nothing new / failed.
    const sharedTopUpInFlight = useRef<Set<string>>(new Set());
    const topUpSharedSeries = useCallback(async (activeSymbol?: string, activeTF?: string): Promise<{ merged: Candle[]; added: number } | null> => {
        const sym = activeSymbol || symbol;
        const tf = activeTF || timeframe;
        if (!sym || !tf) return null;
        const key = `shared_${sym}_${tf}`;
        if (sharedTopUpInFlight.current.has(key)) return null;
        const meta = peekMeta(sym, tf);
        if (!meta) return null;
        sharedTopUpInFlight.current.add(key);
        try {
            const fresh = await fetchSharedCandles(sym, tf, meta.lastTime);
            if (!fresh) return null;
            const existing = loadSeries(sym, tf) || [];
            const merged = mergeBars(existing, fresh);
            if (merged.length === 0) return null;
            saveSeries(sym, tf, merged);
            return { merged, added: merged.length - existing.length };
        } catch { /* silent — background sync */ return null; }
        finally { sharedTopUpInFlight.current.delete(key); }
    }, [symbol, timeframe]);

    // TradingView-instant timeframe switching: after a successful cTrader load,
    // backfill every standard timeframe in the background. Series already in
    // the persistent store only receive an incremental top-up; brand-new TFs
    // are seeded with a full fetch. Subsequent switches render from the store
    // on the same tick instead of waiting on the network.
    const ctraderPrefetchInFlight = useRef<Set<string>>(new Set());
    const backfillCtraderTimeframes = useCallback((baseSymbol?: string) => {
        const sym = baseSymbol || symbol;
        if (!sym) return;
        BACKTEST_TFS.forEach((tf) => {
            const key = `${sym}_${tf}`;
            if (ctraderPrefetchInFlight.current.has(key)) return;
            const meta = peekMeta(sym, tf);
            // Fresh within ~3 intervals → nothing to do.
            if (meta && (Date.now() / 1000 - meta.lastTime) < 3 * (BACKTEST_TF_SECONDS[tf] || 3600)) return;
            ctraderPrefetchInFlight.current.add(key);
            window.setTimeout(async () => {
                try {
                    if (await topUpSharedSeries(sym, tf)) return;
                    if (await topUpCtraderSeries(sym, tf)) return;
                    // Nothing stored yet → seed this timeframe from the shared
                    // store first (no auth needed); personal cTrader only as a
                    // fallback for pairs the harvester hasn't reached.
                    if (!peekMeta(sym, tf)) {
                        const shared = await fetchSharedCandles(sym, tf);
                        if (shared && shared.length > 0) { saveToLocalCache(shared, sym, tf); return; }
                        const accounts = await getCtraderAccounts();
                        const savedAccountId = getSelectedAccountId();
                        const account = accounts.find(a => a.ctidTraderAccountId === savedAccountId) || accounts[0];
                        if (!account) return;
                        const candles = await fetchCtraderCandles(account.ctidTraderAccountId, sym, tf, 500, account.isDemo, 2);
                        if (candles && candles.length > 0) saveToLocalCache(candles, sym, tf);
                    }
                } catch { /* silent — background warm-up only */ }
                finally {
                    ctraderPrefetchInFlight.current.delete(key);
                }
            }, 400);
        });
    }, [symbol, topUpCtraderSeries, topUpSharedSeries, saveToLocalCache]);

    const handleDownloadData = () => {
        if (allData.length === 0) return;
        const blob = new Blob([JSON.stringify(allData)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `jfx_data_${symbol}_${timeframe}_${Date.now()}.json`;
        a.click();
        URL.revokeObjectURL(url);
        addToast({ type: 'success', title: 'Data Exported', message: `Saved ${allData.length} bars to file.` });
    };

    const validateOHLC = (item: any): boolean => {
        return (
            item &&
            typeof item.time === 'number' &&
            typeof item.open === 'number' &&
            typeof item.high === 'number' &&
            typeof item.low === 'number' &&
            typeof item.close === 'number' &&
            item.high >= item.low &&
            item.high >= item.open &&
            item.high >= item.close &&
            item.low <= item.open &&
            item.low <= item.close
        );
    };

    const handleImportFile = (file: File) => {
        if (!file) return;
        if (importTimeoutRef.current !== null) {
            window.clearTimeout(importTimeoutRef.current);
            importTimeoutRef.current = null;
        }
        setIsImporting(true);
        const reader = new FileReader();
        reader.onload = (event) => {
            try {
                const data = JSON.parse(event.target?.result as string);
                if (!Array.isArray(data)) {
                    setIsImporting(false);
                    addToast({ type: 'error', title: 'Import Failed', message: 'Data must be an array of OHLC bars.' });
                    return;
                }
                if (data.length === 0) {
                    setIsImporting(false);
                    addToast({ type: 'error', title: 'Import Failed', message: 'Array is empty.' });
                    return;
                }
                const validData = data.filter(validateOHLC);
                if (validData.length === 0) {
                    setIsImporting(false);
                    addToast({ type: 'error', title: 'Import Failed', message: 'No valid OHLC bars found. Expected: {time, open, high, low, close}' });
                    return;
                }
                if (validData.length < data.length) {
                    addToast({ type: 'warning', title: 'Skipped Invalid', message: `${data.length - validData.length} invalid bars ignored.` });
                }
                importTimeoutRef.current = window.setTimeout(() => {
                    setIsPlaying(false);
setAllData(validData);
                    setCurrentIdx(Math.min(validData.length - 1, 50));
                    setDataSource('cache');
                    localStorage.setItem('jfx_backtest_cached_chart', JSON.stringify({ data: validData, index: Math.min(validData.length - 1, 50) }));
                    setShowWelcome(false);
                    setDrawings(prev => stripLogicalAnchors(prev));
                    setHistory([]);
                    historyStatesRef.current = [];
                    historyPointerRef.current = -1;
                    setHistoryStates([]);
                    setHistoryStep(-1);
                    resetDrawingInteractionState();
                    setIsImporting(false);
                    importTimeoutRef.current = null;
                    addToast({ type: 'success', title: 'Data Imported', message: `Loaded ${validData.length} bars from file.` });
                }, 800);
            } catch (err) {
                setIsImporting(false);
                addToast({ type: 'error', title: 'Import Failed', message: 'Invalid JSON file format.' });
            }
        };
        reader.onerror = () => {
            setIsImporting(false);
            addToast({ type: 'error', title: 'Read Failed', message: 'Could not read file.' });
        };
        reader.readAsText(file);
    };

    const handleFetchMT5Data = useCallback(async (overrideSymbol?: string, overrideTimeframe?: string) => {
        setIsPlaying(false);
        const seq = ++activeFetchSeqRef.current;
        const activeSymbol = overrideSymbol || symbol;
        const activeTF = overrideTimeframe || timeframe;
        beginChartLoading(`${activeSymbol} · ${activeTF}`);

        // TradingView keeps the visible time range when switching timeframes.
        // Capture it so drawings stay on screen after the new data loads, and
        // capture the replay cursor's bar time so the cursor lands on the same
        // market moment instead of jumping to bar 50 / the last bar (which
        // orphans drawings off-screen and reveals future bars).
        const isTimeframeSwitch = Boolean(overrideTimeframe) && overrideTimeframe !== timeframe && (!overrideSymbol || overrideSymbol === symbol);
        const prevVisibleRange = isTimeframeSwitch
            ? (chartRef.current?.timeScale().getVisibleRange?.() as { from: number; to: number } | null) ?? null
            : null;
        const prevCursorTime = isTimeframeSwitch ? allData[currentIndex]?.time ?? null : null;

        try {
            const { data } = await fetchData(overrideSymbol, overrideTimeframe);
            if (seq !== activeFetchSeqRef.current) return;
            setHistory([]);
            setDrawings(prev => stripLogicalAnchors(prev));
            historyStatesRef.current = [];
            historyPointerRef.current = -1;
            setHistoryStates([]);
            setHistoryStep(-1);
            resetDrawingInteractionState();
            saveToLocalCache(data, overrideSymbol, overrideTimeframe);
            setDataSource('live');
            setActiveSource('mt5');
            setShowWelcome(false);
            if (prevVisibleRange) {
                // Keep the replay cursor pinned to the same market moment so
                // drawings around it stay exactly where the user left them.
                const mappedCursor = timeToNearestBarIndex(data, prevCursorTime) ?? data.length - 1;
                setCurrentIdx(mappedCursor);
                localStorage.setItem(getReplayIndexKey(activeSymbol, activeTF), String(mappedCursor));
                window.setTimeout(() => {
                    chartRef.current?.timeScale().setVisibleRange?.({ from: prevVisibleRange.from, to: prevVisibleRange.to });
                }, 0);
            } else if (isTimeframeSwitch && prevCursorTime !== null) {
                const mappedCursor = timeToNearestBarIndex(data, prevCursorTime);
                if (mappedCursor !== null) {
                    setCurrentIdx(mappedCursor);
                    localStorage.setItem(getReplayIndexKey(activeSymbol, activeTF), String(mappedCursor));
                }
            }
            addToast({ type: 'success', title: 'Data Synced', message: `Loaded ${data.length} bars for ${activeSymbol}` });
        } catch (err: any) {
            const cached = loadFromLocalCache(overrideSymbol, overrideTimeframe, { notify: false });
            setShowWelcome(false);
            if (cached) {
                addToast({
                    type: 'warning',
                    title: 'Bridge Offline',
                    message: `Loaded cached data for ${activeSymbol} ${activeTF}.`
                });
                return;
            }
            // Shared candle store fallback: when MT5 can't serve the chart
            // (bridge offline) and nothing is cached locally, try the
            // server-harvested store before giving up. This lets users who
            // never connected cTrader browse charts seamlessly — and silently
            // switches the active source to cTrader for subsequent loads.
            const sharedFull = seq === activeFetchSeqRef.current
                ? await fetchSharedCandles(activeSymbol, activeTF)
                : null;
            if (seq !== activeFetchSeqRef.current) return;
            if (sharedFull && sharedFull.length > 0) {
                saveToLocalCache(sharedFull, activeSymbol, activeTF);
                setCurrentIdx(Math.min(sharedFull.length - 1, 50));
                setAllData(sharedFull);
                setDataSource('ctrader');
                setActiveSource('ctrader');
                setShowWelcome(false);
                window.setTimeout(() => backfillCtraderTimeframes(activeSymbol), 1200);
                addToast({
                    type: 'info',
                    title: 'Loaded from Shared History',
                    message: `MT5 unavailable — loaded ${sharedFull.length} bars for ${activeSymbol} (${activeTF}) from the shared candle history.`
                });
            } else {
                // Both MT5 and the shared store missed — say so explicitly.
                // MT5 is only an opt-in fallback now (shared/cTrader is
                // primary), so the message must not imply MT5 is required.
                const explicitMt5 = activeSource === 'mt5';
                addToast({
                    type: 'error',
                    title: explicitMt5 ? 'MT5 Sync Failed' : 'History Unavailable',
                    message: explicitMt5
                        ? `MT5 Bridge is offline and shared history has no bars for ${activeSymbol} ${activeTF}. Start the JournalFX Bridge app or pick another pair.`
                        : `No bars for ${activeSymbol} ${activeTF} — cache empty, shared history empty, MT5 Bridge offline.`
                });
            }
        } finally {
            if (seq === activeFetchSeqRef.current) endChartLoading();
        }
    }, [fetchData, addToast, saveToLocalCache, loadFromLocalCache, symbol, timeframe, activeSource, setActiveSource, allData, currentIndex, beginChartLoading, endChartLoading, backfillCtraderTimeframes]);

    const handleFetchCtraderData = useCallback(async (
        overrideSymbol?: string, 
        overrideTimeframe?: string,
        customOptions?: {
            fromTimestamp?: number;
            toTimestamp?: number;
            count?: number;
            startAtFirstBar?: boolean;
        }
    ) => {
        setIsPlaying(false);
        const seq = ++activeFetchSeqRef.current;
        const activeSymbol = overrideSymbol || symbol;
        const activeTF = overrideTimeframe || timeframe;
        setIsCtraderFetching(true);

        const hasCustomFilter = Boolean(customOptions?.fromTimestamp || customOptions?.toTimestamp);
        // TradingView keeps the visible time range when switching timeframes:
        // capture it so the new timeframe loads the same window and drawings
        // stay pinned on screen. Also capture the replay cursor's bar time so
        // the cursor lands on the same market moment instead of bar 50 / the
        // last bar (which pushes drawings off-screen and reveals future bars).
        const isTimeframeSwitch = !hasCustomFilter && Boolean(overrideTimeframe) && overrideTimeframe !== timeframe && (!overrideSymbol || overrideSymbol === symbol);
        const prevVisibleRange = isTimeframeSwitch
            ? (chartRef.current?.timeScale().getVisibleRange?.() as { from: number; to: number } | null) ?? null
            : null;
        const prevCursorTime = isTimeframeSwitch ? allData[currentIndex]?.time ?? null : null;
        // Check local history first: any stored series renders instantly so
        // candles flip immediately, then the network below only tops up bars
        // newer than the last saved one.
        const cached = !hasCustomFilter ? loadFromLocalCache(activeSymbol, activeTF, { notify: false, cursorTime: prevCursorTime }) : null;
        if (cached) {
            setDataSource('ctrader');
            setShowWelcome(false);
        } else if (!hasCustomFilter && !showWelcome) {
            // No stored series: the chart would otherwise keep showing stale
            // bars (or nothing) with zero feedback while cTrader responds.
            // Arm the dimmed "Loading SYM · TF" overlay (delayed so quick
            // responses never flash it).
            beginChartLoading(`${activeSymbol} · ${activeTF}`);
        }

        try {
            // -----------------------------------------------------------------
            // Shared candle store FIRST: works with no personal cTrader
            // connection at all. Only fall back to the personal cTrader flow
            // when the shared store can't serve this series.
            // -----------------------------------------------------------------
            let servedFromShared = false;
            if (!hasCustomFilter) {
                const toppedShared = await topUpSharedSeries(activeSymbol, activeTF);
                if (seq !== activeFetchSeqRef.current) return;
                if (toppedShared && toppedShared.added > 0) {
                    setAllData(toppedShared.merged);
                    setCurrentIdx(prev => Math.min(prev, toppedShared.merged.length - 1));
                    setDataSource('ctrader');
                    setActiveSource('ctrader');
                    setShowWelcome(false);
                    endChartLoading?.();
                    setIsCtraderFetching(false);
                    window.setTimeout(() => backfillCtraderTimeframes(activeSymbol), 1200);
                    servedFromShared = true;
                } else {
                    // Nothing stored locally yet → try a FULL shared-series load.
                    const sharedFull = await fetchSharedCandles(activeSymbol, activeTF);
                    if (seq !== activeFetchSeqRef.current) return;
                    if (sharedFull && sharedFull.length > 0) {
                        saveToLocalCache(sharedFull, activeSymbol, activeTF);
                        setCurrentIdx(Math.min(sharedFull.length - 1, 50));
                        setAllData(sharedFull);
                        setDataSource('ctrader');
                        setActiveSource('ctrader');
                        setShowWelcome(false);
                        endChartLoading?.();
                        setIsCtraderFetching(false);
                        window.setTimeout(() => backfillCtraderTimeframes(activeSymbol), 1200);
                        servedFromShared = true;
                    }
                }
            }
            if (servedFromShared) return;

            if (!isCtraderAuthenticated()) {
                // Try a silent refresh first (covers returning from the OAuth
                // flow where the refresh token lives in an httpOnly cookie).
                try { await refreshCtraderToken(); } catch { /* keep status */ }
                if (!isCtraderAuthenticated()) {
                    setShowCtraderAuthModal(true);
                    addToast({
                        type: 'warning',
                    title: 'cTrader Auth Required',
                    message: 'Please connect your cTrader account first.'
                });
                return;
                }
            }

            const accounts = await getCtraderAccounts();
            if (seq !== activeFetchSeqRef.current) return; // a newer pair/TF load superseded this one
            if (!accounts || accounts.length === 0) {
                setShowCtraderAuthModal(true);
                addToast({
                    type: 'error',
                    title: 'No cTrader Accounts',
                    message: 'No active cTrader accounts found for this profile.'
                });
                return;
            }

            const savedAccountId = getSelectedAccountId();
            const account = accounts.find(a => a.ctidTraderAccountId === savedAccountId) || accounts[0];

            // Incremental fast path: a stored series only receives bars newer
            // than its last saved bar. Full fetches happen exclusively when
            // nothing is stored (or the caller asked for a specific window).
            let candles: Candle[] | null = null;
            let incremental = false;
            let addedCount = 0;
            if (!hasCustomFilter) {
                const topped = await topUpCtraderSeries(activeSymbol, activeTF);
                if (seq !== activeFetchSeqRef.current) return;
                if (topped && topped.added > 0) {
                    candles = topped.merged;
                    incremental = true;
                    addedCount = topped.added;
                }
            }

            if (!candles) {
                // When preserving the visible window, fetch enough bars to cover it
                // (cTrader returns bars within the from/to range, capped by count).
                const candleCount = customOptions?.count || (prevVisibleRange ? 5000 : 500);
                const rangeFromMs = customOptions?.fromTimestamp ?? (prevVisibleRange ? prevVisibleRange.from * 1000 : undefined);
                const rangeToMs = customOptions?.toTimestamp ?? (prevVisibleRange ? prevVisibleRange.to * 1000 : undefined);
                candles = await fetchCtraderCandles(
                    account.ctidTraderAccountId,
                    activeSymbol,
                    activeTF,
                    candleCount,
                    account.isDemo,
                    3,
                    rangeFromMs,
                    rangeToMs
                );
                if (seq !== activeFetchSeqRef.current) return;
            }

            if (!candles || candles.length === 0) {
                if (!cached) {
                    addToast({
                        type: 'warning',
                        title: 'No cTrader Bars',
                        message: `No trendbars returned for ${activeSymbol} ${activeTF} for the selected period.`
                    });
                }
                return;
            }

            setAllData(candles);
            if (incremental) {
                // Tail append only: existing bar indices did not move, so the
                // replay cursor, drawings and undo history stay exactly where
                // the user left them.
                setCurrentIdx(prev => Math.min(prev, candles!.length - 1));
            } else {
                // Keep the replay cursor pinned to the same market moment so the
                // drawings around it stay exactly where the user left them.
                const mappedCursor = isTimeframeSwitch ? timeToNearestBarIndex(candles, prevCursorTime) : null;
                if (mappedCursor !== null) {
                    setCurrentIdx(mappedCursor);
                    localStorage.setItem(getReplayIndexKey(activeSymbol, activeTF), String(mappedCursor));
                } else if (prevVisibleRange) {
                    // Show every fetched bar, then restore the same visible window
                    setCurrentIdx(candles.length - 1);
                } else if (customOptions?.startAtFirstBar) {
                    setCurrentIdx(Math.min(50, candles.length - 1));
                } else if (!cached) {
                    setCurrentIdx(Math.min(candles.length - 1, 50));
                }
                if (prevVisibleRange) {
                    window.setTimeout(() => {
                        chartRef.current?.timeScale().setVisibleRange?.({ from: prevVisibleRange.from, to: prevVisibleRange.to });
                    }, 0);
                }
                setHistory([]);
                setDrawings(prev => stripLogicalAnchors(prev));
                historyStatesRef.current = [];
                historyPointerRef.current = -1;
                setHistoryStates([]);
                setHistoryStep(-1);
                resetDrawingInteractionState();
            }
            saveToLocalCache(candles, activeSymbol, activeTF);
            setDataSource('ctrader');
            setActiveSource('ctrader');
            setShowWelcome(false);
            // Backfill the other timeframes in the background so the next
            // switch is instant.
            if (!hasCustomFilter) {
                window.setTimeout(() => backfillCtraderTimeframes(activeSymbol), 1200);
            }

            if (incremental) {
                addToast({
                    type: 'info',
                    title: 'History Synced',
                    message: `Added ${addedCount} new bar${addedCount === 1 ? '' : 's'} to ${activeSymbol} ${activeTF}.`
                });
            } else {
                const firstDate = candles[0]?.time ? new Date(candles[0].time * 1000).toLocaleDateString() : '';
                const lastDate = candles[candles.length - 1]?.time ? new Date(candles[candles.length - 1].time * 1000).toLocaleDateString() : '';
                const rangeStr = firstDate && lastDate ? ` (${firstDate} – ${lastDate})` : '';

                addToast({
                    type: 'success',
                    title: 'cTrader Data Loaded',
                    message: `Loaded ${candles.length} historical bars for ${activeSymbol} (${activeTF})${rangeStr}.`
                });
            }
        } catch (err: any) {
            if (!cached && seq === activeFetchSeqRef.current) {
                addToast({
                    type: 'error',
                    title: 'cTrader Fetch Failed',
                    message: err?.message || 'Could not fetch historical candles from cTrader.'
                });
            }
        } finally {
            // Only the newest request may clear the shared flags; an older
            // abandoned response must not dismiss the newer one's feedback.
            if (seq === activeFetchSeqRef.current) {
                setIsCtraderFetching(false);
                endChartLoading();
            }
        }
    }, [symbol, timeframe, allData, currentIndex, setAllData, setCurrentIdx, saveToLocalCache, loadFromLocalCache, setDataSource, setActiveSource, setShowWelcome, showWelcome, resetDrawingInteractionState, addToast, topUpCtraderSeries, topUpSharedSeries, backfillCtraderTimeframes, beginChartLoading, endChartLoading]);

    const handleApplyCtraderDatePreset = (daysAgo: number) => {
        const d = new Date();
        d.setDate(d.getDate() - daysAgo);
        setCtraderFetchDate(d.toISOString().slice(0, 10));
        setCtraderFetchTime('00:00');
    };

    const handleExecuteCtraderDateFetch = () => {
        let fromTimestamp: number | undefined;

        if (ctraderFetchDate) {
            const parsed = new Date(`${ctraderFetchDate}T${ctraderFetchTime || '00:00'}:00`);
            fromTimestamp = !isNaN(parsed.getTime()) ? parsed.getTime() : undefined;
        }

        if (ctraderFetchSymbol !== symbol) {
            setSymbol(ctraderFetchSymbol);
        }
        if (ctraderFetchTimeframe !== timeframe) {
            setTimeframe(ctraderFetchTimeframe);
        }

        handleFetchCtraderData(ctraderFetchSymbol, ctraderFetchTimeframe, {
            fromTimestamp,
            count: ctraderFetchCount,
            startAtFirstBar: ctraderStartReplayAtFirst
        });
    };

    // Switches the active data source in the top bar and syncs from it.
    const handleSourceSelect = useCallback((source: 'mt5' | 'ctrader') => {
        setActiveSource(source);
        if (source === 'mt5') {
            handleFetchMT5Data();
        } else {
            handleFetchCtraderData();
        }
    }, [setActiveSource, handleFetchMT5Data, handleFetchCtraderData]);

    const handleFetchActiveSourceData = useCallback(async (overrideSymbol?: string, overrideTimeframe?: string) => {
        if (activeSource === 'ctrader') {
            return handleFetchCtraderData(overrideSymbol, overrideTimeframe);
        }
        // MT5 is an explicit opt-in fallback only. When the bridge isn't
        // confirmed online, serve shared/cTrader history instead of failing
        // with "MT5 Sync Failed" for users who never chose MT5.
        if (bridgeStatus !== 'online') {
            return handleFetchCtraderData(overrideSymbol, overrideTimeframe);
        }
        return handleFetchMT5Data(overrideSymbol, overrideTimeframe);
    }, [activeSource, bridgeStatus, handleFetchCtraderData, handleFetchMT5Data]);

    // ---- Start Screen wiring ------------------------------------------------
    // Cached series snapshot for the "Continue where you left off" cards;
    // re-read whenever the Start Screen becomes visible.
    const [cachedSeries, setCachedSeries] = useState<CachedSeriesInfo[]>([]);
    useEffect(() => {
        if (showWelcome) setCachedSeries(listCachedSeries());
    }, [showWelcome]);

    const handleConnectCtrader = useCallback(async () => {
        try {
            const { getAuthorizeUrl } = await import('../services/ctraderService');
            const { openExternalUrl } = await import('../lib/capacitor');
            await openExternalUrl(getAuthorizeUrl());
        } catch (err: any) {
            addToast({
                type: 'error',
                title: 'cTrader Not Configured',
                message: err?.message || 'Failed to initiate cTrader connection.'
            });
        }
    }, [addToast]);

    // Resume a locally cached series instantly (no network), restoring the
    // replay cursor saved for that symbol/timeframe.
    const handleResumeFromCache = useCallback((resumeSymbol: string, resumeTf: string) => {
        const ok = loadFromLocalCache(resumeSymbol, resumeTf, { notify: false });
        if (!ok) return;
        const saved = localStorage.getItem(getReplayIndexKey(resumeSymbol, resumeTf));
        if (saved) {
            const idx = parseInt(saved);
            if (!isNaN(idx) && idx >= 0) setCurrentIdx(idx);
        }
        setSymbol(resumeSymbol);
        setTimeframe(resumeTf);
        setShowWelcome(false);
        addToast({ type: 'info', title: 'Session Resumed', message: `Restored cached ${resumeSymbol} ${resumeTf}. Use refresh to top up latest bars.` });
    }, [loadFromLocalCache, setCurrentIdx, setSymbol, setTimeframe, addToast]);

    // One-click start from the Start Screen: the shared candle store serves
    // every pair, so no explicit source choice is needed anymore.
    const handleStartFresh = useCallback((startSymbol: string, startTf: string) => {
        setSymbol(startSymbol);
        setTimeframe(startTf);
        setShowWelcome(false);
        handleFetchCtraderData(startSymbol, startTf);
    }, [setSymbol, setTimeframe, handleFetchCtraderData]);
    // --------------------------------------------------------------------------

    const handleUpdateData = useCallback(async () => {
        // Shared/cTrader is primary. MT5 refresh only runs when explicitly
        // selected AND the bridge is confirmed online; otherwise top up from
        // shared history so refresh never surfaces "MT5 Sync Failed".
        if (activeSource === 'ctrader' || bridgeStatus !== 'online') {
            return handleFetchCtraderData();
        }
        if (allData.length === 0) return handleFetchMT5Data();
        setIsPlaying(false);
        try {
            const { data } = await fetchData();
            saveToLocalCache(data);
            setDataSource('live');
            setActiveSource('mt5');
            addToast({ type: 'success', title: 'Data Updated', message: 'Latest bars synced from MT5' });
        } catch (err: any) {
            // MT5 refresh failed — try shared history before giving up so an
            // offline bridge doesn't look like a total sync failure.
            try {
                const shared = await fetchSharedCandles(symbol, timeframe);
                if (shared && shared.length > 0) {
                    saveToLocalCache(shared, symbol, timeframe);
                    setAllData(shared);
                    setDataSource('ctrader');
                    setActiveSource('ctrader');
                    addToast({ type: 'info', title: 'Loaded from Shared History', message: `MT5 unavailable — loaded ${shared.length} bars for ${symbol} (${timeframe}).` });
                    return;
                }
            } catch { /* fall through to error toast */ }
            addToast({
                type: 'error',
                title: 'Update Failed',
                message: `MT5 Bridge offline and shared history has no bars for ${symbol} ${timeframe}.`
            });
        }
    }, [activeSource, bridgeStatus, handleFetchCtraderData, allData.length, handleFetchMT5Data, fetchData, saveToLocalCache, setDataSource, setActiveSource, setAllData, symbol, timeframe, addToast]);

    const resolveTradeIsoTime = useCallback((value?: string, fallbackDate?: string, fallbackTime?: string) => {
        if (value) {
            const normalized = value.includes(' ') && !value.includes('T') ? value.replace(' ', 'T') : value;
            const parsed = new Date(normalized);
            if (!Number.isNaN(parsed.getTime())) {
                return parsed.toISOString();
            }
        }

        if (fallbackDate && fallbackTime) {
            const parsed = new Date(`${fallbackDate}T${fallbackTime}`);
            if (!Number.isNaN(parsed.getTime())) {
                return parsed.toISOString();
            }
        }

        return undefined;
    }, []);

    const pushToHistory = useCallback((newDrawings: Drawing[]) => {
        const snapshot = cloneDrawings(newDrawings);
        const nextHistory = [...historyStatesRef.current.slice(0, historyPointerRef.current + 1), snapshot];
        const trimmedHistory = nextHistory.length > BACKTEST_HISTORY_LIMIT
            ? nextHistory.slice(nextHistory.length - BACKTEST_HISTORY_LIMIT)
            : nextHistory;
        const nextPointer = trimmedHistory.length - 1;

        historyStatesRef.current = trimmedHistory;
        historyPointerRef.current = nextPointer;
        setHistoryStates(trimmedHistory);
        setHistoryStep(nextPointer);
    }, []);

    // ── TV-parity selection helpers (multi-select + sticky tools) ──
    const handleSelectDrawing = useCallback((id: string, additive?: boolean) => {
        if (additive) {
            setSelectedIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
        } else {
            setSelectedIds([id]);
        }
    }, []);
    const clearSelection = useCallback(() => setSelectedIds([]), []);
    const deleteSelected = useCallback(() => {
        setDrawings(prev => { const next = prev.filter(d => !selectedIds.includes(d.id)); pushToHistory(next); return next; });
        setSelectedIds([]);
    }, [selectedIds, pushToHistory]);
    const duplicateSelected = useCallback(() => {
        const now = Date.now();
        const copies: Drawing[] = drawings.filter(d => selectedIds.includes(d.id)).map((d, i) => ({ ...d, id: (now + i).toString(), p1: { ...d.p1 }, p2: d.p2 ? { ...d.p2 } : undefined }));
        if (!copies.length) return;
        setDrawings(prev => { const next = [...prev, ...copies]; pushToHistory(next); return next; });
        setSelectedIds(copies.map(c => c.id));
    }, [drawings, selectedIds, pushToHistory]);
    // Sticky tools (TV): when on, the tool stays armed after each drawing.
    const finishToolAfterDraw = useCallback(() => { if (!stickyMode) setActiveTool('cursor'); }, [stickyMode]);
    const openSettingsFor = useCallback((id: string, x: number, y: number) => setDrawingSettings({ id, x, y }), []);
    // Magnet with pixel snap radius (TV): only snaps when the cursor is
    // within SNAP_PX of an OHLC level, and reports the snap dot position.
    const SNAP_PX = 12;
    const snapPoint = useCallback((sx: number, sy: number, time: number, price: number, logical?: number): { point: Point, snapped: boolean, snapY?: number } => {
        if (!magnetMode || !allData.length) return { point: { time, price, logical }, snapped: false };
        const idx = Math.max(0, Math.min(allData.length - 1, Math.round(logical ?? 0)));
        const candle = allData[idx];
        const series = candlestickSeriesRef.current;
        if (!candle || !series) return { point: { time, price, logical }, snapped: false };
        const levels = [candle.open, candle.high, candle.low, candle.close];
        let best = price; let bestDist = SNAP_PX; let snapY: number | undefined;
        for (const lv of levels) { const ly = series.priceToCoordinate(lv); if (ly === null) continue; const dist = Math.abs(ly - sy); if (dist < bestDist) { bestDist = dist; best = lv; snapY = ly; } }
        const snapped = snapY !== undefined;
        return { point: { time: candle.time, price: best, logical: idx }, snapped, snapY };
    }, [magnetMode, allData]);

    const resetDrawingHistory = useCallback((snapshot: Drawing[] = []) => {
        if (snapshot.length === 0) {
            historyStatesRef.current = [];
            historyPointerRef.current = -1;
            setHistoryStates([]);
            setHistoryStep(-1);
            return;
        }

        const cloned = cloneDrawings(snapshot);
        historyStatesRef.current = [cloned];
        historyPointerRef.current = 0;
        setHistoryStates([cloned]);
        setHistoryStep(0);
    }, []);

    const clearDrawings = useCallback(() => {
        setDrawings([]);
        resetDrawingInteractionState();
        pushToHistory([]);
    }, [pushToHistory, addToast, resetDrawingInteractionState]);

    const handleUndo = useCallback(() => {
        if (historyPointerRef.current > 0) {
            const nextStep = historyPointerRef.current - 1;
            setHistoryStep(nextStep);
            historyPointerRef.current = nextStep;
            setDrawings(cloneDrawings(historyStatesRef.current[nextStep]));
        } else if (historyPointerRef.current === 0) {
            setHistoryStep(-1);
            historyPointerRef.current = -1;
            setDrawings([]);
        }
    }, []);

    const handleRedo = useCallback(() => {
        if (historyPointerRef.current < historyStatesRef.current.length - 1) {
            const nextStep = historyPointerRef.current + 1;
            setHistoryStep(nextStep);
            historyPointerRef.current = nextStep;
            setDrawings(cloneDrawings(historyStatesRef.current[nextStep]));
        }
    }, []);

    const updateDrawingProperty = useCallback((id: string, updates: Partial<Drawing>) => {
        let drawingType: string | undefined;

        setDrawings(prev => {
            const next = prev.map(d => {
                if (d.id === id) {
                    drawingType = d.type;
                    return { ...d, ...updates };
                }
                return d;
            });
            pushToHistory(next);
            return next;
        });

        // Save these as defaults for future drawings of this SPECIFIC tool
        if (drawingType && (updates.color || updates.strokeWidth || updates.strokeStyle)) {
            setToolDefaults(prev => ({
                ...prev,
                [drawingType!]: {
                    ...(prev[drawingType!] || {}),
                    ...updates
                }
            }));
        }

        if (typeof updates.color === 'string') {
            setCurrentColor(updates.color);
        }

    }, [pushToHistory, setToolDefaults, setCurrentColor]);

    const handleToolbarColorChange = useCallback((color: string) => {
        if (selectedDrawingId) {
            updateDrawingProperty(selectedDrawingId, { color });
            setCurrentColor(color);
            return;
        }

        setCurrentColor(color);
        if (activeTool !== 'cursor') {
            setToolDefaults(prev => ({
                ...prev,
                [activeTool]: {
                    ...(prev[activeTool] || {}),
                    color
                }
            }));
        }
    }, [activeTool, selectedDrawingId, updateDrawingProperty, setCurrentColor, setToolDefaults]);

    const handleToolbarStrokeWidthChange = useCallback((strokeWidth: number) => {
        if (selectedDrawingId) {
            updateDrawingProperty(selectedDrawingId, { strokeWidth });
            return;
        }
        if (activeTool === 'cursor') return;
        setToolDefaults(prev => ({
            ...prev,
            [activeTool]: {
                ...(prev[activeTool] || {}),
                strokeWidth
            }
        }));
    }, [activeTool, selectedDrawingId, updateDrawingProperty, setToolDefaults]);

    const handleToolbarStrokeStyleChange = useCallback((strokeStyle: 'solid' | 'dashed' | 'dotted') => {
        if (selectedDrawingId) {
            updateDrawingProperty(selectedDrawingId, { strokeStyle });
            return;
        }
        if (activeTool === 'cursor') return;
        setToolDefaults(prev => ({
            ...prev,
            [activeTool]: {
                ...(prev[activeTool] || {}),
                strokeStyle
            }
        }));
    }, [activeTool, selectedDrawingId, updateDrawingProperty, setToolDefaults]);

    const handleDuplicateDrawing = useCallback((drawing: Drawing) => {
        const tfSecondsMap: Record<string, number> = {
            'M1': 60, 'M5': 300, 'M15': 900, 'M30': 1800, 'H1': 3600, 'H4': 14400, 'D1': 86400
        };
        const offsetTime = tfSecondsMap[timeframe] || 3600;

        const newDrawing: Drawing = {
            ...drawing,
            id: Date.now().toString(),
            p1: {
                ...drawing.p1,
                time: drawing.p1.time + offsetTime,
                logical: drawing.p1.logical !== undefined ? drawing.p1.logical + 1 : undefined
            },
            p2: drawing.p2 ? {
                ...drawing.p2,
                time: drawing.p2.time + offsetTime,
                logical: drawing.p2.logical !== undefined ? drawing.p2.logical + 1 : undefined
            } : undefined,
            entry: drawing.entry,
            target: drawing.target,
            stop: drawing.stop
        };
        setDrawings(prev => {
            const next = [...prev, newDrawing];
            pushToHistory(next);
            return next;
        });

    }, [timeframe, pushToHistory, addToast]);

    const handleCopyDrawing = useCallback((drawing: Drawing) => {
        setClipboard(drawing);
    }, [addToast]);

    const getChartCoordinates = useCallback((x: number, y: number) => {
        if (!chartRef.current || !candlestickSeriesRef.current) return null;
        const price = candlestickSeriesRef.current.coordinateToPrice(y);
        const logical = chartRef.current.timeScale().coordinateToLogical(x);
        const time = chartRef.current.timeScale().coordinateToTime(x);
        if (price === null || logical === null) return null;
        return { time, price, logical };
    }, []);

    const handlePasteDrawing = useCallback((x: number, y: number) => {
        if (!clipboard) return;
        const coords = getChartCoordinates(x, y);
        if (!coords) return;

        const timeOffset = coords.time - clipboard.p1.time;
        const priceOffset = coords.price - clipboard.p1.price;
        const logicalOffset = (coords.logical ?? 0) - (clipboard.p1.logical ?? 0);

        const newDrawing: Drawing = {
            ...clipboard,
            id: Date.now().toString(),
            p1: {
                time: clipboard.p1.time + timeOffset,
                price: clipboard.p1.price + priceOffset,
                logical: clipboard.p1.logical !== undefined ? clipboard.p1.logical + logicalOffset : undefined
            },
            p2: clipboard.p2 ? {
                time: clipboard.p2.time + timeOffset,
                price: clipboard.p2.price + priceOffset,
                logical: clipboard.p2.logical !== undefined ? clipboard.p2.logical + logicalOffset : undefined
            } : undefined,
            entry: clipboard.entry !== undefined ? clipboard.entry + priceOffset : undefined,
            target: clipboard.target !== undefined ? clipboard.target + priceOffset : undefined,
            stop: clipboard.stop !== undefined ? clipboard.stop + priceOffset : undefined
        };

        setDrawings(prev => {
            const next = [...prev, newDrawing];
            pushToHistory(next);
            return next;
        });

    }, [clipboard, getChartCoordinates, pushToHistory, addToast]);

    const getSnappedPoint = useCallback((time: number, price: number, logical?: number): Point => {
        if (!magnetMode || !allData.length) return { time, price, logical };
        const candle = allData[Math.round(logical ?? 0)];
        if (!candle) return { time, price, logical };
        const levels = [candle.open, candle.high, candle.low, candle.close];
        const closestLevel = levels.reduce((p, c) => Math.abs(c - price) < Math.abs(p - price) ? c : p);
        return { time: candle.time, price: closestLevel, logical: Math.round(logical ?? 0) };
    }, [magnetMode, allData]);

    const onMouseDown = (e: React.MouseEvent) => {
        if (!chartRef.current || !candlestickSeriesRef.current || e.button !== 0) return;
        if (contextMenu) setContextMenu(null);

        const rect = chartContainerRef.current?.getBoundingClientRect();
        if (!rect) return;
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;

        const coords = getChartCoordinates(x, y);
        if (!coords) return;

        if (isSelectBarMode) {
            const foundIdx = Math.max(0, Math.min(allData.length - 1, Math.round(coords.logical as number)));
            // TradingView: click (or tap) at the selector position cuts the replay
            setCurrentIdx(foundIdx);
            setIsSelectBarMode(false);
            setSelectBarIndex(null);
            return;
        }

        // If clicking while a drawing is already in progress, finalize it
        if (currentDrawing && (currentDrawing.type !== 'horizontal' && currentDrawing.type !== 'vertical')) {
            const next = [...drawings, currentDrawing];
            setDrawings(next);
            pushToHistory(next);
            setSelectedIds([currentDrawing.id]);
            setCurrentDrawing(null);
            finishToolAfterDraw();
            return;
        }

        if (activeTool === 'cursor') {
            if (selectedDrawingId) setSelectedIds([]);
            return;
        }
        if (isLocked) {
            return;
        }

        const snapRes = snapPoint(x, y, coords.time, coords.price as any, coords.logical);
        const snapped = snapRes.point;
        setSnapIndicator(snapRes.snapped && snapRes.snapY !== undefined ? { x, y: snapRes.snapY } : null);
        const toolStyle = toolDefaults[activeTool] || {};

        let drawingProps: any = {
            id: Date.now().toString(),
            type: activeTool,
            p1: snapped,
            p2: snapped, // Initialize p2 same as p1 for immediate rendering
            ...toolStyle,
            color: toolStyle.color || currentColor || '#2962ff',
        };

        // Initialize Long/Short position tool with entry/target/stop
        if (activeTool === 'long' || activeTool === 'short') {
            const isLong = activeTool === 'long';
            const entryPrice = snapped.price;
            const defaults = toolStyle;
            const rrRatio = defaults.rr2 || 2; // Default R:R of 2
            // Adaptive risk: average bar range of recent candles, not a fixed %.
            // This makes the tool scale correctly on every timeframe.
            const visibleData = allData.slice(Math.max(0, currentIndex - 19), currentIndex + 1);
            const avgRange = visibleData.length > 0
                ? visibleData.reduce((sum, c) => sum + (c.high - c.low), 0) / visibleData.length
                : entryPrice * 0.005;
            const defaultRisk = avgRange || entryPrice * 0.005;
            drawingProps.entry = entryPrice;
            drawingProps.target = isLong ? entryPrice + (defaultRisk * rrRatio) : entryPrice - (defaultRisk * rrRatio);
            drawingProps.stop = isLong ? entryPrice - defaultRisk : entryPrice + defaultRisk;
        }

        // Text tool (TV): single click places it and opens the text editor.
        if (activeTool === 'text') {
            drawingProps.text = drawingProps.text || 'Text';
            const next = [...drawings, drawingProps];
            setDrawings(next);
            pushToHistory(next);
            setSelectedIds([drawingProps.id]);
            setDrawingSettings({ x: e.clientX, y: e.clientY, id: drawingProps.id });
            finishToolAfterDraw();
            return;
        }

        setCurrentDrawing(drawingProps);
    };

    const onMouseMove = (e: React.MouseEvent) => {
        const rect = chartContainerRef.current?.getBoundingClientRect();
        if (!rect) return;
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        setMousePos({ x, y });
        const coords = getChartCoordinates(x, y);
        if (!coords) return;

        // TradingView-style: selector follows cursor while in select-bar mode (move line left/right then click to cut)
        if (isSelectBarMode) {
            const idx = Math.max(0, Math.min(allData.length - 1, Math.round((coords.logical as number) ?? 0)));
            if (selectBarIndex !== idx) setSelectBarIndex(idx);
            // Don't run drawing drag logic while selecting a bar
            return;
        }

        if (dragState && dragStartPos) {
            const dPrice = coords.price - dragStartPos.price;
            const dTime = coords.time - dragStartPos.time;
            const dLog = (coords.logical ?? 0) - (dragStartPos.logical ?? 0);

            const initialData = dragStartPos as any;

            setDrawings(prev => prev.map(d => {
                if (d.id !== dragState.drawingId) return d;
                const newD = { ...d };

                if (dragState.handle === 'move') {
                    const p1Base = initialData.initialP1;
                    const p2Base = initialData.initialP2;
                    // Axis lock (TV): horizontal lines only move in price, vertical only in time.
                    const lockTime = d.type === 'horizontal';
                    const lockPrice = d.type === 'vertical';
                    const getRebasedPoint = (base: any) => {
                        const newLog = base.logical !== undefined ? Math.round(base.logical + (lockTime ? 0 : dLog)) : undefined;
                        let newTime = lockTime ? base.time : base.time + dTime;
                        if (!lockTime && newLog !== undefined && newLog >= 0 && newLog < allData.length) {
                             newTime = allData[newLog].time;
                        }
                        return { time: newTime, price: base.price + (lockPrice ? 0 : dPrice), logical: newLog };
                    };
                    newD.p1 = getRebasedPoint(p1Base);
                    if (p2Base) newD.p2 = getRebasedPoint(p2Base);
                    if (d.type === 'long' || d.type === 'short') {
                        newD.entry = (initialData.initialEntry || 0) + dPrice;
                        newD.target = (initialData.initialTarget || 0) + dPrice;
                        newD.stop = (initialData.initialStop || 0) + dPrice;
                    }
                } else if (dragState.handle === 'target') {
                    newD.target = coords.price;
                } else if (dragState.handle === 'stop') {
                    newD.stop = coords.price;
                } else if (dragState.handle === 'entry') {
                    newD.entry = coords.price;
                    newD.p1 = { ...newD.p1, price: coords.price };
                } else {
                    const snp = snapPoint(x, y, coords.time, coords.price as any, coords.logical).point;
                    if (dragState.handle === 'p1') {
                        // Axis lock per handle (TV): horizontal p1 moves price only, vertical time only.
                        if (d.type === 'horizontal') newD.p1 = { ...newD.p1, price: snp.price };
                        else if (d.type === 'vertical') newD.p1 = { ...snp, price: newD.p1.price };
                        else newD.p1 = snp;
                        if (d.type === 'long' || d.type === 'short') newD.entry = snp.price;
                    } else if (dragState.handle === 'p2') {
                        if (d.type === 'horizontal') newD.p2 = newD.p2 ? { ...newD.p2, price: snp.price } : { ...snp };
                        else newD.p2 = snp;
                    }
                }
                return newD;
            }));
            setTick(t => t + 1);
        }
        if (currentDrawing) {
            const snapLive = snapPoint(x, y, coords.time, coords.price as any, coords.logical);
            const snp = snapLive.point;
            setSnapIndicator(snapLive.snapped && snapLive.snapY !== undefined ? { x, y: snapLive.snapY } : null);

            // For Long/Short tools, dynamically update target/stop based on mouse position
            if (currentDrawing.type === 'long' || currentDrawing.type === 'short') {
                const isLong = currentDrawing.type === 'long';
                const entryPrice = currentDrawing.entry ?? currentDrawing.p1.price;
                const mousePriceDist = Math.abs(snp.price - entryPrice);
                const defaults = toolDefaults[currentDrawing.type] || {};
                const rrRatio = defaults.rr2 || 2;
                // Adaptive fallback: average range instead of fixed %
                const visibleData = allData.slice(Math.max(0, currentIndex - 19), currentIndex + 1);
                const avgRange = visibleData.length > 0
                    ? visibleData.reduce((sum, c) => sum + (c.high - c.low), 0) / visibleData.length
                    : entryPrice * 0.005;
                const risk = mousePriceDist > 0 ? mousePriceDist : (avgRange || entryPrice * 0.005);

                setCurrentDrawing(prev => prev ? {
                    ...prev,
                    p2: snp,
                    target: isLong ? entryPrice + (risk * rrRatio) : entryPrice - (risk * rrRatio),
                    stop: isLong ? entryPrice - risk : entryPrice + risk
                } : null);
            } else {
                // Ray keeps its drag angle (TV) - no horizontal lock.
                const nextP2 = currentDrawing.type === 'horizontal'
                    ? { ...snp, time: currentDrawing.p1.time, logical: currentDrawing.p1.logical }
                    : currentDrawing.type === 'vertical'
                        ? { ...snp, price: currentDrawing.p1.price }
                        : snp;
                setCurrentDrawing(prev => prev ? { ...prev, p2: nextP2 } : null);
            }
            setTick(t => t + 1);
        }
    };

    const handleMouseUp = () => {
        if (dragState) pushToHistory(drawings);

        if (currentDrawing) {
            // Horizontal and vertical tools are 1-click tools, so we finalize them immediately.
            // Other tools need 2 clicks or a drag.
            const isOneClickTool = currentDrawing.type === 'horizontal' || currentDrawing.type === 'vertical';

            // Check distance between p1 and p2 in pixel coordinates or check for dragging.
            // For simplicity, we can assume if they dragged, p2 will be different.
            const rect = chartContainerRef.current?.getBoundingClientRect();
            if (rect && chartRef.current && candlestickSeriesRef.current) {
                const p1x = chartRef.current.timeScale().logicalToCoordinate(currentDrawing.p1.logical ?? 0) ?? 0;
                const p1y = candlestickSeriesRef.current.priceToCoordinate(currentDrawing.p1.price);
                const p2x = mousePos?.x ?? p1x;
                const p2y = mousePos?.y ?? p1y;
                const dist = Math.sqrt(Math.pow(p2x - p1x, 2) + Math.pow(p2y - p1y, 2));

                // If it's a one-click tool OR a significant drag (dist > 5px), finalize it.
                // Otherwise, keep it as an active preview (supporting click-move-click).
                if (isOneClickTool || dist > 5) {
                    const next = [...drawings, currentDrawing];
                    setDrawings(next);
                    pushToHistory(next);
                    setSelectedIds([currentDrawing.id]);
                    setCurrentDrawing(null);
                    finishToolAfterDraw();
                }
            }
        }
        setDragState(null);
        setDragStartPos(null);
        setSnapIndicator(null);
    };

    const handleMouseDownHandle = useCallback((e: React.MouseEvent, drawingId: string, handle: 'p1' | 'p2' | 'move' | 'target' | 'stop' | 'entry') => {
        if (isLocked) return;
        // Creation wins over dragging: with a drawing tool armed, presses that
        // land on old drawings must fall through to the container so the NEW
        // drawing starts — never grab/move the old one (body or handles).
        if (activeTool !== 'cursor') return;
        // Grab origin MUST come from the event itself. Touch paths synthesize
        // a mouse event carrying the real finger location, but the old code
        // read the cached `mousePos` state (stale on touch) — so dragStartPos
        // was captured away from the finger and every drawing jumped sideways
        // on grab. Fall back to mousePos only when the event has no coords.
        const rect = chartContainerRef.current?.getBoundingClientRect();
        let px: number | null = null;
        let py: number | null = null;
        if (rect && typeof e.clientX === 'number' && typeof e.clientY === 'number') {
            px = e.clientX - rect.left;
            py = e.clientY - rect.top;
        } else if (mousePos) {
            px = mousePos.x;
            py = mousePos.y;
        }
        if (px === null || py === null) return;
        setMousePos({ x: px, y: py });
        const coords = getChartCoordinates(px, py);
        if (coords) {
            const drawing = drawings.find(d => d.id === drawingId);
            if (drawing) {
                setDragStartPos({
                    ...coords,
                    initialP1: { ...drawing.p1 },
                    initialP2: drawing.p2 ? { ...drawing.p2 } : undefined,
                    initialEntry: drawing.entry,
                    initialTarget: drawing.target,
                    initialStop: drawing.stop
                } as any);
                setDragState({ drawingId, handle });
            }
        }
    }, [mousePos, isLocked, activeTool, getChartCoordinates, drawings]);

    const handleContextMenuInternal = (e: React.MouseEvent) => {
        e.preventDefault();
        if (activeTool !== 'cursor' || currentDrawing) { setActiveTool('cursor'); setCurrentDrawing(null); return; }
        if (clipboard) setContextMenu({ x: e.clientX, y: e.clientY, drawing: { id: 'paste-dummy' } as any });
    };

    const handleContextMenuDrawing = useCallback((e: React.MouseEvent, drawing: Drawing) => {
        setContextMenu({ x: e.clientX, y: e.clientY, drawing });
    }, []);
    // Double-click a drawing opens its style settings (TV parity).
    const handleDoubleClickDrawing = useCallback((e: React.MouseEvent, drawing: Drawing) => {
        e.stopPropagation();
        setSelectedIds([drawing.id]);
        openSettingsFor(drawing.id, e.clientX, e.clientY);
    }, [openSettingsFor]);

    // ── Touch handling for drawing (single-finger = draw, long-press = context menu) ──
    const longPressTimerRef = useRef<number | null>(null);
    const longPressTriggeredRef = useRef(false);
    const touchStartClientRef = useRef<{ x: number; y: number } | null>(null);

    const getTouchCoords = useCallback((touch: Touch | React.Touch) => {
        const rect = chartContainerRef.current?.getBoundingClientRect();
        if (!rect) return null;
        const x = touch.clientX - rect.left;
        const y = touch.clientY - rect.top;
        return { x, y, clientX: touch.clientX, clientY: touch.clientY };
    }, []);

    const clearLongPress = useCallback(() => {
        if (longPressTimerRef.current !== null) {
            window.clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
    }, []);

    useEffect(() => () => { clearLongPress(); }, [clearLongPress]);

    const onTouchStart = useCallback((e: React.TouchEvent) => {
        // Multi-touch (pinch zoom) must never start — or keep alive — a drawing drag.
        if (e.touches.length !== 1) { clearLongPress(); setDragState(null); setDragStartPos(null); return; };
        const touch = e.touches[0];
        const coords = getTouchCoords(touch);
        if (!coords) return;
        // When a drawing tool is active pan is disabled (CustomChart disablePan),
        // so prevent browser scroll/zoom and treat the gesture as drawing.
        if (activeTool !== 'cursor' || isSelectBarMode) e.preventDefault();
        // Track start position for long-press cancellation
        touchStartClientRef.current = { x: touch.clientX, y: touch.clientY };
        longPressTriggeredRef.current = false;
        clearLongPress();
        const holdX = coords.clientX;
        const holdY = coords.clientY;
        longPressTimerRef.current = window.setTimeout(() => {
            longPressTriggeredRef.current = true;
            // Long-press behaviour mirrors right-click: if a tool is active clear it,
            // otherwise surface the drawing/clipboard context menu at the hold point.
            if (activeTool !== 'cursor' || currentDrawing) {
                setActiveTool('cursor');
                setCurrentDrawing(null);
                return;
            }
            const target = (hoveredDrawingId && drawings.find(d => d.id === hoveredDrawingId))
                || (selectedDrawingId && drawings.find(d => d.id === selectedDrawingId))
                || null;
            if (target) {
                setContextMenu({ x: holdX, y: holdY, drawing: target });
            } else if (clipboard) {
                setContextMenu({ x: holdX, y: holdY, drawing: { id: 'paste-dummy' } as any });
            }
            // Haptic feedback when available
            try { (navigator as any)?.vibrate?.(30); } catch { /* no-op */ }
        }, 500);

        // Reuse mouse-down drawing logic via touch coordinates
        if (!chartRef.current || !candlestickSeriesRef.current) return;
        if (contextMenu) setContextMenu(null);
        const chartCoords = getChartCoordinates(coords.x, coords.y);
        if (!chartCoords) return;
        if (isSelectBarMode) {
            const foundIdx = Math.max(0, Math.min(allData.length - 1, Math.round(chartCoords.logical ?? 0)));
            setCurrentIdx(foundIdx);
            setIsSelectBarMode(false);
            setSelectBarIndex(null);
            return;
        }
        if (currentDrawing && (currentDrawing.type !== 'horizontal' && currentDrawing.type !== 'vertical')) {
            const next = [...drawings, currentDrawing];
            setDrawings(next);
            pushToHistory(next);
            setSelectedIds([currentDrawing.id]);
            setCurrentDrawing(null);
            finishToolAfterDraw();
            return;
        }
        if (activeTool === 'cursor') {
            // A tap that began on a drawing already selected it in DrawingLayer;
            // don't immediately deselect it (and let the chart pan from there).
            const startedOnDrawing = (e.target as Element)?.closest?.('[data-drawing-hit]');
            if (selectedDrawingId && !startedOnDrawing) setSelectedIds([]);
            return;
        }
        if (isLocked) {
            return;
        }
        const snapResT = snapPoint(coords.x, coords.y, chartCoords.time as number, chartCoords.price as number, chartCoords.logical);
        const snapped = snapResT.point;
        setSnapIndicator(snapResT.snapped && snapResT.snapY !== undefined ? { x: coords.x, y: snapResT.snapY } : null);
        const toolStyle = (toolDefaults as any)[activeTool] || {};
        let drawingProps: any = {
            id: Date.now().toString(),
            type: activeTool,
            p1: snapped,
            p2: snapped,
            ...toolStyle,
            color: toolStyle.color || currentColor || '#2962ff',
        };
        if (activeTool === 'long' || activeTool === 'short') {
            const isLong = activeTool === 'long';
            const entryPrice = snapped.price;
            const defaults = toolStyle;
            const rrRatio = defaults.rr2 || 2;
            const visibleData = allData.slice(Math.max(0, currentIndex - 19), currentIndex + 1);
            const avgRange = visibleData.length > 0
                ? visibleData.reduce((sum, c) => sum + (c.high - c.low), 0) / visibleData.length
                : entryPrice * 0.005;
            const defaultRisk = avgRange || entryPrice * 0.005;
            drawingProps.entry = entryPrice;
            drawingProps.target = isLong ? entryPrice + (defaultRisk * rrRatio) : entryPrice - (defaultRisk * rrRatio);
            drawingProps.stop = isLong ? entryPrice - defaultRisk : entryPrice + defaultRisk;
        }
        if (activeTool === 'text') {
            drawingProps.text = drawingProps.text || 'Text';
            const nextT = [...drawings, drawingProps];
            setDrawings(nextT);
            pushToHistory(nextT);
            setSelectedIds([drawingProps.id]);
            setDrawingSettings({ x: coords.clientX, y: coords.clientY, id: drawingProps.id });
            finishToolAfterDraw();
            return;
        }
        setCurrentDrawing(drawingProps);
        setMousePos({ x: coords.x, y: coords.y });
    }, [getTouchCoords, getChartCoordinates, getSnappedPoint, snapPoint, activeTool, currentDrawing, drawings, contextMenu, isSelectBarMode, allData, currentIndex, isLocked, selectedDrawingId, toolDefaults, currentColor, hoveredDrawingId, clipboard, pushToHistory, addToast, clearLongPress, finishToolAfterDraw]);

    const onTouchMove = useCallback((e: React.TouchEvent) => {
        // Second finger down mid-gesture (pinch) cancels any drawing drag so
        // zooming never moves a drawing and no stale drag survives the pinch.
        if (e.touches.length !== 1) { setDragState(null); setDragStartPos(null); return; }
        const touch = e.touches[0];
        const coords = getTouchCoords(touch);
        if (!coords) return;
        // Cancel long-press if finger drifts
        if (touchStartClientRef.current) {
            const dx = touch.clientX - touchStartClientRef.current.x;
            const dy = touch.clientY - touchStartClientRef.current.y;
            if (Math.sqrt(dx * dx + dy * dy) > 10) clearLongPress();
        }
        // If we are drawing or dragging a handle, suppress native scrolling
        if (activeTool !== 'cursor' || dragState || currentDrawing || isSelectBarMode) e.preventDefault();
        setMousePos({ x: coords.x, y: coords.y });
        const chartCoords = getChartCoordinates(coords.x, coords.y);
        if (!chartCoords) return;
        if (isSelectBarMode) {
            const idx = Math.max(0, Math.min(allData.length - 1, Math.round((chartCoords.logical as number) ?? 0)));
            if (selectBarIndex !== idx) setSelectBarIndex(idx);
            return;
        }
        if (dragState && dragStartPos) {
            const dPrice = (chartCoords.price as number) - dragStartPos.price;
            const dTime = (chartCoords.time as number) - dragStartPos.time;
            const dLog = (chartCoords.logical ?? 0) - (dragStartPos.logical ?? 0);
            const initialData = dragStartPos as any;
            setDrawings(prev => prev.map(d => {
                if (d.id !== dragState.drawingId) return d;
                const newD: any = { ...d };
                if (dragState.handle === 'move') {
                    const p1Base = initialData.initialP1;
                    const p2Base = initialData.initialP2;
                    const getRebasedPoint = (base: any) => {
                        const newLog = base.logical !== undefined ? Math.round(base.logical + dLog) : undefined;
                        let newTime = base.time + dTime;
                        if (newLog !== undefined && newLog >= 0 && newLog < allData.length) newTime = allData[newLog].time;
                        return { time: newTime, price: base.price + dPrice, logical: newLog };
                    };
                    newD.p1 = getRebasedPoint(p1Base);
                    if (p2Base) newD.p2 = getRebasedPoint(p2Base);
                    if (d.type === 'long' || d.type === 'short') {
                        newD.entry = (initialData.initialEntry || 0) + dPrice;
                        newD.target = (initialData.initialTarget || 0) + dPrice;
                        newD.stop = (initialData.initialStop || 0) + dPrice;
                    }
                } else if (dragState.handle === 'target') {
                    newD.target = chartCoords.price;
                } else if (dragState.handle === 'stop') {
                    newD.stop = chartCoords.price;
                } else if (dragState.handle === 'entry') {
                    newD.entry = chartCoords.price;
                    newD.p1 = { ...newD.p1, price: chartCoords.price };
                } else {
                    const snp = snapPoint(coords.x, coords.y, chartCoords.time as number, chartCoords.price as number, chartCoords.logical).point;
                    if (dragState.handle === 'p1') { newD.p1 = snp; if (d.type === 'long' || d.type === 'short') newD.entry = snp.price; }
                    else if (dragState.handle === 'p2') newD.p2 = snp;
                }
                return newD;
            }));
            setTick(t => t + 1);
        }
        if (currentDrawing) {
            const snapLive = snapPoint(coords.x, coords.y, chartCoords.time as number, chartCoords.price as number, chartCoords.logical);
            const snp = snapLive.point;
            setSnapIndicator(snapLive.snapped && snapLive.snapY !== undefined ? { x: coords.x, y: snapLive.snapY } : null);
            if (currentDrawing.type === 'long' || currentDrawing.type === 'short') {
                const isLong = currentDrawing.type === 'long';
                const entryPrice = (currentDrawing as any).entry ?? currentDrawing.p1.price;
                const mousePriceDist = Math.abs(snp.price - entryPrice);
                const defaults = (toolDefaults as any)[currentDrawing.type] || {};
                const rrRatio = defaults.rr2 || 2;
                const visibleData = allData.slice(Math.max(0, currentIndex - 19), currentIndex + 1);
                const avgRange = visibleData.length > 0 ? visibleData.reduce((sum, c) => sum + (c.high - c.low), 0) / visibleData.length : entryPrice * 0.005;
                const risk = mousePriceDist > 0 ? mousePriceDist : (avgRange || entryPrice * 0.005);
                setCurrentDrawing(prev => prev ? { ...prev, p2: snp, target: isLong ? entryPrice + (risk * rrRatio) : entryPrice - (risk * rrRatio), stop: isLong ? entryPrice - risk : entryPrice + risk } as any : null);
            } else {
                const nextP2 = (currentDrawing as any).type === 'horizontal'
                    ? { ...snp, time: (currentDrawing as any).p1.time, logical: (currentDrawing as any).p1.logical }
                    : (currentDrawing as any).type === 'vertical'
                        ? { ...snp, price: (currentDrawing as any).p1.price }
                        : snp;
                setCurrentDrawing(prev => prev ? { ...prev, p2: nextP2 } as any : null);
            }
            setTick(t => t + 1);
        }
    }, [getTouchCoords, getChartCoordinates, getSnappedPoint, snapPoint, activeTool, dragState, dragStartPos, currentDrawing, allData, currentIndex, toolDefaults, clearLongPress]);

    const onTouchEnd = useCallback((e: React.TouchEvent) => {
        clearLongPress();
        touchStartClientRef.current = null;
        // If this was a long-press we already handled the menu – don't also finalize a drawing
        if (longPressTriggeredRef.current) {
            longPressTriggeredRef.current = false;
            setDragState(null);
            setDragStartPos(null);
            return;
        }
        if (dragState) pushToHistory(drawings);
        if (currentDrawing) {
            const isOneClickTool = currentDrawing.type === 'horizontal' || currentDrawing.type === 'vertical';
            const rect = chartContainerRef.current?.getBoundingClientRect();
            if (rect && chartRef.current && candlestickSeriesRef.current) {
                const p1x = chartRef.current.timeScale().logicalToCoordinate((currentDrawing as any).p1.logical ?? 0) ?? 0;
                const p1y = candlestickSeriesRef.current.priceToCoordinate((currentDrawing as any).p1.price);
                const p2x = mousePos?.x ?? p1x;
                const p2y = mousePos?.y ?? p1y;
                const dist = Math.sqrt(Math.pow(p2x - p1x, 2) + Math.pow(p2y - p1y, 2));
                if (isOneClickTool || dist > 5) {
                    const next = [...drawings, currentDrawing];
                    setDrawings(next);
                    pushToHistory(next);
                    setSelectedIds([currentDrawing.id]);
                    setCurrentDrawing(null);
                    finishToolAfterDraw();
                }
            }
        }
        setDragState(null);
        setDragStartPos(null);
        setSnapIndicator(null);
    }, [clearLongPress, dragState, drawings, currentDrawing, mousePos, pushToHistory, finishToolAfterDraw]);

    const [tick, setTick] = useState(0);
    const [dimensions, setDimensions] = useState({ width: 0, height: 0 });

    useEffect(() => {
        if (!chartContainerRef.current) return;
        const updateDimensions = () => {
            if (chartContainerRef.current) {
                setDimensions({
                    width: chartContainerRef.current.clientWidth,
                    height: chartContainerRef.current.clientHeight
                });
            }
        };
        updateDimensions();
        window.addEventListener('resize', updateDimensions);

        const observer = new ResizeObserver(updateDimensions);
        observer.observe(chartContainerRef.current);

        // Always show welcome on refresh as requested
        setShowWelcome(true);

        return () => {
            window.removeEventListener('resize', updateDimensions);
            observer.disconnect();
        };
    }, []);

    const resetReplay = () => {
        setCurrentIdx(0);
        setIsPlaying(false);
    };

    const stepForward = () => {
        if (currentIndex < allData.length - 1) {
            setCurrentIdx(currentIndex + 1);
            setTick(t => t + 1);
            if (chartRef.current) {
                // Handle horizontal following logic intelligently
                chartRef.current.timeScale().updateOffsetForNewBar(isAutoFollow);
            }        } else { setIsPlaying(false); addToast({ type: 'info', title: 'End of Data' }); }
    };

    const stepBack = useCallback(() => {
        if (currentIndex > 0) {
            setCurrentIdx(currentIndex - 1);
            setTick(t => t + 1);
            if (chartRef.current) {
                chartRef.current.timeScale().updateOffsetForNewBar(isAutoFollow);
            }
        }
    }, [currentIndex, isAutoFollow]);

    const handleProgressBarClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
        if (allData.length === 0) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const idx = Math.round(ratio * (allData.length - 1));
        setIsPlaying(false);
        setCurrentIdx(idx);
        setTick(t => t + 1);
        if (chartRef.current) {
            chartRef.current.timeScale().updateOffsetForNewBar(isAutoFollow);
        }
    }, [allData.length, isAutoFollow]);

    useEffect(() => {
        let interval: any; if (isPlaying) interval = setInterval(stepForward, playSpeed);
        return () => clearInterval(interval);
    }, [isPlaying, currentIndex, playSpeed, allData]);

    const handleUndoTrade = useCallback(() => {
        if (history.length === 0) return;
        const lastTrade = history[history.length - 1];
        setHistory(prev => prev.slice(0, -1));
        addToast({ type: 'info', title: 'Trade Undone', message: `Removed ${lastTrade.type} at ${lastTrade.entry}` });
    }, [history, addToast]);

    const handleCoordinatesChange = useCallback((c: any, s: any) => {
        const isInitial = !chartRef.current || !candlestickSeriesRef.current;
        chartRef.current = c;
        candlestickSeriesRef.current = s;
        if (isInitial) {
            setTick(t => t + 1);
        }
    }, []);

    // Watchlist sorted: starred first, then alphabetical
    const sortedWatchlist = useMemo(() => {
        const list = WATCHLISTS[watchlistCategory] || [];
        return [...list].sort((a, b) => {
            const aStar = starredSymbols.includes(a) ? -1 : 0;
            const bStar = starredSymbols.includes(b) ? -1 : 0;
            if (aStar !== bStar) return aStar - bStar;
            return a.localeCompare(b);
        });
    }, [watchlistCategory, starredSymbols]);

    const handleWatchlistSymbolClick = useCallback(async (fullSymbol: string) => {
        // Strip prefix: 'FX:EURUSD' -> 'EURUSD'
        const bareSymbol = fullSymbol.split(':')[1] || fullSymbol;
        setSymbol(bareSymbol);
        setIsWatchlistOpen(false);
        handleFetchActiveSourceData(bareSymbol);
    }, [setSymbol, handleFetchActiveSourceData]);

    const toggleStar = useCallback((fullSymbol: string, e?: React.MouseEvent) => {
        e?.stopPropagation();
        setStarredSymbols(prev =>
            prev.includes(fullSymbol)
                ? prev.filter(s => s !== fullSymbol)
                : [...prev, fullSymbol]
        );
    }, [setStarredSymbols]);

    // Tool keyboard shortcuts mapping
    const toolShortcuts: Record<string, ToolType> = {
        'KeyV': 'cursor',
        'KeyT': 'trendline',
        'KeyR': 'ray',
        'KeyA': 'arrow',
        'KeyH': 'horizontal',
        'KeyN': 'vertical',
        'KeyB': 'rect',
        'KeyL': 'long',
        'KeyS': 'short',
        'KeyF': 'fib',
    };

    // Global Keyboard Shortcuts
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            // Ignore if user is typing in an input
            if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

            if (e.code === 'Space') {
                e.preventDefault(); // Prevent page scroll
                centerChart();
            }

            // Tool shortcuts (only when not pressing Ctrl/Cmd)
            if (!e.ctrlKey && !e.metaKey) {
                const tool = toolShortcuts[e.code];
                if (tool) {
                    e.preventDefault();
                    setActiveTool(tool);
                }
            }

            // Toggle magnet mode with M
            if (e.code === 'KeyM' && !e.ctrlKey && !e.metaKey) {
                e.preventDefault();
                setMagnetMode(!magnetMode);
            }

            // Toggle lock with L (when not drawing)
            if (e.code === 'KeyL' && !e.ctrlKey && !e.metaKey && e.shiftKey) {
                e.preventDefault();
                setIsLocked(!isLocked);
            }

            // Undo/Redo with Ctrl/Cmd
            if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
                e.preventDefault();
                handleUndo();
            }
            if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') {
                e.preventDefault();
                handleRedo();
            }

            // Delete selected drawings (multi-select parity)
            if (e.code === 'Delete' || e.code === 'Backspace') {
                if (selectedIds.length && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement)) {
                    e.preventDefault();
                    const next = drawings.filter(d => !selectedIds.includes(d.id));
                    setDrawings(next);
                    pushToHistory(next);
                    setSelectedIds([]);
                }
            }

            // TV clipboard: Ctrl+D duplicate, Ctrl+C copy, Ctrl+V paste, Ctrl+A select all
            if ((e.ctrlKey || e.metaKey) && e.code === 'KeyD') {
                e.preventDefault();
                duplicateSelected();
            }
            if ((e.ctrlKey || e.metaKey) && e.code === 'KeyC') {
                const sel = drawings.filter(d => selectedIds.includes(d.id));
                if (sel.length) { e.preventDefault(); setClipboard(sel[0]); }
            }
            if ((e.ctrlKey || e.metaKey) && e.code === 'KeyV') {
                if (clipboard && mousePos && chartContainerRef.current) {
                    e.preventDefault();
                    const rect = chartContainerRef.current.getBoundingClientRect();
                    handlePasteDrawing(mousePos.x, mousePos.y);
                    void rect;
                }
            }
            if ((e.ctrlKey || e.metaKey) && e.code === 'KeyA' && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement)) {
                if (drawings.length) { e.preventDefault(); setSelectedIds(drawings.map(d => d.id)); }
            }

            // Escape to deselect or exit modes
            if (e.code === 'Escape') {
                setDrawingSettings(null);
                setSelectedIds([]);
                setCurrentDrawing(null); // Cancel active drawing
                setIsSelectBarMode(false);
                setActiveTool('cursor');
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [centerChart, magnetMode, isLocked, selectedIds, handleUndo, handleRedo, drawings, pushToHistory, addToast, duplicateSelected, clipboard, mousePos, handlePasteDrawing]);

    // ── Drawing settings popover content (TV style dialog: dbl-click / right-click → Settings) ──
    const drawingSettingsPopover = drawingSettings ? (() => {
        const sd = drawings.find(d => d.id === drawingSettings.id);
        if (!sd) return null;
        const vw = typeof window !== 'undefined' ? window.innerWidth : 400;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 600;
        const px = Math.max(8, Math.min(drawingSettings.x, vw - 272));
        const py = Math.max(8, Math.min(drawingSettings.y, vh - 320));
        const entry = sd.entry ?? sd.p1.price;
        const stop = sd.stop ?? entry;
        const risk = Math.abs(entry - stop);
        const curRR = risk > 0 ? Math.abs((sd.target ?? entry) - entry) / risk : 2;
        const applyRR = (rr: number) => {
            if (!isFinite(rr) || rr <= 0) return;
            const r = risk || Math.abs(entry) * 0.005 || 1;
            const isLong = sd.type === 'long';
            updateDrawingProperty(sd.id, {
                target: isLong ? entry + r * rr : entry - r * rr,
                stop: isLong ? entry - r : entry + r,
            });
        };
        return (
            <>
                <div className="fixed inset-0 z-[540]" onClick={() => setDrawingSettings(null)} />
                <div className={`fixed z-[550] w-[264px] rounded-2xl border shadow-2xl p-2.5 max-h-[min(68vh,360px)] overflow-y-auto overscroll-contain custom-scrollbar ${isDarkMode ? 'bg-[#18181b] border-white/10 text-zinc-200' : 'bg-white border-slate-200 text-slate-700'}`} style={{ left: px, top: py }}>
                    <div className="flex items-center justify-between mb-1.5">
                        <span className="text-[10px] font-black uppercase tracking-widest opacity-50">Drawing settings</span>
                        <button onClick={() => setDrawingSettings(null)} className="w-6 h-6 rounded-lg flex items-center justify-center opacity-60 hover:opacity-100 -mr-1"><X size={13} /></button>
                    </div>
                    <div className="text-[10px] font-bold mb-1 opacity-60 leading-none">Color</div>
                    <div className="flex flex-wrap gap-1.5 mb-1.5">
                        {['#2962ff', '#FF4F01', '#10b981', '#ef4444', '#f59e0b', '#8b5cf6', '#ec4899', '#787b86', '#ffffff', '#000000'].map(c => (
                            <button key={c} onClick={() => updateDrawingProperty(sd.id, { color: c })} aria-label={`Color ${c}`} className={`w-7 h-8 rounded-lg ring-1 ring-inset ${sd.color === c ? 'ring-2 ring-[#2962ff] scale-[1.04]' : (isDarkMode ? 'ring-white/10' : 'ring-slate-300')}`} style={{ backgroundColor: c }} />
                        ))}
                    </div>
                    {sd.type !== 'text' && (
                        <>
                            <div className="text-[10px] font-bold mb-1 opacity-60 leading-none">Width</div>
                            <div className="flex gap-1 mb-1.5">
                                {[1, 2, 3, 4].map(w => (
                                    <button key={w} onClick={() => updateDrawingProperty(sd.id, { strokeWidth: w })} className={`flex-1 py-1 rounded-lg text-[11px] font-bold ${(sd.strokeWidth || 1) === w ? 'bg-[#2962ff] text-white' : (isDarkMode ? 'bg-white/[0.06] hover:bg-white/10' : 'bg-slate-100 hover:bg-slate-200')}`}>{w}px</button>
                                ))}
                            </div>
                            <div className="text-[10px] font-bold mb-1 opacity-60 leading-none">Style</div>
                            <div className="flex gap-1 mb-1.5">
                                {(['solid', 'dashed', 'dotted'] as const).map(st => (
                                    <button key={st} onClick={() => updateDrawingProperty(sd.id, { strokeStyle: st })} className={`flex-1 py-1 rounded-lg text-[11px] font-bold capitalize ${(sd.strokeStyle || 'solid') === st ? 'bg-[#2962ff] text-white' : (isDarkMode ? 'bg-white/[0.06] hover:bg-white/10' : 'bg-slate-100 hover:bg-slate-200')}`}>{st === 'solid' ? 'Line' : st}</button>
                                ))}
                            </div>
                        </>
                    )}
                    {(sd.type === 'trendline' || sd.type === 'ray') && (
                        <div className="flex gap-1 mb-1.5">
                            <button onClick={() => updateDrawingProperty(sd.id, { extendLeft: !sd.extendLeft })} className={`flex-1 py-1 rounded-lg text-[11px] font-bold ${sd.extendLeft ? 'bg-[#2962ff] text-white' : (isDarkMode ? 'bg-white/[0.06] hover:bg-white/10' : 'bg-slate-100 hover:bg-slate-200')}`}>Extend ←</button>
                            <button onClick={() => updateDrawingProperty(sd.id, { extendRight: !sd.extendRight })} className={`flex-1 py-1 rounded-lg text-[11px] font-bold ${sd.extendRight ? 'bg-[#2962ff] text-white' : (isDarkMode ? 'bg-white/[0.06] hover:bg-white/10' : 'bg-slate-100 hover:bg-slate-200')}`}>Extend →</button>
                        </div>
                    )}
                    {sd.type === 'rect' && (
                        <button onClick={() => updateDrawingProperty(sd.id, { fillVisible: sd.fillVisible === false })} className={`w-full py-1 mb-1.5 rounded-lg text-[11px] font-bold ${sd.fillVisible !== false ? 'bg-[#2962ff] text-white' : (isDarkMode ? 'bg-white/[0.06] hover:bg-white/10' : 'bg-slate-100 hover:bg-slate-200')}`}>Fill {sd.fillVisible !== false ? 'on' : 'off'}</button>
                    )}
                    {(sd.type === 'long' || sd.type === 'short') && (
                        <div className="flex items-center gap-1.5 mb-1.5">
                            <span className="text-[10px] font-bold opacity-60">R:R</span>
                            <input key={sd.id + curRR.toFixed(2)} defaultValue={curRR.toFixed(2)} inputMode="decimal" className={`w-16 px-2 py-1 rounded-lg text-[11px] font-bold outline-none ${isDarkMode ? 'bg-white/[0.06] border border-white/10' : 'bg-slate-100 border border-slate-200'}`} onBlur={(e) => applyRR(parseFloat(e.target.value))} onKeyDown={(e) => { if (e.key === 'Enter') applyRR(parseFloat((e.target as HTMLInputElement).value)); }} />
                            <span className="text-[10px] opacity-50 leading-none">drag TP/SL</span>
                        </div>
                    )}
                    {sd.type === 'text' && (
                        <div className="mb-1.5">
                            <input defaultValue={sd.text || 'Text'} className={`w-full px-2 py-1 mb-1 rounded-lg text-xs font-bold outline-none ${isDarkMode ? 'bg-white/[0.06] border border-white/10' : 'bg-slate-100 border border-slate-200'}`} onBlur={(e) => updateDrawingProperty(sd.id, { text: e.target.value || 'Text' })} onKeyDown={(e) => { if (e.key === 'Enter') updateDrawingProperty(sd.id, { text: (e.target as HTMLInputElement).value || 'Text' }); }} />
                            <div className="flex gap-1">
                                {[12, 14, 18, 24].map(fs => (
                                    <button key={fs} onClick={() => updateDrawingProperty(sd.id, { fontSize: fs })} className={`flex-1 py-1 rounded-lg text-[11px] font-bold ${(sd.fontSize || 14) === fs ? 'bg-[#2962ff] text-white' : (isDarkMode ? 'bg-white/[0.06] hover:bg-white/10' : 'bg-slate-100 hover:bg-slate-200')}`}>{fs}</button>
                                ))}
                            </div>
                        </div>
                    )}
                    <div className="flex gap-1 mt-1">
                        <button onClick={() => { handleDuplicateDrawing(sd); setDrawingSettings(null); }} className={`flex-1 py-1 rounded-lg text-[11px] font-bold ${isDarkMode ? 'bg-white/[0.06] hover:bg-white/10' : 'bg-slate-100 hover:bg-slate-200'}`}>Duplicate</button>
                        <button onClick={() => { updateDrawingProperty(sd.id, { isLocked: !sd.isLocked }); }} className={`flex-1 py-1 rounded-lg text-[11px] font-bold ${isDarkMode ? 'bg-white/[0.06] hover:bg-white/10' : 'bg-slate-100 hover:bg-slate-200'}`}>{sd.isLocked ? 'Unlock' : 'Lock'}</button>
                        <button onClick={() => { const next = drawings.filter(d => d.id !== sd.id); setDrawings(next); pushToHistory(next); setSelectedIds([]); setDrawingSettings(null); }} className="flex-1 py-1 rounded-lg text-[11px] font-bold text-rose-500 hover:bg-rose-500/10">Delete</button>
                    </div>
                </div>
            </>
        );
    })() : null;


    return (
        <div className={`w-full h-full flex flex-col overflow-hidden font-sans ${isDarkMode ? 'bg-black text-zinc-200' : 'bg-white text-slate-900'}`} onMouseUp={handleMouseUp}>
            {!isFullscreenCanvas && (
            <div className={`h-14 sm:h-16 shrink-0 border-b flex items-center justify-between px-3 sm:px-8 z-50 relative shadow-sm gap-2 overflow-visible ${isDarkMode ? 'border-zinc-800 bg-black/95 backdrop-blur-sm' : 'border-slate-200 bg-white/95 backdrop-blur-sm'}`}>
                <div className="flex items-center gap-2 sm:gap-3 w-auto lg:w-[18rem] shrink-0 min-w-0">
                    {(!showWelcome || allData.length > 0) && (
                        <button
                            onClick={() => { setShowWelcome(true); setAllData([]); localStorage.removeItem('jfx_backtest_cached_chart'); localStorage.setItem('jfx_backtest_data_source', 'none'); }}
                            className={`p-1.5 rounded-xl border transition-all ${isDarkMode ? 'bg-black border-zinc-700 text-zinc-400 hover:text-[#FF4F01] hover:border-[#FF4F01]/50' : 'bg-slate-50 border-slate-200 text-slate-500 hover:text-[#FF4F01] hover:border-[#FF4F01]/50'}`}
                            title="Back to Lab Menu"
                        >
                            <ArrowLeftToLine size={14} />
                        </button>
                    )}
                    <h2 className={`text-base font-black uppercase tracking-tight leading-none ${isDarkMode ? 'text-white' : 'text-slate-900'}`}>Backtest Lab</h2>
                </div>

                <div className={`lg:absolute lg:left-1/2 lg:-translate-x-1/2 flex items-center p-1 lg:p-1.5 rounded-xl lg:rounded-2xl border-0 shadow-none shrink-0 overflow-visible bg-transparent`}>
                    <div className={`flex items-center rounded-xl border-0 px-1.5 sm:px-2 relative shrink-0 bg-transparent`}>
                        <div className="relative group/tf">
                            <button onClick={() => setIsTFMenuOpen(!isTFMenuOpen)} className={`flex items-center gap-1 sm:gap-2 px-2 sm:px-3 py-1.5 sm:py-2 rounded-lg ${isDarkMode ? 'text-zinc-300 hover:text-white' : 'text-slate-600 hover:text-slate-900'}`}>
                                <span className="text-xs font-black">{timeframe}</span>
                                <ChevronDown size={12} />
                                {(isCtraderFetching || isFetching) && <Loader2 size={11} className="animate-spin text-[#FF4F01] shrink-0 ml-1" />}
                            </button>
                            {isTFMenuOpen && (
                                <>
                                    <div className="fixed inset-0 z-40" onClick={() => setIsTFMenuOpen(false)} />
                                    <div className={`absolute top-full left-0 mt-2 w-48 border rounded-2xl shadow-2xl p-2 z-[100] ${isDarkMode ? 'bg-black border-zinc-700' : 'bg-white border-slate-200'}`}>
                                        {['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'].map(tf => (
                                            <button key={tf} onClick={() => { setTimeframe(tf); setIsTFMenuOpen(false); handleFetchActiveSourceData(undefined, tf); }} className={`w-full flex items-center justify-between px-3 py-3 rounded-xl text-left ${timeframe === tf ? 'bg-[#FF4F01] text-white' : (isDarkMode ? 'text-zinc-400 hover:bg-white/5 hover:text-white' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900')}`}>
                                                <span className="text-sm font-black">{tf}</span>
                                                {timeframe === tf && <Check size={14} className="text-white" />}
                                            </button>
                                        ))}
                                    </div>
                                </>
                            )}
                        </div>
                    </div>
                </div>

                <div className="flex items-center gap-2 sm:gap-4 justify-end shrink-0">
                    {allData.length > 0 && (
                        <div className="flex items-center gap-1 sm:gap-2">
                            <button onClick={stepBack} disabled={currentIndex <= 0} title="Scroll Left" className={`p-1 rounded-lg transition-all ${currentIndex <= 0 ? 'opacity-30 cursor-not-allowed' : isDarkMode ? 'hover:bg-white/5 text-zinc-400' : 'hover:bg-slate-100 text-slate-500'}`}>
                                <ChevronLeft size={14} />
                            </button>
                            <div className="hidden min-[375px]:flex flex-col w-[72px] xs:w-24 sm:w-56">
                                <div className="hidden sm:flex justify-between items-center mb-1">
                                    <span className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">Replay Progress</span>
                                    <span className={`text-[10px] font-mono font-bold ${isDarkMode ? 'text-zinc-400' : 'text-slate-600'}`}>
                                        {currentIndex + 1} / {allData.length} Bars
                                    </span>
                                </div>
                                <div className={`sm:hidden text-[8px] font-mono font-bold text-center ${isDarkMode ? 'text-zinc-400' : 'text-slate-600'}`}>{currentIndex + 1}/{allData.length}</div>
                                <div
                                    onClick={handleProgressBarClick}
                                    className={`w-full h-1.5 rounded-full overflow-hidden cursor-pointer ${isDarkMode ? 'bg-black hover:bg-zinc-900' : 'bg-slate-200 hover:bg-slate-300'} transition-colors`}
                                    title="Click to jump to bar"
                                >
                                    <div
                                        className="h-full bg-emerald-500 transition-all duration-300 ease-out"
                                        style={{ width: `${Math.min(100, ((currentIndex + 1) / allData.length) * 100)}%` }}
                                    />
                                </div>
                            </div>
                            <button onClick={stepForward} disabled={currentIndex >= allData.length - 1} title="Scroll Right" className={`p-1 rounded-lg transition-all ${currentIndex >= allData.length - 1 ? 'opacity-30 cursor-not-allowed' : isDarkMode ? 'hover:bg-white/5 text-zinc-400' : 'hover:bg-slate-100 text-slate-500'}`}>
                                <ChevronRight size={14} />
                            </button>
                        </div>
                    )}
                    <div className={`w-px h-6 ${isDarkMode ? 'bg-zinc-800' : 'bg-slate-200'}`} />
                    <div className="relative">
                        <button
                            onClick={() => setIsRotateMenuOpen(!isRotateMenuOpen)}
                            title={`Screen rotation: ${orientationLabel(orientationLock)}`}
                            className={`p-2 rounded-lg touch-manipulation ${orientationLock !== 'auto' ? 'text-[#FF4F01]' : isDarkMode ? 'hover:bg-black text-zinc-400' : 'hover:bg-slate-100 text-slate-500'}`}
                        >
                            <Smartphone size={20} />
                        </button>
                        {isRotateMenuOpen && (
                            <>
                                <div className="fixed inset-0 z-40" onClick={() => setIsRotateMenuOpen(false)} />
                                <div className={`absolute top-full right-0 mt-2 w-56 border rounded-2xl shadow-2xl p-2 z-[100] ${isDarkMode ? 'bg-black border-zinc-700' : 'bg-white border-slate-200'}`}>
                                    <p className={`px-3 pt-2 pb-1 text-[9px] font-black uppercase tracking-widest ${isDarkMode ? 'text-zinc-500' : 'text-slate-400'}`}>Rotate screen</p>
                                    {ORIENTATION_OPTIONS.map(opt => (
                                        <button
                                            key={opt.value}
                                            onClick={() => handleOrientationSelect(opt.value)}
                                            className={`w-full flex items-center justify-between gap-2 px-3 py-3 rounded-xl text-left touch-manipulation ${orientationLock === opt.value ? 'bg-[#FF4F01] text-white' : (isDarkMode ? 'text-zinc-400 hover:bg-white/5 hover:text-white' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900')}`}
                                        >
                                            <span>
                                                <span className="block text-sm font-black">{opt.label}</span>
                                                <span className={`block text-[10px] font-bold ${orientationLock === opt.value ? 'text-white/80' : 'opacity-60'}`}>{opt.hint}</span>
                                            </span>
                                            {orientationLock === opt.value && <Check size={14} className="text-white shrink-0" />}
                                        </button>
                                    ))}
                                </div>
                            </>
                        )}
                    </div>
                    <button
                        onClick={() => setIsWatchlistOpen(!isWatchlistOpen)}
                        title="Toggle Watchlist Sidebar"
                        className={`p-2 rounded-lg ${isWatchlistOpen ? 'bg-black text-white' : isDarkMode ? 'hover:bg-black text-zinc-400' : 'hover:bg-slate-100 text-slate-500'}`}
                    >
                        <List size={20} />
                    </button>
                </div>
            </div>
            )}

            <div className={`flex-1 flex relative overflow-hidden min-h-0 group ${isDarkMode ? 'bg-black' : 'bg-slate-50'}`}>
                <div
                    ref={chartContainerRef}
                    className="relative flex-1 w-full h-full min-h-0 min-w-0 outline-none"
                    style={{ touchAction: activeTool !== 'cursor' ? 'none' : 'pan-y' }}
                    onContextMenu={handleContextMenuInternal}
                    onMouseDown={onMouseDown}
                    onMouseMove={onMouseMove}
                    onMouseUp={handleMouseUp}
                    onTouchStart={onTouchStart}
                    onTouchMove={onTouchMove}
                    onTouchEnd={onTouchEnd}
                >
                <DrawingToolbarV2
                    activeTool={activeTool}
                    setActiveTool={setActiveTool}
                    clearDrawings={clearDrawings}
                    magnetMode={magnetMode}
                    toggleMagnetMode={toggleMagnetModeCb}
                    isLocked={isLocked}
                    toggleLocked={toggleLockedCb}
                    orientation={toolbarOrientation}
                    toggleOrientation={toggleToolbarOrientationCb}
                    isDarkMode={isDarkMode}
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
                    selectedDrawingId={selectedDrawingId}
                    selectedIds={selectedIds}
                    onDeleteSelected={deleteSelected}
                    stickyMode={stickyMode}
                    toggleStickyMode={() => setStickyMode((v: boolean) => !v)}
                />
                    <ChartErrorBoundary>
                        <CustomChart
                            data={allData.slice(0, currentIndex + 1)}
                            trades={history as any}
                            drawings={drawings}
                            isDarkMode={isDarkMode}
                            symbol={symbol}
                            timeframe={timeframe}
                            tradingView
                            isSelectBarMode={isSelectBarMode}
                            selectBarIndex={selectBarIndex}
                            onSelectBar={(idx) => { setCurrentIdx(idx); setIsSelectBarMode(false); setSelectBarIndex(null); }}
                            onSelectBarMove={(idx) => setSelectBarIndex(idx)}
                            onCoordinatesChange={handleCoordinatesChange}
                            onMouseUpdate={(x, y) => setMousePos({ x, y })}
                            onViewStateChange={handleViewStateChange}
                            initialViewState={chartViewState}
                            disablePan={activeTool !== 'cursor' || isSelectBarMode}
                            selectedIds={selectedIds}
                            selectedDrawingId={selectedDrawingId}
                            hoveredDrawingId={hoveredDrawingId}
                            previewDrawing={currentDrawing}
                            previewMouse={mousePos}
                            snapIndicator={snapIndicator}                        >
                            <DrawingLayer drawings={drawings} currentDrawing={currentDrawing} selectedDrawingId={selectedDrawingId} hoveredDrawingId={hoveredDrawingId} mousePos={mousePos} chart={chartRef.current} series={candlestickSeriesRef.current} containerWidth={dimensions.width} containerHeight={dimensions.height} activeTool={activeTool} isSelectBarMode={isSelectBarMode} onMouseDownHandle={handleMouseDownHandle} onSelectDrawing={handleSelectDrawing} onHoverDrawing={setHoveredDrawingId} onContextMenuDrawing={handleContextMenuDrawing} onDoubleClickDrawing={handleDoubleClickDrawing} selectedIds={selectedIds} tick={tick} isLocked={isLocked} isDarkMode={isDarkMode} />
                        </CustomChart>
                    </ChartErrorBoundary>

                    {/* Pair/TF loading feedback: dims the previous chart under a
                        status card so switching pairs never looks like a freeze.
                        Delayed by beginChartLoading, so cache hits never flash it. */}
                    <AnimatePresence>
                        {chartLoadingLabel && !showWelcome && (
                            <motion.div
                                key="chart-loading-overlay"
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                transition={{ duration: 0.15 }}
                                className={`absolute inset-0 z-[55] flex items-center justify-center ${isDarkMode ? 'bg-black/50' : 'bg-white/60'} backdrop-blur-[2px]`}
                            >
                                <div className={`flex items-center gap-4 px-6 py-4 rounded-2xl border shadow-2xl ${isDarkMode ? 'bg-black/90 border-zinc-700' : 'bg-white/95 border-slate-200'}`}>
                                    <Loader2 size={22} className="animate-spin text-[#FF4F01] shrink-0" />
                                    <div>
                                        <p className={`text-sm font-black uppercase tracking-tight ${isDarkMode ? 'text-white' : 'text-slate-900'}`}>Loading {chartLoadingLabel}</p>
                                        <p className={`text-[9px] font-bold uppercase tracking-widest mt-0.5 ${isDarkMode ? 'text-zinc-500' : 'text-slate-400'}`}>Fetching history — first load can take a few seconds</p>
                                    </div>
                                </div>
                            </motion.div>
                        )}
                    </AnimatePresence>

                    {/* Start Screen: single guided entry point (resume / start
                        fresh / connect) replacing the old 4-card grid. */}
                    <AnimatePresence>
                        {showWelcome && (
                            <motion.div
                                key="start-screen"
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                transition={{ duration: 0.2 }}
                                className="absolute inset-0 z-[60]"
                            >
                                <StartScreen
                                    isDarkMode={isDarkMode}
                                    defaultSymbol={symbol}
                                    defaultTimeframe={timeframe}
                                    onOpenWatchlist={() => setIsWatchlistOpen(true)}
                                />
                            </motion.div>
                        )}
                    </AnimatePresence>

                    <AnimatePresence>
                        {isImporting && (
                            <motion.div
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                className="absolute inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-md"
                            >
                                <div className="flex flex-col items-center gap-6">
                                    <div className="relative">
                                        <div className="w-20 h-20 border-2 border-dashed border-zinc-800 rounded-full animate-spin" />
                                        <div className="absolute inset-0 flex items-center justify-center">
                                            <FileUp size={32} className="text-[#FF4F01] animate-pulse" />
                                        </div>
                                    </div>
                                    <div className="text-center space-y-2">
                                        <h3 className="text-xl font-black uppercase tracking-tight text-white">Importing Data</h3>
                                        <div className="flex items-center gap-2">
                                            <div className="flex gap-1">
                                                {[0, 1, 2].map(i => (
                                                    <motion.div
                                                        key={i}
                                                        animate={{ opacity: [0.3, 1, 0.3] }}
                                                        transition={{ duration: 1, repeat: Infinity, delay: i * 0.2 }}
                                                        className="w-1.5 h-1.5 rounded-full bg-[#FF4F01]"
                                                    />
                                                ))}
                                            </div>
                                            <p className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Processing JSON structures</p>
                                        </div>
                                    </div>
                                </div>
                            </motion.div>
                        )}
                    </AnimatePresence>

                    {/* cTrader Auth Required Modal */}
                    <CtraderAuthModal
                        isOpen={showCtraderAuthModal}
                        isDarkMode={isDarkMode}
                        onClose={() => setShowCtraderAuthModal(false)}
                        onConnect={async () => {
                            setShowCtraderAuthModal(false);
                            await handleConnectCtrader();
                        }}
                    />
                </div>

                {/* TradingView-style Watchlist Sidebar — fixed overlay drawer on mobile */}
                {isWatchlistOpen && (
                    <div className="fixed inset-0 z-[65] lg:hidden bg-black/40 backdrop-blur-[1px]" onClick={() => setIsWatchlistOpen(false)} aria-hidden />
                )}
                <div className={`${isWatchlistOpen ? 'translate-x-0' : 'translate-x-full'} fixed lg:static inset-y-0 right-0 z-[70] lg:z-auto w-[85vw] max-w-[320px] lg:w-72 lg:max-w-none border-l flex flex-col overflow-hidden transition-transform duration-300 lg:shrink-0 ${isWatchlistOpen ? 'lg:w-72' : 'lg:w-0 lg:border-l-0'} ${isDarkMode ? 'bg-[#000000] border-[#27272a]' : 'bg-white border-slate-200'}`}>
                    <div className="p-4 border-b shrink-0 flex items-center justify-between">
                        <h3 className="font-bold text-sm">Watchlist</h3>
                        <button onClick={() => setIsWatchlistOpen(false)} className="opacity-50 hover:opacity-100"><X size={16} /></button>
                    </div>
                    <div className="flex p-2 gap-1 overflow-x-auto border-b no-scrollbar">
                        {(Object.keys(WATCHLISTS)).map(cat => (
                            <button key={cat} onClick={() => setWatchlistCategory(cat)} className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap ${watchlistCategory === cat ? 'bg-[#FF4F01] text-white' : isDarkMode ? 'hover:bg-black text-zinc-400' : 'hover:bg-slate-100 text-slate-600'}`}>{cat}</button>
                        ))}
                    </div>
                    <div className="flex-1 overflow-y-auto custom-scrollbar p-2">
                        {sortedWatchlist.map(fullSymbol => {
                            const isStarred = starredSymbols.includes(fullSymbol);
                            const displaySymbol = fullSymbol.split(':')[1] || fullSymbol;
                            const bareSymbol = displaySymbol;
                            const isActive = symbol === bareSymbol;
                            return (
                                <button key={fullSymbol} onClick={() => handleWatchlistSymbolClick(fullSymbol)} className={`w-full flex items-center justify-between p-3 rounded-lg text-left group ${isActive ? (isDarkMode ? 'bg-[#FF4F01]/10 text-[#FF4F01]' : 'bg-[#FF4F01]/10 text-[#FF4F01]') : isDarkMode ? 'hover:bg-black text-zinc-300' : 'hover:bg-slate-50 text-slate-700'}`}>                                    <span className="font-bold text-sm">{displaySymbol}</span>
                                    <div onClick={(e) => toggleStar(fullSymbol, e)} className={`opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-black/10 dark:hover:bg-white/10 ${isStarred ? 'opacity-100 text-amber-400' : 'text-zinc-500'}`}>
                                        <Star size={14} fill={isStarred ? 'currentColor' : 'none'} />
                                    </div>
                                </button>
                            );
                        })}
                    </div>
                </div>
            </div>

            {/* Desktop / tablet replay bar — hidden on mobile (replaced by the floating replay dock below) and in fullscreen canvas */}
            {!isFullscreenCanvas && (
            <div className={`hidden lg:flex h-12 lg:h-14 shrink-0 border-t items-center px-3 lg:px-8 justify-between relative z-20 gap-2 overflow-x-auto no-scrollbar ${isDarkMode ? 'border-zinc-800 bg-black' : 'border-slate-200 bg-white'}`}>
                    <div className="hidden lg:flex items-center gap-3 shrink-0">
                    </div>
                    <div className={`lg:absolute lg:left-1/2 lg:-translate-x-1/2 flex items-center gap-1 lg:gap-2 p-1 rounded-xl lg:rounded-2xl border backdrop-blur shadow-2xl shrink-0 ${isDarkMode ? 'bg-black/80 border-zinc-800' : 'bg-slate-50/80 border-slate-200'}`}>
                        <button onClick={() => setIsSelectBarMode(!isSelectBarMode)} className={`flex items-center gap-2 px-3 py-1.5 rounded-xl font-black text-[10px] uppercase tracking-widest ${isSelectBarMode ? 'bg-rose-500/20 text-rose-500 border border-rose-500/30' : (isDarkMode ? 'hover:bg-black text-zinc-400 border border-transparent' : 'hover:bg-slate-200 text-slate-500 border border-transparent')}`}><ArrowLeftToLine size={16} /> Select bar</button>
                        <div className={`w-px h-5 mx-1 ${isDarkMode ? 'bg-black' : 'bg-slate-200'}`} />
                        <button onClick={handleZoomOut} disabled={allData.length === 0} title="Zoom Out" className={`p-2 rounded-xl ${allData.length === 0 ? 'opacity-30 cursor-not-allowed' : (isDarkMode ? 'hover:bg-black text-zinc-400' : 'hover:bg-slate-200 text-slate-500')}`}><ZoomOut size={16} /></button>
                        <span className={`text-[10px] font-mono font-bold min-w-[40px] text-center ${isDarkMode ? 'text-zinc-400' : 'text-slate-500'}`}>{zoomLevel}%</span>
                        <button onClick={handleZoomIn} disabled={allData.length === 0} title="Zoom In" className={`p-2 rounded-xl ${allData.length === 0 ? 'opacity-30 cursor-not-allowed' : (isDarkMode ? 'hover:bg-black text-zinc-400' : 'hover:bg-slate-200 text-slate-500')}`}><ZoomIn size={16} /></button>
                        <div className={`w-px h-4 mx-1 ${isDarkMode ? 'bg-black' : 'bg-slate-200'}`} />
                        <button 
                            onClick={handleResetView} 
                            disabled={allData.length === 0} 
                            title="Reset View" 
                            className={`px-2 py-1 rounded-lg text-[9px] font-black uppercase tracking-widest ${allData.length === 0 ? 'opacity-30 cursor-not-allowed' : (isDarkMode ? 'bg-black text-zinc-400 hover:bg-black hover:text-white' : 'bg-slate-100 text-slate-500 hover:bg-slate-200 hover:text-slate-700')}`}
                        >
                            Reset
                        </button>
                        <div className={`w-px h-5 mx-1 ${isDarkMode ? 'bg-black' : 'bg-slate-200'}`} />
                        <button onClick={centerChart} disabled={allData.length === 0} title="Fit Chart" className={`flex items-center gap-2 px-3 py-1.5 rounded-xl font-black text-[10px] uppercase tracking-widest ${allData.length === 0 ? 'opacity-30 cursor-not-allowed' : (isDarkMode ? 'hover:bg-black text-zinc-400 border border-transparent' : 'hover:bg-slate-200 text-slate-500 border border-transparent')}`}><Search size={16} /></button>
                        <div className={`w-px h-5 mx-1 ${isDarkMode ? 'bg-black' : 'bg-slate-200'}`} />
                        <button onClick={resetReplay} className={`p-2 rounded-xl ${isDarkMode ? 'hover:bg-black text-zinc-400' : 'hover:bg-slate-200 text-slate-500'}`}><RotateCcw size={18} /></button>
                        <button onClick={() => setIsPlaying(!isPlaying)} disabled={isFetching || allData.length === 0} className={`w-9 h-9 flex items-center justify-center rounded-xl bg-[#FF4F01] text-white shadow-lg shadow-[#FF4F01]/30`}>{isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}</button>
                        <button onClick={stepForward} disabled={isFetching || allData.length === 0} className={`p-2 rounded-xl ${isDarkMode ? 'hover:bg-black text-zinc-400' : 'hover:bg-slate-200 text-slate-500'}`}><StepForward size={18} /></button>
                    </div>
                    <div className="flex items-center gap-4">
                        {isLocked && (
                            <div className="flex items-center gap-2">
                                <span className="px-2 py-1 rounded bg-rose-500/20 text-rose-500 text-[8px] font-black uppercase tracking-widest">LOCKED</span>
                            </div>
                        )}
                        <div className="flex flex-col items-end gap-1 relative">
                            <button onClick={() => setIsSpeedMenuOpen(!isSpeedMenuOpen)} className="flex flex-col items-end gap-1 opacity-70 hover:opacity-100">
                                <span className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">Replay Speed</span>
                                <div className={`flex items-center gap-2 px-2 py-0.5 rounded border ${isDarkMode ? 'bg-black border-zinc-800' : 'bg-slate-100 border-slate-200'}`}><span className="text-[10px] font-mono font-black text-[#FF4F01]">{playSpeed === 1000 ? '0.5x' : playSpeed === 500 ? '1.0x' : playSpeed === 200 ? '2.5x' : '10x'}</span><ChevronDown size={12} /></div>
                            </button>
                            {isSpeedMenuOpen && (
                                <>
                                    <div className="fixed inset-0 z-40" onClick={() => setIsSpeedMenuOpen(false)} />
                                    <div className={`absolute bottom-full right-0 mb-4 w-48 border rounded-xl shadow-2xl p-2 z-50 ${isDarkMode ? 'bg-black border-zinc-800' : 'bg-white border-slate-200'}`}>
                                        {[{ l: '0.5x', v: 1000 }, { l: '1.0x', v: 500 }, { l: '2.5x', v: 200 }, { l: '10x', v: 50 }].map(opt => (
                                            <button key={opt.v} onClick={() => { setPlaySpeed(opt.v); setIsSpeedMenuOpen(false); }} className={`w-full text-left px-3 py-2.5 rounded-lg text-xs font-bold flex items-center justify-between ${playSpeed === opt.v ? 'bg-[#FF4F01]/10 text-[#FF4F01]' : (isDarkMode ? 'text-zinc-400 hover:bg-white/5' : 'text-slate-600 hover:bg-slate-50')}`}><span>{opt.l}</span>{playSpeed === opt.v && <Check size={14} />}</button>
                                        ))}
                                    </div>
                                </>
                            )}
                        </div>
                        {history.length > 0 && (
                            <div className="flex items-center gap-2">
                                <span className="text-[9px] font-bold uppercase tracking-widest text-zinc-500">{history.length} trade{history.length !== 1 ? 's' : ''}</span>
                                <button onClick={handleUndoTrade} title="Undo Last Trade" className={`p-1.5 rounded-lg ${isDarkMode ? 'hover:bg-black text-zinc-400' : 'hover:bg-slate-200 text-slate-500'}`}>
                                    <RotateCcw size={14} />
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            )}
            {/* Mobile replay dock — replaces the global MobileDock while a chart is open.
                Same floating liquid-glass island styling as MobileNav. In fullscreen
                canvas it floats over the chart (no reserved spacer) with the
                fullscreen toggle riding the bottom-right corner. */}
            {isChartOpen && (
                <>
                {/* In-flow spacer reserves layout space so the fixed dock below
                    never covers the chart's date axis or vertical scale. */}
                {!isFullscreenCanvas && (
                <div className="lg:hidden h-[60px] [@media(orientation:landscape)]:h-[48px] shrink-0" aria-hidden />
                )}
                <div className={isFullscreenCanvas
                    ? "lg:hidden fixed z-[100] pointer-events-none select-none bottom-2 left-1/2 -translate-x-1/2 w-[420px] max-w-[92vw]"
                    : "lg:hidden fixed bottom-0 left-0 right-0 z-[100] pointer-events-none select-none safe-area-inset-bottom pb-3 [@media(orientation:landscape)]:pb-2"}>
                    <nav className="mx-3.5 [@media(orientation:landscape)]:mx-auto [@media(orientation:landscape)]:max-w-[420px] pointer-events-auto">
                        <div className="flex items-center justify-between px-2 py-1 rounded-[28px] bg-white/[0.08] backdrop-blur-2xl border border-white/[0.10] shadow-[0_12px_40px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.08)]">
                            <button
                                onClick={() => setIsSelectBarMode(!isSelectBarMode)}
                                aria-label="Select bar"
                                className={`flex flex-col items-center justify-center gap-1 flex-1 py-1.5 px-1.5 rounded-[20px] transition-all min-h-[42px] touch-manipulation ${isSelectBarMode ? 'bg-[#FF4F01] text-white shadow-[0_2px_12px_rgba(255,79,1,0.35)] font-bold' : 'text-zinc-400'}`}
                            >
                                <ArrowLeftToLine size={17} strokeWidth={isSelectBarMode ? 2.5 : 2} />
                                <span className="text-[10px] tracking-tight leading-none font-medium">Bar</span>
                            </button>
                            <button
                                onClick={resetReplay}
                                aria-label="Restart replay"
                                className="flex flex-col items-center justify-center gap-1 flex-1 py-1.5 px-1.5 rounded-[20px] transition-all min-h-[42px] touch-manipulation text-zinc-400"
                            >
                                <RotateCcw size={17} strokeWidth={2} />
                                <span className="text-[10px] tracking-tight leading-none font-medium">Replay</span>
                            </button>
                            <button
                                onClick={() => setIsPlaying(!isPlaying)}
                                disabled={isFetching || allData.length === 0}
                                aria-label={isPlaying ? 'Pause' : 'Play'}
                                className="flex flex-col items-center justify-center gap-1 flex-1 py-1.5 px-1.5 rounded-[20px] transition-all min-h-[42px] touch-manipulation bg-[#FF4F01] text-white shadow-[0_2px_12px_rgba(255,79,1,0.35)] font-bold disabled:opacity-50"
                            >
                                {isPlaying ? <Pause size={17} strokeWidth={2.5} fill="currentColor" /> : <Play size={17} strokeWidth={2.5} fill="currentColor" />}
                                <span className="text-[10px] tracking-tight leading-none font-bold">{isPlaying ? 'Pause' : 'Play'}</span>
                            </button>
                            <button
                                onClick={stepForward}
                                disabled={isFetching || allData.length === 0}
                                aria-label="Step forward"
                                className="flex flex-col items-center justify-center gap-1 flex-1 py-1.5 px-1.5 rounded-[20px] transition-all min-h-[42px] touch-manipulation text-zinc-400 disabled:opacity-50"
                            >
                                <StepForward size={17} strokeWidth={2} />
                                <span className="text-[10px] tracking-tight leading-none font-medium">Step</span>
                            </button>
                            <button
                                onClick={() => {
                                    const speeds = [1000, 500, 200, 50];
                                    const idx = speeds.indexOf(playSpeed);
                                    setPlaySpeed(speeds[(idx + 1) % speeds.length]);
                                }}
                                aria-label="Replay speed"
                                className="flex flex-col items-center justify-center gap-1 flex-1 py-1.5 px-1.5 rounded-[20px] transition-all min-h-[42px] touch-manipulation text-zinc-400"
                            >
                                <Zap size={17} strokeWidth={2} />
                                <span className="text-[10px] tracking-tight leading-none font-medium">{playSpeed === 1000 ? '0.5x' : playSpeed === 500 ? '1.0x' : playSpeed === 200 ? '2.5x' : '10x'}</span>
                            </button>
                        </div>
                    </nav>
                </div>
                </>
            )}
            {/* Landscape corner controls — bottom-right: watchlist drawer +
                fullscreen canvas toggle. Ride above the chart in both modes
                so fullscreen can exit and the watchlist stays reachable. */}
            {isChartOpen && (
                <div
                    className={`hidden [@media(orientation:landscape)]:flex fixed right-3 z-[120] items-center gap-2.5 ${
                        isFullscreenCanvas ? 'bottom-3' : 'bottom-[76px]'
                    }`}
                >
                    <button
                        onClick={() => setIsWatchlistOpen(v => !v)}
                        aria-label="Toggle watchlist"
                        title="Toggle watchlist"
                        className={`w-11 h-11 rounded-full flex items-center justify-center backdrop-blur-xl border transition-all active:scale-95 touch-manipulation ${
                            isWatchlistOpen
                                ? 'bg-[#FF4F01] border-[#FF4F01] text-white shadow-[0_2px_12px_rgba(255,79,1,0.4)]'
                                : 'bg-white/[0.08] border-white/10 text-zinc-200'
                        }`}
                    >
                        <List size={19} strokeWidth={2.2} />
                    </button>
                    <button
                        onClick={() => setIsFullscreenCanvas(v => !v)}
                        aria-label={isFullscreenCanvas ? 'Exit fullscreen chart' : 'Fullscreen chart'}
                        title={isFullscreenCanvas ? 'Exit fullscreen chart' : 'Fullscreen chart'}
                        className={`w-11 h-11 rounded-full flex items-center justify-center backdrop-blur-xl border transition-all active:scale-95 touch-manipulation ${
                            isFullscreenCanvas
                                ? 'bg-[#FF4F01] border-[#FF4F01] text-white shadow-[0_2px_12px_rgba(255,79,1,0.4)]'
                                : 'bg-white/[0.08] border-white/10 text-zinc-200'
                        }`}
                    >
                        {isFullscreenCanvas ? <Minimize size={19} strokeWidth={2.2} /> : <Maximize size={19} strokeWidth={2.2} />}
                    </button>
                </div>
            )}
            {contextMenu && (
                <div className="fixed z-[500] w-48 rounded-xl border shadow-2xl overflow-hidden" style={{ left: contextMenu.x, top: contextMenu.y }}>
                    <div className={`flex flex-col p-1 ${isDarkMode ? 'bg-black border-zinc-800' : 'bg-white border-slate-200'}`}>
                        {contextMenu.drawing.id === 'paste-dummy' ? (
                            <button onClick={() => { const rect = chartContainerRef.current?.getBoundingClientRect(); if (rect) handlePasteDrawing(contextMenu.x - rect.left, contextMenu.y - rect.top); setContextMenu(null); }} className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-bold text-left ${isDarkMode ? 'hover:bg-white/5 text-zinc-300' : 'hover:bg-slate-50 text-slate-600'}`}><StepForward size={14} /> Paste Drawing</button>
                        ) : (
                            <>
                                {clipboard && (
                                    <button onClick={() => { const rect = chartContainerRef.current?.getBoundingClientRect(); if (rect) handlePasteDrawing(contextMenu.x - rect.left, contextMenu.y - rect.top); setContextMenu(null); }} className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-bold text-left ${isDarkMode ? 'hover:bg-white/5 text-zinc-300' : 'hover:bg-slate-50 text-slate-600'}`}><StepForward size={14} /> Paste Here</button>
                                )}
                                <button onClick={() => { handleDuplicateDrawing(contextMenu.drawing); setContextMenu(null); }} className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-bold text-left ${isDarkMode ? 'hover:bg-white/5 text-zinc-300' : 'hover:bg-slate-50 text-slate-600'}`}><StepForward size={14} /> Duplicate</button>
                                <button onClick={() => { updateDrawingProperty(contextMenu.drawing.id, { isLocked: !contextMenu.drawing.isLocked }); setContextMenu(null); }} className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-bold text-left ${isDarkMode ? 'hover:bg-white/5 text-zinc-300' : 'hover:bg-slate-50 text-slate-600'}`}>{contextMenu.drawing.isLocked ? <Unlock size={14} /> : <Lock size={14} />} {contextMenu.drawing.isLocked ? 'Unlock' : 'Lock'}</button>
                                <button onClick={() => { openSettingsFor(contextMenu.drawing.id, contextMenu.x, contextMenu.y); setContextMenu(null); }} className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-bold text-left ${isDarkMode ? 'hover:bg-white/5 text-zinc-300' : 'hover:bg-slate-50 text-slate-600'}`}><SlidersHorizontal size={14} /> Settings…</button>
                                <div className={`h-px mx-2 my-1 ${isDarkMode ? 'bg-black' : 'bg-slate-100'}`} />
                                <button onClick={() => { setDrawings(drawings.filter(d => d.id !== contextMenu.drawing.id)); pushToHistory(drawings.filter(d => d.id !== contextMenu.drawing.id)); setContextMenu(null); setSelectedIds([]); }} className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-bold text-left text-rose-500 hover:bg-rose-500/10"><Trash2 size={14} /> Remove</button>
                            </>
                        )}
                    </div>
                </div>
            )}
            {drawingSettingsPopover}
        </div>
    );
};

export default BacktestLab;
