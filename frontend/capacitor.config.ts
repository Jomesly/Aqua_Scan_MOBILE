import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.aquascan.mobile',
  appName: 'Aqua Scan',
  webDir: 'dist',
  server: {
    // Serve bundled web assets from http://localhost in Android WebView so
    // local LAN HTTP backends during demos are not blocked as mixed content.
    androidScheme: 'http',
  },
};

export default config;
