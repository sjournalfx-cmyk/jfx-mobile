import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Lock, OctagonX, Search, X } from 'lucide-react';
import ConfirmationModal from '../ConfirmationModal';
import { WidgetHelpDrawer } from '../ui/WidgetHelpDrawer';
import { useCtraderSymbols } from '../../hooks/useCtraderSymbols';
import { useToast } from '../ui/Toast';
import { haptic } from '../../lib/haptics';
import type { Portfolio } from '../../types';
import {
  blankPortfolioLocks,
  cancelPendingChange,
  cancelUnlockRequest,
  countOpensToday,
  dayKeyInTz,
  editLotGuard,
  editMaxTrades,
  editPairWhitelist,
  formatUnlockCountdown,
  isRuleActive,
  pairCountLabel,
  readLockStats,
  readPortfolioLocks,
  requestUnlock,
  unlockMsRemaining,
  writePortfolioLocks,
  type PortfolioLocks,
} from '../../lib/tradingLocks';
import {
  formatExtendedValue,
  isExtendedLoosen,
  LOCK_CATALOG,
  LOCK_PRESETS,
  LOCK_SECTIONS,
  type ExtendedLockState,
  type LockDefinition,
  type LockPresetId,
} from '../../lib/tradingLocksCatalog';
import {
  ensureTradingNotificationPermission,
  notifyElapsedLockChanges,
  syncNativeLockChangeNotifications,
} from '../../lib/tradingNotifications';

interface TradingLocksProps {
  portfolios: Portfolio[];
  activePortfolioId?: string | null;
  resolveCtraderAccountId: (portfolioId: string) => string | null;
  timezone?: string;
  onGoConnect?: () => void;
  helpSignal?: number;
  onHelpHandled?: () => void;
}

const eligiblePortfolios = (portfolios: Portfolio[]): Portfolio[] =>
  (portfolios || []).filter((p) => {
    const src = p.source || 'manual';
    return (src === 'ctrader' || src === 'agent') && !p.isArchived;
  });

const Toggle: React.FC<{
  on: boolean;
  cooling?: boolean;
  onFlip: () => void;
  label: string;
  disabled?: boolean;
}> = ({ on, cooling = false, onFlip, label, disabled = false }) => (
  <button
    type="button"
    onClick={(e) => {
      e.stopPropagation();
      if (disabled) return;
      try {
        haptic.selection();
      } catch {}
      onFlip();
    }}
    role="switch"
    aria-checked={on}
    aria-disabled={disabled}
    aria-label={label}
    disabled={disabled}
    style={{
      width: 48,
      height: 28,
      minWidth: 48,
      minHeight: 0,
      borderRadius: 9999,
      position: 'relative',
      flexShrink: 0,
      backgroundColor: cooling ? '#f59e0b' : on ? '#FF4F01' : '#3f3f46',
      border: 'none',
      cursor: disabled ? 'not-allowed' : 'pointer',
      opacity: disabled ? 0.45 : 1,
      padding: 0,
    }}
  >
    <div
      style={{
        position: 'absolute',
        top: 4,
        left: cooling ? 14 : on ? 24 : 4,
        width: 20,
        height: 20,
        borderRadius: '50%',
        backgroundColor: '#ffffff',
        transition: 'left 0.2s ease',
        boxShadow: '0 1px 3px rgba(0,0,0,0.4)',
      }}
    />
  </button>
);

const CountdownLine: React.FC<{ requestedAt: string | null | undefined; label: string; onCancel: () => void }> = ({
  requestedAt,
  label,
  onCancel,
}) => {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!requestedAt || unlockMsRemaining(requestedAt) <= 0) return;
    const id = window.setInterval(() => tick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, [requestedAt]);
  if (!requestedAt || unlockMsRemaining(requestedAt) <= 0) return null;
  return (
    <div className="mt-2 flex items-center justify-between gap-2 px-0.5">
      <p className="text-[11px] font-bold text-amber-300 tabular-nums">
        {label} {formatUnlockCountdown(requestedAt)}
      </p>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onCancel();
        }}
        className="text-[11px] font-black text-amber-200 underline active:scale-95"
      >
        Cancel
      </button>
    </div>
  );
};

const TradingLocksHeader: React.FC = () => (
  <div className="flex items-center gap-2 mb-2 px-1">
    <Lock size={14} className="text-[#FF4F01]" />
    <h2 className="text-[13px] font-black uppercase tracking-widest text-white">Trading Locks</h2>
  </div>
);

