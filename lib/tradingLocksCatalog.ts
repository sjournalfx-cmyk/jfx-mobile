export type LockSectionId = 'size' | 'loss' | 'rules' | 'when' | 'what' | 'control';

export type LockPresetId = 'off' | 'conservative' | 'balanced' | 'prop_firm' | 'custom';

export type LockValueKind =
  | 'boolean'
  | 'number'
  | 'currency'
  | 'percent'
  | 'pips'
  | 'minutes'
  | 'hours'
  | 'ratio'
  | 'lots'
  | 'sessions'
  | 'orderTypes'
  | 'direction'
  | 'core_pairWhitelist'
  | 'core_maxTrades'
  | 'core_lotGuard';

export interface LockDefinition {
  id: string;
  section: LockSectionId;
  label: string;
  description: string;
  kind: LockValueKind;
  defaultValue: any;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  /** Which direction makes the rule MORE permissive (triggers 24h delay). */
  loosenDirection: 'higher' | 'lower' | 'either';
  recommended?: boolean;
  agentOnly?: boolean;
}

export interface ExtendedLockState {
  enabled: boolean;
  value: any;
  unlockRequestedAt: string | null;
  pendingChange?: {
    value: any;
    requestedAt: string;
  } | null;
}

export const LOCK_SECTIONS: { id: LockSectionId; title: string; subtitle: string }[] = [
  { id: 'size', title: 'Size and exposure', subtitle: 'Lot, risk, margin & correlation caps' },
  { id: 'loss', title: 'Loss limits', subtitle: 'Daily, weekly, drawdown & streak stops' },
  { id: 'rules', title: 'Trade rules', subtitle: 'SL, R:R, spread & order-type guards' },
  { id: 'when', title: 'When', subtitle: 'Sessions, news blackout & cooldowns' },
  { id: 'what', title: 'What', subtitle: 'Symbols, direction & demo gate' },
  { id: 'control', title: 'Control', subtitle: 'Kill switch, approvals & edit delays' },
];

