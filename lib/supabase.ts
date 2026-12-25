import { createClient } from '@supabase/supabase-js';
import { isNative } from './capacitor';

const supabaseUrl = (import.meta as any).env.VITE_SUPABASE_URL;
const supabaseAnonKey = (import.meta as any).env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing Supabase environment variables');
}

const REMEMBER_DEVICE_KEY = 'jfx_remember_device';

export function getRememberDevice(): boolean {
  try {
    return typeof localStorage === 'undefined'
      ? true
      : localStorage.getItem(REMEMBER_DEVICE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setRememberDevice(remember: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(REMEMBER_DEVICE_KEY, remember ? '1' : '0');
    }
  } catch {
    /* storage blocked */
  }
}

const authStorage = {
  getItem(key: string): string | null {
    try {
      if (typeof window === 'undefined') return null;
      return window.localStorage.getItem(key) ?? window.sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key: string, value: string): void {
    try {
      if (typeof window === 'undefined') return;
      if (isNative || getRememberDevice()) {
        window.localStorage.setItem(key, value);
        window.sessionStorage.removeItem(key);
      } else {
        window.sessionStorage.setItem(key, value);
        window.localStorage.removeItem(key);
      }
    } catch {
      /* storage blocked */
    }
  },
  removeItem(key: string): void {
    try {
      if (typeof window === 'undefined') return;
      window.localStorage.removeItem(key);
      window.sessionStorage.removeItem(key);
    } catch {
      /* storage blocked */
    }
  },
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: authStorage,
    detectSessionInUrl: false,
    persistSession: true,
    autoRefreshToken: true,
    flowType: 'pkce',
  },
});

/** Current user's Supabase JWT, used to authenticate calls to the API proxies. */
export async function getSessionToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token || null;
}
