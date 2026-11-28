import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.otoha.mobile',
  appName: '音羽',
  webDir: 'dist',
  android: { backgroundColor: '#130f16' },
  plugins: {
    SystemBars: { style: 'DARK', initialViewportFitValueHint: 'cover' },
  },
};

export default config;
