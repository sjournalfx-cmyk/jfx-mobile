import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  Copy,
  KeyRound,
  Lock,
  Minus,
  Plus,
  RefreshCw,
  SquarePlus,
  Trophy,
  X,
} from 'lucide-react';
import type { Portfolio } from '../types';
import { supabase } from '../lib/supabase';
import { listApiKeys, notifyAgentKeysChanged } from '../lib/agentKeys';
import { buildAgentGuide, JFX_API_BASE } from '../lib/agentGuide';
import { ALL_API_KEY_SCOPES, API_KEY_SCOPE_GROUPS } from '../lib/apiKeyScopes';
import { haptic } from '../lib/haptics';
import { openExternalUrl } from '../lib/capacitor';
import { useToast } from './ui/Toast';
import { CtraderBrokersDrawer } from './ctrader/CtraderBrokersDrawer';
import { CtraderPropFirmsDrawer } from './ctrader/CtraderPropFirmsDrawer';
import {
  ConnectionCard,
  FEATURED_BROKER_LOGOS,
  FEATURED_PROP_FIRM_LOGOS,
  NEUTRAL_GLOW,
  ORANGE_GLOW,
} from './log-trade/NoConnectionState';

const STEP_ACCENT = '#EA464D';

const PermissionSwitch: React.FC<{
  checked: boolean;
  onChange: () => void;
  label: string;
}> = ({ checked, onChange, label }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    onClick={onChange}
    style={{
      width: 46,
      height: 26,
      minWidth: 46,
      minHeight: 0,
      borderRadius: 9999,
      position: 'relative',
      flexShrink: 0,
      backgroundColor: checked ? '#FF4F01' : '#3f3f46',
      border: 'none',
      padding: 0,
      cursor: 'pointer',
    }}
  >
    <span
      style={{
        position: 'absolute',
        top: 3,
        left: checked ? 23 : 3,
        width: 20,
        height: 20,
        borderRadius: '50%',
        backgroundColor: '#ffffff',
        transition: 'left 0.2s ease',
        boxShadow: '0 1px 3px rgba(0,0,0,0.4)',
      }}
    />
  </button>
);

