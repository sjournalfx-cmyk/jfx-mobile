import { dispatchToast } from '../components/ui/Toast';
import { haptic } from './haptics';
import { isNative } from './capacitor';
import {
  LOCK_RULE_KEYS,
  LOCK_RULE_LABELS,
  LOCK_UNLOCK_COOLDOWN_MS,
  applyElapsedLockChanges,
  hasNotifiedLockChange,
  markLockChangeNotified,
  pendingChangeDescription,
  pendingChangeElapsed,
  type LockRuleKey,
  type PortfolioLocks,
} from './tradingLocks';
import {
  extractOrderSide,
  extractOrderType,
  extractSymbolId,
  formatWirePrice,
  normalizeExecutionType,
  orderVolumeLots,
} from './ctraderOrders';
import { inferDigitsFromSymbol } from './ctraderPnl';
import { badVolumeMessage } from './orderPrecheck';

export type TradingToastType = 'success' | 'error' | 'info' | 'warning';

export interface TradingToastPayload {
  type: TradingToastType;
  title: string;
  message?: string;
  duration?: number;
  silent?: boolean;
}

export interface TradingNotifyOptions {
  addToast?: (toast: TradingToastPayload) => void;
  /** Existing trading-notification switch: false keeps toasts but skips system alerts. */
  browserNotifications?: boolean;
  /** Master switch for lock notifications. */
  enabled?: boolean;
}

export interface TradingNotificationContent {
  kind: 'locked_by_rule';
  title: string;
  message: string;
  toastType: TradingToastType;
}

export interface LockBlockContext {
  maxPerDay?: number;
  fillsToday?: number | null;
  minLots?: number;
  maxLots?: number;
  volumeLots?: number;
  allowedSymbolIds?: number[];
  reason?: string;
}

export interface LockBlockInput {
  rule?: string | null;
  message?: string | null;
  context?: LockBlockContext | null;
  symbolName?: string | null;
  volumeLots?: number | null;
  portfolioName?: string | null;
}

export interface LockChangeNotificationContent extends TradingNotificationContent {
  description: string;
}

export interface OrderPlacedNotificationParams {
  symbol: string;
  side: 'buy' | 'sell';
  volume: number;
  orderType?: 'limit' | 'stop' | 'stop_limit' | string;
  price?: number | string;
  comment?: string;
  orderId?: number | string;
}

export interface PositionOpenedNotificationParams {
  symbol: string;
  side: 'buy' | 'sell';
  volume: number;
  price?: number | string;
  positionId?: number | string;
  dealId?: number | string;
}

export interface OrderCancelledNotificationParams {
  symbol: string;
  orderId?: number | string;
}

export interface PositionModifiedNotificationParams {
  symbol: string;
  positionId?: number | string;
  stopLoss?: number | string | null;
  takeProfit?: number | string | null;
}

export interface PositionClosedNotificationParams {
  symbol: string;
  side?: 'buy' | 'sell';
  volume?: number;
  pnl?: number;
  reason?: string;
  closePrice?: number | string;
}

export interface MarginWarningNotificationParams {
  marginLevel: number;
  equity?: number;
  margin?: number;
  isStopOut?: boolean;
}

export interface FailureNotificationParams {
  symbol?: string;
  message?: string;
}

export interface RequoteNotificationParams extends FailureNotificationParams {
  oldPrice?: number | string;
  newPrice?: number | string;
}

export interface InvalidStopsNotificationParams extends FailureNotificationParams {
  minDistance?: number | string;
}

/* =========================================================================
   TRADE LIFECYCLE NOTIFICATIONS
   ========================================================================= */

/**
 * Success toasts can arrive twice for one fill: once from the HTTP order
 * response and once from the pushed execution event. Collapse repeats for
 * the same position/order/deal inside a short window.
 */
const recentSuccessNotifications = new Map<string, number>();
const SUCCESS_NOTIFICATION_DEDUPE_MS = 20_000;

const claimSuccessNotification = (key: string | null): boolean => {
  if (!key) return true;
  const now = Date.now();
  const last = recentSuccessNotifications.get(key);
  if (last !== undefined && now - last < SUCCESS_NOTIFICATION_DEDUPE_MS) return false;
  recentSuccessNotifications.set(key, now);
  if (recentSuccessNotifications.size > 100) {
    for (const [k, at] of recentSuccessNotifications) {
      if (now - at >= SUCCESS_NOTIFICATION_DEDUPE_MS) recentSuccessNotifications.delete(k);
    }
  }
  return true;
};

/**
 * 1. Order Placed
 * Sent only when the broker confirms acceptance (ORDER_ACCEPTED) of a
 * pending order — never on mere request send.
 */
export function notifyOrderPlaced(params: OrderPlacedNotificationParams): void {
  if (!claimSuccessNotification(params.orderId ? `placed:${params.orderId}` : null)) return;
  try {
    haptic.selection();
  } catch {}

  const sideLabel = params.side.toUpperCase();
  const typeLabel = (params.orderType || 'Limit').toUpperCase();
  const priceStr = params.price !== undefined ? ` @ ${params.price}` : '';
  const message = `${sideLabel} ${typeLabel} ${params.volume.toFixed(2)} ${params.symbol}${priceStr} logged onto broker server.`;

  dispatchToast({
    type: 'success',
    title: 'Order Placed',
    message,
    duration: 5000,
  });
}

