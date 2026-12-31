import React, { useState, useEffect, useRef, useCallback, useMemo, Suspense } from 'react';
import { safeLazy } from './lib/safeLazy';
import Sidebar from './components/Sidebar';
import LogTrade from './components/LogTrade';
import Dashboard from './components/Dashboard';
import Journal from './components/Journal';
import Auth from './components/Auth';
import BetaSplash from './components/BetaSplash';

import { Trade, Note, DailyBias, UserProfile, Goal } from './types';
import Onboarding from './components/Onboarding';

import EASetup from './components/EASetup';
import ConfirmationModal from './components/ConfirmationModal';
import QuickLogModal from './components/QuickLogModal';
import ErrorBoundary from './components/ErrorBoundary';
import { APP_CONSTANTS, PLAN_FEATURES, normalizePlan } from './lib/constants';
import { useLocalStorage } from './hooks/useLocalStorage';
import { getSASTDateTime } from './lib/timeUtils';
import { buildAnalyticsAiSnapshot } from './lib/analyticsAiSnapshot';
import { buildPsychologyInsightsPrompt, extractSectionBody, getPsychologyInsightsDayKey, getPsychologyInsightsScopeKey, PSYCHOLOGY_INSIGHTS_STORAGE_KEY, type PsychologyInsightsCache } from './lib/psychologyInsights';
import { dataService, readTradePortfolioOverlay, removeTradePortfolioOverlays, isTradeInPortfolio, writeTradePortfolioOverlays, writeTradePortfolioOverlay } from './services/dataService';
import { modalResearchService } from './services/nvidiaAiService';
import { ToastProvider, useToast } from './components/ui/Toast';
import { initTradingNotificationsListener } from './lib/tradingNotifications';
import { BrandedLoader } from './components/ui/BrandedLoader';
import { MobileBlocker } from './components/ui/MobileBlocker';
import { OfflineBlocker, useNetworkStatus } from './components/OfflineBlocker';
import { MobileNav, MobileQuickActions } from './components/ui/MobileNav';
import { MobileLayout } from './components/mobile/MobileLayout';
import { MOBILE_ENABLED, IS_CAPACITOR } from './lib/featureFlags';
import { isDesktopOnlyRoute } from './lib/mobileFeatureFlags';
import { DesktopOnlyStub } from './components/ui/DesktopOnlyStub';
import { initCapacitor } from './lib/capacitor';
import { useAuth } from './hooks/useAuth';
import { useData } from './hooks/useData';
import { usePortfolios } from './hooks/usePortfolios';
import { authService } from './services/authService';
// PostHog is loaded lazily (dynamic import) so it stays out of the main
// bundle, and every call is guarded: when an ad-blocker kills the request
// (ERR_BLOCKED_BY_CLIENT) or the chunk fails to load, analytics quietly
// no-ops instead of surfacing console errors. Events fired before the
// module finishes loading are dropped, which is fine for analytics.
let posthogReal: any = null;
let posthogInitPromise: Promise<void> | null = null;
const posthog = {
  capture: (...args: any[]) => { try { posthogReal?.capture(...args); } catch { /* analytics optional */ } },
  identify: (...args: any[]) => { try { posthogReal?.identify(...args); } catch { /* analytics optional */ } },
  reset: (...args: any[]) => { try { posthogReal?.reset(...args); } catch { /* analytics optional */ } },
};
function initPostHog(): Promise<void> {
  if (posthogReal) return Promise.resolve();
  if (posthogInitPromise) return posthogInitPromise;
  posthogInitPromise = (async () => {
    try {
      const mod = await import('posthog-js');
      posthogReal = (mod as any).default ?? mod;
      posthogReal.init('phc_afcj9r3oxhjFLVOZq2hUbcbkWBYM0mPxgNpiYYYjlSw', {
        api_host: 'https://us.i.posthog.com',
        autocapture: true,
        capture_pageview: false,
      });
    } catch {
      posthogReal = null;
    }
  })();
  return posthogInitPromise;
}
import { getSafePnL } from './lib/trade-normalization';
import { recordSaveReceipt, type AddTradeOutcome } from './lib/saveReceipt';
import { normalizeThemePreference } from './lib/theme';
import { demoDailyBias, demoEASession, demoNotes, demoTrades, getDemoProfile } from './lib/demoData';
import { resolveBridgeBackedBalance } from './lib/bridgeBalance';
import { DESKTOP_BRIDGE_ENABLED } from './config/features';
import { viewAfterPortfolioCreate, findReusableCtraderPortfolio, nextCtraderPortfolioName } from './lib/portfolioCreation';
import { useCtraderLiveBalance, clearCachedCtraderBalances } from './hooks/useCtraderLiveBalance';
import { useCtraderAutoSync, subscribeCtraderSyncStatus, requestCtraderAutoSync } from './hooks/useCtraderAutoSync';


// Lazy load heavy components for performance
const Analytics = safeLazy(() => import('./components/Analytics'));
const AIChat = safeLazy(() => import('./components/AIChat'));
const BacktestLab = safeLazy(() => import('./components/BacktestLab'));
const ChartGrid = safeLazy(() => import('./components/ChartGrid'));
const Notes = safeLazy(() => import('./components/Notes'));
const Settings = safeLazy(() => import('./components/Settings'));

