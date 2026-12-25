
import { useState, useEffect, useRef } from 'react';
import { UserProfile } from '../types';
import { authService } from '../services/authService';
import { dataService } from '../services/dataService';
import { supabase } from '../lib/supabase';
import { normalizeThemePreference } from '../lib/theme';
import { normalizePlan } from '../lib/constants';
import { setDefaultTimezone, getDefaultTimezone } from '../lib/timeUtils';
import { clearDisciplineLocalData } from '../lib/tradingLocks';

const AUTH_BOOT_TIMEOUT_MS = 8000;
const PROFILE_CACHE_KEY = 'jfx_profile_cache';

// Last-known onboarded profile for this device. Used to seed/bail the app
// when the Supabase profile fetch fails or the 8s bootstrap window closes
// (offline launch / slow network) — otherwise the onboarding gate
// (`!userProfile?.onboarded`) would resurrect onboarding for users who
// already finished it and make them redo setup.
const readCachedProfile = (): UserProfile | null => {
  try {
    const raw = localStorage.getItem(PROFILE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.onboarded ? parsed as UserProfile : null;
  } catch {
    return null;
  }
};

const cacheProfile = (profile: UserProfile): void => {
  try {
    localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(profile));
  } catch {
    /* storage blocked — fallback simply won't be available */
  }
};

const clearCachedProfile = (): void => {
  try {
    localStorage.removeItem(PROFILE_CACHE_KEY);
  } catch {
    /* storage blocked */
  }
};

const withTimeout = <T,>(promise: Promise<T>, label: string, timeoutMs = AUTH_BOOT_TIMEOUT_MS): Promise<T> => {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
};

