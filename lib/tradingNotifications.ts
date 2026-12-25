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
  readPortfolioLocks,
  writePortfolioLocks,
  pendingChangeDescription,
  pendingChangeElapsed,
  type LockRuleKey,
  type PortfolioLocks,
} from './tradingLocks';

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
}

export interface PositionOpenedNotificationParams {
  symbol: string;
  side: 'buy' | 'sell';
  volume: number;
  price?: number | string;
  positionId?: number | string;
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
 * 1. Order Placed
 * Sent when a pending order (like a Buy Limit or Sell Stop) is successfully logged onto the broker's server.
 */
export function notifyOrderPlaced(params: OrderPlacedNotificationParams): void {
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
 * Sent the exact moment your market order is filled or your pending order triggers.
 * States that a new position is now live.
 */
export function notifyPositionOpened(params: PositionOpenedNotificationParams): void {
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

/**
 * Intelligent error classifier: takes any error object, code or message from cTrader
 * and dispatches the exact corresponding failure notification.
 */
export function handleExecutionFailure(
  error: any,
  context?: { symbol?: string; volume?: number }
): void {
  const rawMsg = String(
    error?.description || error?.message || error?.errorCode || error || ''
  );
  const lower = rawMsg.toLowerCase();

  if (/off[_\s]?quotes?|no[_\s]?quotes?|price[_\s]?(no[_\s]?longer[_\s]?available|unavailable)|quote[_\s]?timeout/i.test(lower)) {
    notifyOffQuotes({ symbol: context?.symbol, message: rawMsg });
  } else if (/requote|price[_\s]?changed|accept[_\s]?new[_\s]?price|slippage[_\s]?exceeded/i.test(lower)) {
    notifyRequote({ symbol: context?.symbol, message: rawMsg });
  } else if (/invalid[_\s]?stops?|stop[_\s]?(loss|limit)?[_\s]?too[_\s]?close|protection[_\s]?out[_\s]?of[_\s]?bounds|min[_\s]?(stop[_\s]?)?distance|invalid[_\s]?price/i.test(lower)) {
    notifyInvalidStops({ symbol: context?.symbol, message: rawMsg });
  } else if (/not[_\s]?enough[_\s]?money|insufficient[_\s]?(funds|margin)|no[_\s]?margin|margin[_\s]?(is[_\s]?)?exceeded/i.test(lower)) {
    notifyNotEnoughMoney({ symbol: context?.symbol, message: rawMsg });
  } else if (/market[_\s]?is[_\s]?closed|market[_\s]?closed|trading[_\s]?disabled|outside[_\s]?trading[_\s]?hours|session[_\s]?closed|weekend/i.test(lower)) {
    notifyMarketClosed({ symbol: context?.symbol, message: rawMsg });
  } else if (/context[_\s]?(is[_\s]?)?busy|request[_\s]?frequency[_\s]?exceeded|too[_\s]?many[_\s]?requests|server[_\s]?busy|bottleneck|already[_\s]?placing/i.test(lower)) {
    notifyTradeContextBusy({ message: rawMsg });
  } else {
    // Default fallback
    dispatchToast({
      type: 'error',
      title: 'Execution Failed',
      message: rawMsg || 'Trade execution failed. Check connection and retry.',
      duration: 5000,
    });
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
          const execType = payload.executionType;
          const order = payload.order;
          const position = payload.position;
          const deal = payload.deal;
          const symbolName = payload.symbolName || order?.symbolName || position?.symbolName || 'Position';

          const moneyDigits = Number(deal?.moneyDigits ?? deal?.closePositionDetail?.moneyDigits ?? position?.moneyDigits ?? 2);
          const moneyDivisor = Number.isFinite(moneyDigits) && moneyDigits >= 0 && moneyDigits <= 12 ? Math.pow(10, moneyDigits) : 100;
          const VOLUME_CENTS_PER_LOT = 10_000_000;

          // ORDER_ACCEPTED (2)
          if (execType === 2 && order) {
            // Pending order placed (orderType: 2=LIMIT, 3=STOP, 4=STOP_LIMIT)
            if (order.orderType && order.orderType > 1) {
              const typeMap: Record<number, string> = { 2: 'Limit', 3: 'Stop', 4: 'Stop Limit' };
              const volLots = order.volume ? Number(order.volume) / VOLUME_CENTS_PER_LOT : 0.01;
              notifyOrderPlaced({
                symbol: symbolName,
                side: order.tradeSide === 2 ? 'sell' : 'buy',
                volume: volLots,
                orderType: typeMap[order.orderType] || 'Pending',
                price: order.limitPrice ?? order.stopPrice,
              });
            }
          }

          // ORDER_FILLED (3)
          else if (execType === 3) {
            // If deal indicates close or position is closed
            if (deal?.closePositionDetail || position?.positionStatus === 2) {
              const rawGross = deal?.closePositionDetail?.grossProfit;
              const pnl = rawGross !== undefined && rawGross !== null && Number.isFinite(Number(rawGross))
                ? Number(rawGross) / moneyDivisor
                : undefined;
              const vol = deal?.volume ? Number(deal.volume) / VOLUME_CENTS_PER_LOT : undefined;
              notifyPositionClosed({
                symbol: symbolName,
                volume: vol,
                pnl,
                reason: 'Execution Fill',
              });
            } else if (order || position) {
              // Position opened / Market order filled
              const volLots = order?.volume
                ? Number(order.volume) / VOLUME_CENTS_PER_LOT
                : position?.volume
                  ? Number(position.volume) / VOLUME_CENTS_PER_LOT
                  : 0.01;
              const side = (order?.tradeSide ?? position?.tradeData?.tradeSide) === 2 ? 'sell' : 'buy';
              const price = deal?.executionPrice ?? order?.executionPrice ?? position?.price;
              notifyPositionOpened({
                symbol: symbolName,
                side,
                volume: volLots,
                price,
              });
            }
          }

          // ORDER_REPLACED (4)
          else if (execType === 4) {
            notifyPositionModified({
              symbol: symbolName,
              positionId: position?.positionId ?? order?.positionId,
              stopLoss: position?.stopLoss ?? order?.stopLoss,
              takeProfit: position?.takeProfit ?? order?.takeProfit,
            });
          }

          // ORDER_REJECTED (7), ORDER_CANCEL_REJECTED (8), or execution error
          else if (execType === 7 || execType === 8 || payload.errorCode) {
            handleExecutionFailure(payload, { symbol: symbolName });
          }
        }

        // 2. ORDER_ERROR_EVENT (ProtoOAOrderErrorEvent = 2132)
        else if (payloadType === svc.PT.ORDER_ERROR_EVENT) {
          handleExecutionFailure(payload, { symbol: payload.symbolName });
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
          const moneyDigits = Number(t.moneyDigits ?? 2);
          const divisor = Number.isFinite(moneyDigits) && moneyDigits >= 0 && moneyDigits <= 12 ? Math.pow(10, moneyDigits) : 100;
          const margin = Number(t.margin ?? 0) / divisor;
          const equity = Number(t.equity ?? 0) / divisor;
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
  if (changes.length > 0 && portfolioId && portfolioId !== 'default') {
    // Persist the applied loosening to the cloud row too, not just the local
    // cache — otherwise other devices keep seeing the stale pendingChange
    // (server enforcement normalizes at gate time, but displays diverge).
    void (async () => {
      try {
        const m = await import('../services/dataService');
        const current = readPortfolioLocks(portfolioId);
        const ts = await m.dataService.savePortfolioLocks(portfolioId, current);
        if (ts) writePortfolioLocks(portfolioId, readPortfolioLocks(portfolioId), ts);
      } catch {
        /* offline: local normalization still applies */
      }
    })();
  }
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
