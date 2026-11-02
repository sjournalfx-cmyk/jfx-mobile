import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/capacitor', () => ({
  apiBaseUrl: 'https://api.jfxjournal.site',
  apiUrl: (path: string) => `https://api.jfxjournal.site${path}`,
  isNative: true,
}));

vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { access_token: 'jwt' } } })),
    },
  },
}));

describe('mobile cTrader OAuth state', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
    vi.stubEnv('VITE_CTRADER_CLIENT_ID', 'test-client');
  });

  it('uses native state that is stored for verification', async () => {
    const service = await import('../services/ctraderService');
    const url = new URL(service.getAuthorizeUrl());
    const state = url.searchParams.get('state');

    expect(state).toBe('jfx-native');
    expect(localStorage.getItem('jfx_ctrader_oauth_state')).toBe('jfx-native');
  });

  it('rejects a native callback with missing or mismatched state', async () => {
    const service = await import('../services/ctraderService');
    localStorage.setItem('jfx_ctrader_oauth_state', 'jfx-native');

    await expect(service.exchangeCode('code', null)).resolves.toMatchObject({ ok: false });
    await expect(service.exchangeCode('code', 'invalid-state')).resolves.toMatchObject({ ok: false });
    expect(localStorage.getItem('jfx_ctrader_oauth_state')).toBe('jfx-native');
  });
});

describe('cTrader callback native routing', () => {
  it('deep-links native states back to the installed app', async () => {
    let location = '';
    const res = {
      setHeader: (name: string, value: string) => { if (name === 'Location') location = value; },
      status: () => res,
      end: vi.fn(),
    };
    const { default: handler } = await import('../api/ctrader/callback');
    handler({ query: { code: 'abc', state: 'jfx-native' } } as any, res as any);
    expect(location).toContain('site.jfxjournal.app://ctrader?');
    expect(location).toContain('code=abc');
    expect(location).toContain('state=jfx-native');

    location = '';
    handler({ query: { code: 'abc', state: 'jfx-native:random-uuid' } } as any, res as any);
    expect(location).toContain('site.jfxjournal.app://ctrader?');

    location = '';
    handler({ query: { code: 'abc', state: 'web-random-state' } } as any, res as any);
    expect(location).toBe('/?code=abc&state=web-random-state');
  });
});
