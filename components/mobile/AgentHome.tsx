import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BarChart2,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Flame,
  Inbox,
  KeyRound,
  Link2,
  Lock,
  Menu,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Snowflake,
  X,
} from 'lucide-react';
import type { Portfolio, Trade, UserProfile } from '../../types';
import { supabase } from '../../lib/supabase';
import { useToast } from '../ui/Toast';
import { CurrencyPairIcon } from '../ui/CurrencyPairIcon';
import { haptic } from '../../lib/haptics';
import { portfolioSourceIcon } from '../../lib/portfolioSourceIcon';
import {
  activeBoundKeysForPortfolio,
  listApiKeys,
  subscribeAgentKeysChanged,
  type ApiKeyRow,
} from '../../lib/agentKeys';
import { collectAgentActivity, type AgentActivityItem } from '../../lib/agentActivity';
import { buildAgentGuide } from '../../lib/agentGuide';
import { useCtraderLiveBalance } from '../../hooks/useCtraderLiveBalance';
import { useCtraderOpenPositions } from '../../hooks/useCtraderOpenPositions';
import { useCtraderSymbols } from '../../hooks/useCtraderSymbols';
import { useCtraderSpots } from '../../hooks/useCtraderSpots';
import { calculateLivePositionProfit } from '../../lib/ctraderPnl';
import {
  LOCK_RULE_KEYS,
  isRuleActive,
  readPortfolioLocks,
  type PortfolioLocks,
} from '../../lib/tradingLocks';
import { loadAndSyncPortfolioLocks } from '../../lib/portfolioLocksSync';

export interface AgentHomeProps {
  portfolio: Portfolio;
  userProfile: UserProfile;
  trades?: Trade[];
  onOpenDrawer?: () => void;
  onOpenPortfolioSheet?: () => void;
  /** Deep-link to Settings → Developer Tools → API keys with the create form open. */
  onCreateApiKey?: () => void;
  /** Deep-link to Settings → Developer Tools → API keys (manage / revoke). */
  onManageKeys?: () => void;
  /** Open the portfolio's cTrader connector. */
  onLinkAccount?: () => void;
  /** Persist a cTrader account link onto this portfolio (used to repair legacy unlinked agent portfolios). */
  onLinkPortfolioAccount?: (portfolioId: string, account: { provider: string; externalAccountId?: string }) => Promise<void> | void;
  /** Open the Rules & Trading Locks screen. */
  onOpenLocks?: () => void;
  /** Open trade history / activity view. */
  onOpenHistory?: () => void;
}

const FREEZE_STORAGE_KEY = (id: string) => `jfx_agent_frozen_${id}`;

const readLocalFreeze = (id: string): { frozen: boolean; at: string | null } => {
  try {
    const raw = localStorage.getItem(FREEZE_STORAGE_KEY(id));
    if (!raw) return { frozen: false, at: null };
    const parsed = JSON.parse(raw);
    return { frozen: parsed?.frozen === true, at: parsed?.at ?? null };
  } catch {
    return { frozen: false, at: null };
  }
};

const writeLocalFreeze = (id: string, frozen: boolean, at: string | null) => {
  try {
    localStorage.setItem(FREEZE_STORAGE_KEY(id), JSON.stringify({ frozen, at }));
  } catch {
    /* ignore */
  }
};

const digitsFor = (symbolId: number, symbols: Array<{ symbolId: number | string; digits?: number }>): number => {
  const d = Number(symbols.find((s) => Number(s.symbolId) === Number(symbolId))?.digits);
  return Number.isFinite(d) && d >= 0 && d <= 8 ? d : 5;
};

const formatHeroParts = (value: number, symbol = '$'): { sign: string; whole: string; frac: string } => {
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  const abs = Math.abs(value);
  const fixed = abs.toFixed(2);
  const [intPart, fracPart] = fixed.split('.');
  const formattedInt = Number(intPart).toLocaleString('en-US');
  return { sign, whole: `${symbol}${formattedInt}`, frac: `.${fracPart}` };
};

