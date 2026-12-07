import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Android / iOS app for Murmur.
 *
 * The whole web client is bundled into the app (webDir: dist) — it is a real
 * app, not a wrapper around the website. It talks to the API at VITE_API_URL
 * (set at build time, e.g. https://murmur-social.onrender.com). Because the
 * app's own origin is https://localhost (Android) / capacitor://localhost (iOS),
 * the API returns the refresh token in the response body for these origins
 * (see server auth.controller isNativeApp) instead of a cookie.
 */
const config: CapacitorConfig = {
  appId: process.env.MURMUR_BUNDLE_ID || 'app.murmur.social',
  appName: 'Murmur',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    // Google sign-in runs in the system browser (src/lib/nativeAuth.ts); nothing external loads in the app.
  },
  ios: {
    // The web UI handles safe areas itself (viewport-fit=cover + env(safe-area-inset-*)).
    contentInset: 'never',
    backgroundColor: '#eeeae0',
    allowsLinkPreview: false,
    scrollEnabled: true,
    limitsNavigationsToAppBoundDomains: false,
  },
  android: {
    backgroundColor: '#0d0d0b',
    allowMixedContent: false,
    captureInput: true,
  },
  plugins: {
    StatusBar: {
      overlaysWebView: true,
    },
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
    },
  },
};

export default config;
