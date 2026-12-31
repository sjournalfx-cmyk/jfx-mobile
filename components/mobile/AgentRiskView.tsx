import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronRight,
  Flame,
  Lock,
  Minus,
  Plus,
  TriangleAlert,
  X,
} from 'lucide-react';
import type { Portfolio, Trade, UserProfile } from '../../types';
import { supabase } from '../../lib/supabase';
import { useToast } from '../ui/Toast';
import { haptic } from '../../lib/haptics';
import { CurrencyPairIcon } from '../ui/CurrencyPairIcon';
import ConfirmationModal from '../ConfirmationModal';
import { useCtraderSymbols } from '../../hooks/useCtraderSymbols';
import { useCtraderOpenPositions } from '../../hooks/useCtraderOpenPositions';
import { useChecklistTemplates } from '../../lib/useChecklistTemplates';
import {
  dayKeyInTz,
  isRuleActive,
  readPortfolioLocks,
  shortTimezoneName,
  writePortfolioLocks,
  type PortfolioLocks,
} from '../../lib/tradingLocks';
import type { ExtendedLockState } from '../../lib/tradingLocksCatalog';
import { loadAndSyncPortfolioLocks } from '../../lib/portfolioLocksSync';
import { getDefaultTimezone } from '../../lib/timeUtils';

/* -------------------------------------------------------------------------- */
/*  Constants + helpers                                                       */
/* -------------------------------------------------------------------------- */

const SNAP_MIN = 15;
const MIN_WINDOW = 30;
const DAY_MINUTES = 24 * 60;

const HEADER_GRADIENT =
  'radial-gradient(135% 170% at 50% -20%, #642303 0%, #561B03 26%, #451502 48%, #341002 70%, #270C01 86%, #1B0700 100%)';

const DAY_ITEMS: Array<{ idx: number; label: string; name: string }> = [
  { idx: 1, label: 'M', name: 'Monday' },
  { idx: 2, label: 'T', name: 'Tuesday' },
  { idx: 3, label: 'W', name: 'Wednesday' },
  { idx: 4, label: 'T', name: 'Thursday' },
  { idx: 5, label: 'F', name: 'Friday' },
  { idx: 6, label: 'S', name: 'Saturday' },
  { idx: 0, label: 'S', name: 'Sunday' },
];

export interface RiskConfig {
  dailyLossLimit: number;
  maxDrawdownPct: number;
  maxRiskPct: number;
  requireStopLoss: boolean;
  noMartingale: boolean;
  minRiskReward: number;
  newsBlackoutOn: boolean;
  newsBlackoutMin: number;
  consecutiveLossStop: number;
  cooldownMinutes: number;
  maxTradesPerDay: number;
  weekendClose: boolean;
  symbols: string[];
  sessionStart: number;
  sessionEnd: number;
  days: number[];
}

const RISK_DEFAULTS: RiskConfig = {
  dailyLossLimit: 1000,
  maxDrawdownPct: 6,
  maxRiskPct: 1,
  requireStopLoss: true,
  noMartingale: true,
  minRiskReward: 2,
  newsBlackoutOn: true,
  newsBlackoutMin: 15,
  consecutiveLossStop: 3,
  cooldownMinutes: 30,
  maxTradesPerDay: 5,
  weekendClose: true,
  symbols: ['EURUSD', 'GBPUSD', 'XAUUSD'],
  sessionStart: 8 * 60,
  sessionEnd: 21 * 60,
  days: [1, 2, 3, 4, 5],
};

const RISK_EXT_KEYS = [
  'dailyLossLimit',
  'maxDrawdownPct',
  'maxRiskPct',
  'requireStopLoss',
  'noMartingale',
  'minRiskReward',
  'newsBlackoutMin',
  'consecutiveLossStop',
  'cooldownMinutes',
  'weekendClose',
  'tradingSessionWindow',
  'tradingDays',
  'riskAllowedSymbols',
];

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

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const mod = (value: number, span: number): number => ((value % span) + span) % span;

const pad2 = (n: number): string => String(Math.floor(n)).padStart(2, '0');

