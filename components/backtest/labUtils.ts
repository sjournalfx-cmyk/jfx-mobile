/**
 * Pure helpers/constants extracted from BacktestLab.tsx (drawing clone/
 * anchor utilities, replay index keys, candle trimming, timeframe and
 * watchlist tables). No React state — safe to unit-test in isolation.
 */
import { Drawing } from './types';

export const BACKTEST_HISTORY_LIMIT = 50;

export const cloneDrawing = (drawing: Drawing): Drawing => ({
    ...drawing,
    p1: { ...drawing.p1 },
    p2: drawing.p2 ? { ...drawing.p2 } : undefined
});

export const cloneDrawings = (drawings: Drawing[]) => drawings.map(cloneDrawing);

// When new data is loaded (e.g. another timeframe), the bar-index (logical)
// anchors of existing drawings are stale. TradingView-style: keep every drawing
// pinned to its original timestamp/price and drop the stale index so it renders
// correctly on the newly loaded bars.
export const stripLogicalAnchors = (drawings: Drawing[]): Drawing[] =>
    drawings.map(d => ({
        ...d,
        p1: { time: d.p1.time, price: d.p1.price },
        p2: d.p2 ? { time: d.p2.time, price: d.p2.price } : undefined,
    }));

export const getReplayIndexKey = (symbol: string, timeframe: string) => `jfx_backtest_currentIndex_${symbol}_${timeframe}`;
export const optimizeCandleData = (data: any[]) => data.map(d => ({
    time: d.time,
    open: Number(d.open.toFixed(5)),
    high: Number(d.high.toFixed(5)),
    low: Number(d.low.toFixed(5)),
    close: Number(d.close.toFixed(5))
}));

export const BACKTEST_TF_SECONDS: Record<string, number> = {
    'M1': 60, 'M5': 300, 'M15': 900, 'M30': 1800, 'H1': 3600, 'H4': 14400, 'D1': 86400
};
export const BACKTEST_TFS = Object.keys(BACKTEST_TF_SECONDS);

// Friendly labels for the armed-tool chip.
export const TOOL_LABELS: Record<string, string> = {
    cursor: 'Cursor', trendline: 'Trend Line', ray: 'Ray', arrow: 'Arrow',
    horizontal: 'Horizontal Line', vertical: 'Vertical Line', rect: 'Rectangle',
    channel: 'Channel', long: 'Long Position', short: 'Short Position',
    fib: 'Fib Retracement', text: 'Text', measure: 'Measure',
};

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
