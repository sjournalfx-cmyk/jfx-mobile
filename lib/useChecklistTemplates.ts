import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChecklistTemplate, ChecklistTemplateItem, ChecklistPhase } from '../types';
import { useLocalStorage } from '../hooks/useLocalStorage';
import {
  DEFAULT_TEMPLATE_SEED,
  newItemId,
  newTemplateId,
  sanitizeTemplates,
  stampChangedTemplates,
} from './disciplineChecklist';

const TEMPLATES_KEY = 'jfx_checklist_templates';
const ACTIVE_KEY = 'jfx_active_checklist_template';

// Ids of the pre-made seed rules that used to ship with the app. They are
// gone now — users start empty — and any copies already saved on-device get
// cleaned up once (user-created rules are never touched).
const LEGACY_SEED_IDS: ReadonlySet<string> = new Set(
  DEFAULT_TEMPLATE_SEED.items.map((item) => item.id),
);

const blankTemplate = (): ChecklistTemplate => {
  const now = new Date().toISOString();
  return {
    id: newTemplateId(),
    name: 'My Checklist',
    isActive: true,
    createdAt: now,
    updatedAt: now,
    items: [],
  };
};

const ensureSeeded = (stored: ChecklistTemplate[] | null | undefined): ChecklistTemplate[] => {
  if (Array.isArray(stored) && stored.length > 0) return stored;
  return [blankTemplate()];
};

const stripLegacySeedRules = (templates: ChecklistTemplate[]): ChecklistTemplate[] =>
  templates.map((t) => {
    if (!t.items.some((i) => LEGACY_SEED_IDS.has(i.id))) return t;
    return { ...t, items: t.items.filter((i) => !LEGACY_SEED_IDS.has(i.id)) };
  });

/** The auto-created empty template never overwrites real cloud templates. */
const isBlankSeed = (t: ChecklistTemplate): boolean => t.items.length === 0 && t.name === 'My Checklist';

const timestampOf = (t: ChecklistTemplate): number => Date.parse(t.updatedAt || '') || 0;

/**
 * Merge the local cache with the cloud copy. Both sides are kept — the newer
 * `updatedAt` wins per template — so an edit made on the phone and one made
 * on the desktop both survive.
 */
const mergeTemplates = (local: ChecklistTemplate[], remote: ChecklistTemplate[]): ChecklistTemplate[] => {
  const byId = new Map<string, ChecklistTemplate>();
  for (const t of remote) {
    if (t && typeof t.id === 'string') byId.set(t.id, t);
  }
  for (const t of local) {
    if (!t || typeof t.id !== 'string') continue;
    // A blank local seed must never resurrect itself next to real templates.
    if (remote.length > 0 && isBlankSeed(t) && !byId.has(t.id)) continue;
    const existing = byId.get(t.id);
    if (!existing) {
      byId.set(t.id, t);
      continue;
    }
    if (timestampOf(t) > timestampOf(existing)) byId.set(t.id, t);
  }
  return [...byId.values()].sort((a, b) => (Date.parse(a.createdAt || '') || 0) - (Date.parse(b.createdAt || '') || 0));
};

/** The active template is whichever side was edited last. */
const resolveActiveId = (
  merged: ChecklistTemplate[],
  localActiveId: string,
  remoteActiveId: string,
  remoteTemplates: ChecklistTemplate[] = []
): string => {
  // localActiveId is '' until the user explicitly picks a template; fall back
  // to the locally-active template carrying rules that the cloud does not
  // know yet (e.g. the seed template edited before the cloud load resolved)
  // so that edit stays visible instead of switching away to the cloud copy.
  const local =
    merged.find((t) => t.id === localActiveId) ??
    merged.find(
      (t) => t.isActive && t.items.length > 0 && !remoteTemplates.some((r) => r.id === t.id)
    ) ??
    merged.find((t) => t.isActive && t.items.length > 0);
  const remote = merged.find((t) => t.id === remoteActiveId);
  if (!remote) return localActiveId || merged.find((t) => t.isActive)?.id || merged[0]?.id || '';
  if (!local) return remote.id;
  return timestampOf(remote) >= timestampOf(local) ? remote.id : local.id;
};