/**
 * 2. Position Opened (Order Executed)
 * Sent only after the broker confirms the fill (ORDER_FILLED with a
 * position/deal present) — never on request send or rejection.
 */
export function notifyPositionOpened(params: PositionOpenedNotificationParams): void {
  const dedupeKey = params.positionId
    ? `opened:${params.positionId}`
    : params.dealId
      ? `opened-deal:${params.dealId}`
      : null;
  if (!claimSuccessNotification(dedupeKey)) return;
  try {
    haptic.impact('medium');
  } catch {}

  const sideLabel = params.side === 'buy' ? 'Buy' : 'Sell';
  const priceStr = params.price !== undefined ? ` @ ${params.price}` : '';
  const message = `${sideLabel} ${params.volume.toFixed(2)} ${params.symbol}${priceStr} is now live.`;

  dispatchToast({
    type: 'success',
    title: 'Position Opened (Order Executed)',
    message,
    duration: 5000,
  });
}

/**
 * 3. Position Modified
 * Triggered when you manually change or add a Stop Loss (SL) or Take Profit (TP) to an active trade.
 */
export function notifyPositionModified(params: PositionModifiedNotificationParams): void {
  try {
    haptic.selection();
  } catch {}

  const parts: string[] = [];
  if (params.stopLoss !== undefined && params.stopLoss !== null && params.stopLoss !== 0 && params.stopLoss !== '') {
    parts.push(`SL: ${params.stopLoss}`);
  } else if (params.stopLoss === 0) {
    parts.push('SL removed');
  }

  if (params.takeProfit !== undefined && params.takeProfit !== null && params.takeProfit !== 0 && params.takeProfit !== '') {
    parts.push(`TP: ${params.takeProfit}`);
  } else if (params.takeProfit === 0) {
    parts.push('TP removed');
  }

  const details = parts.length > 0 ? parts.join(' · ') : 'Levels updated';
  const idStr = params.positionId ? ` #${params.positionId}` : '';
  const message = `${params.symbol}${idStr} protection modified: ${details}.`;

  dispatchToast({
    type: 'info',
    title: 'Position Modified',
    message,
    duration: 4500,
  });
}

/**
 * 4. Position Closed
 * Sent when a trade is closed out. This happens whether you close it manually,
 * or if it automatically hits your designated Take Profit or Stop Loss.
 */
export function notifyPositionClosed(params: PositionClosedNotificationParams): void {
  try {
    haptic.impact('medium');
  } catch {}

  const volStr = params.volume !== undefined ? `${params.volume.toFixed(2)} ` : '';
  let pnlStr = '';
  if (typeof params.pnl === 'number' && Number.isFinite(params.pnl)) {
    pnlStr = ` (${params.pnl >= 0 ? '+' : ''}$${params.pnl.toFixed(2)})`;
  }
  const reasonStr = params.reason ? ` · ${params.reason}` : '';
  const message = `Closed ${volStr}${params.symbol}${pnlStr}${reasonStr}.`;

  dispatchToast({
    type: typeof params.pnl === 'number' && params.pnl < 0 ? 'warning' : 'success',
    title: 'Position Closed',
    message,
    duration: 5000,
  });
}

/**
 * Pending order cancelled (broker-confirmed).
 */
export function notifyOrderCancelled(params: OrderCancelledNotificationParams): void {
  if (!claimSuccessNotification(params.orderId ? `cancelled:${params.orderId}` : null)) return;
  try {
    haptic.selection();
  } catch {}

  const idStr = params.orderId ? ` #${params.orderId}` : '';
  dispatchToast({
    type: 'info',
    title: 'Order Cancelled',
    message: `Pending ${params.symbol} order${idStr} cancelled.`,
    duration: 4500,
  });
}

let lastMarginWarningAt = 0;
const MARGIN_WARNING_COOLDOWN_MS = 60_000;

/**
 * 5. Margin Warning / Margin Call
 * A critical notification sent if your account equity drops too low relative to your margin.
 * Warns that positions are at risk of automatic liquidation (Stop Out).
 */
export function notifyMarginWarning(params: MarginWarningNotificationParams): void {
  const now = Date.now();
  if (now - lastMarginWarningAt < MARGIN_WARNING_COOLDOWN_MS) return;
  lastMarginWarningAt = now;

  try {
    haptic.impact('heavy');
  } catch {}

  const lvl = Math.round(params.marginLevel);
  const isStopOut = params.isStopOut || lvl <= 50;
  const title = isStopOut ? 'Margin Call (Stop Out Risk)' : 'Margin Warning / Margin Call';
  const message = `Critical: Account margin level is low (${lvl}%). Your positions are at risk of automatic liquidation (Stop Out).`;

  dispatchToast({
    type: 'error',
    title,
    message,
    duration: 8000,
  });
}

/* =========================================================================
   EXECUTION FAILURE NOTIFICATIONS
   ========================================================================= */

/**
 * 6. Off Quotes
 * Sent when the market is moving too fast or connectivity is lost,
 * meaning the price you clicked on is no longer available.
 */
export function notifyOffQuotes(params?: FailureNotificationParams): void {
  try {
    haptic.notification('warning');
  } catch {}

  const target = params?.symbol ? ` for ${params.symbol}` : '';
  const message = params?.message || `Market is moving too fast or connectivity is lost. The price you clicked on${target} is no longer available.`;

  dispatchToast({
    type: 'warning',
    title: 'Off Quotes',
    message,
    duration: 6000,
  });
}

