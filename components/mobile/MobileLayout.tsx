import React, { useState, useMemo, useEffect, useRef, useCallback, Suspense } from 'react';
import { Trade, UserProfile, DailyBias, EASession, Note, Goal, Portfolio, CashTransaction, MAX_PORTFOLIOS } from '../../types';
import { useToast } from '../ui/Toast';
import { type PsychologyInsightsEntry } from '../../lib/psychologyInsights';
import { MobileTopHeader, HomeSubTab } from './MobileTopHeader';
import { MobileDashboardView } from './views/MobileDashboardView';
import { MobileAnalyticsView } from './views/MobileAnalyticsView';
import { MobileNav, AgentMobileNav, type AgentMobileTab } from '../ui/MobileNav';
import { MobileDrawer } from './MobileDrawer';
import { MobilePortfoliosView } from './MobilePortfoliosView';
import { MobilePortfolioSheet } from './MobilePortfolioSheet';
import { MobileFilterModal, MobileFilterState } from './MobileFilterModal';
import Journal from '../Journal';
import Notes from '../Notes';
import LogTrade from '../LogTrade';
import { NoConnectionState } from '../log-trade/NoConnectionState';
import { CtraderLogTradeTabs } from './CtraderLogTradeTabs';
import { CtraderAccountCard } from './CtraderAccountCard';
import { AgentHome } from './AgentHome';
import { AgentRiskView } from './AgentRiskView';
import { useCtraderSymbols } from '../../hooks/useCtraderSymbols';
import EASetup from '../EASetup';
import AIChat from '../AIChat';
import Settings from '../Settings';
import { ChevronLeft, ListChecks, Lock, HelpCircle } from 'lucide-react';
import { haptic } from '../../lib/haptics';
import QuickLogModal from '../QuickLogModal';
import { ChecklistBuilder } from '../discipline/ChecklistBuilder';
import { TradingLocks } from '../discipline/TradingLocks';
import { BrandedLoader } from '../ui/BrandedLoader';
import { useLockChangeNotifications } from '../../hooks/useLockChangeNotifications';
import { safeLazy } from '../../lib/safeLazy';
import { viewAfterPortfolioCreate, findReusableCtraderPortfolio, nextCtraderPortfolioName } from '../../lib/portfolioCreation';

const BacktestLab = safeLazy(() => import('../BacktestLab'));

interface MobileLayoutProps {
  currentView: string;
  onViewChange: (view: string) => void;
  trades: Trade[];
  notes: Note[];
  goals?: Goal[];
  dailyBias: DailyBias[];
  userProfile: UserProfile;
  userEmail?: string | null;
  eaSession?: EASession | null;
  lastKnownBridgeBalance?: import('../../lib/bridgeBalance').StoredBridgeBalance | number | null;
  isBridgeOnline?: boolean;
  isDemoMode?: boolean;
  onToggleDemoMode?: () => void;
  onLogout?: () => void;
  onAddTrade: (trade: Trade) => void | Promise<void> | Promise<import('../../lib/saveReceipt').AddTradeOutcome>;
  onBrokerTradeAdded?: (trade: Trade) => void;
  onUpdateTrade: (trade: Trade) => void | Promise<void> | Promise<boolean>;
  onBatchUpdateTrades: (trades: Trade[]) => Promise<boolean>;
  onTradesAddedBatch?: (trades: Trade[]) => void;
  onTradesDeletedBatch?: (tradeIds: string[]) => void;
  onDeleteTrades: (tradeIds: string[]) => void;
  onEditTrade: (trade: Trade) => void;
  onAddNote: (note: any) => Promise<any>;
  onUpdateNote: (note: any) => Promise<void>;
  onDeleteNote: (noteId: string) => Promise<void>;
  onRestoreNote: (noteId: string) => Promise<void>;
  onUpdateProfile: (profile: any) => Promise<any>;
  isDarkMode?: boolean;
  userId?: string;
  offlineQueue?: Trade[];
  onAddOffline?: (trade: Trade) => void;
  onBatchAddTrades?: (trades: Trade[]) => Promise<void>;
  editingTrade?: Trade | null;
  onClearEditingTrade?: () => void;
  portfolios?: Portfolio[];
  activePortfolioId?: string | null;
  defaultPortfolioId?: string | null;
  canAddPortfolio?: boolean;
  tradeCounts?: Record<string, number>;
  boundKeyCounts?: Record<string, number>;
  onSelectPortfolioId?: (id: string) => void;
  onAddPortfolio?: (input: { name: string; description?: string; purpose?: Portfolio['purpose']; source?: Portfolio['source']; startingBalance?: number; currency?: string }) => Promise<Portfolio>;
  onRemovePortfolio?: (id: string) => Promise<void>;
  onLinkPortfolioAccount?: (portfolioId: string, account: { provider: string; externalAccountId?: string }) => Promise<void> | void;
  linkCollisionCheck?: (provider: string, externalAccountId: string, excludeId?: string) => Portfolio | null;
  onCtraderDisconnect?: () => Promise<void> | void;
  settingsInitialTab?: 'profile' | 'account' | 'appearance' | 'billing' | 'security' | 'developer-tools' | 'help';
  portfolioBalances?: Record<string, number>;
  tradesThisMonth?: number;
  maxTradesPerMonth?: number;
  totalNotes?: number;
  totalImages?: number;
  tradesCount?: number;
  onDeduplicate?: () => Promise<void>;
  migrationVersion?: string;
  dailyPsychologyInsights?: PsychologyInsightsEntry | null;
  onRefreshPsychologyInsights?: () => void;
  isRefreshingPsychologyInsights?: boolean;
  psychologyAnalyzeLimitReached?: boolean;
  cashTransactions?: CashTransaction[];
  activePortfolio?: Portfolio | null;
  activeInitialBalance?: number;
  currentBalance?: number;
  liveBalanceSource?: 'bridge' | 'ctrader' | null;
  isLiveBalance?: boolean;
  /** Linked/selected cTrader account id (App resolves link -> selected fallback). */
  ctraderAccountId?: string | null;
  /** True while cTrader is actively fetching/importing closed trades for the active portfolio. */
  ctraderImporting?: boolean;
}

