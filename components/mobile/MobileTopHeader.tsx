import React from 'react';
import { Menu, ChevronDown } from 'lucide-react';
import { haptic } from '../../lib/haptics';
import { portfolioSourceIcon } from '../../lib/portfolioSourceIcon';

export type HomeSubTab = 'dashboard' | 'analytics' | 'overview' | 'trades' | 'discipline' | 'reports';
interface MobileTopHeaderProps {
  isDarkMode?: boolean;
  activeMainTab: string;
  homeSubTab: HomeSubTab;
  onHomeSubTabChange: (tab: HomeSubTab) => void;
  portfolioName?: string;
  portfolioSource?: string | null;
  onOpenDrawer?: () => void;
  onOpenPortfolioSheet?: () => void;
  onOpenFilter?: () => void;
  onOpenCalendarShortcut?: () => void;
  onToggleCurrency?: () => void;
  currencySymbol?: string;
  /** Hide the Home sub-tab strip (Agent portfolio Home is a single screen). */
  hideSubTabs?: boolean;
}

export const MobileTopHeader: React.FC<MobileTopHeaderProps> = ({
  activeMainTab,
  homeSubTab,
  onHomeSubTabChange,
  portfolioName = 'Default Portfolio',
  portfolioSource,
  onOpenDrawer,
  onOpenPortfolioSheet,
  onOpenFilter,
  onToggleCurrency,
  hideSubTabs = false,
}) => {
  const isHome = activeMainTab === 'dashboard' || activeMainTab === 'home';
  const PortfolioIcon = portfolioSourceIcon(portfolioSource);

  return (
    <header className="sticky top-0 z-40 bg-[#000000]/95 border-b border-zinc-800/80 backdrop-blur-xl select-none">
      {/* Top Bar: Hamburger, Portfolio Selector, Actions */}
      <div className="flex items-center justify-between px-3.5 py-2">
        {/* Left: Drawer button */}
        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              try { haptic.light(); } catch {}
              onOpenDrawer?.();
            }}
            aria-label="Open menu"
            className="w-9 h-9 rounded-xl flex items-center justify-center text-zinc-300 hover:text-white active:scale-95 transition-all"
          >
            <Menu size={19} strokeWidth={2.2} />
          </button>
        </div>

        {/* Center: Portfolio Selector — opens the bottom sheet */}
        <button
          onClick={() => {
            try { haptic.selection(); } catch {}
            if (onOpenPortfolioSheet) onOpenPortfolioSheet();
            else onOpenDrawer?.();
          }}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-transparent active:bg-zinc-900/60 transition-all"
        >
          <PortfolioIcon size={15} className="text-zinc-400 shrink-0" strokeWidth={2.2} />
          <span className="text-[15px] font-black tracking-tight leading-[1.3] text-white truncate">{portfolioName}</span>
          <ChevronDown size={16} className="text-zinc-400 shrink-0" strokeWidth={2.5} />
        </button>

        {/* Right spacer (keeps portfolio centered) */}
        <div className="w-9" />
      </div>

      {/* Sub Navigation Tabs */}
      {isHome && !hideSubTabs && (
        <div className="flex items-center gap-1.5 px-3 pb-2.5 overflow-x-auto no-scrollbar snap-x snap-mandatory overscroll-x-contain touch-pan-x scroll-smooth">
          {[
            { id: 'dashboard' as const, label: 'Dashboard' },
            { id: 'overview' as const, label: 'Overview' },
            { id: 'trades' as const, label: 'Trades' },
            { id: 'discipline' as const, label: 'Discipline' },
            { id: 'reports' as const, label: 'Reports' },
          ].map((tab) => {
            const isActive = homeSubTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => {
                  try { haptic.selection(); } catch {}
                  onHomeSubTabChange(tab.id);
                }}
                className={`shrink-0 snap-start px-3.5 py-1.5 rounded-xl text-[12.5px] font-bold whitespace-nowrap transition-all touch-manipulation ${
                  isActive
                    ? 'bg-[#FF4F01]/15 text-[#FF4F01] backdrop-blur-md'
                    : 'text-zinc-400 hover:text-zinc-200 bg-zinc-900/60 hover:bg-zinc-800/80 border border-zinc-800/60'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      )}
    </header>
  );
};
