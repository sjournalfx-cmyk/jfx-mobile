import React, { useEffect, useState } from 'react';
import { CtraderQuotesTab } from './CtraderQuotesTab';
import { CtraderTradeDetail } from './CtraderTradeDetail';
import { CtraderChartView } from './CtraderChartView';
import { CtraderQuoteSheet } from './CtraderQuoteSheet';
import { useCtraderSymbols } from '../../hooks/useCtraderSymbols';
import { haptic } from '../../lib/haptics';

interface CtraderLogTradeTabsProps {
  ctidAccountId?: string | null;
  isDemoMode?: boolean;
  onGoConnect?: () => void;
  currencySymbol?: string;
  /** Fired when the full-screen trade detail opens/closes (hides the bottom nav). */
  onDetailOpenChange?: (open: boolean) => void;
  portfolioId?: string | null;
  timezone?: string;
  /** Agent portfolios: Quotes + chart are view-only (no New Order / quick trade). */
  readOnly?: boolean;
}

/**
 * cTrader-scoped Chart view: MT5-style Quotes picker. Market execution
 * lives in the quote-tap detail page; opened positions live in the
 * bottom-nav Trade tab.
 */
export const CtraderLogTradeTabs: React.FC<CtraderLogTradeTabsProps> = ({
  ctidAccountId,
  isDemoMode,
  onGoConnect,
  currencySymbol = '$',
  onDetailOpenChange,
  portfolioId,
  timezone,
  readOnly = false,
}) => {
  const { symbols, isLoading, error, isDemo, reload } = useCtraderSymbols(ctidAccountId);
  const [symbolId, setSymbolId] = useState<number | null>(null);
  // Full-screen trade page opened from a Quotes row (no bottom nav).
  const [detailId, setDetailId] = useState<number | null>(null);
  // Full-screen chart opened from the quote drawer (no bottom nav).
  const [chartId, setChartId] = useState<number | null>(null);
  // Quote tap drawer (New Order / Chart) — tap no longer jumps straight in.
  const [sheetId, setSheetId] = useState<number | null>(null);

  // Default to the first symbol once loaded; keep the Quotes highlight
  // and the Trade tab in sync.
  useEffect(() => {
    if (symbolId !== null) return;
    if (symbols.length === 0) return;
    setSymbolId(symbols[0].symbolId);
  }, [symbolId, symbols]);

  useEffect(() => {
    setSymbolId(null);
    setDetailId(null);
    setChartId(null);
    setSheetId(null);
  }, [ctidAccountId]);

  // Read-only views never keep a trade detail open (e.g. switching portfolios).
  useEffect(() => {
    if (readOnly) setDetailId(null);
  }, [readOnly]);

  // Re-announce an already-open overlay when this pane becomes active again
  // (kept-mounted tabs restore their internal state on tab switch).
  useEffect(() => {
    onDetailOpenChange?.(detailId !== null || chartId !== null);
  }, [detailId, chartId, onDetailOpenChange]);

  const pickSymbolAndTrade = (id: number) => {
    if (readOnly) return;
    setSymbolId(id);
    setSheetId(null);
    setDetailId(id);
    onDetailOpenChange?.(true);
  };

  const pickSymbolAndChart = (id: number) => {
    setSymbolId(id);
    setSheetId(null);
    setChartId(id);
    onDetailOpenChange?.(true);
  };

  const closeDetail = () => {
    try {
      haptic.selection();
    } catch {}
    setDetailId(null);
    onDetailOpenChange?.(false);
  };

  const closeChart = () => {
    try {
      haptic.selection();
    } catch {}
    setChartId(null);
    onDetailOpenChange?.(false);
  };

  const sheetSymbol = sheetId !== null ? symbols.find((s) => Number(s.symbolId) === Number(sheetId)) ?? null : null;
  const chartSymbol = chartId !== null ? symbols.find((s) => Number(s.symbolId) === Number(chartId)) ?? null : null;

  if (chartId !== null) {
    // Full-screen overlay (fixed inset-0): the tab content column is a
    // block container, so flex-1 collapses and the canvas would fall back
    // to its 300x150 default. Viewport-anchored = definite height.
    return (
      <div className="fixed inset-0 z-[150] bg-[#000000] flex flex-col">
        <CtraderChartView
          ctidAccountId={ctidAccountId}
          isDemo={isDemo}
          symbolId={chartId}
          symbolName={chartSymbol?.symbolName ?? `#${chartId}`}
          digits={chartSymbol?.digits}
          onClose={closeChart}
          symbols={symbols}
          onSymbolChange={(id) => {
            setSymbolId(id);
            setChartId(id);
          }}
          isDemoMode={isDemoMode}
          portfolioId={portfolioId}
          timezone={timezone}
          readOnly={readOnly}
        />
      </div>
    );
  }

  if (detailId !== null && !readOnly) {
    return (
      <CtraderTradeDetail
        ctidAccountId={ctidAccountId}
        isDemoMode={isDemoMode}
        symbols={symbols}
        isDemo={isDemo}
        isLoadingSymbols={isLoading}
        symbolsError={error}
        symbolId={detailId}
        onSymbolChange={(id) => {
          if (id !== null) {
            setSymbolId(id);
            setDetailId(id);
          }
        }}
        onRefreshSymbols={reload}
        onClose={closeDetail}
        onGoConnect={onGoConnect}
        portfolioId={portfolioId}
        timezone={timezone}
      />
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#000000]">
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <CtraderQuotesTab
          symbols={symbols}
          isLoading={isLoading}
          error={error}
          onSelect={(id) => setSheetId(id)}
          onRetry={reload}
          onReconnect={onGoConnect}
          ctidAccountId={ctidAccountId}
          isDemo={isDemo}
          portfolioId={portfolioId}
        />
        {sheetSymbol !== null && sheetId !== null && (
          <CtraderQuoteSheet
            symbolName={sheetSymbol.symbolName}
            onNewOrder={() => pickSymbolAndTrade(sheetId)}
            onChart={() => pickSymbolAndChart(sheetId)}
            onClose={() => setSheetId(null)}
            readOnly={readOnly}
          />
        )}
      </div>
    </div>
  );
};