/**
 * Checklist templates with an offline-first local cache plus a Supabase
 * mirror, so agents can read and update the user's checklists through the
 * API. Local edits always apply instantly; the cloud copy catches up.
 */
export const useChecklistTemplates = () => {
  const [stored, setStored] = useLocalStorage<ChecklistTemplate[]>(TEMPLATES_KEY, []);
  const [activeId, setActiveId] = useLocalStorage<string>(ACTIVE_KEY, '');

  const templates = useMemo(
    () => stripLegacySeedRules(ensureSeeded(sanitizeTemplates(stored))),
    [stored],
  );

  // Latest stored value for async merge paths: the cloud-load effect must
  // merge against the CURRENT local doc, not the mount-time snapshot, or a
  // rule edited before the cloud reply lands gets clobbered by the merge.
  const storedRef = useRef(stored);
  useEffect(() => {
    storedRef.current = stored;
  }, [stored]);

  // One-time cleanup: persist the stripped list so legacy seed rules vanish
  // from storage too (not just from view). Runs only when stripping changed
  // something, so it never loops.
  const cleanedRef = useRef(false);
  useEffect(() => {
    if (cleanedRef.current) return;
    const before = sanitizeTemplates(ensureSeeded(stored));
    const after = stripLegacySeedRules(before);
    const changed =
      JSON.stringify(before) !== JSON.stringify(after) ||
      JSON.stringify(before) !== JSON.stringify(ensureSeeded(stored));
    if (!changed) return;
    cleanedRef.current = true;
    setStored(stampChangedTemplates(before, after, new Date().toISOString()));
  }, [stored, setStored]);

  const activeTemplate: ChecklistTemplate = useMemo(() => {
    const found = templates.find((t) => t.id === activeId);
    if (found) return found;
    return templates.find((t) => t.isActive) ?? templates[0];
  }, [templates, activeId]);

  // Latest active id without re-creating the persist callback on every change.
  const activeIdRef = useRef(activeId);
  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  const [syncFailed, setSyncFailed] = useState(false);

  const pushToCloud = useCallback(
    async (next: ChecklistTemplate[], nextActiveId: string, opts?: { force?: boolean }) => {
      // Nothing meaningful to publish yet (a blank seed is not a checklist).
      // User-initiated edits pass force: deleting the last rule must publish
      // the empty doc, otherwise the cloud keeps the old rules forever and
      // the merge resurrects them on this/other devices.
      const meaningful = next.some((t) => t.items.length > 0 || !isBlankSeed(t));
      if (!meaningful && !opts?.force) return;
      try {
        const m = await import('../services/dataService');
        await m.dataService.saveDisciplineSettings({
          checklistTemplates: next,
          activeChecklistTemplateId: nextActiveId,
        });
        setSyncFailed(false);
      } catch {
        // Offline or table missing — local cache stays authoritative, but
        // surface it so the user knows rules are not backed up yet.
        setSyncFailed(true);
      }
    },
    []
  );

  const retrySync = useCallback(() => {
    void pushToCloud(templates, activeTemplate.id, { force: true });
  }, [pushToCloud, templates, activeTemplate.id]);

  // Pull the cloud copy once and merge it into the local cache.
  const cloudLoadedRef = useRef(false);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const m = await import('../services/dataService');
        const remote = await m.dataService.getDisciplineSettings();
        if (!alive || !remote) return;
        cloudLoadedRef.current = true;
        const remoteTemplates = sanitizeTemplates(
          Array.isArray(remote.checklistTemplates) ? remote.checklistTemplates : []
        );
        // Merge against the CURRENT local doc (storedRef), not the mount-time
        // snapshot — edits made while the cloud load was in flight survive.
        const localTemplates = sanitizeTemplates(ensureSeeded(storedRef.current));
        const merged = stripLegacySeedRules(mergeTemplates(localTemplates, remoteTemplates));
        if (merged.length === 0) return;
        const mergedActiveId = resolveActiveId(
          merged,
          activeIdRef.current,
          remote.activeChecklistTemplateId || '',
          remoteTemplates
        );
        setStored(merged);
        storedRef.current = merged;
        setActiveId(mergedActiveId);
        // Publish whenever the merge differs from the cloud doc (local edits
        // made offline / during load, or sanitization healing a corrupt doc).
        if (JSON.stringify(merged) !== JSON.stringify(remoteTemplates)) {
          await pushToCloud(merged, mergedActiveId);
        }
      } catch {
        // Cloud unreachable — keep the local cache.
      }
    })();
    return () => {
      alive = false;
    };
    // Runs once on mount: later changes flow through persist().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persist = useCallback(
    (next: ChecklistTemplate[]) => {
      // Stamp only templates that actually changed — blanket stamping makes
      // untouched templates win the cross-device merge over newer edits.
      const stamped = stampChangedTemplates(storedRef.current, next, new Date().toISOString());
      storedRef.current = stamped;
      setStored(stamped);
      void pushToCloud(stamped, activeIdRef.current, { force: true });
    },
    [pushToCloud, setStored],
  );

  const setActiveTemplate = useCallback(
    (id: string) => {
      setActiveId(id);
      activeIdRef.current = id;
      const stamped = stampChangedTemplates(
        storedRef.current,
        templates.map((t) => ({ ...t, isActive: t.id === id })),
        new Date().toISOString()
      );
      storedRef.current = stamped;
      setStored(stamped);
      void pushToCloud(stamped, id, { force: true });
    },
    [pushToCloud, setActiveId, setStored, templates],
  );

  const addItem = useCallback(
    (text: string, phase: ChecklistPhase) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const item: ChecklistTemplateItem = { id: newItemId(), text: trimmed, phase };
      persist(templates.map((t) => (t.id === activeTemplate.id ? { ...t, items: [...t.items, item] } : t)));
    },
    [persist, templates, activeTemplate.id],
  );

  const updateItem = useCallback(
    (itemId: string, patch: Partial<Pick<ChecklistTemplateItem, 'text' | 'phase'>>) => {
      persist(
        templates.map((t) =>
          t.id === activeTemplate.id
            ? { ...t, items: t.items.map((i) => (i.id === itemId ? { ...i, ...patch } : i)) }
            : t,
        ),
      );
    },
    [persist, templates, activeTemplate.id],
  );

  const removeItem = useCallback(
    (itemId: string) => {
      persist(
        templates.map((t) =>
          t.id === activeTemplate.id ? { ...t, items: t.items.filter((i) => i.id !== itemId) } : t,
        ),
      );
    },
    [persist, templates, activeTemplate.id],
  );

  const moveItem = useCallback(
    (itemId: string, direction: -1 | 1) => {
      persist(
        templates.map((t) => {
          if (t.id !== activeTemplate.id) return t;
          const idx = t.items.findIndex((i) => i.id === itemId);
          const swap = idx + direction;
          if (idx < 0 || swap < 0 || swap >= t.items.length) return t;
          const items = t.items.slice();
          [items[idx], items[swap]] = [items[swap], items[idx]];
          return { ...t, items };
        }),
      );
    },
    [persist, templates, activeTemplate.id],
  );

  const renameTemplate = useCallback(
    (name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      persist(templates.map((t) => (t.id === activeTemplate.id ? { ...t, name: trimmed } : t)));
    },
    [persist, templates, activeTemplate.id],
  );

  const createTemplate = useCallback(
    (name = 'New Checklist') => {
      const now = new Date().toISOString();
      const template: ChecklistTemplate = {
        id: newTemplateId(),
        name: name.trim() || 'New Checklist',
        isActive: false,
        createdAt: now,
        updatedAt: now,
        items: [],
      };
      persist([...templates, template]);
      return template;
    },
    [persist, templates]
  );

  const deleteTemplate = useCallback(
    (id: string) => {
      let remaining = templates.filter((t) => t.id !== id);
      if (remaining.length === 0) remaining = [blankTemplate()];
      const wasActive = activeTemplate.id === id;
      const nextActiveId = wasActive ? remaining[0].id : activeIdRef.current;
      if (wasActive) {
        setActiveId(nextActiveId);
        activeIdRef.current = nextActiveId;
      }
      persist(remaining.map((t) => ({ ...t, isActive: t.id === nextActiveId })));
    },
    [persist, templates, activeTemplate.id, setActiveId]
  );

  return {
    templates,
    activeTemplate,
    setActiveTemplate,
    addItem,
    updateItem,
    removeItem,
    moveItem,
    renameTemplate,
    createTemplate,
    deleteTemplate,
    syncFailed,
    retrySync,
  };
};