/**
 * 7. Requote
 * Occurs on instant execution accounts. The broker notifies you that the price has changed
 * and asks you to accept the new price.
 */
export function notifyRequote(params?: RequoteNotificationParams): void {
  try {
    haptic.notification('warning');
  } catch {}

  const target = params?.symbol ? ` for ${params.symbol}` : '';
  const priceChange = params?.newPrice ? ` Price changed to ${params.newPrice}.` : '';
  const message = params?.message || `The price has changed${target}.${priceChange} Please accept the new price to execute.`;

  dispatchToast({
    type: 'warning',
    title: 'Requote',
    message,
    duration: 6000,
  });
}

/**
 * 8. Invalid Stops
 * Triggered if you try to place a Stop Loss or Take Profit too close to the current market price,
 * violating the broker's minimum distance rules.
 */
export function notifyInvalidStops(params?: InvalidStopsNotificationParams): void {
  try {
    haptic.notification('error');
  } catch {}

  const target = params?.symbol ? ` on ${params.symbol}` : '';
  const message = params?.message || `Stop Loss or Take Profit level is too close to the market price${target}, violating the broker's minimum stop distance rules.`;

  dispatchToast({
    type: 'error',
    title: 'Invalid Stops',
    message,
    duration: 6000,
  });
}

/**
 * 9. Not Enough Money / Insufficient Funds
 * Sent immediately if your account does not have enough free margin to open the requested lot size.
 */
export function notifyNotEnoughMoney(params?: FailureNotificationParams): void {
  try {
    haptic.notification('error');
  } catch {}

  const target = params?.symbol ? ` for ${params.symbol}` : '';
  const message = params?.message || `Your account does not have enough free margin to open the requested lot size${target}.`;

  dispatchToast({
    type: 'error',
    title: 'Not Enough Money / Insufficient Funds',
    message,
    duration: 7000,
  });
}

/**
 * 10. Market is Closed
 * Triggered if you attempt to buy or sell a pair outside of its official trading hours (e.g., over the weekend).
 */
export function notifyMarketClosed(params?: FailureNotificationParams): void {
  try {
    haptic.notification('warning');
  } catch {}

  const target = params?.symbol ? ` for ${params.symbol}` : '';
  const message = params?.message || `Attempted to trade outside official trading hours${target}. Market is currently closed.`;

  dispatchToast({
    type: 'warning',
    title: 'Market is Closed',
    message,
    duration: 6000,
  });
}

/**
 * 11. Trade Context is Busy
 * A local terminal error notifying you that too many trade requests are being sent at the exact same time,
 * causing a bottleneck.
 */
export function notifyTradeContextBusy(params?: FailureNotificationParams): void {
  try {
    haptic.notification('warning');
  } catch {}

  const message = params?.message || `Too many trade requests are being sent simultaneously, causing a bottleneck. Please wait a moment.`;

  dispatchToast({
    type: 'warning',
    title: 'Trade Context is Busy',
    message,
    duration: 5000,
  });
}

export interface BadVolumeNotificationParams extends FailureNotificationParams {
  minVolume?: number;
  maxVolume?: number;
  stepVolume?: number;
}

/**
 * 12. Lot Size Not Allowed (TRADING_BAD_VOLUME)
 * Volume above max, below min, or not a step multiple for the symbol.
 */
export function notifyBadVolume(params?: BadVolumeNotificationParams): void {
  try {
    haptic.notification('error');
  } catch {}

  const message =
    params?.message ||
    badVolumeMessage({
      symbolName: params?.symbol,
      minVolumeLots: params?.minVolume,
      maxVolumeLots: params?.maxVolume,
      stepVolumeLots: params?.stepVolume,
    });

  dispatchToast({
    type: 'error',
    title: 'Lot Size Not Allowed',
    message,
    duration: 7000,
  });
}

/**
 * 13. Position Not Found (POSITION_NOT_FOUND)
 */
export function notifyPositionNotFound(params?: FailureNotificationParams): void {
  try {
    haptic.notification('error');
  } catch {}

  const target = params?.symbol ? ` (${params.symbol})` : '';
  const message = params?.message || `Position not found${target}. It may have already closed — refresh positions.`;

  dispatchToast({
    type: 'error',
    title: 'Position Not Found',
    message,
    duration: 6000,
  });
}

/**
 * 14. Order Not Found (ORDER_NOT_FOUND)
 */
export function notifyOrderNotFound(params?: FailureNotificationParams): void {
  try {
    haptic.notification('error');
  } catch {}

  const target = params?.symbol ? ` (${params.symbol})` : '';
  const message = params?.message || `Pending order not found${target}. It may have already filled or been cancelled.`;

  dispatchToast({
    type: 'error',
    title: 'Order Not Found',
    message,
    duration: 6000,
  });
}

/**
 * 15. Account Trading Disabled (ACCOUNT_DISABLED)
 */
export function notifyAccountDisabled(params?: FailureNotificationParams): void {
  try {
    haptic.notification('error');
  } catch {}

  const message = params?.message || 'Trading is disabled on this account. Contact your broker to re-enable trading.';

  dispatchToast({
    type: 'error',
    title: 'Account Trading Disabled',
    message,
    duration: 7000,
  });
}

/**
 * 16. Trading Disabled for Symbol (TRADING_DISABLED)
 */
