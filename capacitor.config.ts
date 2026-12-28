import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.zorean.hypertrophy',
  appName: 'Zorean Hypertrophy',
  webDir: 'public',
  server: {
    url: 'https://hypertrophy-tracker-eight.vercel.app',
    cleartext: false,
    allowNavigation: ['hypertrophy-tracker-eight.vercel.app'],
  },
  android: {
    backgroundColor: '#09090b',
    allowMixedContent: false,
  },
};

export default config;