export const LOCK_CATALOG: LockDefinition[] = [
  // 1. Size and exposure
  {
    id: 'lotGuard',
    section: 'size',
    label: 'Max lot size per trade',
    description: 'Caps one bad call with hard min/max lot bounds.',
    kind: 'core_lotGuard',
    defaultValue: { maxLots: 1.0 },
    loosenDirection: 'higher',
    recommended: true,
  },
  {
    id: 'maxRiskPct',
    section: 'size',
    label: 'Max risk per trade',
    description: 'Scales with account balance so tight stops cannot over-risk.',
    kind: 'percent',
    defaultValue: 1,
    unit: '%',
    min: 0.1,
    max: 10,
    step: 0.1,
    loosenDirection: 'higher',
  },
  {
    id: 'maxOpenTrades',
    section: 'size',
    label: 'Max open trades',
    description: 'Stops stacking positions on the same setup.',
    kind: 'number',
    defaultValue: 3,
    unit: 'trades',
    min: 1,
    max: 50,
    step: 1,
    loosenDirection: 'higher',
    recommended: true,
  },
  {
    id: 'maxExposurePerSymbol',
    section: 'size',
    label: 'Max exposure per symbol',
    description: 'Blocks adding to a loser (averaging down).',
    kind: 'lots',
    defaultValue: 2,
    unit: 'lots',
    min: 0.01,
    max: 100,
    step: 0.1,
    loosenDirection: 'higher',
  },
  {
    id: 'maxCorrelatedExposure',
    section: 'size',
    label: 'Max correlated exposure',
    description: 'Treats correlated pairs (e.g. EURUSD + GBPUSD) as one bet.',
    kind: 'lots',
    defaultValue: 3,
    unit: 'lots',
    min: 0.01,
    max: 100,
    step: 0.1,
    loosenDirection: 'higher',
  },
  {
    id: 'maxLeveragePct',
    section: 'size',
    label: 'Max leverage used',
    description: 'Keeps margin free so a spike cannot trigger a margin call.',
    kind: 'percent',
    defaultValue: 50,
    unit: '%',
    min: 5,
    max: 100,
    step: 5,
    loosenDirection: 'higher',
  },

  // 2. Loss limits
  {
    id: 'dailyLossLimit',
    section: 'loss',
    label: 'Daily loss limit',
    description: 'Halts new trading for the day once hit.',
    kind: 'currency',
    defaultValue: 100,
    unit: '$',
    min: 10,
    max: 100000,
    step: 10,
    loosenDirection: 'higher',
    recommended: true,
  },
  {
    id: 'weeklyLossLimit',
    section: 'loss',
    label: 'Weekly loss limit',
    description: 'Catches slow bleeds the daily limit misses.',
    kind: 'currency',
    defaultValue: 300,
    unit: '$',
    min: 50,
    max: 250000,
    step: 50,
    loosenDirection: 'higher',
  },
  {
    id: 'monthlyLossLimit',
    section: 'loss',
    label: 'Monthly loss limit',
    description: 'Hard monthly drawdown cap for the portfolio.',
    kind: 'currency',
    defaultValue: 1000,
    unit: '$',
    min: 100,
    max: 500000,
    step: 100,
    loosenDirection: 'higher',
  },
  {
    id: 'maxDrawdownPct',
    section: 'loss',
    label: 'Max drawdown from peak',
    description: 'Locks trading if equity drops X% from its high.',
    kind: 'percent',
    defaultValue: 10,
    unit: '%',
    min: 1,
    max: 50,
    step: 0.5,
    loosenDirection: 'higher',
  },
  {
    id: 'consecutiveLossStop',
    section: 'loss',
    label: 'Consecutive loss stop',
    description: 'Pauses after N losses in a row.',
    kind: 'number',
    defaultValue: 3,
    unit: 'losses',
    min: 1,
    max: 20,
    step: 1,
    loosenDirection: 'higher',
    agentOnly: true,
  },

  // 3. Trade rules
  {
    id: 'requireStopLoss',
    section: 'rules',
    label: 'Stop loss required',
    description: 'Rejects any new order without a stop loss.',
    kind: 'boolean',
    defaultValue: true,
    loosenDirection: 'either',
    recommended: true,
  },
  {
    id: 'maxStopLossPips',
    section: 'rules',
    label: 'Max stop-loss distance',
    description: 'Prevents distant 500-pip stop-loss loopholes.',
    kind: 'pips',
    defaultValue: 50,
    unit: 'pips',
    min: 5,
    max: 500,
    step: 5,
    loosenDirection: 'higher',
  },
  {
    id: 'minRiskReward',
    section: 'rules',
    label: 'Minimum risk-to-reward',
    description: 'Forces every setup to justify its risk (e.g. 1:1.5).',
    kind: 'ratio',
    defaultValue: 1.5,
    unit: 'R',
    min: 0.5,
    max: 10,
    step: 0.1,
    loosenDirection: 'lower',
  },
  {
    id: 'noMartingale',
    section: 'rules',
    label: 'No martingale after loss',
    description: 'Blocks size increases immediately after a losing trade.',
    kind: 'boolean',
    defaultValue: true,
    loosenDirection: 'either',
  },
  {
    id: 'allowedOrderTypes',
    section: 'rules',
    label: 'Allowed order types',
    description: 'Restrict entries (e.g. Limit only to avoid slippage).',
    kind: 'orderTypes',
    defaultValue: ['market', 'limit'],
    loosenDirection: 'either',
  },
  {
    id: 'maxSpreadPips',
    section: 'rules',
    label: 'Max spread to enter',
    description: 'Skips entries when spreads widen (e.g. rollover).',
    kind: 'pips',
    defaultValue: 2.5,
    unit: 'pips',
    min: 0.1,
    max: 50,
    step: 0.1,
    loosenDirection: 'higher',
  },

  // 4. When
  {
    id: 'tradingSessions',
    section: 'when',
    label: 'Trading hours / sessions',
    description: 'Restricts new orders to selected market sessions.',
    kind: 'sessions',
    defaultValue: ['london', 'new_york'],
    loosenDirection: 'either',
    recommended: true,
  },
  {
    id: 'newsBlackoutMin',
    section: 'when',
    label: 'News blackout',
    description: 'No new trades X minutes before/after high-impact news.',
    kind: 'minutes',
    defaultValue: 15,
    unit: 'min',
    min: 5,
    max: 120,
    step: 5,
    loosenDirection: 'lower',
    recommended: true,
  },
  {
    id: 'weekendClose',
    section: 'when',
    label: 'Weekend / Friday close',
    description: 'Flattens positions before the weekend gap.',
    kind: 'boolean',
    defaultValue: true,
    loosenDirection: 'either',
  },
  {
    id: 'cooldownMinutes',
    section: 'when',
    label: 'Cooldown between trades',
    description: 'Prevents overtrading loops between entries.',
    kind: 'minutes',
    defaultValue: 15,
    unit: 'min',
    min: 1,
    max: 240,
    step: 1,
    loosenDirection: 'lower',
  },
  {
    id: 'maxTrades',
    section: 'when',
    label: 'Max trades per day',
    description: 'Second guard against loops and API bugs.',
    kind: 'core_maxTrades',
    defaultValue: 2,
    unit: 'trades',
    min: 1,
    max: 50,
    step: 1,
    loosenDirection: 'higher',
  },

  // 5. What
  {
    id: 'pairWhitelist',
    section: 'what',
    label: 'Allowed symbols',
    description: 'Restricts trading to pairs you have tested.',
    kind: 'core_pairWhitelist',
    defaultValue: [],
    loosenDirection: 'either',
    recommended: true,
  },
  {
    id: 'directionLock',
    section: 'what',
    label: 'Direction lock',
    description: 'Long-only or short-only bias filter.',
    kind: 'direction',
    defaultValue: 'both',
    loosenDirection: 'either',
  },
  {
    id: 'demoOnlyUntilProven',
    section: 'what',
    label: 'Demo-only until proven',
    description: 'Requires N demo trades before live trading unlocks.',
    kind: 'number',
    defaultValue: 20,
    unit: 'demo trades',
    min: 5,
    max: 200,
    step: 5,
    loosenDirection: 'lower',
    agentOnly: true,
  },

  // 6. Control
  {
    id: 'approvalThresholdLots',
    section: 'control',
    label: 'Approval above threshold',
    description: 'Orders above X lots require a manual tap in JFX.',
    kind: 'lots',
    defaultValue: 0.5,
    unit: 'lots',
    min: 0.01,
    max: 100,
    step: 0.1,
    loosenDirection: 'higher',
    agentOnly: true,
  },
  {
    id: 'autoLockUnusual',
    section: 'control',
    label: 'Auto-lock on unusual activity',
    description: 'Locks after burst orders or API error streaks.',
    kind: 'number',
    defaultValue: 5,
    unit: 'orders/min',
    min: 2,
    max: 30,
    step: 1,
    loosenDirection: 'higher',
    agentOnly: true,
  },
  {
    id: 'profitTargetPct',
    section: 'control',
    label: 'Profit target lock',
    description: 'Stops for the day after +X% to protect green days.',
    kind: 'percent',
    defaultValue: 3,
    unit: '%',
    min: 0.5,
    max: 50,
    step: 0.5,
    loosenDirection: 'higher',
  },
  {
    id: 'editDelayHours',
    section: 'control',
    label: 'Lock edits delay',
    description: 'Loosening a lock takes effect after this delay.',
    kind: 'hours',
    defaultValue: 24,
    unit: 'h',
    min: 1,
    max: 72,
    step: 1,
    loosenDirection: 'lower',
  },
];

