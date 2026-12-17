/**
 * Shared helpers for reading cTrader order/position payloads.
 *
 * The wire shapes are inconsistent across endpoints:
 *  - RECONCILE positions nest fields under `tradeData`
 *    (`pos.tradeData.symbolId`, `pos.tradeData.volume`, ...).
 *  - RECONCILE orders may do the same, or carry fields flat.
 *  - Symbol ids arrive as numbers, numeric strings (proto int64), or even
 *    in the `symbol` field when no name was resolved.
 *  - Volumes arrive in cents of units (1 lot of EURUSD = 100_000 units =
 *    10_000_000 cents), or already converted to lots by our own mappers.
 *
 * Everything here is pure and defensive: handlers must never render
 * "UNKNOWN" when an id exists, and must never invent a volume.
 */
import { inferDigitsFromSymbol } from './ctraderPnl';

/** Units per 1.0 lot for standard FX pairs when a symbol carries no lotSize. */
export const DEFAULT_LOT_SIZE = 100000;
const CENTS_PER_UNIT = 100;
/** Wire volumes at/above this are cents-of-units, below it already lots.
 *  Mirrors the createNewOrder/closePosition auto-detection (>= 500 = units). */
const RAW_VOLUME_CENTS_THRESHOLD = 500;

export interface CtraderSymbolLike {
  symbolId?: unknown;
  id?: unknown;
  symbolName?: unknown;
  name?: unknown;
  digits?: unknown;
  description?: unknown;
  lotSize?: unknown;
  /** Proto fields, in cents of units. */
  minVolume?: unknown;
  maxVolume?: unknown;
  stepVolume?: unknown;
  /** Already-in-lots variants (our normalized shape). */
  minVolumeLots?: unknown;
  maxVolumeLots?: unknown;
  stepVolumeLots?: unknown;
}

export interface NormalizedCtraderSymbol {
  symbolId: number;
  symbolName: string;
  digits?: number;
  description?: string;
  lotSize?: number;
  minVolumeLots?: number;
  maxVolumeLots?: number;
  stepVolumeLots?: number;
}

const finitePositive = (value: unknown): number | undefined => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/** Convert a cTrader wire volume (cents of units) to lots. */
export const ctraderVolumeToLots = (rawCents: unknown, lotSize?: number | null): number => {
  const n = Number(rawCents);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const size = finitePositive(lotSize) ?? DEFAULT_LOT_SIZE;
  return n / CENTS_PER_UNIT / size;
};

/**
 * Normalize a raw ProtoOASymbol (symbols-list / symbol-by-id response) into
 * the shape the UI consumes. `minVolume`/`maxVolume`/`stepVolume` arrive in
 * cents and are converted to lots via the symbol's lotSize; fields already
 * suffixed with `Lots` are taken as-is.
 */
export const normalizeCtraderSymbol = (raw: any): NormalizedCtraderSymbol | null => {
  if (!raw || typeof raw !== 'object') return null;
  const symbolId = Number(raw.symbolId ?? raw.id);
  if (!Number.isFinite(symbolId) || symbolId <= 0) return null;
  const lotSize = finitePositive(raw.lotSize);
  const toLots = (lotsValue: unknown, centsValue: unknown): number | undefined => {
    const lots = finitePositive(lotsValue);
    if (lots !== undefined) return lots;
    const cents = finitePositive(centsValue);
    return cents !== undefined ? ctraderVolumeToLots(cents, lotSize) : undefined;
  };
  const digitsRaw = Number(raw.digits);
  const symbolName = String(raw.symbolName ?? raw.name ?? `#${symbolId}`);
  return {
    symbolId,
    symbolName: symbolName.trim() ? symbolName : `#${symbolId}`,
    digits: Number.isFinite(digitsRaw) && digitsRaw >= 0 && digitsRaw <= 8 ? digitsRaw : undefined,
    description: raw.description ? String(raw.description) : undefined,
    lotSize,
    minVolumeLots: toLots(raw.minVolumeLots, raw.minVolume),
    maxVolumeLots: toLots(raw.maxVolumeLots, raw.maxVolume),
    stepVolumeLots: toLots(raw.stepVolumeLots, raw.stepVolume),
  };
};

