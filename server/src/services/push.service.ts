import http2 from 'http2';
import jwt from 'jsonwebtoken';
import { prisma } from '../config/prisma';

/**
 * Push notifications for the mobile apps.
 *
 *  Android → Firebase Cloud Messaging HTTP v1.
 *    FIREBASE_SERVICE_ACCOUNT = the service-account JSON (raw or base64).
 *  iOS     → Apple Push Notification service (token-based auth).
 *    APNS_KEY (contents of the .p8), APNS_KEY_ID, APNS_TEAM_ID,
 *    APNS_BUNDLE_ID (default app.murmur.social), APNS_PRODUCTION=1 for App Store/TestFlight builds.
 *
 * Everything is best-effort: missing configuration or a failing provider never
 * breaks the request that triggered the push. Dead device tokens are pruned.
 */

// Only calls are pushed; new messages are not (removed on request).
export type PushKind = 'call' | 'missed-call';

export interface PushPayload {
  kind: PushKind;
  title: string;
  body: string;
  /** Replaces an earlier notification with the same tag (e.g. call → missed call). */
  tag?: string;
  /** Opened when the notification is tapped, e.g. /messages/<id>. */
  url?: string;
  data?: Record<string, string>;
  /** Drop the push if it can't be delivered in time (calls are useless later). */
  ttlSeconds?: number;
}

// ── Localised strings (device locale is reported when the app registers) ──
const STRINGS: Record<string, Record<string, string>> = {
  en: { photo: '📷 Photo', voice: '🎤 Voice message', video: '🎥 Video message', voiceCall: 'Incoming voice call', videoCall: 'Incoming video call', missed: 'Missed call', newMessage: 'New message' },
  ru: { photo: '📷 Фото', voice: '🎤 Голосовое сообщение', video: '🎥 Видеосообщение', voiceCall: 'Входящий аудиозвонок', videoCall: 'Входящий видеозвонок', missed: 'Пропущенный звонок', newMessage: 'Новое сообщение' },
  uk: { photo: '📷 Фото', voice: '🎤 Голосове повідомлення', video: '🎥 Відеоповідомлення', voiceCall: 'Вхідний аудіодзвінок', videoCall: 'Вхідний відеодзвінок', missed: 'Пропущений дзвінок', newMessage: 'Нове повідомлення' },
  es: { photo: '📷 Foto', voice: '🎤 Mensaje de voz', video: '🎥 Videomensaje', voiceCall: 'Llamada de voz entrante', videoCall: 'Videollamada entrante', missed: 'Llamada perdida', newMessage: 'Nuevo mensaje' },
};
export function pushText(locale: string, key: string): string {
  const lang = (locale || 'en').slice(0, 2).toLowerCase();
  return (STRINGS[lang] ?? STRINGS.en)[key] ?? STRINGS.en[key] ?? key;
}

// ───────────────────────────── FCM ─────────────────────────────
interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

function loadServiceAccount(): ServiceAccount | null {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT?.trim();
  if (!raw) return null;
  try {
    const json = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    const parsed = JSON.parse(json) as ServiceAccount;
    if (!parsed.project_id || !parsed.client_email || !parsed.private_key) return null;
    parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
    return parsed;
  } catch {
    console.warn('[push] FIREBASE_SERVICE_ACCOUNT is not valid JSON');
    return null;
  }
}

const serviceAccount = loadServiceAccount();
const GOOGLE_TOKEN_URL = process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const FCM_BASE = process.env.FCM_ENDPOINT_BASE || 'https://fcm.googleapis.com';
let fcmToken: { value: string; expires: number } | null = null;

async function fcmAccessToken(sa: ServiceAccount): Promise<string> {
  if (fcmToken && fcmToken.expires > Date.now() + 60_000) return fcmToken.value;
  const now = Math.floor(Date.now() / 1000);
  const assertion = jwt.sign(
    { iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: GOOGLE_TOKEN_URL, iat: now, exp: now + 3600 },
    sa.private_key,
    { algorithm: 'RS256' },
  );
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  if (!res.ok) throw new Error(`FCM auth failed: ${res.status}`);
  const data = (await res.json()) as { access_token: string; expires_in: number };
  fcmToken = { value: data.access_token, expires: Date.now() + data.expires_in * 1000 };
  return data.access_token;
}