export const MobileLayout: React.FC<MobileLayoutProps> = ({
  currentView,
  onViewChange,
  trades,
  notes,
  goals = [],
  dailyBias,
  userProfile,
  userEmail,
  eaSession,
  lastKnownBridgeBalance,
  isBridgeOnline,
  isDemoMode,
  onToggleDemoMode,
  onLogout,
  onAddTrade,
  onBrokerTradeAdded,
  onUpdateTrade,
  onBatchUpdateTrades,
  onTradesAddedBatch,
  onTradesDeletedBatch,
  onDeleteTrades,
  onEditTrade,
  onAddNote,
  onUpdateNote,
  onDeleteNote,
  onRestoreNote,
  onUpdateProfile,
  userId,
  offlineQueue = [],
  onAddOffline,
  onBatchAddTrades,
  editingTrade,
  onClearEditingTrade,
  portfolios,
  activePortfolioId,
  defaultPortfolioId,
  canAddPortfolio = true,
  tradeCounts,
  boundKeyCounts,
  onSelectPortfolioId,
  onAddPortfolio,
  onRemovePortfolio,
  onLinkPortfolioAccount,
  linkCollisionCheck,
  onCtraderDisconnect,
  portfolioBalances,
  settingsInitialTab = 'profile',
  tradesThisMonth = 0,
  maxTradesPerMonth = Infinity,
  totalNotes = 0,
  totalImages = 0,
  tradesCount = 0,
  onDeduplicate,
  migrationVersion,
  dailyPsychologyInsights = null,
  onRefreshPsychologyInsights,
  isRefreshingPsychologyInsights = false,
  psychologyAnalyzeLimitReached = false,
  cashTransactions = [],
  activePortfolio: activePortfolioProp,
  activeInitialBalance,
  currentBalance,
  liveBalanceSource = null,
  isLiveBalance = false,
  ctraderAccountId = null,
  ctraderImporting = false,
}) => {
  const { addToast } = useToast();
  // Sub-tabs
  const [homeSubTab, setHomeSubTab] = useState<HomeSubTab>('dashboard');
  const [disciplineTab, setDisciplineTab] = useState<'rules' | 'locks'>('rules');
  const [disciplineHelpSignal, setDisciplineHelpSignal] = useState(0);
  const handleDisciplineHelpHandled = useCallback(() => setDisciplineHelpSignal(0), []);

  // Apply/announce elapsed 24h loosening for every portfolio app-wide.
  const lockPortfolioIds = useMemo(() => (portfolios || []).map((p) => p.id), [portfolios]);
  useLockChangeNotifications(lockPortfolioIds, !isDemoMode);

  // The single shared scroll container for all mobile views. Tab/view
  // switches only swap children inside it, so reset to top on every switch
  // — otherwise a new tab opens mid-page at the previous tab's position.
  // Deps are tab identity only: data refreshes must never yank scroll.
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [homeSubTab, currentView, disciplineTab]);

  // UI state
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isPortfolioSheetOpen, setIsPortfolioSheetOpen] = useState(false);
  const [isFilterModalOpen, setIsFilterModalOpen] = useState(false);
  const [isQuickLogOpen, setIsQuickLogOpen] = useState(false);
  const [portfolioName, setPortfolioName] = useState('Default Portfolio');
  const [portfolioCreateSignal, setPortfolioCreateSignal] = useState(0);
  // Settings floating save button: bumped by the FAB, consumed by <Settings saveSignal>.
  const [settingsSaveSignal, setSettingsSaveSignal] = useState(0);
  const [settingsTab, setSettingsTab] = useState('profile');
  // Deep-link from Agent Home into Settings → Developer Tools → API keys.
  // Cleared on leaving Settings so normal opens keep their own tab.
  const [apiKeyDeepLink, setApiKeyDeepLink] = useState<{
    portfolioId: string | null;
    create: boolean;
    nonce: number;
  } | null>(null);
  const openApiKeys = useCallback(
    (create: boolean, portfolioId: string | null) => {
      setApiKeyDeepLink({ portfolioId, create, nonce: Date.now() });
      setSettingsTab('developer-tools');
      setIsDrawerOpen(false);
      onViewChange('settings');
    },
    [onViewChange],
  );
  useEffect(() => {
    if (currentView !== 'settings' && apiKeyDeepLink) setApiKeyDeepLink(null);
  }, [currentView, apiKeyDeepLink]);
  const openPortfoliosPage = (create = false) => {
    if (create) setPortfolioCreateSignal(s => s + 1);
    onViewChange('portfolios');
    setIsDrawerOpen(false);
  };
  // When the portfolio store is wired (App passes portfolios), the header +
  // drawer display name derives from the active portfolio instead of local state.
  const storeActiveName = portfolios?.find(p => p.id === activePortfolioId)?.name;
  const displayPortfolioName = storeActiveName || portfolioName;
  const handleSelectPortfolioName = (name: string) => {
    const match = portfolios?.find(p => p.name === name);
    if (match && onSelectPortfolioId) onSelectPortfolioId(match.id);
    else setPortfolioName(name);
  };

  // Filters
  const [filters, setFilters] = useState<MobileFilterState>({
    dateRange: 'all',
    outcome: 'all',
    direction: 'all',
  });

  // Apply filters to trades
  const filteredTrades = useMemo(() => {
    return trades.filter((t) => {
      // Outcome filter
      if (filters.outcome === 'win' && (t.pnl || 0) <= 0) return false;
      if (filters.outcome === 'loss' && (t.pnl || 0) >= 0) return false;

      // Direction filter
      if (filters.direction === 'long' && t.direction !== 'Long') return false;
      if (filters.direction === 'short' && t.direction !== 'Short') return false;

      // Date Range filter
      if (filters.dateRange !== 'all') {
        const tradeDateStr = t.closeTime || t.openTime || t.date;
        if (!tradeDateStr) return false;
        const tradeTime = new Date(tradeDateStr).getTime();
        const now = Date.now();

        if (filters.dateRange === 'today') {
          const todayStart = new Date().setHours(0, 0, 0, 0);
          if (tradeTime < todayStart) return false;
        } else if (filters.dateRange === 'week') {
          const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
          if (tradeTime < weekAgo) return false;
        } else if (filters.dateRange === 'month' || filters.dateRange === '30days') {
          const monthAgo = now - 30 * 24 * 60 * 60 * 1000;
          if (tradeTime < monthAgo) return false;
        }
      }

      return true;
    });
  }, [trades, filters]);

  // Default portfolio IS the Manual + Imports portfolio (source === 'manual').
  // Legacy rows without a source are also treated as manual.
  // Prefer the App-level active portfolio (single source of truth) when provided.
  const activePortfolio = activePortfolioProp ?? portfolios?.find(p => p.id === activePortfolioId) ?? portfolios?.find(p => p.isDefault) ?? portfolios?.[0];
  const activeSource = activePortfolio?.source || 'manual';
  // Manual + cTrader portfolios both log: manual via the journal form, cTrader
  // via the Log Trade / Trade tab switcher. Bridge stays connector-only.
  const showLogTrade = activeSource === 'manual' || activeSource === 'ctrader';
  const isCtraderPortfolio = activeSource === 'ctrader';
  const isAgentPortfolio = activeSource === 'agent';
  // Agent portfolios have their own bottom nav (Home / Agents / Risk / Logs / More).
  const [agentTab, setAgentTab] = useState<AgentMobileTab>('home');
  useEffect(() => {
    setAgentTab('home');
  }, [activePortfolioId, isAgentPortfolio]);
  useEffect(() => {
    if (currentView !== 'dashboard') setAgentTab('home');
  }, [currentView]);
  // Agent portfolios keep Chart + History, but never Trade / Log.
  const showChartTab = showLogTrade || isAgentPortfolio;
  const { symbols: ctraderSymbols, isDemo: ctraderIsDemo } = useCtraderSymbols(ctraderAccountId);
  // The portfolio we are currently linking (only non-manual actives need a connect screen).
  const linkPortfolio = activePortfolio && activeSource !== 'manual' ? activePortfolio : null;
  // Create → cTrader lands directly on its connector (the Ready-for-the-next-
  // step gate replaced the chooser); bridge keeps the legacy connector jump
  // while it is enabled.
  const handleCreatePortfolio: typeof onAddPortfolio = async (input) => {
    if (!onAddPortfolio) throw new Error('Portfolios unavailable right now.');
    const created = await onAddPortfolio(input);
    // Agent portfolios stay inside AgentPortfolioOnboarding (Steps 3→4→5)
    // until the user finishes or cancels — don't unmount it by navigating early.
    if ((created.source || 'manual') !== 'agent') {
      const nextView = viewAfterPortfolioCreate(created.source || 'manual');
      if (nextView) onViewChange(nextView);
    }
    return created;
  };

  // Gate ("Ready for the next step?") → Connect cTrader / broker / prop firm:
  // adopt an unlinked cTrader portfolio or create one, make it active, and
  // open its connector directly — never the chooser, never the manual form.
  const connectingCtraderRef = useRef(false);
  const handleGateConnectCtrader = async () => {
    if (connectingCtraderRef.current) return;
    if (isDemoMode) {
      addToast({ type: 'info', title: 'Demo mode', message: 'Switch back to your real journal before connecting accounts.', duration: 5000 });
      return;
    }
    const existing = findReusableCtraderPortfolio(portfolios || []);
    if (existing) {
      onSelectPortfolioId?.(existing.id);
      onViewChange('ea-setup');
      return;
    }
    if (!onAddPortfolio) {
      addToast({ type: 'error', title: 'Portfolios unavailable', message: 'Try again in a moment — the portfolio service is still loading.', duration: 5000 });
      return;
    }
    if (!canAddPortfolio) {
      addToast({
        type: 'warning',
        title: 'Portfolio slots full',
        message: `All ${MAX_PORTFOLIOS} portfolio slots are used. Remove one in Portfolios, then connect again.`,
        duration: 7000,
      });
      return;
    }
    connectingCtraderRef.current = true;
    try {
      await onAddPortfolio({ name: nextCtraderPortfolioName(portfolios || []), source: 'ctrader', purpose: 'Journal' });
      // App routes to the connector itself (viewAfterPortfolioCreate → ea-setup).
    } catch (e: any) {
      addToast({ type: 'error', title: 'Could not create portfolio', message: e?.message || 'Try again in a moment.', duration: 6000 });
    } finally {
      connectingCtraderRef.current = false;
    }
  };

  // Gate Import CSV card: MT4/MT5 exports parse straight into the active
  // portfolio's journal (same parser the chooser screen used to offer).
  const handleGateImportCsvFile = async (csvText: string) => {
    if (isDemoMode) {
      addToast({ type: 'info', title: 'Demo mode', message: 'Switch back to your real journal before importing trades.', duration: 5000 });
      return;
    }
    const { parseMTTradeCSV } = await import('../../lib/trade-import');
    const importedTrades = parseMTTradeCSV(csvText);
    if (!importedTrades.length) {
      addToast({ type: 'error', title: 'Import failed', message: 'No trades found in that file — make sure it is an MT4/MT5 export.', duration: 6000 });
      return;
    }
    if (!onBatchAddTrades) {
      addToast({ type: 'error', title: 'Import failed', message: 'Import is unavailable right now.', duration: 5000 });
      return;
    }
    addToast({ type: 'success', title: 'Importing…', message: `${importedTrades.length} trade${importedTrades.length === 1 ? '' : 's'} found.`, duration: 4000 });
    await onBatchAddTrades(importedTrades);
    onViewChange('history');
  };

  // Main active tab mapping
  const isHomeView = currentView === 'dashboard' || currentView === 'home';
  const isBacktestLabView = currentView === 'backtest-lab';
  const isChartView = currentView === 'chart';
  const isTradeView = currentView === 'trade';
  const isLogTradeView = currentView === 'log-trade' || currentView === 'add-trade';
  const isAiChatView = currentView === 'ai-chat';
  // True while the cTrader full-screen trade detail is open (from a Quotes row).
  // Hides the global MobileNav island so the detail page owns the screen.
  const [isTradeDetailOpen, setIsTradeDetailOpen] = useState(false);
  // Keep Chart/Trade panes mounted after their first visit so switching back
  // paints instantly instead of refetching everything from scratch.
  const [visitedViews, setVisitedViews] = useState<{ chart: boolean; trade: boolean }>({ chart: false, trade: false });
  useEffect(() => {
    setVisitedViews((prev) => {
      if (currentView === 'chart' && !prev.chart) return { ...prev, chart: true };
      if (currentView === 'trade' && !prev.trade) return { ...prev, trade: true };
      return prev;
    });
  }, [currentView]);
  // Leaving the view that owns the detail — never trap the nav hidden.
  useEffect(() => {
    const ownsTradeDetail = currentView === 'chart' || currentView === 'log-trade' || currentView === 'add-trade';
    if (!ownsTradeDetail) setIsTradeDetailOpen(false);
  }, [currentView]);
  // Where the current Log Trade session came from:
  // - 'gate'  → opened from the Journal empty state; show the connection gate
  //             ("Ready for the next step?") first, even when a broker is
  //             linked elsewhere.
  // - 'manual' → the user picked "Log trade manually" on that gate, so the
  //             form opens directly instead of the gate's internal check.
  const [logTradeEntry, setLogTradeEntry] = useState<'gate' | 'manual' | null>(null);
  useEffect(() => {
    if (currentView !== 'log-trade' && currentView !== 'add-trade') setLogTradeEntry(null);
  }, [currentView]);
  // Agent portfolios are read-only in the app: no log-trade/trade screens.
  useEffect(() => {
    if (!isAgentPortfolio) return;
    if (currentView === 'log-trade' || currentView === 'add-trade' || currentView === 'trade') {
      setLogTradeEntry(null);
      onViewChange('dashboard');
    }
  }, [isAgentPortfolio, currentView, onViewChange]);
  // True while a Backtest Lab chart is open (welcome menu dismissed).
  // Hides the global MobileDock so the in-chart replay dock replaces it.
  // Reset when leaving the lab so the dock reappears elsewhere.
  const [isBacktestChartOpen, setIsBacktestChartOpen] = useState(false);
  useEffect(() => {
    if (!isBacktestLabView && !isChartView) setIsBacktestChartOpen(false);
  }, [isBacktestLabView, isChartView]);
  // True while an analytics widget (time heatmap / treemap) holds a fullscreen
  // portal overlay. Hides the global MobileNav island so it can't cover the
  // fullscreen SVG/heatmap (z-index alone isn't enough once ancestors trap
  // fixed positioning). Driven by the `jfx:fullscreen-change` event from
  // useFullscreenLandscape — no prop drilling through Analytics needed.
  const [isWidgetFullscreenOpen, setIsWidgetFullscreenOpen] = useState(false);

  useEffect(() => {
    const onFullscreenChange = (e: Event) => {
      setIsWidgetFullscreenOpen(!!(e as CustomEvent<{ open?: boolean }>).detail?.open);
    };
    window.addEventListener('jfx:fullscreen-change', onFullscreenChange);
    return () => window.removeEventListener('jfx:fullscreen-change', onFullscreenChange);
  }, []);

  useEffect(() => {
    if (!isWidgetFullscreenOpen) return;
    if (typeof document !== 'undefined' && !document.body.classList.contains('jfx-fullscreen-open')) {
      setIsWidgetFullscreenOpen(false);
    }
  }, [isWidgetFullscreenOpen]);

  return (
    <div className="flex flex-col h-screen w-full bg-[#000000] text-zinc-100 overflow-hidden overflow-x-hidden select-none safe-area-inset-top">
      
      {/* 1. Mobile Top Header — hidden on AI chat, Backtest Lab, and Agent Home (it has its own gradient header) */}
      {isHomeView && !isAgentPortfolio && (
        <MobileTopHeader
          activeMainTab={isHomeView ? 'home' : 'backtest-lab'}
          homeSubTab={homeSubTab}
          onHomeSubTabChange={setHomeSubTab}
          portfolioName={displayPortfolioName}
          portfolioSource={activeSource}
          onOpenDrawer={() => setIsDrawerOpen(true)}
          onOpenPortfolioSheet={() => setIsPortfolioSheetOpen(true)}
          onOpenFilter={() => setIsFilterModalOpen(true)}
          currencySymbol={userProfile?.currencySymbol || '$'}
          hideSubTabs={isAgentPortfolio}
        />
      )}

      {/* 2. Main Scrollable Content */}
      <main
        ref={mainRef}
        onScroll={(e) => {
          if (e.currentTarget.scrollLeft !== 0) {
            e.currentTarget.scrollLeft = 0;
          }
        }}
        className={`flex-1 overflow-y-auto overflow-x-hidden no-scrollbar overscroll-y-contain ${isAiChatView || isLogTradeView || isTradeView ? 'overflow-hidden' : isChartView || isBacktestLabView ? 'overflow-hidden flex flex-col' : ''}`}
      >
        {/* AGENT HOME VIEW — orange/blue gradient hero, Freeze toggle, activity card */}
        {isHomeView && isAgentPortfolio && agentTab === 'home' && activePortfolio && (
          <AgentHome
            portfolio={activePortfolio}
            userProfile={userProfile}
            trades={filteredTrades}
            onOpenDrawer={() => setIsDrawerOpen(true)}
            onOpenPortfolioSheet={() => setIsPortfolioSheetOpen(true)}
            onCreateApiKey={() => openApiKeys(true, activePortfolio.id)}
            onManageKeys={() => openApiKeys(false, activePortfolio.id)}
            onLinkAccount={() => onViewChange('ea-setup')}
            onLinkPortfolioAccount={onLinkPortfolioAccount}
            onOpenLocks={() => {
              setDisciplineTab('locks');
              onViewChange('discipline');
            }}
            onOpenHistory={() => onViewChange('history')}
          />
        )}

        {/* AGENT RISK VIEW — daily loss buffer, guardrails, sessions, limits, symbols */}
        {isHomeView && isAgentPortfolio && agentTab === 'risk' && activePortfolio && (
          <AgentRiskView
            portfolio={activePortfolio}
            userProfile={userProfile}
            trades={filteredTrades}
            onOpenChecklist={() => {
              setDisciplineTab('rules');
              onViewChange('discipline');
            }}
          />
        )}

        {/* AGENT PLACEHOLDER PAGES — blank black pages for Agents / Logs / More */}
        {isHomeView && isAgentPortfolio && agentTab !== 'home' && agentTab !== 'risk' && (
          <div className="flex-1 min-h-full bg-black" />
        )}

        {/* HOME VIEW */}
        {isHomeView && !isAgentPortfolio && (
          <>
            {homeSubTab === 'dashboard' && (
              <MobileDashboardView
                trades={filteredTrades}
                userProfile={userProfile}
                eaSession={eaSession}
                lastKnownBridgeBalance={lastKnownBridgeBalance}
                isBridgeOnline={isBridgeOnline}
                isDemoMode={isDemoMode}
                activePortfolio={activePortfolio}
                defaultPortfolioId={defaultPortfolioId}
                initialBalance={activeInitialBalance}
                currentBalance={currentBalance}
                liveBalanceSource={liveBalanceSource}
                isLiveBalance={isLiveBalance}
              />
            )}
            {homeSubTab === 'analytics' && (
              <MobileAnalyticsView
                trades={filteredTrades}
                userProfile={userProfile}
                isDarkMode={true}
                onViewChange={onViewChange}
                eaSession={eaSession}
                lastKnownBridgeBalance={lastKnownBridgeBalance}
                isBridgeOnline={isBridgeOnline}
                isDemoMode={isDemoMode}
                cashTransactions={cashTransactions}
                dailyPsychologyInsights={dailyPsychologyInsights}
                onRefreshPsychologyInsights={onRefreshPsychologyInsights}
                isRefreshingPsychologyInsights={isRefreshingPsychologyInsights}
                psychologyAnalyzeLimitReached={psychologyAnalyzeLimitReached}
              />
            )}
            {/* 9 analytics tabs surfaced at Home top bar — direct render without duplicating inner sticky nav */}
            {(['overview','trades','discipline','reports'] as const).includes(homeSubTab as any) && (
              <MobileAnalyticsView
                trades={filteredTrades}
                userProfile={userProfile}
                isDarkMode={true}
                onViewChange={onViewChange}
                eaSession={eaSession}
                lastKnownBridgeBalance={lastKnownBridgeBalance}
                isBridgeOnline={isBridgeOnline}
                isDemoMode={isDemoMode}
                activeTabOverride={homeSubTab as any}
                hideTopChrome={true}
                cashTransactions={cashTransactions}
                dailyPsychologyInsights={dailyPsychologyInsights}
                onRefreshPsychologyInsights={onRefreshPsychologyInsights}
                isRefreshingPsychologyInsights={isRefreshingPsychologyInsights}
                psychologyAnalyzeLimitReached={psychologyAnalyzeLimitReached}
              />
            )}
          </>
        )}

        {/* BACKTEST LAB VIEW */}
        {isBacktestLabView && (
          <div className="flex-1 min-h-0 w-full flex flex-col overflow-hidden">
            <Suspense fallback={<BrandedLoader />}>
              <BacktestLab isDarkMode={true} userProfile={userProfile} onUpdateProfile={onUpdateProfile} onChartOpenChange={setIsBacktestChartOpen} />
            </Suspense>
          </div>
        )}

        {/* CHART VIEW — cTrader live charts + Quotes switcher (replaces old Log Trade for cTrader users) */}
        {/* CHART VIEW — cTrader: Quotes + Live Chart; Manual: Backtest Lab */}
        {/* Agent with a linked cTrader account gets the live Quotes + chart (read-only);
            an unlinked Agent portfolio (and Manual) gets Backtest Lab. */}
        {isChartView && !isCtraderPortfolio && !(isAgentPortfolio && ctraderAccountId) && (
          <div className="flex-1 min-h-0 w-full flex flex-col overflow-hidden">
            <Suspense fallback={<BrandedLoader />}>
              <BacktestLab isDarkMode={true} userProfile={userProfile} onUpdateProfile={onUpdateProfile} onChartOpenChange={setIsBacktestChartOpen} />
            </Suspense>
          </div>
        )}

        {isChartView && isCtraderPortfolio && !ctraderAccountId && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <NoConnectionState
              onConnect={() => onViewChange('ea-setup')}
            />
          </div>
        )}

        {(isCtraderPortfolio || isAgentPortfolio) && !!ctraderAccountId && (isChartView || visitedViews.chart) && (
          <div className={isChartView ? 'flex-1 min-h-0 flex flex-col overflow-hidden' : 'hidden'}>
            <CtraderLogTradeTabs
              ctidAccountId={ctraderAccountId}
              isDemoMode={isDemoMode}
              onGoConnect={() => onViewChange('ea-setup')}
              currencySymbol={userProfile?.currencySymbol || '$'}
              onDetailOpenChange={isChartView ? setIsTradeDetailOpen : undefined}
              portfolioId={activePortfolioId}
              timezone={userProfile?.timezone}
              readOnly={isAgentPortfolio}
            />
          </div>
        )}

        {/* TRADE VIEW — cTrader only: Account Card (Broker Server, Currency, Leverage, Balance, Equity, Margin, Margin Level) + Open Positions.
            Manual portfolio users never see this tab (showTradeTab is false for them). */}
        {isCtraderPortfolio && (isTradeView || visitedViews.trade) && (
          <div className={isTradeView ? 'flex-1 min-h-0 flex flex-col overflow-hidden' : 'hidden'}>
            {ctraderAccountId ? (
              <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar pb-24">
                <CtraderAccountCard
                  ctidAccountId={ctraderAccountId}
                  isDemo={ctraderIsDemo}
                  symbols={ctraderSymbols}
                  onGoConnect={() => onViewChange('ea-setup')}
                />
              </div>
            ) : (
              <NoConnectionState
                onConnect={() => onViewChange('ea-setup')}
              />
            )}
          </div>
        )}

        {/* ADD / LOG TRADE VIEW — for manual/default portfolios (dedicated manual logging form) */}
        {!isAgentPortfolio && (currentView === 'log-trade' || currentView === 'add-trade') && (
          <div className="flex-1 min-h-0 flex flex-col">
            {isCtraderPortfolio ? (
              ctraderAccountId ? (
                <CtraderLogTradeTabs
                  ctidAccountId={ctraderAccountId}
                  isDemoMode={isDemoMode}
                  onGoConnect={() => onViewChange('ea-setup')}
                  currencySymbol={userProfile?.currencySymbol || '$'}
                  onDetailOpenChange={setIsTradeDetailOpen}
                  portfolioId={activePortfolioId}
                  timezone={userProfile?.timezone}
                />
              ) : (
                <NoConnectionState
                  onConnect={() => onViewChange('ea-setup')}
                  onManualLog={() => {
                    if (defaultPortfolioId && defaultPortfolioId !== activePortfolioId) {
                      onSelectPortfolioId?.(defaultPortfolioId);
                    }
                  }}
                  onImportFile={handleGateImportCsvFile}
                />
              )
            ) : logTradeEntry === 'gate' && !editingTrade ? (
              /* Journal empty-state entry: always show the connection gate first */
              <NoConnectionState
                onConnect={handleGateConnectCtrader}
                onManualLog={() => setLogTradeEntry('manual')}
                onImportFile={handleGateImportCsvFile}
              />
            ) : (
              <LogTrade
                key={editingTrade?.id || 'new-trade'}
                isDarkMode={true}
                onSave={async (t) => {
                  if (editingTrade?.id) {
                    const ok = await onUpdateTrade(t);
                    if (ok === false) return;
                    onClearEditingTrade?.();
                    onViewChange('history');
                  } else {
                    // handleAddTrade reports the outcome: a blocked (limit) or
                    // failed save keeps the form open so the trade is never
                    // silently abandoned behind a Dashboard landing.
                    const outcome = await onAddTrade(t);
                    if (outcome === 'blocked-limit' || outcome === 'failed') return;
                    onClearEditingTrade?.();
                    onViewChange('history');
                  }
                }}
                onBatchSave={onBatchAddTrades}
                currencySymbol={userProfile?.currencySymbol || '$'}
                trades={trades}
                userProfile={userProfile}
                initialTrade={editingTrade ?? undefined}
                portfolioName={activePortfolio?.name}
                tradesUsedThisMonth={tradesThisMonth}
                maxTradesThisMonth={maxTradesPerMonth}
                portfolios={portfolios}
                ctraderAccountId={ctraderAccountId}
                onConnectBroker={() => { void handleGateConnectCtrader(); }}
                forceManualForm={logTradeEntry === 'manual'}
                onCancel={() => {
                  const wasEditing = !!editingTrade?.id;
                  onClearEditingTrade?.();
                  onViewChange(wasEditing ? 'history' : 'dashboard');
                }}
                isReadOnly={isDemoMode}
              />
            )}
          </div>
        )}

        {/* PORTFOLIOS DEDICATED PAGE */}
        {currentView === 'portfolios' && (
          <div className="pb-20">
            <MobilePortfoliosView
              portfolios={portfolios || []}
              activePortfolioId={activePortfolioId || null}
              defaultPortfolioId={defaultPortfolioId || null}
              canAddPortfolio={canAddPortfolio}
              tradeCounts={tradeCounts}
              boundKeyCounts={boundKeyCounts}
              startCreatingSignal={portfolioCreateSignal}
              onSelectPortfolioId={(id) => {
                onSelectPortfolioId?.(id);
                // Non-manual portfolios own their connection: tapping one opens
                // its scoped connector (cTrader / Bridge) instead of the
                // dashboard, so users never wonder where "connect" went.
                // Agent portfolios land on their Home status/activity view.
                const picked = (portfolios || []).find(p => p.id === id);
                const pickedSource = picked?.source || 'manual';
                if (picked && (pickedSource === 'ctrader' || pickedSource === 'bridge')) {
                  onViewChange('ea-setup');
                } else {
                  onViewChange('dashboard');
                }
              }}
              onAddPortfolio={handleCreatePortfolio || (async () => { throw new Error('Portfolios unavailable right now.'); })}
              onRemovePortfolio={onRemovePortfolio || (async () => { throw new Error('Portfolios unavailable right now.'); })}
              onLinkCtrader={(created) => {
                onSelectPortfolioId?.(created.id);
                onViewChange('ea-setup');
              }}
              onLinkPortfolioAccount={onLinkPortfolioAccount}
              onBack={() => onViewChange('dashboard')}
            />
          </div>
        )}

        {/* HISTORY / JOURNAL TRADES VIEW */}
        {currentView === 'history' && (
          <div className="pb-20">
            <Journal
              isDarkMode={true}
              trades={filteredTrades}
              onUpdateTrade={onUpdateTrade}
              onBatchUpdateTrades={onBatchUpdateTrades}
              onDeleteTrades={onDeleteTrades}
              onEditTrade={onEditTrade}
              userProfile={userProfile}
              onViewChange={onViewChange}
              offlineQueue={offlineQueue}
              isDemoMode={isDemoMode}
              readOnly={isAgentPortfolio}
              portfolios={portfolios}
              activePortfolioId={activePortfolioId}
              defaultPortfolioId={defaultPortfolioId}
              activePortfolioName={activePortfolio?.name || displayPortfolioName}
              onSelectPortfolioId={onSelectPortfolioId}
              ctraderImporting={ctraderImporting}
              onLogTrade={() => {
                if (editingTrade?.id) onClearEditingTrade?.();
                setLogTradeEntry('gate');
                onViewChange('log-trade');
              }}
            />
          </div>
        )}

        {/* JOURNAL / NOTES VIEW */}
        {(currentView === 'notes' || currentView === 'journal') && (
          <div className="pb-20">
            <Notes
              isDarkMode={true}
              notes={notes}
              onAddNote={onAddNote}
              onUpdateNote={onUpdateNote}
              onDeleteNote={onDeleteNote}
              onRestoreNote={onRestoreNote}
              userProfile={userProfile}
              onViewChange={onViewChange}
              isDemoMode={isDemoMode}
            />
          </div>
        )}

        {/* EA SETUP / BROKER CONNECT VIEW */}
        {currentView === 'ea-setup' && userId && (
          <div className="pb-20">
            <EASetup
              isDarkMode={true}
              userProfile={userProfile}
              onUpdateProfile={onUpdateProfile}
              eaSession={eaSession}
              isDemoMode={isDemoMode}
              onTradeAdded={onBrokerTradeAdded || onAddTrade}
              onEditTrade={onEditTrade}
              onAddOffline={onAddOffline || (() => {})}
              onImportTrades={onBatchAddTrades || (async () => {})}
              trades={trades}
              userId={userId}
              onNavigateToJournal={() => onViewChange('history')}
              linkPortfolio={linkPortfolio}
              onLinkAccount={onLinkPortfolioAccount}
              linkCollisionCheck={linkCollisionCheck}
              onDoneLink={() => onViewChange('dashboard')}
              onCtraderDisconnect={onCtraderDisconnect}
              activePortfolioId={activePortfolioId}
              defaultPortfolioId={defaultPortfolioId}
              activePortfolioName={activePortfolio?.name || displayPortfolioName}
              onTradesAddedBatch={onTradesAddedBatch}
              onTradesDeletedBatch={onTradesDeletedBatch}
              hideMethodChoice={true}
              onExitSetup={() => onViewChange('dashboard')}
            />
          </div>
        )}

        {/* STRATEGY RULES & CHECKLISTS (Discipline Engine builder) — no bottom nav */}
        {currentView === 'discipline' && (
          <div className="bg-[#000000] min-h-full">
            <div className="sticky top-0 z-30 bg-[#000000]/90 backdrop-blur-xl border-b border-white/[0.06]">
              <div className="relative flex items-center justify-between h-14 px-2">
                <button
                  onClick={() => onViewChange('dashboard')}
                  aria-label="Back to home"
                  className="w-10 h-10 rounded-full flex items-center justify-center text-zinc-300 hover:text-white active:scale-95 transition-all"
                >
                  <ChevronLeft size={22} strokeWidth={2.2} />
                </button>
                <h1 className="absolute left-1/2 -translate-x-1/2 text-[13px] font-black tracking-tight text-white pointer-events-none whitespace-nowrap">Rules & Trading Locks</h1>
                <button
                  type="button"
                  onClick={() => { try { haptic.selection(); } catch {} setDisciplineHelpSignal((s) => s + 1); }}
                  aria-label="How do strategy rules work?"
                  className="w-10 h-10 rounded-full flex items-center justify-center text-zinc-400 hover:text-[#FF4F01] active:scale-95 transition-all"
                >
                  <HelpCircle size={18} />
                </button>
              </div>
            </div>
            <div className="px-4 pt-4 pb-8">
              <div className="grid grid-cols-2 gap-1.5 mb-4" role="tablist" aria-label="Rules and trading locks">
                {([
                  { id: 'rules', label: 'Rules', Icon: ListChecks },
                  { id: 'locks', label: 'Trading Locks', Icon: Lock },
                ] as const).map(({ id, label, Icon }) => {
                  const active = disciplineTab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      id={`discipline-tab-${id}`}
                      aria-selected={active}
                      aria-controls={`discipline-panel-${id}`}
                      onClick={() => { try { haptic.selection(); } catch {} setDisciplineTab(id); }}
                      className={`py-2.5 rounded-lg flex items-center justify-center gap-1.5 text-[11px] font-black uppercase tracking-widest touch-manipulation transition-colors ${
                        active ? 'bg-[#FF4F01]/15 text-[#FF4F01] backdrop-blur-md' : 'bg-white/[0.04] text-zinc-500 border border-transparent'
                      }`}
                    >
                      <Icon size={13} strokeWidth={2.5} /> {label}
                    </button>
                  );
                })}
              </div>
              {disciplineTab === 'rules' ? (
                <div role="tabpanel" id="discipline-panel-rules" aria-labelledby="discipline-tab-rules">
                  <ChecklistBuilder
                    isDarkMode={true}
                    helpSignal={disciplineHelpSignal}
                    onHelpHandled={handleDisciplineHelpHandled}
                  />
                </div>
              ) : (
                <div role="tabpanel" id="discipline-panel-locks" aria-labelledby="discipline-tab-locks">
                  <TradingLocks
                    portfolios={portfolios || []}
                    activePortfolioId={activePortfolioId}
                    resolveCtraderAccountId={(pid) =>
                      portfolios?.find((p) => p.id === pid)?.accounts?.find((a) => a.provider === 'ctrader')?.externalAccountId ?? null
                    }
                    timezone={userProfile?.timezone}
                    onGoConnect={() => onViewChange('ea-setup')}
                    helpSignal={disciplineHelpSignal}
                    onHelpHandled={handleDisciplineHelpHandled}
                  />
                </div>
              )}
            </div>
          </div>
        )}

        {/* SETTINGS VIEW — desktop Settings (Persona, Plan & Billing, Security…) adapted via .mobile-settings CSS */}
        {currentView === 'settings' && (
          <div className="pb-20 bg-[#000000] min-h-full">
            <div className="sticky top-0 z-30 bg-[#000000]/90 backdrop-blur-xl border-b border-white/[0.06]">
              <div className="relative flex items-center h-14 px-2">
                <button
                  onClick={() => onViewChange('dashboard')}
                  aria-label="Back to home"
                  className="w-10 h-10 rounded-full flex items-center justify-center text-zinc-300 hover:text-white active:scale-95 transition-all"
                >
                  <ChevronLeft size={22} strokeWidth={2.2} />
                </button>
                <h1 className="absolute left-1/2 -translate-x-1/2 text-[15px] font-black tracking-tight text-white pointer-events-none">Settings</h1>
              </div>
            </div>
            <div className="mobile-settings">
              <Settings
                isDarkMode={true}
                hiddenTabs={['account', 'appearance', 'help']}
                userProfile={userProfile}
                userEmail={userEmail || undefined}
                onUpdateProfile={onUpdateProfile}
                onLogout={() => onLogout?.()}
                tradesThisMonth={tradesThisMonth}
                totalNotes={totalNotes}
                totalImages={totalImages}
                tradesCount={tradesCount}
                onDeduplicate={onDeduplicate}
                initialTab={apiKeyDeepLink ? 'developer-tools' : settingsInitialTab}
                saveSignal={settingsSaveSignal}
                onSettingsTabChange={setSettingsTab}
                migrationVersion={migrationVersion}
                eaSession={eaSession}
                portfolios={portfolios}
                activePortfolioId={activePortfolioId}
                defaultPortfolioId={defaultPortfolioId}
                canAddPortfolio={canAddPortfolio}
                tradeCounts={tradeCounts}
                boundKeyCounts={boundKeyCounts}
                apiKeysCreateSignal={apiKeyDeepLink?.create ? apiKeyDeepLink.nonce : 0}
                apiKeysPortfolioId={apiKeyDeepLink?.portfolioId ?? null}
                onSelectPortfolioId={onSelectPortfolioId}
                onAddPortfolio={onAddPortfolio}
                onRemovePortfolio={onRemovePortfolio}
                userId={userId}
                offlineQueueCount={offlineQueue.length}
              />
            </div>
          </div>
        )}

        {/* AI STRATEGY COPILOT VIEW — full-bleed, no bottom nav, zoomed-out minimal */}
        {currentView === 'ai-chat' && (
          <div className="h-full w-full max-w-full min-w-0 overflow-hidden flex flex-col [zoom:0.92] sm:[zoom:1] origin-top">
            <AIChat
              isDarkMode={true}
              trades={filteredTrades}
              userProfile={userProfile}
              dailyBias={dailyBias}
              eaSession={eaSession}
              lastKnownBridgeBalance={lastKnownBridgeBalance}
              isBridgeOnline={isBridgeOnline}
              notes={notes}
              goals={goals}
              activePortfolio={activePortfolio}
              activeInitialBalance={activeInitialBalance}
              currentBalance={currentBalance}
              balanceSource={liveBalanceSource}
              onBackToHome={() => onViewChange('dashboard')}
            />
          </div>
        )}
      </main>

      {/* 3. Bottom Navigation Bar — hidden on AI chat, while a Backtest chart is open (replay dock replaces it), while an analytics fullscreen overlay is open, and while the cTrader trade detail owns the screen */}
      {!isAiChatView && !isWidgetFullscreenOpen && !isTradeDetailOpen && currentView !== 'discipline' && !(isBacktestLabView && isBacktestChartOpen) && !(isChartView && isBacktestChartOpen) && !(isChartView && isTradeDetailOpen) && (
      isAgentPortfolio ? (
        <AgentMobileNav
          activeTab={currentView === 'dashboard' ? agentTab : 'home'}
          onChange={(tab) => {
            if (tab === 'home') {
              setAgentTab('home');
              onViewChange('dashboard');
            } else {
              setAgentTab(tab);
              onViewChange('dashboard');
            }
          }}
        />
      ) : (
      <MobileNav
        currentView={currentView}
        onViewChange={(newView) => {
          if (newView === 'home' || newView === 'chats') onViewChange('dashboard');
          else if (newView === 'journal' || newView === 'profile') onViewChange('notes');
          else if (newView === 'settings') onViewChange('history');
          else onViewChange(newView);
        }}
        onOpenQuickLog={() => setIsQuickLogOpen(true)}
        showChartTab={showChartTab}
        showTradeTab={isCtraderPortfolio && !!ctraderAccountId}
        showManualLogTab={!isCtraderPortfolio && !isAgentPortfolio}
        onSaveSettings={currentView === 'settings' && settingsTab !== 'security' && settingsTab !== 'developer-tools' ? () => setSettingsSaveSignal((s) => s + 1) : undefined}
        hideFab={currentView === 'settings' && (settingsTab === 'security' || settingsTab === 'developer-tools')}
      />
      )
      )}

      {/* 4. Slide-Out Menu Drawer */}
      <MobileDrawer
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        userProfile={userProfile}
        userEmail={userEmail}
        isDemoMode={isDemoMode}
        onToggleDemoMode={onToggleDemoMode}
        eaSession={eaSession}
        isBridgeOnline={isBridgeOnline}
        onNavigate={(v) => {
          onViewChange(v);
          setIsDrawerOpen(false);
        }}
        onLogout={onLogout}
        portfolioName={displayPortfolioName}
        onSelectPortfolio={handleSelectPortfolioName}
        portfolios={portfolios}
        activePortfolioId={activePortfolioId}
        defaultPortfolioId={defaultPortfolioId}
        canAddPortfolio={canAddPortfolio}
        tradeCounts={tradeCounts}
        boundKeyCounts={boundKeyCounts}
        onSelectPortfolioId={onSelectPortfolioId}
        onAddPortfolio={onAddPortfolio}
        onRemovePortfolio={onRemovePortfolio}
        onOpenPortfolios={() => openPortfoliosPage(false)}
        onNewPortfolio={() => openPortfoliosPage(true)}
      />

      {/* 5. Portfolio Bottom Sheet */}
      <MobilePortfolioSheet
        isOpen={isPortfolioSheetOpen}
        onClose={() => setIsPortfolioSheetOpen(false)}
        portfolios={portfolios || []}
        activePortfolioId={activePortfolioId || null}
        defaultPortfolioId={defaultPortfolioId || null}
        tradeCounts={tradeCounts}
        balances={portfolioBalances}
        currencySymbol={userProfile?.currencySymbol || '$'}
        onSelect={(id) => {
          onSelectPortfolioId?.(id);
          const picked = (portfolios || []).find(p => p.id === id);
          if ((picked?.source || 'manual') === 'agent') onViewChange('dashboard');
        }}
        onManagePortfolios={() => {
          setIsPortfolioSheetOpen(false);
          onViewChange('portfolios');
          setIsDrawerOpen(false);
        }}
      />

      {/* 6. Filter Modal */}
      <MobileFilterModal
        isOpen={isFilterModalOpen}
        onClose={() => setIsFilterModalOpen(false)}
        filters={filters}
        onApplyFilters={setFilters}
      />

      {/* 7. Quick Log Modal — Agent portfolios are read-only (no trade logging) */}
      {!isAgentPortfolio && (
        <QuickLogModal
          isOpen={isQuickLogOpen}
          onClose={() => setIsQuickLogOpen(false)}
          onSave={async (t) => {
            const rawOutcome = await onAddTrade(t);
            const outcome = (rawOutcome === undefined ? 'saved' : rawOutcome) as import('../../lib/saveReceipt').AddTradeOutcome;
            // A blocked or failed save keeps the form open so the trade is
            // never silently abandoned behind a closed modal.
            if (outcome === 'blocked-limit' || outcome === 'failed') return outcome;
            setIsQuickLogOpen(false);
            return outcome;
          }}
          isDarkMode={true}
          currencySymbol={userProfile?.currencySymbol || '$'}
        />
      )}

    </div>
  );
};
