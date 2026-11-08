import type { Drawing } from '../types';

export type SplitPaneId = 'a' | 'b';

export const LIVE_TIMEFRAMES = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1'] as const;
export type LiveTimeframe = (typeof LIVE_TIMEFRAMES)[number];

export const SPLIT_ENABLED_KEY = 'jfx_live_split_enabled_v1';
export const SPLIT_RATIO_KEY = 'jfx_live_split_ratio_v1';
export const SPLIT_TIMEFRAMES_KEY = 'jfx_live_split_timeframes_v1';
export const DRAWINGS_BACKUP_KEY_PREFIX = 'jfx_live_drawings_v1_scope_backup_';

export const SPLIT_MIN_PANE_PX = 140;
export const SPLIT_MIN_RATIO = 0.25;
export const SPLIT_MAX_RATIO = 0.75;
export const SPLIT_SNAP_EPSILON = 0.04;
export const SPLIT_DIVIDER_PX = 32;

const TIMEFRAME_SET = new Set<string>(LIVE_TIMEFRAMES);

export const normalizeTimeframe = (timeframe: string | null | undefined): LiveTimeframe => {
  const upper = String(timeframe ?? '').toUpperCase();
  return (TIMEFRAME_SET.has(upper) ? upper : 'M1') as LiveTimeframe;
};

/** Next timeframe in the canonical ladder. Clamps at the ends. */
export const stepTimeframe = (timeframe: string, direction: 1 | -1 = 1): LiveTimeframe => {
  const list = LIVE_TIMEFRAMES as readonly string[];
  const index = list.indexOf(normalizeTimeframe(timeframe));
  const next = Math.min(list.length - 1, Math.max(0, index + direction));
  return LIVE_TIMEFRAMES[next];
};

/** Returns two valid, distinct timeframes (falling back to the nearest neighbour). */
export const ensureDistinctTimeframes = (
  top: string,
  bottom: string
): { a: LiveTimeframe; b: LiveTimeframe } => {
  const a = normalizeTimeframe(top);
  let b = normalizeTimeframe(bottom);
  if (a === b) {
    const up = stepTimeframe(a, 1);
    b = up !== a ? up : stepTimeframe(a, -1);
  }
  return { a, b };
};

/** Default pair: keep the current timeframe on top, next higher below. */
export const defaultPaneTimeframes = (current: string): { a: LiveTimeframe; b: LiveTimeframe } => {
  const a = normalizeTimeframe(current);
  const up = stepTimeframe(a, 1);
  return { a, b: up !== a ? up : stepTimeframe(a, -1) };
};

/** Clamp a 0..1 divider ratio, honouring a minimum pane height and 50% snap. */
export const clampSplitRatio = (
  ratio: number,
  containerHeight = 0,
  minPanePx = SPLIT_MIN_PANE_PX
): number => {
  let r = Number.isFinite(ratio) ? ratio : 0.5;
  r = Math.min(SPLIT_MAX_RATIO, Math.max(SPLIT_MIN_RATIO, r));
  if (containerHeight > 0) {
    const hardMin = minPanePx / containerHeight;
    if (hardMin > 0 && hardMin < 0.5) {
      r = Math.max(hardMin, Math.min(1 - hardMin, r));
    }
  }
  if (Math.abs(r - 0.5) < SPLIT_SNAP_EPSILON) r = 0.5;
  return r;
};

/** True when the viewport can fit two panes plus the divider. */
export const canFitSplit = (
  containerHeight: number,
  minPanePx = SPLIT_MIN_PANE_PX
): boolean => containerHeight <= 0 || containerHeight >= minPanePx * 2 + SPLIT_DIVIDER_PX;

const readJson = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const writeJson = (key: string, value: unknown): void => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage blocked */
  }
};

export const readSplitEnabled = (): boolean => readJson<boolean>(SPLIT_ENABLED_KEY, false);

