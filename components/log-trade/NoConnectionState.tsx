import React, { useRef, useState } from 'react';
import { Coins, NotebookPen, SquarePlus, Trophy, FileSpreadsheet } from 'lucide-react';
import { CtraderBrokersDrawer } from '../ctrader/CtraderBrokersDrawer';
import { CtraderPropFirmsDrawer } from '../ctrader/CtraderPropFirmsDrawer';

interface NoConnectionStateProps {
  /** Opens the existing connect flow used by the rest of the app. */
  onConnect?: () => void;
  /** Opens the manual trade logging form directly. */
  onManualLog?: () => void;
  /** Raw CSV text of an MT4/MT5 export; parsing + saving is handled by the caller. */
  onImportFile?: (csvText: string) => void | Promise<void>;
  /** Overrides the built-in broker drawer (used by the onboarding gate to defer it). */
  onPickBroker?: () => void;
  /** Overrides the built-in prop-firm drawer (used by the onboarding gate to defer it). */
  onPickPropFirm?: () => void;
  /** Opens one of the drawers immediately (e.g. post-onboarding destination). */
  initialSheet?: SheetKind;
}

type SheetKind = 'brokers' | 'prop-firms' | null;

const ORANGE_GLOW =
  'radial-gradient(circle at 30% 30%, rgba(255, 79, 1, 0.34) 0%, rgba(255, 79, 1, 0.12) 45%, transparent 72%)';
const NEUTRAL_GLOW =
  'radial-gradient(circle at 30% 30%, rgba(161, 161, 170, 0.24) 0%, rgba(161, 161, 170, 0.08) 45%, transparent 72%)';

const CardGlow = ({ background }: { background: string }) => (
  <span
    aria-hidden
    className="pointer-events-none absolute -left-12 -top-12 h-40 w-40 rounded-full"
    style={{ background }}
  />
);

interface ConnectionCardProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  glow: string;
  onClick: () => void;
  opensSheet?: boolean;
}

const ConnectionCard: React.FC<ConnectionCardProps> = ({
  icon,
  title,
  description,
  glow,
  onClick,
  opensSheet = false,
}) => (
  <button
    type="button"
    onClick={onClick}
    aria-haspopup={opensSheet ? 'dialog' : undefined}
    className="group relative w-full overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111111] p-5 text-left transition-colors duration-200 hover:border-[#FF4F01]/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF4F01]/60 focus-visible:ring-offset-2 focus-visible:ring-offset-black active:border-[#FF4F01]/40"
  >
    <CardGlow background={glow} />
    <span className="relative flex items-start gap-4">
      <span className="mt-0.5 shrink-0 text-white">{icon}</span>
      <span className="min-w-0">
        <span className="block text-base font-bold text-white">{title}</span>
        <span className="mt-1 block text-sm leading-relaxed text-zinc-400">{description}</span>
      </span>
    </span>
  </button>
);

/**
 * Full-page state shown on Log Trade when no broker, prop firm or desktop
 * portfolio is connected. The actions only route into existing flows; no new
 * authentication is started here.
 */
export const NoConnectionState: React.FC<NoConnectionStateProps> = ({
  onConnect,
  onManualLog,
  onImportFile,
  onPickBroker,
  onPickPropFirm,
  initialSheet = null,
}) => {
  const [openSheet, setOpenSheet] = useState<SheetKind>(initialSheet);
  const csvInputRef = useRef<HTMLInputElement>(null);

  const handleCsvChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || !onImportFile) return;
    const reader = new FileReader();
    reader.onload = async (loadEvent) => {
      try {
        const text = typeof loadEvent.target?.result === 'string' ? loadEvent.target.result : '';
        if (!text) return;
        await onImportFile(text);
      } catch (err) {
        console.error('CSV import failed:', err);
      }
    };
    reader.readAsText(file);
    event.target.value = '';
  };

  return (
    <div
      data-testid="no-connection-state"
      className="h-full min-h-0 w-full overflow-y-auto bg-black text-white"
    >
      <div className="flex min-h-full w-full flex-col items-center justify-center px-4 pt-[max(1.75rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))] sm:px-6">
        <div className="w-full max-w-[560px]">
          <h1 className="text-center text-3xl font-black tracking-tight text-white sm:text-4xl">
            Ready for the next step?
          </h1>

          <div className="mt-7 space-y-3 sm:mt-9">
            <ConnectionCard
              icon={<Coins size={40} strokeWidth={1.5} aria-hidden />}
              title="Pick a broker"
              description="See brokers that work with JFX and open an account with your own funds."
              glow={ORANGE_GLOW}
              onClick={() => (onPickBroker ? onPickBroker() : setOpenSheet('brokers'))}
              opensSheet
            />

            <ConnectionCard
              icon={<Trophy size={40} strokeWidth={1.5} aria-hidden />}
              title="Pick a prop firm"
              description="See prop firms that run on cTrader, take a challenge and get funded."
              glow={ORANGE_GLOW}
              onClick={() => (onPickPropFirm ? onPickPropFirm() : setOpenSheet('prop-firms'))}
              opensSheet
            />

            <div className="flex items-center gap-3 py-1" aria-hidden>
              <span className="h-px flex-1 bg-white/[0.08]" />
              <span className="text-[11px] font-bold tracking-[0.2em] text-zinc-500">OR</span>
              <span className="h-px flex-1 bg-white/[0.08]" />
            </div>

            <ConnectionCard
              icon={<SquarePlus size={40} strokeWidth={1.5} aria-hidden />}
              title="Connect cTrader"
              description="Already have a cTrader account? Connect it to log trades from here."
              glow={NEUTRAL_GLOW}
              onClick={() => onConnect?.()}
            />

            {onManualLog && (
              <ConnectionCard
                icon={<NotebookPen size={40} strokeWidth={1.5} aria-hidden />}
                title="Log trade manually"
                description="Record entries, risk:reward, psychology notes, and charts by hand."
                glow={NEUTRAL_GLOW}
                onClick={onManualLog}
              />
            )}

            {onImportFile && (
              <>
                <ConnectionCard
                  icon={<FileSpreadsheet size={40} strokeWidth={1.5} aria-hidden />}
                  title="Import CSV"
                  description="Bulk-add an MT4/MT5 export straight into your journal."
                  glow={NEUTRAL_GLOW}
                  onClick={() => csvInputRef.current?.click()}
                />
                <input
                  type="file"
                  ref={csvInputRef}
                  className="hidden"
                  accept=".csv,.txt"
                  onChange={handleCsvChange}
                />
              </>
            )}
          </div>
        </div>
      </div>

      {openSheet === 'brokers' && (
        <CtraderBrokersDrawer
          isOpen={true}
          onClose={() => setOpenSheet(null)}
          onConnect={() => {
            setOpenSheet(null);
            onConnect?.();
          }}
        />
      )}

      {openSheet === 'prop-firms' && (
        <CtraderPropFirmsDrawer
          isOpen={true}
          onClose={() => setOpenSheet(null)}
          onConnect={() => {
            setOpenSheet(null);
            onConnect?.();
          }}
        />
      )}
    </div>
  );
};

export default NoConnectionState;