const formatSignedMoney = (value: number, symbol = '$'): string => {
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  const abs = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${sign}${symbol}${abs}`;
};

interface PendingApproval {
  id: string;
  pair: string;
  agent: string;
  side: 'BUY' | 'SELL';
  lots: number;
  entry: number;
  sl: number | null;
  tp: number | null;
  risk: number;
}

const INITIAL_APPROVALS: PendingApproval[] = [
  {
    id: 'approval-eurusd-scalper-ai',
    pair: 'EURUSD',
    agent: 'Scalper AI',
    side: 'BUY',
    lots: 0.2,
    entry: 1.0842,
    sl: 1.0822,
    tp: 1.089,
    risk: 120,
  },
  {
    id: 'approval-xauusd-gold-agent',
    pair: 'XAUUSD',
    agent: 'Gold Agent',
    side: 'SELL',
    lots: 0.1,
    entry: 2348.5,
    sl: 2354.0,
    tp: 2336.0,
    risk: 85,
  },
];

const formatApprovalPrice = (value: number): string => {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const decimals = abs >= 100 ? 2 : 4;
  return value.toFixed(decimals);
};

const formatTimeLabel = (iso: string | null | undefined): string => {
  if (!iso) return 'Today';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 'Today';
  const d = new Date(t);
  const now = new Date();
  const isToday =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hhmm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  return isToday ? `Today, ${hhmm}` : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${hhmm}`;
};

