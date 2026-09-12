import { Capacitor } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';
import { App as CapApp } from '@capacitor/app';

export const isNative = Capacitor.isNativePlatform();
export const isAndroid = Capacitor.getPlatform() === 'android';

/**
 * Base URL for the hosted JFX API (Vercel serverless routes).
 * On web the app is served from the same origin so relative paths work;
 * inside the native shell there is no local backend, so all /api/* calls
 * must go to the production deployment.
 */
export const apiBaseUrl: string = isNative
  ? ((import.meta as any)?.env?.VITE_API_BASE_URL || 'https://jfxjournal.site')
  : '';

/** Prefix a same-origin API path with the hosted base when running natively. */
export const apiUrl = (path: string): string => `${apiBaseUrl}${path}`;

/**
 * Open an OAuth/authorization URL. Natively this uses a Custom Tab so the
 * WebView (and its JS context) stays alive for the deep-link return;
 * on web it performs a normal navigation.
 */
export const openExternalUrl = async (url: string): Promise<void> => {
  if (isNative) {
    try {
      const { Browser } = await import('@capacitor/browser');
      await Browser.open({ url });
      return;
    } catch (e) {
      console.warn('Browser plugin unavailable, falling back to navigation', e);
    }
  }
  window.location.href = url;
};

let appUrlOpenRegistered = false;

export const initCapacitor = async () => {
  if (!isNative) return;
  // Native deep-link return for cTrader OAuth: site.jfxjournal.app://ctrader?code=... or jfxjournal://ctrader-callback?code=...
  // Guard to ensure the listener is only registered once even if initCapacitor is called multiple times.
  if (!appUrlOpenRegistered) {
    appUrlOpenRegistered = true;
    CapApp.addListener('appUrlOpen', async ({ url }) => {
      try {
        const u = new URL(url);
        const code = u.searchParams.get('code') || u.searchParams.get('code'.toLowerCase());
        if (code) {
          const { exchangeCode } = await import('../services/ctraderService');
          await exchangeCode(code);
        }
      } catch { /* ignore malformed deep links */ }
      try {
        const { Browser } = await import('@capacitor/browser');
        await Browser.close();
      } catch { /* Browser not open or unavailable */ }
    });
  }

  try {
    await StatusBar.setBackgroundColor({ color: '#000000' });
    await StatusBar.setStyle({ style: Style.Dark });
    // Don't overlay webview
    await StatusBar.setOverlaysWebView({ overlay: false });
  } catch (e) {
    console.warn('StatusBar init failed', e);
  }

  // Handle Android back button: close modals/drawers first, then back, then minimize
  CapApp.addListener('backButton', ({ canGoBack }) => {
    if (canGoBack) {
      window.history.back();
    } else {
      CapApp.minimizeApp();
    }
  });
};
