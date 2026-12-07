/**
 * Refresh-token storage for the bundled mobile app.
 *
 * Browsers keep the refresh token in an httpOnly cookie. The Android/iOS app
 * runs from capacitor://localhost or https://localhost, where WebView cookie
 * rules drop that cross-site cookie, so the API returns the token in the JSON
 * body for those origins and the app sends it back in X-Refresh-Token.
 * It is mirrored to Capacitor Preferences (native storage) because WebView
 * localStorage can be evicted by the OS.
 */
import { isNativeShell } from './platform';

const KEY = 'murmur:refresh';
let memory: string | null = null;

export const nativeTokens = isNativeShell();

export function getNativeRefreshToken(): string | null {
  if (!nativeTokens) return null;
  if (memory) return memory;
  try {
    memory = localStorage.getItem(KEY);
  } catch {
    /* ignore */
  }
  return memory;
}

export function setNativeRefreshToken(token: string | null) {
  if (!nativeTokens) return;
  memory = token;
  try {
    if (token) localStorage.setItem(KEY, token);
    else localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  import('@capacitor/preferences')
    .then(({ Preferences }) => (token ? Preferences.set({ key: KEY, value: token }) : Preferences.remove({ key: KEY })))
    .catch(() => undefined);
}

/** Call before the first API request: restores the token if localStorage was wiped. */
export async function restoreNativeSession() {
  if (!nativeTokens || getNativeRefreshToken()) return;
  try {
    const { Preferences } = await import('@capacitor/preferences');
    const { value } = await Preferences.get({ key: KEY });
    if (value) {
      memory = value;
      try {
        localStorage.setItem(KEY, value);
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
}
