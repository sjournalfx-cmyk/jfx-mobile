import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { NoConnectionState } from '../components/log-trade/NoConnectionState';
import LogTrade from '../components/LogTrade';
import { BROKER_PARTNERS, PROP_FIRM_PARTNERS } from '../config/partnerLinks';
import type { UserProfile } from '../types';

vi.mock('../services/ctraderService', () => ({
  hasActiveSession: vi.fn(() => false),
}));

import { hasActiveSession } from '../services/ctraderService';

const createProfile = (overrides: Partial<UserProfile> = {}): UserProfile => ({
  name: 'Test User',
  country: 'US',
  accountName: 'Test Account',
  initialBalance: 10000,
  currency: 'USD',
  currencySymbol: '$',
  syncMethod: 'Manual',
  experienceLevel: 'Intermediate',
  tradingStyle: 'Day Trader',
  onboarded: true,
  plan: 'free',
  themePreference: 'obsidian',
  eaConnected: false,
  ...overrides,
});

const baseLogTradeProps = {
  isDarkMode: true,
  onSave: vi.fn(async () => {}),
  currencySymbol: '$',
  trades: [],
  onConnectBroker: vi.fn(),
};

describe('NoConnectionState', () => {
  it('renders the heading and all three cards with OR between the last two', () => {
    render(<NoConnectionState onConnect={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'Ready for the next step?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /pick a broker/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /pick a prop firm/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /connect ctrader/i })).toBeInTheDocument();
    expect(screen.getByText('OR')).toBeInTheDocument();
    expect(
      screen.getByText('Already have a cTrader account? Connect it to log trades from here.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Deriv or cTrader/i)).not.toBeInTheDocument();
  }, 15000);

  it('opens the cTrader brokers drawer when Pick a broker is clicked', () => {
    const onConnect = vi.fn();
    render(<NoConnectionState onConnect={onConnect} />);

    fireEvent.click(screen.getByRole('button', { name: /pick a broker/i }));

    expect(screen.getByText('cTrader Brokers')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Search broker...')).toBeInTheDocument();
    expect(screen.getByText('Deriv')).toBeInTheDocument();
    expect(screen.getByText('Pepperstone')).toBeInTheDocument();
    expect(screen.getByText('IC Markets')).toBeInTheDocument();

    // Clicking "Connect cTrader" in the drawer triggers onConnect
    const connectBtn = screen.getAllByRole('button', { name: /connect ctrader/i })[1] || screen.getAllByRole('button', { name: /connect ctrader/i })[0];
    fireEvent.click(connectBtn);
    expect(onConnect).toHaveBeenCalled();
  }, 40000);

  it('opens the cTrader prop firms drawer when Pick a prop firm is clicked', () => {
    const onConnect = vi.fn();
    render(<NoConnectionState onConnect={onConnect} />);

    fireEvent.click(screen.getByRole('button', { name: /pick a prop firm/i }));

    expect(screen.getByText('cTrader Prop Firms')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Search prop firm...')).toBeInTheDocument();
    expect(screen.getByText('FTMO')).toBeInTheDocument();
    expect(screen.getByText('The5ers')).toBeInTheDocument();
    expect(screen.getByText('Funding Pips')).toBeInTheDocument();
    expect(screen.getByText('FundedNext')).toBeInTheDocument();

    // Verify external challenge link on a prop firm card
    const challengeLinks = screen.getAllByRole('link', { name: /challenge/i });
    expect(challengeLinks.length).toBeGreaterThan(0);
    expect(challengeLinks[0]).toHaveAttribute('target', '_blank');
    expect(challengeLinks[0]).toHaveAttribute('rel', 'noopener noreferrer');

    // Clicking "Connect cTrader" in the drawer triggers onConnect
    const connectBtns = screen.getAllByRole('button', { name: /connect ctrader/i });
    fireEvent.click(connectBtns[connectBtns.length - 1]);
    expect(onConnect).toHaveBeenCalled();
  }, 40000);

  it('opens the existing connect flow from the third card', () => {
    const onConnect = vi.fn();
    render(<NoConnectionState onConnect={onConnect} />);

    fireEvent.click(screen.getByRole('button', { name: /connect ctrader/i }));

    expect(onConnect).toHaveBeenCalledTimes(1);
  });
});

describe('LogTrade connection gate', () => {
  beforeEach(() => {
    vi.mocked(hasActiveSession).mockReturnValue(false);
    window.localStorage.clear();
  });

  it('renders the empty state instead of the form when nothing is connected', () => {
    render(<LogTrade {...baseLogTradeProps} userProfile={createProfile()} />);

    expect(screen.getByTestId('no-connection-state')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Ready for the next step?' })).toBeInTheDocument();
    expect(screen.queryByText('Log Trade')).not.toBeInTheDocument();
  });

  it('renders the form when a desktop bridge is connected', () => {
    render(
      <LogTrade
        {...baseLogTradeProps}
        userProfile={createProfile({ eaConnected: true })}
      />,
    );

    expect(screen.queryByTestId('no-connection-state')).not.toBeInTheDocument();
    expect(screen.getByText('Log Trade')).toBeInTheDocument();
  });

  it('renders the form when a cTrader account is connected', () => {
    render(
      <LogTrade
        {...baseLogTradeProps}
        userProfile={createProfile()}
        ctraderAccountId="123456"
      />,
    );

    expect(screen.queryByTestId('no-connection-state')).not.toBeInTheDocument();
    expect(screen.getByText('Log Trade')).toBeInTheDocument();
  });

  it('keeps the form for edits even when disconnected', () => {
    render(
      <LogTrade
        {...baseLogTradeProps}
        userProfile={createProfile()}
        initialTrade={{
          id: 'trade-1',
          pair: 'EURUSD',
          assetType: 'Forex',
          date: '2026-02-19',
          time: '10:30:00',
          session: 'London',
          direction: 'Long',
          entryPrice: 1.085,
          stopLoss: 1.082,
          takeProfit: 1.09,
          lots: 0.1,
          result: 'Pending',
          pnl: 0,
          rr: 0,
          rating: 0,
          tags: [],
        }}
      />,
    );

    expect(screen.queryByTestId('no-connection-state')).not.toBeInTheDocument();
    expect(screen.getByText('Edit Trade')).toBeInTheDocument();
  });

  it('renders the manual log card and switches to the form when clicked', () => {
    render(<LogTrade {...baseLogTradeProps} userProfile={createProfile()} />);

    const manualBtn = screen.getByRole('button', { name: /log trade manually/i });
    expect(manualBtn).toBeInTheDocument();

    fireEvent.click(manualBtn);

    expect(screen.queryByTestId('no-connection-state')).not.toBeInTheDocument();
    expect(screen.getByText('Log Trade')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /connect broker/i })).toBeInTheDocument();

    // Clicking "Connect broker" returns to the connection choices
    fireEvent.click(screen.getByRole('button', { name: /connect broker/i }));
    expect(screen.getByTestId('no-connection-state')).toBeInTheDocument();
  }, 40000);
});
