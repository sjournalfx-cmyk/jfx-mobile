import React, { useRef, useState } from 'react';
import { Coins, NotebookPen, SquarePlus, Trophy, FileSpreadsheet } from 'lucide-react';
import { DESKTOP_BRIDGE_ENABLED } from '../../config/features';
import { CtraderBrokersDrawer } from '../ctrader/CtraderBrokersDrawer';
import { CtraderPropFirmsDrawer } from '../ctrader/CtraderPropFirmsDrawer';

interface NoConnectionStateProps {
  /** Opens the existing connect flow used by the rest of the app. */
  onConnect?: () => void;
  /** Opens the manual trade logging form directly. */
  onManualLog?: () => void;
  /** Raw CSV text of an MT4/MT5 export; parsing + saving is handled by the caller. */
  onImportFile?: (csvText: string) => void | Promise<void>;
}

type SheetKind = 'brokers' | 'prop-firms' | null;

export const ORANGE_GLOW =
  'radial-gradient(circle at 30% 30%, rgba(255, 79, 1, 0.34) 0%, rgba(255, 79, 1, 0.12) 45%, transparent 72%)';
export const NEUTRAL_GLOW =
  'radial-gradient(circle at 30% 30%, rgba(161, 161, 170, 0.24) 0%, rgba(161, 161, 170, 0.08) 45%, transparent 72%)';

const CardGlow = ({ background }: { background: string }) => (
  <span
    aria-hidden
    className="pointer-events-none absolute -left-12 -top-12 h-40 w-40 rounded-full"
    style={{ background }}
  />
);

/** Real brand logos featured on the broker / prop-firm cards (same files the drawers use). */
export const FEATURED_BROKER_LOGOS = [
  { name: 'Deriv', src: '/brokers/ctrader/deriv.png' },
  { name: 'IC Markets', src: '/brokers/ctrader/icmarkets.png' },
  { name: 'Pepperstone', src: '/brokers/ctrader/pepperstone.png' },
  { name: 'FxPro', src: '/brokers/ctrader/fxpro.png' },
  { name: 'Fusion Markets', src: '/brokers/ctrader/fusionmarkets.png' },
];

export const FEATURED_PROP_FIRM_LOGOS = [
  { name: 'FTMO', src: '/prop-firms/ftmo.png' },
  { name: 'Funding Pips', src: '/prop-firms/fundingpips.png' },
  { name: 'The5ers', src: '/prop-firms/the5ers.png' },
  { name: 'FundedNext', src: '/prop-firms/fundednext.png' },
];

/** Small logo tile with the same initials fallback the drawers use on image error. */
const FeaturedLogo: React.FC<{ name: string; src: string; className?: string }> = ({
  name,
  src,
  className = 'h-7 w-7',
}) => {
  const [failed, setFailed] = useState(false);
  return (
    <span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-md ${className}`}>
      {failed ? (
        <span className="text-[10px] font-black text-[#FF4F00]">{name.slice(0, 2).toUpperCase()}</span>
      ) : (
        <img
          src={src}
          alt=""
          aria-hidden
          loading="lazy"
          className="h-full w-full object-contain"
          onError={() => setFailed(true)}
        />
      )}
    </span>
  );
};

export interface ConnectionCardProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  glow: string;
  onClick: () => void;
  opensSheet?: boolean;
  /** Real brand logos shown as a strip under the description (decorative; card still opens the drawer). */
  logos?: { name: string; src: string }[];
  moreLabel?: string;
  titleClassName?: string;
  descriptionClassName?: string;
  logoClassName?: string;
}

export const ConnectionCard: React.FC<ConnectionCardProps> = ({
  icon,
  title,
  description,
  glow,
  onClick,
  opensSheet = false,
  logos,
  moreLabel,
  titleClassName = 'text-base',
  descriptionClassName = 'text-sm',
  logoClassName = 'h-7 w-7',
}) => (
  <button
    type="button"
    onClick={onClick}
    aria-haspopup={opensSheet ? 'dialog' : undefined}
    className="group relative w-full overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111111] p-5 text-left transition-colors duration-200 hover:border-[#FF4F01]/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF4F01]/60 focus-visible:ring-offset-2 focus-visible:ring-offset-black active:border-[#FF4F01]/40"
  >
    <CardGlow background={glow} />
    <span className="relative flex items-start gap-3.5">
      <span className="mt-0.5 shrink-0 text-white">{icon}</span>
      <span className="min-w-0">
        <span role="heading" aria-level={3} className={`block font-bold text-white ${titleClassName}`}>
          {title}
        </span>
        <span className={`mt-1 block leading-relaxed text-zinc-400 ${descriptionClassName}`}>
          {description}
        </span>
      </span>
    </span>
    {logos && logos.length > 0 && (
      <span className="relative mt-4 flex flex-wrap items-center gap-2">
        {logos.map((logo) => (
          <FeaturedLogo key={logo.name} name={logo.name} src={logo.src} className={logoClassName} />
        ))}
        {moreLabel && (
          <span className="ml-1 text-[11px] font-semibold tracking-wide text-zinc-500">{moreLabel}</span>
        )}
      </span>
    )}
  </button>
);

/**
 * Full-page state shown on Log Trade when no broker, prop firm or desktop
 * portfolio is connected. The actions only route into existing flows; no new
 * authentication is started here.
 */
export const NoConnectionState: React.FC<NoConnectionStateProps> = ({ onConnect, onManualLog, onImportFile }) => {
  const [openSheet, setOpenSheet] = useState<SheetKind>(null);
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
      <div className="flex min-h-full w-full flex-col items-center justify-center px-4 pt-[max(2.25rem,calc(env(safe-area-inset-top)+0.75rem))] pb-[max(2.5rem,calc(env(safe-area-inset-bottom)+1rem))] sm:px-6">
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
              onClick={() => setOpenSheet('brokers')}
              opensSheet
              logos={FEATURED_BROKER_LOGOS}
              moreLabel="+49 more"
            />

            <ConnectionCard
              icon={<Trophy size={40} strokeWidth={1.5} aria-hidden />}
              title="Pick a prop firm"
              description="See prop firms that run on cTrader, take a challenge and get funded."
              glow={ORANGE_GLOW}
              onClick={() => setOpenSheet('prop-firms')}
              opensSheet
              logos={FEATURED_PROP_FIRM_LOGOS}
              moreLabel="+29 more"
            />

            <div className="flex items-center gap-3 py-1" aria-hidden>
              <span className="h-px flex-1 bg-white/[0.08]" />
              <span className="text-[11px] font-bold tracking-[0.2em] text-zinc-500">OR</span>
              <span className="h-px flex-1 bg-white/[0.08]" />
            </div>

            <ConnectionCard
              icon={<SquarePlus size={40} strokeWidth={1.5} aria-hidden />}
              title="Connect cTrader"
              description={
                DESKTOP_BRIDGE_ENABLED
                  ? 'Already have a Deriv, cTrader or MT5 account? Connect it to log trades from here.'
                  : 'Already have a Deriv or cTrader account? Connect it to log trades from here.'
              }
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
