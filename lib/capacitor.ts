import { Capacitor } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';
import { App as CapApp } from '@capacitor/app';

export const isNative = Capacitor.isNativePlatform();
export const isAndroid = Capacitor.getPlatform() === 'android';

const getAndroidMajorVersion = (): number => {
  const match = /Android\s+(\d+)/i.exec(navigator.userAgent);
  return match ? Number(match[1]) : 0;
};

const getChromiumMajorVersion = (): number => {
  const match = /Chrome\/(\d+)/i.exec(navigator.userAgent);
  return match ? Number(match[1]) : 0;
};

/**
 * Base URL for the hosted JFX API (Vercel serverless routes).
 * On web the app is served from the same origin so relative paths work;
 * inside the native shell there is no local backend, so all /api/* calls
 * must go to the production deployment.
 */
export const apiBaseUrl: string = isNative
  ? ((import.meta as any)?.env?.VITE_API_BASE_URL || 'https://jfx8.vercel.app')
  : '';

/** Prefix a same-origin API path with the hosted base when running natively. */
export const apiUrl = (path: string): string => `${apiBaseUrl}${path}`;

/**
 * Push the real status-bar height into the CSS custom property the app's
 * safe-area utilities consume (`var(--safe-area-inset-top, env(...))`).
 * Android WebView only reports env() insets with viewport-fit=cover on newer
 * Chromium, so we read the authoritative value from the StatusBar plugin
 * (height is density-corrected, i.e. CSS px) and only when overlay mode is
 * actually active — otherwise the native layout already reserves the space.
 */
const syncStatusBarInset = async (): Promise<void> => {
  if (!isNative || !isAndroid) return;
  try {
    const info = await StatusBar.getInfo();
    if (info.overlays && info.height > 0) {
      document.documentElement.style.setProperty('--safe-area-inset-top', `${info.height}px`);
    } else {
      document.documentElement.style.removeProperty('--safe-area-inset-top');
    }
  } catch (e) {
    console.warn('StatusBar inset sync failed', e);
  }
};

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

export const initCapacitor = async () => {
  if (!isNative) return;

  try {
    await StatusBar.setBackgroundColor({ color: '#000000' });
    await StatusBar.setStyle({ style: Style.Dark });
    if (isAndroid) {
      // Let the web layer own the top inset when the OS/WebView supports it.
      // Old WebViews on Android < 15 keep the legacy non-overlay layout, where
      // the native side already pushes the WebView below the status bar.
      const usesCssInsets = getAndroidMajorVersion() >= 15 || getChromiumMajorVersion() >= 140;
      await StatusBar.setOverlaysWebView({ overlay: usesCssInsets });
      if (usesCssInsets) {
        await syncStatusBarInset();
        window.addEventListener('resize', syncStatusBarInset);
      }
    }
  } catch (e) {
    console.warn('StatusBar init failed', e);
  }

  // Initialize notification channel for native alerts
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    await LocalNotifications.createChannel({
      id: 'default',
      name: 'Default',
      description: 'App notifications',
      importance: 4,
      visibility: 1,
      vibration: true,
    }).catch(() => {});
  } catch (e) {
    console.warn('LocalNotifications channel setup skipped', e);
  }

  // Handle Android back button: let React SPA close modals/drawers or navigate
  // back first; only fall back to History API / minimize when unhandled.
  CapApp.addListener('backButton', ({ canGoBack }) => {
    const evt = new CustomEvent('jfx:back-button', { cancelable: true });
    const notHandled = window.dispatchEvent(evt);
    if (!notHandled) return;
    if (canGoBack && window.history.length > 1) {
      window.history.back();
    } else {
      CapApp.minimizeApp();
    }
  });
};

let _nativeNotifId = 1;

/**
 * Fire an Android/iOS system notification via @capacitor/local-notifications.
 * Lazily imports the plugin so the web bundle stays clean.
 * Permission is requested automatically by schedule() on v8.3+.
 */
export const showNativeNotification = async (title: string, body?: string): Promise<void> => {
  if (!isNative) return;
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    const id = _nativeNotifId++;
    if (_nativeNotifId > 2_000_000_000) _nativeNotifId = 1;
    await LocalNotifications.schedule({
      notifications: [{
        id,
        title,
        body: body || '',
        channelId: 'default',
        schedule: { at: new Date(Date.now() + 200) },
        autoCancel: true,
      }],
    });
  } catch (err) {
    console.warn('Native notification failed, falling back silently', err);
  }
};