/** UTC minutes (0..1440) → "HH:MM" (1440 renders as 24:00). */
const formatUtcMinutes = (minutes: number): string => {
  const m = clamp(Math.round(minutes), 0, DAY_MINUTES);
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${pad2(h)}:${pad2(mm)}`;
};

/** Shift UTC minutes into the user's local clock (wraps around midnight). */
const formatLocalMinutes = (minutes: number, offsetMinutes: number): string => {
  const m = mod(Math.round(minutes) + offsetMinutes, DAY_MINUTES);
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
};

/** Timezone offset (minutes east of UTC) for `tz` at `at`. */
const tzOffsetMinutes = (tz: string, at: number = Date.now()): number => {
  try {
    const date = new Date(at);
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(date);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
    const asUtc = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour') % 24,
      get('minute'),
      get('second'),
    );
    return Math.round((asUtc - date.getTime()) / 60000);
  } catch {
    return 0;
  }
};

/** Convert a local-market window (minutes in `tz`) into UTC minutes today. */
const utcWindowForLocal = (
  tz: string,
  startLocal: number,
  endLocal: number,
  at: number = Date.now(),
): { start: number; end: number } => {
  const offset = tzOffsetMinutes(tz, at);
  const duration = endLocal - startLocal;
  const start = mod(startLocal - offset, DAY_MINUTES);
  return { start, end: Math.min(DAY_MINUTES, start + duration) };
};

export interface SessionPreset {
  id: 'asia' | 'london' | 'overlap' | 'newyork';
  label: string;
  start: number;
  end: number;
}

/**
 * DST-aware session presets. London/NY follow their local exchange clocks via
 * Intl, so the UTC window slides by an hour across DST transitions. The
 * overlap band is the London ∩ New York intersection (13:00–16:00 UTC in
 * winter, 12:00–15:00 UTC in summer).
 */
export const buildSessionPresets = (at: number = Date.now()): SessionPreset[] => {
  const asia = utcWindowForLocal('Asia/Tokyo', 9 * 60, 18 * 60, at);
  const london = utcWindowForLocal('Europe/London', 8 * 60, 16 * 60, at);
  const newyork = utcWindowForLocal('America/New_York', 8 * 60, 17 * 60, at);
  const overlapStart = Math.max(london.start, newyork.start);
  const overlapEnd = Math.max(overlapStart + MIN_WINDOW, Math.min(london.end, newyork.end));
  return [
    { id: 'asia', label: 'Asia', start: asia.start, end: asia.end },
    { id: 'london', label: 'London', start: london.start, end: london.end },
    { id: 'overlap', label: 'Overlap', start: overlapStart, end: overlapEnd },
    { id: 'newyork', label: 'New York', start: newyork.start, end: newyork.end },
  ];
};

const extEntry = (locks: PortfolioLocks, id: string): ExtendedLockState | undefined => locks.extended?.[id];

const readNumber = (locks: PortfolioLocks, id: string, fallback: number): number => {
  const raw = extEntry(locks, id)?.value;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const readToggle = (locks: PortfolioLocks, id: string, fallback: boolean): boolean => {
  const entry = extEntry(locks, id);
  if (!entry) return fallback;
  return isRuleActive(entry);
};

const clampInt = (raw: unknown, min: number, max: number, fallback: number): number => {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return clamp(Math.round(n), min, max);
};

export const readRiskConfig = (locks: PortfolioLocks): RiskConfig => {
  const symbolsRaw = extEntry(locks, 'riskAllowedSymbols')?.value;
  const symbols = Array.isArray(symbolsRaw)
    ? Array.from(
        new Set(
          symbolsRaw
            .map((s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''))
            .filter(Boolean),
        ),
      )
    : [...RISK_DEFAULTS.symbols];

  const sessionRaw = extEntry(locks, 'tradingSessionWindow')?.value;
  const rawStart = clampInt(sessionRaw?.start, 0, DAY_MINUTES, RISK_DEFAULTS.sessionStart);
  const rawEnd = clampInt(sessionRaw?.end, 0, DAY_MINUTES, RISK_DEFAULTS.sessionEnd);
  const validSession = rawEnd - rawStart >= MIN_WINDOW;

  const daysRaw = extEntry(locks, 'tradingDays')?.value;
  const days = Array.isArray(daysRaw)
    ? Array.from(
        new Set(
          daysRaw
            .map((d) => Number(d))
            .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6),
        ),
      ).sort((a, b) => a - b)
    : [...RISK_DEFAULTS.days];

  const maxTradesConfigured =
    Boolean(locks.maxTrades?.enabled) || Number(locks.maxTrades?.maxPerDay) !== 2;
  const maxTradesPerDay = maxTradesConfigured
    ? Math.max(1, Math.floor(Number(locks.maxTrades?.maxPerDay) || RISK_DEFAULTS.maxTradesPerDay))
    : RISK_DEFAULTS.maxTradesPerDay;

  return {
    dailyLossLimit: readNumber(locks, 'dailyLossLimit', RISK_DEFAULTS.dailyLossLimit),
    maxDrawdownPct: readNumber(locks, 'maxDrawdownPct', RISK_DEFAULTS.maxDrawdownPct),
    maxRiskPct: readNumber(locks, 'maxRiskPct', RISK_DEFAULTS.maxRiskPct),
    requireStopLoss: readToggle(locks, 'requireStopLoss', RISK_DEFAULTS.requireStopLoss),
    noMartingale: readToggle(locks, 'noMartingale', RISK_DEFAULTS.noMartingale),
    minRiskReward: readNumber(locks, 'minRiskReward', RISK_DEFAULTS.minRiskReward),
    newsBlackoutOn: readToggle(locks, 'newsBlackoutMin', RISK_DEFAULTS.newsBlackoutOn),
    newsBlackoutMin: readNumber(locks, 'newsBlackoutMin', RISK_DEFAULTS.newsBlackoutMin),
    consecutiveLossStop: readNumber(locks, 'consecutiveLossStop', RISK_DEFAULTS.consecutiveLossStop),
    cooldownMinutes: readNumber(locks, 'cooldownMinutes', RISK_DEFAULTS.cooldownMinutes),
    maxTradesPerDay,
    weekendClose: readToggle(locks, 'weekendClose', RISK_DEFAULTS.weekendClose),
    symbols,
    sessionStart: validSession ? rawStart : RISK_DEFAULTS.sessionStart,
    sessionEnd: validSession ? rawEnd : RISK_DEFAULTS.sessionEnd,
    days,
  };
};

const hasRiskConfig = (locks: PortfolioLocks): boolean => {
  if (locks.maxTrades?.enabled || Number(locks.maxTrades?.maxPerDay) !== 2) return true;
  const ext = locks.extended || {};
  return RISK_EXT_KEYS.some((key) => Object.prototype.hasOwnProperty.call(ext, key));
};

const setExt = (
  ext: Record<string, ExtendedLockState>,
  id: string,
  value: unknown,
  enabled = true,
) => {
  ext[id] = { enabled, value, unlockRequestedAt: null, pendingChange: null };
};

export const buildLocksFromRiskConfig = (cfg: RiskConfig, base: PortfolioLocks): PortfolioLocks => {
  const ext: Record<string, ExtendedLockState> = { ...(base.extended || {}) };
  setExt(ext, 'dailyLossLimit', cfg.dailyLossLimit);
  setExt(ext, 'maxDrawdownPct', cfg.maxDrawdownPct);
  setExt(ext, 'maxRiskPct', cfg.maxRiskPct);
  setExt(ext, 'requireStopLoss', cfg.requireStopLoss, cfg.requireStopLoss);
  setExt(ext, 'noMartingale', cfg.noMartingale, cfg.noMartingale);
  setExt(ext, 'minRiskReward', cfg.minRiskReward);
  setExt(ext, 'newsBlackoutMin', cfg.newsBlackoutMin, cfg.newsBlackoutOn);
  setExt(ext, 'consecutiveLossStop', cfg.consecutiveLossStop);
  setExt(ext, 'cooldownMinutes', cfg.cooldownMinutes);
  setExt(ext, 'weekendClose', cfg.weekendClose, cfg.weekendClose);
  setExt(ext, 'tradingSessionWindow', { start: cfg.sessionStart, end: cfg.sessionEnd });
  setExt(ext, 'tradingDays', cfg.days);
  setExt(ext, 'riskAllowedSymbols', cfg.symbols);
  return {
    ...base,
    preset: 'custom',
    maxTrades: {
      ...base.maxTrades,
      enabled: true,
      maxPerDay: clamp(Math.round(cfg.maxTradesPerDay), 1, 50),
      unlockRequestedAt: null,
      pendingChange: null,
    },
    extended: ext,
    updatedAt: new Date().toISOString(),
  };
};

const formatPctLimit = (value: number): string =>
  Number.isInteger(value) ? String(value) : value.toFixed(1);

const formatLotNumber = (value: number): string => {
  const rounded = Number(value.toFixed(2));
  return String(rounded);
};

const tradeTime = (t: Trade): number => {
  if (t.closeTime) {
    const ms = Date.parse(t.closeTime);
    if (Number.isFinite(ms)) return ms;
  }
  if (t.date) {
    const ms = Date.parse(`${t.date}T${t.time || '00:00'}`);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
};

/* -------------------------------------------------------------------------- */
/*  Shared controls                                                           */
/* -------------------------------------------------------------------------- */

const Toggle: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}> = ({ checked, onChange, label }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    onClick={() => {
      try {
        haptic.selection();
      } catch {}
      onChange(!checked);
    }}
    className={`min-h-0 w-[46px] h-[27px] p-[3px] rounded-full flex items-center shrink-0 transition-colors duration-150 ${
      checked ? 'bg-[#FF4F01]' : 'bg-[#2C2C30]'
    }`}
  >
    <span
      className={`w-[21px] h-[21px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.45)] transition-transform duration-150 ${
        checked ? 'translate-x-[19px]' : 'translate-x-0'
      }`}
    />
  </button>
);

const StepperControl: React.FC<{
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (next: number) => void;
  label: string;
  suffix?: string;
}> = ({ value, min, max, step, onChange, label, suffix }) => {
  const nudge = (dir: -1 | 1) => {
    const next = clamp(value + dir * step, min, max);
    if (next === value) return;
    try {
      haptic.selection();
    } catch {}
    onChange(next);
  };
  return (
    <div className="flex items-center h-[34px] rounded-[10px] border border-white/[0.14] bg-[#18181B]">
      <button
        type="button"
        aria-label={`Decrease ${label}`}
        disabled={value <= min}
        onClick={() => nudge(-1)}
        className="min-h-0 w-[33px] h-full flex items-center justify-center text-[#FF6B47] disabled:opacity-35 active:bg-white/[0.04]"
      >
        <Minus size={14} strokeWidth={2.6} />
      </button>
      <span className="w-px h-[16px] bg-white/[0.12]" />
      <span className="min-w-[34px] px-1 text-center text-[15px] font-semibold text-[#FF6B47] tabular-nums leading-none">
        {value}
        {suffix || ''}
      </span>
      <span className="w-px h-[16px] bg-white/[0.12]" />
      <button
        type="button"
        aria-label={`Increase ${label}`}
        disabled={value >= max}
        onClick={() => nudge(1)}
        className="min-h-0 w-[33px] h-full flex items-center justify-center text-[#FF6B47] disabled:opacity-35 active:bg-white/[0.04]"
      >
        <Plus size={14} strokeWidth={2.6} />
      </button>
    </div>
  );
};

const SectionLabel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="mt-4 mb-[14px] pl-0 text-[11.5px] font-semibold uppercase tracking-[0.055em] leading-[15px] text-[#949498]">
    {children}
  </p>
);

const Card: React.FC<{ className?: string; children: React.ReactNode }> = ({ className = '', children }) => (
  <div className={`rounded-[18px] bg-[#141416] border border-white/[0.08] ${className}`}>
    {children}
  </div>
);

