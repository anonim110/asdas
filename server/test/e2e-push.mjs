// Native-app session mode + push notifications, against a mock FCM server.
// Start the API with: FIREBASE_SERVICE_ACCOUNT=<test service account JSON>
//   GOOGLE_TOKEN_URL=http://127.0.0.1:4200/token FCM_ENDPOINT_BASE=http://127.0.0.1:4200
// (project_id "murmur-test"), then: API_BASE=... DB_FILE=prisma/dev.db node server/test/e2e-push.mjs
import http from 'http';
import { createRequire } from 'module';
const require = createRequire(new URL('../../client/package.json', import.meta.url));
const { io } = require('socket.io-client');
const Database = createRequire(import.meta.url)('better-sqlite3');

const BASE = process.env.API_BASE || 'http://127.0.0.1:4000';
const NATIVE = 'https://localhost';
const results = [];
const check = (name, cond, info) => {
  results.push(!!cond);
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  ' + JSON.stringify(info ?? '').slice(0, 300)));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── mock Google OAuth + FCM
const pushes = [];
let tokenCalls = 0;
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.url === '/token') {
      tokenCalls++;
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ access_token: 'ya29.mock', expires_in: 3600 }));
    }
    if (req.url.startsWith('/v1/projects/murmur-test/messages:send')) {
      const msg = JSON.parse(body).message;
      pushes.push({ auth: req.headers.authorization, ...msg });
      if (msg.token.startsWith('dead')) {
        res.writeHead(404, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ name: 'projects/murmur-test/messages/1' }));
    }
    res.writeHead(404);
    res.end();
  });
});
await new Promise((r) => mock.listen(4200, '127.0.0.1', r));

async function call(method, path, { token, body, origin, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  if (origin) h.origin = origin;
  if (body !== undefined) h['content-type'] = 'application/json';
  const res = await fetch(BASE + '/api' + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, cookies: res.headers.getSetCookie?.() || [] };
}
const connect = (token, auth = {}) => new Promise((resolve, reject) => {
  const s = io(BASE, { auth: { token, ...auth }, transports: ['websocket'], forceNew: true, reconnection: false, extraHeaders: { origin: NATIVE } });
  s.on('connect', () => resolve(s));
  s.on('connect_error', reject);
});
const waitFor = (socket, ev, ms = 4000) => new Promise((resolve) => {
  const t = setTimeout(() => { socket.off(ev, h); resolve(null); }, ms);
  const h = (p) => { clearTimeout(t); socket.off(ev, h); resolve(p ?? true); };
  socket.on(ev, h);
});
const waitPush = async (pred, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const p = pushes.find(pred); if (p) return p; await sleep(50); }
  return null;
};