/**
 * Read the numeric symbol id from every shape an order/position payload
 * uses: flat `symbolId`, `tradeData.symbolId`, or a numeric `symbol`.
 * Ids are compared as numbers, so string/Long ids match numeric list ids.
 */
export const extractSymbolId = (entity: any): number | undefined => {
  if (!entity || typeof entity !== 'object') return undefined;
  const candidates = [
    entity.symbolId,
    entity.tradeData?.symbolId,
    entity.symbol,
    entity.tradeData?.symbol,
    entity.closePositionDetail?.symbolId,
  ];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null || candidate === '') continue;
    const n = Number(candidate);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return undefined;
};

/** Alias named for order payloads (same extraction rules). */
export const extractOrderSymbolId = extractSymbolId;

const textNameOf = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || !Number.isNaN(Number(trimmed))) return undefined;
  return trimmed;
};

/**
 * Resolve the display name for a position/order against the loaded symbol
 * list. Prefers an explicit text name, then the symbol list, then the id
 * itself (`#4`) — never "UNKNOWN" when an id exists.
 */
export const symbolNameFor = (entity: any, symbols: CtraderSymbolLike[] = []): string => {
  if (!entity || typeof entity !== 'object') return 'Unknown';
  const explicit =
    textNameOf(entity.symbolName) ??
    textNameOf(entity.tradeData?.symbolName) ??
    textNameOf(entity.symbol) ??
    textNameOf(entity.tradeData?.symbol);
  if (explicit) return explicit;
  const symbolId = extractSymbolId(entity);
  if (symbolId !== undefined) {
    const found = (symbols || []).find((s) => Number((s as any)?.symbolId ?? (s as any)?.id) === symbolId);
    const name = textNameOf((found as any)?.symbolName) ?? textNameOf((found as any)?.name);
    if (name) return name;
    return `#${symbolId}`;
  }
  return 'Unknown';
};

export const findSymbolFor = (
  entity: any,
  symbols: CtraderSymbolLike[] = []
): NormalizedCtraderSymbol | undefined => {
  const symbolId = extractSymbolId(entity);
  if (symbolId === undefined) return undefined;
  const found = (symbols || []).find((s) => Number((s as any)?.symbolId ?? (s as any)?.id) === symbolId);
  return found ? normalizeCtraderSymbol(found) ?? undefined : undefined;
};

/**
 * Order volume in lots from any payload shape:
 *  - `volumeLots` (already normalized) wins when present;
 *  - raw wire volumes >= 500 are cents-of-units and get converted;
 *  - smaller values are already lots (our mappers output lots).
 */
export const orderVolumeLots = (order: any, lotSize?: number | null): number => {
  if (!order || typeof order !== 'object') return 0;
  const normalized = finitePositive(order.volumeLots);
  if (normalized !== undefined) return normalized;
  const raw =
    order.tradeData?.volume ?? order.volume ?? order.tradeData?.filledVolume ?? order.filledVolume;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n >= RAW_VOLUME_CENTS_THRESHOLD ? ctraderVolumeToLots(n, lotSize) : n;
};

export type CtraderOrderSide = 'buy' | 'sell';

export const extractOrderSide = (order: any): CtraderOrderSide => {
  const raw = String(order?.tradeData?.tradeSide ?? order?.tradeSide ?? order?.side ?? '').toLowerCase();
  return raw === 'sell' || raw === '2' ? 'sell' : 'buy';
};

export type CtraderOrderTypeName = 'market' | 'limit' | 'stop' | 'stop_limit';

