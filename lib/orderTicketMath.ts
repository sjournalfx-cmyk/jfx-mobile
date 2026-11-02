/**
 * Order-ticket math for the cTrader New Order page.
 *
 * All prices are HUMAN values (e.g. 1.08432) — the same numbers the ticket
 * shows and the same numbers the cTrader Open API expects for
 * stopLoss / takeProfit. Wire (scaled-integer) prices are normalized by the
 * caller before they reach these helpers.
 */

export interface TicketRiskInput {
  side: 'buy' | 'sell';
  /** Entry price (human). A buy fills at ask, a sell at bid. */
  entry: number | null | undefined;
  stopLoss: number | null | undefined;
  takeProfit: number | null | undefined;
  /** Pip (or point) size of the instrument — see pipSizeFor. */
  pipSize: number;
}

export interface TicketRisk {
  /** Stop distance from entry, in pips/points. */
  stopDistance: number | null;
  /** Target distance from entry, in pips/points. */
  targetDistance: number | null;
  /** Reward divided by risk — null when it cannot be computed. */
  ratio: number | null;
  /** False when the stop sits on the wrong side of entry (long stop above entry, etc). */
  stopSideValid: boolean;
  /** False when the target sits on the wrong side of entry. */
  targetSideValid: boolean;
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/**
 * Pip (or point) size for an instrument.
 *
 * - 6-letter FX pairs: 0.0001, or 0.01 for JPY-quoted pairs.
 * - Indices quoted in whole points: 1.
 * - Metals (2 digits): 0.10 (the conventional "big pip").
 * - 3-digit quotes: 0.01, everything else: 0.0001.
 */
export function pipSizeFor(symbolName?: string | null, digits?: number | null): number {
  const name = (symbolName || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const d = Number(digits);
  const pairShape = /^[A-Z]{6}$/.test(name);

  // JPY-quoted FX pairs are always quoted with 3 decimals.
  if (pairShape && name.endsWith('JPY')) return 0.01;
  // Standard FX pairs are quoted with 5 decimals.
  if (pairShape && d === 5) return 0.0001;

  if (!Number.isFinite(d)) return 0.0001;
  if (d <= 1) return 1;
  if (d === 2) return 0.1;
  if (d === 3) return 0.01;
  return 0.0001;
}

/**
 * Distance between two prices expressed in pips/points.
 * The sign is dropped — callers decide direction from `side`.
 */
export function priceDistance(a: number, b: number, pipSize: number): number {
  const pip = isFiniteNumber(pipSize) && pipSize > 0 ? pipSize : 0.0001;
  return Math.abs(a - b) / pip;
}

/**
 * Stop/target distances and the reward:risk ratio for the armed side.
 *
 * Distances are always reported as magnitudes; `stopSideValid` /
 * `targetSideValid` flag a stop or target that sits on the wrong side of
 * the entry price so the UI can warn before the order is sent.
 */
export function evaluateTicketRisk({
  side,
  entry,
  stopLoss,
  takeProfit,
  pipSize,
}: TicketRiskInput): TicketRisk {
  const result: TicketRisk = {
    stopDistance: null,
    targetDistance: null,
    ratio: null,
    stopSideValid: true,
    targetSideValid: true,
  };

  const hasEntry = isFiniteNumber(entry);
  if (!hasEntry) return result;

  if (isFiniteNumber(stopLoss)) {
    result.stopDistance = priceDistance(entry, stopLoss, pipSize);
    const raw = side === 'buy' ? entry - stopLoss : stopLoss - entry;
    result.stopSideValid = raw > 0;
  }

  if (isFiniteNumber(takeProfit)) {
    result.targetDistance = priceDistance(entry, takeProfit, pipSize);
    const raw = side === 'buy' ? takeProfit - entry : entry - takeProfit;
    result.targetSideValid = raw > 0;
  }

  if (
    result.stopDistance !== null &&
    result.targetDistance !== null &&
    result.stopDistance > 0
  ) {
    result.ratio = result.targetDistance / result.stopDistance;
  }

  return result;
}
