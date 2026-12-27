import React, { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, Check, X, ChevronDown } from 'lucide-react';
import type { ChecklistPhase, ChecklistTemplateItem } from '../../types';
import { useChecklistTemplates } from '../../lib/useChecklistTemplates';
import { WidgetHelpDrawer } from '../ui/WidgetHelpDrawer';
import { haptic } from '../../lib/haptics';

interface ChecklistBuilderProps {
  isDarkMode?: boolean;
  helpSignal?: number;
  /** Called once the incoming helpSignal has opened the help drawer, so the parent can reset it. */
  onHelpHandled?: () => void;
}

const PHASE_SHORT: Record<ChecklistPhase, string> = {
  'pre-entry': 'Before',
  'in-trade': 'In',
  'post-trade': 'After',
};

/** Accordion section headings (2+ words); chips keep PHASE_SHORT for tight space. */
const PHASE_HEADING: Record<ChecklistPhase, string> = {
  'pre-entry': 'Before Entry',
  'in-trade': 'During Trade',
  'post-trade': 'After Exit',
};

const PHASE_ORDER: ChecklistPhase[] = ['pre-entry', 'in-trade', 'post-trade'];

const PHASE_BADGE: Record<ChecklistPhase, string> = {
  'pre-entry': 'text-emerald-400',
  'in-trade': 'text-sky-400',
  'post-trade': 'text-amber-400',
};

/**
 * Rule card: text + visible edit button. The phase is conveyed by the
 * accordion section the card sits in, so no per-card phase badge is shown.
 * Tap card or pencil to expand inline editor (input + phase chips + save/delete).
 */
