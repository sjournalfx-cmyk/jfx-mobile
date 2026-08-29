import { Capacitor } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';
import { App as CapApp } from '@capacitor/app';

export const isNative = Capacitor.isNativePlatform();
export const isAndroid = Capacitor.getPlatform() === 'android';

export const initCapacitor = async () => {
  if (!isNative) return;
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
