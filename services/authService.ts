import { supabase } from '../lib/supabase';

const withAuthTimeout = async <T>(promise: Promise<T>, timeoutMs = 15000): Promise<T> => {
  let timer: any;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Connection timed out. Please check your internet connection and try again.'));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
};

export const authService = {
  async signUp(email: string, password: string, name: string) {
    return withAuthTimeout(
      (async () => {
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
      })(),
      15000
    );
  },

  async signIn(email: string, password: string) {
    return withAuthTimeout(
      (async () => {
        const { data, error } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        return { data, error };
      })(),
      15000
    );
  },

  async signOut() {
    const { error } = await supabase.auth.signOut();
    return { error };
  },

  async getCurrentUser() {
    try {
      const result = await withAuthTimeout(supabase.auth.getUser(), 8000);
      return result.data?.user || null;
    } catch (e) {
      console.warn('getCurrentUser timed out or failed:', e);
      return null;
    }
  },

  async getProfile(userId: string) {
    try {
      const result = await withAuthTimeout(
        supabase
          .from('profiles')
          .select('*')
          .eq('id', userId)
          .single(),
        10000
      );
      return { data: result.data, error: result.error };
    } catch (e: any) {
      console.warn('getProfile timed out or failed:', e);
      return { data: null, error: e };
    }
  }
};
