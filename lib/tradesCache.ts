import { Capacitor } from '@capacitor/core';
import type { Trade } from '../types';

const keyFor = (userId: string) => `jfx_trades_cache_${userId}`;
const FILE_DIR_KEY = 'jfx_trades_cache_dir';

/**
 * Last-good trades cache so a cold start with no network (or a slow auth /
 * Supabase handshake) renders the journal instantly instead of an empty
 * list that later "wipes" into demo mode.
 *
 * - Web: localStorage (compact rows, screenshots stripped).
 * - Native: Capacitor Filesystem (no 5MB WebView quota cliff) with
 *   localStorage as a best-effort mirror.
 * - Rows are compacted: data-URL media is dropped (it can be 100KB+ per
 *   trade and is re-fetched from Supabase on revalidate). http(s) media URLs
 *   are kept.
 */

const isNative = (() => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
})();

const isHttpUrl = (v: unknown): v is string =>
  typeof v === 'string' && /^https?:\/\//i.test(v);

const compactTrade = (t: Trade): Trade => {
  const c: Trade = { ...t };
  // Drop inline base64 payloads — the two biggest quota killers. Remote URLs stay.
  if (c.beforeScreenshot && !isHttpUrl(c.beforeScreenshot)) c.beforeScreenshot = undefined;
  if (c.afterScreenshot && !isHttpUrl(c.afterScreenshot)) c.afterScreenshot = undefined;
  if (c.voiceNote && !isHttpUrl(c.voiceNote)) c.voiceNote = undefined;
  // Chart candles are huge and reloadable per-trade on demand.
  if (c.chartCandles && c.chartCandles.length > 0) c.chartCandles = undefined;
  return c;
};

async function fsHandles(): Promise<{
  Filesystem: typeof import('@capacitor/filesystem').Filesystem;
  Directory: typeof import('@capacitor/filesystem').Directory;
} | null> {
  if (!isNative) return null;
  try {
    const mod = await import('@capacitor/filesystem');
    return { Filesystem: mod.Filesystem, Directory: mod.Directory };
  } catch {
    return null;
  }
}

const cacheFileName = (userId: string) => `trades-cache-${userId}.json`;

export const readTradesCache = async (userId: string): Promise<Trade[] | null> => {
  // 1. Native file (durable).
  try {
    const h = await fsHandles();
    if (h) {
      const { data } = await h.Filesystem.readFile({
        path: cacheFileName(userId),
        directory: h.Directory.Data,
      });
      const text = typeof data === 'string' ? data : '';
      if (text) {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) return parsed as Trade[];
      }
    }
  } catch {
    /* fall through to mirror */
  }
  // 2. Sync mirror (web + native best-effort).
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(keyFor(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Trade[]) : null;
  } catch {
    return null;
  }
};

let lastWriteAt = 0;

/** Persist last-good rows. Throttled to at most one write per 5s. */
export const writeTradesCache = (userId: string, trades: Trade[]): void => {
  if (!userId || trades.length === 0) return;
  const now = Date.now();
  if (now - lastWriteAt < 5000) return;
  lastWriteAt = now;
  try {
    const compact = trades.slice(0, 2000).map(compactTrade);
    const text = JSON.stringify(compact);
    // Sync mirror always (also feeds synchronous first paint on web).
    try {
      if (typeof window !== 'undefined') window.localStorage.setItem(keyFor(userId), text);
    } catch {
      /* quota — native file below still lands */
    }
    void (async () => {
      try {
        const h = await fsHandles();
        if (!h) return;
        await h.Filesystem.writeFile({
          path: cacheFileName(userId),
          data: text,
          directory: h.Directory.Data,
          recursive: true,
        });
        try {
          window.localStorage.setItem(FILE_DIR_KEY, '1');
        } catch {
          /* ignore */
        }
      } catch {
        /* non-fatal */
      }
    })();
  } catch {
    /* non-fatal */
  }
};

export const clearTradesCache = (userId: string): void => {
  try {
    if (typeof window !== 'undefined') window.localStorage.removeItem(keyFor(userId));
  } catch {
    /* ignore */
  }
  void (async () => {
    try {
      const h = await fsHandles();
      if (!h) return;
      await h.Filesystem.deleteFile({
        path: cacheFileName(userId),
        directory: h.Directory.Data,
      }).catch(() => {});
    } catch {
      /* ignore */
    }
  })();
};
