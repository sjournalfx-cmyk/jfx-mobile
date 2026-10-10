import { Trade } from '../types';

/**
 * Instrument-aware pip-size lookup used for display (e.g. Journal overview).
 * Falls back to standard forex (0.0001) for unrecognised symbols.
 */
export const getPipSize = (pair: string): number => {
  const upper = pair.toUpperCase().replace(/[^A-Z0-9]/g, '');

  // Indices (GER40, US30, US500, NAS100, UK100, JP225, EU50, etc.)
  // cTrader treats 1 pip = 0.1 index points for most indices.
  if (/^(GER|DE|DAX|US|NAS|UK|FTSE|JP|NIK|EU|SX|AUS|HK|FR|ES|IT|CH|SE|NL|SPX|DJI|NDX)\d/.test(upper) ||
      upper.includes('500') || upper.includes('100') || upper.includes('225') ||
      upper.endsWith('INDEX') || upper.endsWith('IDX')) {
    return 0.1;
  }

  // Gold
  if (upper.includes('XAUUSD') || upper.includes('GOLD')) return 0.01;
  // Silver
  if (upper.includes('XAGUSD') || upper.includes('SILVER')) return 0.001;
  // Oil (WTI, Brent, etc.)
  if (upper.includes('WTI') || upper.includes('BRENT') || upper.includes('USOIL') ||
      upper.includes('UKOIL') || upper.includes('CRUDE') || upper.includes('OIL')) return 0.01;
  // Crypto (BTCUSD, ETHUSD, etc.)
  if (upper.startsWith('BTC') || upper.startsWith('ETH') || upper.startsWith('XRP') ||
      upper.startsWith('SOL') || upper.startsWith('ADA') || upper.includes('CRYPTO')) return 1;
  // JPY pairs
  if (upper.includes('JPY')) return 0.01;
  // Standard forex
  return 0.0001;
};

/**
 * cTrader closing deals were synced with an inverted direction (the closing
 * deal's tradeSide is the execution side, which is opposite to the position
 * side). A stored direction is therefore wrong when its implied outcome
 * contradicts the broker-reported PnL sign.
 *
 * This version uses an instrument-agnostic approach: it compares the price
 * direction against the PnL sign directly, using a relative price-move
 * threshold to skip genuinely ambiguous cases (tiny moves where fees
 * dominate). No pip-size or pip-value estimation is needed.
 */
export const repairCtraderTradeDirections = (trades: Trade[]): { trades: Trade[]; changed: Trade[] } => {
  const changed: Trade[] = [];

  const repaired = trades.map(trade => {
    const isCtraderOrImported =
      (Array.isArray(trade.tags) && trade.tags.some(t => /ctrader|import|auto/i.test(String(t)))) ||
      (typeof trade.tags === 'string' && /ctrader|import|auto/i.test(trade.tags)) ||
      (typeof trade.notes === 'string' && /ctrader|deal #|order #/i.test(trade.notes));

    // If not explicitly tagged/noted as cTrader, only repair if there's a substantial move (>0.1%)
    if (!isCtraderOrImported && !trade.tags?.includes('cTrader')) {
      const e = Number(trade.entryPrice);
      const x = Number(trade.exitPrice);
      const isSubstantial = Number.isFinite(e) && Number.isFinite(x) && e > 0 && x > 0 && (Math.abs(x - e) / Math.min(e, x)) >= 0.001;
      if (!isSubstantial) return trade;
    }

    const entry = Number(trade.entryPrice);
    const exit = Number(trade.exitPrice);
    const pnl = Number(trade.pnl);
    if (!Number.isFinite(entry) || !Number.isFinite(exit) || !Number.isFinite(pnl)) return trade;
    if (entry <= 0 || exit <= 0 || exit === entry || pnl === 0) return trade;

    // Skip if the relative price move is too tiny — fees may have flipped
    // the PnL sign, making the direction ambiguous. A 0.05% move (e.g. 0.5
    // pips on EURUSD at 1.08, or 12 points on GER40 at 25000) is the floor.
    const relativeMove = Math.abs(exit - entry) / Math.min(entry, exit);
    if (relativeMove < 0.0005) return trade;

    // For a Long: price going up (exit > entry) should mean positive PnL.
    // For a Short: price going down (exit < entry) should mean positive PnL.
    // If the stored direction implies the OPPOSITE sign, the direction is wrong.
    const priceRose = exit > entry;
    const shouldProfit = trade.direction === 'Long' ? priceRose : !priceRose;
    const contradicts = shouldProfit ? (pnl < 0) : (pnl > 0);
    if (!contradicts) return trade;

    const repairedTrade: Trade = { ...trade, direction: trade.direction === 'Long' ? 'Short' : 'Long' };
    changed.push(repairedTrade);
    return repairedTrade;
  });

  return { trades: repaired, changed };
};
