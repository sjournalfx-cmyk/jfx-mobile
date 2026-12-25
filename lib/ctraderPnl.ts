/**
 * Utilities for calculating live real-time P&L (Profit & Loss) and price formatting
 * for cTrader open positions, matching MetaTrader 5 (MT5) live ticking behavior.
 */

import { jfxStatsWasm } from './jfxStats';

/**
 * Returns standard contract size (units per 1.0 lot) for a financial instrument.
 */
export function getContractSize(symbolName: string): number {
  const wasm = jfxStatsWasm();
  if (wasm) {
    try { return wasm.ctraderContractSize(String(symbolName ?? '')); } catch { /* TS fallback below */ }
  }
  const clean = (symbolName || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.includes('XAU') || clean.includes('GOLD')) return 100; // 100 oz per lot
  if (clean.includes('XAG') || clean.includes('SILVER')) return 5000; // 5,000 oz per lot
  if (clean.includes('BTC') || clean.includes('ETH') || clean.includes('SOL') || clean.includes('CRYPTO')) return 1;
  if (
    clean.includes('US30') || clean.includes('DJ30') ||
    clean.includes('NAS100') || clean.includes('US100') ||
    clean.includes('SPX500') || clean.includes('US500') ||
    clean.includes('GER40') || clean.includes('GER30') || clean.includes('DAX') ||
    clean.includes('UK100') || clean.includes('FTSE')
  ) {
    return 1;
  }
  if (clean.includes('OIL') || clean.includes('BRENT') || clean.includes('WTI')) return 1000; // 1,000 barrels
  // Standard Forex currency pairs (EURUSD, GBPUSD, USDJPY, AUDCAD, etc.): 100,000 units
  return 100000;
}

/** ProtoOASpotEvent and ProtoOATrendbar prices are always scaled by 10^5. */
export const CTRADER_PRICE_SCALE = 100000;

/**
 * Normalizes raw wire price from cTrader ProtoOA (`ProtoOASpotEvent`) to a
 * human floating price. ProtoOA always scales spot bid/ask by 100000 (10^5),
 * regardless of the symbol's display digits.
 */
export function toHumanPrice(raw: unknown, _digits: number = 5): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n / CTRADER_PRICE_SCALE;
}

function normalizePositionPrice(raw: unknown, digits: number): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  // ProtoOAPosition.price / currentPrice are normally human decimal doubles.
  // Only unwrap legacy 10^5 wire integers when passed for 4-5 digit FX pairs.
  if (digits >= 4 && n > 500) {
    return n / CTRADER_PRICE_SCALE;
  }
  return n;
}

export interface LivePositionCalcOptions {
  depositCurrency?: string;
  /** Optional FX spot rates keyed by pair (e.g. `{ EURUSD: 1.08, USDJPY: 150 }`). */
  fxRates?: Record<string, number>;
}

function resolveQuoteToDepositRate(
  symbolName: string,
  currentPrice: number,
  options?: LivePositionCalcOptions
): number | undefined {
  const cleanSym = symbolName.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const quote = cleanSym.length >= 6 && /^[A-Z]{6}/.test(cleanSym) ? cleanSym.slice(3, 6) : 'USD';
  const deposit = (options?.depositCurrency || 'USD').toUpperCase().replace(/[^A-Z]/g, '') || 'USD';
  if (quote === deposit) return 1.0;

  const rates = options?.fxRates;
  if (rates) {
    const direct = Number(rates[`${quote}${deposit}`]);
    if (Number.isFinite(direct) && direct > 0) return direct;
    const inverse = Number(rates[`${deposit}${quote}`]);
    if (Number.isFinite(inverse) && inverse > 0) return 1 / inverse;
  }

  // Fallback to USD table only when deposit currency is USD (or no rate supplied).
  if (deposit !== 'USD') return undefined;
  if (cleanSym.endsWith('JPY')) {
    const usdJpyRate = cleanSym.startsWith('USD') ? currentPrice : 150;
    return usdJpyRate > 0 ? 1 / usdJpyRate : 1 / 150;
  }
  if (cleanSym.endsWith('CAD')) return 1 / 1.37;
  if (cleanSym.endsWith('CHF')) return 1 / 0.88;
  if (cleanSym.endsWith('GBP')) return 1.30;
  if (cleanSym.endsWith('AUD')) return 0.65;
  if (cleanSym.endsWith('NZD')) return 0.60;
  return 1.0;
}

