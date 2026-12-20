import type { ExpoConfig } from 'expo/config';
import pkg from './package.json';

const fonts = (w: string) => `./assets/fonts/InstrumentSans-${w}.ttf`;

const config: ExpoConfig = {
  name: 'Carrel',
  slug: 'carrel',
  version: pkg.version,
  orientation: 'portrait',
  icon: './assets/images/icon.png',
  scheme: 'carrel',
  userInterfaceStyle: 'automatic',
  backgroundColor: '#fafaf9',
  android: {
    package: 'org.carrel.app',
    versionCode: 1,
    adaptiveIcon: {
      backgroundColor: '#1d6b57',
      foregroundImage: './assets/images/adaptive-foreground.png',
      monochromeImage: './assets/images/adaptive-monochrome.png',
    },
    predictiveBackGestureEnabled: false,
    // Release builds talk HTTPS only, except to the emulator host / localhost (see plugins/with-carrel-android.js).
    permissions: ['android.permission.INTERNET'],
    blockedPermissions: [
      'android.permission.RECORD_AUDIO',
      'android.permission.SYSTEM_ALERT_WINDOW',
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
    ],
  },
  ios: {
    bundleIdentifier: 'org.carrel.app',
  },
  plugins: [
    'expo-router',
    [
      'expo-splash-screen',
      {
        backgroundColor: '#fafaf9',
        image: './assets/images/splash-icon.png',
        imageWidth: 96,
        dark: { backgroundColor: '#111113', image: './assets/images/splash-icon.png' },
      },
    ],
    [
      'expo-font',
      {
        android: {
          fonts: [
            {
              fontFamily: 'InstrumentSans',
              fontDefinitions: [
                { path: fonts('Regular'), weight: 400 },
                { path: fonts('Medium'), weight: 500 },
                { path: fonts('SemiBold'), weight: 600 },
                { path: fonts('Bold'), weight: 700 },
              ],
            },
          ],
        },
        ios: { fonts: ['Regular', 'Medium', 'SemiBold', 'Bold'].map(fonts) },
      },
    ],
    [
      'expo-audio',
      { enableBackgroundPlayback: true, recordAudioAndroid: false, microphonePermission: false },
    ],
    ['expo-secure-store', { configureAndroidBackup: true }],
    'expo-system-ui',
    [
      './plugins/with-carrel-android.js',
      { abis: ['arm64-v8a', 'x86_64'], cleartextHosts: ['10.0.2.2', 'localhost', '127.0.0.1'] },
    ],
  ],
  experiments: {
    typedRoutes: true,
  },
};

export default config;
