import React, { useMemo, useState, useEffect } from 'react';
import { ExternalLink, Search, X } from 'lucide-react';

export interface CtraderPropFirmItem {
  name: string;
  logo: string;
  url: string;
  maxFunding: string;
  profitSplit: string;
  rating?: 'Excellent' | 'Great' | 'Good';
  reviews?: string;
  tags: string[];
}

export const CTRADER_PROP_FIRMS: CtraderPropFirmItem[] = [
  {
    name: 'FTMO',
    logo: '/prop-firms/ftmo.png',
    url: 'https://trader.ftmo.com/?affiliates=PbXsBjOEZNaIWaaUdhBz&utm_campaign=ctrader_website_challenges',
    maxFunding: '$200k',
    profitSplit: 'Up to 90%',
    rating: 'Excellent',
    reviews: '51,038+',
    tags: ['1-Step', '2-Step', 'Bi-weekly payouts', 'Crypto', 'Stocks'],
  },
  {
    name: 'The Trading Pit',
    logo: '/prop-firms/thetradingpit.png',
    url: 'https://client-area.thetradingpit.com/quick-checkout/challenge/cfd?cxd=36405_409564&brand=thetradingpit&bta=36405&vchr=TTPCTRADER10&utm_campaign=ctrader_website_challenges',
    maxFunding: '$200k',
    profitSplit: 'Up to 80%',
    rating: 'Great',
    reviews: '1,054+',
    tags: ['1-Step', '2-Step', 'Daily payouts', 'Crypto', 'Stocks'],
  },
  {
    name: 'Pipstone Capital',
    logo: '/prop-firms/pipstone.png',
    url: 'https://pipstonecapital.com//?affId=3qkZKD7u7H&utm_campaign=ctrader_website_challenges',
    maxFunding: '$100k',
    profitSplit: 'Up to 100%',
    rating: 'Great',
    reviews: '454+',
    tags: ['1-Step', '2-Step', 'Instant Funding', 'Daily payouts', 'Crypto'],
  },
  {
    name: '100X Club',
    logo: '/prop-firms/hundredx.png',
    url: 'https://100x.club/r/3314351?sub1=store&to=https%3A%2F%2F100x.club%2Fregister&coupon=CT50',
    maxFunding: '$250k',
    profitSplit: 'Up to 80%',
    rating: 'Great',
    reviews: '9+',
    tags: ['1-Step', '2-Step', 'Instant Funding', 'Payouts every 10 days', 'Crypto'],
  },
  {
    name: 'The5ers',
    logo: '/prop-firms/the5ers.png',
    url: 'https://www.the5ers.com/?afmc=11ww&utm_campaign=ctrader_website_challenges',
    maxFunding: '$250k',
    profitSplit: 'Up to 100%',
    rating: 'Excellent',
    reviews: '36,704+',
    tags: ['1-Step', '2-Step', '3-Step', 'Bi-weekly payouts', 'Crypto'],
  },
  {
    name: 'Funding Pips',
    logo: '/prop-firms/fundingpips.png',
    url: 'https://app.fundingpips.com/register?ref=CTRADER&utm_campaign=ctrader_website_challenges',
    maxFunding: '$200k',
    profitSplit: 'Up to 95%',
    rating: 'Excellent',
    reviews: '67,489+',
    tags: ['1-Step', '2-Step', 'Instant Funding', 'Weekly payouts', 'Crypto'],
  },
  {
    name: 'Instant Funding',
    logo: '/prop-firms/instantfunding.png',
    url: 'https://instantfunding.com/?partner=7763&utm_campaign=ctrader_website_challenges',
    maxFunding: '$300k',
    profitSplit: 'Up to 80%',
    reviews: '4,379+',
    tags: ['1-Step', '2-Step', 'Instant Funding', 'Bi-weekly payouts', 'Crypto'],
  },
  {
    name: 'XFX',
    logo: '/prop-firms/xfx.png',
    url: 'https://xfx.ai/challenges?utm_campaign=ctrader_website_challenges',
    maxFunding: '$25k',
    profitSplit: '',
    tags: ['1-Step', 'Crypto', 'Stocks', 'cTrader'],
  },
  {
    name: 'Alpha Capital',
    logo: '/prop-firms/acgmarkets.png',
    url: 'https://app.alphacapitalgroup.uk/signup/U4ZPK?utm_campaign=ctrader_website_challenges',
    maxFunding: '$200k',
    profitSplit: 'Up to 80%',
    rating: 'Excellent',
    reviews: '21,620+',
    tags: ['1-Step', '2-Step', '3-Step', 'Bi-weekly payouts', 'cTrader'],
  },
  {
    name: 'BEM Funding',
    logo: '/prop-firms/bemfunding.png',
    url: 'https://bemfunding.com/?utm_campaign=ctrader_website_challenges',
    maxFunding: '$100k',
    profitSplit: 'Up to 80%',
    rating: 'Excellent',
    reviews: '216+',
    tags: ['2-Step', 'Bi-weekly payouts', 'Crypto', 'cTrader'],
  },
  {
    name: 'BrightFunded',
    logo: '/prop-firms/brightfunded.png',
    url: 'https://brightfunded.com/a/8fw7YURuQzG1LeOVmwE3zA?utm_campaign=ctrader_website_challenges',
    maxFunding: '$200k',
    profitSplit: 'Up to 80%',
    rating: 'Excellent',
    reviews: '566+',
    tags: ['2-Step', 'Bi-weekly payouts', 'Crypto', 'cTrader'],
  },
  {
    name: 'Dominion Funding',
    logo: '/prop-firms/dominionfunding.png',
    url: 'https://dominionfunding.trade//?affId=x7SfJxnySA&utm_campaign=ctrader_website_challenges',
    maxFunding: '$100k',
    profitSplit: 'Up to 80%',
    rating: 'Great',
    reviews: '270+',
    tags: ['1-Step', '2-Step', 'Bi-weekly payouts', 'Crypto', 'cTrader'],
  },
  {
    name: 'Eleonex',
    logo: '/prop-firms/eleonex.png',
    url: 'https://checkout.eleonex.com/ref/18/?utm_campaign=ctrader_website_challenges',
    maxFunding: '$100k',
    profitSplit: 'Up to 80%',
    rating: 'Great',
    reviews: '11+',
    tags: ['1-Step', '2-Step', 'Instant Funding', 'Weekly payouts', 'Crypto'],
  },
  {
    name: 'Fintokei',
    logo: '/prop-firms/purpletradingprop.png',
    url: 'https://www.fintokei.com/?affiliate=1925&utm_campaign=ctrader_website_challenges',
    maxFunding: '$400k',
    profitSplit: 'Up to 100%',
    rating: 'Excellent',
    reviews: '1,333+',
    tags: ['1-Step', '2-Step', '3-Step', 'Bi-weekly payouts', 'Crypto'],
  },
  {
    name: 'For Traders',
    logo: '/prop-firms/ftraders.png',
    url: 'https://www.fortraders.com/?utm_campaign=ctrader_website_challenges',
    maxFunding: '$100k',
    profitSplit: 'Up to 90%',
    reviews: '1,732+',
    tags: ['1-Step', '2-Step', '3-Step', 'Instant Funding', 'Bi-weekly payouts'],
  },
  {
    name: 'Funded Trader Markets',
    logo: '/prop-firms/fundedtradermarkets.png',
    url: 'https://fundedtradermarkets.com/?utm_campaign=ctrader_website_challenges',
    maxFunding: '$300k',
    profitSplit: 'Up to 90%',
    rating: 'Great',
    reviews: '406+',
    tags: ['1-Step', '2-Step', 'Instant Funding', 'Daily payouts', 'Crypto'],
  },
  {
    name: 'FundedHive',
    logo: '/prop-firms/tradinghive.png',
    url: 'https://fundedhive.com/?utm_campaign=ctrader_website_challenges',
    maxFunding: '$200k',
    profitSplit: 'Up to 80%',
    reviews: '138+',
    tags: ['1-Step', '2-Step', 'Daily payouts', 'cTrader'],
  },
  {
    name: 'FundedNext',
    logo: '/prop-firms/fundednext.png',
    url: 'https://fundednext.com/?utm_campaign=ctrader_website_challenges',
    maxFunding: '$200k',
    profitSplit: 'Up to 90%',
    rating: 'Excellent',
    reviews: '77,614+',
    tags: ['1-Step', '2-Step', 'Bi-weekly payouts', 'Crypto', 'cTrader'],
  },
  {
    name: 'FunderPro',
    logo: '/prop-firms/funderpro.png',
    url: 'https://funderpro.cxclick.com/visit/?bta=47501&brand=funderpro&utm_campaign=ctrader_website_challenges',
    maxFunding: '$200k',
    profitSplit: 'Up to 90%',
    reviews: '1,579+',
    tags: ['1-Step', '2-Step', 'Daily payouts', 'Crypto', 'cTrader'],
  },
  {
    name: 'FUNDINGROCK',
    logo: '/prop-firms/fundingrock.png',
    url: 'https://www.fundingrock.com/pay-after-you-pass/?utm_source=ctrader&utm_campaign=ctraderstore',
    maxFunding: '$100k',
    profitSplit: 'Up to 80%',
    rating: 'Good',
    reviews: '193+',
    tags: ['1-Step', '2-Step', 'Instant Funding', 'Bi-weekly payouts', 'Crypto'],
  },
  {
    name: 'Fundora',
    logo: '/prop-firms/fundoratrading.png',
    url: 'https://fundora-trading.com/?utm_campaign=ctrader_website_challenges',
    maxFunding: '$400k',
    profitSplit: 'Up to 80%',
    tags: ['2-Step', 'Bi-weekly payouts', 'Crypto', 'cTrader'],
  },
  {
    name: 'IC Funded',
    logo: '/prop-firms/icfunded.png',
    url: 'https://www.icfunded.com/?utm_campaign=ctrader_website_challenges',
    maxFunding: '$500k',
    profitSplit: 'Up to 80%',
    rating: 'Good',
    reviews: '158+',
    tags: ['1-Step', '2-Step', 'Instant Funding', 'Bi-weekly payouts', 'cTrader'],
  },
  {
    name: 'Leveraged Capital',
    logo: '/prop-firms/leveraged.png',
    url: 'https://getleveraged.com/?utm_campaign=ctrader_website_challenges',
    maxFunding: '$1M',
    profitSplit: 'Up to 80%',
    reviews: '1,248+',
    tags: ['1-Step', '2-Step', '3-Step', 'Bi-weekly payouts', 'Crypto'],
  },
  {
    name: 'OneFunded',
    logo: '/prop-firms/onefunded.png',
    url: 'https://affiliates.onefunded.com/click?campaign_id=7&ref_id=272',
    maxFunding: '$200k',
    profitSplit: 'Up to 90%',
    rating: 'Great',
    reviews: '168+',
    tags: ['1-Step', '2-Step', 'Instant Funding', 'Weekly payouts', 'Crypto'],
  },
  {
    name: 'PipFarm',
    logo: '/prop-firms/hfunder.png',
    url: 'https://pipfarm.com/?utm_campaign=ctrader_website_challenges',
    maxFunding: '$150k',
    profitSplit: 'Up to 70%',
    rating: 'Great',
    reviews: '339+',
    tags: ['1-Step', '2-Step', 'Instant Funding', 'Weekly payouts', 'Crypto'],
  },
  {
    name: 'Prop Trading Academy',
    logo: '/prop-firms/ptaprop.png',
    url: 'https://www.proptradingacademy.com/?utm_campaign=ctrader_website_challenges',
    maxFunding: '$200k',
    profitSplit: 'Up to 90%',
    rating: 'Good',
    reviews: '322+',
    tags: ['1-Step', 'Instant Funding', 'Payouts every 10 days', 'Crypto', 'Stocks'],
  },
  {
    name: 'Propanium',
    logo: '/prop-firms/propanium.png',
    url: 'https://propanium.com/?utm_campaign=ctrader_website_challenges',
    maxFunding: '$100k',
    profitSplit: 'Up to 100%',
    rating: 'Great',
    reviews: '16+',
    tags: ['1-Step', '2-Step', 'Instant Funding', 'Daily payouts', 'Crypto'],
  },
  {
    name: 'QuantumFunding',
    logo: '/prop-firms/quantumfundingprop.png',
    url: 'https://quantumfunding.io/?utm_campaign=ctrader_website_challenges',
    maxFunding: '$500k',
    profitSplit: 'Up to 80%',
    rating: 'Great',
    reviews: '73+',
    tags: ['1-Step', '2-Step', 'Instant Funding', 'Bi-weekly payouts', 'cTrader'],
  },
  {
    name: 'TRONEXO',
    logo: '/prop-firms/tronexo.png',
    url: 'https://trader.tronexo.com/?affiliateCode=FQ5X3GIJT36X&utm_campaign=ctrader_website_challenges',
    maxFunding: '$1M',
    profitSplit: 'Up to 80%',
    rating: 'Great',
    reviews: '3+',
    tags: ['1-Step', '2-Step', 'Instant Funding', 'Bi-weekly payouts', 'Crypto'],
  },
  {
    name: 'Upcomers',
    logo: '/prop-firms/upcomers.png',
    url: 'https://app.upcomers.com/en/checkout?product_id=1591&code=spring90&currency=USD&platform=CTRADER&productType=CLASSIC&utm_campaign=ctrader_website_challenges',
    maxFunding: '$1.5M',
    profitSplit: 'Up to 90%',
    reviews: '511+',
    tags: ['1-Step', '2-Step', 'Instant Funding', 'Daily payouts', 'Crypto'],
  },
  {
    name: 'WeMasterTrade',
    logo: '/prop-firms/wemastertrade.png',
    url: 'https://wemastertrade.com/',
    maxFunding: '$100k',
    profitSplit: 'Up to 90%',
    reviews: '2,346+',
    tags: ['2-Step', 'Daily payouts', 'cTrader'],
  },
  {
    name: 'WSF',
    logo: '/prop-firms/wsfunded.png',
    url: 'https://wsfmarkets.com/funded/?utm_campaign=ctrader_website_challenges',
    maxFunding: '$100k',
    profitSplit: 'Up to 80%',
    rating: 'Great',
    reviews: '4,845+',
    tags: ['1-Step', '2-Step', 'Instant Funding', 'Payouts every 10 days', 'Crypto'],
  },
  {
    name: 'X FUNDED',
    logo: '/prop-firms/xfundedprop.png',
    url: 'https://www.x-funded.com/?utm_campaign=ctrader_website_challenges',
    maxFunding: '$300k',
    profitSplit: 'Up to 80%',
    reviews: '577+',
    tags: ['1-Step', '2-Step', 'Bi-weekly payouts', 'Crypto', 'cTrader'],
  },
];

