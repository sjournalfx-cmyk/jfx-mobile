import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChecklistTemplate } from '../types';
import { useChecklistTemplates } from './useChecklistTemplates';

const saveDisciplineSettings = vi.fn(async (_settings: unknown) => undefined);
const getDisciplineSettings = vi.fn(async (): Promise<unknown> => null);

vi.mock('../services/dataService', () => ({
  dataService: {
    saveDisciplineSettings: (s: unknown) => saveDisciplineSettings(s),
    getDisciplineSettings: () => getDisciplineSettings(),
  },
}));

const tpl = (overrides: Partial<ChecklistTemplate> = {}): ChecklistTemplate => ({
  id: 'tpl1',
  name: 'My Checklist',
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  items: [{ id: 'r1', text: 'Check trend', phase: 'pre-entry' }],
  ...overrides,
});

describe('useChecklistTemplates cloud sync', () => {
  beforeEach(() => {
    try {
      window.localStorage.clear();
    } catch {
      /* jsdom without storage */
    }
    saveDisciplineSettings.mockReset();
    saveDisciplineSettings.mockResolvedValue(undefined);
    getDisciplineSettings.mockReset();
    getDisciplineSettings.mockResolvedValue(null);
  });

  it('publishes even when the last rule is deleted (no resurrection)', async () => {
    getDisciplineSettings.mockResolvedValue({
      checklistTemplates: [tpl()],
      activeChecklistTemplateId: 'tpl1',
    });
    const { result } = renderHook(() => useChecklistTemplates());
    await waitFor(() => expect(result.current.activeTemplate.items).toHaveLength(1));
    saveDisciplineSettings.mockClear();

    act(() => {
      result.current.removeItem('r1');
    });

    await waitFor(() => expect(saveDisciplineSettings).toHaveBeenCalled());
    const saved = saveDisciplineSettings.mock.calls.at(-1)?.[0] as {
      checklistTemplates: ChecklistTemplate[];
    };
    expect(saved.checklistTemplates).toHaveLength(1);
    expect(saved.checklistTemplates[0].items).toEqual([]);
    expect(result.current.syncFailed).toBe(false);
  });

  it('surfaces sync failure and allows retry', async () => {
    getDisciplineSettings.mockResolvedValue({
      checklistTemplates: [tpl()],
      activeChecklistTemplateId: 'tpl1',
    });
    saveDisciplineSettings.mockRejectedValueOnce(new Error('offline'));
    const { result } = renderHook(() => useChecklistTemplates());
    await waitFor(() => expect(result.current.activeTemplate.items).toHaveLength(1));

    act(() => {
      result.current.addItem('Second rule', 'in-trade');
    });
    await waitFor(() => expect(result.current.syncFailed).toBe(true));

    act(() => {
      result.current.retrySync();
    });
    await waitFor(() => expect(result.current.syncFailed).toBe(false));
  });

  it('an edit made before the cloud load resolves survives the merge', async () => {
    let resolveCloud: (v: unknown) => void = () => {};
    getDisciplineSettings.mockReturnValue(
      new Promise((resolve) => {
        resolveCloud = resolve;
      })
    );
    const { result } = renderHook(() => useChecklistTemplates());
    // Edit while the cloud load is still in flight.
    act(() => {
      result.current.addItem('Early rule', 'pre-entry');
    });
    expect(result.current.activeTemplate.items.map((i) => i.text)).toContain('Early rule');

    await act(async () => {
      resolveCloud({ checklistTemplates: [tpl()], activeChecklistTemplateId: 'tpl1' });
    });

    await waitFor(() =>
      expect(result.current.activeTemplate.items.map((i) => i.text)).toContain('Early rule')
    );
  });

  it('createTemplate + deleteTemplate manage the template list', async () => {
    getDisciplineSettings.mockResolvedValue({
      checklistTemplates: [tpl()],
      activeChecklistTemplateId: 'tpl1',
    });
    const { result } = renderHook(() => useChecklistTemplates());
    await waitFor(() => expect(result.current.templates).toHaveLength(1));

    let createdId = '';
    act(() => {
      createdId = result.current.createTemplate('Second').id;
    });
    expect(result.current.templates.map((t) => t.id)).toContain(createdId);

    act(() => {
      result.current.deleteTemplate(createdId);
    });
    expect(result.current.templates.map((t) => t.id)).not.toContain(createdId);
    expect(result.current.activeTemplate.id).toBe('tpl1');
  });
});
