
import { createClient } from '@supabase/supabase-js';
import { Capacitor } from '@capacitor/core';

const supabaseUrl = (import.meta as any).env.VITE_SUPABASE_URL;
const supabaseAnonKey = (import.meta as any).env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing Supabase environment variables');
}

const isNative = (() => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
})();

async function preferences(): Promise<typeof import('@capacitor/preferences').Preferences | null> {
  if (!isNative) return null;
  try {
    const { Preferences } = await import('@capacitor/preferences');
    return Preferences;
  } catch {
    return null;
  }
}

/**
 * Native-safe auth storage for the Supabase session (and the PKCE code
 * verifier used by the Google browser-redirect flow). The WebView's
 * localStorage can be reclaimed by the OS, so every write is dual-written
 * to Capacitor Preferences (SharedPreferences/UserDefaults) and reads
 * fall back to Preferences when the localStorage mirror misses.
 */
const nativeAuthStorage = {
  getItem: async (key: string): Promise<string | null> => {
    try {
      if (typeof window !== 'undefined') {
        const mirror = window.localStorage.getItem(key);
        if (mirror !== null) return mirror;
      }
    } catch {
      /* mirror unreadable — fall through to Preferences */
    }
    const prefs = await preferences();
    if (!prefs) return null;
    try {
      const { value } = await prefs.get({ key });
      return value;
    } catch {
      return null;
    }
  },
  setItem: async (key: string, value: string): Promise<void> => {
    try {
      if (typeof window !== 'undefined') window.localStorage.setItem(key, value);
    } catch {
      /* quota/blocked — Preferences copy below still lands */
    }
    const prefs = await preferences();
    try {
      await prefs?.set({ key, value });
    } catch {
      /* ignore */
    }
  },
  removeItem: async (key: string): Promise<void> => {
    try {
      if (typeof window !== 'undefined') window.localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
    const prefs = await preferences();
    try {
      await prefs?.remove({ key });
    } catch {
      /* ignore */
    }
  },
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    // PKCE is required for the Google OAuth code-exchange flow
    // (supabase.auth.exchangeCodeForSession on the deep-link return).
    flowType: 'pkce',
    // Explicit session exchange in auth handlers avoids race conditions with supabase-js auto-detection.
    detectSessionInUrl: false,
    persistSession: true,
    autoRefreshToken: true,
    ...(isNative ? { storage: nativeAuthStorage } : {}),
  },
});

/** Current user's Supabase JWT, used to authenticate calls to the API proxies. */
export async function getSessionToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token || null;
}
