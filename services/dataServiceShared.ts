/**
 * Shared pure/helpers layer extracted from dataService.ts: DB-error
 * classification, trade list column sets, load-error state, and the
 * localStorage portfolio-assignment overlay. dataService.ts re-exports
 * the public names so existing imports are unchanged.
 */
import { persistentGetSync, persistentSet, persistentRemove } from '../lib/persistentStore';
import type { ChecklistTemplate, Trade } from '../types';

/** Cloud mirror of the user's discipline state (checklist templates). */
export interface DisciplineSettings {
  checklistTemplates: ChecklistTemplate[];
  activeChecklistTemplateId: string;
}

export const toFiniteNumber = (value: unknown, fallback = 0): number => {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
};

export const toStringArray = (value: unknown, fallback: string[] = []): string[] => {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : fallback;
};

export const toSafeString = (value: unknown, fallback = ''): string => {
  return typeof value === 'string' ? value : fallback;
};

export const sanitizeTimestamp = (value: unknown): string | null => {
  if (!value || typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const timestamp = Date.parse(trimmed);
  if (isNaN(timestamp)) return null;
  return new Date(timestamp).toISOString();
};

/**
 * Foreign-key rejection on portfolio_id (e.g. a stray
 * trades_portfolio_id_fkey pointing at a portfolios table that doesn't
 * hold client-generated ids like 'default' or local UUIDs).
 * portfolio_id is plain text by design — no FK must exist — so the fix is
 * to strip it and retry, keeping the localStorage overlay as the assignment.
 */
export const isPortfolioFkViolation = (error: any): boolean => {
  if (!error) return false;
  const code = String((error as any).code || '');
  const msg = String(
    (error as any).message || (error as any).details || (error as any).hint || ''
  ).toLowerCase();
  return code === '23503' && msg.includes('portfolio');
};

export const stripPortfolioId = <T extends Record<string, any>>(data: T): T => {
  if (data && typeof data === 'object' && 'portfolio_id' in data) {
    const { portfolio_id: _drop, ...rest } = data;
    return rest as T;
  }
  return data;
};

export const extractMissingColumnName = (error: any): string | null => {
  if (!error) return null;
  const message = String(error.message || error.details || error.hint || '');
  const status = Number(error.status || error.statusCode || 0);
  const code = String(error.code || '');

  const isColumnError =
    code === '42703' ||
    code === 'PGRST204' ||
    code === 'PGRST200' ||
    status === 400 ||
    message.toLowerCase().includes('column') ||
    message.toLowerCase().includes('schema cache');

  if (!isColumnError) return null;

  const patterns = [
    // Postgres 42703 passthrough: `column trades.commissions does not exist`
    // (optionally quoted, optionally table-prefixed) — must come before the
    // generic catch-alls below so we get the column, not the table name.
    /column\s+(.+?)\s+does not exist/i,
    /Could not find the '([^']+)' column/i,
    /column "([^"]+)" of relation/i,
    /column "([^"]+)" does not exist/i,
    /column "([^"]+)"/i,
    /column ([a-zA-Z0-9_]+) of/i,
    /'([^']+)' column/i,
    /relation [^ ]+ does not have a column ([a-zA-Z0-9_]+)/i
  ];

  for (const pattern of patterns) {
    const match = message.match(pattern);
    if (match && match[1]) {
      // Normalize `"trades"."commissions"` / `trades.commissions` → `commissions`
      // so callers can compare against bare snake_case column keys.
      return match[1].replace(/["']/g, '').trim().split('.').pop() || null;
    }
  }

  return null;
};

// Journal list queries omit the heavy chart_candles payload; chart data is
// loaded lazily per trade via getTradeChartCandles when a chart is opened.
export const TRADE_LIST_COLUMNS = [
  'id', 'ticket_id', 'pair', 'asset_type', 'date', 'time', 'session', 'direction',
  'entry_price', 'exit_price', 'stop_loss', 'take_profit', 'lots', 'result', 'pnl',
  'commissions', 'fees', 'swap', 'rr', 'rating', 'tags', 'notes', 'emotions',
  'plan_adherence', 'trading_mistake', 'mindset', 'exit_comment', 'voice_note',
  'open_time', 'close_time', 'before_screenshot', 'after_screenshot', 'setup_id',
  'setup_name', 'deleted_at', 'chart_timeframe', 'updated_at', 'portfolio_id',
].join(',');
// Fallback column list for bulletproof reads (see getTrades).
export const TRADE_LIST_COLUMNS_WITHOUT_PORTFOLIO = TRADE_LIST_COLUMNS.split(',').filter(c => c !== 'portfolio_id').join(',');
// Discipline engine columns (migration 20260921). Appended last so the
// pre-migration fallback below can strip exactly these.
export const DISCIPLINE_COLUMNS = [
  'checklist_template_id', 'checklist_checks', 'adherence_rate', 'execution_grade', 'behavior_tags',
];
export const TRADE_LIST_COLUMNS_WITH_DISCIPLINE = [...TRADE_LIST_COLUMNS.split(','), ...DISCIPLINE_COLUMNS].join(',');

// Last getTrades failure (null on success). Surfaced in Diagnostics so a
// silently-empty History is always explainable. Module-level by design:
// dataService is a singleton.
let lastTradesLoadError: string | null = null;
export const setLastTradesLoadError = (msg: string | null) => { lastTradesLoadError = msg; };
export const getLastTradesLoadError = (): string | null => lastTradesLoadError;

export const tradePortfolioKey = (userId: string) => `jfx_trade_portfolios_${userId}`;

export const getTradePortfolioKey = tradePortfolioKey;

export const readTradePortfolioOverlay = (userId: string): Record<string, string> => {
  try {
    if (typeof window === 'undefined') return {};
    // Sync mirror (localStorage + in-memory) — hydrated from native
    // Preferences at boot via hydrateUserKeysFromNative. Never async here:
    // this runs per-row during getTrades mapping.
    const raw = persistentGetSync(tradePortfolioKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
};

export const writeTradePortfolioOverlay = (userId: string, tradeId: string, portfolioId: string) => {
  writeTradePortfolioOverlays(userId, { [tradeId]: portfolioId });
};

/** Bulk version: one localStorage read-modify-write for many assignments. */
export const writeTradePortfolioOverlays = (userId: string, entries: Record<string, string>) => {
  try {
    if (typeof window === 'undefined' || !userId) return;
    const overlay = readTradePortfolioOverlay(userId);
    let touched = false;
    for (const [tradeId, portfolioId] of Object.entries(entries)) {
      if (tradeId && portfolioId) {
        overlay[tradeId] = portfolioId;
        touched = true;
      }
    }
    if (!touched) return;
    const keys = Object.keys(overlay).slice(-2000);
    const capped: Record<string, string> = {};
    for (const k of keys) capped[k] = overlay[k];
    // Dual-write: sync mirror + durable native copy (survives APK restarts).
    persistentSet(tradePortfolioKey(userId), JSON.stringify(capped));
  } catch { /* storage blocked — non-fatal */ }
};

/** Remove overlay assignments (e.g. after bulk delete) in one write. */
export const removeTradePortfolioOverlays = (userId: string, tradeIds: string[]) => {
  try {
    if (typeof window === 'undefined' || !userId || tradeIds.length === 0) return;
    const overlay = readTradePortfolioOverlay(userId);
    let touched = false;
    for (const id of tradeIds) {
      if (id in overlay) {
        delete overlay[id];
        touched = true;
      }
    }
    if (!touched) return;
    persistentSet(tradePortfolioKey(userId), JSON.stringify(overlay));
  } catch { /* storage blocked — non-fatal */ }
};

export const reassignTradePortfolioOverlay = (userId: string, fromPortfolioId: string, toPortfolioId: string) => {
  try {
    if (typeof window === 'undefined' || !userId || !fromPortfolioId) return;
    const overlay = readTradePortfolioOverlay(userId);
    let modified = false;
    for (const [tradeId, pid] of Object.entries(overlay)) {
      if (pid === fromPortfolioId) {
        overlay[tradeId] = toPortfolioId;
        modified = true;
      }
    }
    if (modified) {
      persistentSet(tradePortfolioKey(userId), JSON.stringify(overlay));
    }
  } catch { /* ignore */ }
};

export const clearTradePortfolioOverlayForPortfolio = (userId: string, portfolioId: string) => {
  try {
    if (typeof window === 'undefined' || !userId || !portfolioId) return;
    const overlay = readTradePortfolioOverlay(userId);
    let modified = false;
    for (const [tradeId, pid] of Object.entries(overlay)) {
      if (pid === portfolioId) {
        delete overlay[tradeId];
        modified = true;
      }
    }
    if (modified) {
      persistentSet(tradePortfolioKey(userId), JSON.stringify(overlay));
    }
  } catch { /* ignore */ }
};

export const withClientPortfolio = <T extends Trade>(trade: T, portfolioId?: string): T => {
  if (portfolioId) (trade as Trade).portfolio_id = portfolioId;
  return trade;
};

/**
 * Canonical test to determine if a trade belongs to a given portfolio.
 * - 'all': matches every trade.
 * - Default portfolio ('default' or defaultPortfolioId UUID): matches trades with
 *   no portfolio_id, 'default', or defaultPortfolioId.
 * - Custom portfolio: matches trades whose portfolio_id strictly matches targetPortfolioId.
 */
export const isTradeInPortfolio = (
  tradePortfolioId: string | null | undefined,
  targetPortfolioId: string | null | undefined,
  defaultPortfolioId: string | null | undefined
): boolean => {
  if (!targetPortfolioId || targetPortfolioId === 'all') return true;

  const defId = defaultPortfolioId || 'default';
  const isTargetDefault = targetPortfolioId === 'default' || targetPortfolioId === defId;
  const isTradeDefault = !tradePortfolioId || tradePortfolioId === 'default' || tradePortfolioId === defId;

  if (isTargetDefault) {
    return isTradeDefault;
  }
  return tradePortfolioId === targetPortfolioId;
};
