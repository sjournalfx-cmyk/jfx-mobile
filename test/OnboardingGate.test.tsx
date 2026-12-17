import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Onboarding from '../components/Onboarding';

const advanceToGate = (onComplete = vi.fn(), onGateAction = vi.fn()) => {
  render(
    <Onboarding
      isDarkMode={true}
      onComplete={onComplete}
      onExploreDemo={vi.fn()}
      onGateAction={onGateAction}
    />,
  );

  fireEvent.change(screen.getByPlaceholderText('e.g. Satoshi Nakamoto'), {
    target: { value: 'Test Trader' },
  });
  fireEvent.change(screen.getByPlaceholderText('e.g. United Kingdom'), {
    target: { value: 'United Kingdom' },
  });
  fireEvent.click(screen.getByRole('button', { name: /continue/i }));

  expect(screen.getByText('Step 2 of 4')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /continue/i }));

  expect(screen.getByText('Step 3 of 4')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('switch', { name: /agree to terms/i }));
  fireEvent.click(screen.getByRole('button', { name: /continue/i }));

  expect(screen.getByText('Step 4 of 4')).toBeInTheDocument();
  return { onComplete, onGateAction };
};

describe('Onboarding final step', () => {
  it('has 4 steps and no account configuration/balance step', () => {
    const { onComplete } = advanceToGate();

    expect(screen.getByText('Step 4 of 4')).toBeInTheDocument();
    expect(screen.getByText('Final Step')).toBeInTheDocument();
    expect(screen.queryByText(/Account Configuration/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Initial Balance/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Base Currency/i)).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/IC Markets Live/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /get started/i }));

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Test Trader',
      country: 'United Kingdom',
      accountName: 'Main Account',
      initialBalance: 0,
      currency: 'USD',
      currencySymbol: '$',
    }));
  });

  it('shows the Ready for the next step gate after finishing onboarding', async () => {
    advanceToGate();

    fireEvent.click(screen.getByRole('button', { name: /get started/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Ready for the next step?' })).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /pick a broker/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /pick a prop firm/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /connect ctrader/i })).toBeInTheDocument();
  });

  it('routes each gate card to its handler', async () => {
    const { onGateAction } = advanceToGate();

    fireEvent.click(screen.getByRole('button', { name: /get started/i }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Ready for the next step?' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /pick a broker/i }));
    expect(onGateAction).toHaveBeenLastCalledWith('brokers');

    fireEvent.click(screen.getByRole('button', { name: /pick a prop firm/i }));
    expect(onGateAction).toHaveBeenLastCalledWith('prop-firms');

    fireEvent.click(screen.getByRole('button', { name: /connect ctrader/i }));
    expect(onGateAction).toHaveBeenLastCalledWith('ctrader');
    expect(onGateAction).toHaveBeenCalledTimes(3);
  });
});