export const writeSplitEnabled = (enabled: boolean): void => {
  writeJson(SPLIT_ENABLED_KEY, enabled);
};

export const readSplitRatio = (): number => {
  const raw = readJson<number>(SPLIT_RATIO_KEY, 0.5);
  return clampSplitRatio(raw);
};

export const writeSplitRatio = (ratio: number): void => {
  writeJson(SPLIT_RATIO_KEY, clampSplitRatio(ratio));
};

interface StoredPaneTimeframes {
  a?: string;
  b?: string;
}

type StoredTimeframeMap = Record<string, StoredPaneTimeframes>;

export const readSplitTimeframeMap = (): StoredTimeframeMap => {
  const map = readJson<StoredTimeframeMap>(SPLIT_TIMEFRAMES_KEY, {});
  return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
};

export const readPaneTimeframes = (
  symbolName: string,
  fallbackCurrent = 'M1'
): { a: LiveTimeframe; b: LiveTimeframe } => {
  const defaults = defaultPaneTimeframes(fallbackCurrent);
  const map = readSplitTimeframeMap();
  const stored = map[symbolName];
  if (!stored) return defaults;
  const pair = ensureDistinctTimeframes(stored.a ?? defaults.a, stored.b ?? defaults.b);
  return pair;
};

export const writePaneTimeframes = (
  symbolName: string,
  panes: { a: string; b: string }
): void => {
  if (!symbolName) return;
  const map = readSplitTimeframeMap();
  const pair = ensureDistinctTimeframes(panes.a, panes.b);
  map[symbolName] = pair;
  writeJson(SPLIT_TIMEFRAMES_KEY, map);
};

/** Symbol part of a legacy `SYMBOL_TIMEFRAME` origin key. */
export const drawingSymbol = (originKey?: string | null): string => {
  const key = String(originKey ?? '');
  if (!key) return '';
  const cut = key.lastIndexOf('_');
  if (cut < 0) return key;
  const suffix = key.slice(cut + 1).toUpperCase();
  return TIMEFRAME_SET.has(suffix) ? key.slice(0, cut) : key;
};

/** Geometry/style identity used to drop accidental duplicates during migration. */
export const drawingGeometryKey = (drawing: Drawing): string => {
  const p1 = drawing.p1;
  const p2 = drawing.p2;
  return [
    drawing.type,
    p1?.time ?? '',
    p1?.price ?? '',
    p2?.time ?? '',
    p2?.price ?? '',
    drawing.text ?? '',
    drawing.entry ?? '',
    drawing.target ?? '',
    drawing.stop ?? '',
    drawing.color ?? '',
    drawing.strokeWidth ?? '',
    drawing.strokeStyle ?? '',
    drawing.fillVisible ?? '',
    drawing.extendLeft ?? '',
    drawing.extendRight ?? '',
  ].join('|');
};

/**
 * Makes every drawing visible on all timeframes of its symbol and removes exact
 * duplicates produced by the old per-timeframe storage. Returns `changed=false`
 * when the drawings already need no work (so callers can skip the backup).
 */
export const migrateDrawingsToSymbolScope = (
  drawings: Drawing[]
): { next: Drawing[]; changed: boolean } => {
  const seen = new Set<string>();
  const next: Drawing[] = [];
  let changed = false;

  for (const drawing of drawings) {
    // Already symbol-scoped drawings are the migration target: keep them as-is
    // so a partially migrated store never loses the newest copy.
    if (drawing.syncAllTimeframes === true) {
      next.push(drawing);
      continue;
    }
    const symbol = drawingSymbol(drawing.originKey);
    const identity = `${symbol}|${drawingGeometryKey(drawing)}`;
    if (seen.has(identity)) {
      changed = true;
      continue;
    }
    seen.add(identity);
    next.push({ ...drawing, syncAllTimeframes: true });
    changed = true;
  }

  return { next, changed };
};