export const useAuth = () => {
  const [userId, setUserId] = useState<string | null>(null);
  // Seeded from the device profile cache synchronously: an onboarded user
  // never sees onboarding again during a slow/failed bootstrap — the
  // fetched profile overwrites the cache-backed value as soon as it lands.
  const [userProfile, setUserProfile] = useState<UserProfile | null>(() => readCachedProfile());
  const [userEmail, setUserEmail] = useState<string>('');
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  // True while a profile fetch is in flight. The auth listener marks the
  // user authenticated before the profile lands; without this gate the
  // onboarding screen flashes on login (profile is null, cache was cleared
  // at logout). Sequenced so concurrent loads (listener + onLogin) don't
  // clear the flag early.
  const [isProfileLoading, setIsProfileLoading] = useState(false);
  const profileLoadSeq = useRef(0);

  const loadUserData = async (userId: string) => {
    const seq = ++profileLoadSeq.current;
    const isCurrent = () => seq === profileLoadSeq.current;
    setIsProfileLoading(true);
    try {
      const { data: profile } = await authService.getProfile(userId);
      let mappedProfile: UserProfile | null = null;
      if (profile) {
        const supabaseUrl = (import.meta as any).env.VITE_SUPABASE_URL;
        let avatarUrl = profile.avatar_url;
        if (avatarUrl && !avatarUrl.startsWith('http')) {
          avatarUrl = `${supabaseUrl}/storage/v1/object/public/avatars/${avatarUrl}`;
        }

        mappedProfile = {
          name: profile.name || '',
          country: profile.country || '',
          accountName: profile.account_name || 'Primary Account',
          initialBalance: profile.initial_balance || 0,
          currency: profile.currency || 'USD',
          currencySymbol: profile.currency_symbol || '$',
          syncMethod: profile.sync_method || 'Manual',
          experienceLevel: profile.experience_level || 'Beginner',
          tradingStyle: profile.trading_style || 'Day Trader',
          onboarded: profile.onboarded || false,
          plan: normalizePlan(profile.plan),
          syncKey: profile.sync_key,
          eaConnected: profile.ea_connected || false,
          autoJournal: profile.auto_journal || false,
          avatarUrl: avatarUrl,
          themePreference: normalizeThemePreference(profile.theme_preference),
          chartConfig: profile.chart_config || null,
          keepChartsAlive: profile.keep_charts_alive ?? true,
          timezone: profile.timezone || undefined,
        };

        const userTz = mappedProfile.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (userTz !== getDefaultTimezone()) {
          setDefaultTimezone(userTz);
        }
        if (!mappedProfile.timezone) {
          mappedProfile.timezone = userTz;
        }

        // Guard stale loads (sign-out / account switch / newer load started):
        // only the latest load may publish profile state.
        if (isCurrent()) {
          setUserProfile(mappedProfile);
          cacheProfile(mappedProfile);
        }
      } else {
        // No profile row / fetch came back empty (timeout, offline): fall
        // back to the last-known onboarded profile for this device instead
        // of dropping to onboarding. Genuine new users have no cache entry,
        // so they still land on onboarding once loading settles.
        const cached = readCachedProfile();
        if (cached && isCurrent()) setUserProfile(cached);
        return cached;
      }
      return mappedProfile;
    } catch (error) {
      console.error("Error loading user data:", error);
      // Profile fetch failed mid-session (offline / Supabase hiccup): keep
      // the app running on the last known onboarded profile instead of
      // dropping state and re-entering onboarding.
      const cached = readCachedProfile();
      if (cached && isCurrent()) setUserProfile(cached);
      return cached;
    } finally {
      if (isCurrent()) setIsProfileLoading(false);
    }
  };

  const isInitializing = useRef(false);

  const initApp = async () => {
    if (isInitializing.current) return;
    isInitializing.current = true;
    try {
      const user = await withTimeout(authService.getCurrentUser(), 'Auth bootstrap');
      if (user) {
        setUserId(user.id);
        setIsAuthenticated(true);
        setUserEmail(user.email || '');
        await withTimeout(loadUserData(user.id), 'Profile bootstrap');
      }
    } catch (error) {
      console.error("Failed to initialize app:", error);
    } finally {
      setIsInitialLoading(false);
      isInitializing.current = false;
    }
  };

  useEffect(() => {
    initApp();

    let lastUserId: string | null = null;
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (session?.user && (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED')) {
        // Account switch without an intervening sign-out (expired session ->
        // different user): wipe the previous user's discipline caches first.
        if (lastUserId && lastUserId !== session.user.id) {
          try { clearDisciplineLocalData(); } catch { /* storage blocked */ }
        }
        lastUserId = session.user.id;
        setUserId(session.user.id);
        setUserEmail(session.user.email || '');
        setIsAuthenticated(true);
        void loadUserData(session.user.id);
      } else if (event === 'SIGNED_OUT') {
        lastUserId = null;
        profileLoadSeq.current += 1;
        setIsProfileLoading(false);
        try { clearDisciplineLocalData(); } catch { /* storage blocked */ }
        setIsAuthenticated(false);
        setUserProfile(null);
        setUserId(null);
        setUserEmail('');
        clearCachedProfile();
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  const handleLogout = async () => {
    // Disconnect the broker first (while the session JWT is still valid) so
    // a trading session cannot silently survive app sign-out via the
    // httpOnly refresh cookie / server token row. Best-effort: sign-out
    // itself must never fail because of this.
    try {
      const m = await import('../services/ctraderService');
      await m.logout();
    } catch {
      /* broker already disconnected / offline */
    }
    await authService.signOut();
    setIsAuthenticated(false);
    setUserProfile(null);
    setUserId(null);
    setUserEmail('');
    clearCachedProfile();
  };

  const handleOnboardingComplete = async (profile: UserProfile) => {
    const normalizedProfile = { ...profile, plan: normalizePlan(profile.plan) };
    setUserProfile(normalizedProfile);
    // Persist locally immediately: even if the DB write below fails, a
    // relaunch must not force the user through onboarding again.
    cacheProfile(normalizedProfile);
    setUserProfile(normalizedProfile);
    try {
      const { timezone: _timezone, ...profileWithoutTimezone } = normalizedProfile;
      await dataService.updateProfile(profileWithoutTimezone);
    } catch (error) {
      console.error("Error saving profile:", error);
      throw error;
    }
  };
  
  const handleUpdateProfile = async (profile: UserProfile) => {
    try {
      const normalizedProfile = { ...profile, plan: normalizePlan(profile.plan) };
      const { timezone: _timezone, ...profileWithoutTimezone } = normalizedProfile;
      await dataService.updateProfile(profileWithoutTimezone);
      setUserProfile(normalizedProfile);
    } catch (error) {
      console.error("Error updating profile:", error);
      throw error;
    }
  };

  return {
    userId,
    userProfile,
    userEmail,
    isAuthenticated,
    isInitialLoading,
    isProfileLoading,
    handleLogout,
    handleOnboardingComplete,
    handleUpdateProfile,
    loadUserData,
    setIsAuthenticated,
    setIsInitialLoading,
    setUserId,
    setUserEmail,
    setUserProfile
  };
};
