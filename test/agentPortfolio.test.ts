import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();

vi.mock('../lib/supabase', () => ({
  supabase: { rpc: (...args: unknown[]) => rpc(...args) },
}));

import {
  classifyAgentAuditRow,
  filterAgentActivity,
  collectAgentActivity,
  type AgentAuditRow,
} from '../lib/agentActivity';
import {
  fetchActiveBoundKeyCounts,
  activeBoundKeysForPortfolio,
  isKeyExpiringSoon,
  isKeyExpired,
  notifyAgentKeysChanged,
  subscribeAgentKeysChanged,
  type ApiKeyRow,
} from '../lib/agentKeys';
import { buildAgentGuide } from '../lib/agentGuide';

const row = (overrides: Partial<AgentAuditRow> = {}): AgentAuditRow => ({
  id: 1,
  created_at: '2026-12-28T10:00:00.000Z',
  method: 'GET',
  path: '/v1/trades',
  status: 200,
  duration_ms: 12,
  ...overrides,
});

const key = (overrides: Partial<ApiKeyRow> = {}): ApiKeyRow => ({
  id: 'k1',
  name: 'Agent key',
  key_prefix: 'jfx_pat_abc',
  scopes: ['trades:read', 'trades:write'],
  last_used_at: null,
  expires_at: null,
  created_at: '2026-12-01T00:00:00.000Z',
  status: 'active',
  revoked_at: null,
  portfolio_id: 'agent-1',
  ...overrides,
});

describe('classifyAgentAuditRow', () => {
  it('drops candle polls and successful reads', () => {
    expect(classifyAgentAuditRow(row({ path: '/api/ctrader/candles' }))).toBeNull();
    expect(classifyAgentAuditRow(row({ method: 'POST', path: '/api/ctrader/candles', status: 200 }))).toBeNull();
    expect(classifyAgentAuditRow(row({ method: 'GET', path: '/v1/trades', status: 200 }))).toBeNull();
    expect(classifyAgentAuditRow(row({ method: 'GET', path: '/v1/portfolios', status: 200 }))).toBeNull();
  });

  it('labels journal trade writes with friendly text', () => {
    expect(classifyAgentAuditRow(row({ method: 'POST', path: '/v1/trades', status: 201 }))).toMatchObject({
      kind: 'trade-log',
      label: 'Trade logged',
      failed: false,
    });
    expect(classifyAgentAuditRow(row({ method: 'PATCH', path: '/v1/trades/abc', status: 200 }))).toMatchObject({
      kind: 'trade-update',
      label: 'Trade updated',
    });
    expect(classifyAgentAuditRow(row({ method: 'DELETE', path: '/v1/trades/abc', status: 200 }))).toMatchObject({
      kind: 'trade-delete',
      label: 'Trade deleted',
    });
  });

  it('labels failed trade attempts', () => {
    expect(classifyAgentAuditRow(row({ method: 'POST', path: '/v1/trades', status: 409 }))).toMatchObject({
      kind: 'failure',
      label: 'Failed to log trade',
      failed: true,
    });
  });

  it('labels broker trade actions and failures', () => {
    expect(classifyAgentAuditRow(row({ method: 'POST', path: '/api/ctrader/trade', status: 200 }))).toMatchObject({
      kind: 'broker-trade',
      label: 'Broker trade action',
    });
    expect(classifyAgentAuditRow(row({ method: 'POST', path: '/api/ctrader/trade', status: 409 }))).toMatchObject({
      kind: 'failure',
      label: 'Broker trade action failed',
    });
    expect(classifyAgentAuditRow(row({ method: 'GET', path: '/api/ctrader/trade', status: 409 }))).toMatchObject({
      kind: 'failure',
      label: 'Broker request failed',
    });
  });

  it('keeps non-trade failures but drops non-trade successes', () => {
    expect(classifyAgentAuditRow(row({ method: 'POST', path: '/v1/notes', status: 200 }))).toBeNull();
    expect(classifyAgentAuditRow(row({ method: 'POST', path: '/v1/locks/p1', status: 403 }))).toMatchObject({
      kind: 'failure',
      label: 'Trading lock request failed',
    });
  });

  it('filters rows in order', () => {
    const items = filterAgentActivity([
      row({ id: 1, path: '/api/ctrader/candles' }),
      row({ id: 2, method: 'POST', path: '/v1/trades', status: 201 }),
      row({ id: 3, method: 'GET', path: '/v1/trades' }),
    ]);
    expect(items.map(i => i.id)).toEqual(['2']);
  });
});