export const AgentHome: React.FC<AgentHomeProps> = ({
  portfolio,
  userProfile,
  trades = [],
  onOpenDrawer,
  onOpenPortfolioSheet,
  onCreateApiKey,
  onManageKeys,
  onLinkAccount,
  onLinkPortfolioAccount,
  onOpenLocks,
  onOpenHistory,
}) => {
  const { addToast } = useToast();
  const addToastRef = useRef(addToast);
  addToastRef.current = addToast;
  const currencySymbol = userProfile?.currencySymbol || '$';

  // --- Freeze state (persisted in Supabase public.portfolios + local cache) -
  const [isFrozen, setIsFrozen] = useState<boolean>(() => {
    if (typeof portfolio.isFrozen === 'boolean') return portfolio.isFrozen;
    return readLocalFreeze(portfolio.id).frozen;
  });
  const [frozenAt, setFrozenAt] = useState<string | null>(() => {
    if (portfolio.frozenAt) return portfolio.frozenAt;
    return readLocalFreeze(portfolio.id).at;
  });
  const [freezeBusy, setFreezeBusy] = useState(false);
  const freezeBtnRef = useRef<HTMLSpanElement | null>(null);
  const [wave, setWave] = useState<{
    id: number;
    x: number;
    y: number;
    radius: number;
    toFrozen: boolean;
    active: boolean;
  } | null>(null);
  const waveTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  useEffect(
    () => () => {
      for (const t of waveTimersRef.current) clearTimeout(t);
    },
    [],
  );

  // Sync freeze state from Supabase when portfolio mounts / changes
  useEffect(() => {
    let alive = true;
    const local = readLocalFreeze(portfolio.id);
    setIsFrozen(typeof portfolio.isFrozen === 'boolean' ? portfolio.isFrozen : local.frozen);
    setFrozenAt(portfolio.frozenAt ?? local.at);
    void supabase
      .from('portfolios')
      .select('is_frozen, frozen_at')
      .eq('id', portfolio.id)
      .maybeSingle()
      .then(({ data }) => {
        if (!alive || !data) return;
        const frozen = (data as any).is_frozen === true;
        const at = (data as any).frozen_at ?? null;
        setIsFrozen(frozen);
        setFrozenAt(at);
        writeLocalFreeze(portfolio.id, frozen, at);
      });
    return () => {
      alive = false;
    };
  }, [portfolio.id, portfolio.isFrozen, portfolio.frozenAt]);

  const toggleFreeze = useCallback(async () => {
    if (freezeBusy) return;
    const nextFrozen = !isFrozen;
    const nextAt = nextFrozen ? new Date().toISOString() : null;
    try { haptic.medium(); } catch { /* ignore */ }

    // Launch Radial Color Wave from the exact center of the Freeze/Resume button
    for (const t of waveTimersRef.current) clearTimeout(t);
    waveTimersRef.current = [];
    const rect = freezeBtnRef.current?.getBoundingClientRect();
    const x = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
    const y = rect ? rect.top + rect.height / 2 : window.innerHeight * 0.45;
    const maxDist = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y),
    );
    const waveDuration = nextFrozen ? 1250 : 1600;
    const waveId = Date.now();
    setWave({ id: waveId, x, y, radius: maxDist, toFrozen: nextFrozen, active: false });
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setWave((prev) => (prev && prev.id === waveId ? { ...prev, active: true } : prev));
      });
    });

    // Flip the underlying UI state as the wave sweeps across the hero
    const flipTimer = setTimeout(() => {
      setIsFrozen(nextFrozen);
      setFrozenAt(nextAt);
      writeLocalFreeze(portfolio.id, nextFrozen, nextAt);
    }, Math.round(waveDuration * 0.32));
    const clearTimer = setTimeout(() => {
      setWave((prev) => (prev && prev.id === waveId ? null : prev));
    }, waveDuration + 220);
    waveTimersRef.current.push(flipTimer, clearTimer);

    setFreezeBusy(true);
    try {
      const { error } = await supabase
        .from('portfolios')
        .update({ is_frozen: nextFrozen, frozen_at: nextAt })
        .eq('id', portfolio.id);
      if (error) throw error;
      addToastRef.current({
        type: nextFrozen ? 'info' : 'success',
        title: nextFrozen ? 'Agents frozen' : 'Agents resumed',
        message: nextFrozen
          ? 'API & MCP access is paused. AI cannot read or edit anything.'
          : 'API & MCP access is back online.',
        duration: 3500,
      });
    } catch (err: any) {
      // Revert on failure
      setIsFrozen(!nextFrozen);
      setFrozenAt(nextFrozen ? null : frozenAt);
      writeLocalFreeze(portfolio.id, !nextFrozen, nextFrozen ? null : frozenAt);
      addToastRef.current({
        type: 'error',
        title: 'Could not update freeze state',
        message: err?.message || 'Please try again.',
        duration: 4000,
      });
    } finally {
      setFreezeBusy(false);
    }
  }, [freezeBusy, isFrozen, frozenAt, portfolio.id]);

  // --- API keys bound to this portfolio -----------------------------------
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [keysLoading, setKeysLoading] = useState(true);
  const keysSeq = useRef(0);

  const loadKeys = useCallback(async () => {
    const seq = ++keysSeq.current;
    setKeysLoading(true);
    try {
      const list = await listApiKeys();
      if (seq !== keysSeq.current) return;
      setKeys(list);
    } catch {
      /* ignore */
    } finally {
      if (seq === keysSeq.current) setKeysLoading(false);
    }
  }, []);

  const activeKeys = useMemo(
    () => activeBoundKeysForPortfolio(keys, portfolio.id),
    [keys, portfolio.id],
  );
  const primaryKey = activeKeys[0] ?? null;

  // --- Activity feed ------------------------------------------------------
  const [activity, setActivity] = useState<AgentActivityItem[]>([]);
  const [activityLoading, setActivityLoading] = useState(true);
  const activitySeq = useRef(0);

  const loadActivity = useCallback(async () => {
    const seq = ++activitySeq.current;
    setActivityLoading(true);
    try {
      const result = await collectAgentActivity(portfolio.id, { before: null, target: 10 });
      if (seq !== activitySeq.current) return;
      setActivity(result.items);
    } catch {
      if (seq !== activitySeq.current) return;
      setActivity([]);
    } finally {
      if (seq === activitySeq.current) setActivityLoading(false);
    }
  }, [portfolio.id]);

  // --- Trading locks (for pending approvals badge) ------------------------
  const [locks, setLocks] = useState<PortfolioLocks>(() => readPortfolioLocks(portfolio.id));
  const lockSeq = useRef(0);
  const refreshLocks = useCallback(async () => {
    const seq = ++lockSeq.current;
    setLocks(readPortfolioLocks(portfolio.id));
    const effective = await loadAndSyncPortfolioLocks(portfolio.id, {
      isStale: () => seq !== lockSeq.current,
    });
    if (seq === lockSeq.current) setLocks(effective);
  }, [portfolio.id]);

  useEffect(() => {
    void loadKeys();
    void loadActivity();
    void refreshLocks();
    const unsubscribe = subscribeAgentKeysChanged(() => {
      void loadKeys();
      void loadActivity();
    });
    return () => {
      unsubscribe();
      lockSeq.current += 1;
    };
  }, [portfolio.id, loadKeys, loadActivity, refreshLocks]);

  // --- Live broker balance / floating PnL ---------------------------------
  const linkedAccountId = useMemo(() => {
    const match = portfolio.accounts?.find(
      (a) =>
        String(a.provider || '').toLowerCase() === 'ctrader' &&
        a.externalAccountId !== undefined &&
        a.externalAccountId !== null &&
        String(a.externalAccountId) !== '',
    );
    return match ? String(match.externalAccountId) : null;
  }, [portfolio.accounts]);
  const { symbols, isDemo } = useCtraderSymbols(linkedAccountId);
  const liveBalance = useCtraderLiveBalance(linkedAccountId);
  const { positions } = useCtraderOpenPositions(linkedAccountId, isDemo);

  // Repair agent portfolios created by the older onboarding flow, which
  // completed cTrader OAuth without persisting the account link. Only runs
  // when the portfolio has no linked account and a live cTrader session exists.
  const autoLinkTriedRef = useRef(false);
  const portfolioId = portfolio.id;
  useEffect(() => {
    autoLinkTriedRef.current = false;
  }, [portfolioId]);
  useEffect(() => {
    if (linkedAccountId || !onLinkPortfolioAccount || autoLinkTriedRef.current) return;
    autoLinkTriedRef.current = true;
    let alive = true;
    (async () => {
      try {
        const svc = await import('../../services/ctraderService');
        if (svc.hasLoggedOut?.() || !svc.hasActiveSession?.()) return;
        const accs = await svc.getAccounts().catch(() => []);
        const list = Array.isArray(accs) ? accs : [];
        if (!alive || !list.length) return;
        const selected = svc.getSelectedAccountId?.();
        const chosen =
          (selected != null ? list.find((a: any) => Number(a.ctidTraderAccountId) === Number(selected)) : null) ||
          list[0];
        const id = chosen?.ctidTraderAccountId;
        if (id === undefined || id === null) return;
        await onLinkPortfolioAccount(portfolioId, { provider: 'ctrader', externalAccountId: String(id) });
      } catch {
        /* collision with another portfolio or offline — leave unlinked */
      }
    })();
    return () => {
      alive = false;
    };
  }, [linkedAccountId, onLinkPortfolioAccount, portfolioId]);

  const heldIds = useMemo(() => {
    const unique = new Set<number>();
    for (const pos of positions) {
      const n = Number(pos.symbolId);
      if (Number.isFinite(n)) unique.add(n);
    }
    return [...unique].sort((a, b) => a - b);
  }, [positions]);
  const spots = useCtraderSpots(linkedAccountId, isDemo, heldIds);
  const floatingPnl = useMemo(() => {
    let total = 0;
    for (const pos of positions) {
      const tick = spots[String(pos.symbolId)];
      const res = calculateLivePositionProfit(
        pos,
        tick?.bid,
        tick?.ask,
        digitsFor(Number(pos.symbolId), symbols as Array<{ symbolId: number | string; digits?: number }>),
      );
      total += res.floating;
    }
    return total;
  }, [positions, spots, symbols]);

  // Portfolio realized PnL + floating PnL
  const portfolioTrades = useMemo(
    () =>
      trades
        .filter((t) => !t.portfolioId || t.portfolioId === portfolio.id)
        .sort((a, b) => {
          const ta = Date.parse(a.closeTime || a.openTime || a.date || '') || 0;
          const tb = Date.parse(b.closeTime || b.openTime || b.date || '') || 0;
          return tb - ta;
        }),
    [trades, portfolio.id],
  );
  const realizedPnl = useMemo(
    () => portfolioTrades.reduce((sum, t) => sum + (Number(t.pnl) || 0), 0),
    [portfolioTrades],
  );
  const liveAccountBalance =
    typeof liveBalance.balance === 'number' && Number.isFinite(liveBalance.balance)
      ? liveBalance.balance
      : null;
  // Connected cTrader account: the hero $ always shows the live broker balance
  // (cached snapshot while offline). Unlinked agent portfolios fall back to
  // journal PnL / starting balance.
  const heroAmount =
    liveAccountBalance !== null
      ? liveAccountBalance
      : linkedAccountId
        ? 0
        : portfolioTrades.length > 0 || positions.length > 0
          ? realizedPnl + floatingPnl
          : typeof portfolio.startingBalance === 'number' && Number.isFinite(portfolio.startingBalance)
            ? portfolio.startingBalance
            : 0;
  const heroParts = formatHeroParts(heroAmount, currencySymbol);

  const activeLockCount = useMemo(
    () => LOCK_RULE_KEYS.filter((rule) => isRuleActive(locks[rule])).length,
    [locks],
  );

  // Pending agent trade approvals (bottom drawer)
  const [approvals, setApprovals] = useState<PendingApproval[]>(INITIAL_APPROVALS);
  const [approvalsOpen, setApprovalsOpen] = useState(false);

  const resolveApproval = useCallback(
    (id: string, decision: 'approve' | 'reject') => {
      const target = approvals.find((a) => a.id === id);
      setApprovals((prev) => prev.filter((a) => a.id !== id));
      if (target) {
        addToastRef.current({
          type: decision === 'approve' ? 'success' : 'info',
          title: decision === 'approve' ? 'Approved' : 'Rejected',
          message: `${target.pair} · ${target.side} ${target.lots.toFixed(2)}`,
          duration: 2500,
        });
      }
    },
    [approvals],
  );

  const [moreOpen, setMoreOpen] = useState(false);
  const [copiedGuide, setCopiedGuide] = useState(false);

  const handleCopyGuide = useCallback(async () => {
    try {
      const text = buildAgentGuide({ portfolioId: portfolio.id, portfolioName: portfolio.name });
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedGuide(true);
      setTimeout(() => setCopiedGuide(false), 2000);
      addToastRef.current({ type: 'success', title: 'Agent instructions copied', duration: 2500 });
    } catch (err: any) {
      addToastRef.current({ type: 'error', title: 'Copy failed', message: err?.message, duration: 3500 });
    }
  }, [portfolio.id, portfolio.name]);

  const handleRefresh = useCallback(() => {
    try { haptic.selection(); } catch { /* ignore */ }
    void loadKeys();
    void loadActivity();
    void refreshLocks();
  }, [loadKeys, loadActivity, refreshLocks]);

  const visibleTrades = useMemo(() => portfolioTrades.slice(0, isFrozen ? 1 : 2), [portfolioTrades, isFrozen]);

  const heroGradient = isFrozen
    ? 'linear-gradient(180deg, #1E88B8 0%, #0F4E6E 42%, #041A26 78%, #000000 100%)'
    : 'linear-gradient(180deg, #F04B00 0%, #B82E00 42%, #290900 78%, #000000 100%)';

  const accentText = isFrozen ? 'text-[#38BDF8]' : 'text-[#FF4F01]';
  const accentDot = isFrozen ? 'bg-[#38BDF8]' : 'bg-[#FF4F01]';

  const statusLine = isFrozen
    ? `${portfolio.name || 'All agents'} · Frozen`
    : activeKeys.length > 0
      ? `${portfolio.name || 'All agents'} · ${activeKeys.length} running`
      : `${portfolio.name || 'All agents'} · Ready`;
  const PortfolioIcon = portfolioSourceIcon(portfolio.source);

  return (
    <div className="min-h-full bg-[#000000] text-white pb-28 overflow-x-hidden">
      {/* Full-bleed gradient hero matching Image 1 (orange) & Image 2 (blue frozen) */}
      <div className="relative w-full pt-2 pb-4" style={{ background: heroGradient }}>
        {/* Overlaid top header bar */}
        <div className="relative flex items-center justify-center px-4 h-12">
          <button
            type="button"
            onClick={() => {
              try { haptic.light(); } catch {}
              onOpenDrawer?.();
            }}
            aria-label="Open menu"
            className="absolute left-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full flex items-center justify-center text-white/95 active:scale-95 transition-transform"
          >
            <Menu size={22} strokeWidth={2.1} />
          </button>

          <button
            type="button"
            onClick={() => {
              try { haptic.selection(); } catch {}
              onOpenPortfolioSheet?.();
            }}
            className="flex items-center justify-center gap-1.5 px-2.5 py-1 max-w-[56%] rounded-full active:bg-white/10 transition-colors"
          >
            <PortfolioIcon size={16} className="text-white/85 shrink-0" strokeWidth={2.2} />
            <span className="text-[17px] font-bold tracking-tight leading-[1.3] text-white truncate">
              {portfolio.name || 'Agent'}
            </span>
            <ChevronDown size={16} className="text-white/85 shrink-0" strokeWidth={2.4} />
          </button>

          <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                try { haptic.selection(); } catch {}
                onOpenLocks?.();
              }}
              aria-label="Trading locks"
              className="w-9 h-9 rounded-full flex items-center justify-center text-white active:scale-95 transition-transform"
            >
              <BarChart2 size={17} strokeWidth={2.2} />
            </button>
            <button
              type="button"
              onClick={() => {
                try { haptic.selection(); } catch {}
                onManageKeys?.();
              }}
              aria-label="Manage API keys"
              className="w-9 h-9 rounded-full flex items-center justify-center text-white active:scale-95 transition-transform"
            >
              <KeyRound size={16} strokeWidth={2.2} />
            </button>
          </div>
        </div>

        {/* Center hero figure */}
        <div className="pt-10 pb-8 px-4 flex flex-col items-center text-center">
          <p className="text-[13.5px] font-medium text-white/75 tracking-tight leading-relaxed">
            {statusLine}
          </p>
          <div className="mt-1.5 flex items-baseline justify-center tabular-nums font-extrabold tracking-tight text-white drop-shadow-sm">
            <span className="text-[48px] leading-none">{heroParts.sign}{heroParts.whole}</span>
            <span className="text-[28px] leading-none text-white/90">{heroParts.frac}</span>
          </div>

          <button
            type="button"
            onClick={() => {
              try { haptic.selection(); } catch {}
              onManageKeys?.();
            }}
            className={`mt-5 px-5 h-9 rounded-full text-[14px] font-semibold border backdrop-blur-md active:scale-95 transition-all ${
              isFrozen
                ? 'bg-[#1E88B8]/30 border-[#38BDF8]/40 text-white'
                : 'bg-[#F04B00]/35 border-white/25 text-white'
            }`}
          >
            Agents
          </button>

          {/* 3 pager dots */}
          <div className="mt-10 flex items-center gap-1.5">
            <span className={`w-1.5 h-1.5 rounded-full ${isFrozen ? 'bg-[#38BDF8]' : 'bg-[#FF4F01]'}`} />
            <span className="w-1.5 h-1.5 rounded-full bg-white/30" />
            <span className="w-1.5 h-1.5 rounded-full bg-white/30" />
          </div>
        </div>
      </div>

      {/* 4 Circular Quick Actions */}
      <div className="px-5 pt-2 pb-5 grid grid-cols-4 gap-2 text-center">
        <button
          type="button"
          onClick={() => {
            try { haptic.selection(); } catch {}
            onCreateApiKey?.();
          }}
          className="flex flex-col items-center gap-2 active:scale-95 transition-transform"
        >
          <span className="w-[54px] h-[54px] rounded-full bg-[#1C1C1E] border border-white/[0.06] flex items-center justify-center text-white">
            <Plus size={22} strokeWidth={2} />
          </span>
          <span className="text-[12px] font-medium text-white/90 leading-tight">New Agent</span>
        </button>

        <button
          type="button"
          disabled={freezeBusy}
          onClick={() => void toggleFreeze()}
          aria-pressed={isFrozen}
          className="flex flex-col items-center gap-2 active:scale-95 transition-transform disabled:opacity-60"
        >
          <span
            ref={freezeBtnRef}
            className={`w-[54px] h-[54px] rounded-full flex items-center justify-center border-2 transition-all ${
              isFrozen
                ? 'bg-[#3B1506] border-[#FF4F01] text-[#FF4F01] shadow-[0_0_20px_rgba(255,79,1,0.35)]'
                : 'bg-[#082436] border-[#2CA7E0] text-[#38BDF8] shadow-[0_0_20px_rgba(56,189,248,0.3)]'
            }`}
          >
            {isFrozen ? (
              <Flame size={23} fill="currentColor" strokeWidth={1.5} />
            ) : (
              <Snowflake size={23} strokeWidth={2} />
            )}
          </span>
          <span className="text-[12px] font-medium text-white/90 leading-tight">
            {isFrozen ? 'Resume' : 'Freeze'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            try { haptic.selection(); } catch {}
            setApprovalsOpen(true);
          }}
          className="flex flex-col items-center gap-2 active:scale-95 transition-transform"
        >
          <span className="w-[54px] h-[54px] rounded-full bg-[#1C1C1E] border border-white/[0.06] flex items-center justify-center text-white">
            <Inbox size={20} strokeWidth={2} />
          </span>
          <span className="text-[12px] font-medium text-white/90 leading-tight">Approvals</span>
        </button>

        <button
          type="button"
          onClick={() => {
            try { haptic.selection(); } catch {}
            setMoreOpen(true);
          }}
          className="flex flex-col items-center gap-2 active:scale-95 transition-transform"
        >
          <span className="w-[54px] h-[54px] rounded-full bg-[#1C1C1E] border border-white/[0.06] flex items-center justify-center text-white">
            <MoreHorizontal size={22} strokeWidth={2.2} />
          </span>
          <span className="text-[12px] font-medium text-white/90 leading-tight">More</span>
        </button>
      </div>

      {/* Activity / Trades card */}
      <div className="px-4">
        <div className="rounded-[22px] bg-[#141414] border border-white/[0.06] overflow-hidden">
          {isFrozen && (
            <div className="flex items-center gap-3 px-4 py-3.5 border-b border-white/[0.06]">
              <span className="w-11 h-11 rounded-full bg-[#0C2D42] border border-[#38BDF8]/30 text-[#38BDF8] flex items-center justify-center shrink-0">
                <Snowflake size={20} strokeWidth={2} />
              </span>
              <div className="flex-1 min-w-0">
                <p className="text-[14.5px] font-semibold text-white truncate">
                  System · Agents frozen
                </p>
                <p className="text-[12px] text-zinc-400 mt-0.5 truncate">
                  {formatTimeLabel(frozenAt)} · Paused
                </p>
              </div>
              <div className="text-right shrink-0">
                <p className="text-[14px] font-semibold text-[#38BDF8]">Frozen</p>
                <p className="text-[11.5px] text-zinc-500 mt-0.5">0 active</p>
              </div>
            </div>
          )}

          {visibleTrades.length > 0 ? (
            visibleTrades.map((trade, idx) => {
              const pnl = Number(trade.pnl) || 0;
              const isWin = pnl > 0;
              const lots = Number(trade.lots ?? 0);
              return (
                <div
                  key={trade.id}
                  className={`flex items-center gap-3 px-4 py-3.5 ${
                    idx > 0 ? 'border-t border-white/[0.06]' : ''
                  }`}
                >
                  <CurrencyPairIcon pair={trade.pair} />
                  <div className="flex-1 min-w-0">
                    <p className="text-[14.5px] font-semibold text-white truncate">
                      {trade.pair}
                    </p>
                    <p className="text-[12px] text-zinc-400 mt-0.5 truncate">
                      {formatTimeLabel(trade.closeTime || trade.openTime || trade.date)} ·{' '}
                      {trade.result === 'Loss' ? 'SL Hit' : trade.exitPrice ? 'Filled' : 'Open'}
                    </p>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <p className={`text-[14.5px] font-semibold ${isWin ? accentText : 'text-zinc-200'}`}>
                      {formatSignedMoney(pnl, currencySymbol)}
                    </p>
                    <p className="text-[11.5px] text-zinc-500 mt-0.5">
                      {lots > 0 ? `${lots.toFixed(2)} lots` : '—'}
                    </p>
                  </div>
                </div>
              );
            })
          ) : !isFrozen ? (
            <div className="px-4 py-6 text-center">
              <div className="w-10 h-10 rounded-full bg-white/[0.05] text-zinc-400 flex items-center justify-center mx-auto mb-2">
                <Bot size={20} />
              </div>
              <p className="text-[13.5px] font-semibold text-white">No agent trades yet</p>
              <p className="text-[11.5px] text-zinc-500 mt-0.5">
                {primaryKey
                  ? 'Trades logged via API or MCP will appear here.'
                  : 'Tap New Agent to create an API key.'}
              </p>
            </div>
          ) : null}

          <button
            type="button"
            onClick={() => {
              try { haptic.selection(); } catch {}
              if (onOpenHistory) onOpenHistory();
              else onManageKeys?.();
            }}
            className={`w-full py-3.5 border-t border-white/[0.06] text-[13.5px] font-semibold ${accentText} active:bg-white/[0.03] transition-colors`}
          >
            See all
          </button>
        </div>

        {/* Pending approvals pill */}
        <button
          type="button"
          onClick={() => {
            try { haptic.selection(); } catch {}
            setApprovalsOpen(true);
          }}
          className="mt-3 w-full px-4 py-3.5 rounded-[20px] bg-[#141414] border border-white/[0.06] flex items-center justify-between active:scale-[0.99] transition-transform"
        >
          <span className="text-[13.5px] font-medium text-zinc-200 flex items-center gap-1">
            Pending approvals ({approvals.length})
            <ChevronRight size={15} className="text-zinc-500" />
          </span>
          <span
            className={`w-3 h-3 rounded-full ${accentDot} ${
              isFrozen
                ? 'shadow-[0_0_12px_rgba(56,189,248,0.85)]'
                : 'shadow-[0_0_12px_rgba(255,79,1,0.85)]'
            }`}
          />
        </button>
      </div>

      {/* Approvals bottom drawer */}
      {approvalsOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-[270]">
            <div
              className="absolute inset-0 bg-black/70 backdrop-blur-sm"
              onClick={() => setApprovalsOpen(false)}
            />
            <div className="absolute bottom-0 left-0 right-0 rounded-t-[20px] bg-black px-3.5 pt-1 pb-[calc(0.85rem+env(safe-area-inset-bottom))]">
              <div className="mx-auto my-1 h-[3px] w-8 rounded-full bg-zinc-700" />
              <div className="flex items-center gap-1.5 pt-0.5 pb-2.5">
                <h3 className="text-[17px] font-bold tracking-tight text-white">Approvals</h3>
                {approvals.length > 0 && (
                  <span className="w-[19px] h-[19px] rounded-full bg-[#FF4F01] text-white text-[10px] font-bold flex items-center justify-center">
                    {approvals.length}
                  </span>
                )}
              </div>
              {approvals.length === 0 ? (
                <p className="py-4 text-center text-[11.5px] text-zinc-500">No pending approvals</p>
              ) : (
                <div className="space-y-2.5 pb-0.5">
                  {approvals.map((approval) => (
                    <div key={approval.id}>
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[13.5px] font-semibold text-white truncate">
                          {approval.pair}
                        </p>
                        <p className="text-[11.5px] font-semibold text-[#FF5A1F] shrink-0">
                          {approval.side} · {approval.lots.toFixed(2)}
                        </p>
                      </div>
                      <p className="mt-0.5 text-[10px] text-zinc-400 truncate">
                        {formatApprovalPrice(approval.entry)} · SL{' '}
                        {approval.sl === null ? '—' : formatApprovalPrice(approval.sl)} · TP{' '}
                        {approval.tp === null ? '—' : formatApprovalPrice(approval.tp)} · Risk{' '}
                        {currencySymbol}
                        {approval.risk}
                      </p>
                      <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            try { haptic.selection(); } catch {}
                            resolveApproval(approval.id, 'reject');
                          }}
                          className="h-[32px] rounded-[9px] bg-[#2C2C2E] text-white text-[11.5px] font-semibold active:scale-[0.98] transition-transform"
                        >
                          Reject
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            try { haptic.selection(); } catch {}
                            resolveApproval(approval.id, 'approve');
                          }}
                          className="h-[32px] rounded-[9px] bg-[#FF4F01] text-white text-[11.5px] font-semibold active:scale-[0.98] transition-transform"
                        >
                          Approve
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}

      {/* More actions bottom sheet */}
      {moreOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-[270]">
            <div
              className="absolute inset-0 bg-black/70 backdrop-blur-sm"
              onClick={() => setMoreOpen(false)}
            />
            <div className="absolute bottom-0 left-0 right-0 rounded-t-[24px] bg-[#0F0F0F] border-t border-white/10 px-4 pt-2 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
              <div className="mx-auto my-2 h-1 w-10 rounded-full bg-zinc-700" />
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-[15px] font-bold text-white">Agent actions</h3>
                <button
                  type="button"
                  onClick={() => setMoreOpen(false)}
                  aria-label="Close"
                  className="p-1 text-zinc-400"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="space-y-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    void handleCopyGuide();
                  }}
                  className="w-full px-3.5 py-3 rounded-xl bg-white/[0.04] flex items-center gap-3 text-left text-[13.5px] font-semibold text-white active:bg-white/[0.08]"
                >
                  {copiedGuide ? <Check size={17} className="text-emerald-400" /> : <Copy size={17} className="text-[#FF4F01]" />}
                  Copy agent instructions
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onManageKeys?.();
                  }}
                  className="w-full px-3.5 py-3 rounded-xl bg-white/[0.04] flex items-center gap-3 text-left text-[13.5px] font-semibold text-white active:bg-white/[0.08]"
                >
                  <KeyRound size={17} className="text-zinc-300" />
                  Manage API keys ({activeKeys.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onLinkAccount?.();
                  }}
                  className="w-full px-3.5 py-3 rounded-xl bg-white/[0.04] flex items-center gap-3 text-left text-[13.5px] font-semibold text-white active:bg-white/[0.08]"
                >
                  <Link2 size={17} className="text-zinc-300" />
                  {linkedAccountId ? `cTrader · ${linkedAccountId}` : 'Link cTrader account'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onOpenLocks?.();
                  }}
                  className="w-full px-3.5 py-3 rounded-xl bg-white/[0.04] flex items-center gap-3 text-left text-[13.5px] font-semibold text-white active:bg-white/[0.08]"
                >
                  <Lock size={17} className="text-zinc-300" />
                  Trading locks ({activeLockCount} active)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    handleRefresh();
                  }}
                  className="w-full px-3.5 py-3 rounded-xl bg-white/[0.04] flex items-center gap-3 text-left text-[13.5px] font-semibold text-white active:bg-white/[0.08]"
                >
                  <RefreshCw size={17} className={keysLoading || activityLoading ? 'animate-spin text-[#FF4F01]' : 'text-zinc-300'} />
                  Refresh status &amp; activity
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
      {/* Radial Color Wave overlay (Freeze: arctic blue ~1.25s, Resume: warm orange ~1.6s) */}
      {wave &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            key={wave.id}
            aria-hidden="true"
            className="fixed inset-0 z-[9999] pointer-events-none overflow-hidden"
          >
            <div
              style={{
                position: 'fixed',
                left: wave.x - wave.radius,
                top: wave.y - wave.radius,
                width: wave.radius * 2,
                height: wave.radius * 2,
                borderRadius: '50%',
                background: wave.toFrozen
                  ? 'radial-gradient(circle, rgba(56,189,248,0.88) 0%, rgba(30,136,184,0.72) 48%, rgba(15,78,110,0.45) 72%, rgba(4,26,38,0) 100%)'
                  : 'radial-gradient(circle, rgba(255,107,38,0.9) 0%, rgba(240,75,0,0.75) 48%, rgba(184,46,0,0.45) 72%, rgba(41,9,0,0) 100%)',
                transform: wave.active ? 'scale(1.15)' : 'scale(0.02)',
                opacity: wave.active ? 0 : 1,
                transitionProperty: 'transform, opacity',
                transitionDuration: wave.toFrozen ? '1250ms, 1500ms' : '1600ms, 1900ms',
                transitionTimingFunction: wave.toFrozen
                  ? 'cubic-bezier(0.22, 1, 0.36, 1), ease-out'
                  : 'cubic-bezier(0.16, 1, 0.3, 1), ease-out',
                willChange: 'transform, opacity',
              }}
            />
          </div>,
          document.body,
        )}
    </div>
  );
};
