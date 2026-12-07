/**
 * Push notifications in the Android/iOS app (Capacitor PushNotifications).
 * Android delivers through Firebase Cloud Messaging, iOS through APNs.
 * The device token is registered with our API, which pushes new messages and
 * incoming calls when the app is closed or in the background.
 */
import { api } from './api';
import { isNativeShell } from './platform';
import { navigateTo } from './navigation';
import { getSocket } from './socket';

const TOKEN_KEY = 'murmur:push-token';
let listenersReady = false;
let registering = false;

function platform(): 'android' | 'ios' {
  const cap = (window as unknown as { Capacitor?: { getPlatform?: () => string } }).Capacitor;
  return cap?.getPlatform?.() === 'ios' ? 'ios' : 'android';
}

async function setupListeners() {
  if (listenersReady) return;
  listenersReady = true;
  const { PushNotifications } = await import('@capacitor/push-notifications');

  await PushNotifications.addListener('registration', async ({ value }) => {
    try {
      localStorage.setItem(TOKEN_KEY, value);
    } catch {
      /* ignore */
    }
    try {
      await api.post('/push/register', { token: value, platform: platform(), locale: navigator.language || 'en' });
    } catch {
      /* will retry on next start */
    }
  });
  await PushNotifications.addListener('registrationError', (err) => {
    console.warn('[push] registration failed', err?.error);
  });
  // Tapped a notification → open the chat (or the call, which the server
  // re-sends to this socket as soon as the app connects).
  await PushNotifications.addListener('pushNotificationActionPerformed', ({ notification }) => {
    const url = (notification.data as { url?: string } | undefined)?.url;
    if (url) navigateTo(url);
  });

  await setupAppState(() => void PushNotifications.removeAllDeliveredNotifications().catch(() => undefined));
}

let appStateReady = false;
// Foreground/background → the server pushes only when we're not looking.
async function setupAppState(onResume?: () => void) {
  if (appStateReady) return;
  appStateReady = true;
  const { App } = await import('@capacitor/app');
  await App.addListener('appStateChange', ({ isActive }) => {
    const socket = getSocket();
    socket?.emit('app:state', { active: isActive });
    if (isActive) {
      if (socket && !socket.connected) socket.connect();
      onResume?.();
    }
  });
}

/** Ask for permission (first time) and register this device for the signed-in user. */
// Push is compiled in only when the build has the provider configured:
// Android without google-services.json would crash inside Firebase, and an
// unsigned iOS build has no push entitlement (see .github/workflows).
function pushBuildEnabled(): boolean {
  return platform() === 'ios' ? import.meta.env.VITE_PUSH_IOS === '1' : import.meta.env.VITE_PUSH_ANDROID === '1';
}

export async function initPush() {
  if (!isNativeShell() || registering) return;
  if (!pushBuildEnabled()) {
    // Still track foreground/background so the socket reconnects on resume.
    void setupAppState();
    return;
  }
  registering = true;
  try {
    const { PushNotifications } = await import('@capacitor/push-notifications');
    await setupListeners();
    if (platform() === 'android') {
      await PushNotifications.createChannel({
        id: 'calls',
        name: 'Calls',
        description: 'Incoming voice and video calls',
        importance: 5,
        visibility: 1,
        vibration: true,
        sound: undefined,
      }).catch(() => undefined);
      await PushNotifications.createChannel({
        id: 'messages',
        name: 'Messages',
        description: 'New direct messages',
        importance: 4,
        visibility: 0,
        vibration: true,
      }).catch(() => undefined);
    }
    let perm = await PushNotifications.checkPermissions();
    if (perm.receive === 'prompt' || perm.receive === 'prompt-with-rationale') {
      perm = await PushNotifications.requestPermissions();
    }
    if (perm.receive !== 'granted') return;
    await PushNotifications.register();
    void PushNotifications.removeAllDeliveredNotifications().catch(() => undefined);
  } catch (err) {
    // Without Firebase config the native register() call fails; the app still works.
    console.warn('[push] unavailable', (err as Error)?.message);
  } finally {
    registering = false;
  }
}

/** On logout: this phone should stop receiving the account's notifications. */
export async function unregisterPush() {
  if (!isNativeShell()) return;
  let token: string | null = null;
  try {
    token = localStorage.getItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
  if (!token) return;
  try {
    await api.post('/push/unregister', { token });
  } catch {
    /* ignore */
  }
}
