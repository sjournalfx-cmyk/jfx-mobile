import { describe, expect, it } from 'vitest';
import type { ChecklistTemplate, Trade } from '../types';
import {
  averageExecutionGrade,
  COMPLIANT_THRESHOLD,
  computeAdherence,
  costOfViolations,
  derivePlanAdherence,
  disciplinePnlImpact,
  gradeFor,
  isCompliantTrade,
  overallComplianceRate,
  ruleLeakage,
  sanitizeTemplates,
  snapshotTrades,
  stampChangedTemplates,
  topViolation,
  winRateByGrade,
} from './disciplineChecklist';

const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }];

const baseTrade: Trade = {
  id: 't',
  pair: 'EURUSD',
  assetType: 'Forex',
  date: '2026-09-01',
  time: '09:00',
  session: 'London',
  direction: 'Long',
  entryPrice: 1.1,
  exitPrice: 1.11,
  stopLoss: 1.09,
  takeProfit: 1.12,
  lots: 1,
  result: 'Win',
  pnl: 100,
  rr: 2,
  rating: 3,
  tags: [],
};

const snap = (overrides: Partial<Trade> & { id: string }): Trade => ({ ...baseTrade, ...overrides });

describe('computeAdherence', () => {
  it('computes 4/5 as 80%', () => {
    expect(computeAdherence({ a: true, b: true, c: true, d: true, e: false }, items)).toBe(80);
  });
  it('returns 100 when all checked', () => {
    expect(computeAdherence({ a: true, b: true, c: true, d: true, e: true }, items)).toBe(100);
  });
  it('returns 0 when none checked', () => {
    expect(computeAdherence({}, items)).toBe(0);
  });
  it('returns null for an empty checklist', () => {
    expect(computeAdherence({}, [])).toBeNull();
  });
});

describe('gradeFor (locked bands)', () => {
  it('maps boundaries A=100 B=80 C=70 D=60 F<60', () => {
    expect(gradeFor(100)).toBe('A');
    expect(gradeFor(99)).toBe('B');
    expect(gradeFor(80)).toBe('B');
    expect(gradeFor(79)).toBe('C');
    expect(gradeFor(70)).toBe('C');
    expect(gradeFor(69)).toBe('D');
    expect(gradeFor(60)).toBe('D');
    expect(gradeFor(59)).toBe('F');
    expect(gradeFor(0)).toBe('F');
  });
  it('compliant threshold is 80', () => {
    expect(COMPLIANT_THRESHOLD).toBe(80);
  });
});

describe('derivePlanAdherence', () => {
  it('maps rates to legacy tiers', () => {
    expect(derivePlanAdherence(100)).toBe('Followed Exactly');
    expect(derivePlanAdherence(85)).toBe('Minor Deviation');
    expect(derivePlanAdherence(70)).toBe('Minor Deviation');
    expect(derivePlanAdherence(65)).toBe('Major Deviation');
    expect(derivePlanAdherence(20)).toBe('Major Deviation');
  });
});

describe('averageExecutionGrade', () => {
  it('averages GPA to nearest letter with modifiers', () => {
    expect(averageExecutionGrade(['A', 'A', 'B', 'B'])).toBe('A-');
    expect(averageExecutionGrade(['A', 'B', 'B', 'B'])).toBe('B+');
    expect(averageExecutionGrade(['A'])).toBe('A');
    expect(averageExecutionGrade(['F', 'F'])).toBe('F');
    expect(averageExecutionGrade([])).toBeNull();
  });
});

describe('snapshot + compliance selectors', () => {
  const trades = [
    snap({ id: '1', adherenceRate: 100, executionGrade: 'A', pnl: 200, result: 'Win', date: '2026-09-01' }),
    snap({ id: '2', adherenceRate: 80, executionGrade: 'B', pnl: -50, result: 'Loss', date: '2026-09-02' }),
    snap({ id: '3', adherenceRate: 40, executionGrade: 'F', pnl: -300, result: 'Loss', date: '2026-09-03', behaviorTags: ['Revenge Trade'] }),
    snap({ id: '4', pnl: 500, result: 'Win', date: '2026-09-04' }), // no snapshot
    snap({ id: '5', adherenceRate: 90, executionGrade: 'B', pnl: 100, result: 'Pending', date: '2026-09-05' }), // pending
  ];

  it('snapshotTrades excludes pending and ungraded trades', () => {
    expect(snapshotTrades(trades).map((t) => t.id)).toEqual(['1', '2', '3']);
  });

  it('isCompliantTrade uses ≥80', () => {
    expect(isCompliantTrade(trades[0])).toBe(true);
    expect(isCompliantTrade(trades[1])).toBe(true);
    expect(isCompliantTrade(trades[2])).toBe(false);
    expect(isCompliantTrade(trades[3])).toBe(false);
  });

  it('overallComplianceRate averages snapshots only', () => {
    expect(overallComplianceRate(trades)).toBeCloseTo(73.3, 1);
    expect(overallComplianceRate([])).toBeNull();
  });

  it('disciplinePnlImpact splits compliant vs non-compliant', () => {
    expect(disciplinePnlImpact(trades)).toEqual({
      compliantPnl: 150,
      nonCompliantPnl: -300,
      compliantCount: 2,
      nonCompliantCount: 1,
    });
  });

  it('winRateByGrade buckets A/B/C–D/F', () => {
    const buckets = winRateByGrade(trades);
    expect(buckets.find((b) => b.grade === 'A')).toMatchObject({ count: 1, wins: 1, winRate: 100, netPnl: 200 });
    expect(buckets.find((b) => b.grade === 'B')).toMatchObject({ count: 1, wins: 0, winRate: 0, netPnl: -50 });
    expect(buckets.find((b) => b.grade === 'C–D')).toMatchObject({ count: 0, winRate: null });
    expect(buckets.find((b) => b.grade === 'F')).toMatchObject({ count: 1, wins: 0, winRate: 0, netPnl: -300 });
  });

  it('costOfViolations ranks by damage', () => {
    expect(costOfViolations(trades)).toEqual([
      { tag: 'Revenge Trade', count: 1, wins: 0, winRate: 0, totalPnl: -300, avgPnl: -300 },
    ]);
  });

  it('topViolation picks the most frequent tag', () => {
    expect(topViolation(trades)).toEqual({ tag: 'Revenge Trade', count: 1 });
    expect(topViolation([])).toBeNull();
  });
});

