import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.darxchat.app',
  appName: 'DarxChat',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
};

export default config;
