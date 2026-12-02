import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.onkyou.mobile',
  appName: '音境',
  webDir: 'dist',
  android: { backgroundColor: '#130f16' },
  plugins: {
    SystemBars: { style: 'DARK', initialViewportFitValueHint: 'cover' },
  },
};

export default config;
