import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WatchRow } from './CtraderQuotesTab';
import type { CtraderQuoteSymbol } from '../../hooks/useCtraderSymbols';
import type { CtraderSpotTick } from '../../lib/ctraderQuotes';

const eurusd: CtraderQuoteSymbol = {
  symbolId: 1,
  symbolName: 'EURUSD',
  digits: 5,
};

const liveTick = (overrides: Partial<CtraderSpotTick> = {}): CtraderSpotTick => ({
  bid: 107027,
  ask: 107030,
  dir: null,
  lo: 106900,
  hi: 107100,
  open: 107000,
  time: Date.now() - 1000,
  live: true,
  daily: true,
  ...overrides,
});

const renderRow = (tick: CtraderSpotTick | undefined) =>
  render(
    <WatchRow
      symbol={eurusd}
      tick={tick}
      digits={5}
      down={false}
      locked={false}
      status={null}
      onOpen={() => {}}
      onRemove={() => {}}
    />
  );

describe('WatchRow quote rendering', () => {
  it('renders bid and ask independently with D1 L/H', () => {
    const { container, getByLabelText } = renderRow(liveTick());
    const row = getByLabelText('Trade EURUSD');

    expect(row).toHaveTextContent('1.07027');
    expect(row).toHaveTextContent('1.07030');
    expect(row).toHaveTextContent('L: 1.06900');
    expect(row).toHaveTextContent('H: 1.07100');
    expect(container.querySelector('svg')).toBeNull();
  });

  it('keeps a missing side as a dash instead of copying the other side', () => {
    const { getByLabelText } = renderRow(liveTick({ ask: undefined }));
    const row = getByLabelText('Trade EURUSD');

    expect(row).toHaveTextContent('1.07027');
    expect(row).toHaveTextContent('—');
  });

  it('keeps the compact previous UI without extra badges or stat lines', () => {
    const { getByLabelText, container } = renderRow(liveTick());
    const row = getByLabelText('Trade EURUSD');

    expect(row).not.toHaveTextContent('Market closed');
    expect(row).not.toHaveTextContent('Spread');
    expect(row).not.toHaveTextContent('pts');
    expect(row).not.toHaveTextContent('·');
    expect(container.querySelector('.jfx-tick-up, .jfx-tick-down')).toBeNull();
  });
});
