import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { KeyRound, Plus, RefreshCw, Trash2, X, Check, Copy, Download, ShieldCheck, Bot } from 'lucide-react';
import { supabase } from '../lib/supabase';
import type { Portfolio } from '../types';
import { listApiKeys, notifyAgentKeysChanged, type ApiKeyRow } from '../lib/agentKeys';
import {
  buildAgentGuide,
  JFX_API_BASE,
  JFX_CTRADER_TRADE_URL,
  JFX_CTRADER_CANDLES_URL,
} from '../lib/agentGuide';
import { API_KEY_SCOPE_GROUPS, type ApiKeyScope } from '../lib/apiKeyScopes';

type ApiKey = ApiKeyRow;
type Scope = ApiKeyScope;

const scopeGroups = API_KEY_SCOPE_GROUPS;

const formatDate = (value: string | null) => (value ? new Date(value).toLocaleDateString() : 'Never');
const DEFAULT_SCOPES: Scope[] = ['trades:read', 'trades:write'];

interface ApiKeysPanelProps {
  isDarkMode: boolean;
  /** User portfolios; active `source='agent'` ones can be bound to a key. */
  portfolios?: Portfolio[];
  /** Deep-link: preselect this Agent portfolio in the create modal. */
  initialPortfolioId?: string | null;
  /** Currently active portfolio — preselected when it is an Agent portfolio. */
  defaultPortfolioId?: string | null;
  /** Deep-link: increment to open the create modal (0 = don't open). */
  openCreateSignal?: number;
}

