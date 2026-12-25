import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getCurrentUser = vi.fn(async (): Promise<unknown> => null);
const getProfile = vi.fn(async (_userId: string): Promise<unknown> => ({ data: null, error: null }));
let authListener: ((event: string, session: unknown) => void) | null = null;

vi.mock('../services/authService', () => ({
  authService: {
    signOut: async () => ({ error: null }),
    getCurrentUser: () => getCurrentUser(),
    getProfile: (userId: string) => getProfile(userId),
  },
}));

vi.mock('../services/dataService', () => ({
  dataService: { updateProfile: async () => undefined },
}));

vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: {
      onAuthStateChange: (cb: (event: string, session: unknown) => void) => {
        authListener = cb;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
    },
  },
}));

import { useAuth } from './useAuth';

const PROFILE_CACHE_KEY = 'jfx_profile_cache';

const onboardedRow = {
  name: 'Returning Trader',
  onboarded: true,
  plan: 'FREE',
};

const fireSignedIn = async () => {
  await act(async () => {
    authListener?.('SIGNED_IN', { user: { id: 'user-1', email: 'a@b.co' } });
  });
};

describe('useAuth login profile-loading gate (onboarding flash regression)', () => {
  beforeEach(() => {
    try {
      window.localStorage.clear();
    } catch {
      /* jsdom without storage */
    }
    getCurrentUser.mockReset();
    getCurrentUser.mockResolvedValue(null);
    getProfile.mockReset();
    authListener = null;
  });

  it('holds isProfileLoading between SIGNED_IN and profile landing', async () => {
    let resolveProfile: (v: unknown) => void = () => {};
    getProfile.mockReturnValue(
      new Promise((resolve) => {
        resolveProfile = resolve;
      })
    );
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(authListener).not.toBeNull());
    await waitFor(() => expect(result.current.isInitialLoading).toBe(false));

    await fireSignedIn();
    // Authenticated flips first (listener), profile still in flight: the App
    // gate must see isProfileLoading=true with userProfile=null here, instead
    // of falling through to onboarding.
    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.userProfile).toBeNull();
    expect(result.current.isProfileLoading).toBe(true);

    await act(async () => {
      resolveProfile({ data: onboardedRow, error: null });
    });
    await waitFor(() => expect(result.current.userProfile?.onboarded).toBe(true));
    expect(result.current.isProfileLoading).toBe(false);
  });

  it('falls back to the cached onboarded profile when the fetch comes back empty', async () => {
    window.localStorage.setItem(
      PROFILE_CACHE_KEY,
      JSON.stringify({ name: 'Cached Trader', onboarded: true })
    );
    getProfile.mockResolvedValue({ data: null, error: { message: 'network down' } });
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(authListener).not.toBeNull());

    await fireSignedIn();
    await waitFor(() => expect(result.current.isProfileLoading).toBe(false));
    expect(result.current.userProfile?.name).toBe('Cached Trader');
    expect(result.current.userProfile?.onboarded).toBe(true);
  });

  it('a stale load resolving after SIGNED_OUT does not resurrect the profile', async () => {
    let resolveProfile: (v: unknown) => void = () => {};
    getProfile.mockReturnValue(
      new Promise((resolve) => {
        resolveProfile = resolve;
      })
    );
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(authListener).not.toBeNull());

    await fireSignedIn();
    expect(result.current.isProfileLoading).toBe(true);

    await act(async () => {
      authListener?.('SIGNED_OUT', null);
    });
    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.isProfileLoading).toBe(false);

    await act(async () => {
      resolveProfile({ data: onboardedRow, error: null });
    });
    expect(result.current.userProfile).toBeNull();
    expect(result.current.isAuthenticated).toBe(false);
  });
});
