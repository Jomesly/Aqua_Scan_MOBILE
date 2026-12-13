import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.aquascan.mobile',
  appName: 'Aqua Scan',
  webDir: 'dist',
  server: { androidScheme: 'http' },
  plugins: {
    // Self-hosted, manual-only OTA updates (see src/lib/appUpdater.js and docs/RELEASING.md).
    // Every Capgo cloud endpoint is blanked so the plugin never contacts Capgo servers.
    CapacitorUpdater: {
      autoUpdate: false,
      updateUrl: '',
      statsUrl: '',
      channelUrl: '',
      resetWhenUpdate: true, // a newer APK discards OTA bundles built for the older one
      appReadyTimeout: 10000, // a bundle that does not call notifyAppReady() in 10 s is rolled back
      autoDeleteFailed: true,
      autoDeletePrevious: true,
    },
  },
};

export default config;