export function notifyTradingDisabled(params?: FailureNotificationParams): void {
  try {
    haptic.notification('error');
  } catch {}

  const target = params?.symbol || 'this symbol';
  const message = params?.message || `Trading is disabled for ${target} by the broker.`;

  dispatchToast({
    type: 'error',
    title: 'Trading Disabled for Symbol',
    message,
    duration: 7000,
  });
}

/**
 * 17. Execution Timeout — no broker confirmation arrived in time.
 * The order may or may not have reached the broker; never claim success.
 */
export function notifyExecutionTimeout(params?: FailureNotificationParams): void {
  try {
    haptic.notification('error');
  } catch {}

  const target = params?.symbol ? ` for ${params.symbol}` : '';
  const message =
    params?.message ||
    `No broker confirmation received${target}. Check open positions before retrying to avoid a duplicate order.`;

  dispatchToast({
    type: 'error',
    title: 'Order Timed Out',
    message,
    duration: 8000,
  });
}

/**
 * 18. Generic broker rejection — unknown errors keep the broker's own
 * description and are never presented as success.
 */
export function notifyOrderRejected(params?: FailureNotificationParams): void {
  try {
    haptic.notification('error');
  } catch {}

  const detail = params?.message?.trim() ? params.message.trim() : 'unknown broker error';
  const message = detail.toLowerCase().startsWith('order rejected') ? detail : `Order rejected: ${detail}`;

  dispatchToast({
    type: 'error',
    title: 'Order Rejected',
    message,
    duration: 7000,
  });
}

export type ExecutionFailureKind =
  | 'timeout'
  | 'not_enough_money'
  | 'bad_volume'
  | 'invalid_stops'
  | 'market_closed'
  | 'off_quotes'
  | 'requote'
  | 'position_not_found'
  | 'order_not_found'
  | 'account_disabled'
  | 'trading_disabled'
  | 'trade_context_busy'
  | 'unknown';

export interface ExecutionFailureContext {
  symbol?: string;
  volume?: number;
  minVolume?: number;
  maxVolume?: number;
  stepVolume?: number;
}

export interface ClassifiedExecutionFailure {
  kind: ExecutionFailureKind;
  title: string;
  message: string;
  toastType: TradingToastType;
}

const collectErrorText = (error: any): { code?: string; description?: string; combined: string } => {
  const parts: string[] = [];
  const push = (value: unknown) => {
    if (value === undefined || value === null || value === '') return;
    parts.push(String(value));
  };
  if (typeof error === 'string') {
    push(error);
  } else if (error && typeof error === 'object') {
    push(error.code);
    push(error.errorCode);
    push(error.description);
    push(error.message);
    push(error.data?.errorCode);
    push(error.data?.error);
    push(error.data?.description);
    push(error.data?.message);
    push(error.result?.errorCode);
    push(error.result?.description);
    push(error.orderError?.errorCode);
    push(error.orderError?.description);
  }
  const code = typeof error?.code === 'string' || typeof error?.errorCode === 'string'
    ? String(error.code ?? error.errorCode)
    : undefined;
  const description =
    (typeof error?.description === 'string' && error.description) ||
    (typeof error?.message === 'string' && error.message) ||
    (typeof error?.data?.description === 'string' && error.data.description) ||
    (typeof error?.data?.message === 'string' && error.data.message) ||
    undefined;
  return { code, description, combined: parts.join(' ') };
};

/**
 * Pure classifier: maps any broker/HTTP/pre-check error to the failure
 * notification it should produce. Never returns a success shape — unknown
 * broker errors always surface as "Order rejected: <description>".
 */
