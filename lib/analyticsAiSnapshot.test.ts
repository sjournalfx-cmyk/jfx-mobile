import { describe, expect, it } from 'vitest';
import { buildAnalyticsAiSnapshot } from './analyticsAiSnapshot';
import type { Trade, UserProfile } from '../types';

const trade: Trade = {
  id: 'trade-1',
  ticketId: 'T-1001',
  pair: 'XAUUSD',
  assetType: 'Commodities',
  date: '2026-04-20',
  time: '09:30',
  session: 'London',
  direction: 'Long',
  entryPrice: 3200,
  exitPrice: 3215,
  stopLoss: 3190,
  takeProfit: 3230,
  lots: 1,
  result: 'Win',
  pnl: 150,
  rr: 1.5,
  rating: 4,
  tags: ['breakout'],
  planAdherence: 'Followed Exactly',
  mindset: 'Confident',
};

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

describe('buildAnalyticsAiSnapshot active portfolio balances', () => {
  it('uses the selected portfolio balance instead of the default profile balance', () => {
    const snapshot = buildAnalyticsAiSnapshot(
      [trade],
      profile,
      [],
      null,
      null,
      false,
      false,
      { startingBalance: 5000, currentBalance: 6200 }
    );

    expect(snapshot.equity.startingBalance).toBe(5000);
    expect(snapshot.equity.currentBalance).toBe(6200);
  });

  it('falls back to profile math when no portfolio balance is supplied', () => {
    const snapshot = buildAnalyticsAiSnapshot([trade], profile);

    expect(snapshot.equity.startingBalance).toBe(10000);
    expect(snapshot.equity.currentBalance).toBe(10150);
  });
});
