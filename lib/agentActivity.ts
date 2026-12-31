import { supabase } from './supabase';

/** Row shape returned by `list_portfolio_agent_activity`. */
export interface AgentAuditRow {
  id: number | string;
  created_at: string;
  method: string;
  path: string;
  status: number;
  duration_ms: number;
}

export type AgentActivityKind =
  | 'broker-trade'
  | 'trade-log'
  | 'trade-update'
  | 'trade-delete'
  | 'failure';

export interface AgentActivityItem {
  id: string;
  createdAt: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  failed: boolean;
  kind: AgentActivityKind;
  label: string;
}

const CANDLE_PATH_RE = /(?:^|\/)candles(?:\/|$)/i;
const BROKER_TRADE_RE = /^\/api\/ctrader\/trade(?:\/|$)/;
const V1_TRADES_RE = /^\/v1\/trades(?:\/([^/]+))?\/?$/;

const isCandlePath = (path: string): boolean => CANDLE_PATH_RE.test(path || '');

const failureLabelForPath = (path: string): string => {
  if (/^\/api\/ctrader\//.test(path)) return 'Broker request failed';
  if (/^\/v1\/locks(?:\/|$)/.test(path)) return 'Trading lock request failed';
  if (/^\/v1\/checklists(?:\/|$)/.test(path)) return 'Checklist request failed';
  if (/^\/v1\/notes(?:\/|$)/.test(path)) return 'Note request failed';
  if (/^\/v1\/portfolios(?:\/|$)/.test(path)) return 'Portfolio request failed';
  if (/^\/v1\/positions(?:\/|$)/.test(path)) return 'Position request failed';
  if (/^\/v1\/calendar(?:\/|$)/.test(path)) return 'Calendar request failed';
  if (/^\/v1\/analytics(?:\/|$)/.test(path)) return 'Analytics request failed';
  if (/^\/v1\/me(?:\/|$)/.test(path)) return 'Profile request failed';
  return 'Agent request failed';
};

/**
 * Turn one audit row into a feed item, or `null` when the row is noise.
 *
 * The feed keeps trade actions (journal writes and broker trade commands) and
 * failed attempts only: successful reads/polls and every candle call are
 * dropped so the feed stays legible. Audit rows do not carry the broker
 * action name, so `/api/ctrader/trade` writes get a generic broker label.
 */
export const classifyAgentAuditRow = (row: AgentAuditRow): AgentActivityItem | null => {
  const method = String(row.method || 'GET').toUpperCase();
  const path = String(row.path || '');
  const status = Number(row.status);
  const failed = !Number.isFinite(status) || status >= 400;
  const base = {
    id: String(row.id ?? `${row.created_at}:${path}:${status}`),
    createdAt: String(row.created_at || ''),
    method,
    path,
    status: Number.isFinite(status) ? status : 0,
    durationMs: Number(row.duration_ms) || 0,
    failed,
  };

  // Candle fetches are high-frequency polls; never show them in the feed.
  if (isCandlePath(path)) return null;

  if (BROKER_TRADE_RE.test(path)) {
    if (method === 'GET') {
      if (!failed) return null;
      return { ...base, kind: 'failure', label: 'Broker request failed' };
    }
    return {
      ...base,
      kind: failed ? 'failure' : 'broker-trade',
      label: failed ? 'Broker trade action failed' : 'Broker trade action',
    };
  }

  const tradesMatch = V1_TRADES_RE.exec(path);
  if (tradesMatch) {
    if (method === 'POST') {
      return {
        ...base,
        kind: failed ? 'failure' : 'trade-log',
        label: failed ? 'Failed to log trade' : 'Trade logged',
      };
    }
    if (method === 'PATCH' || method === 'PUT') {
      return {
        ...base,
        kind: failed ? 'failure' : 'trade-update',
        label: failed ? 'Failed to update trade' : 'Trade updated',
      };
    }
    if (method === 'DELETE') {
      return {
        ...base,
        kind: failed ? 'failure' : 'trade-delete',
        label: failed ? 'Failed to delete trade' : 'Trade deleted',
      };
    }
    if (method === 'GET') {
      if (!failed) return null;
      return { ...base, kind: 'failure', label: 'Trade request failed' };
    }
    return {
      ...base,
      kind: failed ? 'failure' : 'trade-update',
      label: failed ? 'Trade request failed' : 'Trade request',
    };
  }

  // Successful non-trade writes (notes, checklists, locks) are not trade
  // activity; their failures still matter so the user sees rejected attempts.
  if (!failed) return null;
  return { ...base, kind: 'failure', label: failureLabelForPath(path) };
};

export const filterAgentActivity = (rows: AgentAuditRow[]): AgentActivityItem[] => {
  const out: AgentActivityItem[] = [];
  for (const row of rows) {
    const item = classifyAgentAuditRow(row);
    if (item) out.push(item);
  }
  return out;
};

export const fetchPortfolioAgentActivityPage = async (
  portfolioId: string,
  limit: number,
  before: string | null,
): Promise<AgentAuditRow[]> => {
  const { data, error } = await supabase.rpc('list_portfolio_agent_activity', {
    p_portfolio_id: portfolioId,
    p_limit: limit,
    p_before: before,
  });
  if (error) throw new Error(error.message || 'Failed to load agent activity.');
  return (data ?? []) as AgentAuditRow[];
};

export interface CollectActivityOptions {
  before?: string | null;
  /** How many visible (filtered) items to gather per call. */
  target?: number;
  /** Raw audit rows requested per RPC call (server caps at 100). */
  rawLimit?: number;
  /** Guard against endless scan loops when the key is polling reads. */
  maxPages?: number;
}

export interface CollectActivityResult {
  items: AgentActivityItem[];
  /** Timestamp cursor to pass as `before` on the next call. */
  cursor: string | null;
  hasMore: boolean;
}

/**
 * Fetch raw audit pages until `target` visible trade rows are collected.
 * This keeps "last 20 + load more" honest even when the feed has to skip
 * many read/candle poll rows between trade actions.
 */
export const collectAgentActivity = async (
  portfolioId: string,
  options: CollectActivityOptions = {},
): Promise<CollectActivityResult> => {
  const target = Math.max(1, options.target ?? 20);
  const rawLimit = Math.max(1, Math.min(options.rawLimit ?? 100, 100));
  const maxPages = Math.max(1, options.maxPages ?? 6);
  let cursor: string | null = options.before ?? null;
  const items: AgentActivityItem[] = [];
  let hasMore = false;

  for (let page = 0; page < maxPages; page++) {
    const rows = await fetchPortfolioAgentActivityPage(portfolioId, rawLimit, cursor);
    if (rows.length > 0) {
      cursor = rows[rows.length - 1].created_at;
      items.push(...filterAgentActivity(rows));
    }
    hasMore = rows.length >= rawLimit;
    if (!hasMore || items.length >= target) break;
  }

  return { items, cursor, hasMore };
};
