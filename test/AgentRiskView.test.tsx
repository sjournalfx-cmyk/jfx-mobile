import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Portfolio } from '../types';

vi.mock('../lib/supabase', () => {
  const result = { data: null, error: null };
  const chain: any = {
    select: () => chain,
    update: () => chain,
    eq: () => chain,
    maybeSingle: () => Promise.resolve(result),
    then: (resolve: any) => Promise.resolve(result).then(resolve),
  };
  return {
    supabase: {
      from: () => chain,
    },
  };
});

vi.mock('../lib/portfolioLocksSync', async () => {
  const { readPortfolioLocks } = await import('../lib/tradingLocks');
  return {
    loadAndSyncPortfolioLocks: vi.fn(async (id: string) => readPortfolioLocks(id)),
  };
});

vi.mock('../services/dataService', () => ({
  dataService: {
    savePortfolioLocks: vi.fn(async () => new Date().toISOString()),
    loadPortfolioLocks: vi.fn(async () => null),
  },
}));

vi.mock('../hooks/useCtraderSymbols', () => ({
  useCtraderSymbols: () => ({ symbols: [], isDemo: true }),
}));

vi.mock('../hooks/useCtraderOpenPositions', () => ({
  useCtraderOpenPositions: () => ({ positions: [] }),
}));

vi.mock('../lib/useChecklistTemplates', () => ({
  useChecklistTemplates: () => ({
    activeTemplate: { id: 'default', items: [{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }, { id: '5' }] },
  }),
}));

import { AgentRiskView, buildSessionPresets, readRiskConfig, buildLocksFromRiskConfig } from '../components/mobile/AgentRiskView';
import { readPortfolioLocks } from '../lib/tradingLocks';

const portfolio: Portfolio = {
  id: 'agent-1',
  name: 'Agent Test',
  source: 'agent',
  startingBalance: 10000,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const combinedText = (el: HTMLElement | null) => (el?.textContent || '').replace(/\s+/g, ' ').trim();

describe('AgentRiskView — config helpers', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('defaults mirror the Risk mockup', () => {
    const cfg = readRiskConfig(readPortfolioLocks('none'));
    expect(cfg.dailyLossLimit).toBe(1000);
    expect(cfg.maxDrawdownPct).toBe(6);
    expect(cfg.maxRiskPct).toBe(1);
    expect(cfg.requireStopLoss).toBe(true);
    expect(cfg.noMartingale).toBe(true);
    expect(cfg.minRiskReward).toBe(2);
    expect(cfg.newsBlackoutOn).toBe(true);
    expect(cfg.newsBlackoutMin).toBe(15);
    expect(cfg.consecutiveLossStop).toBe(3);
    expect(cfg.cooldownMinutes).toBe(30);
    expect(cfg.maxTradesPerDay).toBe(5);
    expect(cfg.weekendClose).toBe(true);
    expect(cfg.symbols).toEqual(['EURUSD', 'GBPUSD', 'XAUUSD']);
    expect(cfg.sessionStart).toBe(480);
    expect(cfg.sessionEnd).toBe(1260);
    expect(cfg.days).toEqual([1, 2, 3, 4, 5]);
  });

  it('round-trips through PortfolioLocks extended keys', () => {
    const base = readPortfolioLocks('agent-1');
    const next = {
      ...readRiskConfig(base),
      dailyLossLimit: 500,
      maxRiskPct: 0.5,
      requireStopLoss: false,
      noMartingale: false,
      minRiskReward: 1.5,
      newsBlackoutOn: false,
      consecutiveLossStop: 4,
      cooldownMinutes: 45,
      maxTradesPerDay: 8,
      weekendClose: false,
      symbols: ['EURUSD', 'EURJPY'],
      sessionStart: 420,
      sessionEnd: 900,
      days: [1, 2, 3, 4],
    };
    const stored = buildLocksFromRiskConfig(next, base);
    const back = readRiskConfig(stored);
    expect(back.dailyLossLimit).toBe(500);
    expect(back.maxRiskPct).toBe(0.5);
    expect(back.requireStopLoss).toBe(false);
    expect(back.noMartingale).toBe(false);
    expect(back.minRiskReward).toBe(1.5);
    expect(back.newsBlackoutOn).toBe(false);
    expect(back.newsBlackoutMin).toBe(15);
    expect(back.consecutiveLossStop).toBe(4);
    expect(back.cooldownMinutes).toBe(45);
    expect(back.maxTradesPerDay).toBe(8);
    expect(back.weekendClose).toBe(false);
    expect(back.symbols).toEqual(['EURUSD', 'EURJPY']);
    expect(back.sessionStart).toBe(420);
    expect(back.sessionEnd).toBe(900);
    expect(back.days).toEqual([1, 2, 3, 4]);
    expect(stored.maxTrades.maxPerDay).toBe(8);
    expect(stored.maxTrades.enabled).toBe(true);
  });

  it('builds DST-aware presets (winter vs summer)', () => {
    const winter = buildSessionPresets(Date.UTC(2026, 0, 15, 12, 0, 0));
    const londonW = winter.find((p) => p.id === 'london')!;
    const nyW = winter.find((p) => p.id === 'newyork')!;
    const overlapW = winter.find((p) => p.id === 'overlap')!;
    expect(londonW).toMatchObject({ start: 8 * 60, end: 16 * 60 });
    expect(nyW).toMatchObject({ start: 13 * 60, end: 22 * 60 });
    expect(overlapW).toMatchObject({ start: 13 * 60, end: 16 * 60 });

    const summer = buildSessionPresets(Date.UTC(2026, 6, 15, 12, 0, 0));
    const londonS = summer.find((p) => p.id === 'london')!;
    const nyS = summer.find((p) => p.id === 'newyork')!;
    const overlapS = summer.find((p) => p.id === 'overlap')!;
    expect(londonS).toMatchObject({ start: 7 * 60, end: 15 * 60 });
    expect(nyS).toMatchObject({ start: 12 * 60, end: 21 * 60 });
    expect(overlapS).toMatchObject({ start: 12 * 60, end: 15 * 60 });
  });
});

