/** Extracted from EASetup.tsx: connection-method chooser + broker logo. */
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
    Download, Copy, Check, Info, AlertCircle,
    Terminal, Shield, Cpu, ArrowRight, Loader2,
    Play, Command, Code, Zap, Globe, X,
    Power, ExternalLink, Activity, Clock, PlusCircle, CheckCircle2,
    ChevronDown, Wifi, WifiOff,
    TrendingUp, TrendingDown, DollarSign, BarChart3,
    RefreshCw, Trash2, Edit3, Eye, EyeOff, LogOut, Monitor, Layers
} from 'lucide-react';
import { dataService } from '../services/dataService';
import { withAgentTag } from '../services/agentMarks';
import { supabase } from '../lib/supabase';
import { UserProfile, Trade, EASession, EADeal, EAPosition, Portfolio } from '../types';
import OpenPositions from './OpenPositions';
import { CtraderPositionRow } from './CtraderPositionRow';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { useConnectionMode } from '../hooks/useConnectionMode';
import { EA_BRIDGE_URL } from '../lib/constants';
import { getSASTDateTime } from '../lib/timeUtils';
import { normalizeTrade } from '../lib/trade-normalization';
import { hasActiveSession as hasCtraderSession, hasLoggedOut as hasCtraderLoggedOut } from '../services/ctraderService';
import { requestCtraderAutoSync } from '../hooks/useCtraderAutoSync';
import { persistentGetSync, persistentSet } from '../lib/persistentStore';
import { getPipSize } from '../lib/tradeDirectionRepair';
import { parseMTTradeCSV } from '../lib/trade-import';
import { isNative } from '../lib/capacitor';
import { useToast } from './ui/Toast';
import ConfirmationModal from './ConfirmationModal';
import { PhasedLoader } from './ui/PhasedLoader';
import { DESKTOP_BRIDGE_ENABLED } from '../config/features';
import {
    CTRADER_BROKERS,
    BrokerLogo,
    findBrokerLogo,
    CtraderBrokersDrawer,
} from './ctrader/CtraderBrokersDrawer';

/** Phases shown while the cTrader account details load after connect/sync. */
const CTRADER_SYNC_PHASES = [
    { icon: RefreshCw, text: 'Opening secure channel' },
    { icon: Layers, text: 'Fetching account details' },
    { icon: Activity, text: 'Loading positions & orders' },
    { icon: CheckCircle2, text: 'Finalizing sync' },
];

interface MethodChoiceProps {
    onSelect: (mode: 'bridge' | 'ctrader') => void;
    onImportTrades?: (trades: Trade[]) => Promise<void>;
    isDarkMode: boolean;
    isDemoMode?: boolean;
}

/** Account-card logo: connected broker's brand mark, cTrader mark as fallback. */
export const AccountBrokerLogo: React.FC<{ brokerName: string | null | undefined }> = ({ brokerName }) => {
    const logo = findBrokerLogo(brokerName);
    const [src, setSrc] = useState(logo || '/icon3.jpeg');
    useEffect(() => { setSrc(logo || '/icon3.jpeg'); }, [logo]);
    const label = (brokerName || 'cTrader').slice(0, 2).toUpperCase();
    if (src === 'initials') {
        return <span className="w-9 h-9 flex items-center justify-center text-[11px] font-black text-[#FF4F00]">{label}</span>;
    }
    return (
        <img
            src={src}
            alt={brokerName || 'Broker'}
            loading="lazy"
            className="w-9 h-9 object-contain rounded-md bg-white"
            onError={() => setSrc(prev => (prev === '/icon3.jpeg' ? 'initials' : '/icon3.jpeg'))}
        />
    );
};

