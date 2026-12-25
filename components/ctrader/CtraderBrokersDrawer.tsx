import React, { useMemo, useState } from 'react';

export interface CtraderBrokerItem {
  name: string;
  logo: string;
  minDeposit: string;
  maxLeverage: string;
  rating?: string;
  reviews?: string;
  tags: string[];
}

export const CTRADER_BROKERS: CtraderBrokerItem[] = [
  { name: 'Deriv', logo: '/brokers/ctrader/deriv.png', minDeposit: '$5', maxLeverage: '1:1000', rating: 'Excellent', reviews: '71483', tags: ['Local choice', 'Copy available', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'FxPro', logo: '/brokers/ctrader/fxpro.png', minDeposit: '$100', maxLeverage: '1:30', rating: 'Excellent', reviews: '771', tags: ['Local choice', 'Copy available', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'Pepperstone', logo: '/brokers/ctrader/pepperstone.png', minDeposit: '$0', maxLeverage: '1:30', rating: 'Excellent', reviews: '3282', tags: ['Copy available', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'Fusion Markets', logo: '/brokers/ctrader/fusionmarkets.png', minDeposit: '$0', maxLeverage: '1:500', rating: 'Excellent', reviews: '6559', tags: ['Local choice', 'Copy unavailable', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'IC Markets', logo: '/brokers/ctrader/icmarkets.png', minDeposit: '$200', maxLeverage: '1:1000', rating: 'Excellent', reviews: '52175', tags: ['Copy available', 'Cloud cBots', 'Branded apps', 'Widgets', 'Crypto deposits'] },
  { name: 'BlackBull Markets', logo: '/brokers/ctrader/blackbullmarkets.png', minDeposit: '$0', maxLeverage: '1:500', rating: 'Excellent', reviews: '3195', tags: ['Copy unavailable', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'Blueberry Markets', logo: '/brokers/ctrader/blueberrymarkets.png', minDeposit: '$100', maxLeverage: '1:500', rating: 'Excellent', reviews: '3193', tags: ['Copy unavailable', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'FP Markets', logo: '/brokers/ctrader/fpmarkets.png', minDeposit: '$100', maxLeverage: '1:500', rating: 'Excellent', reviews: '10072', tags: ['Copy available', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'Varianse', logo: '/brokers/ctrader/varianse.png', minDeposit: '$100', maxLeverage: '1:500', rating: 'Good', reviews: '30', tags: ['Copy available', 'Cloud cBots', 'Branded apps', 'Widgets', 'Crypto deposits'] },
  { name: 'AUS Group', logo: '/brokers/ctrader/ausgroup.png', minDeposit: '$100', maxLeverage: '1:500', tags: ['Copy unavailable', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'Asset Bridge', logo: '/brokers/ctrader/assetbridge.png', minDeposit: '$50', maxLeverage: '1:200', rating: 'Good', reviews: '1', tags: ['Copy unavailable', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'FPM Trading', logo: '/brokers/ctrader/fpmtrading.png', minDeposit: '$200', maxLeverage: '1:500', tags: ['Copy available', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'OpoFinance', logo: '/brokers/ctrader/opofinance.png', minDeposit: '$500', maxLeverage: '1:500', rating: 'Excellent', reviews: '543', tags: ['Copy available', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'Scandinavian Capital Markets', logo: '/brokers/ctrader/scm.png', minDeposit: '$25', maxLeverage: '1:100', rating: 'Excellent', reviews: '64', tags: ['Copy available', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'Errante Securities', logo: '/brokers/ctrader/errantesecurities.png', minDeposit: '$50', maxLeverage: '1:1000', rating: 'Excellent', reviews: '59', tags: ['Copy unavailable', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'TopFX', logo: '/brokers/ctrader/topfx.png', minDeposit: '$50', maxLeverage: '1:1000', rating: 'Excellent', reviews: '464', tags: ['Copy available', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'Triumph FX', logo: '/brokers/ctrader/triumphfxcy.png', minDeposit: '$100', maxLeverage: '1:1000', tags: ['Copy available', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'CRX', logo: '/brokers/ctrader/crx.png', minDeposit: '$0', maxLeverage: '1:500', tags: ['Copy unavailable', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'Wantage Markets', logo: '/brokers/ctrader/wantagemarkets.png', minDeposit: '$500', maxLeverage: '1:500', tags: ['Copy unavailable', 'Crypto deposits'] },
  { name: 'Traders Way', logo: '/brokers/ctrader/tradersway.png', minDeposit: '$10', maxLeverage: '1:1000', rating: 'Excellent', reviews: '66', tags: ['Copy available', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'FIBO', logo: '/brokers/ctrader/fibo.png', minDeposit: '$250', maxLeverage: '1:400', tags: ['Copy available', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'Total FX', logo: '/brokers/ctrader/totalfx.png', minDeposit: '$500', maxLeverage: '1:50', rating: 'Good', reviews: '56', tags: ['Copy available', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'Tradona Markets', logo: '/brokers/ctrader/tradonamarkets.png', minDeposit: '$10', maxLeverage: '1:1000', rating: 'Excellent', reviews: '18', tags: ['Copy available', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'Skilling', logo: '/brokers/ctrader/skilling.png', minDeposit: '$500', maxLeverage: '1:30', rating: 'Excellent', reviews: '423', tags: ['Copy available', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'GoMarkets', logo: '/brokers/ctrader/gomarkets.png', minDeposit: '$0', maxLeverage: '1:500', rating: 'Excellent', reviews: '706', tags: ['Copy available', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'APFX', logo: '/brokers/ctrader/apfx.png', minDeposit: '$20', maxLeverage: '1:500', tags: ['Copy unavailable', 'Crypto deposits'] },
  { name: 'RyoEx', logo: '/brokers/ctrader/ryoex.png', minDeposit: '$10', maxLeverage: '1:2000', rating: 'Excellent', reviews: '16', tags: ['Copy unavailable', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'Dar Al Dahab', logo: '/brokers/ctrader/daraldahab.png', minDeposit: '$100', maxLeverage: '1:30', tags: ['Copy unavailable', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'M4Markets', logo: '/brokers/ctrader/m4markets.png', minDeposit: '$5', maxLeverage: '1:5000', rating: 'Excellent', reviews: '140', tags: ['Copy unavailable', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'Legacy Global Bank', logo: '/brokers/ctrader/legacyglobalbank.png', minDeposit: '$10', maxLeverage: '1:500', rating: 'Excellent', reviews: '23', tags: ['Copy unavailable', 'Crypto deposits'] },
  { name: 'Dominion Markets', logo: '/brokers/ctrader/dominionmarkets.png', minDeposit: '$250', maxLeverage: '1:500', tags: ['Copy unavailable', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'Jade Forex', logo: '/brokers/ctrader/jadeforex.png', minDeposit: '$250', maxLeverage: '1:200', tags: ['Copy available', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'Qartal Markets', logo: '/brokers/ctrader/qartalmarkets.png', minDeposit: '$500', maxLeverage: '1:500', rating: 'Good', reviews: '65', tags: ['Copy unavailable', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'LiteFinance', logo: '/brokers/ctrader/litefinance.png', minDeposit: '$50', maxLeverage: '1:1000', rating: 'Excellent', reviews: '612', tags: ['Copy unavailable', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'Inzo', logo: '/brokers/ctrader/inzo.png', minDeposit: '$200', maxLeverage: '1:500', tags: ['Copy available', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'Niivesh', logo: '/brokers/ctrader/niivesh.png', minDeposit: '$100', maxLeverage: '1:500', rating: 'Excellent', reviews: '15', tags: ['Copy unavailable', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'Front Broker', logo: '/brokers/ctrader/frontbroker.png', minDeposit: '$250', maxLeverage: '1:500', rating: 'Good', reviews: '13', tags: ['Copy unavailable', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'Quantum Capital Global', logo: '/brokers/ctrader/quantumcapitalglobal.png', minDeposit: '$1', maxLeverage: '1:500', tags: ['Copy unavailable', 'Crypto deposits'] },
  { name: 'TCrater', logo: '/brokers/ctrader/tcrater.png', minDeposit: '$10', maxLeverage: '1:500', tags: ['Copy unavailable', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'Ruby Star Gold', logo: '/brokers/ctrader/rubystargold.png', minDeposit: '$0', maxLeverage: '1:1', tags: ['Copy unavailable', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'Purple Trading', logo: '/brokers/ctrader/purpletrading.png', minDeposit: '$0', maxLeverage: '1:500', rating: 'Excellent', reviews: '111', tags: ['Copy available', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'GCI', logo: '/brokers/ctrader/gci.png', minDeposit: '$500', maxLeverage: '1:500', rating: 'Good', reviews: '2', tags: ['Copy unavailable', 'Cloud cBots', 'Widgets', 'Crypto deposits'] },
  { name: 'Dak Markets Global', logo: '/brokers/ctrader/dakmarketsglobal.png', minDeposit: '$250', maxLeverage: '1:500', rating: 'Excellent', reviews: '7', tags: ['Copy unavailable', 'Cloud cBots', 'Widgets', 'Crypto deposits'] },
  { name: 'Virex Market', logo: '/brokers/ctrader/virexmarket.png', minDeposit: '$50', maxLeverage: '1:400', tags: ['Copy unavailable', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'FX Oak', logo: '/brokers/ctrader/fxoak.png', minDeposit: '$250', maxLeverage: '1:500', tags: ['Copy unavailable', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'Axiory', logo: '/brokers/ctrader/axiory.png', minDeposit: '$10', maxLeverage: '1:2000', rating: 'Good', reviews: '63', tags: ['Copy unavailable', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'AUTU', logo: '/brokers/ctrader/autu.png', minDeposit: '$100', maxLeverage: '1:500', rating: 'Excellent', reviews: '5', tags: ['Copy available', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'FX Pig', logo: '/brokers/ctrader/fxpig.png', minDeposit: '$200', maxLeverage: '1:500', tags: ['Copy available', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'TRDP', logo: '/brokers/ctrader/trdp.png', minDeposit: '$10', maxLeverage: '1:200', tags: ['Copy unavailable', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'Tradeview Markets', logo: '/brokers/ctrader/tradeviewmarkets.png', minDeposit: '$100', maxLeverage: '1:500', rating: 'Excellent', reviews: '437', tags: ['Copy available', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'Vittaverse', logo: '/brokers/ctrader/vittaverse.png', minDeposit: '$15', maxLeverage: '1:2000', rating: 'Good', reviews: '70', tags: ['Copy available', 'Cloud cBots', 'Crypto deposits'] },
  { name: 'Geldbeat', logo: '/brokers/ctrader/geldbeat.png', minDeposit: '$10', maxLeverage: '1:1000', tags: ['Copy unavailable', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
  { name: 'EPlanet Brokers', logo: '/brokers/ctrader/eplanetbrokers.png', minDeposit: '$100', maxLeverage: '1:30', tags: ['Copy unavailable', 'Cloud cBots', 'Widgets', 'Crypto deposits'] },
  { name: 'Klas Trading', logo: '/brokers/ctrader/klastrading.png', minDeposit: '$100', maxLeverage: '1:200', tags: ['Copy unavailable', 'Cloud cBots', 'Branded apps', 'Crypto deposits'] },
];

export const BrokerLogo: React.FC<{ broker: CtraderBrokerItem }> = ({ broker }) => {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return <span className="text-[11px] font-black text-[#FF4F00]">{broker.name.slice(0, 2).toUpperCase()}</span>;
  }
  return (
    <img
      src={broker.logo}
      alt={broker.name}
      loading="lazy"
      className="w-full h-full object-contain"
      onError={() => setFailed(true)}
    />
  );
};

export const normalizeBrokerKey = (s: string | null | undefined): string =>
  (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export const findBrokerLogo = (brokerName: string | null | undefined): string | null => {
  const needle = normalizeBrokerKey(brokerName);
  if (!needle) return null;
  const exact = CTRADER_BROKERS.find((b) => normalizeBrokerKey(b.name) === needle);
  if (exact) return exact.logo;
  const partial = CTRADER_BROKERS.find((b) => {
    const key = normalizeBrokerKey(b.name);
    return key.length >= 4 && (needle.includes(key) || key.includes(needle));
  });
  return partial ? partial.logo : null;
};

export interface CtraderBrokersDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onConnect: () => void;
}

export const CtraderBrokersDrawer: React.FC<CtraderBrokersDrawerProps> = ({
  isOpen,
  onClose,
  onConnect,
}) => {
  const [brokerQuery, setBrokerQuery] = useState('');

  const filteredBrokers = useMemo(() => {
    const q = brokerQuery.trim().toLowerCase();
    if (!q) return CTRADER_BROKERS;
    return CTRADER_BROKERS.filter((b) => b.name.toLowerCase().includes(q));
  }, [brokerQuery]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[240] flex justify-end">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-[420px] h-full bg-[#000000] border-l border-white/10 flex flex-col shadow-2xl">
        {/* header */}
        <div className="px-5 pb-4 pt-[max(2.75rem,calc(env(safe-area-inset-top)+1rem))] border-b border-white/10 shrink-0">
          <div className="flex items-start justify-between gap-4 mb-4">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-transparent flex items-center justify-center shrink-0 overflow-hidden">
                <img src="/icon3.jpeg" alt="cTrader" className="w-full h-full object-contain" />
              </div>
              <div>
                <h3 className="text-white font-black tracking-tight leading-none">cTrader Brokers</h3>
                <p className="text-[11px] text-zinc-500 mt-1">Any broker below connects via cTrader ID OAuth.</p>
              </div>
            </div>
            <button
              onClick={onClose}
              aria-label="Close"
              className="w-8 h-8 rounded-xl flex items-center justify-center text-zinc-400 hover:text-white shrink-0"
            >
              <svg className="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
          <div className="relative">
            <svg
              className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              autoFocus
              value={brokerQuery}
              onChange={(e) => setBrokerQuery(e.target.value)}
              placeholder="Search broker..."
              className="w-full h-10 pl-10 pr-3 rounded-xl bg-white/[0.04] border border-white/10 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#FF4F00]/40 focus:bg-white/[0.06]"
            />
          </div>
          <p className="text-[11px] text-zinc-500 mt-3 leading-relaxed">
            Don&apos;t see yours? If your broker offers cTrader, it works — just hit <span className="text-zinc-300 font-semibold">Get Started → cTrader</span> and log in with cTrader ID.
          </p>
        </div>
        {/* list */}
        <div className="flex-1 overflow-y-auto custom-scrollbar p-3 space-y-1.5">
          {filteredBrokers.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-sm text-zinc-500">No brokers match “{brokerQuery}”.</p>
              <p className="text-xs text-zinc-600 mt-1">Try a different search or connect anyway — any cTrader broker works.</p>
            </div>
          ) : (
            filteredBrokers.map((b) => (
              <div
                key={b.name}
                className="group flex items-center gap-3 px-3 py-3 rounded-2xl bg-[#000000] border border-white/5 hover:border-white/10"
              >
                <div className="w-11 h-11 rounded-xl bg-transparent flex items-center justify-center shrink-0 overflow-hidden">
                  <BrokerLogo broker={b} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-white leading-none truncate">{b.name}</div>
                  <div className="text-[11px] text-zinc-500 mt-1 flex items-center gap-2 flex-wrap leading-none">
                    <span><span className="text-white font-medium">{b.minDeposit}</span> min</span>
                    <span className="w-1 h-1 rounded-full bg-white/20 shrink-0" />
                    <span><span className="text-white font-medium">{b.maxLeverage}</span> leverage</span>
                    {b.reviews && (
                      <>
                        <span className="w-1 h-1 rounded-full bg-white/20 shrink-0" />
                        <span className={b.rating === 'Excellent' ? 'text-emerald-400' : b.rating === 'Good' ? 'text-amber-400' : 'text-zinc-500'}>{b.rating}</span>
                        <span>· {b.reviews}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
        {/* footer cta */}
        <div className="px-4 pt-4 pb-[max(3.75rem,calc(env(safe-area-inset-bottom)+1.25rem))] border-t border-white/10 shrink-0 bg-[#000000]">
          <button
            onClick={onConnect}
            className="w-full h-11 rounded-xl bg-[#FF4F00] hover:bg-[#ff5a0f] text-white text-sm font-bold tracking-wide flex items-center justify-center gap-2"
          >
            Connect cTrader
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="5" y1="12" x2="19" y2="12" />
              <polyline points="12 5 19 12 12 19" />
            </svg>
          </button>
          <p className="text-[10px] text-zinc-600 text-center mt-2">Secure OAuth via Spotware cTrader ID. No password stored.</p>
        </div>
      </div>
    </div>
  );
};