export interface LivePositionCalcResult {
  currentPrice: number;
  liveProfit: number;
  floating: number;
  priceDelta: number;
  formattedCurrentPrice: string;
  formattedOpenPrice: string;
}

/**
 * Calculates live ticking floating profit for an open position given the latest live quotes.
 *
 * @param pos Position details (tradeSide, volume, openPrice, profit, swap, commission)
 * @param liveBidRaw Raw wire bid from live spot stream (scaled integer)
 * @param liveAskRaw Raw wire ask from live spot stream (scaled integer)
 * @param digits Symbol digits (e.g. 5 for EURUSD, 3 for USDJPY, 2 for XAUUSD)
 */
export function calculateLivePositionProfit(
  pos: {
    symbol?: string;
    tradeSide?: 'buy' | 'sell' | string;
    volume?: number;
    openPrice?: number;
    currentPrice?: number;
    profit?: number;
    swap?: number;
    commission?: number;
  },
  liveBidRaw?: number,
  liveAskRaw?: number,
  digits: number = 5,
  options?: LivePositionCalcOptions
): LivePositionCalcResult {
  const isBuy = String(pos.tradeSide || '').toLowerCase() === 'buy';
  const openPrice = normalizePositionPrice(pos.openPrice, digits) ?? 0;

  const volumeLots = Number(pos.volume ?? 0);
  const swap = Number(pos.swap ?? 0);
  const commission = Number(pos.commission ?? 0);
  const serverProfit = Number(pos.profit ?? 0);

  const currentBid = toHumanPrice(liveBidRaw, digits);
  const currentAsk = toHumanPrice(liveAskRaw, digits);

  // Buy closes at Bid; Sell closes at Ask
  const fallbackRaw = pos.currentPrice ?? pos.openPrice;
  const fallbackPrice = normalizePositionPrice(fallbackRaw, digits) ?? openPrice;
  let currentPrice: number;
  if (isBuy) {
    currentPrice = currentBid ?? (currentAsk ? currentAsk : fallbackPrice);
  } else {
    currentPrice = currentAsk ?? (currentBid ? currentBid : fallbackPrice);
  }

  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    currentPrice = openPrice;
  }

  const priceDelta = isBuy ? (currentPrice - openPrice) : (openPrice - currentPrice);

  let liveProfit = serverProfit;

  // Real-time tick calculation if we have live quote and valid position info
  if (Number.isFinite(currentPrice) && Number.isFinite(openPrice) && openPrice > 0 && volumeLots > 0) {
    const symbolName = pos.symbol || '';
    const customRate = options?.fxRates || (options?.depositCurrency && options.depositCurrency.toUpperCase() !== 'USD')
      ? resolveQuoteToDepositRate(symbolName, currentPrice, options)
      : undefined;
    const rateKnown = !(options?.depositCurrency && options.depositCurrency.toUpperCase() !== 'USD' && customRate === undefined);

    if (rateKnown && (currentBid !== undefined || currentAsk !== undefined)) {
      const wasm = jfxStatsWasm();
      let calculatedGross: number;
      if (customRate !== undefined) {
        if (wasm && typeof wasm.ctraderLiveGrossProfitWithRate === 'function') {
          try {
            calculatedGross = wasm.ctraderLiveGrossProfitWithRate(symbolName, isBuy, openPrice, currentPrice, volumeLots, customRate);
          } catch {
            calculatedGross = priceDelta * (volumeLots * getContractSize(symbolName)) * customRate;
          }
        } else {
          calculatedGross = priceDelta * (volumeLots * getContractSize(symbolName)) * customRate;
        }
      } else {
        const tsRate = resolveQuoteToDepositRate(symbolName, currentPrice) ?? 1.0;
        calculatedGross = priceDelta * (volumeLots * getContractSize(symbolName)) * tsRate;
        if (wasm) {
          try {
            calculatedGross = wasm.ctraderLiveGrossProfit(symbolName, isBuy, openPrice, currentPrice, volumeLots);
          } catch { /* TS fallback above */ }
        }
      }
      liveProfit = calculatedGross;
    }
  }

  const floating = liveProfit + swap + commission;

  const formattedCurrentPrice = Number.isFinite(currentPrice) && currentPrice > 0
    ? currentPrice.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : '—';

  const formattedOpenPrice = Number.isFinite(openPrice) && openPrice > 0
    ? openPrice.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : '—';

  return {
    currentPrice,
    liveProfit,
    floating,
    priceDelta,
    formattedCurrentPrice,
    formattedOpenPrice,
  };
}

