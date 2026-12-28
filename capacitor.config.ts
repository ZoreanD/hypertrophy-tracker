import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.zorean.hypertrophy',
  appName: 'Zorean Hypertrophy',
  webDir: 'public',
  server: {
    url: 'https://zorean-hypertrophy.vercel.app',
    cleartext: false,
    allowNavigation: ['zorean-hypertrophy.vercel.app'],
  },
  android: {
    backgroundColor: '#09090b',
    allowMixedContent: false,
  },
};

export default config;