export function ApiKeysPanel({
  isDarkMode,
  portfolios = [],
  initialPortfolioId = null,
  defaultPortfolioId = null,
  openCreateSignal = 0,
}: ApiKeysPanelProps) {
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<Scope[]>([...DEFAULT_SCOPES]);
  const [expiry, setExpiry] = useState('90');
  const [selectedPortfolioId, setSelectedPortfolioId] = useState('');
  const [rawKey, setRawKey] = useState<string | null>(null);
  const [rawKeyPortfolio, setRawKeyPortfolio] = useState<{ id: string; name: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedGuide, setCopiedGuide] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const seenCreateSignal = useRef(0);

  // Only active Agent portfolios can be bound to a key (the RPC enforces this too).
  const agentPortfolios = useMemo(
    () => portfolios.filter((p) => p.source === 'agent' && !p.isArchived),
    [portfolios],
  );
  const portfolioNameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const p of portfolios) map[p.id] = p.name;
    return map;
  }, [portfolios]);

  // Filter out any revoked keys: only display active keys
  const activeKeys = useMemo(() => keys.filter((k) => k.status === 'active'), [keys]);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await listApiKeys();
      setKeys(list);
    } catch (err: any) {
      setError(err?.message || 'Failed to load keys.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const pickDefaultPortfolioId = () => {
    if (initialPortfolioId && agentPortfolios.some((p) => p.id === initialPortfolioId)) {
      return initialPortfolioId;
    }
    if (defaultPortfolioId && agentPortfolios.some((p) => p.id === defaultPortfolioId)) {
      return defaultPortfolioId;
    }
    return agentPortfolios[0]?.id || '';
  };

  // Keep the selector valid when the portfolio list changes. Keys are always
  // bound to an Agent portfolio, so default to the active/first one.
  useEffect(() => {
    setSelectedPortfolioId((current) => {
      if (current && agentPortfolios.some((p) => p.id === current)) return current;
      return pickDefaultPortfolioId();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentPortfolios, initialPortfolioId, defaultPortfolioId]);

  // Deep-link from Agent Home: open the create modal with the portfolio preselected.
  useEffect(() => {
    if (openCreateSignal <= 0 || openCreateSignal === seenCreateSignal.current) return;
    seenCreateSignal.current = openCreateSignal;
    setModalError(null);
    setSelectedPortfolioId(pickDefaultPortfolioId());
    setCreating(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openCreateSignal, initialPortfolioId, defaultPortfolioId, agentPortfolios]);

  const expiresAt = useMemo(() => {
    if (expiry === 'never') return null;
    const next = new Date();
    next.setDate(next.getDate() + Number(expiry));
    return next.toISOString();
  }, [expiry]);

  const handleCreate = async () => {
    setModalError(null);
    const trimmedName = name.trim() || `API Key ${activeKeys.length + 1}`;
    if (!selectedPortfolioId) {
      setModalError('Select an Agent portfolio. Every key is locked to one Agent portfolio.');
      return;
    }
    if (!scopes.length) {
      setModalError('Please choose at least one permission scope.');
      return;
    }

    setIsSubmitting(true);
    try {
      const { data, error } = await supabase.rpc('generate_api_key', {
        p_name: trimmedName,
        p_scopes: scopes,
        p_expires_at: expiresAt,
        p_portfolio_id: selectedPortfolioId,
      });

      if (error) {
        setModalError(error.message);
        return;
      }

      const boundPortfolio = selectedPortfolioId
        ? agentPortfolios.find((p) => p.id === selectedPortfolioId) || null
        : null;
      setRawKey(data?.raw_key ?? null);
      setRawKeyPortfolio(boundPortfolio ? { id: boundPortfolio.id, name: boundPortfolio.name } : null);
      setCreating(false);
      setName('');
      setScopes([...DEFAULT_SCOPES]);
      setSelectedPortfolioId('');
      await load();
      notifyAgentKeysChanged();
    } catch (err: any) {
      setModalError(err?.message || 'Failed to generate API key.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRevoke = async (key: ApiKey) => {
    if (!window.confirm(`Revoke “${key.name}”? Any tools using this key will be disconnected immediately.`)) {
      return;
    }
    // Optimistically update list to instantly remove card
    setKeys((prev) => prev.filter((k) => k.id !== key.id));

    try {
      const { data, error } = await supabase.rpc('revoke_api_key', { p_key_id: key.id });
      if (error) {
        setError(error.message);
        await load();
      } else if (!data) {
        setError('Key could not be revoked.');
        await load();
      } else {
        notifyAgentKeysChanged();
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to revoke key.');
      await load();
    }
  };

  const toggleScope = (scope: Scope) => {
    setScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]));
  };

  const downloadEnv = () => {
    if (!rawKey) return;
    const content = `# JFX Journal API Key\nJFX_KEY=${rawKey}\nJFX_BASE=${JFX_API_BASE}\nJFX_CTRADER_TRADE_URL=${JFX_CTRADER_TRADE_URL}\nJFX_CTRADER_CANDLES_URL=${JFX_CTRADER_CANDLES_URL}\n`;
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'jfx-api.env';
    link.click();
    URL.revokeObjectURL(url);
  };

  const cardClass = isDarkMode ? 'border-white/[0.08] bg-black/40' : 'border-slate-200 bg-white';
  const inputClass = isDarkMode ? 'border-white/10 bg-white/5 text-white' : 'border-slate-200 bg-white text-slate-900';

  return (
    <div className={`devtools api-keys-panel w-full max-w-full min-w-0 overflow-hidden rounded-2xl border p-4 ${cardClass}`}>
      {/* Minimal Header */}
      <div className="flex items-center justify-between gap-3 pb-3 border-b border-white/[0.06]">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#FF4F01]/10 text-[#FF4F01]">
            <KeyRound size={18} />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-black text-white truncate">Personal API Keys</h3>
            <p className="text-[11px] text-zinc-400 truncate">Connect Cursor, Claude &amp; trading bots</p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setModalError(null);
              setCreating(true);
            }}
            className="flex h-9 items-center gap-1.5 rounded-xl bg-[#FF4F01] px-3 text-xs font-black text-white hover:bg-[#e04501] active:scale-95 transition-all shadow-sm shadow-[#FF4F01]/25"
          >
            <Plus size={15} />
            <span>New Key</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="mt-3 flex items-center justify-between rounded-xl bg-rose-500/10 border border-rose-500/20 px-3 py-2 text-xs text-rose-400">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-rose-400 hover:text-rose-200">
            <X size={14} />
          </button>
        </div>
      )}

      {/* Keys List */}
      <div className="mt-3">
        {loading && activeKeys.length === 0 ? (
          <div className="flex items-center justify-center py-8 text-xs text-zinc-500">
            <RefreshCw size={14} className="animate-spin mr-2 text-[#FF4F01]" />
            Loading keys...
          </div>
        ) : activeKeys.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/10 py-5 px-4 text-center bg-white/[0.01]">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[#FF4F01]/10 text-[#FF4F01] mb-2">
              <KeyRound size={18} />
            </div>
            <p className="text-xs font-bold text-white">No active API keys</p>
            <p className="mt-1 text-[11px] text-zinc-400">
              Generate a key to give your AI assistants journal access.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {activeKeys.map((key) => (
              <div
                key={key.id}
                className="rounded-xl bg-white/[0.06] p-3 space-y-2 transition-colors"
              >
                {/* Line 1: Name + Active Pill + Revoke button */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <p className="text-xs font-black text-white truncate">{key.name}</p>
                    <span className="shrink-0 text-[9px] font-black uppercase text-emerald-400">
                      Active
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleRevoke(key)}
                    title="Revoke key"
                    className="shrink-0 flex items-center gap-1 px-2.5 py-1 rounded-lg text-rose-400 hover:text-rose-300 active:scale-95 text-[11px] font-bold transition-all"
                  >
                    <Trash2 size={12} />
                    <span>Revoke</span>
                  </button>
                </div>

                {/* Line 2: Monospace Key Prefix + bound Agent portfolio */}
                <div className="flex items-center justify-between gap-2">
                  <code className="text-xs font-mono font-bold text-[#FF4F01] tracking-wider select-all">
                    {key.key_prefix}_••••••••
                  </code>
                  {key.portfolio_id && (
                    <span className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-[#FF4F01]/25 bg-[#FF4F01]/10 px-2 py-0.5 text-[9px] font-black uppercase tracking-wide text-[#FF4F01] max-w-[55%] truncate" title="Bound Agent portfolio">
                      <Bot size={10} className="shrink-0" />
                      <span className="truncate">{portfolioNameById[key.portfolio_id] || 'Agent portfolio'}</span>
                    </span>
                  )}
                </div>

                {/* Line 3: Scopes & Last Used */}
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/[0.04]">
                  <div className="flex flex-wrap gap-1">
                    {key.scopes.map((scope) => (
                      <span
                        key={scope}
                        className="rounded bg-white/5 border border-white/5 px-1.5 py-0.5 text-[9px] font-semibold text-zinc-300"
                      >
                        {scope}
                      </span>
                    ))}
                  </div>
                  <span className="shrink-0 text-[10px] text-zinc-400">
                    Used: {formatDate(key.last_used_at)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Create Key Modal */}
      {creating &&
        createPortal(
          <div
            className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/85 backdrop-blur-md"
            onClick={(e) => {
              if (e.target === e.currentTarget) setCreating(false);
            }}
          >
            <div
              style={{ width: 'min(92vw, 420px)', minWidth: '280px' }}
              className={`max-h-[85vh] overflow-y-auto rounded-2xl border p-5 shadow-2xl flex flex-col shrink-0 ${
                isDarkMode ? 'border-white/10 bg-[#141414] text-white' : 'border-slate-200 bg-white text-slate-900'
              }`}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal Header */}
              <div className="flex items-center justify-between pb-3 border-b border-white/[0.08]">
                <div className="flex items-center gap-2">
                  <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#FF4F01]/10 text-[#FF4F01]">
                    <KeyRound size={15} />
                  </div>
                  <h3 className="text-sm font-black">Generate API Key</h3>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setCreating(false);
                    setModalError(null);
                  }}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 hover:text-white"
                >
                  <X size={16} />
                </button>
              </div>

              {modalError && (
                <div className="mt-3 rounded-lg bg-rose-500/10 border border-rose-500/20 p-2.5 text-xs text-rose-400">
                  {modalError}
                </div>
              )}

              {/* Form Body */}
              <div className="mt-3 space-y-3">
                <div>
                  <label className="block text-[11px] font-bold text-zinc-400 uppercase tracking-wider mb-1">
                    Key Name
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Cursor Assistant, cTrader Bot"
                    className={`w-full rounded-xl border px-3 py-2 text-xs outline-none focus:border-[#FF4F01] transition-colors ${inputClass}`}
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-zinc-400 uppercase tracking-wider mb-1">
                    Agent portfolio (required)
                  </label>
                  {agentPortfolios.length > 0 ? (
                    <>
                      <select
                        value={selectedPortfolioId}
                        onChange={(e) => setSelectedPortfolioId(e.target.value)}
                        className={`w-full rounded-xl border px-3 py-2 text-xs outline-none focus:border-[#FF4F01] ${inputClass}`}
                      >
                        {agentPortfolios.map((portfolio) => (
                          <option key={portfolio.id} value={portfolio.id}>
                            {portfolio.name}
                          </option>
                        ))}
                      </select>
                      <p className="mt-1.5 text-[10px] leading-snug text-zinc-400">
                        Every key is locked to this Agent portfolio: reads/writes are scoped to it and broker execution can only use its linked cTrader account (409 agent_portfolio_no_broker_account if none linked).
                      </p>
                    </>
                  ) : (
                    <p className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-3 py-2 text-[10px] leading-snug text-zinc-400">
                      No Agent portfolios yet. Create one from Portfolios → Agent, then come back to create its key.
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-zinc-400 uppercase tracking-wider mb-1.5">
                    Permissions
                  </label>
                  <div className="space-y-2">
                    {scopeGroups.map((group) => (
                      <div
                        key={group.label}
                        className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-2 space-y-1.5"
                      >
                        <p className="text-[10px] font-black uppercase text-zinc-500 tracking-wider">
                          {group.label}
                        </p>
                        <div className="grid grid-cols-1 gap-1">
                          {group.items.map((item) => {
                            const isChecked = scopes.includes(item.value);
                            return (
                              <label
                                key={item.value}
                                className="flex cursor-pointer items-center gap-2 rounded-lg p-1 text-xs hover:bg-white/[0.03] transition-colors"
                              >
                                <input
                                  type="checkbox"
                                  className="h-4 w-4 rounded accent-[#FF4F01]"
                                  checked={isChecked}
                                  onChange={() => toggleScope(item.value)}
                                />
                                <div className="min-w-0">
                                  <span className="font-bold text-white text-[11px] block">{item.label}</span>
                                  {item.desc && (
                                    <span className="text-[10px] text-zinc-400 block">{item.desc}</span>
                                  )}
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-zinc-400 uppercase tracking-wider mb-1">
                    Expiration
                  </label>
                  <select
                    value={expiry}
                    onChange={(e) => setExpiry(e.target.value)}
                    className={`w-full rounded-xl border px-3 py-2 text-xs outline-none ${inputClass}`}
                  >
                    <option value="30">30 days</option>
                    <option value="90">90 days</option>
                    <option value="180">180 days</option>
                    <option value="365">1 year</option>
                    <option value="never">Never expires</option>
                  </select>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="mt-5 flex items-center gap-2 pt-3 border-t border-white/[0.08]">
                <button
                  type="button"
                  onClick={() => {
                    setCreating(false);
                    setModalError(null);
                  }}
                  className="flex-1 min-h-[42px] rounded-xl border border-white/10 bg-white/5 px-4 text-xs font-bold text-zinc-300 hover:bg-white/10 active:scale-95 transition-all"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSubmitting || !selectedPortfolioId}
                  onClick={() => void handleCreate()}
                  className="flex-1 min-h-[42px] rounded-xl bg-[#FF4F01] px-4 text-xs font-black text-white hover:bg-[#e04501] active:scale-95 transition-all disabled:opacity-50 flex items-center justify-center gap-1.5 shadow-sm shadow-[#FF4F01]/30"
                >
                  {isSubmitting ? (
                    <>
                      <RefreshCw size={13} className="animate-spin" />
                      Generating...
                    </>
                  ) : (
                    'Generate Key'
                  )}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Reveal Generated Key Modal */}
      {rawKey &&
        createPortal(
          <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/90 backdrop-blur-md">
            <div
              style={{ width: 'min(92vw, 420px)', minWidth: '280px' }}
              className={`max-h-[85vh] overflow-y-auto rounded-2xl border p-5 shadow-2xl flex flex-col shrink-0 ${
                isDarkMode ? 'border-white/10 bg-[#141414] text-white' : 'border-slate-200 bg-white text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2 text-emerald-400">
                <ShieldCheck size={20} />
                <h3 className="text-sm font-black text-white">API Key Generated</h3>
              </div>
              <p className="mt-1 text-[11px] text-amber-400 leading-relaxed">
                Save this key now. For your security, it will never be displayed again.
              </p>

              <div className="mt-3 rounded-xl border border-white/10 bg-black/50 p-2.5">
                <code className="block break-all font-mono text-[11px] text-zinc-200 select-all">
                  {rawKey}
                </code>
              </div>

              {rawKeyPortfolio && (
                <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-[#FF4F01]/25 bg-[#FF4F01]/10 px-2.5 py-1.5 text-[10px] font-bold text-[#FF4F01]">
                  <Bot size={12} className="shrink-0" />
                  <span className="truncate">Bound to Agent portfolio: {rawKeyPortfolio.name}</span>
                </div>
              )}

              <div className="mt-3 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(rawKey);
                    setCopiedKey(true);
                    setTimeout(() => setCopiedKey(false), 2000);
                  }}
                  className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-[#FF4F01] px-3 text-xs font-black text-white active:scale-95 transition-all"
                >
                  {copiedKey ? <Check size={14} /> : <Copy size={14} />}
                  <span>{copiedKey ? 'Copied' : 'Copy Key'}</span>
                </button>

                <button
                  type="button"
                  onClick={downloadEnv}
                  className="flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 text-xs font-bold text-zinc-200 hover:bg-white/10 active:scale-95 transition-all"
                >
                  <Download size={14} />
                  <span>.env File</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  const guide = buildAgentGuide(
                    rawKeyPortfolio
                      ? { portfolioId: rawKeyPortfolio.id, portfolioName: rawKeyPortfolio.name }
                      : {},
                  );
                  void navigator.clipboard.writeText(guide);
                  setCopiedGuide(true);
                  setTimeout(() => setCopiedGuide(false), 2000);
                }}
                className="mt-2 flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 text-xs font-bold text-zinc-200 hover:bg-white/10 active:scale-95 transition-all"
              >
                {copiedGuide ? <Check size={14} /> : <Bot size={14} />}
                <span>{copiedGuide ? 'Guide copied' : 'Copy agent guide'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setRawKey(null);
                  setRawKeyPortfolio(null);
                  setCopiedKey(false);
                  setCopiedGuide(false);
                }}
                className="mt-3 w-full min-h-[40px] rounded-xl border border-white/10 bg-white/5 text-xs font-black text-white hover:bg-white/10 active:scale-95 transition-all"
              >
                Done
              </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