export type SymbolPositionStatus = 'profit' | 'loss';
export type PositionQuoteStatus = SymbolPositionStatus;

export interface SpotQuote {
  bid?: number;
  ask?: number;
}

export function inferDigitsFromSymbol(symbolName: string): number {
  const clean = (symbolName || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.includes('JPY')) return 3;
  if (clean.includes('XAU') || clean.includes('GOLD')) return 2;
  if (clean.includes('XAG') || clean.includes('SILVER')) return 3;
  if (clean.includes('BTC') || clean.includes('CRYPTO')) return 2;
  if (
    clean.includes('US30') || clean.includes('DJ30') ||
    clean.includes('NAS100') || clean.includes('US100') ||
    clean.includes('SPX500') || clean.includes('US500') ||
    clean.includes('GER40') || clean.includes('GER30') || clean.includes('DAX') ||
    clean.includes('UK100') || clean.includes('FTSE')
  ) {
    return 1;
  }
  return 5;
}

export function computePositionStatusBySymbol(
  positions: Array<any>,
  quotes: Record<string | number, SpotQuote> = {},
  digitsMap?: Map<number, number> | Record<number, number>
): Record<number, SymbolPositionStatus> {
  const result: Record<number, SymbolPositionStatus> = {};
  if (!positions || positions.length === 0) return result;

  const positionsBySymbol = new Map<number, Array<any>>();
  for (const pos of positions) {
    const rawId = pos?.symbolId;
    if (rawId === undefined || rawId === null) continue;
    const symbolId = Number(rawId);
    if (!Number.isFinite(symbolId) || symbolId <= 0) continue;

    if (!positionsBySymbol.has(symbolId)) {
      positionsBySymbol.set(symbolId, []);
    }
    positionsBySymbol.get(symbolId)!.push(pos);
  }

  for (const [symbolId, posList] of positionsBySymbol.entries()) {
    let totalPnl = 0;
    const quote = quotes[symbolId] || quotes[String(symbolId)];

    for (const pos of posList) {
      const symbolName = pos.symbol || pos.symbolName || '';
      let digits: number | undefined;
      if (digitsMap instanceof Map) {
        digits = digitsMap.get(symbolId);
      } else if (digitsMap && typeof digitsMap === 'object') {
        digits = (digitsMap as Record<number, number>)[symbolId];
      }

      if (digits === undefined) {
        digits = inferDigitsFromSymbol(symbolName);
      }

      if (quote && (quote.bid !== undefined || quote.ask !== undefined)) {
        const calc = calculateLivePositionProfit(pos, quote.bid, quote.ask, digits);
        totalPnl += calc.floating;
      } else {
        // netProfit already includes swap + commission; only add them to gross profit.
        const fallback = pos.profit !== undefined && pos.profit !== null
          ? Number(pos.profit) + Number(pos.swap ?? 0) + Number(pos.commission ?? 0)
          : Number(pos.netProfit ?? 0);
        totalPnl += fallback;
      }
    }

    if (totalPnl > 0.0001) {
      result[symbolId] = 'profit';
    } else if (totalPnl < -0.0001) {
      result[symbolId] = 'loss';
    }
  }

  return result;
}
