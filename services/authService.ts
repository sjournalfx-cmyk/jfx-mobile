
import { supabase } from '../lib/supabase';

export const authService = {
  async signUp(email: string, password: string, name: string) {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: {
          name,
        },
      },
    });
    return { data, error };
  },

  async signIn(email: string, password: string) {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    return { data, error };
  },

  /**
   * Start Google OAuth. The caller passes redirectTo so web uses the
   * current origin and native passes its deep link. With
   * skipBrowserRedirect the raw URL is returned for Custom Tab open.
   */
  async signInWithGoogle(redirectTo: string, skipBrowserRedirect = false) {
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo,
        skipBrowserRedirect,
      },
    });
    return { data, error };
  },

  /**
   * Native Google sign-in via the system browser / Custom Tab (Google
   * blocks embedded WebViews). Uses the pre-allowlisted deep-link
   * redirect; the appUrlOpen listener in App.tsx completes the session.
   */
  async signInWithGoogleNative() {
    const redirectBase = (import.meta as any)?.env?.VITE_API_BASE_URL || 'https://www.jfxjournal.site';
    const redirectTo = `${redirectBase}/auth/callback?native=1`;
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo,
        skipBrowserRedirect: true,
      },
    });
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

  async signOut() {
    const { error } = await supabase.auth.signOut();
    return { error };
  },

  async getCurrentUser() {
    const { data: { user } } = await supabase.auth.getUser();
    return user;
  },

  async getProfile(userId: string) {
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .single();
    return { data, error };
  }
};