describe('AgentRiskView — rendering and interactions', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  const renderView = async () => {
    const result = render(
      <AgentRiskView
        portfolio={portfolio}
        trades={[]}
        onOpenChecklist={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(readPortfolioLocks('agent-1').extended?.dailyLossLimit).toBeTruthy();
    });
    return result;
  };

  it('renders the mockup sections and labels', async () => {
    await renderView();

    expect(screen.getByRole('heading', { name: 'Risk' })).toBeInTheDocument();
    expect(screen.getByText('Server-side')).toBeInTheDocument();

    expect(screen.getByText('Daily loss buffer')).toBeInTheDocument();
    expect(screen.getByText('$1,000')).toBeInTheDocument();
    expect(screen.getByText('.00')).toBeInTheDocument();
    expect(screen.getByText('0% of $1,000 daily cap')).toBeInTheDocument();
    expect(combinedText(screen.getByText('Drawdown').parentElement)).toContain('0.0% / 6%');
    expect(combinedText(screen.getByText('Exposure').parentElement)).toContain('0 / 2 lots');

    expect(screen.getByText('Guardrails')).toBeInTheDocument();
    expect(screen.getByText('Max risk per trade')).toBeInTheDocument();
    expect(screen.getByText('1.0%')).toBeInTheDocument();
    expect(screen.getByText('Mandatory stop loss')).toBeInTheDocument();
    expect(screen.getByText('No adding to losers')).toBeInTheDocument();
    expect(screen.getByText('Min R:R ratio')).toBeInTheDocument();
    expect(screen.getByText('1 : 2.0')).toBeInTheDocument();

    expect(screen.getByText('Protection')).toBeInTheDocument();
    expect(screen.getByText('News blackout')).toBeInTheDocument();
    expect(screen.getByText('3 losses · 30m')).toBeInTheDocument();
    expect(screen.getByText('5 rules')).toBeInTheDocument();

    expect(screen.getByText('Trading sessions')).toBeInTheDocument();
    expect(screen.getByText('08:00 – 21:00 UTC · Weekends closed')).toBeInTheDocument();
    expect(screen.getByText('08:00 UTC')).toBeInTheDocument();
    expect(screen.getByText('13:00 UTC')).toBeInTheDocument();
    expect(screen.getByText('00:00 UTC')).toBeInTheDocument();
    expect(screen.getByText('10:00 – 23:00 SAST')).toBeInTheDocument();

    const start = screen.getByRole('slider', { name: 'Session start' });
    const end = screen.getByRole('slider', { name: 'Session end' });
    expect(start).toHaveAttribute('aria-valuenow', '480');
    expect(end).toHaveAttribute('aria-valuenow', '1260');

    expect(screen.getByText('Trading days')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Monday' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Saturday' })).toHaveAttribute('aria-pressed', 'false');

    expect(screen.getByText('Trade limits')).toBeInTheDocument();
    expect(screen.getByText('Max trades per day')).toBeInTheDocument();
    expect(screen.getByText('Auto-close before weekend')).toBeInTheDocument();

    expect(screen.getByText('Allowed symbols')).toBeInTheDocument();
    expect(screen.getByText('EURUSD')).toBeInTheDocument();
    expect(screen.getByText('GBPUSD')).toBeInTheDocument();
    expect(screen.getByText('XAUUSD')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add Symbol/i })).toBeInTheDocument();

    expect(screen.getByRole('button', { name: /Freeze all & flatten/i })).toBeInTheDocument();
  });

  it('persists toggles, days, presets, and slider keyboard commits', async () => {
    await renderView();

    // Toggle off Mandatory stop loss
    fireEvent.click(screen.getByRole('switch', { name: 'Mandatory stop loss' }));
    await waitFor(() => {
      expect(readRiskConfig(readPortfolioLocks('agent-1')).requireStopLoss).toBe(false);
    });

    // Toggle Saturday on -> header says Custom days
    fireEvent.click(screen.getByRole('button', { name: 'Saturday' }));
    expect(screen.getByText('08:00 – 21:00 UTC · Custom days')).toBeInTheDocument();
    expect(readRiskConfig(readPortfolioLocks('agent-1')).days).toContain(6);

    // Preset snaps the session
    const overlap = buildSessionPresets().find((p) => p.id === 'overlap')!;
    fireEvent.click(screen.getByRole('button', { name: 'Overlap' }));
    expect(screen.getByRole('slider', { name: 'Session start' })).toHaveAttribute(
      'aria-valuenow',
      String(overlap.start),
    );
    expect(screen.getByRole('slider', { name: 'Session end' })).toHaveAttribute(
      'aria-valuenow',
      String(overlap.end),
    );
    expect(readRiskConfig(readPortfolioLocks('agent-1')).sessionStart).toBe(overlap.start);

    // Keyboard nudge on the start handle (15-min snap)
    const start = screen.getByRole('slider', { name: 'Session start' });
    fireEvent.keyDown(start, { key: 'ArrowLeft' });
    expect(start).toHaveAttribute('aria-valuenow', String(Math.max(0, overlap.start - 15)));
    expect(readRiskConfig(readPortfolioLocks('agent-1')).sessionStart).toBe(
      Math.max(0, overlap.start - 15),
    );
  });

  it('edits symbols via the add-symbol sheet and removes chips', async () => {
    await renderView();

    fireEvent.click(screen.getByRole('button', { name: /Add Symbol/i }));
    const input = screen.getByRole('textbox', { name: 'Symbol' });
    fireEvent.change(input, { target: { value: 'eurjpy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add symbol' }));

    expect(screen.getByText('EURJPY')).toBeInTheDocument();
    expect(readRiskConfig(readPortfolioLocks('agent-1')).symbols).toContain('EURJPY');

    fireEvent.click(screen.getByRole('button', { name: 'Remove GBPUSD' }));
    expect(screen.queryByText('GBPUSD')).not.toBeInTheDocument();
    expect(readRiskConfig(readPortfolioLocks('agent-1')).symbols).toEqual([
      'EURUSD',
      'XAUUSD',
      'EURJPY',
    ]);
  });

  it('opens the freeze confirmation modal', async () => {
    await renderView();
    fireEvent.click(screen.getByRole('button', { name: /Freeze all & flatten/i }));
    expect(screen.getByText('Freeze all & flatten?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Freeze & flatten/i })).toBeInTheDocument();
  });
});
