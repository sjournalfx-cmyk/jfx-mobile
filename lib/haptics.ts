/**
 * Haptics — tiny vibration helpers for Material You feel.
 * No-ops on desktop / unsupported devices.
 */
export const haptic = {
  light: () => { try { navigator.vibrate?.(10); } catch {} },
  medium: () => { try { navigator.vibrate?.(20); } catch {} },
  heavy: () => { try { navigator.vibrate?.([30, 20, 30]); } catch {} },
  selection: () => { try { navigator.vibrate?.(8); } catch {} },
  success: () => { try { navigator.vibrate?.([10, 30, 10]); } catch {} },
  error: () => { try { navigator.vibrate?.([30, 15, 30]); } catch {} },
  impact: (style?: 'light' | 'medium' | 'heavy') => {
    try {
      if (style === 'heavy') navigator.vibrate?.([30, 20, 30]);
      else if (style === 'light') navigator.vibrate?.(10);
      else navigator.vibrate?.(20);
    } catch {}
  },
  notification: (type?: 'success' | 'warning' | 'error') => {
    try {
      if (type === 'error') navigator.vibrate?.([30, 15, 30]);
      else if (type === 'warning') navigator.vibrate?.([20, 20, 20]);
      else navigator.vibrate?.([10, 30, 10]);
    } catch {}
  },
};
export const hapticLight = haptic.light;
export const hapticMedium = haptic.medium;
export const hapticSuccess = haptic.success;
