import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WatchRow } from './CtraderQuotesTab';
import type { CtraderQuoteSymbol } from '../../hooks/useCtraderSymbols';
import type { CtraderSpotTick } from '../../lib/ctraderQuotes';

const MONDAY_NOON = Date.UTC(2026, 11, 28, 12, 0, 0);
const SUNDAY_NOON = Date.UTC(2026, 11, 27, 12, 0, 0);

const eurusd: CtraderQuoteSymbol = {
  symbolId: 1,
  symbolName: 'EURUSD',
  digits: 5,
};

const renderRow = (
  tick: CtraderSpotTick | undefined,
  options: { now?: number; selected?: boolean } = {}
) =>
  render(
    <WatchRow
      symbol={eurusd}
      tick={tick}
      digits={5}
      locked={false}
      status={null}
      selected={options.selected}
      now={options.now ?? MONDAY_NOON}
      onOpen={() => {}}
      onRemove={() => {}}
    />
  );

const liveTick = (overrides: Partial<CtraderSpotTick> = {}): CtraderSpotTick => ({
  bid: 107027,
  ask: 107030,
  dir: null,
  lo: 106900,
  hi: 107100,
  open: 107000,
  time: MONDAY_NOON - 1000,
  live: true,
  daily: true,
  ...overrides,
});

afterEach(() => {
  vi.useRealTimers();
});

describe('WatchRow quote rendering', () => {
  it('renders tick bid 1.07027 and ask 1.07030 separately, never as one derived price', () => {
    renderRow(liveTick());

    const bid = screen.getByLabelText('Bid 1.07027');
    const ask = screen.getByLabelText('Ask 1.07030');
    expect(bid).toHaveTextContent('1.07027');
    expect(ask).toHaveTextContent('1.07030');
    expect(bid).not.toBe(ask);

    // D1 L/H, spread and daily change are wired from the tick's daily data.
    const row = screen.getByTestId('watch-row-EURUSD');
    expect(row).toHaveTextContent('L: 1.06900');
    expect(row).toHaveTextContent('H: 1.07100');
    expect(row).toHaveTextContent('Spread 3');
    expect(row).toHaveTextContent('+0.03% · +27 pts');
    expect(screen.queryByTestId('market-closed')).toBeNull();
  });

  it('keeps a missing side as a dash instead of copying the other side', () => {
    renderRow(liveTick({ ask: undefined }));

    expect(screen.getByLabelText('Bid 1.07027')).toHaveTextContent('1.07027');
    expect(screen.getByLabelText('Ask —')).toHaveTextContent('—');
    expect(screen.getByTestId('watch-row-EURUSD')).toHaveTextContent('Spread —');
  });

  it('shows Market closed and dimmed dashes on a weekend seed-only row', () => {
    renderRow(
      { dir: null, lo: 106900, hi: 107100, open: 107000, time: 0, daily: true },
      { now: SUNDAY_NOON }
    );

    expect(screen.getByTestId('market-closed')).toHaveTextContent('Market closed');
    const bid = screen.getByLabelText('Bid —');
    const ask = screen.getByLabelText('Ask —');
    expect(bid).toHaveTextContent('—');
    expect(ask).toHaveTextContent('—');
    expect(bid.className).toContain('text-zinc-700');
  });

  it('flashes changed digits green/red briefly on a tick and marks the selected row', () => {
    vi.useFakeTimers();
    const { rerender } = renderRow(liveTick(), { selected: true });

    const row = screen.getByTestId('watch-row-EURUSD');
    expect(row).toHaveAttribute('aria-current', 'true');
    expect(row.className).toContain('border-[#FF4F01]/65');

    rerender(
      <WatchRow
        symbol={eurusd}
        tick={liveTick({ bid: 107028 })}
        digits={5}
        locked={false}
        status={null}
        selected
        now={MONDAY_NOON}
        onOpen={() => {}}
        onRemove={() => {}}
      />
    );

    const bid = screen.getByLabelText('Bid 1.07028');
    expect(bid.querySelector('.jfx-tick-up')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(screen.getByLabelText('Bid 1.07028').querySelector('.jfx-tick-up')).toBeNull();
  });
});