export function classifyExecutionFailure(
  error: any,
  context: ExecutionFailureContext = {}
): ClassifiedExecutionFailure {
  const { description, combined } = collectErrorText(error);
  const lower = combined.toLowerCase();
  const symbol = context.symbol;

  if (/timed?\s*out|timeout|etimedout|order[_\s]?unconfirmed|did[_\s]?not[_\s]?confirm|no[_\s]?(broker[_\s]?)?confirmation|unconfirmed/i.test(lower)) {
    return {
      kind: 'timeout',
      title: 'Order Timed Out',
      message:
        description && /confirm|timed?\s*out|timeout/i.test(description)
          ? description
          : `No broker confirmation received${symbol ? ` for ${symbol}` : ''}. Check open positions before retrying to avoid a duplicate order.`,
      toastType: 'error',
    };
  }
  if (/position[_\s]?not[_\s]?found|unknown[_\s]?position|no[_\s]?such[_\s]?position/i.test(lower)) {
    return {
      kind: 'position_not_found',
      title: 'Position Not Found',
      message: `Position not found${symbol ? ` (${symbol})` : ''}. It may have already closed — refresh positions.`,
      toastType: 'error',
    };
  }
  if (/order[_\s]?not[_\s]?found|unknown[_\s]?order|no[_\s]?such[_\s]?order/i.test(lower)) {
    return {
      kind: 'order_not_found',
      title: 'Order Not Found',
      message: `Pending order not found${symbol ? ` (${symbol})` : ''}. It may have already filled or been cancelled.`,
      toastType: 'error',
    };
  }
  if (/account[_\s]?(disabled|suspended|locked)|disabled[_\s]?account|account[_\s]?is[_\s]?disabled/i.test(lower)) {
    return {
      kind: 'account_disabled',
      title: 'Account Trading Disabled',
      message: 'Trading is disabled on this account. Contact your broker to re-enable trading.',
      toastType: 'error',
    };
  }
  if (/trading[_\s]?disabled|symbol[_\s]?disabled|instrument[_\s]?disabled|disabled[_\s]?for[_\s]?symbol|not[_\s]?tradable/i.test(lower)) {
    return {
      kind: 'trading_disabled',
      title: 'Trading Disabled for Symbol',
      message: `Trading is disabled for ${symbol || 'this symbol'} by the broker.`,
      toastType: 'error',
    };
  }
  if (/not[_\s]?enough[_\s]?(money|funds|margin)|insufficient[_\s]?(funds|margin|money|balance)|no[_\s]?margin|margin[_\s]?(is[_\s]?)?exceeded|free[_\s]?margin[_\s]?(too[_\s]?low|insufficient)|enough[_\s]?money/i.test(lower)) {
    const vol = typeof context.volume === 'number' && Number.isFinite(context.volume) ? context.volume.toFixed(2) : undefined;
    const target = vol && symbol ? ` for ${vol} ${symbol}` : symbol ? ` for ${symbol}` : vol ? ` for ${vol} lots` : '';
    return {
      kind: 'not_enough_money',
      title: 'Not Enough Money / Insufficient Funds',
      message: `Not enough money: free margin too low${target}.`,
      toastType: 'error',
    };
  }
  if (/bad[_\s]?volume|invalid[_\s]?volume|volume[_\s]?(too|is)[_\s]?(large|small|high|low|big)|volume[_\s]?(above|below|exceed)|lot[_\s]?size[_\s]?not[_\s]?allowed|not[_\s]?a[_\s]?(valid[_\s]?)?step|step[_\s]?multiple|volume[_\s]?range|min(imum)?[_\s]?volume|max(imum)?[_\s]?volume/i.test(lower)) {
    return {
      kind: 'bad_volume',
      title: 'Lot Size Not Allowed',
      message: badVolumeMessage({
        symbolName: symbol,
        minVolumeLots: context.minVolume,
        maxVolumeLots: context.maxVolume,
        stepVolumeLots: context.stepVolume,
      }),
      toastType: 'error',
    };
  }
  if (/bad[_\s]?stops?|invalid[_\s]?stops?|stop[_\s]?loss[_\s]?(too|invalid)|take[_\s]?profit[_\s]?(too|invalid)|protection[_\s]?(out[_\s]?of[_\s]?bounds|invalid)|too[_\s]?close[_\s]?to[_\s]?(the[_\s]?)?(market|current)|min(imum)?[_\s]?(stop|distance)|invalid[_\s]?(price|sl|tp)\b/i.test(lower)) {
    return {
      kind: 'invalid_stops',
      title: 'Invalid Stops',
      message: `Stop Loss or Take Profit level is too close to the market price${symbol ? ` on ${symbol}` : ''}, violating the broker's minimum stop distance rules.`,
      toastType: 'error',
    };
  }
  if (/market[_\s]?(is[_\s]?)?closed|market[_\s]?closed|session[_\s]?closed|outside[_\s]?trading[_\s]?hours|weekend/i.test(lower)) {
    return {
      kind: 'market_closed',
      title: 'Market is Closed',
      message: `Market is closed${symbol ? ` for ${symbol}` : ''}. Try again when trading reopens.`,
      toastType: 'warning',
    };
  }
  if (/off[_\s]?quotes?|no[_\s]?quotes?|quotes?[_\s]?(unavailable|timeout|timed)|price[_\s]?(no[_\s]?longer[_\s]?available|unavailable)|no[_\s]?price/i.test(lower)) {
    return {
      kind: 'off_quotes',
      title: 'Off Quotes',
      message: `Market is moving too fast or connectivity is lost. The price you clicked on${symbol ? ` for ${symbol}` : ''} is no longer available.`,
      toastType: 'warning',
    };
  }
  if (/requote|price[_\s]?changed|accept[_\s]?new[_\s]?price|slippage[_\s]?exceeded/i.test(lower)) {
    return {
      kind: 'requote',
      title: 'Requote',
      message: `The price has changed${symbol ? ` for ${symbol}` : ''}. Please accept the new price to execute.`,
      toastType: 'warning',
    };
  }
  if (/context[_\s]?(is[_\s]?)?busy|request[_\s]?frequency[_\s]?exceeded|too[_\s]?many[_\s]?requests|server[_\s]?busy|bottleneck|already[_\s]?placing|rate[_\s]?limit/i.test(lower)) {
    return {
      kind: 'trade_context_busy',
      title: 'Trade Context is Busy',
      message: 'Too many trade requests are being sent simultaneously, causing a bottleneck. Please wait a moment.',
      toastType: 'warning',
    };
  }

  const detail = (description || combined || 'unknown broker error').trim().slice(0, 240);
  return {
    kind: 'unknown',
    title: 'Order Rejected',
    message: `Order rejected: ${detail}`,
    toastType: 'error',
  };
}

/**
 * Dispatch the failure notification matching a broker/HTTP/pre-check error.
 * Failures always show an error toast + error haptic — never success.
 */
