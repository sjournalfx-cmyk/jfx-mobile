import { useCallback, useEffect, useRef, useState } from 'react';
import type { Candle } from '../types';
import { applyTick, LIVE_TF_SECONDS, MAX_HISTORY_BARS, mergeHistory } from '../lib/liveCandles';

export interface LiveCandlesState {
  bars: Candle[];
  isLoading: boolean;
  error: string | null;
  /** Local ms of the last applied spot tick (0 = none yet). */
  lastTickAt: number;
  /** True when no tick arrived within the freshness window. */
  isStale: boolean;
  reload: () => void;
  loadOlderBars: () => Promise<number>;
  isLoadingOlder: boolean;
}

const HISTORY_COUNT = 2000;
const OLDER_CHUNK = 1000;
const FLUSH_MS = 250;
const TOPUP_INTERVAL_MS = 30_000;

/** No tick for longer than this (per timeframe) counts as stale/delayed. */
const staleAfterMs = (timeframe: string): number => {
  const tfSec = LIVE_TF_SECONDS[String(timeframe || 'H1').toUpperCase()] || 3600;
  return Math.min(Math.max(tfSec, 30) * 2 * 1000, 5 * 60 * 1000);
};

/**
 * Live candles for one symbol: trendbar history over the connected browser
 * WS + a spot-driven live tail (mid price, bucketed on local arrival time —
 * the broker sends no tick timestamps). Throttled emissions (~4fps) keep
 * the canvas smooth on sub-second majors.
 */
