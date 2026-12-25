import React from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ChecklistBuilder } from './ChecklistBuilder';

beforeEach(() => {
  try { window.localStorage.clear(); } catch { /* jsdom without storage */ }
});

// Accordion cards are labelled e.g. "Before1" (phase name + count, no space in accessible name).
const toggleAccordion = (phase: 'Before' | 'In' | 'After') =>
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
    expect(screen.getByRole('button', { name: /^Before0$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^In0$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^After0$/ })).toBeTruthy();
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
    toggleAccordion('Before');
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

  it('moves phases in edit mode via segmented chips', () => {
    render(<ChecklistBuilder />);
    fireEvent.click(screen.getByRole('button', { name: 'New rule' }));
    fireEvent.change(screen.getByPlaceholderText('New rule…'), { target: { value: 'Phase rule?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));

    toggleAccordion('Before');
    fireEvent.click(screen.getByText('Phase rule?'));
    const editInput = document.querySelector('input[value="Phase rule?"]') as HTMLInputElement;
    expect(editInput).toBeTruthy();
    const editCard = editInput.closest('div.rounded-xl') as HTMLElement;
    fireEvent.click(within(editCard).getByRole('button', { name: 'In' }));
    // Phase chips apply immediately (updateItem), so the rule leaves the
    // open Before accordion and the inline editor unmounts with it.
    expect(screen.queryByRole('button', { name: 'Save rule' })).toBeNull();

    // Rule now lives in the (still collapsed) In accordion, not under Before.
    // The editor follows it (editingId unchanged), so expanding In shows the
    // inline editor again; saving returns to the read-only card.
    expect(screen.queryByText('Phase rule?')).toBeNull();
    toggleAccordion('In');
    expect(document.querySelector('input[value="Phase rule?"]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(screen.getByText('Phase rule?')).toBeTruthy();
  });

  it('accordions are collapsed by default and toggle independently', () => {
    render(<ChecklistBuilder />);
    // Add a pre rule
    fireEvent.click(screen.getByRole('button', { name: 'New rule' }));
    fireEvent.change(screen.getByPlaceholderText('New rule…'), { target: { value: 'Pre rule' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    // Add an in-trade rule
    fireEvent.click(screen.getByRole('button', { name: 'New rule' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'New rule' })).getByRole('button', { name: 'In' }));
    fireEvent.change(screen.getByPlaceholderText('New rule…'), { target: { value: 'In rule' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));

    // Collapsed by default — neither rule visible
    expect(screen.queryByText('Pre rule')).toBeNull();
    expect(screen.queryByText('In rule')).toBeNull();

    // Expand Before only
    toggleAccordion('Before');
    expect(screen.getByText('Pre rule')).toBeTruthy();
    expect(screen.queryByText('In rule')).toBeNull();

    // Expand In; collapse Before again — phases toggle independently
    toggleAccordion('In');
    expect(screen.getByText('In rule')).toBeTruthy();
    toggleAccordion('Before');
    expect(screen.queryByText('Pre rule')).toBeNull();
    expect(screen.getByText('In rule')).toBeTruthy();
  });
});