export function handleExecutionFailure(
  error: any,
  context?: ExecutionFailureContext
): void {
  const classified = classifyExecutionFailure(error, context);
  const params = { symbol: context?.symbol, message: classified.message };
  switch (classified.kind) {
    case 'timeout':
      notifyExecutionTimeout(params);
      break;
    case 'not_enough_money':
      notifyNotEnoughMoney(params);
      break;
    case 'bad_volume':
      notifyBadVolume({
        ...params,
        minVolume: context?.minVolume,
        maxVolume: context?.maxVolume,
        stepVolume: context?.stepVolume,
      });
      break;
    case 'invalid_stops':
      notifyInvalidStops(params);
      break;
    case 'market_closed':
      notifyMarketClosed(params);
      break;
    case 'off_quotes':
      notifyOffQuotes(params);
      break;
    case 'requote':
      notifyRequote(params);
      break;
    case 'position_not_found':
      notifyPositionNotFound(params);
      break;
    case 'order_not_found':
      notifyOrderNotFound(params);
      break;
    case 'account_disabled':
      notifyAccountDisabled(params);
      break;
    case 'trading_disabled':
      notifyTradingDisabled(params);
      break;
    case 'trade_context_busy':
      notifyTradeContextBusy(params);
      break;
    default:
      notifyOrderRejected(params);
      break;
  }
}

/**
 * Global cTrader WebSocket event listener that routes broker execution,
 * order errors, and margin events directly to the notification system.
 */
let listenerRegistered = false;

export function initTradingNotificationsListener(): () => void {
  if (listenerRegistered) return () => {};
  listenerRegistered = true;

  let unsub: (() => void) | null = null;

  void (async () => {
    try {
      const svc = await import('../services/ctraderService');
      unsub = svc.addCtraderListener((payloadType, payload) => {
        if (!payload) return;

        // 1. EXECUTION_EVENT (ProtoOAExecutionEvent = 2126)
        if (payloadType === svc.PT.EXECUTION_EVENT) {
          const kind = normalizeExecutionType(payload.executionType);
          const order = payload.order;
          const position = payload.position;
          const deal = payload.deal;
          const symbolId =
            extractSymbolId(position) ?? extractSymbolId(order) ?? extractSymbolId(payload);
          const symbolName =
            payload.symbolName ||
            order?.symbolName ||
            order?.tradeData?.symbolName ||
            position?.symbolName ||
            position?.tradeData?.symbolName ||
            (symbolId !== undefined ? `#${symbolId}` : 'Position');
          const digits = inferDigitsFromSymbol(symbolName);

          // ORDER_ACCEPTED — only pending orders are "placed" here.
          if (kind === 'accepted' && order && extractOrderType(order) !== 'market') {
            const typeLabel =
              extractOrderType(order) === 'limit'
                ? 'Limit'
                : extractOrderType(order) === 'stop'
                  ? 'Stop'
                  : 'Stop Limit';
            notifyOrderPlaced({
              symbol: symbolName,
              side: extractOrderSide(order),
              volume: orderVolumeLots(order),
              orderType: typeLabel,
              price: formatWirePrice(
                order.limitPrice ?? order.tradeData?.limitPrice ?? order.stopPrice ?? order.tradeData?.stopPrice,
                digits
              ),
              orderId: order.orderId,
            });
          }

          // ORDER_FILLED — position opened only with a position/deal present.
          else if (kind === 'filled') {
            if (deal?.closePositionDetail || position?.positionStatus === 2) {
              const pnl = deal?.closePositionDetail?.grossProfit
                ? Number(deal.closePositionDetail.grossProfit) / 100
                : undefined;
              notifyPositionClosed({
                symbol: symbolName,
                volume: orderVolumeLots(deal),
                pnl,
                reason: 'Execution Fill',
              });
            } else if (position || deal) {
              const volLots =
                orderVolumeLots(position) || orderVolumeLots(order) || orderVolumeLots(deal);
              notifyPositionOpened({
                symbol: symbolName,
                side: extractOrderSide(position ?? order),
                volume: volLots,
                price: formatWirePrice(
                  deal?.executionPrice ?? order?.executionPrice ?? position?.price,
                  digits
                ),
                positionId: position?.positionId ?? order?.positionId,
                dealId: deal?.dealId,
              });
            }
          }

          // ORDER_AMENDED
          else if (kind === 'amended') {
            notifyPositionModified({
              symbol: symbolName,
              positionId: position?.positionId ?? order?.positionId,
              stopLoss: formatWirePrice(position?.stopLoss ?? order?.stopLoss, digits),
              takeProfit: formatWirePrice(position?.takeProfit ?? order?.takeProfit, digits),
            });
          }

          // ORDER_CANCELLED
          else if (kind === 'cancelled') {
            notifyOrderCancelled({ symbol: symbolName, orderId: order?.orderId });
          }

          // ORDER_REJECTED or any execution failure — never success.
          else if (kind === 'rejected' || payload.errorCode) {
            handleExecutionFailure(payload, { symbol: symbolName });
          }
        }

        // 2. ORDER_ERROR_EVENT (ProtoOAOrderErrorEvent = 2132)
        else if (payloadType === svc.PT.ORDER_ERROR_EVENT) {
          const sid = extractSymbolId(payload) ?? extractSymbolId(payload?.order);
          handleExecutionFailure(payload, {
            symbol: payload.symbolName || (sid !== undefined ? `#${sid}` : undefined),
          });
        }

        // 3. ERROR_RES (ProtoOAErrorRes = 2142)
        else if (payloadType === svc.PT.ERROR_RES) {
          handleExecutionFailure(payload);
        }

        // 4. MARGIN_CHANGED_EVENT (ProtoOAMarginChangedEvent = 2141)
        else if (payloadType === svc.PT.MARGIN_CHANGED_EVENT) {
          if (payload.marginLevel !== undefined) {
            const lvl = Number(payload.marginLevel);
            if (Number.isFinite(lvl) && lvl > 0 && lvl <= 100) {
              notifyMarginWarning({ marginLevel: lvl });
            }
          }
        }

        // 5. TRADER_UPDATE_EVENT (ProtoOATraderUpdatedEvent = 2123)
        else if (payloadType === svc.PT.TRADER_UPDATE_EVENT && payload.trader) {
          const t = payload.trader;
          const margin = Number(t.margin ?? 0);
          const equity = Number(t.equity ?? 0);
          if (margin > 0 && equity > 0) {
            const lvl = (equity / margin) * 100;
            if (lvl <= 100) {
              notifyMarginWarning({ marginLevel: lvl, equity, margin });
            }
          }
        }
      });
    } catch {
      /* ctraderService unavailable */
    }
  })();

  return () => {
    listenerRegistered = false;
    if (unsub) unsub();
  };
}

