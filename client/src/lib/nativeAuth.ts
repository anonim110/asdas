import { API_ORIGIN, api } from './api';
import { isNativeShell } from './platform';

/**
 * Google sign-in inside the Android/iOS app.
 * Google blocks OAuth in embedded web views, so we run it in the system
 * browser and come back through the murmurapp://auth deep link with a
 * one-time ticket, which is redeemed here (PKCE-style verifier) to set the
 * session cookie inside the app's web view.
 */
const VERIFIER_KEY = 'murmur:google-verifier';

function b64url(bytes: Uint8Array) {
  let s = '';
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function startNativeGoogleSignIn() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = b64url(new Uint8Array(digest));
  localStorage.setItem(VERIFIER_KEY, verifier);
  const { Browser } = await import('@capacitor/browser');
  await Browser.open({
    url: `${API_ORIGIN}/api/auth/google?app=1&challenge=${challenge}`,
    presentationStyle: 'popover',
  });
}

async function handleAuthUrl(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  if (url.protocol !== 'murmurapp:') return;
  const { Browser } = await import('@capacitor/browser');
  Browser.close().catch(() => undefined);

  const ticket = url.searchParams.get('ticket');
  const error = url.searchParams.get('error');
  const verifier = localStorage.getItem(VERIFIER_KEY);
  localStorage.removeItem(VERIFIER_KEY);
  if (!ticket || !verifier) {
    window.location.replace(`/login?google=${error === 'not-configured' ? 'not-configured' : 'failed'}`);
    return;
  }
  try {
    const { data } = await api.post<{ isNew: boolean }>('/auth/google/app-exchange', { ticket, verifier });
    window.location.replace(data.isNew ? '/settings?welcome=google' : '/home?google=success');
  } catch {
    window.location.replace('/login?google=failed');
  }
}

export function initNativeAuth() {
  if (!isNativeShell()) return;
  import('@capacitor/app')
    .then(async ({ App }) => {
      await App.addListener('appUrlOpen', ({ url }) => void handleAuthUrl(url));
      // Cold start: the app may have been launched by the deep link itself.
      const launch = await App.getLaunchUrl().catch(() => undefined);
      if (launch?.url) void handleAuthUrl(launch.url);
    })
    .catch(() => undefined);
}