export const LOCK_PRESETS: {
  id: LockPresetId;
  label: string;
  description: string;
  maxTrades?: number;
  maxLots?: number;
  extended: Record<string, any>;
}[] = [
  {
    id: 'off',
    label: 'Off',
    description: 'No locks active.',
    extended: {},
  },
  {
    id: 'conservative',
    label: 'Conservative',
    description: 'Strict daily cap, SL required & tight risk.',
    maxTrades: 2,
    maxLots: 0.5,
    extended: {
      maxRiskPct: 0.5,
      maxOpenTrades: 1,
      dailyLossLimit: 100,
      requireStopLoss: true,
      noMartingale: true,
      tradingSessions: ['london', 'new_york'],
      newsBlackoutMin: 15,
      consecutiveLossStop: 2,
    },
  },
  {
    id: 'balanced',
    label: 'Balanced',
    description: 'Recommended everyday discipline.',
    maxTrades: 4,
    maxLots: 1.0,
    extended: {
      maxRiskPct: 1,
      maxOpenTrades: 3,
      dailyLossLimit: 250,
      maxDrawdownPct: 10,
      requireStopLoss: true,
      minRiskReward: 1.5,
      tradingSessions: ['london', 'new_york'],
      newsBlackoutMin: 10,
    },
  },
  {
    id: 'prop_firm',
    label: 'Prop-firm',
    description: 'FTMO-style daily & max drawdown rules.',
    maxTrades: 5,
    maxLots: 2.0,
    extended: {
      maxRiskPct: 1,
      maxOpenTrades: 3,
      dailyLossLimit: 500,
      maxDrawdownPct: 10,
      requireStopLoss: true,
      noMartingale: true,
      newsBlackoutMin: 5,
      weekendClose: true,
      profitTargetPct: 5,
      autoLockUnusual: 5,
    },
  },
];

