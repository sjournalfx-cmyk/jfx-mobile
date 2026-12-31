import React from 'react';

/**
 * Currency code → local circle-flag asset (public/flags/currencies/<code>.svg).
 * Flags are the HatScripts "circle-flags" SVGs bundled locally so the APK and
 * web build never depend on a remote CDN.
 */
export const CURRENCY_FLAG_CODES = new Set([
  'USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'NZD', 'CAD', 'CNY', 'CNH',
  'HKD', 'SGD', 'RUB', 'ZAR', 'TRY', 'SEK', 'NOK', 'DKK', 'PLN', 'MXN',
  'BRL', 'INR', 'THB', 'KRW', 'CZK', 'HUF', 'ILS', 'IDR', 'MYR', 'PHP',
  'VND', 'AED', 'SAR', 'QAR', 'KWD', 'BHD', 'OMR', 'JOD', 'EGP', 'NGN',
  'KES', 'GHS', 'ARS', 'CLP', 'COP', 'PEN', 'RON', 'BGN', 'HRK', 'ISK',
  'UAH', 'KZT', 'PKR', 'BDT', 'LKR', 'TWD', 'MAD', 'TND', 'DZD',
  // Crypto (circular coin icons from spothq/cryptocurrency-icons)
  'BTC', 'ETH', 'LTC', 'XRP', 'DOGE', 'BNB', 'SOL', 'ADA', 'DOT', 'AVAX',
  'MATIC', 'LINK', 'UNI', 'ATOM', 'XLM', 'TRX', 'BCH', 'ETC', 'XMR', 'EOS',
  'USDT', 'USDC', 'DAI', 'ALGO', 'FIL', 'VET', 'ICP', 'XTZ', 'XEM', 'NEO',
  'WAVES', 'ZEC', 'DASH', 'MKR', 'SAND', 'MANA', 'GRT', 'AAVE', 'COMP',
  'SNX', 'CRV', 'YFI', 'REN', 'UMA', 'BAL', 'LRC', 'BAT', 'ZRX', 'OMG',
  'KNC', 'REP', 'GNT', 'ANT', 'STORJ', 'NKN', 'LOOM', 'FUN', 'REQ', 'RDN',
  'POWR', 'SALT', 'DNT', 'LEND', 'BAND', 'OXT', 'CHZ', 'ONE', 'BNT', 'DGB',
  'RVN', 'SC', 'ZEN',
]);

const flagSrc = (code: string): string | null => {
  const upper = code.toUpperCase();
  if (!CURRENCY_FLAG_CODES.has(upper)) return null;
  return `/flags/currencies/${upper.toLowerCase()}.svg`;
};

const parsePair = (pair: string): { base: string; quote: string } | null => {
  const letters = (pair || '').toUpperCase().replace(/[^A-Z]/g, '');
  // Scan for two back-to-back known currency codes so broker prefixes/suffixes
  // (mEURUSD, EURUSD.i, EURUSDm, …) still resolve to the right flags.
  for (let i = 0; i + 6 <= letters.length; i += 1) {
    const base = letters.slice(i, i + 3);
    const quote = letters.slice(i + 3, i + 6);
    if (CURRENCY_FLAG_CODES.has(base) && CURRENCY_FLAG_CODES.has(quote)) {
      return { base, quote };
    }
  }
  return null;
};

const FlagCircle: React.FC<{
  code: string;
  label: string;
  className: string;
  tone: string;
  compact?: boolean;
}> = ({ code, label, className, tone, compact }) => {
  const src = flagSrc(code);
  const ring = compact ? 'ring-1 ring-[#141414]' : 'ring-2 ring-[#141414]';
  if (src) {
    return (
      <span className={`overflow-hidden rounded-full bg-[#141414] ${ring} shadow-md ${className}`}>
        <img
          src={src}
          alt={label}
          draggable={false}
          className="w-full h-full object-cover rounded-full"
          onError={(e) => {
            // Fall back to the initials tile if an asset is ever missing.
            const parent = e.currentTarget.parentElement;
            if (!parent) return;
            parent.textContent = label;
            parent.className = `flex items-center justify-center font-black text-white ${ring} shadow-md ${tone} ${className}`;
          }}
        />
      </span>
    );
  }
  return (
    <span
      className={`flex items-center justify-center font-black text-white ${ring} shadow-md ${tone} ${compact ? 'text-[6.5px]' : 'text-[10px]'} ${className}`}
    >
      {label}
    </span>
  );
};