export const MethodChoice: React.FC<MethodChoiceProps> = ({ onSelect, onImportTrades, isDarkMode, isDemoMode = false }) => {
    const csvInputRef = useRef<HTMLInputElement>(null);
    const [showCtraderBrokers, setShowCtraderBrokers] = useState(false);
    const options = [
        // Desktop Bridge is always rendered while disabled so the entry point
        // is visibly unavailable, but never selectable. Demo mode keeps the
        // old behaviour (hidden) when the feature is enabled.
        ...((!isDemoMode || !DESKTOP_BRIDGE_ENABLED) ? [{
            id: 'bridge' as const,
            title: 'Desktop Bridge',
            subtitle: 'EA Terminal Bridge',
            disabled: !DESKTOP_BRIDGE_ENABLED,
            icon: (
                <img src="/icon2.png" alt="Desktop Bridge" className="w-10 h-10 lg:w-11 lg:h-11 object-contain" />
            ),
            features: [
                'Windows EXE bridge client',
                'Auto-sync via Supabase Realtime',
                'Full monitor dashboard',
                'One-click setup'
            ],
            accent: '#FF4F01',
            gradient: 'from-[#FF4F01]/20 via-transparent to-transparent',
            description: 'Install the JFX-JOURNAL Bridge application on your Windows desktop for automated, real-time trade synchronization via the EA.'
        }] : []),
        {
            id: 'ctrader' as const,
            title: 'cTrader',
            subtitle: 'Open API Sync',
            disabled: false,
            icon: (
                <img src="/icon3.jpeg" alt="cTrader" className="w-10 h-10 lg:w-11 lg:h-11 object-contain" />
            ),
            features: [
                'Direct cTrader ID OAuth login',
                'Real-time account & position data',
                'Closed trade history via WebSocket',
                'No VPS or bridge required'
            ],
            accent: '#FF4F00',
            gradient: 'from-[#FF4F00]/20 via-transparent to-transparent',
            description: 'Connect your cTrader account directly using cTrader Open API. Securely access account details, open positions, and closed deals via OAuth authentication.'
        },
        {
            id: 'csv' as const,
            title: 'Import CSV',
            subtitle: 'Trade Journal File',
            disabled: false,
            icon: (
                <svg viewBox="0 0 24 24" fill="none" className="w-8 h-8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M8 3h8l4 4v14H4V3h4z" />
                    <path d="M8 3v4h8" />
                    <path d="M8 11h8" />
                    <path d="M8 15h8" />
                </svg>
            ),
            features: [
                'CSV or TXT trade export',
                'Same MT4/MT5 parser as trade entry',
                'Bulk import to your journal',
                'Quick file picker'
            ],
            accent: '#8B5CF6',
            gradient: 'from-[#8B5CF6]/20 via-transparent to-transparent',
            description: 'Import a CSV export directly into your journal without leaving the connection setup flow.'
        }
    ];

    const handleCardClick = async (opt: typeof options[number]) => {
        if (opt.disabled) return;
        if (opt.id === 'csv') {
            csvInputRef.current?.click();
            return;
        }
        onSelect(opt.id as 'bridge' | 'ctrader');
    };

    const handleCsvImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file || !onImportTrades) return;
        const reader = new FileReader();
        reader.onload = async (loadEvent) => {
            const text = typeof loadEvent.target?.result === 'string' ? loadEvent.target.result : '';
            if (!text) return;
            const importedTrades = parseMTTradeCSV(text);
            if (importedTrades.length > 0) {
                await onImportTrades(importedTrades);
            }
        };
        reader.readAsText(file);
        event.target.value = '';
    };

    return (
        <div className="w-full h-full overflow-y-auto custom-scrollbar bg-black">
            <div className="max-w-5xl w-full mx-auto pt-12 pb-8 px-8">
                {/* Header */}
                <div className="mb-12 text-center">
                    <h1 className="text-4xl font-black tracking-tight text-white mb-3">
                        Choose Your Connection
                    </h1>
                    <p className="text-zinc-500 text-sm leading-relaxed max-w-2xl mx-auto whitespace-normal break-normal">
                        Select how you want to connect your trading terminal to JFX-JOURNAL.
                        You can switch between methods at any time.
                    </p>
                </div>

                {/* Cards */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    {options.map((opt, idx) => (
                        <div
                            key={opt.id}
                            role="button"
                            tabIndex={opt.disabled ? -1 : 0}
                            aria-disabled={opt.disabled}
                            onClick={() => void handleCardClick(opt)}
                            onKeyDown={(e) => {
                                if (opt.disabled) return;
                                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void handleCardClick(opt); }
                            }}
                            style={{
                                animationDelay: `${idx * 150}ms`,
                                animationFillMode: 'both'
                            } as React.CSSProperties}
                            className={`group relative text-left w-full rounded-3xl border bg-[#000000] p-6 lg:p-8 transition-all duration-500 animate-in fade-in slide-in-from-bottom-4 ${
                                opt.disabled
                                    ? 'opacity-50 cursor-not-allowed border-white/10'
                                    : opt.id === 'bridge'
                                        ? 'cursor-pointer border-white/10 hover:border-[#FF4F01]/40'
                                        : opt.id === 'ctrader'
                                            ? 'cursor-pointer border-white/10 hover:border-[#FF4F00]/40'
                                            : 'cursor-pointer border-white/10 hover:border-[#8B5CF6]/40'
                            }`}
                        >
                            {/* Content */}
                            <div className="relative z-10 flex flex-col h-full">
                                {/* Icon */}
                                <div
                                    className="w-12 h-12 lg:w-14 lg:h-14 rounded-2xl flex items-center justify-center mb-4 lg:mb-6"
                                    style={{
                                        backgroundColor: `${opt.accent}15`,
                                        color: opt.accent,
                                        boxShadow: `0 0 30px -10px ${opt.accent}40`
                                    }}
                                >
                                    {opt.icon}
                                </div>

                                {/* Title */}
                                <h2 className="text-xl lg:text-2xl font-black tracking-tight text-white mb-1">
                                    {opt.title}
                                </h2>
                                <p className="text-xs font-medium uppercase tracking-widest mb-3 lg:mb-4" style={{ color: opt.accent }}>
                                    {opt.subtitle}
                                </p>
                                <p className="text-zinc-400 text-xs lg:text-sm leading-relaxed mb-4 lg:mb-6">
                                    {opt.description}
                                </p>

                                {/* Features */}
                                <ul className="space-y-2 mb-6 lg:mb-8">
                                    {opt.features.map((f, i) => (
                                        <li key={i} className="flex items-center gap-2.5 text-zinc-500 text-xs">
                                            <svg className="w-3.5 h-3.5 flex-shrink-0" style={{ color: opt.accent }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                <polyline points="20 6 9 17 4 12" />
                                            </svg>
                                            {f}
                                        </li>
                                    ))}
                                </ul>

                                {/* CTA row */}
                                <div className="mt-auto flex flex-col gap-3">
                                    <div
                                        className={`inline-flex items-center gap-2 px-4 py-2 lg:px-5 lg:py-2.5 rounded-xl text-xs lg:text-sm font-semibold transition-all duration-300 w-fit ${
                                            opt.id === 'csv'
                                                ? 'bg-[#8B5CF6] text-white border border-[#8B5CF6] group-hover:gap-3'
                                                : 'text-white group-hover:gap-3'
                                        }`}
                                        style={opt.id !== 'csv' ? { backgroundColor: opt.accent } : undefined}
                                    >
                                        Get Started
                                        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                            <line x1="5" y1="12" x2="19" y2="12" />
                                            <polyline points="12 5 19 12 12 19" />
                                        </svg>
                                    </div>
                                    {opt.id === 'ctrader' && (
                                        <button
                                            onClick={(e) => { e.stopPropagation(); setShowCtraderBrokers(true); }}
                                            className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-zinc-400 hover:text-white transition-colors w-fit -ml-1 px-1 py-1 rounded-lg hover:bg-white/5"
                                        >
                                            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                <circle cx="12" cy="12" r="10" />
                                                <path d="M12 16v-4" />
                                                <path d="M12 8h.01" />
                                            </svg>
                                            See available brokers
                                            <svg className="w-3 h-3 opacity-60" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6" /></svg>
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>
                    ))}
                </div>

                <input
                    ref={csvInputRef}
                    type="file"
                    accept=".csv,.txt"
                    className="hidden"
                    onChange={handleCsvImport}
                />
            </div>

            {/* cTrader brokers drawer */}
            <CtraderBrokersDrawer
                isOpen={showCtraderBrokers}
                onClose={() => setShowCtraderBrokers(false)}
                onConnect={() => {
                    setShowCtraderBrokers(false);
                    onSelect('ctrader');
                }}
            />
        </div>
    );
};