/** Returns false when the token is dead and should be deleted. */
async function sendFcm(token: string, p: PushPayload): Promise<boolean> {
  if (!serviceAccount) return true;
  const access = await fcmAccessToken(serviceAccount);
  const isCall = p.kind === 'call';
  const data: Record<string, string> = { kind: p.kind, url: p.url ?? '', ...(p.data ?? {}) };
  const message = {
    token,
    notification: { title: p.title, body: p.body },
    data,
    android: {
      priority: 'HIGH',
      ...(p.ttlSeconds ? { ttl: `${p.ttlSeconds}s` } : {}),
      notification: {
        channel_id: isCall ? 'calls' : 'messages',
        sound: 'default',
        ...(p.tag ? { tag: p.tag } : {}),
        default_vibrate_timings: true,
        notification_priority: isCall ? 'PRIORITY_MAX' : 'PRIORITY_HIGH',
        visibility: 'PUBLIC',
      },
    },
  };
  const res = await fetch(`${FCM_BASE}/v1/projects/${serviceAccount.project_id}/messages:send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message }),
  });
  if (res.ok) return true;
  const text = await res.text().catch(() => '');
  if (res.status === 404 || /UNREGISTERED|registration-token-not-registered/i.test(text)) return false;
  if (res.status === 400 && /INVALID_ARGUMENT/.test(text) && /token/i.test(text)) return false;
  if (res.status === 401) fcmToken = null;
  console.warn(`[push] FCM ${res.status}: ${text.slice(0, 200)}`);
  return true;
}

// ───────────────────────────── APNs ─────────────────────────────
const apns = {
  key: process.env.APNS_KEY?.replace(/\\n/g, '\n').trim() || '',
  keyId: process.env.APNS_KEY_ID || '',
  teamId: process.env.APNS_TEAM_ID || '',
  bundleId: process.env.APNS_BUNDLE_ID || 'app.murmur.social',
  host: process.env.APNS_PRODUCTION === '1' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com',
};
const apnsEnabled = Boolean(apns.key && apns.keyId && apns.teamId);
let apnsJwt: { value: string; issued: number } | null = null;
let apnsSession: http2.ClientHttp2Session | null = null;

function apnsToken(): string {
  if (apnsJwt && Date.now() - apnsJwt.issued < 50 * 60_000) return apnsJwt.value;
  const value = jwt.sign({ iss: apns.teamId, iat: Math.floor(Date.now() / 1000) }, apns.key, {
    algorithm: 'ES256',
    header: { alg: 'ES256', kid: apns.keyId },
  });
  apnsJwt = { value, issued: Date.now() };
  return value;
}

function apnsClient(): http2.ClientHttp2Session {
  if (apnsSession && !apnsSession.closed && !apnsSession.destroyed) return apnsSession;
  apnsSession = http2.connect(apns.host);
  apnsSession.on('error', () => (apnsSession = null));
  apnsSession.on('goaway', () => (apnsSession = null));
  apnsSession.unref();
  return apnsSession;
}

function sendApns(token: string, p: PushPayload): Promise<boolean> {
  if (!apnsEnabled) return Promise.resolve(true);
  return new Promise((resolve) => {
    const body = JSON.stringify({
      aps: {
        alert: { title: p.title, body: p.body },
        sound: 'default',
        ...(p.tag ? { 'thread-id': p.tag } : {}),
        ...(p.kind === 'call' ? { 'interruption-level': 'time-sensitive' } : {}),
      },
      kind: p.kind,
      url: p.url ?? '',
      ...(p.data ?? {}),
    });
    let status = 0;
    let text = '';
    try {
      const req = apnsClient().request({
        ':method': 'POST',
        ':path': `/3/device/${token}`,
        authorization: `bearer ${apnsToken()}`,
        'apns-topic': apns.bundleId,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        ...(p.tag ? { 'apns-collapse-id': p.tag.slice(0, 64) } : {}),
        ...(p.ttlSeconds ? { 'apns-expiration': String(Math.floor(Date.now() / 1000) + p.ttlSeconds) } : {}),
      });
      req.setEncoding('utf8');
      req.on('response', (h) => (status = Number(h[':status'])));
      req.on('data', (c) => (text += c));
      req.on('end', () => {
        if (status === 410 || /BadDeviceToken|Unregistered|DeviceTokenNotForTopic/.test(text)) resolve(false);
        else {
          if (status !== 200) console.warn(`[push] APNs ${status}: ${text.slice(0, 200)}`);
          resolve(true);
        }
      });
      req.on('error', () => resolve(true));
      req.setTimeout(10_000, () => {
        req.close();
        resolve(true);
      });
      req.end(body);
    } catch {
      resolve(true);
    }
  });
}

// ───────────────────────────── API ─────────────────────────────
export function pushConfigured() {
  return { android: Boolean(serviceAccount), ios: apnsEnabled };
}

export async function registerPushToken(userId: string, token: string, platform: string, locale?: string) {
  const plat = platform === 'ios' ? 'ios' : 'android';
  const loc = (locale || 'en').slice(0, 10);
  // A device token belongs to whoever is signed in on that device right now.
  await prisma.pushToken.upsert({
    where: { token },
    create: { token, userId, platform: plat, locale: loc },
    update: { userId, platform: plat, locale: loc },
  });
}

export async function unregisterPushToken(userId: string, token: string) {
  await prisma.pushToken.deleteMany({ where: { token, userId } });
}

export async function userHasPushDevices(userId: string): Promise<boolean> {
  if (!serviceAccount && !apnsEnabled) return false;
  const count = await prisma.pushToken.count({ where: { userId } }).catch(() => 0);
  return count > 0;
}

/** Sends to every device of the user. Text may depend on the device locale. Never throws. */
export async function pushToUser(userId: string, build: (locale: string) => PushPayload): Promise<number> {
  if (!serviceAccount && !apnsEnabled) return 0;
  let tokens: { id: string; token: string; platform: string; locale: string }[] = [];
  try {
    tokens = await prisma.pushToken.findMany({ where: { userId }, select: { id: true, token: true, platform: true, locale: true } });
  } catch {
    return 0;
  }
  let delivered = 0;
  const dead: string[] = [];
  await Promise.all(
    tokens.map(async (t) => {
      try {
        const payload = build(t.locale);
        const ok = t.platform === 'ios' ? await sendApns(t.token, payload) : await sendFcm(t.token, payload);
        if (ok) delivered++;
        else dead.push(t.id);
      } catch (err) {
        console.warn('[push] send failed', (err as Error).message);
      }
    }),
  );
  if (dead.length) await prisma.pushToken.deleteMany({ where: { id: { in: dead } } }).catch(() => undefined);
  return delivered;
}