/** Two overlapping "1" coins — brokers icon shown on the Step 4 card. */
const BrokersIcon: React.FC<{ size?: number }> = ({ size = 44 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 48 48"
    fill="none"
    stroke="currentColor"
    strokeWidth={2.6}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    <circle cx="31" cy="15" r="9.5" />
    <path d="M31 10.5v9M31 10.5l-2.6 2.2" />
    <path d="M21 23.5A10.5 10.5 0 1 0 27.5 41" />
    <path d="M16 31.5l3-2.2v9.2" transform="rotate(38 17.5 34)" />
  </svg>
);

type AgentId = 'claude' | 'chatgpt' | 'gemini' | 'hermes' | 'openclaw' | 'hark' | 'any';
type ExpiryChoice = '30' | '90' | 'never';
type ConnectTab = 'prompt' | 'mcp' | 'rest';
type CtraderStatus = 'pending' | 'skipped' | 'linked';

interface AgentOption {
  id: AgentId;
  label: string;
  logoSrc?: string;
  tileClass: string;
  logoClass: string;
}

const AGENTS: AgentOption[] = [
  {
    id: 'claude',
    label: 'Claude',
    logoSrc: '/agents/claude.svg',
    tileClass: 'bg-[#262626]',
    logoClass: 'w-[34px] h-[34px]',
  },
  {
    id: 'chatgpt',
    label: 'ChatGPT',
    logoSrc: '/agents/openai.svg',
    tileClass: 'bg-[#10A37F]',
    logoClass: 'w-[32px] h-[32px]',
  },
  {
    id: 'gemini',
    label: 'Gemini',
    logoSrc: '/agents/gemini.svg',
    tileClass: 'bg-[#1F1F1F]',
    logoClass: 'w-[34px] h-[34px]',
  },
  {
    id: 'hermes',
    label: 'Hermes Agent',
    logoSrc: '/agents/hermes-woman.png',
    tileClass: 'bg-white',
    logoClass: 'w-full h-full object-contain rounded-[11px]',
  },
  {
    id: 'openclaw',
    label: 'OpenClaw',
    logoSrc: '/agents/openclaw.svg',
    tileClass: 'bg-white',
    logoClass: 'w-[36px] h-[36px]',
  },
  {
    id: 'hark',
    label: 'Hark',
    logoSrc: '/agents/hark.png',
    tileClass: 'bg-transparent',
    logoClass: 'w-full h-full object-contain rounded-[11px]',
  },
  {
    id: 'any',
    label: 'Any agent',
    tileClass: 'bg-[#1C1C1C]',
    logoClass: 'w-[26px] h-[26px] text-zinc-400',
  },
];

const AGENT_INSTRUCTIONS: Record<AgentId, string[]> = {
  claude: [
    'Open Claude, then Settings, then Connectors',
    'Add a custom connector and paste',
    'Ask: "Log my last EURUSD trade in JFX"',
  ],
  chatgpt: [
    'Open ChatGPT, then Settings, then Connectors',
    'Add a custom connector and paste',
    'Ask: "Log my last EURUSD trade in JFX"',
  ],
  gemini: [
    'Open Gemini desktop version, then Settings, then click Developer mode',
    'In the Choose an app card, click Create new',
    'Copy your MCP server URL in JFX, paste it in Gemini, and click Next',
    'Paste your JFX API key on the Connect Google page and click Authorize',
  ],
  hermes: [
    'Open Hermes, then Settings, then MCP Servers',
    'Add the jfx-journal server and paste',
    'Ask: "Log my last EURUSD trade in JFX"',
  ],
  openclaw: [
    'Open OpenClaw, then Settings, then Integrations',
    'Add the JFX connector and paste',
    'Ask: "Log my last EURUSD trade in JFX"',
  ],
  hark: [
    'Open Hark, then Settings, then Connections',
    'Add the JFX connector and paste',
    'Ask: "Log my last EURUSD trade in JFX"',
  ],
  any: [
    'Open your agent, then its MCP / tool settings',
    'Add the jfx-journal server and paste',
    'Ask: "Log my last EURUSD trade in JFX"',
  ],
};

const stepLabel = (step: number): string => {
  if (step >= 5) return '';
  return `STEP ${step} OF 4`;
};

const snippetFor = (
  tab: ConnectTab,
  key: string,
  agentLabel: string,
  portfolioName: string,
  portfolioId: string | null | undefined,
): string => {
  if (tab === 'mcp') {
    return `{
  "mcpServers": {
    "jfx-journal": {
      "url": "${JFX_API_BASE}/mcp",
      "headers": {
        "Authorization": "Bearer ${key}"
      }
    }
  }
}`;
  }
  if (tab === 'prompt') {
    return `Use JFX Journal to manage trades for "${portfolioName}".
${portfolioId ? `Portfolio ID: ${portfolioId}\n` : ''}MCP URL: ${JFX_API_BASE}/mcp
REST Base: ${JFX_API_BASE}
Authorization: Bearer ${key}

Log trades via POST /v1/trades with JSON:
{ "pair": "EURUSD", "direction": "Long", "entry_price": 1.0850, "lots": 0.10 }
Read trades via GET /v1/trades?limit=10
Keep this portfolio read-only in the app.`;
  }
  return `curl -X POST "${JFX_API_BASE}/v1/trades" \\
  -H "X-API-Key: ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "pair": "EURUSD",
    "direction": "Long",
    "entry_price": 1.0850,
    "lots": 0.10
  }'

# Read recent trades
curl "${JFX_API_BASE}/v1/trades?limit=10" \\
  -H "X-API-Key: ${key}"`;
};

export interface AgentPortfolioOnboardingProps {
  portfolioName: string;
  portfolioDescription?: string;
  onCancel: () => void;
  onComplete: () => void;
  onCreatePortfolio: (input: {
    name: string;
    description?: string;
    purpose?: Portfolio['purpose'];
    source?: Portfolio['source'];
  }) => Promise<Portfolio>;
  /** Close onboarding and open the cTrader connector for the created portfolio. */
  onLinkCtrader?: (portfolio: Portfolio) => void;
  /** Persist the connected cTrader account onto the created portfolio. */
  onLinkAccount?: (portfolioId: string, account: { provider: string; externalAccountId?: string }) => Promise<void> | void;
}

export const AgentPortfolioOnboarding: React.FC<AgentPortfolioOnboardingProps> = ({
  portfolioName,
  portfolioDescription,
  onCancel,
  onComplete,
  onCreatePortfolio,
  onLinkCtrader,
  onLinkAccount,
}) => {
  const { addToast } = useToast();
  const [step, setStep] = useState(1);
  const [agentId, setAgentId] = useState<AgentId>('claude');
  const [keyName, setKeyName] = useState(`${portfolioName} · Claude`);
  const [keyNameDirty, setKeyNameDirty] = useState(false);
  const [scopes, setScopes] = useState<string[]>(['trades:write', 'trades:read']);
  const allScopesSelected = ALL_API_KEY_SCOPES.every((s) => scopes.includes(s));
  const toggleScope = (scope: string) =>
    setScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]));
  const toggleAllScopes = () =>
    setScopes(allScopesSelected ? [] : [...ALL_API_KEY_SCOPES]);
  const [expiry, setExpiry] = useState<ExpiryChoice>('90');
  const [tab, setTab] = useState<ConnectTab>('mcp');
  const [copied, setCopied] = useState(false);
  const [copiedField, setCopiedField] = useState<'mcp' | 'key' | null>(null);
  const [copiedGuide, setCopiedGuide] = useState(false);
  const [geminiAdvancedOpen, setGeminiAdvancedOpen] = useState(false);
  const [zoomedImage, setZoomedImage] = useState<{ src: string; alt: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdPortfolio, setCreatedPortfolio] = useState<Portfolio | null>(null);
  const [rawKey, setRawKey] = useState<string | null>(null);
  const [rawPrefix, setRawPrefix] = useState<string | null>(null);
  const [firstCallReceived, setFirstCallReceived] = useState(false);
  const [ctraderStatus, setCtraderStatus] = useState<CtraderStatus>('pending');
  const [ctraderMode] = useState<'demo' | 'live'>('demo');
  const [maxLotSize, setMaxLotSize] = useState('0.10');
  const [dailyLossLimit, setDailyLossLimit] = useState('100');
  const [maxOpenTrades, setMaxOpenTrades] = useState('3');
  const [symbols, setSymbols] = useState<string[]>(['EURUSD', 'GBPUSD', 'XAUUSD']);
  const [addingSymbol, setAddingSymbol] = useState(false);
  const [symbolDraft, setSymbolDraft] = useState('');
  const [openSheet, setOpenSheet] = useState<'brokers' | 'prop-firms' | null>(null);

  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  const agent = useMemo(() => AGENTS.find((a) => a.id === agentId) || AGENTS[0], [agentId]);
  const displayPortfolioName = createdPortfolio?.name || portfolioName;
  const displayKey = rawKey ? `jfx_pat_••••${rawKey.slice(-4)}` : 'jfx_pat_••••••••';
  const activeSnippet = useMemo(
    () => snippetFor(tab, displayKey, agent.label, displayPortfolioName, createdPortfolio?.id ?? null),
    [tab, displayKey, agent.label, displayPortfolioName, createdPortfolio?.id],
  );
  const copySnippet = useMemo(
    () =>
      snippetFor(
        tab,
        rawKey || displayKey,
        agent.label,
        displayPortfolioName,
        createdPortfolio?.id ?? null,
      ),
    [tab, rawKey, displayKey, agent.label, displayPortfolioName, createdPortfolio?.id],
  );

  const selectAgent = (next: AgentId) => {
    try { haptic.selection(); } catch { /* noop */ }
    setAgentId(next);
    const nextAgent = AGENTS.find((a) => a.id === next) || AGENTS[0];
    if (!keyNameDirty) {
      setKeyName(`${portfolioName} · ${nextAgent.label}`);
    }
  };

  // Poll the key while step 3 (Connect agent) is open; the waiting card turns
  // green as soon as the created key is used for the first time.
  useEffect(() => {
    if (step !== 3 || !rawPrefix || firstCallReceived) return;
    let cancelled = false;
    const check = async () => {
      try {
        const keys = await listApiKeys();
        const row = keys.find((k) => k.key_prefix === rawPrefix);
        if (!cancelled && row?.last_used_at) setFirstCallReceived(true);
      } catch {
        /* ignore polling errors; Test connection surfaces failures */
      }
    };
    const id = setInterval(() => void check(), 4000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [step, rawPrefix, firstCallReceived]);

  // cTrader OAuth returns (web redirect or native deep link) while this wizard
  // stays mounted: advance to Step 5 (ready) and link the connected account to
  // the freshly created Agent portfolio so its Home shows the live balance.
  useEffect(() => {
    const onAuthSuccess = () => {
      setCtraderStatus('linked');
      setStep(5);
      const portfolio = createdPortfolio;
      if (!portfolio || !onLinkAccount) return;
      void (async () => {
        try {
          const svc = await import('../services/ctraderService');
          const accs = await svc.getAccounts();
          const list = Array.isArray(accs) ? accs : [];
          if (!list.length) return;
          const preferred =
            list.find((a: any) => Boolean(a.isDemo) === (ctraderMode === 'demo')) || list[0];
          const id = preferred?.ctidTraderAccountId;
          if (id === undefined || id === null) return;
          await onLinkAccount(portfolio.id, { provider: 'ctrader', externalAccountId: String(id) });
        } catch (err: any) {
          addToast({
            type: 'error',
            title: 'cTrader connected, but linking failed',
            message: err?.message || 'Link the account from Agent Home → Link cTrader.',
            duration: 6000,
          });
        }
      })();
    };
    window.addEventListener('ctrader_auth_success', onAuthSuccess);
    return () => window.removeEventListener('ctrader_auth_success', onAuthSuccess);
  }, [createdPortfolio, onLinkAccount, ctraderMode, addToast]);

  const persistSafetyLocks = useCallback(() => {
    const id = createdPortfolio?.id;
    if (!id) return;
    try {
      localStorage.setItem(
        `jfx_agent_safety_${id}`,
        JSON.stringify({
          maxLotSize,
          dailyLossLimit,
          maxOpenTrades,
          allowedSymbols: symbols,
          updatedAt: new Date().toISOString(),
        }),
      );
    } catch {
      /* storage blocked */
    }
  }, [createdPortfolio?.id, maxLotSize, dailyLossLimit, maxOpenTrades, symbols]);

  const handleCreateKey = async () => {
    setError(null);
    if (rawKey && createdPortfolio) {
      setStep(3);
      return;
    }
    if (!scopes.length) {
      setError('Choose at least one permission.');
      return;
    }
    setSubmitting(true);
    try {
      let portfolio = createdPortfolio;
      if (!portfolio) {
        portfolio = await onCreatePortfolio({
          name: portfolioName,
          description: portfolioDescription,
          purpose: 'Journal',
          source: 'agent',
        });
        setCreatedPortfolio(portfolio);
        try { haptic.success(); } catch { /* noop */ }
      }
      let expiresAt: string | null = null;
      if (expiry !== 'never') {
        const next = new Date();
        next.setDate(next.getDate() + Number(expiry));
        expiresAt = next.toISOString();
      }
      const { data, error: rpcError } = await supabase.rpc('generate_api_key', {
        p_name: (keyName.trim() || `${portfolio.name} · ${agent.label}`).slice(0, 80),
        p_scopes: scopes,
        p_expires_at: expiresAt,
        p_portfolio_id: portfolio.id,
      });
      if (rpcError) throw new Error(rpcError.message || 'Could not generate the API key.');
      const createdKey = data?.raw_key;
      if (!createdKey) throw new Error('The key was not returned. Try again.');
      setRawKey(createdKey);
      setRawPrefix(data?.prefix || String(createdKey).split('_').slice(0, 3).join('_'));
      notifyAgentKeysChanged();
      try { haptic.success(); } catch { /* noop */ }
      setStep(3);
    } catch (err: any) {
      setError(err?.message || 'Could not create the API key.');
    } finally {
      setSubmitting(false);
    }
  };

  const writeClipboard = async (text: string) => {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (!ok) throw new Error('Clipboard is unavailable on this device.');
    }
  };

  const handleCopy = async () => {
    try {
      await writeClipboard(copySnippet);
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Copy failed',
        message: err?.message || 'Clipboard is unavailable.',
        duration: 4000,
      });
    }
  };

  const handleCopyField = async (field: 'mcp' | 'key', value: string) => {
    try {
      await writeClipboard(value);
      setCopiedField(field);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedField(null), 2000);
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Copy failed',
        message: err?.message || 'Clipboard is unavailable.',
        duration: 4000,
      });
    }
  };

  const handleTestConnection = async () => {
    setError(null);
    setTesting(true);
    let ok = false;
    let rejected = false;
    try {
      if (rawKey) {
        const res = tab === 'mcp'
          ? await fetch(`${JFX_API_BASE}/mcp`, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${rawKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'initialize',
                params: {
                  protocolVersion: '2025-03-26',
                  capabilities: {},
                  clientInfo: { name: 'jfx-mobile', version: '1.0.0' },
                },
              }),
            })
          : await fetch(`${JFX_API_BASE}/v1/trades?limit=1`, {
              headers: { 'X-API-Key': rawKey },
            });
        if (res.ok) {
          ok = true;
        } else if (res.status === 401) {
          rejected = true;
        }
      }
    } catch {
      /* fall through to key-list check */
    }
    if (!ok) {
      try {
        const keys = await listApiKeys();
        const row = keys.find((k) => k.key_prefix === rawPrefix);
        if (row?.last_used_at) ok = true;
      } catch {
        /* ignore */
      }
    }
    setTesting(false);
    if (ok) {
      setFirstCallReceived(true);
      setStep(4);
      return;
    }
    if (rejected) {
      setError('This key was rejected. Go back and create a new key.');
      return;
    }
    // Network/probe failures shouldn't trap the user mid-onboarding.
    setStep(4);
  };

  const handleCopyGuide = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard is unavailable on this device.');
      const guide = buildAgentGuide({
        portfolioId: createdPortfolio?.id ?? null,
        portfolioName: displayPortfolioName,
      });
      await navigator.clipboard.writeText(guide);
      setCopiedGuide(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedGuide(false), 2000);
      addToast({
        type: 'success',
        title: 'Agent instructions copied',
        message: 'Paste them into your agent.',
        duration: 3000,
      });
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Copy failed',
        message: err?.message || 'Clipboard is unavailable.',
        duration: 4000,
      });
    }
  };

  const startCtraderLink = async () => {
    persistSafetyLocks();
    try {
      const { getAuthorizeUrl, clearLoggedOut } = await import('../services/ctraderService');
      try { clearLoggedOut(); } catch { /* noop */ }
      try { localStorage.setItem('jfx_ctrader_preferred_mode', ctraderMode); } catch { /* noop */ }
      try { localStorage.setItem('jfx_agent_onboarding_ctrader', '1'); } catch { /* noop */ }
      await openExternalUrl(getAuthorizeUrl());
    } catch (err: any) {
      try { localStorage.removeItem('jfx_agent_onboarding_ctrader'); } catch { /* noop */ }
      setError(err?.message || 'Could not open cTrader authorization.');
    }
  };

  const handleLinkFromSuccess = async () => {
    setStep(4);
  };

  const handleBack = () => {
    try { haptic.selection(); } catch { /* noop */ }
    if (step === 1) {
      onCancel();
    } else if (step === 2) {
      setStep(1);
    } else if (step === 3) {
      setStep(2);
    } else if (step === 4) {
      setStep(3);
    } else {
      onComplete();
    }
  };

  const addSymbol = () => {
    const next = symbolDraft.trim().toUpperCase().replace(/[^A-Z0-9./-]/g, '').slice(0, 16);
    if (next && !symbols.includes(next)) setSymbols((prev) => [...prev, next]);
    setSymbolDraft('');
    setAddingSymbol(false);
  };

  const expiryLabel =
    expiry === '30' ? 'Expires in 30 days' : expiry === '90' ? 'Expires in 90 days' : 'Never expires';

  const headerTitle = step >= 5 ? displayPortfolioName : 'New agent portfolio';

  return (
    <div
      className="fixed inset-0 z-[10000] bg-[#000000] text-white flex flex-col select-none"
      style={{
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
      }}
      role="dialog"
      aria-label="New agent portfolio onboarding"
    >
      {/* Header */}
      <div className="relative h-10 shrink-0 flex items-center justify-center border-b border-white/[0.07] px-2">
        <button
          type="button"
          onClick={handleBack}
          aria-label="Back"
          className="absolute left-1.5 top-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center text-white active:scale-95 transition-transform"
        >
          <ChevronLeft size={22} strokeWidth={2} />
        </button>
        <h1 className="text-[21px] font-bold tracking-tight text-white truncate max-w-[68%] text-center">
          {headerTitle}
        </h1>
        {step === 4 && (
          <button
            type="button"
            onClick={() => {
              persistSafetyLocks();
              setCtraderStatus('skipped');
              setStep(5);
            }}
            className="absolute right-4 top-1/2 -translate-y-1/2 text-[14px] font-medium text-zinc-400 active:text-white"
          >
            Skip
          </button>
        )}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto no-scrollbar px-3.5 pt-3 pb-3" style={{ zoom: 0.88 }}>
        {step <= 4 && (
          <>
            <p
              className="text-[13px] font-bold uppercase tracking-wide"
              style={{ color: STEP_ACCENT }}
            >
              {stepLabel(step)}
            </p>
            <div className="mt-2 grid grid-cols-4 gap-1.5">
              {[1, 2, 3, 4].map((s) => (
                <div
                  key={s}
                  className="h-[8px] rounded-full transition-colors"
                  style={{ backgroundColor: s <= step ? STEP_ACCENT : '#27272A' }}
                />
              ))}
            </div>
          </>
        )}

        {step === 1 && (
          <div className="pt-5">
            <div className="w-14 h-14 rounded-2xl bg-[#1A0F0A] text-[#FF4F01] flex items-center justify-center">
              <Bot size={27} strokeWidth={2} />
            </div>
            <h2 className="mt-4 text-[32px] font-bold leading-[1.08] tracking-tight text-white">
              Let your AI
              <br />
              journal for you
            </h2>

            <div className="mt-5 space-y-2.5">
              {[
                { icon: KeyRound, text: 'Your agent logs trades through the JFX API' },
                { icon: Lock, text: 'Read-only in the app, so nothing changes by accident' },
                { icon: Bot, text: 'Starts empty and fills up as your agent trades' },
              ].map(({ icon: Icon, text }) => (
                <div key={text} className="flex items-center gap-3">
                  <span className="w-9 h-9 rounded-xl bg-[#1A0F0A] text-[#FF4F01] flex items-center justify-center shrink-0">
                    <Icon size={17} strokeWidth={2} />
                  </span>
                  <span className="text-[15.5px] text-zinc-200 leading-snug">{text}</span>
                </div>
              ))}
            </div>

            <p className="mt-7 text-[12px] font-bold uppercase tracking-wide text-zinc-400">
              Which agent will you use?
            </p>
            <div className="mt-3 grid grid-cols-3 gap-2.5">
              {AGENTS.map((option) => {
                const selected = option.id === agentId;
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => selectAgent(option.id)}
                    aria-pressed={selected}
                    className={`relative h-[112px] rounded-2xl border px-2 pt-4 pb-3 flex flex-col items-center justify-between transition-all active:scale-[0.98] ${
                      selected
                        ? 'border-[#FF4F01] bg-[#1A0F0A]'
                        : 'border-white/[0.09] bg-[#0E0E0E]'
                    } ${option.id === 'any' ? 'col-start-2' : ''}`}
                  >
                    {selected && (
                      <span className="absolute top-2 right-2 w-[19px] h-[19px] rounded-full bg-[#FF4F01] flex items-center justify-center">
                        <Check size={12} className="text-white" strokeWidth={3} />
                      </span>
                    )}
                    <span
                      className={`w-[52px] h-[52px] rounded-[15px] flex items-center justify-center overflow-hidden shrink-0 ${option.tileClass}`}
                    >
                      {option.logoSrc ? (
                        <img
                          src={option.logoSrc}
                          alt=""
                          draggable={false}
                          className={option.logoClass}
                        />
                      ) : (
                        <Plus className={option.logoClass} strokeWidth={2.4} />
                      )}
                    </span>
                    <span className="text-[13.5px] font-bold text-white text-center leading-tight">
                      {option.label}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="mt-4 text-center text-[12.5px] text-zinc-500">
              You can switch agents later in Manage key.
            </p>
          </div>
        )}

        {step === 2 && (
          <div className="pt-5">
            <div className="w-14 h-14 rounded-2xl bg-[#1A0F0A] text-[#FF4F01] flex items-center justify-center">
              <KeyRound size={26} strokeWidth={2} />
            </div>
            <h2 className="mt-4 text-[31px] font-bold leading-[1.1] tracking-tight text-white">
              Create your API key
            </h2>
            <p className="mt-2 text-[15px] text-zinc-400 leading-snug">
              This key lets {agent.label} write to {displayPortfolioName} only. Your other
              portfolios stay private.
            </p>

            {error && (
              <div className="mt-3 rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-300">
                {error}
              </div>
            )}

            <p className="mt-5 text-[11.5px] font-bold uppercase tracking-wide text-zinc-400">
              Key name
            </p>
            <input
              value={keyName}
              onChange={(e) => {
                setKeyName(e.target.value);
                setKeyNameDirty(true);
              }}
              maxLength={80}
              className="mt-2 w-full h-[52px] rounded-2xl border border-white/15 bg-[#0D0D0D] px-4 text-[15px] font-medium text-white outline-none focus:border-[#FF4F01]/70"
            />

            <div className="mt-5 flex items-center justify-between gap-3">
              <p className="text-[11.5px] font-bold uppercase tracking-wide text-zinc-400">
                Permissions
              </p>
              <div className="flex items-center gap-2">
                <span className="text-[12.5px] font-bold text-zinc-300">
                  {allScopesSelected ? 'Toggle all off' : 'Toggle all on'}
                </span>
                <PermissionSwitch
                  checked={allScopesSelected}
                  onChange={toggleAllScopes}
                  label="Toggle all permissions"
                />
              </div>
            </div>
            <div className="mt-2 rounded-2xl border border-white/10 bg-[#0B0B0B] overflow-hidden">
              {API_KEY_SCOPE_GROUPS.map((group) => (
                <div key={group.label}>
                  <p className="px-4 pt-3 pb-1 text-[10px] font-black uppercase tracking-wider text-zinc-500">
                    {group.label}
                  </p>
                  {group.items.map((item) => {
                    const checked = scopes.includes(item.value);
                    return (
                      <div
                        key={item.value}
                        className="flex items-center justify-between gap-3 px-4 py-3 border-b border-white/[0.06] last:border-b-0"
                      >
                        <div className="min-w-0">
                          <p className="text-[15px] font-bold text-white leading-tight">{item.label}</p>
                          {item.desc && (
                            <p className="mt-0.5 text-[12.5px] text-zinc-500 leading-snug">{item.desc}</p>
                          )}
                        </div>
                        <PermissionSwitch
                          checked={checked}
                          onChange={() => toggleScope(item.value)}
                          label={item.label}
                        />
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
            <p className="mt-2 text-[12px] text-zinc-500 leading-snug">
              Execute via broker uses the cTrader account linked to this portfolio.{' '}
              <span>Link cTrader first (Step 4)</span>
            </p>

            <p className="mt-5 text-[11.5px] font-bold uppercase tracking-wide text-zinc-400">
              Expires
            </p>
            <div className="mt-2 grid grid-cols-3 gap-2">
              {[
                { value: '30' as const, label: '30 days' },
                { value: '90' as const, label: '90 days' },
                { value: 'never' as const, label: 'Never' },
              ].map((opt) => {
                const selected = expiry === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setExpiry(opt.value)}
                    aria-pressed={selected}
                    className={`h-[50px] rounded-2xl border text-[15px] font-bold transition-all active:scale-[0.98] ${
                      selected
                        ? 'border-[#FF4F01] bg-[#1A0F0A] text-white'
                        : 'border-white/15 bg-[#0D0D0D] text-zinc-400'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="pt-9">
            {/* JFX <-> Secure link <-> cTrader badge row */}
            <div className="flex items-start justify-between">
              <div className="flex flex-col items-center gap-1.5 shrink-0">
                <span
                  className="w-11 h-11 rounded-[11px] bg-[#1A0F0A] border flex items-center justify-center"
                  style={{ borderColor: 'rgba(234, 70, 77, 0.32)', color: STEP_ACCENT }}
                >
                  <Bot size={22} strokeWidth={1.9} />
                </span>
                <span className="text-[12px] font-medium text-zinc-400">JFX</span>
              </div>
              <div className="flex-1 flex items-center gap-2 px-2 mt-[20px]">
                <div className="flex-1 border-t border-dashed border-white/20" />
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#141414] border border-white/10 text-[11.5px] font-medium text-zinc-200 whitespace-nowrap">
                  <Lock size={12} className="text-emerald-400" />
                  Secure link
                </span>
                <div className="flex-1 border-t border-dashed border-white/20" />
              </div>
              <div className="flex flex-col items-center gap-1.5 shrink-0">
                <span className="w-11 h-11 rounded-[11px] bg-white flex items-center justify-center overflow-hidden">
                  <img src="/ctrader-logo.svg" alt="cTrader" draggable={false} className="w-full h-full" />
                </span>
                <span className="text-[12px] font-medium text-zinc-400">cTrader</span>
              </div>
            </div>

            {error && (
              <div className="mt-4 rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-300">
                {error}
              </div>
            )}

            <div className="mt-[116px] space-y-3">
              <ConnectionCard
                icon={<BrokersIcon size={44} />}
                title="See available brokers"
                description="See brokers that work with JFX and open an account with your own funds."
                glow={ORANGE_GLOW}
                onClick={() => setOpenSheet('brokers')}
                opensSheet
                logos={FEATURED_BROKER_LOGOS}
                moreLabel="+49 more"
                titleClassName="text-[18px]"
                descriptionClassName="text-[14.5px]"
                logoClassName="h-8 w-8"
              />

              <ConnectionCard
                icon={<Trophy size={44} strokeWidth={1.5} aria-hidden />}
                title="See available prop firms"
                description="See prop firms that run on cTrader, take a challenge and get funded."
                glow={ORANGE_GLOW}
                onClick={() => setOpenSheet('prop-firms')}
                opensSheet
                logos={FEATURED_PROP_FIRM_LOGOS}
                moreLabel="+29 more"
                titleClassName="text-[18px]"
                descriptionClassName="text-[14.5px]"
                logoClassName="h-8 w-8"
              />
            </div>

            <div className="mt-6 mb-5 flex items-center gap-3" aria-hidden>
              <span className="h-px flex-1 bg-white/[0.08]" />
              <span className="text-[13px] font-medium text-zinc-500">After</span>
              <span className="h-px flex-1 bg-white/[0.08]" />
            </div>

            <ConnectionCard
              icon={<SquarePlus size={44} strokeWidth={1.5} aria-hidden />}
              title="Connect cTrader"
              description={
                'Already have a Deriv or cTrader account? Connect it to log trades from here.'
              }
              glow={NEUTRAL_GLOW}
              onClick={() => void startCtraderLink()}
              titleClassName="text-[18px]"
              descriptionClassName="text-[14.5px]"
            />
          </div>
        )}

        {step === 3 && (
          <div className="pt-5">
            <div className="flex items-center gap-3">
              <span
                className={`w-14 h-14 rounded-2xl flex items-center justify-center overflow-hidden shrink-0 ${agent.tileClass}`}
              >
                {agent.logoSrc ? (
                  <img src={agent.logoSrc} alt="" draggable={false} className={agent.logoClass} />
                ) : (
                  <Plus className={agent.logoClass} strokeWidth={2.4} />
                )}
              </span>
              <Plus size={22} className="text-zinc-500 shrink-0" strokeWidth={2.2} />
              <span className="w-14 h-14 rounded-2xl bg-[#1A0F0A] text-[#FF4F01] flex items-center justify-center shrink-0">
                <Bot size={27} strokeWidth={2} />
              </span>
            </div>

            <h2 className="mt-4 text-[31px] font-bold leading-[1.1] tracking-tight text-white">
              Connect {agentId === 'any' ? 'your agent' : agent.label}
            </h2>
            <p className="mt-2 text-[15px] text-zinc-400 leading-snug">
              {agentId === 'gemini'
                ? 'Takes about 2 minutes in Gemini Desktop. Copy these two, then follow the steps.'
                : `Paste this into ${agentId === 'any' ? 'your agent' : agent.label} once. It already has your key filled in.`}
            </p>

            {error && (
              <div className="mt-3 rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-300">
                {error}
              </div>
            )}

            {agentId === 'gemini' ? (
              <>
                <div className="mt-4 space-y-2.5">
                  <div className="rounded-2xl border border-white/[0.09] bg-[#0B0B0B] px-3.5 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                        MCP server URL
                      </p>
                      <p className="mt-0.5 font-mono text-[12.5px] text-zinc-200 truncate">
                        {`${JFX_API_BASE}/mcp`}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopyField('mcp', `${JFX_API_BASE}/mcp`)}
                      aria-label="Copy MCP server URL"
                      className="shrink-0 min-w-[78px] h-9 px-3.5 flex items-center justify-center gap-1.5 rounded-xl bg-[#FF4F01] text-[13px] font-bold text-white active:scale-95 transition-transform"
                    >
                      {copiedField === 'mcp' ? <Check size={14} strokeWidth={2.5} /> : null}
                      {copiedField === 'mcp' ? 'Copied' : 'Copy'}
                    </button>
                  </div>

                  <div className="rounded-2xl border border-white/[0.09] bg-[#0B0B0B] px-3.5 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">
                        API key
                      </p>
                      <p className="mt-0.5 font-mono text-[12.5px] text-zinc-200 truncate">
                        {displayKey}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopyField('key', rawKey || displayKey)}
                      aria-label="Copy API key"
                      className="shrink-0 min-w-[78px] h-9 px-3.5 flex items-center justify-center gap-1.5 rounded-xl bg-[#FF4F01] text-[13px] font-bold text-white active:scale-95 transition-transform"
                    >
                      {copiedField === 'key' ? <Check size={14} strokeWidth={2.5} /> : null}
                      {copiedField === 'key' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>

                {/* Collapsible Advanced: MCP JSON, Prompt, REST */}
                <div className="mt-3 rounded-2xl border border-white/[0.09] bg-[#0B0B0B] overflow-hidden">
                  <button
                    type="button"
                    aria-expanded={geminiAdvancedOpen}
                    onClick={() => setGeminiAdvancedOpen((v) => !v)}
                    className="w-full px-3.5 py-3 flex items-center justify-between text-left active:bg-white/[0.03]"
                  >
                    <span className="text-[13.5px] font-medium text-zinc-400">
                      Advanced: MCP JSON, Prompt, REST
                    </span>
                    <ChevronDown
                      size={16}
                      className={`text-zinc-500 shrink-0 transition-transform duration-200 ${
                        geminiAdvancedOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  {geminiAdvancedOpen && (
                    <div className="px-3 pb-3 pt-1 border-t border-white/[0.06]">
                      <div className="grid grid-cols-3 gap-1 rounded-xl border border-white/[0.06] bg-black p-1">
                        {(['prompt', 'mcp', 'rest'] as const).map((t) => (
                          <button
                            key={t}
                            type="button"
                            onClick={() => setTab(t)}
                            className={`h-[34px] rounded-lg text-[12.5px] font-bold uppercase transition-colors ${
                              tab === t ? 'bg-[#FF4F01] text-white' : 'text-zinc-400'
                            }`}
                          >
                            {t}
                          </button>
                        ))}
                      </div>
                      <div className="relative mt-2 rounded-xl border border-white/[0.09] bg-black p-3">
                        <button
                          type="button"
                          onClick={() => void handleCopy()}
                          className="absolute top-2.5 right-2.5 z-10 flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.08] px-2.5 py-1 text-[11px] font-bold text-white active:scale-95"
                        >
                          {copied ? <Check size={12} /> : <Copy size={12} />}
                          {copied ? 'Copied' : 'Copy'}
                        </button>
                        <pre className="overflow-x-auto no-scrollbar font-mono text-[11.5px] leading-[1.35] text-zinc-200 whitespace-pre pr-14">
                          {activeSnippet}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>

                {/* HOW TO CONNECT visual timeline */}
                <p className="mt-5 mb-3 text-[11px] font-bold uppercase tracking-wider text-zinc-400">
                  How to connect
                </p>
                <div className="relative">
                  {[
                    {
                      n: 1,
                      title: 'Open Gemini Desktop, go to Settings and tap Developer Mode',
                      img: '/agents/gemini-step-1.png',
                      alt: 'Gemini Desktop Settings with Developer Mode highlighted',
                    },
                    {
                      n: 2,
                      title: 'In Choose an app, tap Create new',
                      img: '/agents/gemini-step-2.png',
                      alt: 'Choose an app dialog with Create new highlighted',
                    },
                    {
                      n: 3,
                      title: 'Paste your MCP server URL and tap Next. Then paste your API key and tap Authorize',
                      img: '/agents/gemini-step-3.png',
                      alt: 'Connect to an MCP server dialog with URL field and Next button highlighted',
                    },
                  ].map((item, idx, arr) => (
                    <div key={item.n} className="relative flex gap-3 pb-4 last:pb-0">
                      {idx < arr.length - 1 && (
                        <div className="absolute left-[11px] top-6 bottom-0 w-px bg-[#FF4F01]/45" />
                      )}
                      <span className="relative z-10 w-6 h-6 rounded-full bg-[#FF4F01] text-white text-[12px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                        {item.n}
                      </span>
                      <div className="flex-1 min-w-0">
                        <p className="text-[14.5px] font-semibold text-white leading-snug">
                          {item.title}
                        </p>
                        <button
                          type="button"
                          onClick={() => setZoomedImage({ src: item.img, alt: item.alt })}
                          className="mt-2.5 block w-full rounded-2xl overflow-hidden border border-white/[0.08] bg-[#0B0B0B] active:scale-[0.99] transition-transform"
                        >
                          <img
                            src={item.img}
                            alt={item.alt}
                            draggable={false}
                            className="w-full h-auto block"
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => setZoomedImage({ src: item.img, alt: item.alt })}
                          className="mt-1 ml-auto block text-[11.5px] text-zinc-500 active:text-zinc-300"
                        >
                          Tap to zoom
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <>
                <div className="mt-4 grid grid-cols-3 gap-1 rounded-2xl border border-white/[0.06] bg-[#0B0B0B] p-1">
                  {(['prompt', 'mcp', 'rest'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTab(t)}
                      className={`h-[40px] rounded-xl text-[14px] font-bold uppercase transition-colors ${
                        tab === t ? 'bg-[#FF4F01] text-white' : 'text-zinc-400'
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>

                <div className="relative mt-2 rounded-2xl border border-white/[0.09] bg-[#0B0B0B] p-3.5 pr-3">
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    className="absolute top-3 right-3 z-10 flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.08] px-3 py-1.5 text-[12px] font-bold text-white active:scale-95"
                  >
                    {copied ? <Check size={13} /> : <Copy size={13} />}
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                  <pre className="overflow-x-auto no-scrollbar font-mono text-[12px] leading-[1.35] text-zinc-200 whitespace-pre pr-16">
                    {activeSnippet}
                  </pre>
                </div>

                <div className="mt-4 space-y-2.5">
                  {AGENT_INSTRUCTIONS[agentId].map((line, index) => (
                    <div key={line} className="flex items-center gap-3">
                      <span className="w-6 h-6 rounded-full border border-[#FF4F01] text-[#FF4F01] text-[12px] font-bold flex items-center justify-center shrink-0">
                        {index + 1}
                      </span>
                      <span className="text-[15px] text-zinc-200 leading-snug">{line}</span>
                    </div>
                  ))}
                </div>
              </>
            )}

            <div className="mt-4 rounded-2xl border border-white/10 bg-[#0B0B0B] px-4 py-3 flex items-center gap-3">
              <span
                className={`w-3 h-3 rounded-full shrink-0 ${
                  firstCallReceived ? 'bg-emerald-400' : 'bg-[#FF4F01] animate-pulse'
                }`}
              />
              <div className="min-w-0">
                <p className="text-[15px] font-bold text-white leading-tight">
                  {firstCallReceived
                    ? `${agent.label} is connected`
                    : `Waiting for ${agentId === 'any' ? 'your agent' : agent.label}...`}
                </p>
                <p className="mt-0.5 text-[12.5px] text-zinc-500">
                  {firstCallReceived ? 'First call received' : 'Turns green on the first call'}
                </p>
              </div>
            </div>
          </div>
        )}

        {step === 5 && (
          <div className="pt-8 pb-4">
            <div className="flex flex-col items-center text-center">
              <div className="w-[84px] h-[84px] rounded-full bg-[#FF4F01] flex items-center justify-center shadow-[0_0_56px_rgba(255,79,1,0.5)]">
                <Check size={42} className="text-white" strokeWidth={3} />
              </div>
              <h2 className="mt-6 text-[28px] font-bold leading-tight tracking-tight text-white">
                {displayPortfolioName} is ready
              </h2>
              <p className="mt-1.5 text-[15px] text-zinc-400">
                {agentId === 'any' ? 'Your agent' : agent.label} can now journal trades here.
              </p>
            </div>

            <div className="mt-7 rounded-2xl border border-white/10 bg-[#0B0B0B] overflow-hidden">
              <div className="flex items-center gap-3 px-4 py-3.5 border-b border-white/[0.08]">
                <span className="w-6 h-6 rounded-full bg-emerald-500 flex items-center justify-center shrink-0">
                  <Check size={14} className="text-white" strokeWidth={3} />
                </span>
                <div className="min-w-0">
                  <p className="text-[16px] font-bold text-white leading-tight">API key created</p>
                  <p className="mt-0.5 text-[12.5px] text-zinc-500">{expiryLabel}</p>
                </div>
              </div>
              <div className="flex items-center gap-3 px-4 py-3.5 border-b border-white/[0.08]">
                <span className="w-6 h-6 rounded-full bg-emerald-500 flex items-center justify-center shrink-0">
                  <Check size={14} className="text-white" strokeWidth={3} />
                </span>
                <div className="min-w-0">
                  <p className="text-[16px] font-bold text-white leading-tight">
                    {agentId === 'any' ? 'Agent connected' : `${agent.label} connected`}
                  </p>
                  <p className="mt-0.5 text-[12.5px] text-zinc-500">
                    {firstCallReceived ? 'First call received' : 'Waiting for first call'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3 px-4 py-3.5">
                <span
                  className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${
                    ctraderStatus === 'linked'
                      ? 'bg-emerald-500'
                      : 'border border-zinc-600 text-zinc-500'
                  }`}
                >
                  {ctraderStatus === 'linked' ? (
                    <Check size={14} className="text-white" strokeWidth={3} />
                  ) : (
                    <Minus size={13} />
                  )}
                </span>
                <div className="flex-1 min-w-0">
                  <p
                    className={`text-[16px] font-bold leading-tight ${
                      ctraderStatus === 'linked' ? 'text-white' : 'text-zinc-400'
                    }`}
                  >
                    cTrader
                  </p>
                  <p className="mt-0.5 text-[12.5px] text-zinc-500">
                    {ctraderStatus === 'linked' ? 'Linked' : 'Skipped, link anytime'}
                  </p>
                </div>
                {ctraderStatus !== 'linked' && (
                  <button
                    type="button"
                    onClick={() => void handleLinkFromSuccess()}
                    className="shrink-0 flex items-center gap-0.5 text-[14px] font-bold text-[#FF4F01] active:scale-95"
                  >
                    Link ›
                  </button>
                )}
              </div>
            </div>

            <div className="mt-3 rounded-2xl border border-white/10 bg-[#0B0B0B] px-4 py-4 flex items-center gap-4">
              <Activity size={44} className="text-[#FF4F01] shrink-0" strokeWidth={2} />
              <div className="min-w-0">
                <p className="text-[16px] font-bold text-white leading-tight">
                  Waiting for the first trade
                </p>
                <p className="mt-1 text-[13px] text-zinc-400 leading-snug">
                  Trades {agentId === 'any' ? 'your agent' : agent.label} logs will appear here
                  automatically. The portfolio stays read-only for you.
                </p>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Footer actions */}
      <div className="shrink-0 px-3.5 pt-2.5 pb-3.5 space-y-2">
        {step === 1 && (
          <button
            type="button"
            onClick={() => {
              try { haptic.selection(); } catch { /* noop */ }
              setStep(2);
            }}
            className="w-full h-[46px] rounded-[14px] bg-[#FF4F01] text-white text-[14.5px] font-bold active:scale-[0.99] transition-transform"
          >
            Continue
          </button>
        )}

        {step === 2 && (
          <button
            type="button"
            onClick={() => void handleCreateKey()}
            disabled={submitting || scopes.length === 0}
            className="w-full h-[46px] rounded-[14px] bg-[#FF4F01] text-white text-[14.5px] font-bold disabled:opacity-50 active:scale-[0.99] transition-transform flex items-center justify-center gap-1.5"
          >
            {submitting && <RefreshCw size={15} className="animate-spin" />}
            {submitting ? 'Creating…' : '+ Create API key'}
          </button>
        )}

        {step === 3 && (
          <button
            type="button"
            onClick={() => void handleTestConnection()}
            disabled={testing}
            className="w-full h-[46px] rounded-[14px] bg-[#FF4F01] text-white text-[14.5px] font-bold disabled:opacity-60 active:scale-[0.99] transition-transform flex items-center justify-center gap-2"
          >
            {testing && <RefreshCw size={15} className="animate-spin" />}
            {testing ? 'Testing…' : 'Test connection'}
          </button>
        )}

        {step === 4 && (
          <button
            type="button"
            onClick={() => {
              persistSafetyLocks();
              setCtraderStatus('skipped');
              setStep(5);
            }}
            className="w-full h-[44px] text-[17px] font-medium text-zinc-400 active:text-white"
          >
            Skip for now
          </button>
        )}

        {step === 5 && (
          <>
            <button
              type="button"
              onClick={() => {
                try { haptic.success(); } catch { /* noop */ }
                onComplete();
              }}
              className="w-full h-[46px] rounded-[14px] bg-[#FF4F01] text-white text-[14.5px] font-bold active:scale-[0.99] transition-transform"
            >
              Go to Agent dashboard
            </button>
            <button
              type="button"
              onClick={() => void handleCopyGuide()}
              className="w-full h-[46px] rounded-[14px] border border-[#FF4F01]/25 bg-[#1A0F0A] text-white text-[14.5px] font-bold active:scale-[0.99] transition-transform flex items-center justify-center gap-2"
            >
              {copiedGuide ? <Check size={15} /> : <Copy size={15} />}
              {copiedGuide ? 'Instructions copied' : 'Copy agent instructions'}
            </button>
          </>
        )}
      </div>
      {openSheet === 'brokers' && (
        <CtraderBrokersDrawer
          isOpen={true}
          onClose={() => setOpenSheet(null)}
          onConnect={() => {
            setOpenSheet(null);
            void startCtraderLink();
          }}
        />
      )}

      {openSheet === 'prop-firms' && (
        <CtraderPropFirmsDrawer
          isOpen={true}
          onClose={() => setOpenSheet(null)}
          onConnect={() => {
            setOpenSheet(null);
            void startCtraderLink();
          }}
        />
      )}

      {/* Zoom lightbox for Gemini setup screenshots */}
      {zoomedImage && (
        <div
          className="fixed inset-0 z-[10050] bg-black/95 flex items-center justify-center p-4"
          onClick={() => setZoomedImage(null)}
          role="dialog"
          aria-label="Zoomed guide image"
        >
          <button
            type="button"
            onClick={() => setZoomedImage(null)}
            aria-label="Close zoom"
            className="absolute top-5 right-4 w-10 h-10 rounded-full bg-zinc-900 border border-white/15 flex items-center justify-center text-white"
          >
            <X size={20} />
          </button>
          <img
            src={zoomedImage.src}
            alt={zoomedImage.alt}
            onClick={(e) => e.stopPropagation()}
            className="max-w-full max-h-[85dvh] rounded-2xl border border-white/10 object-contain"
          />
        </div>
      )}
    </div>
  );
};