/* =========================================================================
   TRADING LOCK NOTIFICATIONS
   ========================================================================= */

const isLockRuleKey = (rule: string | null | undefined): rule is LockRuleKey =>
  rule === 'pairWhitelist' || rule === 'maxTrades' || rule === 'lotGuard';

export const lockRuleLabel = (rule: string | null | undefined): string =>
  isLockRuleKey(rule) ? LOCK_RULE_LABELS[rule] : 'Trading lock';

const finiteNumber = (value: unknown): number | null => {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const formatLots = (value: number | null): string => (value === null ? '…' : String(value));

/**
 * Builds the "Trade blocked by <rule>" notification. The rule key drives the
 * title; the server's structured context (when present) produces a concrete
 * reason such as "EURUSD not in allowed pairs" instead of a generic message.
 */
export const buildLockBlockContent = (input: LockBlockInput): TradingNotificationContent => {
  const title = `Trade blocked by ${lockRuleLabel(input.rule)}`;
  const rawMessage = input.message && input.message.trim() ? input.message.trim() : '';
  let message = rawMessage || 'Blocked by your trading lock. Adjust in Rules & Checklists.';

  if (input.rule === 'pairWhitelist') {
    const pair = input.symbolName?.trim();
    if (pair) message = `${pair} not in allowed pairs`;
  } else if (input.rule === 'maxTrades') {
    if (input.context?.reason === 'count_unavailable' && rawMessage) {
      message = rawMessage;
    } else {
      const max = finiteNumber(input.context?.maxPerDay);
      const fills = finiteNumber(input.context?.fillsToday);
      if (max !== null) {
        message = `Max ${max} trades/day reached${fills !== null ? ` (${fills}/${max} today)` : ''}`;
      }
    }
  } else if (input.rule === 'lotGuard') {
    const min = finiteNumber(input.context?.minLots);
    const max = finiteNumber(input.context?.maxLots);
    const volume = finiteNumber(input.context?.volumeLots ?? input.volumeLots);
    if (min !== null || max !== null) {
      const range = `${formatLots(min)}–${formatLots(max)} lots`;
      message = volume !== null ? `Lot size ${volume} is outside ${range}` : `Allowed lot size is ${range}`;
    }
  }

  return { kind: 'locked_by_rule', title, message, toastType: 'error' };
};

export const buildLockChangeContent = (description: string): LockChangeNotificationContent => ({
  kind: 'locked_by_rule',
  title: 'Lock change now active',
  message: description,
  toastType: 'info',
  description,
});

const emitLockNotification = (
  content: TradingNotificationContent,
  options: TradingNotifyOptions,
  silent: boolean
): void => {
  if (options.enabled === false) return;
  const payload: TradingToastPayload = {
    type: content.toastType,
    title: content.title,
    message: content.message,
    duration: content.toastType === 'error' ? 6000 : 4000,
    silent: silent || options.browserNotifications === false,
  };
  if (options.addToast) options.addToast(payload);
  else dispatchToast(payload);
};

interface LocalNotificationsPluginLike {
  schedule?: (options: any) => Promise<any>;
  cancel?: (options: any) => Promise<any>;
  checkPermissions?: () => Promise<{ display?: string } | null>;
  requestPermissions?: () => Promise<{ display?: string } | null>;
  checkExactNotificationSetting?: () => Promise<{ exact_alarm?: string } | null>;
}

const getLocalNotifications = async (): Promise<LocalNotificationsPluginLike | null> => {
  if (!isNative) return null;
  try {
    const mod = await import('@capacitor/local-notifications');
    return (mod as any).LocalNotifications ?? null;
  } catch {
    return null;
  }
};

let notificationPermissionPromise: Promise<boolean> | null = null;

/**
 * Lazily ask for notification permission. Called from Trading Locks when a
 * rule is enabled and from the first lock alert; never during app startup.
 */
export const ensureTradingNotificationPermission = (): Promise<boolean> => {
  if (!isNative) return Promise.resolve(false);
  if (!notificationPermissionPromise) {
    notificationPermissionPromise = (async () => {
      const plugin = await getLocalNotifications();
      if (!plugin) return false;
      try {
        let permission = typeof plugin.checkPermissions === 'function' ? await plugin.checkPermissions() : null;
        if (permission?.display === 'granted') return true;
        if (typeof plugin.requestPermissions === 'function') {
          permission = await plugin.requestPermissions();
        }
        return permission?.display === 'granted';
      } catch {
        return false;
      }
    })();
  }
  return notificationPermissionPromise;
};

/** Stable 32-bit id so rescheduling the same rule replaces its notification. */
const nativeNotificationId = (seed: string): number => {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return (Math.abs(hash) % 2_147_483_000) + 1;
};

const scheduleNative = async (
  plugin: LocalNotificationsPluginLike,
  id: number,
  content: TradingNotificationContent,
  at: Date,
  exact: boolean
): Promise<void> => {
  try {
    await plugin.cancel?.({ notifications: [{ id }] });
  } catch {
    /* Nothing scheduled yet. */
  }
  try {
    await plugin.schedule?.({
      notifications: [{
        id,
        title: content.title,
        body: content.message,
        channelId: 'default',
        autoCancel: true,
        schedule: { at, allowWhileIdle: true, isExactNotification: exact },
      }],
    });
  } catch {
    /* Native plugin unavailable or permission denied. */
  }
};

const deliverNativeNow = (content: TradingNotificationContent, seed: string): void => {
  if (!isNative) return;
  void (async () => {
    const plugin = await getLocalNotifications();
    if (!plugin?.schedule) return;
    if (!(await ensureTradingNotificationPermission())) return;
    let exact = false;
    try {
      const setting = await plugin.checkExactNotificationSetting?.();
      exact = setting?.exact_alarm === 'granted';
    } catch {
      /* Exact alarms unavailable: fall back to an inexact alarm. */
    }
    await scheduleNative(plugin, nativeNotificationId(seed), content, new Date(Date.now() + 100), exact);
  })();
};

/** Emit the "Trade blocked by <rule>" toast/browser/native notification. */
export const notifyLockBlock = (
  input: LockBlockInput,
  options: TradingNotifyOptions = {}
): TradingNotificationContent => {
  const content = buildLockBlockContent(input);
  if (options.enabled !== false && options.browserNotifications !== false) {
    deliverNativeNow(content, `lock-block:${input.rule || 'lock'}:${Date.now()}`);
  }
  emitLockNotification(content, options, true);
  return content;
};

/**
 * Drops native LocalNotifications when a pending change is cancelled and
 * schedules one for each future effective time. Same per-portfolio/rule id
 * means a newer schedule replaces the previous one.
 */
export const syncNativeLockChangeNotifications = (
  portfolioId: string,
  locks: PortfolioLocks | null | undefined
): void => {
  if (!isNative || !portfolioId || !locks) return;
  void (async () => {
    const plugin = await getLocalNotifications();
    if (!plugin) return;
    let granted = false;
    try {
      const permission = typeof plugin.checkPermissions === 'function' ? await plugin.checkPermissions() : null;
      granted = !permission || permission.display === 'granted';
    } catch {
      granted = false;
    }
    let exact = false;
    if (granted) {
      try {
        const setting = await plugin.checkExactNotificationSetting?.();
        exact = setting?.exact_alarm === 'granted';
      } catch {
        /* Exact alarms unavailable: fall back to an inexact alarm. */
      }
    }

    for (const rule of LOCK_RULE_KEYS) {
      const id = nativeNotificationId(`lock-change:${portfolioId}:${rule}`);
      const pending = locks[rule]?.pendingChange;
      const requestedAt = pending?.requestedAt ? Date.parse(pending.requestedAt) : NaN;
      const effectiveAt = Number.isFinite(requestedAt) ? requestedAt + LOCK_UNLOCK_COOLDOWN_MS : NaN;

      if (pending && Number.isFinite(effectiveAt) && effectiveAt > Date.now() && !pendingChangeElapsed(pending)) {
        if (!granted) {
          try {
            await plugin.cancel?.({ notifications: [{ id }] });
          } catch {
            /* Nothing scheduled. */
          }
          continue;
        }
        const content = buildLockChangeContent(pendingChangeDescription(rule, pending.value));
        await scheduleNative(plugin, id, content, new Date(effectiveAt), exact);
      } else {
        try {
          await plugin.cancel?.({ notifications: [{ id }] });
        } catch {
          /* Nothing scheduled. */
        }
      }
    }
  })();
};

/**
 * Applies elapsed pending lock changes and emits each one exactly once. The
 * dedupe key is portfolio+rule+pending timestamp in localStorage, so the
 * 60-second poll can call this repeatedly without duplicate alerts.
 */
export const notifyElapsedLockChanges = (
  portfolioId: string,
  addToast?: (toast: TradingToastPayload) => void,
  options: Pick<TradingNotifyOptions, 'browserNotifications' | 'enabled'> = {}
): TradingNotificationContent[] => {
  const changes = applyElapsedLockChanges(portfolioId);
  const delivered: TradingNotificationContent[] = [];
  for (const change of changes) {
    if (hasNotifiedLockChange(change.dedupeKey)) continue;
    markLockChangeNotified(change.dedupeKey);
    if (options.enabled === false) continue;
    const content = buildLockChangeContent(change.description);
    // Same id as the pre-scheduled native notification for this portfolio/rule,
    // so an immediate alert replaces the scheduled one instead of doubling it.
    if (options.browserNotifications !== false) {
      deliverNativeNow(content, `lock-change:${portfolioId}:${change.rule}`);
    }
    emitLockNotification(content, { addToast, ...options }, true);
    delivered.push(content);
  }
  return delivered;
};
