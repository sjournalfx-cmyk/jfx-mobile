import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'site.jfxjournal.app',
  appName: 'JFX Journal',
  webDir: 'dist',
  server: {
    androidScheme: 'https'
  },
  plugins: {
    Camera: {},
    Preferences: {}
  }
};

export default config;