/* -------------------------------------------------------------------------- */
/*  Bottom sheets                                                             */
/* -------------------------------------------------------------------------- */

const SheetShell: React.FC<{
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ title, subtitle, onClose, children }) => {
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-[220] flex items-end justify-center" role="dialog" aria-modal="true" aria-label={title}>
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="min-h-0 absolute inset-0 bg-black/70 backdrop-blur-[2px]"
      />
      <div className="relative w-full max-w-md rounded-t-[24px] bg-[#141416] border-t border-white/[0.08] px-5 pt-2.5 pb-[calc(1.1rem+env(safe-area-inset-bottom,0px))] shadow-[0_-12px_40px_rgba(0,0,0,0.65)]">
        <div className="mx-auto mb-3 h-[3px] w-9 rounded-full bg-zinc-700" />
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-[18px] font-bold tracking-tight text-white">{title}</h3>
            {subtitle && <p className="mt-1 text-[12.5px] leading-relaxed text-zinc-500">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="min-h-0 w-8 h-8 rounded-full bg-white/[0.06] flex items-center justify-center text-zinc-400 shrink-0 active:bg-white/[0.1]"
          >
            <X size={15} strokeWidth={2.2} />
          </button>
        </div>
        <div className="mt-4">{children}</div>
      </div>
    </div>,
    document.body,
  );
};