describe('collectAgentActivity', () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it('paginates past noise until the visible target is met', async () => {
    rpc
      .mockResolvedValueOnce({
        data: [
          row({ id: 10, created_at: '2026-12-28T10:00:00.000Z', path: '/api/ctrader/candles' }),
          row({ id: 11, created_at: '2026-12-28T09:59:00.000Z', method: 'GET' }),
        ],
        error: null,
      })
      .mockResolvedValueOnce({
        data: [row({ id: 12, created_at: '2026-12-28T09:58:00.000Z', method: 'POST', status: 201 })],
        error: null,
      });

    const result = await collectAgentActivity('agent-1', { target: 1, rawLimit: 2, maxPages: 3 });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ id: '12', label: 'Trade logged' });
    expect(result.cursor).toBe('2026-12-28T09:58:00.000Z');
    expect(rpc).toHaveBeenNthCalledWith(1, 'list_portfolio_agent_activity', {
      p_portfolio_id: 'agent-1',
      p_limit: 2,
      p_before: null,
    });
    expect(rpc).toHaveBeenNthCalledWith(2, 'list_portfolio_agent_activity', {
      p_portfolio_id: 'agent-1',
      p_limit: 2,
      p_before: '2026-12-28T09:59:00.000Z',
    });
    expect(result.hasMore).toBe(false);
  });

  it('reports hasMore when the page was full and target not met', async () => {
    rpc.mockResolvedValueOnce({
      data: [
        row({ id: 1, path: '/api/ctrader/candles' }),
        row({ id: 2, path: '/api/ctrader/candles' }),
      ],
      error: null,
    });
    const result = await collectAgentActivity('agent-1', { target: 1, rawLimit: 2, maxPages: 1 });
    expect(result.items).toEqual([]);
    expect(result.hasMore).toBe(true);
  });
});

describe('agentKeys helpers', () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it('counts only active bound keys per portfolio', async () => {
    rpc.mockResolvedValueOnce({
      data: [
        key({ id: 'a', portfolio_id: 'p1' }),
        key({ id: 'b', portfolio_id: 'p1' }),
        key({ id: 'c', portfolio_id: 'p2', status: 'revoked' }),
        key({ id: 'd', portfolio_id: null }),
      ],
      error: null,
    });
    await expect(fetchActiveBoundKeyCounts()).resolves.toEqual({ p1: 2 });
  });

  it('returns bound keys sorted by most recently used', () => {
    const keys = [
      key({ id: 'old', last_used_at: '2026-12-01T00:00:00.000Z' }),
      key({ id: 'other', portfolio_id: 'p2', last_used_at: '2026-12-28T00:00:00.000Z' }),
      key({ id: 'new', last_used_at: '2026-12-27T00:00:00.000Z' }),
      key({ id: 'never', last_used_at: null }),
      key({ id: 'revoked', status: 'revoked', last_used_at: '2026-12-28T01:00:00.000Z' }),
    ];
    expect(activeBoundKeysForPortfolio(keys, 'agent-1').map(k => k.id)).toEqual(['new', 'old', 'never']);
    expect(activeBoundKeysForPortfolio(keys, null)).toEqual([]);
  });

  it('detects expiring and expired keys', () => {
    const now = Date.parse('2026-12-28T00:00:00.000Z');
    expect(isKeyExpiringSoon({ expires_at: '2026-12-30T00:00:00.000Z' }, undefined, now)).toBe(true);
    expect(isKeyExpiringSoon({ expires_at: '2027-01-10T00:00:00.000Z' }, undefined, now)).toBe(false);
    expect(isKeyExpiringSoon({ expires_at: null }, undefined, now)).toBe(false);
    expect(isKeyExpired({ expires_at: '2026-12-27T00:00:00.000Z' }, now)).toBe(true);
    expect(isKeyExpired({ expires_at: '2026-12-29T00:00:00.000Z' }, now)).toBe(false);
  });

  it('notifies and unsubscribes key-change listeners', () => {
    const fn = vi.fn();
    const unsubscribe = subscribeAgentKeysChanged(fn);
    notifyAgentKeysChanged();
    expect(fn).toHaveBeenCalledTimes(1);
    unsubscribe();
    notifyAgentKeysChanged();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('buildAgentGuide', () => {
  it('omits the bound section for unbound keys', () => {
    const guide = buildAgentGuide();
    expect(guide).not.toContain('Bound Agent Portfolio');
    expect(guide).toContain('JFX_KEY');
  });

  it('prepends scoping rules for bound portfolios', () => {
    const guide = buildAgentGuide({ portfolioId: 'agent-1', portfolioName: 'Agent 2' });
    expect(guide).toContain('Bound Agent Portfolio');
    expect(guide).toContain('Agent 2');
    expect(guide).toContain('agent-1');
    expect(guide).toContain('403 portfolio_scope_mismatch');
    expect(guide).toContain('409 agent_portfolio_no_broker_account');
    expect(guide).toContain('Idempotency-Key');
  });
});
