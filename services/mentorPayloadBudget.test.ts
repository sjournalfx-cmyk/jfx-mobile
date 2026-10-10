import { describe, expect, it, vi } from 'vitest';
import { buildAiRequestPayload } from './nvidiaAiService';
import type { Trade, UserProfile } from '../types';

vi.mock('../lib/supabase', () => ({
  getSessionToken: async () => 'test-token',
}));

const lorem = (words: number) =>
  Array.from({ length: words }, (_, i) => `word${i}`).join(' ');

const makeTrade = (i: number): Trade => ({
  id: `trade-${i}`,
  ticketId: `T-${1000 + i}`,
  pair: ['XAUUSD', 'EURUSD', 'GBPJPY', 'US30'][i % 4],
  assetType: 'Forex',
  date: '2026-09-20',
  time: '09:30',
  session: 'London',
  direction: i % 2 === 0 ? 'Long' : 'Short',
  entryPrice: 3200 + i,
  exitPrice: 3215 + i,
  stopLoss: 3190 + i,
  takeProfit: 3230 + i,
  lots: 1,
  result: i % 3 === 0 ? 'Loss' : 'Win',
  pnl: i % 3 === 0 ? -50 : 150,
  rr: 1.5,
  rating: 4,
  tags: ['breakout', 'london', 'a-plus'],
  notes: `<p>${lorem(150)}</p>`,
  emotions: ['Confident', 'Calm'],
  planAdherence: 'Followed Exactly',
  mindset: 'Confident',
  exitComment: lorem(80),
  setupName: 'London breakout',
  adherenceRate: 90,
  executionGrade: 'A',
  behaviorTags: ['Patient Entry'],
});

const profile: UserProfile = {
  name: 'Ava Trader',
  country: 'ZA',
  accountName: 'Primary',
  initialBalance: 10000,
  currency: 'USD',
  currencySymbol: '$',
  syncMethod: 'Manual',
  experienceLevel: 'Intermediate',
  tradingStyle: 'Day Trader',
  onboarded: true,
  plan: 'pro',
  themePreference: 'obsidian',
  defaultRR: 2,
};

// Response-time guard: even with heavy data on every field, the mentor
// system prompt must stay small enough that model prefill (time to first
// token) is not materially affected. Budget: 48KB ≈ ~12k tokens, comfortably
// inside the 20s first-token watchdog and 45s/120s total timeouts.
describe('mentor payload size budget', () => {
  it('keeps the full-context system prompt under 48KB with heavy data', () => {
    const trades = Array.from({ length: 30 }, (_, i) => makeTrade(i));
    const notes = Array.from({ length: 12 }, (_, i) => ({
      id: `n${i}`,
      title: `Note title ${i} about patience and execution review`,
      content: `<p>${lorem(150)}</p>`,
      date: '2026-09-20',
      tags: ['psychology', 'review'],
      color: 'yellow',
      isPinned: i < 2,
    }));
    const goals = Array.from({ length: 6 }, (_, i) => ({
      id: `g${i}`,
      title: `Goal ${i} make money consistently every month`,
      type: 'Financial' as const,
      metric: 'currency' as const,
      targetValue: 2000,
      startValue: 0,
      startDate: '2026-09-01',
      endDate: '2026-09-30',
      milestones: [],
      status: 'active' as const,
      createdAt: '2026-09-01',
    }));

    const payload = buildAiRequestPayload({
      query: 'Review my trading.',
      trades,
      userProfile: profile,
      history: [],
      modelType: 'kimi',
      extraContext: {
        notes,
        goals,
        openPositions: [
          { symbol: 'EURUSD', side: 'BUY', volume: 0.5, openPrice: 1.085, currentPrice: 1.09, profit: 25 },
          { symbol: 'XAUUSD', side: 'SELL', volume: 0.2, openPrice: 3210, currentPrice: 3205, profit: 100 },
        ],
      },
    });
    const systemPrompt = payload.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n');

    expect(systemPrompt.length).toBeLessThan(48 * 1024);
  });
});