/**
 * Per-portfolio trading locks using the classic flat card design,
 * keeping all 29 locks, presets, kill switch, 24h cooling countdowns,
 * and bottom-sheet editors.
 */
export const TradingLocks: React.FC<TradingLocksProps> = ({
  portfolios,
  activePortfolioId,
  resolveCtraderAccountId,
  timezone,
  onGoConnect,
  helpSignal = 0,
  onHelpHandled,
}) => {
  const [helpOpen, setHelpOpen] = useState(false);
  useEffect(() => {
    if (helpSignal > 0) {
      setHelpOpen(true);
      onHelpHandled?.();
    }
  }, [helpSignal, onHelpHandled]);

  const options = useMemo(() => eligiblePortfolios(portfolios), [portfolios]);
  const [selectedPid, setSelectedPid] = useState<string | null>(
    activePortfolioId && options.some((p) => p.id === activePortfolioId)
      ? activePortfolioId
      : options[0]?.id ?? null
  );
  useEffect(() => {
    if (options.length === 0) {
      if (selectedPid) setSelectedPid(null);
      return;
    }
    if (!selectedPid || !options.some((p) => p.id === selectedPid)) {
      setSelectedPid(
        activePortfolioId && options.some((p) => p.id === activePortfolioId)
          ? activePortfolioId
          : options[0]?.id ?? null
      );
    }
  }, [activePortfolioId, options, selectedPid]);

  const selectedPortfolio = useMemo(
    () => options.find((p) => p.id === selectedPid) || null,
    [options, selectedPid]
  );
  const isAgentPortfolio = selectedPortfolio?.source === 'agent';

  const [locks, setLocks] = useState<PortfolioLocks>(() => readPortfolioLocks(selectedPid));
  const { addToast } = useToast();
  const [syncFailed, setSyncFailed] = useState(false);
  const syncSeq = useRef(0);
  const persistSeq = useRef(0);

  const [editingLockId, setEditingLockId] = useState<string | null>(null);
  const [killConfirmOpen, setKillConfirmOpen] = useState(false);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  const [symbolQuery, setSymbolQuery] = useState('');
  const [draftVal, setDraftVal] = useState<any>(null);
  const [draftMinLots, setDraftMinLots] = useState('');
  const [draftMaxLots, setDraftMaxLots] = useState('');

  const saveToCloud = useCallback(async (pid: string, next: PortfolioLocks) => {
    const seq = ++syncSeq.current;
    try {
      const m = await import('../../services/dataService');
      const serverTs = await m.dataService.savePortfolioLocks(pid, next);
      if (seq === syncSeq.current) {
        setSyncFailed(false);
        if (serverTs) writePortfolioLocks(pid, next, serverTs);
      }
    } catch {
      if (seq === syncSeq.current) setSyncFailed(true);
    }
  }, []);

  const persist = useCallback(
    (next: PortfolioLocks) => {
      if (!selectedPid) return;
      persistSeq.current += 1;
      const stamped = { ...next, updatedAt: new Date().toISOString() };
      setLocks(stamped);
      writePortfolioLocks(selectedPid, stamped);
      const anyActive =
        isRuleActive(stamped.pairWhitelist) ||
        isRuleActive(stamped.maxTrades) ||
        isRuleActive(stamped.lotGuard) ||
        Object.values(stamped.extended || {}).some((e) => e && isRuleActive(e));
      if (anyActive) {
        void ensureTradingNotificationPermission().then(() =>
          syncNativeLockChangeNotifications(selectedPid, stamped)
        );
      } else {
        syncNativeLockChangeNotifications(selectedPid, stamped);
      }
      void saveToCloud(selectedPid, stamped);
    },
    [selectedPid, saveToCloud]
  );

  useEffect(() => {
    let alive = true;
    setSyncFailed(false);
    if (!selectedPid) {
      setLocks(blankPortfolioLocks());
      return () => {
        alive = false;
      };
    }
    notifyElapsedLockChanges(selectedPid, addToast);
    const local = readPortfolioLocks(selectedPid);
    syncNativeLockChangeNotifications(selectedPid, local);
    setLocks(local);
    const loadSeq = persistSeq.current;
    void (async () => {
      const { loadAndSyncPortfolioLocks } = await import('../../lib/portfolioLocksSync');
      const effective = await loadAndSyncPortfolioLocks(selectedPid, {
        isStale: () => !alive || persistSeq.current !== loadSeq,
      });
      if (!alive || persistSeq.current !== loadSeq) return;
      syncNativeLockChangeNotifications(selectedPid, effective);
      setLocks(effective);
    })();
    return () => {
      alive = false;
    };
  }, [addToast, selectedPid]);

  const accountId = selectedPid ? resolveCtraderAccountId(selectedPid) : null;
  const { symbols, isLoading: symbolsLoading, isDemo } = useCtraderSymbols(accountId);

  const [fillsToday, setFillsToday] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    setFillsToday(null);
    if (!accountId) return;
    void countOpensToday(accountId, isDemo, timezone).then((n) => {
      if (!cancelled) setFillsToday(n);
    });
    return () => {
      cancelled = true;
    };
  }, [accountId, isDemo, timezone]);

  const [serverBlocks, setServerBlocks] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    setServerBlocks(null);
    if (!selectedPid) return;
    void import('../../services/dataService')
      .then((m) => m.dataService.countLockBlocksToday(selectedPid, timezone))
      .then((n) => {
        if (!cancelled) setServerBlocks(n);
      })
      .catch(() => {
        if (!cancelled) setServerBlocks(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedPid, timezone]);

  const todayStats = useMemo(
    () => (selectedPid ? readLockStats(selectedPid, dayKeyInTz(Date.now(), timezone)) : { blocks: 0, fills: 0 }),
    [selectedPid, timezone, locks]
  );
  const blocksToday = Math.max(todayStats.blocks, serverBlocks ?? 0);

  const visibleCatalog = useMemo(
    () => LOCK_CATALOG.filter((d) => isAgentPortfolio || !d.agentOnly),
    [isAgentPortfolio]
  );

  const isDefActive = useCallback(
    (def: LockDefinition): boolean => {
      if (def.id === 'pairWhitelist') return isRuleActive(locks.pairWhitelist);
      if (def.id === 'maxTrades') return isRuleActive(locks.maxTrades);
      if (def.id === 'lotGuard') return isRuleActive(locks.lotGuard);
      const ext = locks.extended?.[def.id];
      return Boolean(ext && isRuleActive(ext));
    },
    [locks]
  );

  const getDefCooling = useCallback(
    (def: LockDefinition): { unlockAt?: string | null; pendingAt?: string | null } => {
      if (def.id === 'pairWhitelist') {
        return {
          unlockAt: locks.pairWhitelist.unlockRequestedAt,
          pendingAt: locks.pairWhitelist.pendingChange?.requestedAt,
        };
      }
      if (def.id === 'maxTrades') {
        return {
          unlockAt: locks.maxTrades.unlockRequestedAt,
          pendingAt: locks.maxTrades.pendingChange?.requestedAt,
        };
      }
      if (def.id === 'lotGuard') {
        return {
          unlockAt: locks.lotGuard.unlockRequestedAt,
          pendingAt: locks.lotGuard.pendingChange?.requestedAt,
        };
      }
      const ext = locks.extended?.[def.id];
      return {
        unlockAt: ext?.unlockRequestedAt,
        pendingAt: ext?.pendingChange?.requestedAt,
      };
    },
    [locks]
  );

  const getDefSummary = useCallback(
    (def: LockDefinition): string => {
      if (def.id === 'pairWhitelist') {
        const ids = locks.pairWhitelist.symbolIds || [];
        return ids.length ? `${pairCountLabel(ids.length)} · others locked` : 'Trade any pair';
      }
      if (def.id === 'maxTrades') {
        const base = `${locks.maxTrades.maxPerDay} per day`;
        return fillsToday !== null ? `${base} · ${fillsToday} used` : base;
      }
      if (def.id === 'lotGuard') {
        const { minLots, maxLots } = locks.lotGuard;
        if (minLots !== undefined && maxLots !== undefined) return `${minLots}–${maxLots} lots`;
        if (maxLots !== undefined) return `Max ${maxLots} lots`;
        if (minLots !== undefined) return `Min ${minLots} lots`;
        return 'Any size';
      }
      const ext = locks.extended?.[def.id];
      const val = ext?.value ?? def.defaultValue;
      return formatExtendedValue(def, val);
    },
    [locks, fillsToday]
  );

  const applyPreset = (presetId: LockPresetId) => {
    try {
      haptic.selection();
    } catch {}
    const preset = LOCK_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    if (presetId === 'off') {
      const next: PortfolioLocks = {
        ...locks,
        preset: 'off',
        pairWhitelist: locks.pairWhitelist.enabled ? requestUnlock(locks.pairWhitelist) : locks.pairWhitelist,
        maxTrades: locks.maxTrades.enabled ? requestUnlock(locks.maxTrades) : locks.maxTrades,
        lotGuard: locks.lotGuard.enabled ? requestUnlock(locks.lotGuard) : locks.lotGuard,
        extended: Object.fromEntries(
          Object.entries(locks.extended || {}).map(([k, v]) => [
            k,
            v.enabled ? { ...v, unlockRequestedAt: v.unlockRequestedAt || new Date().toISOString() } : v,
          ])
        ),
      };
      persist(next);
      addToast({ type: 'info', title: 'Locks cooling down', message: 'Active locks turn off after 24h.' });
      return;
    }

    const nextExtended: Record<string, ExtendedLockState> = { ...(locks.extended || {}) };
    for (const [k, val] of Object.entries(preset.extended)) {
      nextExtended[k] = { enabled: true, value: val, unlockRequestedAt: null, pendingChange: null };
    }
    const next: PortfolioLocks = {
      ...locks,
      preset: presetId,
      maxTrades: preset.maxTrades
        ? { ...editMaxTrades(locks.maxTrades, preset.maxTrades), enabled: true, unlockRequestedAt: null }
        : locks.maxTrades,
      lotGuard: preset.maxLots
        ? { ...editLotGuard(locks.lotGuard, { maxLots: preset.maxLots }), enabled: true, unlockRequestedAt: null }
        : locks.lotGuard,
      extended: nextExtended,
    };
    persist(next);
    addToast({ type: 'success', title: `${preset.label} preset applied`, message: preset.description });
  };

  const toggleLock = (def: LockDefinition) => {
    const active = isDefActive(def);
    if (def.id === 'pairWhitelist') {
      const nextRule = active
        ? requestUnlock(locks.pairWhitelist)
        : { ...locks.pairWhitelist, enabled: true, unlockRequestedAt: null };
      persist({ ...locks, preset: 'custom', pairWhitelist: nextRule });
      return;
    }
    if (def.id === 'maxTrades') {
      const nextRule = active
        ? requestUnlock(locks.maxTrades)
        : { ...locks.maxTrades, enabled: true, unlockRequestedAt: null };
      persist({ ...locks, preset: 'custom', maxTrades: nextRule });
      return;
    }
    if (def.id === 'lotGuard') {
      const nextRule = active
        ? requestUnlock(locks.lotGuard)
        : { ...locks.lotGuard, enabled: true, unlockRequestedAt: null, maxLots: locks.lotGuard.maxLots ?? 1.0 };
      persist({ ...locks, preset: 'custom', lotGuard: nextRule });
      return;
    }
    const cur = locks.extended?.[def.id];
    const nextExt: ExtendedLockState = active
      ? {
          enabled: true,
          value: cur?.value ?? def.defaultValue,
          unlockRequestedAt: cur?.unlockRequestedAt || new Date().toISOString(),
          pendingChange: null,
        }
      : {
          enabled: true,
          value: cur?.value ?? def.defaultValue,
          unlockRequestedAt: null,
          pendingChange: null,
        };
    persist({
      ...locks,
      preset: 'custom',
      extended: { ...(locks.extended || {}), [def.id]: nextExt },
    });
  };

  const undoCooling = (def: LockDefinition, kind: 'unlock' | 'pending') => {
    if (def.id === 'pairWhitelist') {
      const nextRule = kind === 'unlock' ? cancelUnlockRequest(locks.pairWhitelist) : cancelPendingChange(locks.pairWhitelist);
      persist({ ...locks, pairWhitelist: nextRule });
      return;
    }
    if (def.id === 'maxTrades') {
      const nextRule = kind === 'unlock' ? cancelUnlockRequest(locks.maxTrades) : cancelPendingChange(locks.maxTrades);
      persist({ ...locks, maxTrades: nextRule });
      return;
    }
    if (def.id === 'lotGuard') {
      const nextRule = kind === 'unlock' ? cancelUnlockRequest(locks.lotGuard) : cancelPendingChange(locks.lotGuard);
      persist({ ...locks, lotGuard: nextRule });
      return;
    }
    const cur = locks.extended?.[def.id];
    if (!cur) return;
    const nextExt: ExtendedLockState =
      kind === 'unlock' ? { ...cur, unlockRequestedAt: null } : { ...cur, pendingChange: null };
    persist({ ...locks, extended: { ...(locks.extended || {}), [def.id]: nextExt } });
  };

  const openEditor = (def: LockDefinition) => {
    setEditingLockId(def.id);
    setSymbolQuery('');
    if (def.id === 'lotGuard') {
      setDraftMinLots(locks.lotGuard.minLots !== undefined ? String(locks.lotGuard.minLots) : '');
      setDraftMaxLots(locks.lotGuard.maxLots !== undefined ? String(locks.lotGuard.maxLots) : '');
      return;
    }
    if (def.id === 'maxTrades') {
      setDraftVal(locks.maxTrades.maxPerDay || 2);
      return;
    }
    if (def.id === 'pairWhitelist') {
      setDraftVal([...(locks.pairWhitelist.symbolIds || [])]);
      return;
    }
    setDraftVal(locks.extended?.[def.id]?.value ?? def.defaultValue);
  };

  const editingDef = useMemo(
    () => LOCK_CATALOG.find((d) => d.id === editingLockId) || null,
    [editingLockId]
  );

  const saveEditor = () => {
    if (!editingDef) return;
    if (editingDef.id === 'maxTrades') {
      const num = Math.max(1, Math.min(50, Math.floor(Number(draftVal) || 1)));
      const nextRule = editMaxTrades(locks.maxTrades, num);
      persist({ ...locks, preset: 'custom', maxTrades: { ...nextRule, enabled: true, unlockRequestedAt: null } });
      setEditingLockId(null);
      return;
    }
    if (editingDef.id === 'lotGuard') {
      const min = draftMinLots.trim() === '' ? null : Number(draftMinLots);
      const max = draftMaxLots.trim() === '' ? null : Number(draftMaxLots);
      const nextRule = editLotGuard(locks.lotGuard, { minLots: min, maxLots: max });
      persist({ ...locks, preset: 'custom', lotGuard: { ...nextRule, enabled: true, unlockRequestedAt: null } });
      setEditingLockId(null);
      return;
    }
    if (editingDef.id === 'pairWhitelist') {
      const ids: number[] = Array.isArray(draftVal) ? draftVal : [];
      const names: Record<number, string> = {};
      for (const s of symbols) {
        if (ids.includes(s.symbolId)) names[s.symbolId] = s.symbolName;
      }
      const nextRule = editPairWhitelist(locks.pairWhitelist, ids, names);
      persist({ ...locks, preset: 'custom', pairWhitelist: { ...nextRule, enabled: true, unlockRequestedAt: null } });
      setEditingLockId(null);
      return;
    }
    const cur = locks.extended?.[editingDef.id];
    const wasActive = Boolean(cur && isRuleActive(cur));
    if (wasActive && isExtendedLoosen(editingDef, cur?.value ?? editingDef.defaultValue, draftVal)) {
      persist({
        ...locks,
        preset: 'custom',
        extended: {
          ...(locks.extended || {}),
          [editingDef.id]: {
            enabled: true,
            value: cur?.value ?? editingDef.defaultValue,
            unlockRequestedAt: cur?.unlockRequestedAt || null,
            pendingChange: { value: draftVal, requestedAt: new Date().toISOString() },
          },
        },
      });
      addToast({ type: 'info', title: 'Loosening queued', message: 'Takes effect after 24 hours.' });
    } else {
      persist({
        ...locks,
        preset: 'custom',
        extended: {
          ...(locks.extended || {}),
          [editingDef.id]: {
            enabled: true,
            value: draftVal,
            unlockRequestedAt: null,
            pendingChange: null,
          },
        },
      });
    }
    setEditingLockId(null);
  };

  if (options.length === 0) {
    return (
      <div className="mt-4">
        <TradingLocksHeader />
        <div className="p-4 rounded-2xl border bg-[#0a0a0a] border-zinc-800/80">
          <p className="text-[12px] text-zinc-400">Locks need a connected cTrader or Agent portfolio.</p>
          <button
            type="button"
            onClick={() => {
              try {
                haptic.selection();
              } catch {}
              onGoConnect?.();
            }}
            className="mt-3 h-10 px-4 rounded-lg bg-[#FF4F01] text-white text-[12px] font-bold active:scale-95 transition-all"
          >
            Connect cTrader
          </button>
        </div>
        <WidgetHelpDrawer
          isOpen={helpOpen}
          widgetId="tradingLocks"
          onClose={() => setHelpOpen(false)}
          isDarkMode={true}
        />
      </div>
    );
  }

  return (
    <div className="mt-4 pb-6">
      {options.length > 1 && (
        <div className="mb-3">
          <label htmlFor="locks-portfolio" className="sr-only">
            Portfolio for trading locks
          </label>
          <select
            id="locks-portfolio"
            value={selectedPid ?? ''}
            onChange={(e) => setSelectedPid(e.target.value || null)}
            className="w-full h-11 rounded-xl border bg-[#0a0a0a] border-zinc-800/80 px-3 text-[13px] font-bold text-white outline-none focus:border-[#FF4F01]"
          >
            {options.map((p) => (
              <option key={p.id} value={p.id} className="bg-black">
                {p.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {syncFailed && (
        <div className="mb-2.5 flex items-center justify-between gap-2 px-1">
          <p className="text-[11px] font-bold text-amber-300">Not synced: locks only apply on this device</p>
          <button
            type="button"
            onClick={() => {
              if (selectedPid) void saveToCloud(selectedPid, locks);
            }}
            className="text-[11px] font-black text-amber-200 underline active:scale-95"
          >
            Retry
          </button>
        </div>
      )}

      {/* Section heading card accordions with classic flat lock cards inside */}
      <div className="space-y-2.5">
        {LOCK_SECTIONS.map((section) => {
          const defs = visibleCatalog.filter((d) => d.section === section.id);
          if (defs.length === 0) return null;
          const sorted = [...defs].sort((a, b) => Number(isDefActive(b)) - Number(isDefActive(a)));
          const activeCount = defs.filter((d) => isDefActive(d)).length;
          const isOpen = Boolean(openSections[section.id]);

          return (
            <div
              key={section.id}
              className="rounded-2xl border bg-[#0a0a0a] border-zinc-800/80 overflow-hidden"
            >
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => {
                  try {
                    haptic.selection();
                  } catch {}
                  setOpenSections((prev) => ({ ...prev, [section.id]: !prev[section.id] }));
                }}
                className="w-full px-4 py-3.5 flex items-center justify-between gap-2 text-left active:bg-zinc-900/60 transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <p className="text-[11px] font-black uppercase tracking-widest text-zinc-200 truncate">
                    {section.title}
                  </p>
                  <span
                    className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md shrink-0 ${
                      activeCount > 0
                        ? 'bg-[#FF4F01]/15 text-[#FF4F01]'
                        : 'bg-zinc-900 text-zinc-500'
                    }`}
                  >
                    {activeCount > 0 ? `${activeCount} on` : `${defs.length}`}
                  </span>
                </div>
                <ChevronDown
                  size={16}
                  className={`text-zinc-500 shrink-0 transition-transform duration-200 ${
                    isOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {isOpen && (
                <div className="px-2.5 pb-2.5 pt-1 space-y-2 border-t border-zinc-800/60">
                  {sorted.map((def) => {
                    const active = isDefActive(def);
                    const cooling = getDefCooling(def);
                    const isCoolingOff = Boolean(cooling.unlockAt && unlockMsRemaining(cooling.unlockAt) > 0);
                    const isPendingLoosen = Boolean(cooling.pendingAt && unlockMsRemaining(cooling.pendingAt) > 0);

                    return (
                      <div
                        key={def.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => openEditor(def)}
                        onKeyDown={(e) => e.key === 'Enter' && openEditor(def)}
                        className="p-3.5 rounded-xl border bg-black/50 border-zinc-800/80 active:border-zinc-700 cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center flex-wrap gap-1.5">
                              <p className="text-[13px] font-black text-white">{def.label}</p>
                              {def.recommended && (
                                <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-[#FF4F01]/15 text-[#FF4F01]">
                                  Rec
                                </span>
                              )}
                              {def.agentOnly && (
                                <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">
                                  Agent
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-zinc-500 mt-0.5">
                              {active ? getDefSummary(def) : def.description}
                            </p>
                          </div>
                          <Toggle
                            on={active}
                            cooling={isCoolingOff}
                            onFlip={() => toggleLock(def)}
                            label={`Toggle ${def.label}`}
                          />
                        </div>
                        {isCoolingOff && cooling.unlockAt && (
                          <CountdownLine
                            requestedAt={cooling.unlockAt}
                            label="Off in"
                            onCancel={() => undoCooling(def, 'unlock')}
                          />
                        )}
                        {!isCoolingOff && isPendingLoosen && cooling.pendingAt && (
                          <CountdownLine
                            requestedAt={cooling.pendingAt}
                            label="Changes in"
                            onCancel={() => undoCooling(def, 'pending')}
                          />
                        )}
                        {blocksToday > 0 && active && def.id === 'pairWhitelist' && (
                          <p className="mt-2 text-[11px] font-bold text-amber-300">
                            Blocked {blocksToday} order{blocksToday === 1 ? '' : 's'} today
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Bottom-sheet editor */}
      {editingDef &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-[270]">
            <div
              className="absolute inset-0 bg-black/70 backdrop-blur-sm animate-sheet-fade"
              onClick={() => setEditingLockId(null)}
            />
            <div className="absolute bottom-0 left-0 right-0 rounded-t-[24px] bg-[#0a0a0a] border-t border-zinc-800 px-4 pt-2 pb-[calc(1.25rem+env(safe-area-inset-bottom))] max-h-[82dvh] overflow-y-auto no-scrollbar animate-sheet-up">
              <div className="mx-auto my-2 h-1 w-10 rounded-full bg-zinc-700" />
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-[15px] font-black text-white">{editingDef.label}</h3>
                <button
                  type="button"
                  onClick={() => setEditingLockId(null)}
                  className="p-1 text-zinc-400 hover:text-white"
                  aria-label="Close editor"
                >
                  <X size={18} />
                </button>
              </div>
              <p className="text-[12px] text-zinc-500 mb-4">{editingDef.description}</p>

              {editingDef.kind === 'boolean' && (
                <div className="flex items-center justify-between rounded-xl border border-zinc-800 bg-black p-3 mb-4">
                  <span className="text-xs font-bold text-white">Enforce rule</span>
                  <Toggle
                    on={Boolean(draftVal)}
                    onFlip={() => setDraftVal((v: boolean) => !v)}
                    label={editingDef.label}
                  />
                </div>
              )}

              {editingDef.kind === 'core_lotGuard' && (
                <div className="grid grid-cols-2 gap-3 mb-4">
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-zinc-400 mb-1">
                      Min lots
                    </label>
                    <input
                      value={draftMinLots}
                      onChange={(e) => setDraftMinLots(e.target.value.replace(/[^0-9.]/g, ''))}
                      placeholder="0.01"
                      inputMode="decimal"
                      className="w-full px-3 py-2.5 rounded-xl bg-black border border-zinc-800 text-white text-sm font-mono outline-none focus:border-[#FF4F01]"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-zinc-400 mb-1">
                      Max lots
                    </label>
                    <input
                      value={draftMaxLots}
                      onChange={(e) => setDraftMaxLots(e.target.value.replace(/[^0-9.]/g, ''))}
                      placeholder="1.0"
                      inputMode="decimal"
                      className="w-full px-3 py-2.5 rounded-xl bg-black border border-zinc-800 text-white text-sm font-mono outline-none focus:border-[#FF4F01]"
                    />
                  </div>
                </div>
              )}

              {(['number', 'currency', 'percent', 'pips', 'minutes', 'hours', 'ratio', 'lots', 'core_maxTrades'] as const).includes(
                editingDef.kind as any
              ) && (
                <div className="space-y-3 mb-4">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setDraftVal((v: number) =>
                          Math.max(editingDef.min ?? 0, Number((Number(v || 0) - (editingDef.step ?? 1)).toFixed(2)))
                        )
                      }
                      className="w-11 h-11 rounded-xl bg-black border border-zinc-800 text-white text-lg font-black"
                    >
                      −
                    </button>
                    <input
                      type="number"
                      step={editingDef.step ?? 1}
                      min={editingDef.min}
                      max={editingDef.max}
                      value={draftVal ?? ''}
                      onChange={(e) => setDraftVal(e.target.value === '' ? '' : Number(e.target.value))}
                      className="flex-1 text-center py-2.5 rounded-xl bg-black border border-zinc-800 text-white text-base font-black font-mono outline-none focus:border-[#FF4F01]"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setDraftVal((v: number) =>
                          Math.min(editingDef.max ?? 999999, Number((Number(v || 0) + (editingDef.step ?? 1)).toFixed(2)))
                        )
                      }
                      className="w-11 h-11 rounded-xl bg-black border border-zinc-800 text-white text-lg font-black"
                    >
                      +
                    </button>
                  </div>
                  {editingDef.unit && (
                    <p className="text-center text-[11px] font-bold text-zinc-500">
                      Unit: {editingDef.unit}
                    </p>
                  )}
                </div>
              )}

              {editingDef.kind === 'sessions' && (
                <div className="flex flex-wrap gap-2 mb-4">
                  {[
                    { id: 'asian', label: 'Asian' },
                    { id: 'london', label: 'London' },
                    { id: 'new_york', label: 'New York' },
                  ].map((s) => {
                    const list: string[] = Array.isArray(draftVal) ? draftVal : [];
                    const on = list.includes(s.id);
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() =>
                          setDraftVal(on ? list.filter((x) => x !== s.id) : [...list, s.id])
                        }
                        className={`px-4 py-2 rounded-xl text-xs font-bold border ${
                          on
                            ? 'border-[#FF4F01] bg-[#FF4F01]/15 text-white'
                            : 'border-zinc-800 bg-black text-zinc-400'
                        }`}
                      >
                        {s.label}
                      </button>
                    );
                  })}
                </div>
              )}

              {editingDef.kind === 'orderTypes' && (
                <div className="flex flex-wrap gap-2 mb-4">
                  {[
                    { id: 'market', label: 'Market' },
                    { id: 'limit', label: 'Limit' },
                    { id: 'stop', label: 'Stop' },
                  ].map((t) => {
                    const list: string[] = Array.isArray(draftVal) ? draftVal : [];
                    const on = list.includes(t.id);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() =>
                          setDraftVal(on ? list.filter((x) => x !== t.id) : [...list, t.id])
                        }
                        className={`px-4 py-2 rounded-xl text-xs font-bold border ${
                          on
                            ? 'border-[#FF4F01] bg-[#FF4F01]/15 text-white'
                            : 'border-zinc-800 bg-black text-zinc-400'
                        }`}
                      >
                        {t.label}
                      </button>
                    );
                  })}
                </div>
              )}

              {editingDef.kind === 'direction' && (
                <div className="grid grid-cols-3 gap-2 mb-4">
                  {[
                    { id: 'both', label: 'Both' },
                    { id: 'long', label: 'Long only' },
                    { id: 'short', label: 'Short only' },
                  ].map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => setDraftVal(d.id)}
                      className={`py-2.5 rounded-xl text-xs font-bold border ${
                        draftVal === d.id
                          ? 'border-[#FF4F01] bg-[#FF4F01]/15 text-white'
                          : 'border-zinc-800 bg-black text-zinc-400'
                      }`}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
              )}

              {editingDef.kind === 'core_pairWhitelist' && (
                <div className="space-y-2.5 mb-4">
                  <div className="relative">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
                    <input
                      value={symbolQuery}
                      onChange={(e) => setSymbolQuery(e.target.value)}
                      placeholder="Search symbols..."
                      className="w-full pl-9 pr-3 py-2 rounded-xl bg-black border border-zinc-800 text-xs text-white outline-none focus:border-[#FF4F01]"
                    />
                  </div>
                  <div className="max-h-48 overflow-y-auto space-y-1">
                    {symbolsLoading ? (
                      <p className="text-xs text-zinc-500 py-3 text-center">Loading symbols...</p>
                    ) : symbols.length === 0 ? (
                      <p className="text-xs text-zinc-500 py-3 text-center">Connect cTrader to pick live symbols.</p>
                    ) : (
                      symbols
                        .filter((s) => s.symbolName.toLowerCase().includes(symbolQuery.toLowerCase()))
                        .slice(0, 60)
                        .map((s) => {
                          const list: number[] = Array.isArray(draftVal) ? draftVal : [];
                          const on = list.includes(s.symbolId);
                          return (
                            <button
                              key={s.symbolId}
                              type="button"
                              onClick={() =>
                                setDraftVal(on ? list.filter((x) => x !== s.symbolId) : [...list, s.symbolId])
                              }
                              className={`w-full px-3 py-2 rounded-xl flex items-center justify-between text-xs font-bold border ${
                                on
                                  ? 'border-[#FF4F01]/60 bg-[#FF4F01]/10 text-white'
                                  : 'border-zinc-800 bg-black text-zinc-300'
                              }`}
                            >
                              <span>{s.symbolName}</span>
                              {on && <span className="text-[#FF4F01]">Selected</span>}
                            </button>
                          );
                        })
                    )}
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={saveEditor}
                className="w-full py-3 rounded-xl bg-[#FF4F01] text-white text-xs font-black uppercase tracking-widest active:scale-[0.99]"
              >
                Save Lock
              </button>
            </div>
          </div>,
          document.body
        )}

      <ConfirmationModal
        isOpen={killConfirmOpen}
        onClose={() => setKillConfirmOpen(false)}
        onConfirm={() => {
          setKillConfirmOpen(false);
          persist({ ...locks, killSwitchActive: true });
          addToast({ type: 'error', title: 'Trading halted', message: 'Kill switch engaged for this agent portfolio.' });
        }}
        title="Stop all trading?"
        message="This immediately halts all new agent orders on this portfolio until you manually resume."
        confirmText="Stop trading"
        cancelText="Cancel"
        isDestructive
      />

      <WidgetHelpDrawer
        isOpen={helpOpen}
        widgetId="tradingLocks"
        onClose={() => setHelpOpen(false)}
        isDarkMode={true}
      />
    </div>
  );
};