export const useLiveCandles = (
  ctidAccountId: string | number | null | undefined,
  isDemo: boolean,
  symbolId: number | null,
  symbolName: string,
  digits: number,
  timeframe: string
): LiveCandlesState => {
  const numericAccountId =
    ctidAccountId === null || ctidAccountId === undefined || ctidAccountId === ''
      ? null
      : Number(ctidAccountId);
  const validAccountId =
    numericAccountId !== null && Number.isFinite(numericAccountId) && numericAccountId > 0
      ? numericAccountId
      : null;
  const validSymbolId =
    symbolId !== null && Number.isFinite(Number(symbolId)) ? Number(symbolId) : null;

  const [bars, setBars] = useState<Candle[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastTickAt, setLastTickAt] = useState(0);
  const [staleTick, setStaleTick] = useState(0);

  const barsRef = useRef<Candle[]>([]);
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadSeq = useRef(0);
  const historyLoadedAtRef = useRef(0);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const loadingOlderRef = useRef(false);
  const hasMoreOlderRef = useRef(true);
  const subKey = `${validAccountId ?? ''}|${isDemo ? 'd' : 'l'}|${validSymbolId ?? ''}|${timeframe}`;

  const flush = useCallback(() => {
    flushTimer.current = null;
    setBars(barsRef.current);
    setLastTickAt(Date.now());
  }, []);

  const scheduleFlush = useCallback(() => {
    if (flushTimer.current !== null) return;
    flushTimer.current = setTimeout(flush, FLUSH_MS);
  }, [flush]);

  const loadHistory = useCallback(async () => {
    const seq = ++loadSeq.current;
    if (validAccountId === null || validSymbolId === null) {
      barsRef.current = [];
      setBars([]);
      setError('No cTrader account selected.');
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    setError(null);
    historyLoadedAtRef.current = 0;
    hasMoreOlderRef.current = true;
    try {
      const svc = await import('../services/ctraderService');
      if (loadSeq.current !== seq) return;
      const data = await svc.fetchCtraderCandles(
        validAccountId, symbolName, timeframe, HISTORY_COUNT, isDemo, 3, undefined, undefined, validSymbolId ?? undefined
      );
      if (loadSeq.current !== seq) return;
      const clean = Array.isArray(data) ? data : [];
      barsRef.current = clean.slice(-MAX_HISTORY_BARS);
      setBars(barsRef.current);
      historyLoadedAtRef.current = Date.now();
      if (clean.length === 0) setError('No candles returned for this symbol.');
    } catch (e: any) {
      if (loadSeq.current !== seq) return;
      barsRef.current = [];
      setBars([]);
      setError(e?.message || 'Failed to load chart.');
    } finally {
      if (loadSeq.current === seq) setIsLoading(false);
    }
  }, [validAccountId, validSymbolId, symbolName, timeframe, isDemo]);

  // History (re)load on account/symbol/timeframe/env change.
  useEffect(() => {
    setLastTickAt(0);
    void loadHistory();
  }, [loadHistory]);

  const loadOlderBars = useCallback(async (): Promise<number> => {
    if (validAccountId === null || validSymbolId === null) return 0;
    if (loadingOlderRef.current || !hasMoreOlderRef.current) return 0;
    const oldest = barsRef.current[0];
    if (!oldest) return 0;
    const seq = loadSeq.current;
    loadingOlderRef.current = true;
    setIsLoadingOlder(true);
    try {
      const svc = await import('../services/ctraderService');
      if (loadSeq.current !== seq) return 0;
      const older = await svc.fetchCtraderCandles(
        validAccountId, symbolName, timeframe, OLDER_CHUNK, isDemo, 1,
        undefined, Number(oldest.time) * 1000, validSymbolId ?? undefined
      );
      if (loadSeq.current !== seq) return 0;
      const clean = (Array.isArray(older) ? older : []).filter(
        (b) => Number.isFinite(Number(b?.time)) && Number(b.time) < Number(oldest.time)
      );
      if (clean.length === 0) {
        hasMoreOlderRef.current = false;
        return 0;
      }
      const prevLen = barsRef.current.length;
      barsRef.current = mergeHistory(barsRef.current, clean, MAX_HISTORY_BARS);
      setBars(barsRef.current);
      return barsRef.current.length - prevLen;
    } catch {
      return 0;
    } finally {
      if (loadSeq.current === seq) {
        loadingOlderRef.current = false;
        setIsLoadingOlder(false);
      }
    }
  }, [validAccountId, validSymbolId, symbolName, timeframe, isDemo]);

  // Spot tail: hold a bus feed, fold ticks, throttled flush. The bus is
  // reference-counted — Quotes unmounting (chart replaces it) no longer
  // kills this feed via a competing UNSUBSCRIBE.
  useEffect(() => {
    if (validAccountId === null || validSymbolId === null) return;
    let alive = true;
    const releases: Array<() => void> = [];
    const sid = validSymbolId;

    void (async () => {
      try {
        const { acquireSpot } = await import('../lib/spotBus');
        if (!alive) return;
        const handle = await acquireSpot(validAccountId, isDemo, sid, (tick) => {
          if (!alive) return;
          const next = applyTick(
            barsRef.current,
            { bid: tick.bid, ask: tick.ask },
            Date.now(),
            timeframe,
            digits,
            MAX_HISTORY_BARS
          );
          if (next !== barsRef.current) {
            barsRef.current = next;
            scheduleFlush();
          }
        });
        if (!alive) handle.release();
        else releases.push(handle.release);
      } catch {
        /* offline: history stays, stale badge shows */
      }
    })();

    return () => {
      alive = false;
      if (flushTimer.current !== null) {
        clearTimeout(flushTimer.current);
        flushTimer.current = null;
      }
      releases.splice(0).forEach((release) => release());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subKey]);

  // Gap top-up: when ticks are sparse the newest bar goes stale — refetch
  // the tail and merge (dedupe by time). Also drives the stale indicator.
  useEffect(() => {
    if (validAccountId === null) return;
    const timer = setInterval(() => {
      setStaleTick(Date.now());
      const last = barsRef.current[barsRef.current.length - 1];
      if (!last) return;
      const tfSec = LIVE_TF_SECONDS[String(timeframe || 'H1').toUpperCase()] || 3600;
      if (Date.now() / 1000 - Number(last.time) <= tfSec) return;
      void (async () => {
        const seq = loadSeq.current;
        try {
          const svc = await import('../services/ctraderService');
          if (loadSeq.current !== seq) return;
          const tail = await svc.fetchCtraderCandles(
            validAccountId, symbolName, timeframe, HISTORY_COUNT, isDemo,
            1, Number(last.time) * 1000, undefined, validSymbolId ?? undefined
          );
          if (loadSeq.current !== seq) return;
          if (Array.isArray(tail) && tail.length > 0) {
            barsRef.current = mergeHistory(barsRef.current, tail, MAX_HISTORY_BARS);
            setBars(barsRef.current);
          }
        } catch {
          /* keep existing bars; retry next interval */
        }
      })();
    }, TOPUP_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [validAccountId, validSymbolId, symbolName, timeframe, isDemo]);

  // Re-evaluate staleness on a slow cadence so the badge flips without ticks.
  useEffect(() => {
    const timer = setInterval(() => setStaleTick(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);

  void staleTick;
  // Flip stale once either the last tick or the initial history load ages
  // past the timeframe freshness window (catches silent dead streams too).
  const freshnessAnchor = Math.max(lastTickAt, historyLoadedAtRef.current);
  const isStale = freshnessAnchor !== 0 && Date.now() - freshnessAnchor > staleAfterMs(timeframe);

  return { bars, isLoading, error, lastTickAt, isStale, reload: loadHistory, loadOlderBars, isLoadingOlder };
};
