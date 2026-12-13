import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  plugins: [react()],
  define: {
    // Web bundle version, shown in Settings and compared against releases' version.json.
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  server: {
    host: true, // reachable from a phone on the same Wi-Fi for pondside testing
    proxy: {
      '/api': { target: 'http://127.0.0.1:8000', changeOrigin: true },
    },
  },
});
