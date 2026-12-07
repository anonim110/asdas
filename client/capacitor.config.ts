import type { CapacitorConfig } from '@capacitor/cli';

/**
 * iOS / Android shell for Murmur.
 *
 * The app loads the deployed Murmur site (server.url) inside WKWebView instead of
 * a bundled copy. That keeps the login cookie first-party (a bundled
 * capacitor://localhost page talking to another origin would lose the refresh
 * cookie to iOS ITP) and means UI/server updates ship without a new IPA.
 * `dist/` is still bundled as an offline fallback / required webDir.
 *
 * Override the target with MURMUR_URL when running `npx cap sync`.
 */
const serverUrl = (process.env.MURMUR_URL || 'https://murmur-social.onrender.com').replace(/\/+$/, '');
const host = new URL(serverUrl).host;

const config: CapacitorConfig = {
  appId: process.env.MURMUR_BUNDLE_ID || 'app.murmur.social',
  appName: 'Murmur',
  webDir: 'dist',
  server: {
    url: serverUrl,
    cleartext: false,
    // Google sign-in runs in the system browser (see src/lib/nativeAuth.ts), never in the web view.
    allowNavigation: [host, `*.${host}`],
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
  },
};

export default config;