export const formatExtendedValue = (def: LockDefinition, value: any): string => {
  if (def.kind === 'boolean') return value ? 'Required' : 'Off';
  if (def.kind === 'currency') return `$${Number(value ?? def.defaultValue).toLocaleString()}`;
  if (def.kind === 'percent') return `${value ?? def.defaultValue}%`;
  if (def.kind === 'ratio') return `1:${value ?? def.defaultValue}`;
  if (def.kind === 'pips') return `${value ?? def.defaultValue} pips`;
  if (def.kind === 'minutes') return `${value ?? def.defaultValue} min`;
  if (def.kind === 'hours') return `${value ?? def.defaultValue}h`;
  if (def.kind === 'lots') return `${value ?? def.defaultValue} lots`;
  if (def.kind === 'sessions') {
    const arr: string[] = Array.isArray(value) ? value : [];
    const labels: Record<string, string> = { asian: 'Asian', london: 'London', new_york: 'NY' };
    return arr.length ? arr.map((s) => labels[s] || s).join(', ') : 'None';
  }
  if (def.kind === 'orderTypes') {
    const arr: string[] = Array.isArray(value) ? value : [];
    const labels: Record<string, string> = { market: 'Market', limit: 'Limit', stop: 'Stop' };
    return arr.length ? arr.map((s) => labels[s] || s).join(', ') : 'None';
  }
  if (def.kind === 'direction') {
    if (value === 'long') return 'Long only';
    if (value === 'short') return 'Short only';
    return 'Both';
  }
  return `${value ?? def.defaultValue}${def.unit ? ` ${def.unit}` : ''}`;
};

export const isExtendedLoosen = (def: LockDefinition, currentVal: any, nextVal: any): boolean => {
  if (def.loosenDirection === 'either') return currentVal !== nextVal;
  const cur = Number(currentVal);
  const nxt = Number(nextVal);
  if (!Number.isFinite(cur) || !Number.isFinite(nxt)) return true;
  if (def.loosenDirection === 'higher') return nxt > cur;
  return nxt < cur;
};
