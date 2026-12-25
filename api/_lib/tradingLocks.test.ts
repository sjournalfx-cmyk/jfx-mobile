import { describe, expect, it } from 'vitest';
import {
  evaluateLocks,
  isRuleActive,
  matchPortfoliosForAccount,
  normalizeLockDoc,
  pendingChangeElapsed,
} from './tradingLocks';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const acct = (id: string | number) => [{ provider: 'ctrader', externalAccountId: String(id) }];

describe('matchPortfoliosForAccount', () => {
  it('returns empty when nothing is linked', () => {
    expect(matchPortfoliosForAccount([], 123)).toEqual([]);
    expect(
      matchPortfoliosForAccount([{ id: 'p1', accounts: acct(999) }], 123)
    ).toEqual([]);
    expect(
      matchPortfoliosForAccount([{ id: 'p1', accounts: [{ provider: 'mt5', externalAccountId: '123' }] }], 123)
    ).toEqual([]);
  });

  it('matches with string/number coercion', () => {
    const rows = [{ id: 'p1', name: 'Main', accounts: acct(123) }];
    expect(matchPortfoliosForAccount(rows, 123).map((b) => b.id)).toEqual(['p1']);
    expect(matchPortfoliosForAccount(rows, '123' as any).map((b) => b.id)).toEqual(['p1']);
  });

  it('orders live before archived, default first, then oldest', () => {
    const rows = [
      { id: 'arch', accounts: acct(7), is_archived: true, created_at: '2024-01-01' },
      { id: 'new', accounts: acct(7), created_at: '2026-01-01' },
      { id: 'old', accounts: acct(7), created_at: '2025-01-01' },
      { id: 'def', accounts: acct(7), is_default: true, created_at: '2026-06-01' },
    ];
    expect(matchPortfoliosForAccount(rows, 7).map((b) => b.id)).toEqual([
      'def',
      'old',
      'new',
      'arch',
    ]);
  });

  it('keeps archived rows visible (caller filters) with flags parsed', () => {
    const rows = [{ id: 'p1', accounts: acct(5), is_archived: true, is_default: true }];
    expect(matchPortfoliosForAccount(rows, 5)).toEqual([
      { id: 'p1', name: null, isDefault: true, isArchived: true, createdAt: null },
    ]);
  });
});

describe('server pendingChange semantics', () => {
  const now = new Date('2026-01-15T12:00:00.000Z').getTime();

  it('an elapsed pending loosen binds after normalization', () => {
    const doc = {
      maxTrades: {
        enabled: true,
        maxPerDay: 2,
        pendingChange: { value: { maxPerDay: 5 }, requestedAt: new Date(now - DAY - HOUR).toISOString() },
      },
    };
    const norm = normalizeLockDoc(doc as any, now);
    expect(norm.maxTrades).toMatchObject({ enabled: true, maxPerDay: 5, pendingChange: null });
  });

  it('a pending loosen that has NOT elapsed keeps enforcing the old limit', () => {
    const doc = {
      maxTrades: {
        enabled: true,
        maxPerDay: 2,
        pendingChange: { value: { maxPerDay: 5 }, requestedAt: new Date(now - HOUR).toISOString() },
      },
    };
    const norm = normalizeLockDoc(doc as any, now);
    expect(norm.maxTrades).toMatchObject({ enabled: true, maxPerDay: 2 }); // old limit still binds
    expect(norm.maxTrades?.pendingChange).not.toBeNull();
    expect(evaluateLocks(doc as any, { symbolId: null, volumeLots: 1, fillsToday: 2 }, now).allowed).toBe(false);
  });

  it('an expired cooling countdown normalizes to disabled', () => {
    const doc = {
      maxTrades: { enabled: true, maxPerDay: 2, unlockRequestedAt: new Date(now - DAY).toISOString() },
    };
    const norm = normalizeLockDoc(doc as any, now);
    expect(norm.maxTrades).toMatchObject({ enabled: false, unlockRequestedAt: null });
    expect(evaluateLocks(doc as any, { symbolId: null, volumeLots: 1, fillsToday: 99 }, now).allowed).toBe(true);
  });

  it('a cooling rule keeps enforcing until the countdown elapses', () => {
    const doc = {
      maxTrades: { enabled: true, maxPerDay: 2, unlockRequestedAt: new Date(now - DAY - HOUR).toISOString() },
    };
    const norm = normalizeLockDoc(doc as any, now);
    expect(isRuleActive(norm.maxTrades as any, now)).toBe(false);
  });

  it('a queued whitelist change never empties an active rule', () => {
    const doc = {
      pairWhitelist: {
        enabled: true,
        symbolIds: [1, 2],
        pendingChange: { value: { symbolIds: [] }, requestedAt: new Date(now - DAY - HOUR).toISOString() },
      },
    };
    const norm = normalizeLockDoc(doc as any, now);
    expect(norm.pairWhitelist?.symbolIds).toEqual([1, 2]);
  });

  it('pendingChangeElapsed ignores malformed and future timestamps', () => {
    expect(pendingChangeElapsed(null as any, now)).toBe(false);
    expect(pendingChangeElapsed({ requestedAt: 'garbage' }, now)).toBe(false);
    expect(pendingChangeElapsed({ requestedAt: new Date(now + HOUR).toISOString() }, now)).toBe(false);
    expect(pendingChangeElapsed({ requestedAt: new Date(now - DAY - HOUR).toISOString() }, now)).toBe(true);
  });

  it('evaluateLocks blocks with count_unavailable semantics skipped for numeric counts', () => {
    const locks = { maxTrades: { enabled: true, maxPerDay: 2 } };
    expect(evaluateLocks(locks as any, { symbolId: null, volumeLots: 1, fillsToday: 1 }, now).allowed).toBe(true);
    expect(evaluateLocks(locks as any, { symbolId: null, volumeLots: 1, fillsToday: 2 }, now).allowed).toBe(false);
  });

  it('evaluateLocks blocks count_unavailable when fillsToday is null (Rust parity)', () => {
    const locks = { maxTrades: { enabled: true, maxPerDay: 2 } };
    const verdict = evaluateLocks(locks as any, { symbolId: null, volumeLots: 1, fillsToday: null }, now);
    expect(verdict.allowed).toBe(false);
    if (verdict.allowed === false) expect(verdict.reason).toBe('count_unavailable');
    // Inactive rule does not block on unknown count.
    const off = { maxTrades: { enabled: false, maxPerDay: 2 } };
    expect(evaluateLocks(off as any, { symbolId: null, volumeLots: 1, fillsToday: null }, now).allowed).toBe(true);
  });

  it('evaluateLocks blocks an invalid lot range (min above max)', () => {
    const locks = { lotGuard: { enabled: true, minLots: 0.5, maxLots: 0.1 } };
    const verdict = evaluateLocks(locks as any, { symbolId: null, volumeLots: 0.2, fillsToday: 0 }, now);
    expect(verdict.allowed).toBe(false);
    if (verdict.allowed === false) {
      expect(verdict.rule).toBe('lotGuard');
      expect(verdict.message).toMatch(/min above max/);
    }
  });
});