const RuleCard: React.FC<{
  item: ChecklistTemplateItem;
  isDarkMode: boolean;
  editing: boolean;
  editText: string;
  onEditText: (v: string) => void;
  onBeginEdit: () => void;
  onCommitEdit: () => void;
  onCancelEdit: () => void;
  onPhase: (phase: ChecklistPhase) => void;
  onDelete: () => void;
}> = ({
  item,
  isDarkMode,
  editing,
  editText,
  onEditText,
  onBeginEdit,
  onCommitEdit,
  onCancelEdit,
  onPhase,
  onDelete,
}) => {
  const muted = isDarkMode ? 'text-zinc-500' : 'text-slate-400';
  const input = isDarkMode
    ? 'bg-black border-zinc-800 text-zinc-100 placeholder:text-zinc-600'
    : 'bg-slate-50 border-slate-200 text-slate-900 placeholder:text-slate-400';
  const cardBg = isDarkMode ? 'bg-[#0a0a0a]' : 'bg-white border border-slate-200';

  if (editing) {
    return (
      <div className={`rounded-xl border-0 p-3 space-y-2.5 ${cardBg}`}>
        <input
          autoFocus
          value={editText}
          onChange={(e) => onEditText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') onCommitEdit(); if (e.key === 'Escape') onCancelEdit(); }}
          aria-label="Edit rule text"
          className={`w-full rounded-lg border px-3 py-2.5 text-sm outline-none ${input}`}
        />
        <div className="flex items-center gap-1.5 flex-wrap">
          {PHASE_ORDER.map((phase) => (
            <button
              key={phase}
              onClick={() => { try { haptic.selection(); } catch {} onPhase(phase); }}
              className={`px-2.5 py-0 rounded-lg text-[10px] font-black uppercase tracking-widest touch-manipulation ${
                item.phase === phase ? 'bg-[#FF4F01] text-white' : `${muted} ${isDarkMode ? 'bg-white/[0.04]' : 'bg-slate-100'}`
              }`}
            >
              {PHASE_SHORT[phase]}
            </button>
          ))}
          <span className="flex-1" />
          <button onClick={onCancelEdit} aria-label="Cancel edit" className={`w-9 h-4 rounded-lg flex items-center justify-center touch-manipulation ${muted}`}>
            <X size={13} />
          </button>
          <button
            onClick={() => { try { haptic.medium(); } catch {} onDelete(); }}
            aria-label="Delete rule"
            className="w-9 h-4 rounded-lg flex items-center justify-center text-rose-500/80 touch-manipulation"
          >
            <Trash2 size={13} />
          </button>
          <button onClick={onCommitEdit} aria-label="Save rule" className="w-9 h-4 rounded-lg bg-[#FF4F01] text-white flex items-center justify-center touch-manipulation">
            <Check size={13} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      onClick={() => { try { haptic.selection(); } catch {} onBeginEdit(); }}
      className={`rounded-xl border-0 p-3 flex items-center gap-3 cursor-pointer active:scale-[0.99] transition-transform ${cardBg}`}
    >
      <p className={`flex-1 min-w-0 text-[13px] leading-snug ${isDarkMode ? 'text-zinc-200' : 'text-slate-800'}`}>
        {item.text}
      </p>
      <span aria-hidden className={`shrink-0 w-8 h-8 rounded-lg flex items-center justify-center ${isDarkMode ? 'bg-white/[0.04] text-zinc-400' : 'bg-slate-100 text-slate-500'}`}>
        <Pencil size={13} />
      </span>
    </div>
  );
};

export const ChecklistBuilder: React.FC<ChecklistBuilderProps> = ({ isDarkMode = true, helpSignal = 0, onHelpHandled }) => {
  const {
    activeTemplate,
    addItem,
    updateItem,
    removeItem,
    syncFailed,
    retrySync,
  } = useChecklistTemplates();
  const [openPhases, setOpenPhases] = useState<Record<ChecklistPhase, boolean>>({
    'pre-entry': false,
    'in-trade': false,
    'post-trade': false,
  });
  const [composerOpen, setComposerOpen] = useState(false);
  const [newText, setNewText] = useState('');
  const [newPhase, setNewPhase] = useState<ChecklistPhase>('pre-entry');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    if (helpSignal > 0) {
      setHelpOpen(true);
      onHelpHandled?.();
    }
  }, [helpSignal, onHelpHandled]);

  const togglePhaseAccordion = (phaseId: ChecklistPhase) => {
    try { haptic.selection(); } catch {}
    setOpenPhases((prev) => ({ ...prev, [phaseId]: !prev[phaseId] }));
  };

  const muted = isDarkMode ? 'text-zinc-500' : 'text-slate-400';
  const input = isDarkMode
    ? 'bg-black border-zinc-800 text-zinc-100 placeholder:text-zinc-600'
    : 'bg-slate-50 border-slate-200 text-slate-900 placeholder:text-slate-400';
  const sheetBg = isDarkMode ? 'bg-[#0a0a0a]' : 'bg-white';

  const openComposer = () => {
    try { haptic.light(); } catch {}
    setNewText('');
    setNewPhase('pre-entry');
    setComposerOpen(true);
  };

  const closeComposer = () => {
    setComposerOpen(false);
    setNewText('');
  };

  const handleAdd = () => {
    if (!newText.trim()) return;
    try { haptic.medium(); } catch {}
    addItem(newText, newPhase);
    // Reveal the card the new rule landed in, otherwise it looks like nothing happened.
    setOpenPhases((prev) => ({ ...prev, [newPhase]: true }));
    closeComposer();
  };

  const commitEdit = () => {
    if (editingId && editText.trim()) updateItem(editingId, { text: editText.trim() });
    setEditingId(null);
    setEditText('');
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditText('');
  };

  return (
    <div className="space-y-2.5 pb-24">
      {syncFailed && (
        <div className="flex items-center justify-between gap-2 px-1">
          <p className="text-[11px] font-bold text-amber-300">Not synced: rules only on this device</p>
          <button
            type="button"
            onClick={() => { try { haptic.selection(); } catch {} retrySync(); }}
            className="text-[11px] font-black text-amber-200 underline active:scale-95"
          >
            Retry
          </button>
        </div>
      )}

      {/* 3 phase accordion cards: Before Entry, During Trade, After Exit */}
      {PHASE_ORDER.map((phaseId) => {
        const items = activeTemplate.items.filter((i) => i.phase === phaseId);
        const isOpen = openPhases[phaseId];
        return (
          <section key={phaseId} className="space-y-1.5">
            <button
              type="button"
              onClick={() => togglePhaseAccordion(phaseId)}
              aria-expanded={isOpen}
              className={`w-full rounded-xl px-4 py-3.5 flex items-center justify-between gap-3 text-left touch-manipulation active:scale-[0.99] transition-all ${
                isDarkMode ? 'bg-[#0a0a0a] border border-white/[0.06]' : 'bg-white border border-slate-200'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className={`text-[12px] font-black uppercase tracking-widest ${PHASE_BADGE[phaseId]}`}>
                  {PHASE_HEADING[phaseId]}
                </span>
                <span className={`text-[11px] font-bold ${isDarkMode ? 'text-zinc-500' : 'text-slate-400'}`}>
                  {items.length}
                </span>
              </div>
              <ChevronDown
                size={16}
                className={`shrink-0 transition-transform duration-200 ${
                  isOpen ? 'rotate-180 text-[#FF4F01]' : isDarkMode ? 'text-zinc-500' : 'text-slate-400'
                }`}
              />
            </button>

            {isOpen && (
              <div className="space-y-1.5 pl-1">
                {items.length === 0 ? (
                  <p className={`text-[11px] px-3 py-2.5 rounded-xl ${muted} ${isDarkMode ? 'bg-[#0a0a0a]/60' : 'bg-slate-50'}`}>
                    No {PHASE_SHORT[phaseId].toLowerCase()} rules yet.
                  </p>
                ) : (
                  items.map((item) => (
                    <RuleCard
                      key={item.id}
                      item={item}
                      isDarkMode={isDarkMode}
                      editing={editingId === item.id}
                      editText={editText}
                      onEditText={setEditText}
                      onBeginEdit={() => { setEditingId(item.id); setEditText(item.text); }}
                      onCommitEdit={commitEdit}
                      onCancelEdit={cancelEdit}
                      onPhase={(p) => {
                        updateItem(item.id, { phase: p });
                        // Keep the editor visible after the move by expanding the destination card.
                        setOpenPhases((prev) => ({ ...prev, [p]: true }));
                      }}
                      onDelete={() => removeItem(item.id)}
                    />
                  ))
                )}
              </div>
            )}
          </section>
        );
      })}

      {/* Prominent add button */}
      <button
        onClick={openComposer}
        aria-label="New rule"
        className={`w-full rounded-xl py-3.5 flex items-center justify-center gap-2 text-[13px] font-black uppercase tracking-widest touch-manipulation active:scale-[0.99] transition-transform ${
          isDarkMode ? 'bg-[#FF4F01] text-white' : 'bg-[#FF4F01] text-white'
        }`}
      >
        <Plus size={16} strokeWidth={2.5} /> New Rule
      </button>

      {/* Bottom-sheet composer */}
      {composerOpen && (
        <div className="fixed inset-0 z-50 flex items-end" role="dialog" aria-modal="true" aria-label="New rule">
          <button aria-label="Close" onClick={closeComposer} className="absolute inset-0 bg-black/70 backdrop-blur-sm" />
          <div className={`relative w-full rounded-t-2xl border-0 p-4 pb-6 space-y-4 animate-in slide-in-from-bottom duration-200 ${sheetBg} shadow-2xl`}>
            <div className="flex items-center justify-between">
              <h2 className={`text-[13px] font-black uppercase tracking-widest ${isDarkMode ? 'text-white' : 'text-slate-900'}`}>New Rule</h2>
              <button onClick={closeComposer} aria-label="Close composer" className={`w-8 h-8 rounded-lg flex items-center justify-center ${muted}`}>
                <X size={16} />
              </button>
            </div>
            <input
              autoFocus
              value={newText}
              onChange={(e) => setNewText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleAdd(); }}
              placeholder="New rule…"
              className={`w-full rounded-xl border px-3.5 py-3 text-sm outline-none min-h-[48px] ${input}`}
            />
            <div className="space-y-2">
              <p className={`text-[10px] font-black uppercase tracking-widest ${muted}`}>Phase</p>
              <div className="flex gap-1.5">
                {PHASE_ORDER.map((phase) => (
                  <button
                    key={phase}
                    onClick={() => { try { haptic.selection(); } catch {} setNewPhase(phase); }}
                    className={`flex-1 py-2.5 rounded-lg text-[11px] font-black uppercase tracking-widest touch-manipulation ${
                      newPhase === phase
                        ? 'bg-[#FF4F01] text-white'
                        : isDarkMode ? 'bg-white/[0.04] text-zinc-500' : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {PHASE_SHORT[phase]}
                  </button>
                ))}
              </div>
            </div>
            <button
              onClick={handleAdd}
              disabled={!newText.trim()}
              aria-label="Add rule"
              className="w-full rounded-xl py-3.5 bg-[#FF4F01] text-white text-[13px] font-black uppercase tracking-widest touch-manipulation disabled:opacity-40 active:scale-[0.99] transition-transform"
            >
              Add Rule
            </button>
          </div>
        </div>
      )}

      <WidgetHelpDrawer
        isOpen={helpOpen}
        widgetId="strategyRulesChecklists"
        onClose={() => setHelpOpen(false)}
        isDarkMode={isDarkMode}
      />
    </div>
  );
};