/** Small gold-bars coin used for XAU/GOLD. */
const GoldCoin: React.FC<{ className: string; compact?: boolean }> = ({ className, compact }) => (
  <span
    className={`rounded-full bg-gradient-to-b from-[#FFD75A] via-[#F7C23C] to-[#E5A100] flex items-center justify-center shadow-[0_1px_4px_rgba(0,0,0,0.45)] ${className}`}
  >
    <svg
      viewBox="0 0 16 16"
      width={compact ? 13 : 15}
      height={compact ? 13 : 15}
      fill="#FFF8DC"
      aria-hidden="true"
    >
      <rect x="6.4" y="2.2" width="3.2" height="3.1" rx="1" />
      <rect x="2.4" y="6.4" width="5" height="3.1" rx="1" />
      <rect x="8.6" y="6.4" width="5" height="3.1" rx="1" />
      <rect x="2.6" y="10.6" width="10.8" height="3.1" rx="1" />
    </svg>
  </span>
);

export interface CurrencyPairIconProps {
  pair: string;
  /** Tailwind size for the whole badge (defaults to w-11 h-11). */
  className?: string;
  /** Compact 16px flags for chips/pills. */
  compact?: boolean;
}

/**
 * Two overlapping circular currency flags (base top-left, quote bottom-right)
 * used on trade rows and symbol chips instead of currency symbols.
 */
export const CurrencyPairIcon: React.FC<CurrencyPairIconProps> = ({
  pair,
  className = 'w-11 h-11',
  compact = false,
}) => {
  const upper = (pair || '').toUpperCase();
  const circleSize = compact ? 'w-[18px] h-[18px]' : 'w-7 h-7';

  if (upper.includes('XAU') || upper.includes('GOLD')) {
    return (
      <div className={`relative shrink-0 flex items-center justify-start ${className}`} aria-label="XAUUSD">
        <GoldCoin className={compact ? 'w-[22px] h-[22px]' : 'w-7 h-7'} compact={compact} />
      </div>
    );
  }

  if (upper.includes('XAG') || upper.includes('SILVER')) {
    return (
      <div className={`relative shrink-0 flex items-center justify-start ${className}`} aria-label="XAGUSD">
        <span
          className={`rounded-full bg-gradient-to-b from-[#E8E8EE] via-[#C9CAD1] to-[#9EA0A8] flex items-center justify-center font-black text-[#3A3B40] shadow-[0_1px_4px_rgba(0,0,0,0.45)] ${
            compact ? 'w-[22px] h-[22px] text-[9px]' : 'w-7 h-7 text-[11px]'
          }`}
        >
          Ag
        </span>
      </div>
    );
  }

  const parsed = parsePair(upper);
  if (!parsed) {
    // Indices / unknown symbols: single neutral tile with the symbol prefix.
    const label = upper.replace(/[^A-Z0-9]/g, '').slice(0, 3) || 'FX';
    return (
      <div className={`relative shrink-0 ${className}`} aria-label={upper}>
        <span
          className={`${circleSize} rounded-full bg-[#1E293B] border border-white/25 text-white flex items-center justify-center font-black absolute left-0 top-0 ${
            compact ? 'text-[6.5px]' : 'text-[10px]'
          }`}
        >
          {label.slice(0, 2)}
        </span>
        <span
          className={`${circleSize} rounded-full bg-[#141414] border border-white/20 text-zinc-300 flex items-center justify-center font-black absolute right-0 bottom-0 ${
            compact ? 'text-[6.5px]' : 'text-[10px]'
          }`}
        >
          {label.slice(2) || '$'}
        </span>
      </div>
    );
  }

  const { base, quote } = parsed;
  const circle = `${circleSize} rounded-full absolute`;
  return (
    <div className={`relative shrink-0 ${className}`} aria-label={`${base}${quote}`}>
      <FlagCircle
        code={base}
        label={base.slice(0, 2)}
        tone="bg-[#F97316]"
        compact={compact}
        className={`${circle} left-0 top-0 z-10`}
      />
      <FlagCircle
        code={quote}
        label={quote.slice(0, 2)}
        tone="bg-[#1E293B]"
        compact={compact}
        className={`${circle} right-0 bottom-0 z-20`}
      />
    </div>
  );
};

export default CurrencyPairIcon;