const AppContent: React.FC = () => {
  const [currentView, setCurrentView] = useState(() => {
    return 'dashboard';
  });
  const [settingsTab, setSettingsTab] = useState<'profile' | 'account' | 'appearance' | 'billing' | 'security' | 'developer-tools' | 'help'>('profile');
  const { addToast } = useToast();

  useEffect(() => {
    const unsub = initTradingNotificationsListener();
    return () => {
      unsub();
    };
  }, []);

  const [isDemoMode, setIsDemoMode] = useLocalStorage<boolean>('jfx_demo_mode', false);
  const [showBetaSplash, setShowBetaSplash] = useState(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      // Suppress splash immediately when returning from cTrader OAuth redirect
      if (params.has('code') || window.location.search.includes('ctrader_token')) {
        return false;
      }
    }
    return true;
  });

  const [currentMigrationVersion] = useState('v20250201.1');

  const {
    userId,
    userProfile,
    userEmail,
    isAuthenticated,
    isInitialLoading,
    isProfileLoading,
    handleLogout,
    handleOnboardingComplete,
    handleUpdateProfile,
    loadUserData,
    setIsAuthenticated,
    setIsInitialLoading,
    setUserId,
    setUserEmail
  } = useAuth();

  // PostHog analytics initialization (lazy; no-ops if blocked/unavailable)
  useEffect(() => {
    void initPostHog();
  }, []);

  const [isPasswordRecovery, setIsPasswordRecovery] = React.useState(false);

  // Reactively handle Supabase auth state transitions (password recovery &
  // expired/revoked refresh tokens while the app is open).
  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    let active = true;
    void import('./lib/supabase').then(({ supabase }) => {
      if (!active) return;
      const { data } = supabase.auth.onAuthStateChange((event) => {
        if (!active) return;
        if (event === 'PASSWORD_RECOVERY') {
          setShowBetaSplash(false);
          setIsPasswordRecovery(true);
        } else if (event === 'SIGNED_OUT') {
          setIsPasswordRecovery(false);
          setIsAuthenticated(false);
          setUserId('');
          setUserEmail('');
        }
      });
      unsubscribe = () => data.subscription.unsubscribe();
    }).catch(() => { /* supabase unavailable */ });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [setIsAuthenticated, setUserEmail, setUserId]);

  // Shared OAuth-code handler: used by the web ?code= return AND the native
  // deep-link return (jfxjournal://ctrader-callback?code= via appUrlOpen).
  const seenOAuthCodes = React.useRef(new Set<string>());
  const handleOAuthCode = React.useCallback(async (code: string, state: string | null = null) => {
    if (!code || seenOAuthCodes.current.has(code)) return;
    seenOAuthCodes.current.add(code);

    // Ensure splash is hidden immediately
    setShowBetaSplash(false);

    const { exchangeCode } = await import('./services/ctraderService');
    let ok = false;
      let errDetail = '';
      try {
        const result = await exchangeCode(code, state);
        if (typeof result === 'object' && result !== null) {
          ok = (result as any).ok === true;
          errDetail = (result as any).error || '';
        } else {
          ok = (result as unknown) as boolean;
        }
      } catch (e: any) {
        ok = false;
        errDetail = e?.message || '';
      }

      if (ok) {
        // Request storage access first — after OAuth redirect Safari/Firefox may block localStorage
        try {
          if (typeof document.requestStorageAccess === 'function') {
            await document.requestStorageAccess().catch(() => {});
          }
        } catch { /* ignore */ }
        // Set flag BEFORE navigating so Bridge's useState initializer reads it on first mount
        try { localStorage.setItem('ctrader_just_authorized', 'true'); } catch { /* blocked */ }
        try { sessionStorage.setItem('ctrader_just_authorized', 'true'); } catch { /* blocked */ }
        let fromAgentOnboarding = false;
        try {
          fromAgentOnboarding = localStorage.getItem('jfx_agent_onboarding_ctrader') === '1';
          if (fromAgentOnboarding) localStorage.removeItem('jfx_agent_onboarding_ctrader');
        } catch { /* blocked */ }
        // Keep AgentPortfolioOnboarding mounted so its ctrader_auth_success
        // listener advances straight to Step 4 instead of hijacking to ea-setup.
        if (!fromAgentOnboarding) setCurrentView('ea-setup');
      } else {
        let fromAgentOnboarding = false;
        try {
          fromAgentOnboarding = localStorage.getItem('jfx_agent_onboarding_ctrader') === '1';
          if (fromAgentOnboarding) localStorage.removeItem('jfx_agent_onboarding_ctrader');
        } catch { /* blocked */ }
        addToast({
          type: 'error',
          title: 'cTrader Auth Failed',
          message: errDetail
            ? `Token exchange failed: ${errDetail}`
            : 'Token exchange failed. Please try connecting again.',
          duration: 8000,
        });
        if (!fromAgentOnboarding) setCurrentView('ea-setup');
    }
  }, []);

  // Google OAuth / Password Recovery return (site.jfxjournal.app://auth-callback?code=...).
  // Completes the PKCE code exchange, closes the Custom Tab and signs in or opens reset form.
  const handleGoogleOAuthReturn = React.useCallback(async (code: string | null, oauthError: string | null, flowType: string | null = null) => {
    // Close the Custom Tab opened for Google sign-in first.
    const closeBrowser = () => {
      void import('@capacitor/browser').then(({ Browser }) => Browser.close().catch(() => {})).catch(() => {});
    };
    if (oauthError) {
      addToast({
        type: 'error',
        title: flowType === 'recovery' ? 'Password Reset Failed' : 'Google Sign-In Failed',
        message: oauthError,
        duration: 7000,
      });
      closeBrowser();
      return;
    }
    if (!code) {
      // Check if session already exists before declaring cancel
      try {
        const { supabase } = await import('./lib/supabase');
        const { data: { session } } = await supabase.auth.getSession();
        if (session?.user) {
          if (flowType === 'recovery') {
            setShowBetaSplash(false);
            setIsPasswordRecovery(true);
            closeBrowser();
            return;
          }
          setUserId(session.user.id);
          setUserEmail(session.user.email || '');
          await loadUserData(session.user.id);
          setIsAuthenticated(true);
          posthog.identify(session.user.id, { email: session.user.email || '' });
          closeBrowser();
          return;
        }
      } catch { /* ignore */ }

      addToast({
        type: 'info',
        title: flowType === 'recovery' ? 'Reset Link Invalid' : 'Sign-In Cancelled',
        message: flowType === 'recovery'
          ? 'The password reset link was incomplete or expired. Please request a new link.'
          : 'Google sign-in was cancelled. Try again when ready.',
        duration: 5000,
      });
      closeBrowser();
      return;
    }
    try {
      const { supabase } = await import('./lib/supabase');
      // If a session already exists, proceed directly
      const { data: { session: existingSession } } = await supabase.auth.getSession();
      if (!existingSession?.user || flowType === 'recovery') {
        const { error } = await supabase.auth.exchangeCodeForSession(code);
        if (error) {
          // Check if session landed despite exchange error
          const { data: { session: retrySession } } = await supabase.auth.getSession();
          if (!retrySession?.user) throw error;
        }
      }
      if (flowType === 'recovery') {
        setShowBetaSplash(false);
        setIsPasswordRecovery(true);
        return;
      }
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        setUserId(user.id);
        setUserEmail(user.email || '');
        await loadUserData(user.id);
        setIsAuthenticated(true);
        posthog.identify(user.id, { email: user.email || '' });
      }
    } catch (e: any) {
      addToast({
        type: 'error',
        title: flowType === 'recovery' ? 'Password Reset Failed' : 'Google Sign-In Failed',
        message: e?.message || 'Could not complete sign-in. Please try again.',
        duration: 7000,
      });
    } finally {
      closeBrowser();
    }
  }, [addToast, loadUserData, setIsAuthenticated, setUserEmail, setUserId]);

  // Web OAuth return (?code= in URL for cTrader or Google).
  useEffect(() => {
    if (window.location.pathname === '/auth/callback') {
      const searchParams = new URLSearchParams(window.location.search);
      const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      const code = searchParams.get('code') || hashParams.get('code');
      const err = searchParams.get('error_description') || searchParams.get('error') || hashParams.get('error_description') || hashParams.get('error');
      const flowType = searchParams.get('type') || hashParams.get('type');

      // Clear URL synchronously
      window.history.replaceState({}, '', '/');

      void handleGoogleOAuthReturn(code, err, flowType);
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const oauthError = params.get('error') || params.get('errorCode');
    const oauthErrorDesc = params.get('error_description') || params.get('errorMessage');

    if (oauthError && !params.has('ctrader_ready')) {
      window.history.replaceState({}, '', window.location.pathname);
      setShowBetaSplash(false);
      let fromAgentOnboarding = false;
      try {
        fromAgentOnboarding = localStorage.getItem('jfx_agent_onboarding_ctrader') === '1';
        if (fromAgentOnboarding) localStorage.removeItem('jfx_agent_onboarding_ctrader');
      } catch { /* blocked */ }
      addToast({
        type: 'info',
        title: 'cTrader Connection Cancelled',
        message: oauthErrorDesc || 'Authorization was cancelled or denied on cTrader.',
        duration: 7000,
      });
      if (!fromAgentOnboarding) setCurrentView('ea-setup');
      return;
    }

    if (!code || params.has('ctrader_ready')) return;

    // ─── CRITICAL: clear the URL synchronously BEFORE the async exchange ───
    // React 18 StrictMode runs effects twice in dev (mount → unmount → mount).
    // Clearing the URL here means the second invocation finds no ?code= and
    // exits via the guard above, so the single-use OAuth code is only sent once.
    const state = params.get('state');
    window.history.replaceState({}, '', window.location.pathname);
    void handleOAuthCode(code, state);
  }, [handleOAuthCode, handleGoogleOAuthReturn]);

  // Native deep-link OAuth return (jfxjournal://ctrader-callback?code=... or auth-callback).
  // Fired when the system browser bounces back into the installed app.
  useEffect(() => {
    let listener: { remove: () => void } | null = null;
    (async () => {
      try {
        const { App: CapApp } = await import('@capacitor/app');
        listener = await CapApp.addListener('appUrlOpen', (data: { url: string }) => {
          try {
            const url = data?.url || '';
            // Google sign-in return — handled separately from cTrader.
            if (url.includes('auth-callback')) {
              const queryString = url.includes('?') ? url.split('?').slice(1).join('?') : '';
              const hashString = url.includes('#') ? url.split('#').slice(1).join('#') : '';
              const searchParams = new URLSearchParams(queryString);
              const hashParams = new URLSearchParams(hashString);
              const code = searchParams.get('code') || hashParams.get('code');
              const err = searchParams.get('error_description') || searchParams.get('error') || hashParams.get('error_description') || hashParams.get('error');
              const flowType = searchParams.get('type') || hashParams.get('type');
              void handleGoogleOAuthReturn(code, err, flowType);
              return;
            }
            const query = url.includes('?') ? url.split('?').slice(1).join('?') : '';
            const deepParams = new URLSearchParams(query);
            const deepError = deepParams.get('error') || deepParams.get('errorCode');
            const deepErrorDesc = deepParams.get('error_description') || deepParams.get('errorMessage');
            if (deepError) {
              setShowBetaSplash(false);
              let fromAgentOnboarding = false;
              try {
                fromAgentOnboarding = localStorage.getItem('jfx_agent_onboarding_ctrader') === '1';
                if (fromAgentOnboarding) localStorage.removeItem('jfx_agent_onboarding_ctrader');
              } catch { /* blocked */ }
              addToast({
                type: 'error',
                title: 'cTrader Connection Failed',
                message: deepErrorDesc || 'Authorization was cancelled or denied on cTrader.',
                duration: 7000,
              });
              if (!fromAgentOnboarding) setCurrentView('ea-setup');
            } else {
              const deepCode = deepParams.get('code');
              const deepState = deepParams.get('state');
              if (deepCode) void handleOAuthCode(deepCode, deepState);
            }
          } catch { /* ignore malformed deep links */ }
          // Close the Custom Tab opened via Browser.open so the user returns to the app WebView
          void import('@capacitor/browser').then(({ Browser }) => Browser.close().catch(() => {})).catch(() => {});
        });
      } catch { /* @capacitor/app unavailable on web */ }
    })();
    return () => { try { listener?.remove(); } catch { /* ignore */ } };
  }, [handleOAuthCode, handleGoogleOAuthReturn]);

  // Goals for the AI mentor's full-context bundle. Fetched once per user;
  // mentor-only (Research mode never receives private data).
  const [goals, setGoals] = useState<Goal[]>([]);
  useEffect(() => {
    if (!userId || isDemoMode) { setGoals([]); return; }
    let cancelled = false;
    dataService.getGoals(userId)
      .then((fetched) => { if (!cancelled) setGoals(Array.isArray(fetched) ? fetched : []); })
      .catch(() => { if (!cancelled) setGoals([]); });
    return () => { cancelled = true; };
  }, [userId, isDemoMode]);


  // Track view changes as pageviews (dropped until PostHog has loaded)
  useEffect(() => {
    if (isAuthenticated) {
      posthog.capture('$pageview', { view: currentView });
    }
  }, [currentView, isAuthenticated]);

const {
    trades,
    notes,
    dailyBias,
    cashTransactions,
    eaSession,
    lastKnownBridgeBalance,
    isBridgeOnline,
    editingTrade,
    isDataLoading,
    setTrades,
    setNotes,
    setDailyBias,
    setEASession,
    setEditingTrade,
    offlineQueue,
    addToOfflineQueue
  } = useData(userId, userProfile);

  const activeUserProfile = isDemoMode ? getDemoProfile(userProfile) : userProfile;

  // Free-tier monthly limit (Infinity for paid plans) used by the usage badge
  // near the Log Trade entry.
  const currentPlanFeatures = PLAN_FEATURES[normalizePlan(activeUserProfile?.plan)] || PLAN_FEATURES[APP_CONSTANTS.PLANS.FREE];
  const {
    portfolios,
    activePortfolio,
    activePortfolioId,
    defaultId: defaultPortfolioId,
    canAdd: canAddPortfolio,
    setActiveId: setActivePortfolioId,
    addPortfolio,
    updatePortfolio,
    removePortfolio,
    findLinkCollision,
    boundKeyCounts,
  } = usePortfolios(isDemoMode ? null : userId);
  // Portfolio scoping: legacy trades without a portfolio live in Default.
  // Fail open (show all) while the store is still resolving ids or when 'all' is chosen.
  const portfolioTrades = useMemo(() => {
    if (!activePortfolioId || activePortfolioId === 'all') return trades;
    return trades.filter(t => isTradeInPortfolio(t.portfolio_id, activePortfolioId, defaultPortfolioId));
  }, [trades, activePortfolioId, defaultPortfolioId]);

  const tradeCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const t of trades) {
      for (const p of portfolios) {
        if (isTradeInPortfolio(t.portfolio_id, p.id, defaultPortfolioId)) {
          counts[p.id] = (counts[p.id] || 0) + 1;
        }
      }
    }
    return counts;
  }, [trades, portfolios, defaultPortfolioId]);

  // Live balance per portfolio: starting balance + realized PnL of its completed trades.
  const portfolioBalances = useMemo(() => {
    const out: Record<string, number> = {};
    for (const p of portfolios) {
      const isDef = p.isDefault || p.id === defaultPortfolioId || p.id === 'default';
      const start = p.startingBalance ?? (isDef ? activeUserProfile?.initialBalance : undefined) ?? 0;
      let pnl = 0;
      for (const t of trades) {
        if (!isTradeInPortfolio(t.portfolio_id, p.id, defaultPortfolioId)) continue;
        if (t.result === 'Pending') continue;
        pnl += t.pnl || 0;
      }
      out[p.id] = start + pnl;
    }
    return out;
  }, [trades, portfolios, defaultPortfolioId, activeUserProfile]);
  const handleRemovePortfolio = useCallback(async (id: string) => {
    const { from, to } = await removePortfolio(id);
    if (to) setTrades(prev => prev.map(t => (t.portfolio_id === from ? { ...t, portfolio_id: to } : t)));
  }, [removePortfolio, setTrades]);
  // Link a cTrader/bridge account to a freshly-created portfolio (enforces one account per portfolio).
  const handleLinkPortfolioAccount = useCallback(async (portfolioId: string, account: { provider: string; externalAccountId?: string }) => {
    if (account.externalAccountId) {
      const collision = findLinkCollision(account.provider, account.externalAccountId, portfolioId);
      if (collision) {
        throw new Error(`That account is already linked to “${collision.name}”. Each broker account can only belong to one portfolio.`);
      }
    }
    // Preserve non-ctrader links (bridge/MT5) when stamping a cTrader account:
    // the gap-fill connect path reuses this for portfolios that may already
    // carry another provider's account.
    const current = portfolios.find(p => p.id === portfolioId)?.accounts || [];
    const preserved = current.filter(a => a.provider !== 'ctrader');
    await updatePortfolio(portfolioId, { accounts: [...preserved, { provider: account.provider, externalAccountId: account.externalAccountId }] });
    // Freshly linked broker account: kick off the full-history auto-import
    // immediately instead of waiting for the next 60s poll.
    if (account.provider === 'ctrader') requestCtraderAutoSync(500);
  }, [updatePortfolio, findLinkCollision, portfolios]);
  const handleCtraderDisconnect = useCallback(async () => {
    await Promise.all(portfolios.map(portfolio => {
      const accounts = portfolio.accounts || [];
      if (!accounts.some(account => account.provider === 'ctrader')) return Promise.resolve();
      return updatePortfolio(portfolio.id, {
        accounts: accounts.filter(account => account.provider !== 'ctrader'),
      });
    }));
    clearCachedCtraderBalances();
  }, [portfolios, updatePortfolio]);
  // Create -> cTrader jumps straight to Log Trade (its empty state opens the
  // connector); bridge keeps the legacy connector jump while it is enabled.

  const handleAddPortfolioAndConnect = useCallback(async (input: { name: string; description?: string; purpose?: import('./types').Portfolio['purpose']; source?: import('./types').Portfolio['source']; startingBalance?: number; currency?: string }) => {
    const created = await addPortfolio(input);
    setActivePortfolioId(created.id);
    // Agent portfolios stay inside AgentPortfolioOnboarding (Steps 2 -> 3 -> 4 -> 5).
    // Navigating to 'dashboard' here unmounts the wizard mid-flow.
    if ((created.source || 'manual') !== 'agent') {
      const nextView = viewAfterPortfolioCreate(created.source || 'manual');
      if (nextView) setCurrentView(nextView);
    }
    return created;
  }, [addPortfolio, setActivePortfolioId]);
  const linkPortfolio = activePortfolio && (activePortfolio.source || 'manual') !== 'manual' ? activePortfolio : null;
  const activeTrades = isDemoMode ? demoTrades : portfolioTrades;
  const activeNotes = isDemoMode ? demoNotes : notes;
  const activeDailyBias = isDemoMode ? demoDailyBias : dailyBias;
  const activeEaSession = isDemoMode ? demoEASession : eaSession;

  // Live cTrader broker balance for the dashboard card. Only accounts linked
  // to the active portfolio count; a selection made in Connect & Import must
  // not leak a broker balance into an unrelated portfolio. Disabled in demo
  // mode (demo shows demo-session math).
  const linkedCtraderAccountId = activePortfolio?.accounts?.find(a => a.provider === 'ctrader')?.externalAccountId ?? null;
  const ctraderAccountId = !isDemoMode ? linkedCtraderAccountId : null;
  const ctraderLive = useCtraderLiveBalance(ctraderAccountId);

  useEffect(() => {
    if (!isAuthenticated) {
      // Landing page and Auth page: restore full-size layout, remove compact scaling
      document.body.style.overflow = 'auto';
      document.documentElement.classList.remove('compact-scale');
      const rootEl = document.getElementById('root');
      if (rootEl) {
        rootEl.style.overflow = 'auto';
        rootEl.style.height = 'auto';
        rootEl.style.width = 'auto';
      }
    } else {
      // Authenticated workspace: apply compact scaling + lock overflow
      document.body.style.overflow = 'hidden';
      document.documentElement.classList.add('compact-scale');
      const rootEl = document.getElementById('root');
      if (rootEl) {
        rootEl.style.overflow = 'hidden';
        rootEl.style.height = '100vh';
        rootEl.style.width = '100vw';
      }
    }
    return () => {
      // Cleanup: restore compact scale on unmount (returning to authenticated state)
      document.documentElement.classList.add('compact-scale');
    };
  }, [isAuthenticated]);

  const analyticsSnapshot = useMemo(
    () => buildAnalyticsAiSnapshot(activeTrades, activeUserProfile, activeDailyBias, activeEaSession, lastKnownBridgeBalance, isBridgeOnline, isDemoMode),
    [activeTrades, activeUserProfile, activeDailyBias, activeEaSession, lastKnownBridgeBalance, isBridgeOnline]
  );
  const [psychologyInsightsCache, setPsychologyInsightsCache] = useLocalStorage<PsychologyInsightsCache>(PSYCHOLOGY_INSIGHTS_STORAGE_KEY, {});
  const [psychologyAnalyzeUsage, setPsychologyAnalyzeUsage] = useLocalStorage<Record<string, { date: string; count: number }>>('jfx_psychology_analyze_usage_v1', {});
  const psychologyInsightsScope = getPsychologyInsightsScopeKey(userId, isDemoMode);
  const todayPsychologyInsightsKey = getPsychologyInsightsDayKey();
  const todayPsychologyAnalyzeCount = psychologyAnalyzeUsage[psychologyInsightsScope]?.date === todayPsychologyInsightsKey
    ? psychologyAnalyzeUsage[psychologyInsightsScope].count
    : 0;
  const psychologyAnalyzeLimitReached = todayPsychologyAnalyzeCount >= 3;
  const buildPsychologyInsightsFallbackContent = useCallback(() => {
    const disciplineScore = analyticsSnapshot?.psychology?.disciplineScore?.score;
    const adherenceLevel = analyticsSnapshot?.psychology?.psychologyInsights?.adherenceLevel || 'Medium';
    const bestMindset = analyticsSnapshot?.psychology?.psychologyInsights?.bestMindset || 'Neutral';
    const winRate = analyticsSnapshot?.overview?.winRate;
    const netProfit = analyticsSnapshot?.overview?.netProfit;

    return `### Key Insights
- Discipline check: score is ${disciplineScore ?? 'unavailable'}/100 and adherence is ${String(adherenceLevel).toLowerCase()}.
- Best-performing mindset: ${bestMindset} is currently the strongest state in the analytics snapshot.
- Performance snapshot: recent win rate is ${winRate ?? 'unavailable'}% with net P/L of ${netProfit ?? 'unavailable'}.

### Warnings
- Size pressure: do not increase size until plan adherence becomes more consistent.
- Execution review: check the last few trades for repeated emotional or execution slips before the next session.

### Immediate Action
- Trade note review: re-open the latest trade notes and mark the exact point where discipline broke down.`;
  }, [analyticsSnapshot]);
  const isValidPsychologyInsightsContent = (content: string) => {
    const normalized = content.trim();
    const hasRequiredSections = [
      /(?:^|\n)#{1,6}\s*key\s*insight/i,
      /(?:^|\n)#{1,6}\s*(?:warning|risk)/i,
      /(?:^|\n)#{1,6}\s*(?:immediate\s*action|action)/i,
    ].every((pattern) => pattern.test(normalized));
    const containsPromptLeak = /source facts|inside,? structure|format specifics|generate the trader'?s daily key insights/i.test(normalized);

    return hasRequiredSections && !containsPromptLeak;
  };
  const dailyPsychologyInsights = useMemo(() => {
    const entry = psychologyInsightsCache[psychologyInsightsScope] ?? null;
    if (!entry?.content?.trim()) {
      if (isDemoMode) {
        return {
          date: todayPsychologyInsightsKey,
          generatedAt: new Date().toISOString(),
          content: buildPsychologyInsightsFallbackContent(),
        };
      }
      return null;
    }

    const cleanedContent = extractSectionBody(entry.content, 'KEY_INSIGHTS_WARNINGS')
      || entry.content.replace(/^\s*\[SECTION:KEY_INSIGHTS_WARNINGS\]\s*/i, '').trim();

    if (isValidPsychologyInsightsContent(cleanedContent)) {
      return {
        ...entry,
        content: cleanedContent.trim(),
      };
    }

    return {
      date: todayPsychologyInsightsKey,
      generatedAt: entry.generatedAt,
      content: buildPsychologyInsightsFallbackContent(),
    };
  }, [buildPsychologyInsightsFallbackContent, isDemoMode, psychologyInsightsCache, psychologyInsightsScope, todayPsychologyInsightsKey]);
  const psychologyInsightsRequestRef = useRef<string | null>(null);
  const [isRefreshingPsychologyInsights, setIsRefreshingPsychologyInsights] = useState(false);
  const psychologyInsightsSourceFacts = useMemo(() => ({
    scope: psychologyInsightsScope,
    date: todayPsychologyInsightsKey,
    mode: isDemoMode ? 'demo' : 'live',
    profile: activeUserProfile ? {
      name: activeUserProfile.name,
      plan: activeUserProfile.plan,
      experienceLevel: activeUserProfile.experienceLevel,
      initialBalance: activeUserProfile.initialBalance,
      currencySymbol: activeUserProfile.currencySymbol,
      defaultRR: activeUserProfile.defaultRR ?? null,
    } : null,
    overview: analyticsSnapshot?.overview ? {
      totalTrades: analyticsSnapshot.overview.totalTrades,
      netProfit: analyticsSnapshot.overview.netProfit,
      winRate: analyticsSnapshot.overview.winRate,
      profitFactor: analyticsSnapshot.overview.profitFactor,
      avgWin: analyticsSnapshot.overview.avgWin,
      avgLoss: analyticsSnapshot.overview.avgLoss,
    } : null,
    psychology: analyticsSnapshot?.psychology ? {
      disciplineScore: analyticsSnapshot.psychology.disciplineScore,
      momentum: analyticsSnapshot.psychology.momentum,
      plByMindset: analyticsSnapshot.psychology.plByMindset,
      plByPlanAdherence: analyticsSnapshot.psychology.plByPlanAdherence,
      psychologyInsights: analyticsSnapshot.psychology.psychologyInsights,
    } : null,
    recentTrades: analyticsSnapshot?.recentTrades?.slice(-10) ?? [],
    dailyBias: activeDailyBias.slice(-5),
  }), [activeDailyBias, activeUserProfile, analyticsSnapshot, isDemoMode, psychologyInsightsScope, todayPsychologyInsightsKey]);

  const refreshPsychologyInsights = useCallback(async (force = false) => {
    if (isDataLoading || !activeUserProfile) return;

    if (isDemoMode) {
      if (force) {
        const usage = psychologyAnalyzeUsage[psychologyInsightsScope];
        const count = usage?.date === todayPsychologyInsightsKey ? usage.count : 0;
        if (count >= 3) return;
        setPsychologyAnalyzeUsage((current) => ({
          ...current,
          [psychologyInsightsScope]: {
            date: todayPsychologyInsightsKey,
            count: count + 1,
          },
        }));
        setIsRefreshingPsychologyInsights(true);
        setTimeout(() => {
          setPsychologyInsightsCache((current) => ({
            ...current,
            [psychologyInsightsScope]: {
              date: todayPsychologyInsightsKey,
              generatedAt: new Date().toISOString(),
              content: buildPsychologyInsightsFallbackContent(),
            },
          }));
          setIsRefreshingPsychologyInsights(false);
        }, 1200);
      }
      return;
    }

    if (force) {
      const usage = psychologyAnalyzeUsage[psychologyInsightsScope];
      const count = usage?.date === todayPsychologyInsightsKey ? usage.count : 0;
      if (count >= 3) return;
      setPsychologyAnalyzeUsage((current) => ({
        ...current,
        [psychologyInsightsScope]: {
          date: todayPsychologyInsightsKey,
          count: count + 1,
        },
      }));
    }

    const requestKey = `${psychologyInsightsScope}:${todayPsychologyInsightsKey}`;
    const cachedEntry = psychologyInsightsCache[psychologyInsightsScope];
    if (!force && (cachedEntry?.date === todayPsychologyInsightsKey || psychologyInsightsRequestRef.current === requestKey)) {
      return;
    }

    psychologyInsightsRequestRef.current = requestKey;
    setIsRefreshingPsychologyInsights(true);

    try {
      if (force) {
        setPsychologyInsightsCache((current) => {
          const next = { ...current };
          delete next[psychologyInsightsScope];
          return next;
        });
      }

      const response = await modalResearchService.generateResponse(
        buildPsychologyInsightsPrompt(psychologyInsightsSourceFacts),
        activeTrades,
        activeUserProfile,
        activeDailyBias,
        analyticsSnapshot,
        true,
        [],
        'kimi',
        false
      );
      const extractedContent = extractSectionBody(response, 'KEY_INSIGHTS_WARNINGS')
        || response.replace(/^\s*\[SECTION:KEY_INSIGHTS_WARNINGS\]\s*/i, '').trim();
      const content = isValidPsychologyInsightsContent(extractedContent)
        ? extractedContent.trim()
        : buildPsychologyInsightsFallbackContent();

      setPsychologyInsightsCache((current) => ({
        ...current,
        [psychologyInsightsScope]: {
          date: todayPsychologyInsightsKey,
          generatedAt: new Date().toISOString(),
          content: content.trim(),
        },
      }));
    } catch (error) {
      console.warn('Failed to generate daily psychology insights:', error);
      setPsychologyInsightsCache((current) => ({
        ...current,
        [psychologyInsightsScope]: {
          date: todayPsychologyInsightsKey,
          generatedAt: new Date().toISOString(),
          content: buildPsychologyInsightsFallbackContent(),
        },
      }));
    } finally {
      psychologyInsightsRequestRef.current = null;
      setIsRefreshingPsychologyInsights(false);
    }
  }, [
    activeDailyBias,
    activeEaSession,
    activeTrades,
    activeUserProfile,
    analyticsSnapshot,
    buildPsychologyInsightsFallbackContent,
    isDataLoading,
    isDemoMode,
    psychologyInsightsCache,
    psychologyAnalyzeUsage,
    psychologyInsightsScope,
    psychologyInsightsSourceFacts,
    setPsychologyInsightsCache,
    setPsychologyAnalyzeUsage,
    todayPsychologyInsightsKey,
  ]);

  useEffect(() => {
    void refreshPsychologyInsights(false);
  }, [refreshPsychologyInsights]);

  useEffect(() => {
    if (isDemoMode && currentView === 'log-trade') {
      setCurrentView('dashboard');
    }
  }, [currentView, isDemoMode]);

  // Auto-enable demo mode for new users (onboarded with no trades).
  // Gated behind data load completion: on a slow cold start trades is []
  // until Supabase/cache resolves, and flipping to demo then hides the real
  // journal behind sample data (reported as "wiped").
  useEffect(() => {
    if (isInitialLoading || isDataLoading) return;
    const storedDemo = localStorage.getItem('jfx_demo_mode');
    if (isAuthenticated && userProfile?.onboarded && trades.length === 0 && storedDemo === null) {
      setIsDemoMode(true);
    }
  }, [isAuthenticated, userProfile?.onboarded, trades.length, setIsDemoMode, isDemoMode, isInitialLoading, isDataLoading]);

  const blockDemoAction = (title: string, message = 'Demo mode is read-only. Switch back to your real journal to make changes.') => {
    addToast({
      type: 'info',
      title,
      message,
      duration: 5000,
    });
  };

  const activePortfolioSource = activePortfolio?.source || 'manual';
  const isAgentPortfolio = activePortfolioSource === 'agent';
  const blockAgentAction = (
    title: string,
    message = 'Trades in an Agent portfolio are managed by its bound API key. Notes, rules, and chart annotations stay editable.',
  ) => {
    addToast({
      type: 'info',
      title,
      message,
      duration: 5000,
    });
  };

  
  // Obsidian-only UI; the app no longer switches to light mode.
  const isDarkMode = true;

  // Latest trades mirror for post-save verification timeouts (state read
  // outside render must not use a stale closure).
  const tradesRef = useRef<Trade[]>([]);
  useEffect(() => { tradesRef.current = trades; }, [trades]);

  // UI State
  const [isFocusMode, setIsFocusMode] = useState(false);
  const [isQuickLogOpen, setIsQuickLogOpen] = useState(false);
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    description: string;
    confirmText?: string;
    cancelText?: string;
    variant?: 'danger' | 'warning' | 'info';
    showCancel?: boolean;
    onConfirm: () => void;
  }>({
    isOpen: false,
    title: '',
    description: '',
    onConfirm: () => { }
  });

  // Android hardware back button: close open modals first, then return to
  // Dashboard from sub-views; only minimize when already at root.
  useEffect(() => {
    const onBack = (e: Event) => {
      if (confirmModal.isOpen) {
        e.preventDefault();
        setConfirmModal(prev => ({ ...prev, isOpen: false }));
        return;
      }
      if (isQuickLogOpen) {
        e.preventDefault();
        setIsQuickLogOpen(false);
        return;
      }
      if (currentView && currentView !== 'dashboard' && currentView !== 'home') {
        e.preventDefault();
        setEditingTrade(null);
        setCurrentView('dashboard');
      }
    };
    window.addEventListener('jfx:back-button', onBack);
    return () => window.removeEventListener('jfx:back-button', onBack);
  }, [currentView, confirmModal.isOpen, isQuickLogOpen, setEditingTrade]);
  
  // Return value drives post-save navigation in MobileLayout: anything
  // other than 'saved'/'queued-offline'/'updated' keeps the user on the
  // form so a blocked trade is never silently abandoned on Dashboard.
  const handleAddTrade = async (trade: Trade): Promise<AddTradeOutcome> => {
    if (isDemoMode) {
      blockDemoAction('Cannot save trade');
      return 'failed';
    }
    if (isAgentPortfolio) {
      blockAgentAction('Cannot log trade');
      return 'failed';
    }
    const destName = (pid?: string | null) =>
      portfolios.find(p => p.id === (pid || activePortfolioId))?.name || activePortfolio?.name || 'portfolio';
    // Manual trades can only live in manual portfolios. If a connected
    // (cTrader/bridge) portfolio is active, an unstamped manual trade falls
    // back to Default so it is never invisibly stamped with a foreign
    // portfolio id and lost from the Default journal.
    const activeIsManual = !activePortfolio || (activePortfolio.source || 'manual') === 'manual';
    const manualTargetPid = (preferred?: string | null) => {
      if (preferred && preferred !== 'all') return preferred;
      if (activeIsManual && activePortfolioId && activePortfolioId !== 'all') return activePortfolioId;
      return defaultPortfolioId || (activePortfolioId && activePortfolioId !== 'all' ? activePortfolioId : undefined);
    };
    const wasRedirectedToDefault = (preferred?: string | null) =>
      (!preferred || preferred === 'all') && !activeIsManual && activePortfolioId !== 'all' && !!defaultPortfolioId;
    try {
      if (editingTrade && editingTrade.id) {
        const targetPid = manualTargetPid(trade.portfolio_id || editingTrade.portfolio_id);
        const savedTrade = await dataService.updateTrade({ ...trade, portfolio_id: targetPid });
        const withPortfolio = (savedTrade as any)?.portfolio_id ? savedTrade : { ...savedTrade, portfolio_id: targetPid };
        setTrades(prev => prev.map(t => t.id === withPortfolio.id ? withPortfolio : t));
        setEditingTrade(null);
        recordSaveReceipt({ at: new Date().toISOString(), kind: 'updated', detail: `${trade.pair || 'Trade'} updated in ${destName(targetPid)}` });
        return 'updated';
      } else {
        const sastNow = getSASTDateTime();
        const [year, month] = sastNow.date.split('-').map(Number);

        const currentPlan = normalizePlan(userProfile?.plan);
        const features = PLAN_FEATURES[currentPlan] || PLAN_FEATURES[APP_CONSTANTS.PLANS.FREE];

        if (userId && features.maxTradesPerMonth !== Infinity) {
          // Fail loudly on a stalled limit check instead of spinning forever
          // with zero feedback on Save.
          const dbTradesThisMonth = await Promise.race([
            dataService.getMonthlyTradeCount(userId, year, month),
            new Promise<number>((_, reject) =>
              window.setTimeout(() => reject(new Error('Plan limit check timed out — please check your connection and try again.')), 12000)
            ),
          ]);

          if (dbTradesThisMonth >= features.maxTradesPerMonth) {
            recordSaveReceipt({ at: new Date().toISOString(), kind: 'blocked-limit', detail: `${dbTradesThisMonth}/${features.maxTradesPerMonth} used — blocked` });
            // Loud + persistent: modal AND toast, and the caller keeps the
            // form open so the trade isn't lost behind a Dashboard landing.
            setConfirmModal({
              isOpen: true,
              title: 'Monthly Limit Reached',
              description: `You have used ${dbTradesThisMonth}/${features.maxTradesPerMonth} trades this month on ${currentPlan}. Your trade was NOT lost — upgrade for more capacity, or come back next month.`,
              confirmText: 'Upgrade Plan',
              cancelText: 'Maybe Later',
              variant: 'warning',
              onConfirm: () => {
                setCurrentView('settings');
                setConfirmModal(prev => ({ ...prev, isOpen: false }));
              },
            });
            addToast({
              type: 'warning',
              title: 'Monthly Limit Reached',
              message: `Trade not saved (${dbTradesThisMonth}/${features.maxTradesPerMonth} used). Your form is still open.`,
              duration: 8000,
            });
            return 'blocked-limit';
          }
        }

        const targetPid = manualTargetPid(trade.portfolio_id);
        const redirected = wasRedirectedToDefault(trade.portfolio_id);
        const newTrade = await dataService.addTrade({ ...trade, portfolio_id: targetPid });
        const withPortfolio = (newTrade as any)?.portfolio_id ? newTrade : { ...newTrade, portfolio_id: targetPid };
        setTrades(prev => [withPortfolio, ...prev.filter(t => t.id !== withPortfolio.id)]);
        dataService.logActivity('ADD_TRADE', { pair: newTrade.pair, pnl: newTrade.pnl });
        const name = destName(targetPid);
        recordSaveReceipt({ at: new Date().toISOString(), kind: 'saved', detail: `${newTrade.pair || 'Trade'} → ${name} (${String(withPortfolio.id).slice(0, 8)})` });
        addToast({
          type: 'success',
          title: 'Trade Logged',
          message: redirected
            ? `${newTrade.pair || 'Trade'} saved into ${name}. Connected portfolios can't hold manual trades, so it was kept in Default.`
            : `${newTrade.pair || 'Trade'} saved into ${name}.`,
          duration: redirected ? 8000 : 5000,
          action: { label: 'View', onClick: () => setCurrentView('history') },
        });
        // Post-save verification: the row must be in state shortly after.
        // If an echo race dropped it, refetch once and say so loudly.
        const verifyId = withPortfolio.id;
        window.setTimeout(() => {
          if (!tradesRef.current.some(t => t.id === verifyId)) {
            if (!userId) return;
            dataService.getTrades(userId).then(fresh => {
              setTrades(fresh);
              if (!fresh.some(t => t.id === verifyId)) {
                recordSaveReceipt({ at: new Date().toISOString(), kind: 'failed', detail: `Save unverified for ${String(verifyId).slice(0, 8)} — not on server` });
                addToast({
                  type: 'error',
                  title: 'Save Unverified',
                  message: 'Your trade saved but we could not find it afterwards. Please check History or try again.',
                  duration: 8000,
                });
              }
            }).catch(() => { /* keep optimistic row; realtime will converge */ });
          }
        }, 1500);
        return 'saved';
      }
    } catch (error) {
      console.error("Error saving trade:", error);
      if (editingTrade && editingTrade.id) {
        const previousTrade = trades.find(t => t.id === trade.id);
        if (previousTrade) {
          setTrades(prev => prev.map(t => t.id === trade.id ? previousTrade : t));
        }
      }

      // Check if it's a network/connectivity error
      const isNetworkError = !navigator.onLine ||
        error instanceof TypeError ||
        (error as any).code === 'FETCH_ERROR' ||
        (error as any).message?.includes('Failed to fetch');

      if (isNetworkError && !editingTrade) {
        const targetPid = manualTargetPid(trade.portfolio_id);
        addToOfflineQueue({ ...trade, portfolio_id: targetPid });
        recordSaveReceipt({ at: new Date().toISOString(), kind: 'queued-offline', detail: `${trade.pair || 'Trade'} queued for sync` });
        return 'queued-offline';
      }

      const errMsg = (error as any)?.message || 'Failed to save trade. Please try again.';
      recordSaveReceipt({ at: new Date().toISOString(), kind: 'failed', detail: errMsg.slice(0, 160) });
      setConfirmModal({
        isOpen: true,
        title: 'Error',
        description: errMsg,
        confirmText: 'OK',
        variant: 'danger',
        showCancel: false,
        onConfirm: () => setConfirmModal(prev => ({ ...prev, isOpen: false })),
      });
      return 'failed';
    }
  };

  const handleEditTrade = (trade: Trade) => {
    if (isDemoMode) {
      blockDemoAction('Cannot edit trade');
      return;
    }
    if (isAgentPortfolio) {
      blockAgentAction('Cannot edit trade');
      return;
    }
    setEditingTrade(trade);
    setCurrentView('log-trade');
  };

  // Single broker-import sync: updates state and overlay directly without double DB writes.
  const handleBrokerTradeAdded = useCallback((newTrade: Trade) => {
    if (isDemoMode) { blockDemoAction('Cannot save trade'); return; }
    const targetPid = activePortfolioId || defaultPortfolioId || undefined;
    const withPortfolio = (newTrade as any)?.portfolio_id ? newTrade : { ...newTrade, portfolio_id: targetPid };
    const overlayPid = withPortfolio.portfolio_id || targetPid;
    if (userId && withPortfolio.id && overlayPid) {
      writeTradePortfolioOverlay(userId, withPortfolio.id, overlayPid);
    }
    setTrades(prev => [withPortfolio, ...prev.filter(t => t.id !== withPortfolio.id)]);
  }, [isDemoMode, activePortfolioId, defaultPortfolioId, userId]);

  // Auto-import closed cTrader deals (agent + manual closes) into the journal:
  // 60s poll + EXECUTION_EVENT websocket trigger, dedupes by ticket id. Marks
  // agent-executed deals with the 'Agent' tag for the journal robot badge.
  useCtraderAutoSync({
    portfolios,
    enabled: !isDemoMode && isAuthenticated,
    onSynced: (count, portfolioName) => {
      addToast({
        type: 'success',
        title: 'cTrader synced',
        message: `${count} new closed trade${count === 1 ? '' : 's'} added to ${portfolioName}.`,
        duration: 4000,
      });
    },
    onTradeAdded: handleBrokerTradeAdded,
    onTradesAddedBatch: (rows) => handleTradesAddedBatch(rows),
  });

  // Live import status for the journal "Importing…" empty state: show the
  // spinner only for the portfolio actually being written into (or "all").
  const [ctraderSync, setCtraderSync] = useState<{ importing: boolean; portfolioId: string | null }>({ importing: false, portfolioId: null });
  useEffect(() => subscribeCtraderSyncStatus(setCtraderSync), []);
  const ctraderImporting = ctraderSync.importing && (
    !ctraderSync.portfolioId || ctraderSync.portfolioId === activePortfolioId || activePortfolioId === 'all'
  );


  // Bulk broker-import sync: ONE state update for all saved rows.
  // Merges into existing rows (fixing realtime echo races) and writes overlay immediately.
  const handleTradesAddedBatch = (savedTrades: Trade[]) => {
    if (!savedTrades || savedTrades.length === 0) return;
    const targetPid = activePortfolioId || defaultPortfolioId || undefined;

    // 1. Ensure target portfolio is attached
    const stamped = savedTrades.map(t => ({
      ...t,
      portfolio_id: t.portfolio_id || targetPid,
    }));

    // 2. Persist to trade portfolio overlay immediately (preserve each trade's own portfolio_id)
    if (userId) {
      const overlayEntries: Record<string, string> = {};
      for (const t of stamped) {
        const pid = t.portfolio_id || targetPid;
        if (t.id && !String(t.id).startsWith('dupe-') && pid) {
          overlayEntries[t.id] = pid;
        }
      }
      if (Object.keys(overlayEntries).length > 0) {
        writeTradePortfolioOverlays(userId, overlayEntries);
      }
    }

    // 3. State update: merge and update existing trades, prepend new ones
    setTrades(prev => {
      const savedMap = new Map(stamped.filter(t => t?.id && !String(t.id).startsWith('dupe-')).map(t => [t.id, t]));
      const updated = prev.map(t => {
        const fresh = savedMap.get(t.id);
        if (fresh) {
          savedMap.delete(t.id);
          return { ...t, ...fresh, portfolio_id: fresh.portfolio_id || t.portfolio_id || targetPid };
        }
        return t;
      });
      const brandNew = Array.from(savedMap.values());
      return [...brandNew, ...updated];
    });
  };

  // Bulk delete sync: ONE state update + overlay cleanup for many rows.
  const handleTradesDeletedBatch = (tradeIds: string[]) => {
    if (!tradeIds || tradeIds.length === 0) return;
    const idSet = new Set(tradeIds);
    setTrades(prev => prev.filter(t => !idSet.has(t.id)));
    if (userId) removeTradePortfolioOverlays(userId, tradeIds);
  };

  const handleBatchAddTrades = async (newTrades: Trade[]) => {
    if (isDemoMode) {
      blockDemoAction('Cannot import trades');
      return;
    }
    if (isAgentPortfolio) {
      blockAgentAction('Cannot import trades', 'Agent portfolios only accept trades from their bound API key or linked broker account.');
      return;
    }
    try {
      // Imports land in the active portfolio unless the file already stamps one.
      const targetPid = activePortfolioId || defaultPortfolioId || undefined;
      const stamped = newTrades.map(t => ({ ...t, portfolio_id: t.portfolio_id || targetPid }));
      const { saved, failedCount, firstError } = await dataService.batchAddTrades(stamped);
      const added = saved.filter(s => !(s as Trade & { __duplicate?: boolean }).__duplicate);
      const skipped = saved.length - added.length;

      if (userId && targetPid) {
        const overlayEntries: Record<string, string> = {};
        for (const t of saved) {
          if (t.id && !String(t.id).startsWith('dupe-')) {
            overlayEntries[t.id] = t.portfolio_id || targetPid;
          }
        }
        if (Object.keys(overlayEntries).length > 0) {
          writeTradePortfolioOverlays(userId, overlayEntries);
        }
      }

      setTrades(prev => {
        const savedMap = new Map(saved.filter(t => t.id && !String(t.id).startsWith('dupe-')).map(t => [t.id, t]));
        const updated = prev.map(t => {
          const fresh = savedMap.get(t.id);
          if (fresh) {
            savedMap.delete(t.id);
            return { ...t, ...fresh, portfolio_id: fresh.portfolio_id || targetPid };
          }
          return t;
        });
        return [...Array.from(savedMap.values()), ...updated];
      });
      const dest = activePortfolio?.name || 'portfolio';
      if (failedCount > 0 && saved.length === 0) {
        throw new Error(firstError || 'Failed to import trades. Please check the file format.');
      }
      addToast({
        type: failedCount > 0 ? 'warning' : 'success',
        title: failedCount > 0 ? 'Import Partial' : 'Import Successful',
        message: failedCount > 0
          ? `Imported ${added.length} into ${dest} (${failedCount} failed: ${firstError || 'unknown error'}).`
          : skipped > 0
            ? `Imported ${added.length} trade${added.length === 1 ? '' : 's'} into ${dest} (${skipped} duplicate${skipped === 1 ? '' : 's'} skipped).`
            : `Successfully imported ${added.length} trades from file into ${dest}.`,
        duration: 6000
      });
      setCurrentView('history');
    } catch (error) {
      console.error("Error batch adding trades:", error);
      // Durable: if we are offline the import is queued instead of lost.
      // File rows have no ticket dedupe risk in the queue — sync dedupes.
      const offline = typeof navigator !== 'undefined' && !navigator.onLine;
      if (offline) {
        const stamped = newTrades.map(t => ({ ...t, portfolio_id: t.portfolio_id || activePortfolioId || defaultPortfolioId || undefined }));
        for (const t of stamped) addToOfflineQueue(t);
        addToast({
          type: 'info',
          title: 'Queued Offline',
          message: `${stamped.length} trade(s) saved locally and will sync when you are back online.`,
          duration: 6000
        });
        setCurrentView('history');
        return;
      }
      addToast({
        type: 'error',
        title: 'Import Error',
        message: 'Failed to import trades. Please check the file format.',
        duration: 5000
      });
    }
  };

  // Fields safe for the 1-hop light path (no media, no pre-read).
  const LIGHT_EDIT_FIELDS = useRef(new Set([
    'notes', 'exitComment', 'rating', 'tags',
    'checklistTemplateId', 'checklistChecks', 'adherenceRate', 'executionGrade', 'planAdherence', 'behaviorTags',
  ]));
  // Agent portfolios: the trade record itself is immutable; only journal
  // annotations (notes, grading/checklists, chart drawings) may be edited.
  const AGENT_ANNOTATION_FIELDS = new Set([
    'notes', 'exitComment', 'rating', 'tags',
    'checklistTemplateId', 'checklistChecks', 'adherenceRate', 'executionGrade', 'planAdherence', 'behaviorTags',
    'chartCandles', 'chartTimeframe',
  ]);

  const handleUpdateTrade = async (updatedTrade: Trade): Promise<boolean> => {
    if (isDemoMode) {
      blockDemoAction('Cannot update trade');
      return false;
    }
    if (isAgentPortfolio) {
      const previous = trades.find(t => t.id === updatedTrade.id);
      const changed = previous
        ? Object.keys(updatedTrade).filter(key => updatedTrade[key as keyof Trade] !== previous[key as keyof Trade])
        : [];
      if (!previous || changed.some(key => !AGENT_ANNOTATION_FIELDS.has(key))) {
        blockAgentAction('Cannot edit trade');
        return false;
      }
    }
    const previousTrade = trades.find(t => t.id === updatedTrade.id);
    const changedFields = previousTrade
      ? Object.keys(updatedTrade).filter(key => updatedTrade[key as keyof Trade] !== previousTrade[key as keyof Trade])
      : [];
    const isLightUpdate = changedFields.length > 0 && changedFields.every(key => LIGHT_EDIT_FIELDS.current.has(key));
    const isCommentOnlyUpdate = changedFields.length > 0 && changedFields.every(key => key === 'notes' || key === 'exitComment');

    // Optimistic for ALL edits: the UI responds instantly; the server
    // result replaces it below. Previously full edits froze the UI for the
    // whole 3–8 hop updateTrade chain.
    setTrades(prev => prev.map(t => t.id === updatedTrade.id ? updatedTrade : t));
    try {
      const savedTrade = isCommentOnlyUpdate
        ? await dataService.updateTradeComments(updatedTrade.id, updatedTrade.notes, updatedTrade.exitComment)
        : isLightUpdate
          ? await dataService.updateTradeFields(updatedTrade.id, {
              notes: updatedTrade.notes,
              exitComment: updatedTrade.exitComment,
              rating: updatedTrade.rating,
              tags: updatedTrade.tags,
              checklistTemplateId: updatedTrade.checklistTemplateId,
              checklistChecks: updatedTrade.checklistChecks,
              adherenceRate: updatedTrade.adherenceRate,
              executionGrade: updatedTrade.executionGrade,
              planAdherence: updatedTrade.planAdherence,
              behaviorTags: updatedTrade.behaviorTags,
            })
          : await dataService.updateTrade(updatedTrade);
      // Preserve the overlay assignment (pre-migration rows have no server
      // portfolio_id yet) so the row never jumps portfolios after save.
      const pid = (savedTrade as Trade).portfolio_id || updatedTrade.portfolio_id;
      const merged = pid ? { ...savedTrade, portfolio_id: pid } : savedTrade;
      setTrades(prev => prev.map(t => t.id === merged.id ? merged : t));
      return true;
    } catch (error: any) {
      console.error("Error updating trade:", error);
      if (previousTrade) {
        setTrades(prev => prev.map(t => t.id === updatedTrade.id ? previousTrade : t));
      }
      const msg = String(error?.message || '');
      const isConflict = msg.includes('another device');
      if (isConflict) {
        // The guard fired: local copy was stale. Pull the newest server
        // version so the promised "reloaded" state is real and the next
        // attempt can succeed.
        try {
          const fresh = await dataService.getTrade(updatedTrade.id);
          if (fresh) setTrades(prev => prev.map(t => t.id === fresh.id ? fresh : t));
        } catch { /* keep the rollback copy */ }
      }
      addToast({
        type: 'error',
        title: 'Update Failed',
        message: isConflict
          ? 'This trade changed elsewhere. Reloaded the newest version — please re-apply your edit.'
          : 'Could not save your changes. Please try again.',
        duration: 6000,
      });
      return false;
    }
  };

  const handleBatchUpdateTrades = async (updatedTrades: Trade[]) => {
    if (isDemoMode) {
      blockDemoAction('Cannot update trades');
      return false;
    }
    if (isAgentPortfolio) {
      blockAgentAction('Cannot update trades');
      return false;
    }
    const previousTrades = trades.filter(t => updatedTrades.some(updated => updated.id === t.id));
    const updatesById = new Map(updatedTrades.map(trade => [trade.id, trade]));
    setTrades(prev => prev.map(trade => updatesById.get(trade.id) || trade));
    try {
      await dataService.batchUpdateTrades(updatedTrades);
      return true;
    } catch (error) {
      console.error("Error batch updating trades:", error);
      const rollbackById = new Map(previousTrades.map(trade => [trade.id, trade]));
      setTrades(prev => prev.map(trade => rollbackById.get(trade.id) || trade));
      addToast({
        type: 'error',
        title: 'Update Failed',
        message: 'Could not link trades. Please try again.'
      });
      return false;
    }
  };

  const handleDeleteTrades = async (tradeIds: string[]) => {
    if (isDemoMode) {
      blockDemoAction('Cannot delete trades');
      return;
    }
    if (isAgentPortfolio) {
      blockAgentAction('Cannot delete trades');
      return;
    }
    setConfirmModal({
      isOpen: true,
      title: 'Delete Trades',
      description: `Are you sure you want to delete ${tradeIds.length} trade(s)? This action can be undone for 30 days.`,
      confirmText: 'Delete',
      variant: 'danger',
      onConfirm: async () => {
        const removedTrades = trades.filter(t => tradeIds.includes(t.id));
        // Snapshot local portfolio overlays so Undo and rollback preserve
        // assignments for pre-migration rows without server portfolio_id.
        const savedOverlayEntries: Record<string, string> = {};
        if (userId) {
          const currentOverlay = readTradePortfolioOverlay(userId);
          for (const id of tradeIds) {
            if (currentOverlay[id]) savedOverlayEntries[id] = currentOverlay[id];
          }
        }
        const restoreOverlays = () => {
          if (userId && Object.keys(savedOverlayEntries).length > 0) {
            writeTradePortfolioOverlays(userId, savedOverlayEntries);
          }
        };
        // Optimistic: rows vanish instantly, modal closes immediately.
        // Server confirm follows; rollback + toast only on failure.
        setTrades(prev => prev.filter(t => !tradeIds.includes(t.id)));
        if (userId) removeTradePortfolioOverlays(userId, tradeIds);
        setConfirmModal(prev => ({ ...prev, isOpen: false }));
        try {
          await dataService.deleteTrades(tradeIds);
          dataService.logActivity('DELETE_TRADES', { count: tradeIds.length, ids: tradeIds });

          addToast({
            type: 'success',
            title: 'Trades Deleted',
            message: `${tradeIds.length} trade(s) moved to trash.`,
            duration: 8000,
            action: {
              label: 'Undo',
              onClick: async () => {
                try {
                  await dataService.restoreTrades(tradeIds);
                  restoreOverlays();
                  setTrades(prev => {
                    const existingIds = new Set(prev.map(t => t.id));
                    return [...removedTrades.filter(t => !existingIds.has(t.id)), ...prev]
                      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
                  });
                  addToast({
                    type: 'success',
                    title: 'Deletion Undone',
                    message: 'Your trades have been restored.'
                  });
                } catch (err) {
                  console.error("Failed to undo delete:", err);
                  addToast({
                    type: 'error',
                    title: 'Undo Failed',
                    message: 'Could not restore trades. Please refresh.'
                  });
                }
              }
            }
          });
        } catch (error) {
          console.error("Error deleting trades:", error);
          // Rollback: put the rows and their portfolio overlays back so a
          // failed delete never looks like data loss.
          restoreOverlays();
          setTrades(prev => {
            const existingIds = new Set(prev.map(t => t.id));
            return [...removedTrades.filter(t => !existingIds.has(t.id)), ...prev]
              .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
          });
          setConfirmModal(prev => ({ ...prev, isOpen: false }));
          addToast({
            type: 'error',
            title: 'Delete Failed',
            message: 'Could not delete trades. They have been restored — please try again.'
          });
        }
      }
    });
  };

  const handleDeduplicate = async () => {
    if (isDemoMode) {
      blockDemoAction('Cannot de-duplicate trades');
      return;
    }
    if (isAgentPortfolio) {
      blockAgentAction('Cannot de-duplicate trades', 'Agent portfolios only contain trades imported from their bound key or linked broker.');
      return;
    }
    try {
      const result = await dataService.deduplicateManualTrades();
      const removedCount = typeof result === 'number' ? result : result.removed;
      const summary = typeof result === 'number' ? [] : result.summary;
      if (removedCount > 0) {
        // Remove from local state immediately (realtime echo also covers it).
        const removedIds = typeof result === 'number' ? [] : result.removedIds;
        if (removedIds.length > 0) {
          const idSet = new Set(removedIds);
          setTrades(prev => prev.filter(t => !idSet.has(t.id)));
        }
        addToast({
          type: 'success',
          title: 'De-duplication Complete',
          message: summary.length > 0
            ? `Removed ${removedCount}: ${summary.slice(0, 3).join('; ')}${summary.length > 3 ? '…' : ''}`
            : `Successfully removed ${removedCount} duplicate manual entries.`,
          duration: 7000
        });
      } else {
        addToast({
          type: 'info',
          title: 'No Duplicates Found',
          message: 'Your manual trade history is already clean.',
          duration: 4000
        });
      }
    } catch (error) {
      console.error("Deduplication failed:", error);
      addToast({
        type: 'error',
        title: 'Task Failed',
        message: 'Could not complete de-duplication. Please try again later.'
      });
    }
  };

  const handleUpdateBias = async (bias: DailyBias) => {
    if (isDemoMode) {
      blockDemoAction('Cannot update daily bias');
      return;
    }
    // Optimistic update
    setDailyBias(prev => {
      const exists = prev.some(b => b.date === bias.date);
      if (exists) {
        return prev.map(b => b.date === bias.date ? bias : b);
      }
      return [bias, ...prev];
    });

    try {
      await dataService.updateBias(bias);
    } catch (error) {
      console.error("Error updating bias:", error);
    }
  };

  const handleAddNote = async (note: Note) => {
    if (isDemoMode) {
      blockDemoAction('Cannot add note');
      return undefined;
    }
    // Optimistic update with temp ID
    const tempId = `temp-${Date.now()}`;
    const optimisticNote = { ...note, id: tempId };
    setNotes(prev => [optimisticNote, ...prev]);

    try {
      const newNote = await dataService.addNote(note);
      // Replace temp note with real one
      setNotes(prev => prev.map(n => n.id === tempId ? newNote : n));
      return newNote;
    } catch (error) {
      console.error("Error adding note:", error);
      // Rollback
      setNotes(prev => prev.filter(n => n.id !== tempId));
      throw error;
    }
  };

  const handleUpdateNote = async (note: Note) => {
    if (isDemoMode) {
      blockDemoAction('Cannot update note');
      return;
    }
    const previousNote = notes.find(existing => existing.id === note.id);
    // Optimistic update
    setNotes(prev => prev.map(n => n.id === note.id ? { ...n, ...note } : n));
    try {
      const savedNote = await dataService.updateNote(note);
      if (savedNote) {
        setNotes(prev => prev.map(n => n.id === savedNote.id ? { ...n, ...savedNote } : n));
      }
    } catch (error) {
      console.error("Error updating note:", error);
      if (previousNote) {
        setNotes(prev => prev.map(n => n.id === note.id ? previousNote : n));
      }
      // Rethrow so callers (trash/restore/pin/autosave) report the real
      // outcome — swallowing here caused false "Note deleted" success toasts
      // alongside the real failure. Callers own their toasts.
      throw error;
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    if (isDemoMode) {
      blockDemoAction('Cannot delete note');
      return;
    }
    const noteToDelete = notes.find(n => n.id === noteId);
    if (!noteToDelete) return;

    if (noteToDelete.isTrashed) {
      handleDeleteNoteForever(noteId);
      return;
    }

    setConfirmModal({
      isOpen: true,
      title: 'Delete Note',
      description: 'Are you sure you want to delete this note? It will be moved to trash.',
      confirmText: 'Delete',
      variant: 'danger',
      onConfirm: async () => {
        try {
          // Optimistic update
          setNotes(prev => prev.filter(n => n.id !== noteId));
          const updatedNote = { ...noteToDelete, isTrashed: true };
          await dataService.updateNote(updatedNote);
          setConfirmModal(prev => ({ ...prev, isOpen: false }));
          addToast({
            type: 'success',
            title: 'Note Deleted',
            message: 'Note has been moved to trash.',
            duration: 5000
          });
        } catch (error) {
          console.error("Error deleting note:", error);
          setNotes(prev => prev.some(note => note.id === noteId) ? prev : [noteToDelete, ...prev]);
          setConfirmModal(prev => ({ ...prev, isOpen: false }));
          addToast({
            type: 'error',
            title: 'Delete Failed',
            message: 'An error occurred while deleting the note.'
          });
        }
      }
    });
  };

  const handleRestoreNote = async (noteId: string) => {
    if (isDemoMode) {
      blockDemoAction('Cannot restore note');
      return;
    }
    const noteToRestore = notes.find(n => n.id === noteId);
    if (!noteToRestore) return;

    try {
      // Optimistic update
      const updatedNote = { ...noteToRestore, isTrashed: false };
      setNotes(prev => prev.map(n => n.id === noteId ? (updatedNote as Note) : n));
      await dataService.updateNote(updatedNote as Note);
      addToast({
        type: 'success',
        title: 'Note Restored',
        message: 'Note has been restored to your library.',
        duration: 3000
      });
    } catch (error) {
      console.error("Error restoring note:", error);
      setNotes(prev => prev.map(note => note.id === noteId ? noteToRestore : note));
      addToast({
        type: 'error',
        title: 'Restore Failed',
        message: 'Your note could not be restored. Please try again.',
      });
    }
  };

  const handleDeleteNoteForever = async (noteId: string) => {
    if (isDemoMode) {
      blockDemoAction('Cannot permanently delete note');
      return;
    }
    setConfirmModal({
      isOpen: true,
      title: 'Delete Forever',
      description: 'Are you sure you want to permanently delete this note? This action cannot be undone.',
      confirmText: 'Delete Forever',
      variant: 'danger',
      onConfirm: async () => {
        try {
          await dataService.deleteNote(noteId);
          setNotes(prev => prev.filter(n => n.id !== noteId));
          setConfirmModal(prev => ({ ...prev, isOpen: false }));
          addToast({
            type: 'success',
            title: 'Note Deleted Permanently',
            message: 'Note has been removed forever.',
            duration: 5000
          });
        } catch (error) {
          console.error("Error deleting note forever:", error);
          setConfirmModal(prev => ({ ...prev, isOpen: false }));
          addToast({
            type: 'error',
            title: 'Delete Failed',
            message: 'An error occurred while deleting the note.'
          });
        }
      }
    });
  };

const onLogout = async () => {
  setConfirmModal({
    isOpen: true,
    title: 'Log Out',
    description: 'Log out of this device now?',
    confirmText: 'Log Out',
    variant: 'danger',
    onConfirm: async () => {
      await handleLogout();
      setIsDemoMode(false);
      setTrades([]);
      setNotes([]);
      setDailyBias([]);
      setEASession(null);
      setConfirmModal(prev => ({ ...prev, isOpen: false }));
    }
  });
};

const onDirectLogout = async () => {
  await handleLogout();
  setIsDemoMode(false);
  setTrades([]);
  setNotes([]);
  setDailyBias([]);
  setEASession(null);
};

  useEffect(() => {
    const themeClasses = ['theme-obsidian', 'theme-cosmic'];
    document.documentElement.classList.remove(...themeClasses);
    document.body.classList.remove(...themeClasses);

    document.documentElement.classList.add('dark');
    const activeTheme = normalizeThemePreference(activeUserProfile?.themePreference);
    const themeClass = `theme-${activeTheme}`;
    document.documentElement.classList.add(themeClass);
    document.body.classList.add(themeClass);
    document.body.style.background = activeTheme === 'cosmic'
      ? 'linear-gradient(135deg,#000000 0%,#000000 50%,#000000 100%)'
      : 'linear-gradient(135deg,#000000 0%,#000000 55%,#000000 100%)';
  }, [isDarkMode, activeUserProfile?.themePreference]);

  useEffect(() => {
    if (currentView !== 'charts') {
      setIsFocusMode(false);
    }
  }, [currentView]);

  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    const handleResize = () => {
      // APK: always stay in the mobile shell — rotating to landscape only
      // widens the chart, it must never flip to the desktop Sidebar layout.
      // Web: width-based as before.
      setIsMobile(IS_CAPACITOR ? true : window.innerWidth < 768);
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    if (IS_CAPACITOR) {
      void initCapacitor();
    }
  }, []);

  if (isInitialLoading) {
    return <BrandedLoader />;
  }

  if (isMobile && !IS_CAPACITOR && !MOBILE_ENABLED) {
    return <MobileBlocker isDarkMode={isDarkMode} />;
  }

  if (!isAuthenticated || isPasswordRecovery) {
    return (
      <Auth
        isDarkMode={isDarkMode}
        isPasswordRecovery={isPasswordRecovery}
        onPasswordRecoveryComplete={async () => {
          setIsPasswordRecovery(false);
          setIsInitialLoading(true);
          try {
            const user = await authService.getCurrentUser();
            if (user) {
              setUserId(user.id);
              setUserEmail(user.email || '');
              await loadUserData(user.id);
              setIsAuthenticated(true);
              posthog.identify(user.id, { email: user.email || '' });
            }
          } catch (error) {
            console.error("Post-recovery data load failed:", error);
          } finally {
            setIsInitialLoading(false);
          }
        }}
        onLogin={async () => {
          setIsInitialLoading(true);
          try {
            const user = await authService.getCurrentUser();
            if (user) {
              setUserId(user.id);
              setUserEmail(user.email || '');
              await loadUserData(user.id);
              setIsAuthenticated(true);
              posthog.identify(user.id, { email: user.email || '' });
            }
          } catch (error) {
            console.error("Login data load failed:", error);
          } finally {
            setIsInitialLoading(false);
          }
        }}
        onRegister={async () => {
          setIsInitialLoading(true);
          try {
            const user = await authService.getCurrentUser();
            if (user) {
              setUserId(user.id);
              setUserEmail(user.email || '');
              await loadUserData(user.id);
              setIsAuthenticated(true);
              posthog.identify(user.id, { email: user.email || '' });
            }
          } catch (error) {
            console.error("Registration data load failed:", error);
          } finally {
            setIsInitialLoading(false);
          }
        }}
      />
    );
  }

  // Authenticated but profile still in flight (login transition: the auth
  // listener flips isAuthenticated before loadUserData lands) — hold the
  // loader instead of flashing onboarding step 1.
  if (isAuthenticated && !userProfile?.onboarded && isProfileLoading) {
    return <BrandedLoader />;
  }

  if (!userProfile || !userProfile.onboarded) {
    return <Onboarding isDarkMode={isDarkMode} onComplete={async (profile, nextAction) => {
      setShowBetaSplash(false);
      await handleOnboardingComplete(profile);
      setTrades([]);

      if (nextAction?.type === 'connect-ctrader') {
        const existing = findReusableCtraderPortfolio(portfolios || []);
        if (existing) {
          setActivePortfolioId(existing.id);
        } else {
          try {
            const created = await addPortfolio({ name: nextCtraderPortfolioName(portfolios || []), source: 'ctrader', purpose: 'Journal' });
            setActivePortfolioId(created.id);
          } catch (e: any) {
            console.error('Failed to create cTrader portfolio during onboarding:', e);
          }
        }
        setCurrentView('ea-setup');
        return;
      }

      if (nextAction?.type === 'manual-log') {
        setCurrentView('log-trade');
        return;
      }

      if (nextAction?.type === 'import-csv') {
        setCurrentView('history');
        try {
          const { parseMTTradeCSV } = await import('./lib/trade-import');
          const importedTrades = parseMTTradeCSV(nextAction.csvText);
          if (importedTrades.length > 0) {
            await handleBatchAddTrades(importedTrades);
          } else {
            addToast({ type: 'error', title: 'Import failed', message: 'No trades found in that file — make sure it is an MT4/MT5 export.', duration: 6000 });
          }
        } catch (e) {
          console.error('Onboarding CSV import failed:', e);
        }
        return;
      }

      setCurrentView(profile.syncMethod === 'EA_CONNECT' && DESKTOP_BRIDGE_ENABLED ? 'ea-setup' : 'dashboard');
    }} />;
  }

  if (showBetaSplash) {
    return <BetaSplash onContinue={() => setShowBetaSplash(false)} />;
  }

  const totalPnL = activeTrades.reduce((acc, t) => acc + getSafePnL(t.pnl), 0);
  const activeInitialBalance = activePortfolio?.startingBalance ?? (
    (activePortfolio?.isDefault || activePortfolio?.id === defaultPortfolioId)
      ? activeUserProfile?.initialBalance
      : 0
  ) ?? 0;

  // Balance priority:
  //  1. If active portfolio is a Desktop Bridge portfolio (or Default with EA connected) and bridge is configured:
  //     Bridge is live → use live balance from eaSession; Bridge offline → show last known synced balance
  //  2. Else if a cTrader broker account is connected (linked to this portfolio,
  //     or the account picked in Connect & Import): show the live broker balance
  //     (cached snapshot while offline) so the card matches cTrader.
  //  3. Otherwise: portfolio startingBalance + journaled PnL (never leak one
  //     connection's balance into an unrelated portfolio).
  const isBridgePortfolio = activePortfolio?.source === 'bridge' || (
    (!activePortfolio || activePortfolio?.isDefault || activePortfolio?.id === defaultPortfolioId) &&
    Boolean(activeUserProfile?.eaConnected)
  );

  const ctraderBalanceForCard = (!isDemoMode && !isBridgePortfolio && ctraderLive.balance !== null)
    ? ctraderLive.balance
    : null;

  const currentBalance = (!isDemoMode && isBridgePortfolio)
    ? resolveBridgeBackedBalance({
        userProfile: activeUserProfile,
        totalPnL,
        eaSession: activeEaSession,
        lastKnownBridgeBalance,
        isBridgeOnline,
        isDemoMode,
      })
    : (ctraderBalanceForCard ?? activeInitialBalance + totalPnL);

  const balanceSource: 'bridge' | 'ctrader' | null = (!isDemoMode && isBridgePortfolio)
    ? 'bridge'
    : (ctraderBalanceForCard !== null ? 'ctrader' : null);
  const isLiveBalance = balanceSource === 'bridge' ? isBridgeOnline : ctraderLive.isLive;

  const { date: sastDate } = getSASTDateTime();
  const [year, month] = sastDate.split('-').map(Number);
  
  const tradesThisMonth = activeTrades.filter(t => {
    const [tYear, tMonth] = t.date.split('-').map(Number);
    return tMonth === month && tYear === year;
  }).length;

  const totalNotes = activeNotes.length;
  const totalImages = activeTrades.reduce((acc, t) => {
    let count = 0;
    if (t.beforeScreenshot) count++;
    if (t.afterScreenshot) count++;
    return acc + count;
  }, 0);

  return (
    <ErrorBoundary isDarkMode={isDarkMode}>
      {isDemoMode && (
        <div className="fixed inset-x-0 top-0 z-[260] border-b border-amber-500/20 bg-gradient-to-r from-amber-500/15 via-orange-500/15 to-rose-500/15 backdrop-blur-xl">
          <div className="mx-auto flex w-full max-w-[1800px] items-center justify-between gap-4 px-4 py-3 sm:px-6">
            <div className="flex items-center gap-3 min-w-0">
              <span className="inline-flex shrink-0 items-center rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[10px] font-black uppercase tracking-[0.25em] text-amber-300">
                Demo Mode
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-bold text-amber-50">You are viewing a sample journal covering a recent three-month period.</p>
                <p className="truncate text-xs text-amber-100/70">Real data is untouched. Switch back any time to resume your live journal.</p>
              </div>
            </div>
            <button
              onClick={() => {
                setIsDemoMode(false);
                setCurrentView('dashboard');
                setEditingTrade(null);
                setIsQuickLogOpen(false);
                addToast({
                  type: 'info',
                  title: 'Exited Demo Mode',
                  message: 'Your real journal is active again.',
                  duration: 4000,
                });
              }}
              className="shrink-0 rounded-xl border border-amber-400/30 bg-white/10 px-4 py-2 text-[10px] font-black uppercase tracking-widest text-amber-50 transition-all hover:bg-white/15"
            >
              Exit Demo
            </button>
          </div>
        </div>
      )}
      {isMobile && activeUserProfile ? (
        <MobileLayout
          currentView={currentView}
          onViewChange={setCurrentView}
          trades={activeTrades}
          notes={activeNotes}
          goals={goals}
          dailyBias={activeDailyBias}
          userProfile={activeUserProfile}
          userEmail={userEmail}
          eaSession={activeEaSession}
          lastKnownBridgeBalance={lastKnownBridgeBalance}
          isBridgeOnline={isBridgeOnline}
          isDemoMode={isDemoMode}
          onToggleDemoMode={() => {
            const nextDemo = !isDemoMode;
            setIsDemoMode(nextDemo);
            setCurrentView('dashboard');
            setEditingTrade(null);
            setIsQuickLogOpen(false);
            addToast({
              type: 'info',
              title: nextDemo ? 'Demo Mode Enabled' : 'Demo Mode Disabled',
              message: nextDemo
                ? 'Sample trades, notes, and analytics are now visible.'
                : 'Your live journal data is visible again.',
              duration: 4000,
            });
          }}
          onLogout={onDirectLogout}
          onAddTrade={handleAddTrade}
          onBrokerTradeAdded={handleBrokerTradeAdded}
          onUpdateTrade={handleUpdateTrade}
          onBatchUpdateTrades={handleBatchUpdateTrades}
          onTradesAddedBatch={handleTradesAddedBatch}
          onTradesDeletedBatch={handleTradesDeletedBatch}
          onDeleteTrades={handleDeleteTrades}
          onEditTrade={handleEditTrade}
          onAddNote={handleAddNote}
          onUpdateNote={handleUpdateNote}
          onDeleteNote={handleDeleteNote}
          onRestoreNote={handleRestoreNote}
          onUpdateProfile={handleUpdateProfile}
          userId={userId}
          offlineQueue={offlineQueue}
          onAddOffline={addToOfflineQueue}
          onBatchAddTrades={handleBatchAddTrades}
          editingTrade={editingTrade}
          onClearEditingTrade={() => setEditingTrade(null)}
          portfolios={portfolios}
          activePortfolioId={activePortfolioId}
          defaultPortfolioId={defaultPortfolioId}
          canAddPortfolio={canAddPortfolio}
          tradeCounts={tradeCounts}
          boundKeyCounts={boundKeyCounts}
          onSelectPortfolioId={setActivePortfolioId}
          onAddPortfolio={handleAddPortfolioAndConnect}
          onRemovePortfolio={handleRemovePortfolio}
          onLinkPortfolioAccount={handleLinkPortfolioAccount}
          linkCollisionCheck={findLinkCollision}
          onCtraderDisconnect={handleCtraderDisconnect}
          portfolioBalances={portfolioBalances}
          activePortfolio={activePortfolio}
          activeInitialBalance={activeInitialBalance}
          currentBalance={currentBalance}
          liveBalanceSource={balanceSource}
          isLiveBalance={isLiveBalance}
          ctraderAccountId={ctraderAccountId}
          ctraderImporting={ctraderImporting}
          settingsInitialTab={settingsTab}
          maxTradesPerMonth={currentPlanFeatures.maxTradesPerMonth}
          tradesThisMonth={tradesThisMonth}
          totalNotes={totalNotes}
          totalImages={totalImages}
          tradesCount={activeTrades.length}
          dailyPsychologyInsights={dailyPsychologyInsights}
          onRefreshPsychologyInsights={() => refreshPsychologyInsights(true)}
          isRefreshingPsychologyInsights={isRefreshingPsychologyInsights}
          psychologyAnalyzeLimitReached={psychologyAnalyzeLimitReached}
          cashTransactions={cashTransactions}
          onDeduplicate={handleDeduplicate}
          migrationVersion={currentMigrationVersion}
        />
      ) : (
        <div className={`compact-scale flex h-screen w-full transition-colors duration-300 ${isDemoMode ? 'pt-16' : ''} ${isDarkMode ? 'text-zinc-100' : 'bg-[#000000] text-zinc-100'}`} style={{ background: '#000000' }}>
          {!isFocusMode && (
            <Sidebar
              currentView={currentView}
              onViewChange={setCurrentView}
              onSettingsTabChange={setSettingsTab}
              isDarkMode={isDarkMode}
              activePortfolioSource={activePortfolioSource}
              onOpenQuickLog={() => setIsQuickLogOpen(true)}
              onLogout={onLogout}
              userProfile={activeUserProfile}
              trades={activeTrades}
              offlineQueueCount={offlineQueue.length}
              isDemoMode={isDemoMode}
              onToggleDemoMode={() => {
                const nextDemo = !isDemoMode;
                setIsDemoMode(nextDemo);
                setCurrentView('dashboard');
                setEditingTrade(null);
                setIsQuickLogOpen(false);
                addToast({
                  type: 'info',
                  title: nextDemo ? 'Demo Mode Enabled' : 'Demo Mode Disabled',
                  message: nextDemo
                    ? 'Sample trades, notes, and analytics are now visible.'
                    : 'Your live journal data is visible again.',
                  duration: 4000,
                });
              }}
            />
          )}

          <main className="flex-1 h-full overflow-hidden relative">
            <Suspense fallback={<BrandedLoader />}>
              {currentView === 'dashboard' && (
                <Dashboard
                  isDarkMode={isDarkMode}
                  trades={activeTrades}
                  dailyBias={activeDailyBias}
                  onUpdateBias={handleUpdateBias}
                  userProfile={activeUserProfile}
                  onViewChange={setCurrentView}
                  eaSession={activeEaSession}
                  lastKnownBridgeBalance={lastKnownBridgeBalance}
                  isBridgeOnline={isBridgeOnline}
                  isLoading={isDataLoading}
                  offlineQueue={offlineQueue}
                  isDemoMode={isDemoMode}
                />
              )}
              {currentView === 'ai-chat' && (
                <AIChat
                  isDarkMode={isDarkMode}
                  trades={activeTrades}
                  userProfile={activeUserProfile}
                  dailyBias={activeDailyBias}
                  activePortfolio={activePortfolio}
                  activeInitialBalance={activeInitialBalance}
                  currentBalance={currentBalance}
                  balanceSource={balanceSource}
                  onAddNote={handleAddNote}
                  eaSession={activeEaSession}
                  lastKnownBridgeBalance={lastKnownBridgeBalance}
                  isBridgeOnline={isBridgeOnline}
                  notes={activeNotes}
                  goals={goals}
                  onOpenSettings={() => setCurrentView('settings')}
                />
              )}
              {currentView === 'log-trade' && activeUserProfile && (
                <LogTrade
                  key={editingTrade?.id || 'new-trade'}
                  isDarkMode={isDarkMode}
                  onSave={handleAddTrade}
                  onBatchSave={handleBatchAddTrades}
                  onCancel={() => {
                    setEditingTrade(null);
                    setCurrentView(editingTrade ? 'history' : 'dashboard');
                  }}
                  initialTrade={editingTrade}
                  currencySymbol={activeUserProfile.currencySymbol}
                  trades={activeTrades}
                  userProfile={activeUserProfile}
                  isReadOnly={isDemoMode}
                  portfolioName={activePortfolio?.name}
                  tradesUsedThisMonth={tradesThisMonth}
                  maxTradesThisMonth={currentPlanFeatures.maxTradesPerMonth}
                  portfolios={portfolios}
                  ctraderAccountId={ctraderAccountId}
                  onConnectBroker={() => setCurrentView('ea-setup')}
                />
              )}
              {currentView === 'backtest-lab' && activeUserProfile && (
                <BacktestLab isDarkMode={isDarkMode} userProfile={activeUserProfile} onUpdateProfile={handleUpdateProfile} />
              )}
              {currentView === 'history' && (
                <Journal
                  isDarkMode={isDarkMode}
                  trades={activeTrades}
                  onUpdateTrade={handleUpdateTrade}
                  onBatchUpdateTrades={handleBatchUpdateTrades}
                  onDeleteTrades={handleDeleteTrades}
                  onEditTrade={handleEditTrade}
                  userProfile={activeUserProfile}
                  onViewChange={setCurrentView}
                  offlineQueue={offlineQueue}
                  isDemoMode={isDemoMode}
                  portfolios={portfolios}
                  activePortfolioId={activePortfolioId}
                  defaultPortfolioId={defaultPortfolioId}
                  activePortfolioName={activePortfolio?.name}
                  onSelectPortfolioId={setActivePortfolioId}
                  ctraderImporting={ctraderImporting}
                  readOnly={isAgentPortfolio}
                />
              )}
              {currentView === 'analytics' && activeUserProfile && (
                <Analytics
                  isDarkMode={isDarkMode}
                  trades={activeTrades}
                  userProfile={activeUserProfile}
                  eaSession={activeEaSession}
                  lastKnownBridgeBalance={lastKnownBridgeBalance}
                  isBridgeOnline={isBridgeOnline}
                  onViewChange={setCurrentView}
                  cashTransactions={cashTransactions}
                  dailyPsychologyInsights={dailyPsychologyInsights}
                  onRefreshPsychologyInsights={() => refreshPsychologyInsights(true)}
                  isRefreshingPsychologyInsights={isRefreshingPsychologyInsights}
                  psychologyAnalyzeLimitReached={psychologyAnalyzeLimitReached}
                  isDemoMode={isDemoMode}
                />
              )}
              {currentView === 'notes' && (
                <Notes
                  isDarkMode={isDarkMode}
                  notes={activeNotes}
                  onAddNote={handleAddNote}
                  onUpdateNote={handleUpdateNote}
                  onDeleteNote={handleDeleteNote}
                  onRestoreNote={handleRestoreNote}
                  userProfile={activeUserProfile}
                  onViewChange={setCurrentView}
                  isDemoMode={isDemoMode}
                />
              )}

              {activeUserProfile?.keepChartsAlive ? (
                <div className={currentView === 'charts' ? 'h-full w-full' : 'hidden'}>
                  {activeUserProfile && (
                    <ChartGrid
                      isDarkMode={isDarkMode}
                      isFocusMode={isFocusMode}
                      onToggleFocus={() => setIsFocusMode(!isFocusMode)}
                      userProfile={activeUserProfile}
                      onUpdateProfile={handleUpdateProfile}
                    />
                  )}
                </div>
              ) : (
                currentView === 'charts' && activeUserProfile && (
                  <ChartGrid
                    isDarkMode={isDarkMode}
                    isFocusMode={isFocusMode}
                    onToggleFocus={() => setIsFocusMode(!isFocusMode)}
                    userProfile={activeUserProfile}
                    onUpdateProfile={handleUpdateProfile}
                  />
                )
              )}

              {currentView === 'ea-setup' && activeUserProfile && userId && (
                <EASetup
                  isDarkMode={isDarkMode}
                  userProfile={activeUserProfile}
                  onUpdateProfile={handleUpdateProfile}
                  eaSession={activeEaSession}
                  isDemoMode={isDemoMode}
                  onTradeAdded={handleBrokerTradeAdded}
                  onTradesAddedBatch={handleTradesAddedBatch}
                  onTradesDeletedBatch={handleTradesDeletedBatch}
                  onEditTrade={handleEditTrade}
                  onAddOffline={(trade) => {
                    if (isDemoMode) { blockDemoAction('Cannot queue trade'); return; }
                    addToOfflineQueue(trade);
                  }}
                  onImportTrades={handleBatchAddTrades}
                  trades={activeTrades}
                  userId={userId}
                  onNavigateToJournal={() => {
                    setEditingTrade(null);
                    setCurrentView('history');
                  }}
                  linkPortfolio={linkPortfolio}
                  onLinkAccount={handleLinkPortfolioAccount}
                  linkCollisionCheck={findLinkCollision}
                  onDoneLink={() => setCurrentView('dashboard')}
                  onCtraderDisconnect={handleCtraderDisconnect}
                  activePortfolioId={activePortfolioId}
                  defaultPortfolioId={defaultPortfolioId}
                  activePortfolioName={activePortfolio?.name}
                />
              )}
              {currentView === 'settings' && activeUserProfile && (
                <Settings
                  isDarkMode={isDarkMode}
                  userProfile={activeUserProfile}
                  userEmail={userEmail}
                  onUpdateProfile={handleUpdateProfile}
                  onLogout={onLogout}
           tradesThisMonth={tradesThisMonth}
                  totalNotes={totalNotes}
                  totalImages={totalImages}
                  tradesCount={activeTrades.length}
                  onDeduplicate={handleDeduplicate}
                  initialTab={settingsTab}
                  migrationVersion={currentMigrationVersion}
                  eaSession={activeEaSession}
                  portfolios={portfolios}
                  activePortfolioId={activePortfolioId}
                  defaultPortfolioId={defaultPortfolioId}
                  canAddPortfolio={canAddPortfolio}
                  tradeCounts={tradeCounts}
                  boundKeyCounts={boundKeyCounts}
                  onSelectPortfolioId={setActivePortfolioId}
                  onAddPortfolio={handleAddPortfolioAndConnect}
                  onRemovePortfolio={handleRemovePortfolio}
                  onLinkPortfolioAccount={handleLinkPortfolioAccount}
                />
              )}
            </Suspense>
          </main>

          <QuickLogModal
            isOpen={isQuickLogOpen && !isAgentPortfolio}
            onClose={() => setIsQuickLogOpen(false)}
            onSave={handleAddTrade}
            isDarkMode={isDarkMode}
            currencySymbol={activeUserProfile?.currencySymbol || '$'}
          />

          <ConfirmationModal
            isOpen={confirmModal.isOpen}
            title={confirmModal.title}
            description={confirmModal.description}
            confirmText={confirmModal.confirmText}
            cancelText={confirmModal.cancelText}
            variant={confirmModal.variant}
            showCancel={confirmModal.showCancel}
            onConfirm={confirmModal.onConfirm}
            onCancel={() => setConfirmModal(prev => ({ ...prev, isOpen: false }))}
            isDarkMode={isDarkMode}
          />
        </div>
      )}
    </ErrorBoundary>
  );
};

const App: React.FC = () => {
  const { isOnline, isChecking, checkConnection } = useNetworkStatus();

  return (
    <ToastProvider>
      {!isOnline && (
        <OfflineBlocker
          isChecking={isChecking}
          onRetry={checkConnection}
        />
      )}
      <AppContent />
    </ToastProvider>
  );
};

export default App;