export const extractOrderType = (order: any): CtraderOrderTypeName => {
  const raw = order?.tradeData?.orderType ?? order?.orderType;
  if (typeof raw === 'number') {
    if (raw === 2) return 'limit';
    if (raw === 3) return 'stop';
    if (raw === 4) return 'stop_limit';
    return 'market';
  }
  const name = String(raw ?? '').toLowerCase().replace(/[\s-]/g, '_');
  if (name === 'limit' || name === '2') return 'limit';
  if (name === 'stop' || name === '3') return 'stop';
  if (name === 'stop_limit' || name === '4') return 'stop_limit';
  return 'market';
};

/**
 * Scale a wire price (scaled integer) to a human price. Values that are
 * already human (small floats) pass through untouched. JPY pairs follow the
 * ticket convention: spot/order prices are standardized to 5 decimals.
 */
export const scaleWirePrice = (raw: unknown, digits: number): number | undefined => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  const d = Number.isFinite(digits) && digits >= 0 && digits <= 8 ? digits : 5;
  if (!Number.isInteger(n)) return n;
  if (d === 3 && n > 1_000_000) return n / 100000;
  // Human integers are small for every asset class (FX < 500, JPY < 1000,
  // metals/indices < 10000); anything larger is a scaled wire integer.
  if (d >= 4 && n < 500) return n;
  if (d === 3 && n < 1000) return n;
  if (d <= 2 && n < 10000) return n;
  return n / Math.pow(10, d);
};

export const formatWirePrice = (raw: unknown, digits: number): string | undefined => {
  const scaled = scaleWirePrice(raw, digits);
  if (scaled === undefined || !Number.isFinite(scaled)) return undefined;
  const d = Number.isFinite(digits) && digits >= 0 && digits <= 8 ? digits : 5;
  return scaled.toFixed(d);
};

export interface PendingOrderDisplay {
  orderId: number | undefined;
  symbolId: number | undefined;
  symbolName: string;
  side: CtraderOrderSide;
  sideLabel: 'Buy' | 'Sell';
  orderType: CtraderOrderTypeName;
  typeLabel: string;
  lots: number;
  digits: number;
  triggerText: string;
  stopLossText?: string;
  takeProfitText?: string;
  /** e.g. "Sell Limit · 0.10 @ 1.10080 · SL 1.10500 · TP 1.09000" */
  summary: string;
}

/** Build the display model for one pending order (any payload shape). */
export const describePendingOrder = (
  order: any,
  symbols: CtraderSymbolLike[] = []
): PendingOrderDisplay => {
  const symbol = findSymbolFor(order, symbols);
  const symbolId = symbol?.symbolId ?? extractSymbolId(order);
  const symbolName = symbolNameFor(order, symbols);
  const side = extractOrderSide(order);
  const orderType = extractOrderType(order);
  const typeLabel =
    orderType === 'limit'
      ? 'Limit'
      : orderType === 'stop'
        ? 'Stop'
        : orderType === 'stop_limit'
          ? 'Stop Limit'
          : 'Market';
  const digits = symbol?.digits ?? inferDigitsFromSymbol(symbolName);
  const lots = orderVolumeLots(order, symbol?.lotSize);
  const td = order?.tradeData ?? {};
  const triggerRaw = order?.limitPrice ?? td.limitPrice ?? order?.stopPrice ?? td.stopPrice;
  const triggerFormatted = triggerRaw !== undefined ? formatWirePrice(triggerRaw, digits) : undefined;
  const triggerText = triggerFormatted ? `@ ${triggerFormatted}` : 'Market';
  const slRaw = order?.stopLoss ?? td.stopLoss;
  const tpRaw = order?.takeProfit ?? td.takeProfit;
  const stopLossText = slRaw !== undefined && Number(slRaw) > 0 ? formatWirePrice(slRaw, digits) : undefined;
  const takeProfitText = tpRaw !== undefined && Number(tpRaw) > 0 ? formatWirePrice(tpRaw, digits) : undefined;
  const sideLabel = side === 'buy' ? 'Buy' : 'Sell';
  const parts = [`${sideLabel} ${typeLabel}`, `${lots.toFixed(2)} ${triggerText}`];
  if (stopLossText) parts.push(`SL ${stopLossText}`);
  if (takeProfitText) parts.push(`TP ${takeProfitText}`);
  const orderIdRaw = Number(order?.orderId);
  return {
    orderId: Number.isFinite(orderIdRaw) && orderIdRaw > 0 ? orderIdRaw : undefined,
    symbolId,
    symbolName,
    side,
    sideLabel,
    orderType,
    typeLabel,
    lots,
    digits,
    triggerText,
    stopLossText,
    takeProfitText,
    summary: parts.join(' · '),
  };
};