describe('ruleLeakage', () => {
  const template: ChecklistTemplate = {
    id: 'tpl1',
    name: 'Test',
    isActive: true,
    createdAt: '',
    updatedAt: '',
    items: [
      { id: 'a', text: 'Rule A', phase: 'pre-entry' },
      { id: 'b', text: 'Rule B', phase: 'in-trade' },
    ],
  };
  const trades = [
    snap({ id: '1', checklistTemplateId: 'tpl1', checklistChecks: { a: true, b: false }, adherenceRate: 50, executionGrade: 'F', result: 'Loss', pnl: -10 }),
    snap({ id: '2', checklistTemplateId: 'tpl1', checklistChecks: { a: false, b: false }, adherenceRate: 0, executionGrade: 'F', result: 'Loss', pnl: -20 }),
    snap({ id: '3', checklistTemplateId: 'other', checklistChecks: { a: false }, adherenceRate: 0, executionGrade: 'F', result: 'Loss', pnl: -30 }),
  ];

  it('computes fail-rates over same-template snapshots, worst first', () => {
    const leakage = ruleLeakage(trades, template);
    expect(leakage).toHaveLength(2);
    expect(leakage[0]).toMatchObject({ itemId: 'b', failCount: 2, tradeCount: 2, failRate: 100 });
    expect(leakage[1]).toMatchObject({ itemId: 'a', failCount: 1, tradeCount: 2, failRate: 50 });
  });
});

describe('sanitizeTemplates', () => {
  it('drops malformed templates/items instead of crashing consumers', () => {
    const raw = [
      null,
      'junk',
      { name: 'no-id', items: [] },
      {
        id: 'tpl1',
        name: 'Real',
        isActive: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
        items: [
          { id: 'r1', text: 'Check trend', phase: 'pre-entry' },
          { id: 'r2', text: '', phase: 'pre-entry' },
          { id: 'r3', text: 'Bad phase', phase: 'whenever' },
          { text: 'No id', phase: 'in-trade' },
          null,
        ],
      },
      { id: 'tpl2', items: 'not-an-array' },
    ];
    const out = sanitizeTemplates(raw);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ id: 'tpl1', name: 'Real', isActive: true });
    expect(out[0].items).toEqual([{ id: 'r1', text: 'Check trend', phase: 'pre-entry' }]);
    expect(out[1]).toMatchObject({ id: 'tpl2', name: 'My Checklist', items: [] });
    expect(sanitizeTemplates(null)).toEqual([]);
    expect(sanitizeTemplates({})).toEqual([]);
  });
});

describe('stampChangedTemplates', () => {
  const base: ChecklistTemplate[] = [
    { id: 'a', name: 'A', isActive: true, createdAt: '', updatedAt: '2026-01-01T00:00:00.000Z', items: [] },
    {
      id: 'b',
      name: 'B',
      isActive: false,
      createdAt: '',
      updatedAt: '2026-01-01T00:00:00.000Z',
      items: [{ id: 'r1', text: 'X', phase: 'pre-entry' }],
    },
  ];

  it('stamps only changed templates, preserving untouched updatedAt for LWW merge', () => {
    const next = base.map((t) => (t.id === 'a' ? { ...t, items: [{ id: 'r9', text: 'New', phase: 'in-trade' as const }] } : t));
    const stamped = stampChangedTemplates(base, next, '2026-02-01T00:00:00.000Z');
    expect(stamped[0].updatedAt).toBe('2026-02-01T00:00:00.000Z');
    expect(stamped[1].updatedAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('stamps brand-new templates and isActive flips', () => {
    const next: ChecklistTemplate[] = [
      { ...base[0], isActive: false },
      { ...base[1], isActive: true },
      { id: 'c', name: 'C', isActive: false, createdAt: '', updatedAt: '', items: [] },
    ];
    const stamped = stampChangedTemplates(base, next, '2026-02-01T00:00:00.000Z');
    expect(stamped.map((t) => t.updatedAt)).toEqual([
      '2026-02-01T00:00:00.000Z',
      '2026-02-01T00:00:00.000Z',
      '2026-02-01T00:00:00.000Z',
    ]);
  });
});
