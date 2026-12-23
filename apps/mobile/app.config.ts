import type { ExpoConfig } from 'expo/config';
import pkg from './package.json';

const fonts = (w: string) => `./assets/fonts/InstrumentSans-${w}.ttf`;

// EAS project @oddrationale/carrel (Expo Build + Expo Update). This file is the source of truth:
// eas.json uses appVersionSource "local", so `version` and `versionCode` come from here. The version is the one
// of the whole release (package.json, kept by release-please); it isn't part of the fingerprint.
const EAS_PROJECT_ID = '576c1541-8592-4f1a-9e03-ff12270efeb2';

// Android and Google Play only take a higher number than the one before: 0.48.0 is 48000, 1.2.3 is 1002003.
const [major = 0, minor = 0, patch = 0] = pkg.version.split('.').map(Number);

const config: ExpoConfig = {
  name: 'Carrel',
  slug: 'carrel',
  owner: 'oddrationale',
  version: pkg.version,
  orientation: 'portrait',
  icon: './assets/images/icon.png',
  scheme: 'carrel',
  userInterfaceStyle: 'automatic',
  backgroundColor: '#fafaf9',
  android: {
    package: 'com.oddrationale.carrel',
    versionCode: major * 1_000_000 + minor * 1000 + patch,
    adaptiveIcon: {
      backgroundColor: '#63352a',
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
    bundleIdentifier: 'com.oddrationale.carrel',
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
  // Over-the-air JS/asset updates. Builds only take updates whose runtime version (a fingerprint of
  // the native project) matches theirs, so a native change always needs a new APK.
  runtimeVersion: { policy: 'fingerprint' },
  updates: {
    url: `https://u.expo.dev/${EAS_PROJECT_ID}`,
    checkAutomatically: 'ON_LOAD',
    // EAS builds take their channel from eas.json; this default is for local builds (`mise run apk`).
    requestHeaders: { 'expo-channel-name': 'production' },
  },
  extra: {
    eas: { projectId: EAS_PROJECT_ID },
  },
  experiments: {
    typedRoutes: true,
  },
};

export default config;