/* ------------------------------------------------------------------ */
/* Broker execution outcomes (ProtoOAExecutionEvent / order errors)    */
/* ------------------------------------------------------------------ */

export type ExecutionTypeKind =
  | 'accepted'
  | 'filled'
  | 'rejected'
  | 'amended'
  | 'cancelled'
  | 'expired'
  | 'unknown';

/**
 * Normalize a ProtoOAExecutionType that may arrive as a number or a string
 * ("ORDER_FILLED"). Rejected covers both numeric spellings seen in the wild
 * (3 and the legacy 6 used by earlier code) plus any errorCode-bearing
 * payload handled by the caller.
 */
export const normalizeExecutionType = (value: unknown): ExecutionTypeKind => {
  if (typeof value === 'string') {
    const upper = value.toUpperCase();
    if (upper.includes('FILLED')) return 'filled';
    if (upper.includes('REJECT')) return 'rejected';
    if (upper.includes('ACCEPT')) return 'accepted';
    if (upper.includes('AMEND')) return 'amended';
    if (upper.includes('CANCEL')) return 'cancelled';
    if (upper.includes('EXPIRE')) return 'expired';
    return 'unknown';
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return 'unknown';
  if (n === 1) return 'accepted';
  if (n === 2) return 'filled';
  if (n === 3 || n === 6) return 'rejected';
  if (n === 5) return 'amended';
  if (n === 4) return 'expired';
  if (n === 7) return 'cancelled';
  return 'unknown';
};

const unwrapExecutionPayload = (result: any): any => {
  if (!result || typeof result !== 'object') return {};
  const candidates = [
    result,
    result.result,
    result.payload,
    result.executionEvent,
    result.data?.result,
    result.data,
  ];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    if (
      'executionType' in candidate ||
      'errorCode' in candidate ||
      'order' in candidate ||
      'position' in candidate ||
      'deal' in candidate ||
      'orderError' in candidate
    ) {
      return candidate;
    }
  }
  return result;
};

const textField = (...values: unknown[]): string | undefined => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value) && value !== 0) return String(value);
  }
  return undefined;
};

export interface BrokerExecutionError {
  code?: string;
  description?: string;
}

/**
 * Extract a broker rejection from an execution/order-error payload.
 * Returns null when the payload carries no rejection signal.
 */
export const extractExecutionError = (result: any): BrokerExecutionError | null => {
  const p = unwrapExecutionPayload(result);
  const nested = p?.orderError && typeof p.orderError === 'object' ? p.orderError : undefined;
  const code = textField(p?.errorCode, nested?.errorCode, p?.code);
  const description = textField(
    p?.description,
    nested?.description,
    p?.errorDescription,
    p?.message,
    nested?.message
  );
  const kind = normalizeExecutionType(p?.executionType ?? nested?.executionType);
  const hasPosition = Boolean(p?.position);
  if (kind === 'rejected') return { code, description };
  if (code && code !== '0' && !hasPosition && kind !== 'filled') {
    // Bare error payloads (ProtoOAOrderErrorEvent / ProtoOAErrorRes shapes)
    // carry only errorCode + description.
    return { code, description };
  }
  if (nested && (code || description)) return { code, description };
  return null;
};

