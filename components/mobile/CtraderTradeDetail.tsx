import React from 'react';
import { ChevronDown, ChevronLeft } from 'lucide-react';
import { CtraderTradeTab } from './CtraderTradeTab';
import type { CtraderQuoteSymbol } from '../../hooks/useCtraderSymbols';
import { haptic } from '../../lib/haptics';

interface CtraderTradeDetailProps {
  ctidAccountId?: string | null;
  isDemoMode?: boolean;
  symbols: CtraderQuoteSymbol[];
  isDemo: boolean;
  isLoadingSymbols: boolean;
  symbolsError: string | null;
  symbolId: number | null;
  onSymbolChange: (id: number | null) => void;
  onRefreshSymbols: () => void;
  onClose: () => void;
  onGoConnect?: () => void;
  portfolioId?: string | null;
  timezone?: string;
}

/**
 * Full-screen trade page opened from a Quotes row: market execution for the
 * chosen pair only. Position management lives on the Trade tab account card.
 * Closed via back chevron (back to Quotes).
 */
export const CtraderTradeDetail: React.FC<CtraderTradeDetailProps> = ({
  ctidAccountId,
  isDemoMode,
  symbols,
  isDemo,
  isLoadingSymbols,
  symbolsError,
  symbolId,
  onSymbolChange,
  onRefreshSymbols,
  onClose,
  onGoConnect,
  portfolioId,
  timezone,
}) => {
  const symbol = symbols.find((s) => Number(s.symbolId) === Number(symbolId));

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#000000] safe-area-inset-top">
      {/* Sleek, borderless top bar */}
      <div className="shrink-0 flex items-center justify-between px-3 py-2.5 border-b border-white/[0.04]">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => {
              try {
                haptic.selection();
              } catch {}
              onClose();
            }}
            aria-label="Back to quotes"
            title="Back to quotes"
            className="p-2 -ml-1 rounded-xl text-zinc-400 hover:text-white active:scale-95 active:bg-zinc-900 touch-manipulation transition-all"
          >
            <ChevronLeft size={22} />
          </button>

          {/* Instrument Title & Switcher */}
          <div className="relative min-w-0 flex-1">
            <select
              value={symbolId ?? ''}
              onChange={(e) => {
                const val = e.target.value === '' ? null : Number(e.target.value);
                onSymbolChange(val);
              }}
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
              <p className="text-[15px] font-black tracking-tight text-white truncate leading-tight">
                {symbol?.symbolName ?? 'New Order'}
              </p>
              <ChevronDown size={14} className="text-zinc-500 shrink-0" />
            </div>
            <p className="text-[11px] font-medium text-zinc-500 truncate leading-tight mt-0.5">
              {symbol?.description || 'Market order ticket'}
            </p>
          </div>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar">
        <CtraderTradeTab
          ctidAccountId={ctidAccountId}
          isDemoMode={isDemoMode}
          onGoConnect={onGoConnect}
          symbols={symbols}
          isDemo={isDemo}
          isLoadingSymbols={isLoadingSymbols}
          symbolsError={symbolsError}
          symbolId={symbolId}
          onSymbolChange={onSymbolChange}
          onRefreshSymbols={onRefreshSymbols}
          compact
          portfolioId={portfolioId}
          timezone={timezone}
        />
      </div>
    </div>
  );
};