const tag = Date.now().toString(36).slice(-5);
// ── Native session mode
let r = await call('POST', '/auth/register', { origin: NATIVE, body: { email: `pa${tag}@t.dev`, username: `pa${tag}`, password: 'Passw0rd!x', displayName: 'Alice' } });
check('native register returns refreshToken in body', r.status === 201 && typeof r.data.refreshToken === 'string', r.data);
const A = { token: r.data.accessToken, refresh: r.data.refreshToken, id: r.data.user.id, username: r.data.user.username };
r = await call('POST', '/auth/register', { origin: 'http://127.0.0.1:5198', body: { email: `pb${tag}@t.dev`, username: `pb${tag}`, password: 'Passw0rd!x', displayName: 'Bob' } });
check('web register does NOT expose refreshToken', r.status === 201 && r.data.refreshToken === undefined && r.cookies.some((c) => c.startsWith('refreshToken=')), r.data);
const B = { token: r.data.accessToken, id: r.data.user.id, username: r.data.user.username };
r = await call('POST', '/auth/refresh', { origin: NATIVE, headers: { 'x-refresh-token': A.refresh } });
check('native refresh via X-Refresh-Token header', r.status === 200 && r.data.accessToken && r.data.refreshToken && r.data.refreshToken !== A.refresh, r.data);
A.token = r.data.accessToken; A.refresh = r.data.refreshToken;
r = await call('POST', '/auth/refresh', { origin: 'https://evil.example', headers: { 'x-refresh-token': A.refresh } });
check('foreign origin refresh gets no token in body', r.status === 200 ? r.data.refreshToken === undefined : true, r.data);
if (r.data?.accessToken) {
  // that call rotated the token (cookie-less) – re-login natively for the rest
  r = await call('POST', '/auth/login', { origin: NATIVE, body: { identifier: A.username, password: 'Passw0rd!x' } });
  A.token = r.data.accessToken; A.refresh = r.data.refreshToken;
}
r = await call('GET', '/auth/sessions', { token: A.token, origin: NATIVE, headers: { 'x-refresh-token': A.refresh } });
check('sessions marks current via header', r.status === 200 && r.data.sessions.some((s) => s.current), r.data);
const prefl = await fetch(BASE + '/api/auth/refresh', { method: 'OPTIONS', headers: { origin: 'capacitor://localhost', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-refresh-token,content-type' } });
check('CORS allows capacitor://localhost with X-Refresh-Token', prefl.headers.get('access-control-allow-origin') === 'capacitor://localhost' && /x-refresh-token/i.test(prefl.headers.get('access-control-allow-headers') || ''), Object.fromEntries(prefl.headers));

// ── Push registration
r = await call('GET', '/push/config');
check('push config reports android', r.data.android === true, r.data);
r = await call('POST', '/push/register', { token: B.token, body: { token: 'fcm-bob-device-0000000001', platform: 'android', locale: 'ru-UA' } });
check('register push token', r.status === 204, r.data);
r = await call('POST', '/push/register', { token: B.token, body: { token: 'short', platform: 'android' } });
check('invalid token rejected', r.status === 400, r.data);
r = await call('POST', '/conversations', { token: A.token, body: { username: B.username } });
const conv = r.data.conversation.id;

// ── Message push: B has no socket
r = await call('POST', `/conversations/${conv}/messages`, { token: A.token, body: { content: 'Привет, Боб!' } });
let p = await waitPush((x) => x.token === 'fcm-bob-device-0000000001' && x.data?.kind === 'message');
check('message push when app closed', p && p.notification.title === 'Alice' && p.notification.body === 'Привет, Боб!', p);
check('push has url + channel + tag', p && p.data.url === `/messages/${conv}` && p.android.notification.channel_id === 'messages' && p.android.notification.tag === `dm-${conv}`, p);
check('FCM called with OAuth token', p && p.auth === 'Bearer ya29.mock' && tokenCalls === 1, { tokenCalls });
// B foreground → no push
const sB = await connect(B.token);
sB.emit('app:state', { active: true });
await sleep(200);
let before = pushes.length;
await call('POST', `/conversations/${conv}/messages`, { token: A.token, body: { content: 'visible' } });
await sleep(800);
check('no push while app in foreground', pushes.length === before, pushes.slice(before));
// B background → push
sB.emit('app:state', { active: false });
await sleep(200);
await call('POST', `/conversations/${conv}/messages`, { token: A.token, body: { content: 'while backgrounded' } });
p = await waitPush((x) => x.notification?.body === 'while backgrounded');
check('push while app in background (socket still connected)', !!p, pushes.slice(-2));
// image message localized body
const fd = new FormData();
fd.append('image', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')], { type: 'image/png' }), 'x.png');
await fetch(`${BASE}/api/conversations/${conv}/messages`, { method: 'POST', headers: { authorization: `Bearer ${A.token}` }, body: fd });
p = await waitPush((x) => x.notification?.body === '📷 Фото');
check('photo message push localized (ru)', !!p, pushes.slice(-1));
sB.close();
await sleep(300);

// ── Incoming call to a closed app
const sA = await connect(A.token);
sA.emit('app:state', { active: true });
let rejected = null;
sA.on('call:rejected', (x) => (rejected = x));
sA.emit('call:invite', { toUserId: B.id, callType: 'video' });
p = await waitPush((x) => x.data?.kind === 'call');
check('call push to closed app', p && p.data.callType === 'video' && p.android.notification.channel_id === 'calls' && p.android.ttl === '50s' && p.notification.body === 'Входящий видеозвонок', p);
await sleep(500);
check('caller keeps ringing (not "offline")', rejected === null, rejected);
// B opens the app from the notification → gets the ringing call immediately
const incomingP = new Promise((resolve) => {
  const s = io(BASE, { auth: { token: B.token }, transports: ['websocket'], forceNew: true, reconnection: false });
  s.on('call:incoming', (x) => resolve({ s, x }));
  setTimeout(() => resolve({ s, x: null }), 4000);
});
const { s: sB2, x: incoming } = await incomingP;
check('opening the app shows the incoming call', incoming && incoming.fromUserId === A.id && incoming.callType === 'video' && incoming.caller?.displayName === 'Alice', incoming);
const accepted = waitFor(sA, 'call:accepted');
sB2.emit('call:accept', { toUserId: A.id });
check('call can be accepted after opening from push', await accepted, null);
sA.emit('call:end', { toUserId: B.id });
await sleep(300);
sB2.close();
await sleep(300);

// ── Missed call
before = pushes.length;
sA.emit('call:invite', { toUserId: B.id, callType: 'audio' });
await waitPush((x, i) => x.data?.kind === 'call' && pushes.indexOf(x) >= before);
await sleep(200);
sA.emit('call:cancel', { toUserId: B.id });
p = await waitPush((x) => x.data?.kind === 'missed-call' && pushes.indexOf(x) >= before);
check('missed-call push replaces call notification (same tag)', p && p.notification.body === 'Пропущенный звонок' && p.android.notification.tag === `call-${A.id}`, pushes.slice(before));

// ── Call to offline user without devices → offline
r = await call('POST', '/auth/register', { body: { email: `pc${tag}@t.dev`, username: `pc${tag}`, password: 'Passw0rd!x', displayName: 'Carl' } });
const C = { token: r.data.accessToken, id: r.data.user.id, username: r.data.user.username };
await call('POST', '/conversations', { token: A.token, body: { username: C.username } });
const off = waitFor(sA, 'call:rejected');
sA.emit('call:invite', { toUserId: C.id, callType: 'audio' });
const offEvt = await off;
check('offline user without app → "offline"', offEvt && offEvt.reason === 'offline', offEvt);

// ── Dead token pruning + unregister
await call('POST', '/push/register', { token: B.token, body: { token: 'dead-token-000000000000001', platform: 'android' } });
await call('POST', `/conversations/${conv}/messages`, { token: A.token, body: { content: 'prune test' } });
await waitPush((x) => x.token === 'dead-token-000000000000001');
await sleep(400);
const db = new Database(process.env.DB_FILE || 'prisma/dev.db', { readonly: true });
const deadLeft = db.prepare("select count(*) n from PushToken where token like 'dead%'").get().n;
check('dead FCM token pruned', deadLeft === 0, { deadLeft });
r = await call('POST', '/push/unregister', { token: B.token, body: { token: 'fcm-bob-device-0000000001' } });
const left = db.prepare('select count(*) n from PushToken where userId = ?').get(B.id).n;
check('unregister removes device', r.status === 204 && left === 0, { left });
before = pushes.length;
await call('POST', `/conversations/${conv}/messages`, { token: A.token, body: { content: 'after unregister' } });
await sleep(800);
check('no push after unregister', pushes.length === before, pushes.slice(before));

sA.close();
mock.close();
console.log(`\nPUSH TOTAL ${results.filter(Boolean).length}/${results.length}`);
process.exit(0);
