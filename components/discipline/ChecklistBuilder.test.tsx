import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ChecklistBuilder } from './ChecklistBuilder';

beforeEach(() => {
  try { window.localStorage.clear(); } catch { /* jsdom without storage */ }
});

// Accordion cards are labelled e.g. "Before Entry0" (heading + count, no space in accessible name).
const toggleAccordion = (phase: 'Before Entry' | 'During Trade' | 'After Exit') =>
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${phase}\\d+$`) }));

describe('ChecklistBuilder hook stability (regression: rendered-more-hooks crash)', () => {
  it('mounts, re-renders with new props, unmounts and remounts cleanly', () => {
    const first = render(
      <React.StrictMode>
        <ChecklistBuilder />
      </React.StrictMode>,
    );
    // Accordions start collapsed: no rules / empty-state text visible yet.
    expect(screen.queryByText('No before rules yet.')).toBeNull();
    expect(screen.getByRole('button', { name: /^Before Entry0$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^During Trade0$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^After Exit0$/ })).toBeTruthy();
    first.rerender(
      <React.StrictMode>
        <ChecklistBuilder isDarkMode={false} />
      </React.StrictMode>,
    );
    expect(first.getByRole('button', { name: 'New rule' })).toBeTruthy();
    first.unmount();
    const second = render(<ChecklistBuilder />);
    expect(second.getByRole('button', { name: 'New rule' })).toBeTruthy();
    second.unmount();
  }, 40000);

  it('adds a rule via bottom-sheet composer, edits via tap, deletes in edit mode, opens help via signal', () => {
    const { rerender } = render(<ChecklistBuilder />);
    toggleAccordion('Before Entry');
    expect(screen.getByText('No before rules yet.')).toBeTruthy();

    // Open composer
    fireEvent.click(screen.getByRole('button', { name: 'New rule' }));
    fireEvent.change(screen.getByPlaceholderText('New rule…'), { target: { value: 'Test rule?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(screen.getByText('Test rule?')).toBeTruthy();

    // Tap text to edit
    fireEvent.click(screen.getByText('Test rule?'));
    const editBox = document.querySelector('input[value="Test rule?"]') as HTMLInputElement;
    expect(editBox).toBeTruthy();
    fireEvent.change(editBox, { target: { value: 'Edited rule?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(screen.getByText('Edited rule?')).toBeTruthy();

    // Delete from edit mode
    fireEvent.click(screen.getByText('Edited rule?'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete rule' }));
    expect(screen.queryByText('Edited rule?')).toBeNull();

    // Help drawer opens via helpSignal (header ? button in MobileLayout)
    rerender(<ChecklistBuilder helpSignal={1} />);
    expect(document.body.textContent).toContain('Before Entry Checks');
    expect(document.body.textContent).toContain('In-Trade Management');
    expect(document.body.textContent).toContain('After Trade Review');
  }, 40000);

  it('moves phases in edit mode via segmented chips, keeping the editor visible', () => {
    render(<ChecklistBuilder />);
    fireEvent.click(screen.getByRole('button', { name: 'New rule' }));
    fireEvent.change(screen.getByPlaceholderText('New rule…'), { target: { value: 'Phase rule?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    // Adding auto-expands the destination phase.
    expect(screen.getByText('Phase rule?')).toBeTruthy();

    fireEvent.click(screen.getByText('Phase rule?'));
    const editInput = document.querySelector('input[value="Phase rule?"]') as HTMLInputElement;
    expect(editInput).toBeTruthy();
    const editCard = editInput.closest('div.rounded-xl') as HTMLElement;
    fireEvent.click(within(editCard).getByRole('button', { name: 'In' }));
    // Moving expands the destination card and keeps the inline editor open there.
    expect(document.querySelector('input[value="Phase rule?"]')).toBeTruthy();
    expect(screen.queryByText('Phase rule?')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(screen.getByText('Phase rule?')).toBeTruthy();

    // Collapsing Before leaves the rule visible under In.
    toggleAccordion('Before Entry');
    expect(screen.getByText('Phase rule?')).toBeTruthy();
  });

  it('accordions are collapsed by default and toggle independently; adding reveals the destination', () => {
    render(<ChecklistBuilder />);
    // Collapsed by default — no empty-state copy visible yet.
    expect(screen.queryByText('No before rules yet.')).toBeNull();
    expect(screen.getByRole('button', { name: /^Before Entry0$/ })).toBeTruthy();

    // Add a pre rule — Before auto-expands.
    fireEvent.click(screen.getByRole('button', { name: 'New rule' }));
    fireEvent.change(screen.getByPlaceholderText('New rule…'), { target: { value: 'Pre rule' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(screen.getByText('Pre rule')).toBeTruthy();
    // The rule card itself carries no redundant phase badge — the accordion
    // header already says "Before Entry".
    expect(screen.getByText('Pre rule').closest('div.rounded-xl')?.textContent).toBe('Pre rule');

    // Add an in-trade rule — In auto-expands too (phases toggle independently).
    fireEvent.click(screen.getByRole('button', { name: 'New rule' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'New rule' })).getByRole('button', { name: 'In' }));
    fireEvent.change(screen.getByPlaceholderText('New rule…'), { target: { value: 'In rule' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(screen.getByText('In rule')).toBeTruthy();
    expect(screen.getByText('Pre rule')).toBeTruthy();

    // Collapse Before — In stays open.
    toggleAccordion('Before Entry');
    expect(screen.queryByText('Pre rule')).toBeNull();
    expect(screen.getByText('In rule')).toBeTruthy();

    // Collapse In, expand After — After shows its empty state.
    toggleAccordion('During Trade');
    expect(screen.queryByText('In rule')).toBeNull();
    toggleAccordion('After Exit');
    expect(screen.getByText('No after rules yet.')).toBeTruthy();
  });

  it('helpSignal opens help once, reports handled, and does not reopen after remount', () => {
    const onHelpHandled = vi.fn();
    const { rerender, unmount } = render(
      <ChecklistBuilder helpSignal={0} onHelpHandled={onHelpHandled} />,
    );
    expect(document.body.textContent).not.toContain('Before Entry Checks');

    rerender(<ChecklistBuilder helpSignal={1} onHelpHandled={onHelpHandled} />);
    expect(document.body.textContent).toContain('Before Entry Checks');
    expect(onHelpHandled).toHaveBeenCalledTimes(1);

    // Parent resets the signal after handling.
    rerender(<ChecklistBuilder helpSignal={0} onHelpHandled={onHelpHandled} />);
    unmount();
    render(<ChecklistBuilder helpSignal={0} onHelpHandled={onHelpHandled} />);
    expect(document.body.textContent).not.toContain('Before Entry Checks');
  });
});
