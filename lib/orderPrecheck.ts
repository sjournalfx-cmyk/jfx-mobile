/**
 * Client-side order pre-checks, run before a request is sent.
 *
 * These block only *obviously* invalid orders — volume outside the
 * symbol's min/max/step limits, or a margin estimate that clearly exceeds
 * the account's free margin. The broker's answer always stays
 * authoritative: when a limit or the free margin is unknown, the check is
 * skipped and the order is sent.
 *
 * Failure messages deliberately match the execution-failure classifier in
 * lib/tradingNotifications.ts so pre-check blocks and broker rejections
 * read the same way.
 */
import { getContractSize } from './ctraderPnl';

export interface OrderPrecheckSymbol {
  minVolumeLots?: number | null;
  maxVolumeLots?: number | null;
  stepVolumeLots?: number | null;
  lotSize?: number | null;
}

export interface OrderPrecheckInput {
  volumeLots: number;
  symbolName?: string | null;
  symbol?: OrderPrecheckSymbol | null;
  /** Free margin in deposit currency, or null/undefined when unknown. */
  freeMargin?: number | null;
  /** Human entry price (ask for buys, bid for sells). */
  entryPrice?: number | null;
  leverage?: number | null;
  depositAsset?: string | null;
}

export interface OrderPrecheckResult {
  ok: boolean;
  /** Present when `ok` is false. */
  kind?: 'bad_volume' | 'not_enough_money';
  /** Broker-style code so the failure classifier renders the same toast. */
  code?: 'TRADING_BAD_VOLUME' | 'NOT_ENOUGH_MONEY';
  message?: string;
  minVolumeLots?: number;
  maxVolumeLots?: number;
  stepVolumeLots?: number;
}

const positive = (value: unknown): number | undefined => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

const formatLots = (value: number): string => String(Math.round(value * 1e8) / 1e8);

const VOL_EPSILON = 1e-8;

export function badVolumeMessage(input: {
  symbolName?: string | null;
  minVolumeLots?: number;
  maxVolumeLots?: number;
  stepVolumeLots?: number;
}): string {
  const { minVolumeLots, maxVolumeLots, stepVolumeLots } = input;
  if (minVolumeLots !== undefined && maxVolumeLots !== undefined && stepVolumeLots !== undefined) {
    return `Lot size not allowed: min ${formatLots(minVolumeLots)}, max ${formatLots(maxVolumeLots)}, step ${formatLots(stepVolumeLots)}.`;
  }
  const parts: string[] = [];
  if (minVolumeLots !== undefined) parts.push(`min ${formatLots(minVolumeLots)}`);
  if (maxVolumeLots !== undefined) parts.push(`max ${formatLots(maxVolumeLots)}`);
  if (stepVolumeLots !== undefined) parts.push(`step ${formatLots(stepVolumeLots)}`);
  const target = input.symbolName ? ` for ${input.symbolName}` : '';
  return `Lot size not allowed${target}${parts.length > 0 ? `: ${parts.join(', ')}.` : '.'}`;
}

/**
 * Estimate the margin an order would consume, in deposit currency.
 * Returns null when the estimate cannot be made reliably (unknown price,
 * leverage, or a conversion we cannot derive) — callers must then skip the
 * margin check and let the broker decide.
 */
export function estimateRequiredMargin(input: {
  volumeLots: number;
  entryPrice?: number | null;
  leverage?: number | null;
  symbolName?: string | null;
  lotSize?: number | null;
  depositAsset?: string | null;
}): number | null {
  const lots = positive(input.volumeLots);
  const entry = positive(input.entryPrice);
  const leverage = positive(input.leverage);
  if (lots === undefined || entry === undefined || leverage === undefined) return null;

  const deposit = String(input.depositAsset || 'USD').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'USD';
  const name = String(input.symbolName || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const contractSize = positive(input.lotSize) ?? getContractSize(name);
  const baseUnits = lots * contractSize;

  if (/^[A-Z]{6}$/.test(name)) {
    const base = name.slice(0, 3);
    const quote = name.slice(3, 6);
    if (quote === deposit) return (baseUnits * entry) / leverage;
    if (base === deposit) return baseUnits / leverage;
    return null;
  }
  return null;
}

/** Validate volume against symbol limits + margin against free margin. */
export function validateOrderPrecheck(input: OrderPrecheckInput): OrderPrecheckResult {
  const volumeLots = Number(input.volumeLots);
  const symbolName = input.symbolName || undefined;
  const minVolumeLots = positive(input.symbol?.minVolumeLots);
  const maxVolumeLots = positive(input.symbol?.maxVolumeLots);
  const stepVolumeLots = positive(input.symbol?.stepVolumeLots);

  const badVolume = (): OrderPrecheckResult => ({
    ok: false,
    kind: 'bad_volume',
    code: 'TRADING_BAD_VOLUME',
    message: badVolumeMessage({ symbolName, minVolumeLots, maxVolumeLots, stepVolumeLots }),
    minVolumeLots,
    maxVolumeLots,
    stepVolumeLots,
  });

  if (!Number.isFinite(volumeLots) || volumeLots <= 0) return badVolume();
  if (minVolumeLots !== undefined && volumeLots < minVolumeLots - VOL_EPSILON) return badVolume();
  if (maxVolumeLots !== undefined && volumeLots > maxVolumeLots + VOL_EPSILON) return badVolume();
  if (stepVolumeLots !== undefined && stepVolumeLots > 0) {
    const steps = volumeLots / stepVolumeLots;
    if (Math.abs(steps - Math.round(steps)) > 1e-6) return badVolume();
  }

  const freeMargin = Number(input.freeMargin);
  if (Number.isFinite(freeMargin) && freeMargin >= 0) {
    const required = estimateRequiredMargin({
      volumeLots,
      entryPrice: input.entryPrice,
      leverage: input.leverage,
      symbolName,
      lotSize: input.symbol?.lotSize,
      depositAsset: input.depositAsset,
    });
    if (required !== null && required > freeMargin) {
      const volText = volumeLots.toFixed(2);
      const target = symbolName ? ` for ${volText} ${symbolName}` : ` for ${volText} lots`;
      return {
        ok: false,
        kind: 'not_enough_money',
        code: 'NOT_ENOUGH_MONEY',
        message: `Not enough money: free margin too low${target}.`,
      };
    }
  }

  return { ok: true };
}