export type BrokerOrderOutcomeStatus = 'filled' | 'accepted' | 'amended' | 'rejected' | 'unknown';

export interface BrokerOrderOutcome {
  status: BrokerOrderOutcomeStatus;
  executionType: ExecutionTypeKind;
  orderId?: number;
  positionId?: number;
  dealId?: number;
  symbolId?: number;
  executionPrice?: number;
  errorCode?: string;
  description?: string;
  raw: any;
}

const positiveId = (value: unknown): number | undefined => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/**
 * Resolve what a broker order response actually means. Success may only be
 * claimed for `filled` (market orders / triggered pendings, position or
 * deal present) or `accepted` (pending orders). Anything else is rejected
 * or unknown and must never be shown as success.
 */
export const resolveOrderOutcome = (result: any): BrokerOrderOutcome => {
  const p = unwrapExecutionPayload(result);
  const kind = normalizeExecutionType(p?.executionType);
  const error = extractExecutionError(result);
  const order = p?.order;
  const position = p?.position;
  const deal = p?.deal;
  const base: BrokerOrderOutcome = {
    status: 'unknown',
    executionType: kind,
    orderId: positiveId(order?.orderId),
    positionId:
      positiveId(position?.positionId) ??
      positiveId(order?.positionId) ??
      positiveId(position?.tradeData?.positionId) ??
      positiveId(deal?.positionId),
    dealId: positiveId(deal?.dealId),
    symbolId: extractSymbolId(position) ?? extractSymbolId(order) ?? extractSymbolId(deal),
    executionPrice: (() => {
      const raw = deal?.executionPrice ?? order?.executionPrice ?? position?.price;
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? n : undefined;
    })(),
    errorCode: error?.code,
    description: error?.description,
    raw: p,
  };
  if (error || kind === 'rejected') return { ...base, status: 'rejected' };
  if (kind === 'filled' || position || deal) return { ...base, status: 'filled' };
  if (kind === 'accepted' || order) return { ...base, status: 'accepted' };
  if (kind === 'amended') return { ...base, status: 'amended' };
  return base;
};

export interface BrokerConfirmationError extends Error {
  code?: string;
  description?: string;
  result?: unknown;
}

/**
 * Throw a typed error unless the broker response confirms the order
 * (filled or accepted). Rejections keep their broker code/description so
 * the notification classifier can map them; a response with no execution
 * information at all is treated as unconfirmed, never as success.
 */
export const assertBrokerOrderConfirmed = (result: any): BrokerOrderOutcome => {
  const outcome = resolveOrderOutcome(result);
  if (outcome.status === 'rejected') {
    const err = new Error(
      outcome.description ||
        (outcome.errorCode ? `Order rejected: ${outcome.errorCode}` : 'Order rejected by broker.')
    ) as BrokerConfirmationError;
    err.code = outcome.errorCode;
    err.description = outcome.description;
    err.result = result;
    throw err;
  }
  if (outcome.status === 'unknown') {
    const err = new Error(
      'Broker response did not confirm the order (no fill or acceptance received). Check open positions before retrying.'
    ) as BrokerConfirmationError;
    err.code = 'ORDER_UNCONFIRMED';
    err.description = err.message;
    err.result = result;
    throw err;
  }
  return outcome;
};

/** Throw only on an explicit broker rejection/error signal (closes, cancels). */
export const assertNoBrokerExecutionError = (result: any): void => {
  const error = extractExecutionError(result);
  if (!error) return;
  const err = new Error(
    error.description || (error.code ? `Order rejected: ${error.code}` : 'Order rejected by broker.')
  ) as BrokerConfirmationError;
  err.code = error.code;
  err.description = error.description;
  err.result = result;
  throw err;
};