const NumberEditorSheet: React.FC<{
  title: string;
  subtitle?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  decimals?: number;
  suffix?: string;
  presets?: Array<{ label: string; value: number }>;
  onClose: () => void;
  onSave: (value: number) => void;
}> = ({ title, subtitle, value, min, max, step, decimals = 1, suffix, presets, onClose, onSave }) => {
  const roundTo = (n: number) => Number(n.toFixed(decimals));
  const [text, setText] = useState(() => value.toFixed(decimals));
  const parsed = Number(String(text).replace(',', '.'));
  const valid = Number.isFinite(parsed) && parsed >= min && parsed <= max;

  const nudge = (dir: -1 | 1) => {
    const base = Number.isFinite(parsed) ? parsed : value;
    const next = clamp(roundTo(base + dir * step), min, max);
    setText(next.toFixed(decimals));
    try {
      haptic.selection();
    } catch {}
  };

  const submit = () => {
    if (!valid) return;
    try {
      haptic.light();
    } catch {}
    onSave(roundTo(clamp(parsed, min, max)));
  };

  return (
    <SheetShell title={title} subtitle={subtitle} onClose={onClose}>
      <div className="flex items-center justify-center gap-4">
        <button
          type="button"
          aria-label="Decrease"
          onClick={() => nudge(-1)}
          className="min-h-0 w-11 h-11 rounded-full bg-white/[0.06] border border-white/[0.08] flex items-center justify-center text-[#FF6B47] active:scale-95"
        >
          <Minus size={18} strokeWidth={2.4} />
        </button>
        <div className="flex items-baseline justify-center min-w-[118px]">
          <input
            value={text}
            onChange={(e) => setText(e.target.value.replace(/[^0-9.]/g, '').slice(0, 6))}
            inputMode="decimal"
            aria-label={title}
            className="w-[106px] bg-transparent text-center text-[32px] font-bold tracking-tight text-white outline-none tabular-nums"
          />
          {suffix && <span className="ml-1 text-[18px] font-semibold text-[#9C9CA3]">{suffix}</span>}
        </div>
        <button
          type="button"
          aria-label="Increase"
          onClick={() => nudge(1)}
          className="min-h-0 w-11 h-11 rounded-full bg-white/[0.06] border border-white/[0.08] flex items-center justify-center text-[#FF6B47] active:scale-95"
        >
          <Plus size={18} strokeWidth={2.4} />
        </button>
      </div>
      {!valid && (
        <p className="mt-2 text-center text-[11.5px] text-[#FF6B6B]">
          Enter a value between {min} and {max}
        </p>
      )}
      {presets && presets.length > 0 && (
        <div className="mt-4 flex items-center justify-center gap-2 flex-wrap">
          {presets.map((preset) => {
            const active = Number.isFinite(parsed) && parsed === preset.value;
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  setText(preset.value.toFixed(decimals));
                  try {
                    haptic.selection();
                  } catch {}
                }}
                className={`min-h-0 h-[30px] px-3 rounded-full text-[12px] font-medium border transition-colors ${
                  active
                    ? 'border-[#FF5A1A]/60 bg-[#FF5A1A]/15 text-[#FF8A5C]'
                    : 'border-white/[0.09] bg-white/[0.03] text-[#A1A1A6]'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      )}
      <button
        type="button"
        onClick={submit}
        disabled={!valid}
        className="mt-5 w-full min-h-0 h-[48px] rounded-[14px] bg-[#FF4F01] text-white text-[15px] font-semibold active:scale-[0.99] transition-transform disabled:opacity-40"
      >
        Save
      </button>
    </SheetShell>
  );
};

const CooldownEditorSheet: React.FC<{
  losses: number;
  minutes: number;
  onClose: () => void;
  onSave: (losses: number, minutes: number) => void;
}> = ({ losses, minutes, onClose, onSave }) => {
  const [lossDraft, setLossDraft] = useState(losses);
  const [minDraft, setMinDraft] = useState(minutes);
  return (
    <SheetShell
      title="Loss cooldown"
      subtitle="Pause new entries after a losing streak."
      onClose={onClose}
    >
      <div className="rounded-[14px] border border-white/[0.07] bg-white/[0.02] px-3.5">
        <div className="flex items-center justify-between gap-3 h-[52px]">
          <span className="text-[14px] font-medium text-white">After consecutive losses</span>
          <StepperControl
            value={lossDraft}
            min={1}
            max={20}
            step={1}
            label="consecutive losses"
            onChange={setLossDraft}
          />
        </div>
        <div className="flex items-center justify-between gap-3 h-[52px] border-t border-white/[0.06]">
          <span className="text-[14px] font-medium text-white">Cooldown period</span>
          <StepperControl
            value={minDraft}
            min={5}
            max={240}
            step={5}
            label="cooldown minutes"
            suffix="m"
            onChange={setMinDraft}
          />
        </div>
      </div>
      <button
        type="button"
        onClick={() => {
          try {
            haptic.light();
          } catch {}
          onSave(lossDraft, minDraft);
        }}
        className="mt-5 w-full min-h-0 h-[48px] rounded-[14px] bg-[#FF4F01] text-white text-[15px] font-semibold active:scale-[0.99] transition-transform"
      >
        Save
      </button>
    </SheetShell>
  );
};

const AddSymbolSheet: React.FC<{
  existing: string[];
  onClose: () => void;
  onAdd: (symbol: string) => void;
}> = ({ existing, onClose, onAdd }) => {
  const [query, setQuery] = useState('');
  const clean = query.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  const duplicate = existing.includes(clean);
  const valid = /^[A-Z0-9]{6}$/.test(clean) && !duplicate;
  const showPreview = clean.length === 6;

  const submit = () => {
    if (!valid) return;
    try {
      haptic.light();
    } catch {}
    onAdd(clean);
  };

  return (
    <SheetShell
      title="Add symbol"
      subtitle="Allow your agents to trade one more 6-character symbol."
      onClose={onClose}
    >
      <input
        autoFocus
        value={query}
        onChange={(e) =>
          setQuery(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))
        }
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit();
        }}
        placeholder="EURJPY"
        aria-label="Symbol"
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
        className="w-full h-[50px] rounded-[13px] bg-[#1B1B1E] border border-white/[0.12] px-4 text-center text-[18px] font-semibold tracking-[0.14em] text-white uppercase placeholder:text-zinc-600 focus:outline-none focus:border-[#FF5A1A]"
      />
      {showPreview && (
        <div className="mt-3 flex items-center justify-center">
          <span
            className={`flex items-center gap-2 h-[34px] px-2.5 rounded-[10px] border ${
              valid
                ? 'bg-[#241812] border-[#6E3524]'
                : 'bg-white/[0.03] border-white/[0.1] opacity-60'
            }`}
          >
            <CurrencyPairIcon pair={clean} compact className="w-[30px] h-[24px]" />
            <span className="text-[14px] font-semibold tracking-tight text-white">{clean}</span>
          </span>
        </div>
      )}
      {showPreview && !valid && (
        <p className="mt-2 text-center text-[11.5px] text-[#FF6B6B]">
          {duplicate ? 'Already in your allowed symbols.' : 'Enter a valid 6-character symbol.'}
        </p>
      )}
      <button
        type="button"
        onClick={submit}
        disabled={!valid}
        className="mt-4 w-full min-h-0 h-[48px] rounded-[14px] bg-[#FF4F01] text-white text-[15px] font-semibold active:scale-[0.99] transition-transform disabled:opacity-40"
      >
        Add symbol
      </button>
    </SheetShell>
  );
};

/* -------------------------------------------------------------------------- */
/*  Main view                                                                 */
/* -------------------------------------------------------------------------- */

export interface AgentRiskViewProps {
  portfolio: Portfolio;
  userProfile?: UserProfile | null;
  trades: Trade[];
  /** Opens the discipline rules (pre-trade checklist) screen. */
  onOpenChecklist?: () => void;
}

type EditorState =
  | { kind: 'risk' }
  | { kind: 'rr' }
  | { kind: 'cooldown' }
  | { kind: 'addSymbol' }
  | null;

export const AgentRiskView: React.FC<AgentRiskViewProps> = ({
  portfolio,
  userProfile,
  trades,
  onOpenChecklist,
}) => {
  const { addToast } = useToast();
  const { activeTemplate } = useChecklistTemplates();

  // --- Locks / risk config ------------------------------------------------
  const [locks, setLocks] = useState<PortfolioLocks>(() => readPortfolioLocks(portfolio.id));
  const [cfg, setCfg] = useState<RiskConfig>(() => readRiskConfig(readPortfolioLocks(portfolio.id)));
  const locksRef = useRef<PortfolioLocks>(locks);
  const cfgRef = useRef<RiskConfig>(cfg);
  const cloudSeq = useRef(0);

  const saveCloud = useCallback(
    async (next: PortfolioLocks) => {
      if (!portfolio.id || portfolio.id === 'default') return;
      const seq = ++cloudSeq.current;
      try {
        const m = await import('../../services/dataService');
        const serverTs = await m.dataService.savePortfolioLocks(portfolio.id, next);
        if (seq === cloudSeq.current && serverTs) writePortfolioLocks(portfolio.id, next, serverTs);
      } catch {
        // Cloud unreachable — the local cache stays authoritative and the
        // next sync pushes it once connectivity returns.
      }
    },
    [portfolio.id],
  );

  const persistCfg = useCallback(
    (nextCfg: RiskConfig) => {
      const stamped = buildLocksFromRiskConfig(nextCfg, locksRef.current);
      locksRef.current = stamped;
      setLocks(stamped);
      writePortfolioLocks(portfolio.id, stamped);
      void saveCloud(stamped);
    },
    [portfolio.id, saveCloud],
  );

  const applyCfg = useCallback(
    (nextCfg: RiskConfig, commit: boolean) => {
      cfgRef.current = nextCfg;
      setCfg(nextCfg);
      if (commit) persistCfg(nextCfg);
    },
    [persistCfg],
  );

  const updateCfg = useCallback(
    (patch: Partial<RiskConfig>) => {
      applyCfg({ ...cfgRef.current, ...patch }, true);
    },
    [applyCfg],
  );

  useEffect(() => {
    let alive = true;
    const local = readPortfolioLocks(portfolio.id);
    locksRef.current = local;
    setLocks(local);
    const localCfg = readRiskConfig(local);
    cfgRef.current = localCfg;
    setCfg(localCfg);

    void (async () => {
      const effective = await loadAndSyncPortfolioLocks(portfolio.id, {
        isStale: () => !alive,
      });
      if (!alive) return;
      locksRef.current = effective;
      setLocks(effective);
      const effCfg = readRiskConfig(effective);
      cfgRef.current = effCfg;
      setCfg(effCfg);
      // First time the Risk tab opens with no config at all: materialize the
      // mockup defaults so the controls match what the server enforces.
      if (!hasRiskConfig(effective)) {
        const stamped = buildLocksFromRiskConfig(effCfg, effective);
        locksRef.current = stamped;
        setLocks(stamped);
        writePortfolioLocks(portfolio.id, stamped);
        void saveCloud(stamped);
      }
    })();

    return () => {
      alive = false;
      cloudSeq.current += 1;
    };
  }, [portfolio.id, saveCloud]);

  // --- Freeze state -------------------------------------------------------
  const [isFrozen, setIsFrozen] = useState<boolean>(() => {
    const local = readLocalFreeze(portfolio.id);
    return typeof portfolio.isFrozen === 'boolean' ? portfolio.isFrozen : local.frozen;
  });
  const [frozenAt, setFrozenAt] = useState<string | null>(
    () => portfolio.frozenAt ?? readLocalFreeze(portfolio.id).at,
  );
  const [freezeBusy, setFreezeBusy] = useState(false);
  const [freezeConfirmOpen, setFreezeConfirmOpen] = useState(false);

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

  const setFrozenState = useCallback(
    async (nextFrozen: boolean) => {
      if (freezeBusy) return;
      try {
        haptic.medium();
      } catch {}
      setFreezeBusy(true);
      const nextAt = nextFrozen ? new Date().toISOString() : null;
      try {
        const { error } = await supabase
          .from('portfolios')
          .update({ is_frozen: nextFrozen, frozen_at: nextAt })
          .eq('id', portfolio.id);
        if (error) throw error;
        setIsFrozen(nextFrozen);
        setFrozenAt(nextAt);
        writeLocalFreeze(portfolio.id, nextFrozen, nextAt);
        const nextLocks: PortfolioLocks = {
          ...locksRef.current,
          killSwitchActive: nextFrozen,
          updatedAt: new Date().toISOString(),
        };
        locksRef.current = nextLocks;
        setLocks(nextLocks);
        writePortfolioLocks(portfolio.id, nextLocks);
        void saveCloud(nextLocks);
        addToast({
          type: nextFrozen ? 'info' : 'success',
          title: nextFrozen ? 'All agents frozen & flattening' : 'Agents resumed',
          message: nextFrozen
            ? 'New entries are blocked and open positions are being flattened. Existing SL/TP stay active.'
            : 'Agents can open new trades inside your risk rules again.',
          duration: 3500,
        });
      } catch (err: any) {
        addToast({
          type: 'error',
          title: 'Could not update freeze state',
          message: err?.message || 'Please try again.',
          duration: 4000,
        });
      } finally {
        setFreezeBusy(false);
      }
    },
    [addToast, freezeBusy, portfolio.id, saveCloud],
  );

  // --- Header scroll hairline --------------------------------------------
  const headerRef = useRef<HTMLElement | null>(null);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const header = headerRef.current;
    const scroller = header?.closest('main') as HTMLElement | null;
    if (!scroller) return;
    scroller.scrollTop = 0;
    const onScroll = () => setScrolled(scroller.scrollTop > 4);
    onScroll();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [portfolio.id]);

  // --- Clock --------------------------------------------------------------
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const nowDate = useMemo(() => new Date(nowMs), [nowMs]);
  const nowUtcMinutes = nowDate.getUTCHours() * 60 + nowDate.getUTCMinutes();
  const nowUtcDay = nowDate.getUTCDay();

  // --- Presets (DST aware) ------------------------------------------------
  const dateKey = `${nowDate.getUTCFullYear()}-${nowDate.getUTCMonth()}-${nowDate.getUTCDate()}`;
  const presets = useMemo(() => buildSessionPresets(nowMs), [dateKey]);
  const overlapPreset = presets.find((p) => p.id === 'overlap') || {
    start: 13 * 60,
    end: 16 * 60,
  };
  const activePresetId = useMemo(() => {
    const match = presets.find(
      (p) => p.start === cfg.sessionStart && p.end === cfg.sessionEnd,
    );
    return match?.id ?? null;
  }, [presets, cfg.sessionStart, cfg.sessionEnd]);

  // --- Timezone -----------------------------------------------------------
  const timezone = userProfile?.timezone || getDefaultTimezone();
  const localOffset = useMemo(() => tzOffsetMinutes(timezone, nowMs), [timezone, dateKey]);
  const tzLabel = useMemo(() => shortTimezoneName(timezone, nowMs), [timezone, dateKey]);

  // --- Broker data / metrics ---------------------------------------------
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
  const { isDemo } = useCtraderSymbols(linkedAccountId);
  const { positions } = useCtraderOpenPositions(linkedAccountId, isDemo);

  const metrics = useMemo(() => {
    const todayKey = dayKeyInTz(nowMs, timezone);
    let usedLoss = 0;
    const closed: Trade[] = [];
    for (const t of trades) {
      if (!t || t.deletedAt || t.result === 'Pending') continue;
      const pnl = Number(t.pnl);
      if (!Number.isFinite(pnl)) continue;
      closed.push(t);
      let isToday = false;
      if (t.date) {
        isToday = t.date === todayKey;
      } else {
        const iso = t.closeTime || t.openTime;
        if (iso) {
          const ms = Date.parse(iso);
          isToday = Number.isFinite(ms) && dayKeyInTz(ms, timezone) === todayKey;
        }
      }
      if (isToday && pnl < 0) usedLoss += -pnl;
    }

    const cap = Math.max(1, cfg.dailyLossLimit);
    const remaining = Math.max(0, cap - usedLoss);
    const usedPct = Math.min(100, (usedLoss / cap) * 100);

    closed.sort((a, b) => tradeTime(a) - tradeTime(b));
    let cum = 0;
    let peak = 0;
    let maxDD = 0;
    for (const t of closed) {
      cum += Number(t.pnl) || 0;
      if (cum > peak) peak = cum;
      const dd = peak - cum;
      if (dd > maxDD) maxDD = dd;
    }
    const base =
      Number(portfolio.startingBalance) > 0
        ? Number(portfolio.startingBalance)
        : Number(userProfile?.initialBalance) || 0;
    const drawdownPct =
      base > 0 ? (maxDD / base) * 100 : peak > 0 ? (maxDD / peak) * 100 : 0;

    const pendingLots = trades.reduce(
      (sum, t) =>
        t && !t.deletedAt && t.result === 'Pending' ? sum + (Number(t.lots) || 0) : sum,
      0,
    );
    const openLots =
      positions.reduce((sum, p) => sum + (Number(p.volume) || 0), 0) + pendingLots;

    return { remaining, usedPct, drawdownPct, openLots };
  }, [
    trades,
    positions,
    timezone,
    nowMs,
    cfg.dailyLossLimit,
    portfolio.startingBalance,
    userProfile?.initialBalance,
  ]);

  const maxLots = (() => {
    const raw = locks.lotGuard?.maxLots;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 2;
  })();

  // --- Session slider -----------------------------------------------------
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [dragging, setDragging] = useState<'start' | 'end' | null>(null);

  useEffect(
    () => () => {
      dragCleanupRef.current?.();
    },
    [],
  );

  const updateFromPointer = useCallback(
    (type: 'start' | 'end', clientX: number) => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
      const snapped = Math.round((ratio * DAY_MINUTES) / SNAP_MIN) * SNAP_MIN;
      const cur = cfgRef.current;
      let start = cur.sessionStart;
      let end = cur.sessionEnd;
      if (type === 'start') {
        start = Math.min(end - MIN_WINDOW, Math.max(0, snapped));
      } else {
        end = Math.max(start + MIN_WINDOW, Math.min(DAY_MINUTES, snapped));
      }
      if (start === cur.sessionStart && end === cur.sessionEnd) return;
      applyCfg({ ...cur, sessionStart: start, sessionEnd: end }, false);
    },
    [applyCfg],
  );

  const startDrag = useCallback(
    (type: 'start' | 'end', e: React.PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      dragCleanupRef.current?.();
      try {
        haptic.selection();
      } catch {}
      setDragging(type);
      updateFromPointer(type, e.clientX);

      const onMove = (ev: PointerEvent) => {
        ev.preventDefault();
        updateFromPointer(type, ev.clientX);
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        dragCleanupRef.current = null;
      };
      const finish = () => {
        cleanup();
        setDragging(null);
        persistCfg(cfgRef.current);
        try {
          haptic.selection();
        } catch {}
      };
      dragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove, { passive: false });
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
    },
    [persistCfg, updateFromPointer],
  );

  const onHandleKeyDown = useCallback(
    (type: 'start' | 'end', e: React.KeyboardEvent) => {
      let delta = 0;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') delta = -SNAP_MIN;
      else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') delta = SNAP_MIN;
      if (!delta) return;
      if (e.shiftKey) delta *= 4;
      e.preventDefault();
      const cur = cfgRef.current;
      let start = cur.sessionStart;
      let end = cur.sessionEnd;
      if (type === 'start') {
        start = clamp(start + delta, 0, end - MIN_WINDOW);
      } else {
        end = clamp(end + delta, start + MIN_WINDOW, DAY_MINUTES);
      }
      if (start === cur.sessionStart && end === cur.sessionEnd) return;
      try {
        haptic.selection();
      } catch {}
      applyCfg({ ...cur, sessionStart: start, sessionEnd: end }, true);
    },
    [applyCfg],
  );

  const applyPreset = (preset: SessionPreset) => {
    try {
      haptic.selection();
    } catch {}
    applyCfg(
      { ...cfgRef.current, sessionStart: preset.start, sessionEnd: preset.end },
      true,
    );
  };

  const toggleDay = (idx: number) => {
    const cur = cfgRef.current;
    const has = cur.days.includes(idx);
    const nextDays = has
      ? cur.days.filter((d) => d !== idx)
      : [...cur.days, idx].sort((a, b) => a - b);
    updateCfg({ days: nextDays });
  };

  // --- Derived session presentation --------------------------------------
  const startPct = (cfg.sessionStart / DAY_MINUTES) * 100;
  const endPct = (cfg.sessionEnd / DAY_MINUTES) * 100;
  const overlapStartPct = (overlapPreset.start / DAY_MINUTES) * 100;
  const nowPct = (nowUtcMinutes / DAY_MINUTES) * 100;

  const overlapVisibleStart = Math.max(overlapPreset.start, cfg.sessionStart);
  const overlapVisibleEnd = Math.min(overlapPreset.end, cfg.sessionEnd);
  const overlapHasBand = overlapVisibleEnd - overlapVisibleStart >= 5;
  const overlapLeftInRange = overlapHasBand
    ? ((overlapVisibleStart - cfg.sessionStart) / (cfg.sessionEnd - cfg.sessionStart)) * 100
    : 0;
  const overlapWidthInRange = overlapHasBand
    ? ((overlapVisibleEnd - overlapVisibleStart) / (cfg.sessionEnd - cfg.sessionStart)) * 100
    : 0;

  const startLabelPct = clamp(startPct, 16, 84);
  const overlapLabelPct = clamp(overlapStartPct, 17, 84);
  const showOverlapLabel = Math.abs(overlapLabelPct - startLabelPct) > 15;

  const weekendLabel = useMemo(() => {
    const hasSat = cfg.days.includes(6);
    const hasSun = cfg.days.includes(0);
    if (!hasSat && !hasSun) return 'Weekends closed';
    if (hasSat && hasSun) return 'Weekends open';
    return 'Custom days';
  }, [cfg.days]);

  const isActiveNow =
    cfg.days.includes(nowUtcDay) &&
    nowUtcMinutes >= cfg.sessionStart &&
    nowUtcMinutes < cfg.sessionEnd;

  const localStartLabel = formatLocalMinutes(cfg.sessionStart, localOffset);
  const localEndLabel = formatLocalMinutes(cfg.sessionEnd, localOffset);

  // --- Editors ------------------------------------------------------------
  const [editor, setEditor] = useState<EditorState>(null);
  const ruleCount = activeTemplate?.items?.length ?? 0;

  const removeSymbol = (symbol: string) => {
    try {
      haptic.selection();
    } catch {}
    updateCfg({ symbols: cfgRef.current.symbols.filter((s) => s !== symbol) });
  };

  const addSymbol = (symbol: string) => {
    const cur = cfgRef.current;
    if (cur.symbols.includes(symbol)) return;
    updateCfg({ symbols: [...cur.symbols, symbol] });
    setEditor(null);
    addToast({ type: 'success', title: `${symbol} added`, message: 'Your agents can trade this symbol.', duration: 2200 });
  };

  // --- Render -------------------------------------------------------------
  const remainingFixed = metrics.remaining.toFixed(2);
  const [remainingWhole, remainingCents] = remainingFixed.split('.');
  const remainingWholeFmt = Number(remainingWhole).toLocaleString('en-US');
  const capFmt = Math.max(1, Math.round(cfg.dailyLossLimit)).toLocaleString('en-US');
  const usedPctRounded = Math.round(metrics.usedPct);
  const exposureMax = formatLotNumber(maxLots);
  const exposureOpen = formatLotNumber(metrics.openLots);

  return (
    <div className="min-h-full bg-black text-white overflow-x-hidden">
      {/* Sticky gradient header */}
      <header
        ref={headerRef}
        className={`sticky top-0 z-40 px-[22px] pt-3 pb-3 border-b transition-colors duration-150 ${
          scrolled ? 'border-white/[0.08]' : 'border-transparent'
        }`}
        style={{ background: HEADER_GRADIENT }}
      >
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-[30px] font-bold tracking-[-0.02em] leading-none text-white">Risk</h1>
          <span className="flex items-center gap-1 h-[25px] px-2.5 rounded-full border border-white/[0.08] bg-white/[0.09] text-[#FF7A45] text-[12.5px] font-medium leading-none">
            <Lock size={11} fill="currentColor" strokeWidth={0} />
            Server-side
          </span>
        </div>
      </header>

      <div className="px-[22px] pt-3 pb-[calc(104px+env(safe-area-inset-bottom,0px))]">
        {/* Daily loss buffer */}
        <Card className="px-[15px] pt-[15px] pb-[15px]">
          <p className="text-[13.5px] leading-[18px] text-[#9C9CA3]">Daily loss buffer</p>
          <div className="mt-1 flex items-baseline tabular-nums">
            <span className="text-[28px] font-bold tracking-[-0.02em] leading-none text-white">
              ${remainingWholeFmt}
            </span>
            <span className="text-[19px] font-bold leading-none text-[#8E8E93]">.{remainingCents}</span>
            <span className="ml-2 text-[13.5px] leading-none text-[#9C9CA3]">left</span>
          </div>
          <div className="mt-3 h-[6px] w-full rounded-full bg-[#2C2C30] overflow-hidden">
            <div
              className="h-full rounded-full bg-[#FF5404] transition-[width] duration-300"
              style={{ width: `${Math.max(metrics.usedPct > 0 ? 2 : 0, metrics.usedPct)}%` }}
            />
          </div>
          <p className="mt-2 text-[11.5px] leading-[15px] text-[#9C9CA3]">
            {usedPctRounded}% of ${capFmt} daily cap
          </p>
          <div className="mt-3 border-t border-white/[0.07] pt-[13px] grid grid-cols-2 gap-3">
            <div>
              <p className="text-[12px] leading-[16px] text-[#9C9CA3]">Drawdown</p>
              <p className="mt-1 text-[14px] leading-[18px] font-medium text-white tabular-nums">
                {metrics.drawdownPct.toFixed(1)}%
                <span className="text-[#9C9CA3] font-normal"> / {formatPctLimit(cfg.maxDrawdownPct)}%</span>
              </p>
            </div>
            <div>
              <p className="text-[12px] leading-[16px] text-[#9C9CA3]">Exposure</p>
              <p className="mt-1 text-[14px] leading-[18px] font-medium text-white tabular-nums">
                {exposureOpen}
                <span className="text-[#9C9CA3] font-normal"> / {exposureMax} lots</span>
              </p>
            </div>
          </div>
        </Card>

        {/* GUARDRAILS */}
        <SectionLabel>Guardrails</SectionLabel>
        <Card className="px-[15px]">
          <button
            type="button"
            onClick={() => {
              try {
                haptic.selection();
              } catch {}
              setEditor({ kind: 'risk' });
            }}
            className="min-h-0 w-full h-[40px] flex items-center justify-between gap-3 text-left active:bg-white/[0.02]"
          >
            <span className="text-[15px] font-medium leading-none text-white">Max risk per trade</span>
            <span className="flex items-center gap-1 text-[15px] leading-none text-[#9C9CA3] tabular-nums">
              {cfg.maxRiskPct.toFixed(1)}%
              <ChevronRight size={16} strokeWidth={2.2} className="text-[#7A7A80]" />
            </span>
          </button>
          <div className="h-[40px] border-t border-white/[0.06] flex items-center justify-between gap-3">
            <span className="text-[15px] font-medium leading-none text-white">Mandatory stop loss</span>
            <Toggle
              checked={cfg.requireStopLoss}
              label="Mandatory stop loss"
              onChange={(next) => updateCfg({ requireStopLoss: next })}
            />
          </div>
          <div className="h-[40px] border-t border-white/[0.06] flex items-center justify-between gap-3">
            <span className="text-[15px] font-medium leading-none text-white">No adding to losers</span>
            <Toggle
              checked={cfg.noMartingale}
              label="No adding to losers"
              onChange={(next) => updateCfg({ noMartingale: next })}
            />
          </div>
          <button
            type="button"
            onClick={() => {
              try {
                haptic.selection();
              } catch {}
              setEditor({ kind: 'rr' });
            }}
            className="min-h-0 w-full h-[40px] border-t border-white/[0.06] flex items-center justify-between gap-3 text-left active:bg-white/[0.02]"
          >
            <span className="text-[15px] font-medium leading-none text-white">Min R:R ratio</span>
            <span className="flex items-center gap-1 text-[15px] leading-none text-[#9C9CA3] tabular-nums">
              1 : {cfg.minRiskReward.toFixed(1)}
              <ChevronRight size={16} strokeWidth={2.2} className="text-[#7A7A80]" />
            </span>
          </button>
        </Card>

        {/* PROTECTION */}
        <SectionLabel>Protection</SectionLabel>
        <Card className="px-[15px]">
          <div className="h-[40px] flex items-center justify-between gap-3">
            <span className="text-[15px] font-medium leading-none text-white">News blackout</span>
            <Toggle
              checked={cfg.newsBlackoutOn}
              label="News blackout"
              onChange={(next) => updateCfg({ newsBlackoutOn: next })}
            />
          </div>
          <button
            type="button"
            onClick={() => {
              try {
                haptic.selection();
              } catch {}
              setEditor({ kind: 'cooldown' });
            }}
            className="min-h-0 w-full h-[40px] border-t border-white/[0.06] flex items-center justify-between gap-3 text-left active:bg-white/[0.02]"
          >
            <span className="text-[15px] font-medium leading-none text-white">Loss cooldown</span>
            <span className="flex items-center gap-1 text-[15px] leading-none text-[#9C9CA3] tabular-nums">
              {cfg.consecutiveLossStop} {cfg.consecutiveLossStop === 1 ? 'loss' : 'losses'} · {cfg.cooldownMinutes}m
              <ChevronRight size={16} strokeWidth={2.2} className="text-[#7A7A80]" />
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              try {
                haptic.selection();
              } catch {}
              onOpenChecklist?.();
            }}
            className="min-h-0 w-full h-[40px] border-t border-white/[0.06] flex items-center justify-between gap-3 text-left active:bg-white/[0.02]"
          >
            <span className="text-[15px] font-medium leading-none text-white">Pre-trade checklist</span>
            <span className="flex items-center gap-1 text-[15px] leading-none text-[#9C9CA3]">
              {ruleCount} {ruleCount === 1 ? 'rule' : 'rules'}
              <ChevronRight size={16} strokeWidth={2.2} className="text-[#7A7A80]" />
            </span>
          </button>
        </Card>

        {/* TRADING SESSIONS */}
        <SectionLabel>Trading sessions</SectionLabel>
        <Card className="px-[15px] pt-[14px] pb-[13px]">
          <p className="text-[14px] leading-[19px] text-[#D2D2D7] truncate">
            {formatUtcMinutes(cfg.sessionStart)} – {formatUtcMinutes(cfg.sessionEnd)} UTC · {weekendLabel}
          </p>

          <div
            ref={trackRef}
            className="relative mt-[15px] h-[16px] select-none"
            style={{ touchAction: 'none' }}
          >
            {/* Base track + closed end caps */}
            <div className="absolute inset-0 rounded-full bg-[#1C1C20] overflow-hidden">
              <div className="absolute left-0 top-0 bottom-0 w-[7.5%] rounded-full bg-[#3A3A3F]" />
              <div className="absolute right-0 top-0 bottom-0 w-[12.5%] rounded-full bg-[#3A3A3F]" />
            </div>

            {/* Active range */}
            <div
              className={`absolute top-0 bottom-0 rounded-full border-[1.5px] bg-[#FF5A1A]/[0.10] transition-shadow duration-150 ${
                dragging
                  ? 'border-[#FF7A45] shadow-[0_0_20px_rgba(255,79,1,0.7),inset_0_0_10px_rgba(255,79,1,0.2)]'
                  : 'border-[#FF5A1A] shadow-[0_0_14px_rgba(255,79,1,0.45),inset_0_0_8px_rgba(255,79,1,0.15)]'
              }`}
              style={{ left: `${startPct}%`, width: `${Math.max(0.5, endPct - startPct)}%` }}
            >
              {overlapHasBand && (
                <div
                  className="absolute top-1/2 -translate-y-1/2 h-[10px] rounded-full pointer-events-none"
                  style={{
                    left: `${overlapLeftInRange}%`,
                    width: `${overlapWidthInRange}%`,
                    background: 'linear-gradient(90deg, #FF6A00 0%, #FF4F01 55%, #E64500 100%)',
                    boxShadow:
                      '0 0 12px rgba(255,90,20,0.9), inset 0 1px 0 rgba(255,255,255,0.28)',
                  }}
                />
              )}
            </div>

            {/* Hour ticks (every 2h) */}
            <div className="absolute inset-0 pointer-events-none">
              {Array.from({ length: 11 }, (_, i) => (i + 1) * 2).map((hour) => (
                <span
                  key={hour}
                  className="absolute top-1/2 -translate-y-1/2 w-px h-[7px] bg-white/[0.09]"
                  style={{ left: `${(hour / 24) * 100}%` }}
                />
              ))}
            </div>

            {/* Live "now" marker */}
            <div
              className="absolute top-[-4px] bottom-[-4px] w-[2px] -translate-x-1/2 rounded-full bg-white/90 shadow-[0_0_6px_rgba(255,255,255,0.85)] pointer-events-none z-20"
              style={{ left: `${nowPct}%` }}
            >
              <span className="absolute -top-[3px] left-1/2 -translate-x-1/2 w-[6px] h-[6px] rounded-full bg-white shadow-[0_0_6px_rgba(255,255,255,0.9)]" />
            </div>

            {/* Drag handles */}
            <div
              role="slider"
              tabIndex={0}
              aria-label="Session start"
              aria-valuemin={0}
              aria-valuemax={cfg.sessionEnd - MIN_WINDOW}
              aria-valuenow={cfg.sessionStart}
              aria-valuetext={`${formatUtcMinutes(cfg.sessionStart)} UTC`}
              onPointerDown={(e) => startDrag('start', e)}
              onKeyDown={(e) => onHandleKeyDown('start', e)}
              className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-[26px] h-[44px] z-30 cursor-ew-resize touch-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[#FF7A45]/70 rounded-full"
              style={{ left: `${startPct}%` }}
            />
            <div
              role="slider"
              tabIndex={0}
              aria-label="Session end"
              aria-valuemin={cfg.sessionStart + MIN_WINDOW}
              aria-valuemax={DAY_MINUTES}
              aria-valuenow={cfg.sessionEnd}
              aria-valuetext={`${formatUtcMinutes(cfg.sessionEnd)} UTC`}
              onPointerDown={(e) => startDrag('end', e)}
              onKeyDown={(e) => onHandleKeyDown('end', e)}
              className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-[26px] h-[44px] z-30 cursor-ew-resize touch-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[#FF7A45]/70 rounded-full"
              style={{ left: `${endPct}%` }}
            />
          </div>

          {/* UTC labels */}
          <div className="relative mt-[10px] h-[14px] text-[11px] leading-[14px] text-[#9C9CA3] tabular-nums">
            <span className="absolute left-0">00:00</span>
            <span
              className="absolute -translate-x-1/2 whitespace-nowrap"
              style={{ left: `${startLabelPct}%` }}
            >
              {formatUtcMinutes(cfg.sessionStart)} UTC
            </span>
            {showOverlapLabel && (
              <span
                className="absolute -translate-x-1/2 whitespace-nowrap"
                style={{ left: `${overlapLabelPct}%` }}
              >
                {formatUtcMinutes(overlapPreset.start)} UTC
              </span>
            )}
            <span className="absolute right-0">00:00 UTC</span>
          </div>

          {/* Local time + live status */}
          <div className="mt-[9px] flex items-center justify-between gap-3 text-[11px] leading-[14px]">
            <span className="text-[#8E8E93] tabular-nums truncate">
              {localStartLabel} – {localEndLabel} {tzLabel}
            </span>
            <span
              className={`flex items-center gap-1.5 font-medium shrink-0 ${
                isActiveNow ? 'text-[#FF7A45]' : 'text-[#8E8E93]'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  isActiveNow
                    ? 'bg-[#FF5A1A] shadow-[0_0_6px_rgba(255,79,1,0.9)]'
                    : 'bg-zinc-600'
                }`}
              />
              {isActiveNow ? 'Active now' : 'Standby'}
            </span>
          </div>

          {/* DST-aware session presets */}
          <div className="mt-[11px] flex items-center gap-1.5">
            {presets.map((preset) => {
              const active = activePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset)}
                  aria-pressed={active}
                  className={`min-h-0 h-[25px] px-2.5 rounded-full text-[10.5px] font-medium border transition-colors ${
                    active
                      ? 'border-[#FF5A1A]/60 bg-[#FF5A1A]/15 text-[#FF8A5C]'
                      : 'border-white/[0.08] bg-white/[0.03] text-[#A1A1A6] active:bg-white/[0.07]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </Card>

        {/* TRADING DAYS */}
        <SectionLabel>Trading days</SectionLabel>
        <Card className="px-[15px] py-[15px]">
          <div className="flex items-center justify-between">
            {DAY_ITEMS.map(({ idx, label, name }) => {
              const on = cfg.days.includes(idx);
              return (
                <button
                  key={idx}
                  type="button"
                  aria-pressed={on}
                  aria-label={name}
                  onClick={() => toggleDay(idx)}
                  className={`min-h-0 w-[37px] h-[37px] rounded-full flex items-center justify-center text-[14px] transition-colors ${
                    on
                      ? 'bg-[#FF4F01] text-white font-semibold shadow-[0_2px_10px_rgba(255,79,1,0.28)]'
                      : 'bg-[#202024] text-[#8A8A90] font-medium'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </Card>

        {/* TRADE LIMITS */}
        <SectionLabel>Trade limits</SectionLabel>
        <Card className="px-[15px]">
          <div className="h-[56px] flex items-center justify-between gap-3">
            <span className="text-[15px] font-medium leading-none text-white">Max trades per day</span>
            <StepperControl
              value={cfg.maxTradesPerDay}
              min={1}
              max={50}
              step={1}
              label="max trades per day"
              onChange={(next) => updateCfg({ maxTradesPerDay: next })}
            />
          </div>
          <div className="h-[56px] border-t border-white/[0.06] flex items-center justify-between gap-3">
            <span className="text-[15px] font-medium leading-none text-white">Auto-close before weekend</span>
            <Toggle
              checked={cfg.weekendClose}
              label="Auto-close before weekend"
              onChange={(next) => updateCfg({ weekendClose: next })}
            />
          </div>
        </Card>

        {/* ALLOWED SYMBOLS */}
        <SectionLabel>Allowed symbols</SectionLabel>
        <Card className="px-[15px] py-[14px]">
          <div className="flex flex-wrap gap-[9px]">
            {cfg.symbols.map((symbol) => (
              <div
                key={symbol}
                className="flex items-center gap-1.5 h-[35px] px-2 rounded-[11px] bg-[#241812] border border-[#6E3524]"
              >
                <CurrencyPairIcon pair={symbol} compact className="w-[30px] h-[24px]" />
                <span className="text-[14px] font-semibold tracking-tight text-white leading-none">
                  {symbol}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${symbol}`}
                  onClick={() => removeSymbol(symbol)}
                  className="min-h-0 w-[18px] h-[18px] ml-0.5 flex items-center justify-center text-[#9C9CA3] shrink-0 active:text-white"
                >
                  <X size={14} strokeWidth={2.1} />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => {
                try {
                  haptic.selection();
                } catch {}
                setEditor({ kind: 'addSymbol' });
              }}
              className="min-h-0 h-[35px] min-w-[132px] px-2.5 rounded-[11px] border border-dashed border-white/[0.22] flex items-center justify-center gap-1.5 text-[14px] font-medium text-[#9C9CA3] active:bg-white/[0.03]"
            >
              <Plus size={15} strokeWidth={2.1} />
              Add Symbol
            </button>
          </div>
        </Card>

        {/* Freeze / resume */}
        <button
          type="button"
          disabled={freezeBusy}
          onClick={() => {
            if (isFrozen) {
              void setFrozenState(false);
            } else {
              try {
                haptic.selection();
              } catch {}
              setFreezeConfirmOpen(true);
            }
          }}
          className="mt-[22px] w-full min-h-0 h-[54px] rounded-[18px] bg-[#141416] border border-white/[0.08] flex items-center justify-center gap-2 active:scale-[0.995] transition-transform disabled:opacity-60"
        >
          {isFrozen ? (
            <>
              <Flame size={17} fill="#FF4F01" className="text-[#FF4F01]" strokeWidth={1.5} />
              <span className="text-[15px] font-semibold text-[#FF4F01]">Resume agents</span>
            </>
          ) : (
            <>
              <span className="relative flex items-center text-[#FF4A3D]">
                <Lock size={16} strokeWidth={2.2} />
                <TriangleAlert size={9} strokeWidth={2.6} className="absolute -right-1.5 -bottom-1" />
              </span>
              <span className="text-[15px] font-semibold text-[#FF4A3D]">Freeze all &amp; flatten</span>
            </>
          )}
        </button>
        {isFrozen && frozenAt && (
          <p className="mt-2 text-center text-[11px] text-[#8E8E93]">
            Frozen {new Date(frozenAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </p>
        )}
      </div>

      {/* Editors */}
      {editor?.kind === 'risk' && (
        <NumberEditorSheet
          title="Max risk per trade"
          subtitle="Percentage of account balance risked on a single position."
          value={cfg.maxRiskPct}
          min={0.1}
          max={10}
          step={0.1}
          decimals={1}
          suffix="%"
          presets={[
            { label: '0.5%', value: 0.5 },
            { label: '1.0%', value: 1 },
            { label: '1.5%', value: 1.5 },
            { label: '2.0%', value: 2 },
          ]}
          onClose={() => setEditor(null)}
          onSave={(value) => {
            updateCfg({ maxRiskPct: value });
            setEditor(null);
          }}
        />
      )}
      {editor?.kind === 'rr' && (
        <NumberEditorSheet
          title="Min R:R ratio"
          subtitle="Minimum reward per 1 unit of risk required to enter."
          value={cfg.minRiskReward}
          min={0.5}
          max={10}
          step={0.1}
          decimals={1}
          suffix="R"
          presets={[
            { label: '1 : 1.5', value: 1.5 },
            { label: '1 : 2.0', value: 2 },
            { label: '1 : 2.5', value: 2.5 },
            { label: '1 : 3.0', value: 3 },
          ]}
          onClose={() => setEditor(null)}
          onSave={(value) => {
            updateCfg({ minRiskReward: value });
            setEditor(null);
          }}
        />
      )}
      {editor?.kind === 'cooldown' && (
        <CooldownEditorSheet
          losses={cfg.consecutiveLossStop}
          minutes={cfg.cooldownMinutes}
          onClose={() => setEditor(null)}
          onSave={(losses, minutes) => {
            updateCfg({ consecutiveLossStop: losses, cooldownMinutes: minutes });
            setEditor(null);
          }}
        />
      )}
      {editor?.kind === 'addSymbol' && (
        <AddSymbolSheet
          existing={cfg.symbols}
          onClose={() => setEditor(null)}
          onAdd={addSymbol}
        />
      )}

      <ConfirmationModal
        isOpen={freezeConfirmOpen}
        title="Freeze all & flatten?"
        description="This blocks every new entry from your agents and activates the kill switch. Existing stop-loss and take-profit orders stay active."
        confirmText="Freeze & flatten"
        cancelText="Cancel"
        variant="danger"
        isDarkMode={true}
        onConfirm={() => {
          setFreezeConfirmOpen(false);
          void setFrozenState(true);
        }}
        onCancel={() => setFreezeConfirmOpen(false)}
      />
    </div>
  );
};

export default AgentRiskView;