export const PropFirmLogo: React.FC<{ firm: CtraderPropFirmItem }> = ({ firm }) => {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className="w-full h-full rounded-xl bg-white/[0.06] border border-white/10 flex items-center justify-center font-black text-xs text-[#FF4F00]">
        {firm.name.slice(0, 2).toUpperCase()}
      </div>
    );
  }
  return (
    <img
      src={firm.logo}
      alt={firm.name}
      loading="lazy"
      className="w-full h-full object-contain"
      onError={() => setFailed(true)}
    />
  );
};

export const normalizePropFirmKey = (s: string | null | undefined): string =>
  (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export const findPropFirmLogo = (firmName: string | null | undefined): string | null => {
  const needle = normalizePropFirmKey(firmName);
  if (!needle) return null;
  const exact = CTRADER_PROP_FIRMS.find((f) => normalizePropFirmKey(f.name) === needle);
  if (exact) return exact.logo;
  const partial = CTRADER_PROP_FIRMS.find((f) => {
    const key = normalizePropFirmKey(f.name);
    return key.length >= 3 && (needle.includes(key) || key.includes(needle));
  });
  return partial ? partial.logo : null;
};

export interface CtraderPropFirmsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onConnect: () => void;
}

export const CtraderPropFirmsDrawer: React.FC<CtraderPropFirmsDrawerProps> = ({
  isOpen,
  onClose,
  onConnect,
}) => {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose]);

  const filteredFirms = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return CTRADER_PROP_FIRMS;
    return CTRADER_PROP_FIRMS.filter(
      (f) =>
        f.name.toLowerCase().includes(q) ||
        f.tags.some((t) => t.toLowerCase().includes(q))
    );
  }, [query]);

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
                <h3 className="text-white font-black tracking-tight leading-none">cTrader Prop Firms</h3>
                <p className="text-[11px] text-zinc-500 mt-1">Prop firms that support cTrader accounts.</p>
              </div>
            </div>
            <button
              onClick={onClose}
              aria-label="Close"
              className="w-8 h-8 rounded-xl flex items-center justify-center text-zinc-400 hover:text-white shrink-0"
            >
              <X size={20} />
            </button>
          </div>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search prop firm..."
              className="w-full h-10 pl-10 pr-3 rounded-xl bg-white/[0.04] border border-white/10 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#FF4F00]/40 focus:bg-white/[0.06]"
            />
          </div>
          <p className="text-[11px] text-zinc-500 mt-3 leading-relaxed">
            Take a challenge to get funded. Once you receive your credentials, hit <span className="text-zinc-300 font-semibold">Connect cTrader</span> to auto-sync trades with your cTrader ID.
          </p>
        </div>

        {/* list */}
        <div className="flex-1 overflow-y-auto custom-scrollbar p-3 space-y-1.5">
          {filteredFirms.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-sm text-zinc-500">No prop firms match “{query}”.</p>
              <p className="text-xs text-zinc-600 mt-1">Try a different search — any firm offering cTrader is supported.</p>
            </div>
          ) : (
            filteredFirms.map((f) => (
              <div
                key={f.name}
                className="group flex items-center gap-3 px-3 py-3 rounded-2xl bg-[#000000] border border-white/5 hover:border-white/10 transition-colors"
              >
                <div className="w-11 h-11 rounded-xl bg-transparent flex items-center justify-center shrink-0 overflow-hidden">
                  <PropFirmLogo firm={f} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-white leading-none truncate">{f.name}</span>
                    <a
                      href={f.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-[#FF4F00] text-zinc-300 hover:text-white text-[11px] font-semibold transition-colors shrink-0"
                    >
                      <span>Challenge</span>
                      <ExternalLink size={11} className="shrink-0" />
                    </a>
                  </div>
                  <div className="text-[11px] text-zinc-500 mt-1.5 flex items-center gap-2 flex-wrap leading-none">
                    <span>
                      <span className="text-white font-medium">{f.maxFunding}</span> max
                    </span>
                    <span className="w-1 h-1 rounded-full bg-white/20 shrink-0" />
                    <span>
                      <span className="text-white font-medium">{f.profitSplit}</span>
                    </span>
                    {f.reviews && (
                      <>
                        <span className="w-1 h-1 rounded-full bg-white/20 shrink-0" />
                        <span
                          className={
                            f.rating === 'Excellent'
                              ? 'text-emerald-400'
                              : f.rating === 'Great'
                              ? 'text-teal-400'
                              : 'text-amber-400'
                          }
                        >
                          {f.rating}
                        </span>
                        <span>· {f.reviews}</span>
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
          <p className="text-[10px] text-zinc-600 text-center mt-2">Passed a challenge? Connect via cTrader ID OAuth. No password stored.</p>
        </div>
      </div>
    </div>
  );
};
