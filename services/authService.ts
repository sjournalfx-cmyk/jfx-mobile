import { supabase } from '../lib/supabase';
import { isNative } from '../lib/capacitor';
import { clearDisciplineLocalData } from '../lib/tradingLocks';

const normalizeEmail = (email: string) => email.trim().toLowerCase();

const withAuthTimeout = async <T>(promise: PromiseLike<T>, timeoutMs = 15000): Promise<T> => {
  let timer: any;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Connection timed out. Please check your internet connection and try again.'));
    }, timeoutMs);
  });
  try {
    return await Promise.race([Promise.resolve(promise), timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
};

export const authService = {
  async signUp(email: string, password: string, name: string) {
    const cleanEmail = normalizeEmail(email);
    return withAuthTimeout(
      (async () => {
        const { data, error } = await supabase.auth.signUp({
          email: cleanEmail,
          password,
          options: {
            data: {
              name,
            },
          },
        });
        return { data, error };
      })(),
      15000
    );
  },

  async signIn(email: string, password: string) {
    const cleanEmail = normalizeEmail(email);
    return withAuthTimeout(
      (async () => {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });
        return { data, error };
      })(),
      15000
    );
  },

  /**
   * Start Google OAuth. The caller passes redirectTo so web uses the
   * current origin and native passes its deep link. With
   * skipBrowserRedirect the raw URL is returned for Custom Tab open.
   */
  async signInWithGoogle(redirectTo: string, skipBrowserRedirect = false) {
    return withAuthTimeout(
      supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo,
          skipBrowserRedirect,
        },
      }),
      15000
    );
  },

  /**
   * Native Google sign-in via the system browser / Custom Tab (Google
   * blocks embedded WebViews). Uses the pre-allowlisted deep-link
   * redirect; the appUrlOpen listener in App.tsx completes the session.
   */
  async signInWithGoogleNative() {
    const { data, error } = await withAuthTimeout(
      supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: 'site.jfxjournal.app://auth-callback',
          skipBrowserRedirect: true,
        },
      }),
      15000
    );
    if (error || !data?.url) {
      return { data, error: error || new Error('Could not start Google sign-in.') };
    }
    try {
      const { openExternalUrl } = await import('../lib/capacitor');
      await openExternalUrl(data.url);
      return { data, error: null };
    } catch (e: any) {
      return { data, error: e instanceof Error ? e : new Error('Could not open the browser.') };
    }
  },

  async verifyOtp(email: string, token: string, type: 'signup' | 'email' | 'recovery' = 'signup') {
    const cleanEmail = normalizeEmail(email);
    const cleanToken = token.replace(/\D/g, '');
    return withAuthTimeout(
      (async () => {
        const { data, error } = await supabase.auth.verifyOtp({
          email: cleanEmail,
          token: cleanToken,
          type,
        });
        return { data, error };
      })(),
      15000
    );
  },

  async resendOtp(email: string, type: 'signup' = 'signup') {
    const cleanEmail = normalizeEmail(email);
    return withAuthTimeout(
      (async () => {
        const { data, error } = await supabase.auth.resend({
          type,
          email: cleanEmail,
        });
        return { data, error };
      })(),
      15000
    );
  },

  async resetPassword(email: string) {
    const cleanEmail = normalizeEmail(email);
    const redirectTo = isNative
      ? 'site.jfxjournal.app://auth-callback?type=recovery'
      : `${window.location.origin}/auth/callback?type=recovery`;
    return withAuthTimeout(
      (async () => {
        const { data, error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
          redirectTo,
        });
        return { data, error };
      })(),
      15000
    );
  },

  async updatePassword(newPassword: string) {
    return withAuthTimeout(
      (async () => {
        const { data, error } = await supabase.auth.updateUser({
          password: newPassword,
        });
        return { data, error };
      })(),
      15000
    );
  },

  async signOut() {
    const { error } = await supabase.auth.signOut();
    // Discipline caches are not user-scoped — clear them so the next account
    // on this browser cannot inherit or re-publish the previous user's rules.
    try { clearDisciplineLocalData(); } catch { /* storage blocked */ }
    return { error };
  },

  async getCurrentUser() {
    try {
      const result: any = await withAuthTimeout(supabase.auth.getUser(), 8000);
      return result.data?.user || null;
    } catch (e) {
      console.warn('getCurrentUser timed out or failed:', e);
      return null;
    }
  },

  async getProfile(userId: string) {
    try {
      const result: any = await withAuthTimeout(
        supabase
          .from('profiles')
          .select('*')
          .eq('id', userId)
          .single() as unknown as Promise<{ data: any; error: any }>,
        10000
      );
      return { data: result.data, error: result.error };
    } catch (e: any) {
      console.warn('getProfile timed out or failed:', e);
      return { data: null, error: e };
    }
  }
};
