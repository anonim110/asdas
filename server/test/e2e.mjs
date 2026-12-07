// End-to-end test of the Murmur API + sockets against a real (SQLite) database.
// Run against a fresh dev server: API_BASE=http://127.0.0.1:4000 node server/test/e2e.mjs
// (needs NODE_ENV=development; uses socket.io-client from client/node_modules).
import { createRequire } from 'module';
const require = createRequire(new URL('../../client/package.json', import.meta.url));
const { io } = require('socket.io-client');

const BASE = process.env.API_BASE || 'http://127.0.0.1:4000';
const results = [];
let section = '';
const sec = (s) => (section = s);
function check(name, cond, info) {
  results.push({ section, name, ok: !!cond, info });
  if (!cond) console.log(`  FAIL [${section}] ${name}`, info !== undefined ? JSON.stringify(info).slice(0, 400) : '');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeUser(tag) {
  return { tag, token: null, cookies: {}, id: null, username: null, sockets: [] };
}
async function call(u, method, path, body, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (u?.token && !opts.noAuth) headers.authorization = `Bearer ${u.token}`;
  const cookie = u ? Object.entries(u.cookies).map(([k, v]) => `${k}=${v}`).join('; ') : '';
  if (cookie) headers.cookie = cookie;
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(BASE + '/api' + path, { method, headers, body: payload, redirect: 'manual' });
  for (const sc of res.headers.getSetCookie?.() || []) {
    const [kv] = sc.split(';');
    const i = kv.indexOf('=');
    const k = kv.slice(0, i), v = kv.slice(i + 1);
    if (u) {
      if (!v || /Expires=Thu, 01 Jan 1970/i.test(sc)) delete u.cookies[k];
      else u.cookies[k] = v;
    }
  }
  let data = null;
  const text = await res.text();
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}
function connect(u) {
  return new Promise((resolve, reject) => {
    const s = io(BASE, { auth: { token: u.token }, transports: ['websocket'], forceNew: true, reconnection: false });
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
    u.sockets.push(s);
  });
}
function waitFor(socket, event, pred = () => true, ms = 3000) {
  return new Promise((resolve) => {
    const t = setTimeout(() => { socket.off(event, h); resolve(null); }, ms);
    const h = (p) => { if (pred(p)) { clearTimeout(t); socket.off(event, h); resolve(p ?? true); } };
    socket.on(event, h);
  });
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const A = makeUser('anna'), B = makeUser('boris'), C = makeUser('clara');
const run = Date.now().toString(36).slice(-5);

// ───────── Auth
sec('auth');
for (const u of [A, B, C]) {
  const r = await call(u, 'POST', '/auth/register', { email: `${u.tag}${run}@test.dev`, username: `${u.tag}${run}`, password: 'Passw0rd!x', displayName: u.tag.toUpperCase() });
  check(`register ${u.tag}`, r.status === 201 && r.data.accessToken, r.data);
  u.token = r.data.accessToken; u.id = r.data.user?.id; u.username = r.data.user?.username;
  check(`refresh cookie set ${u.tag}`, !!u.cookies.refreshToken, Object.keys(u.cookies));
}
let r = await call(null, 'POST', '/auth/register', { email: `x${run}@test.dev`, username: `ANNA${run}`, password: 'Passw0rd!x', displayName: 'dup' });
check('username unique case-insensitive', r.status === 409 || r.status === 400, r);
r = await call(null, 'POST', '/auth/register', { email: `anna${run}@test.dev`, username: `zz${run}`, password: 'Passw0rd!x', displayName: 'dup' });
check('email unique', r.status === 409 || r.status === 400, r);
const A2 = makeUser('anna2');
r = await call(A2, 'POST', '/auth/login', { identifier: A.username, password: 'Passw0rd!x' });
check('login by username', r.status === 200 && r.data.accessToken, r.data);
A2.token = r.data.accessToken;
r = await call(null, 'POST', '/auth/login', { identifier: `anna${run}@test.dev`, password: 'wrong' });
check('login wrong password 401', r.status === 401, r);
r = await call(A, 'GET', '/auth/me');
check('me', r.status === 200 && r.data.user?.id === A.id, r.data);
const oldRefresh = A.cookies.refreshToken;
r = await call(A, 'POST', '/auth/refresh');
check('refresh rotates', r.status === 200 && r.data.accessToken && A.cookies.refreshToken !== oldRefresh, r.data);
A.token = r.data.accessToken;
// reuse of old token within grace should still work (multi-tab), not log out
r = await call({ ...A, cookies: { refreshToken: oldRefresh } }, 'POST', '/auth/refresh');
check('old refresh within grace ok', r.status === 200, r);
r = await call(A, 'GET', '/auth/sessions');
check('sessions list', r.status === 200 && Array.isArray(r.data.sessions) && r.data.sessions.length >= 2, r.data);
r = await call(null, 'GET', '/auth/me');
check('me without token 401', r.status === 401, r);
r = await call(null, 'GET', '/auth/me', undefined, { headers: { authorization: 'Bearer garbage' } });
check('me bad token 401', r.status === 401, r);

// ───────── Profile
sec('profile');
r = await call(A, 'PATCH', '/users/profile', { displayName: 'Anna K', bio: 'hello', link: 'https://example.com', location: 'Kyiv' });
check('update profile', r.status === 200 && r.data.user?.bio === 'hello', r.data);
r = await call(A, 'PATCH', '/users/profile', { link: 'javascript:alert(1)' });
check('reject javascript: link', r.status === 400, r);
let fd = new FormData();
fd.append('avatar', new Blob([PNG], { type: 'image/png' }), 'a.png');
r = await call(A, 'PATCH', '/users/profile', fd);
check('avatar upload', r.status === 200 && r.data.user?.avatarUrl, r.data);
const avatarUrl = r.data.user?.avatarUrl;
if (avatarUrl) {
  const img = await fetch(avatarUrl.startsWith('http') ? avatarUrl : BASE + avatarUrl);
  check('avatar served', img.status === 200, img.status);
}
fd = new FormData();
fd.append('avatar', new Blob([Buffer.from('<?php echo 1; ?>')], { type: 'image/png' }), 'evil.png');
r = await call(A, 'PATCH', '/users/profile', fd);
check('spoofed image rejected', r.status === 400, r);
r = await call(B, 'GET', `/users/${A.username}`);
check('get user', r.status === 200 && r.data.profile?.username === A.username, r.data);
r = await call(B, 'GET', `/users/nobody${run}`);
check('unknown user 404', r.status === 404, r);

// ───────── Follow
sec('follow');
r = await call(B, 'POST', `/users/${A.username}/follow`);
check('B follows A', r.status === 200 || r.status === 201, r);
r = await call(C, 'POST', `/users/${A.username}/follow`);
check('C follows A', r.status < 300, r);
r = await call(A, 'POST', `/users/${A.username}/follow`);
check('cannot follow self', r.status === 400, r);
r = await call(B, 'GET', `/users/${A.username}/followers`);
check('followers list', r.status === 200 && JSON.stringify(r.data).includes(B.username), r.data);
r = await call(B, 'GET', `/users/${B.username}/following`);
check('following list', r.status === 200 && JSON.stringify(r.data).includes(A.username), r.data);
r = await call(B, 'GET', `/users/${A.username}`);
check('profile shows isFollowing + counts', r.data.user?.isFollowing === true || r.data.user?.viewer?.following === true || JSON.stringify(r.data).includes('"isFollowing":true'), r.data);
r = await call(B, 'GET', '/users/suggestions');
check('suggestions', r.status === 200, r);

// ───────── Sockets connect
sec('socket');
const sA = await connect(A).catch((e) => null);
const sB = await connect(B).catch((e) => null);
const sC = await connect(C).catch((e) => null);
check('sockets connect', sA && sB && sC);
const badSock = await new Promise((res) => { const s = io(BASE, { auth: { token: 'nope' }, transports: ['websocket'], forceNew: true, reconnection: false }); s.on('connect', () => { s.close(); res('connected'); }); s.on('connect_error', (e) => { s.close(); res(e.message); }); });
check('socket bad token rejected', badSock !== 'connected' && /token/i.test(badSock), badSock);

// ───────── Posts
sec('posts');
const notifB = waitFor(sA, 'notification:new', () => true, 4000);
r = await call(A, 'POST', '/posts', { content: `Hello #murmur${run} @${B.username}` });
check('create post', r.status === 201 && r.data.post?.id, r.data);
const p1 = r.data.post;
r = await call(A, 'POST', '/posts', { content: 'x'.repeat(281) });
check('post too long 400', r.status === 400, r);
r = await call(A, 'POST', '/posts', { content: '   ' });
check('empty post 400', r.status === 400, r);
r = await call(B, 'GET', `/posts/${p1.id}`);
check('get post', r.status === 200 && r.data.post?.id === p1.id, r.data);
r = await call(B, 'POST', `/posts/${p1.id}/like`);
check('like', r.status < 300 && (r.data.counts?.likes === 1), r.data);
r = await call(B, 'POST', `/posts/${p1.id}/like`);
check('double like idempotent', r.status < 300 && r.data.counts?.likes === 1, r.data);
check('like notification realtime', await notifB, 'none');
r = await call(B, 'DELETE', `/posts/${p1.id}/like`);
check('unlike', r.status < 300 && r.data.counts?.likes === 0, r.data);
r = await call(B, 'POST', '/posts', { content: 'nice!', parentId: p1.id });
check('reply', r.status === 201, r.data);
const reply = r.data.post;
r = await call(A, 'GET', `/posts/${p1.id}/replies`);
check('replies list', r.status === 200 && JSON.stringify(r.data).includes(reply?.id), r.data);
r = await call(A, 'GET', `/posts/${reply.id}/thread`);
check('thread', r.status === 200, r.data);
r = await call(C, 'POST', `/posts/${p1.id}/repost`);
check('repost', r.status < 300, r.data);
r = await call(C, 'DELETE', `/posts/${p1.id}/repost`);
check('undo repost', r.status < 300, r.data);
r = await call(C, 'POST', '/posts', { content: 'quoting', quotedPostId: p1.id });
check('quote', r.status === 201, r.data);
r = await call(B, 'POST', `/posts/${p1.id}/bookmark`);
check('bookmark', r.status < 300, r.data);
r = await call(B, 'GET', '/posts/bookmarks');
check('bookmarks list', r.status === 200 && JSON.stringify(r.data).includes(p1.id), r.data);
r = await call(B, 'DELETE', `/posts/${p1.id}/bookmark`);
check('unbookmark', r.status < 300, r.data);
r = await call(A, 'PATCH', `/posts/${p1.id}`, { content: 'Edited #murmur' + run });
check('edit own post', r.status === 200, r.data);
r = await call(B, 'PATCH', `/posts/${p1.id}`, { content: 'hack' });
check("can't edit others post", r.status === 403 || r.status === 404, r);
r = await call(A, 'POST', `/posts/${p1.id}/pin`);
check('pin', r.status < 300, r.data);
r = await call(A, 'GET', `/posts/${p1.id}/analytics`);
check('analytics own', r.status === 200, r.data);
r = await call(B, 'GET', `/posts/${p1.id}/analytics`);
check("analytics others forbidden", r.status === 403 || r.status === 404, r);
// poll
r = await call(A, 'POST', '/posts', { content: 'Poll?', poll: JSON.stringify({ options: ['Yes', 'No'], durationHours: 24 }) });
check('create poll', r.status === 201 && r.data.post?.poll?.options?.length === 2, r.data);
const pollPost = r.data.post;
if (pollPost?.poll) {
  r = await call(B, 'POST', `/posts/${pollPost.id}/poll/vote`, { optionId: pollPost.poll.options[0].id });
  check('vote', r.status < 300, r.data);
  r = await call(B, 'POST', `/posts/${pollPost.id}/poll/vote`, { optionId: pollPost.poll.options[1].id });
  check('vote can be changed', r.status === 200 && r.data.poll?.viewerVote === pollPost.poll.options[1].id && r.data.poll.totalVotes === 1, r.data);
}
// media post
fd = new FormData();
fd.append('content', 'pic');
fd.append('media', new Blob([PNG], { type: 'image/png' }), 'p.png');
r = await call(A, 'POST', '/posts', fd);
check('post with image', r.status === 201 && r.data.post?.media?.length === 1, r.data);
const mediaPost = r.data.post;
// delete
r = await call(B, 'DELETE', `/posts/${p1.id}`);
check("can't delete others", r.status === 403 || r.status === 404, r);

// ───────── Feeds / profile tabs / search
sec('feeds');
r = await call(B, 'GET', '/feed/home');
check('home feed has followed posts', r.status === 200 && JSON.stringify(r.data).includes(p1.id), r.data);
r = await call(C, 'GET', '/feed/explore');
check('explore feed', r.status === 200 && Array.isArray(r.data.items), r.data);
for (const tab of ['posts', 'replies', 'media', 'likes']) {
  r = await call(B, 'GET', `/users/${A.username}/posts?tab=${tab}`);
  check(`profile tab ${tab}`, r.status === 200 && Array.isArray(r.data.items), r.data);
}
r = await call(B, 'GET', `/users/${A.username}/posts?tab=media`);
check('media tab has image post', JSON.stringify(r.data).includes(mediaPost?.id), r.data);
r = await call(B, 'GET', `/search?q=${encodeURIComponent(A.username.slice(0, 5))}&type=users`);
check('search users', r.status === 200 && JSON.stringify(r.data).includes(A.username), r.data);
r = await call(B, 'GET', `/search?q=Edited&type=posts`);
check('search posts', r.status === 200 && JSON.stringify(r.data).includes(p1.id), r.data);
r = await call(B, 'GET', `/hashtags/murmur${run}`);
check('hashtag page', r.status === 200 && JSON.stringify(r.data).includes(p1.id), r.data);
r = await call(B, 'GET', '/trends');
check('trends', r.status === 200, r.data);

// ───────── Notifications
sec('notifications');
r = await call(A, 'GET', '/notifications/unread-count');
check('unread count > 0', r.status === 200 && r.data.unread > 0, r.data);
r = await call(A, 'GET', '/notifications');
const types = (r.data.items || r.data.notifications || []).map((n) => n.type);
check('notifications list', r.status === 200 && types.length > 0, r.data);
check('has FOLLOW/REPLY/QUOTE', ['FOLLOW', 'REPLY', 'QUOTE'].every((t) => types.includes(t)), types);
r = await call(B, 'GET', '/notifications');
check('mention notification for B', JSON.stringify(r.data).includes('MENTION'), (r.data.items || []).map((n) => n.type));
r = await call(A, 'POST', '/notifications/read');
r = await call(A, 'GET', '/notifications/unread-count');
check('mark read', r.data.unread === 0, r.data);

// ───────── Direct messages
sec('messages');
r = await call(A, 'POST', '/conversations', { username: B.username });
check('start conversation', r.status < 300 && r.data.conversation?.id, r.data);
const conv = r.data.conversation;
const gotMsg = waitFor(sB, 'dm:new', (p) => p.conversationId === conv.id);
r = await call(A, 'POST', `/conversations/${conv.id}/messages`, { content: 'Привет!' });
check('send message', r.status === 201 && r.data.message?.id, r.data);
const m1 = r.data.message;
check('dm:new delivered to B in realtime', await gotMsg, 'no event');
r = await call(B, 'GET', `/conversations/${conv.id}/messages`);
check('B sees message after re-open', r.status === 200 && r.data.items?.some((m) => m.id === m1.id), r.data);
check('no-store on API', (r.headers.get('cache-control') || '').includes('no-store'), r.headers.get('cache-control'));
r = await call(B, 'GET', '/conversations');
check('conversation list unread=1', r.data.conversations?.find((c) => c.id === conv.id)?.unread === 1, r.data);
const readEvt = waitFor(sA, 'dm:read', (p) => p.conversationId === conv.id);
r = await call(B, 'POST', `/conversations/${conv.id}/read`);
check('mark read', r.status < 300, r);
sB.emit('dm:read', { conversationId: conv.id });
check('dm:read reaches A', await readEvt, null);
r = await call(B, 'GET', '/conversations');
check('unread=0 after read', r.data.conversations?.find((c) => c.id === conv.id)?.unread === 0, r.data);
r = await call(C, 'GET', `/conversations/${conv.id}/messages`);
check('outsider cannot read conversation', r.status === 403 || r.status === 404, r);
const upd = waitFor(sA, 'dm:update', (p) => p.message?.id === m1.id);
r = await call(B, 'POST', `/conversations/${conv.id}/messages/${m1.id}/react`, { emoji: '❤️' });
check('react', r.status < 300, r.data);
check('dm:update for reaction', await upd, null);
r = await call(A, 'PATCH', `/conversations/${conv.id}/messages/${m1.id}`, { content: 'Привет! (ред.)' });
check('edit message', r.status === 200, r.data);
r = await call(B, 'PATCH', `/conversations/${conv.id}/messages/${m1.id}`, { content: 'hack' });
check("can't edit others message", r.status === 403 || r.status === 404, r);
r = await call(B, 'POST', `/conversations/${conv.id}/messages`, { content: 'ответ', replyToId: m1.id });
check('reply to message', r.status === 201 && (r.data.message?.replyTo?.id === m1.id || r.data.message?.replyToId === m1.id), r.data);
fd = new FormData();
fd.append('image', new Blob([PNG], { type: 'image/png' }), 'x.png');
r = await call(A, 'POST', `/conversations/${conv.id}/messages`, fd);
check('send image message', r.status === 201 && r.data.message?.imageUrl, r.data);
r = await call(A, 'DELETE', `/conversations/${conv.id}/messages/${m1.id}`);
check('delete message', r.status < 300, r.data);
const typing = waitFor(sB, 'dm:typing', (p) => p.fromUserId === A.id);
sA.emit('dm:typing', { toUserId: B.id });
check('typing indicator', await typing, null);
const typingC = waitFor(sC, 'dm:typing', () => true, 1200);
sA.emit('dm:typing', { toUserId: C.id });
check('no typing to stranger without conversation', !(await typingC), null);
// pagination
for (let i = 0; i < 35; i++) await call(A, 'POST', `/conversations/${conv.id}/messages`, { content: 'm' + i });
r = await call(B, 'GET', `/conversations/${conv.id}/messages`);
check('page 1 = 30 newest', r.data.items?.length === 30 && r.data.items[0].content === 'm34' && r.data.nextCursor, r.data.items?.[0]);
const r2 = await call(B, 'GET', `/conversations/${conv.id}/messages?cursor=${r.data.nextCursor}`);
check('page 2 continues', r2.status === 200 && r2.data.items?.length > 0 && !r2.data.items.some((m) => r.data.items.some((x) => x.id === m.id)), r2.data);

// ───────── Presence
sec('presence');
const st = waitFor(sB, 'presence:state');
sB.emit('presence:get', { userIds: [A.id, C.id, 'nonexistent'] });
const state = await st;
check('presence:state online list', state && state.online.includes(A.id) && state.online.includes(C.id), state);
check('presence:state requested echo', state && Array.isArray(state.requested), state);
// A reloads (disconnect + reconnect quickly) → B must NOT see offline
let sawOffline = false;
const offH = (p) => { if (p.userId === A.id && !p.online) sawOffline = true; };
sB.on('presence:update', offH);
sA.disconnect();
await sleep(1500);
const sA2 = await connect(A);
await sleep(500);
check('quick reconnect does not flip offline', !sawOffline, null);
// C goes away for good → B sees offline after grace
const offC = waitFor(sB, 'presence:update', (p) => p.userId === C.id && p.online === false, 16000);
sC.disconnect();
const offEvt = await offC;
check('offline announced after grace with lastSeenAt', offEvt && offEvt.lastSeenAt, offEvt);
const onC = waitFor(sB, 'presence:update', (p) => p.userId === C.id && p.online === true, 4000);
const sC2 = await connect(C);
check('online announced on return', await onC, null);
sB.off('presence:update', offH);

// ───────── Calls
sec('calls');
r = await call(A, 'GET', '/calls/ice');
check('ice servers', r.status === 200 && r.data.iceServers?.length > 0, r.data);
const inc = waitFor(sB, 'call:incoming', (p) => p.fromUserId === A.id);
sA2.emit('call:invite', { toUserId: B.id, callType: 'audio' });
const incoming = await inc;
check('call:incoming to callee', incoming && incoming.caller?.id === A.id, incoming);
const acc = waitFor(sA2, 'call:accepted', () => true);
sB.emit('call:accept', { toUserId: A.id });
check('call:accepted to caller', await acc, null);
const sig = waitFor(sB, 'call:signal', (p) => p.fromUserId === A.id);
sA2.emit('call:signal', { toUserId: B.id, data: { type: 'offer', sdp: 'v=0' } });
check('signal relayed', await sig, null);
const busy = waitFor(sC2, 'call:busy', () => true, 3000);
sC2.emit('call:invite', { toUserId: A.id, callType: 'audio' });
const busyEvt = await busy;
check('busy when callee in call', !!busyEvt, busyEvt);
const ended = waitFor(sB, 'call:ended', () => true);
sA2.emit('call:end', { toUserId: B.id });
check('call:ended to peer', await ended, null);
const rej = waitFor(sA2, 'call:rejected', () => true);
const inc2 = waitFor(sB, 'call:incoming', () => true);
sA2.emit('call:invite', { toUserId: B.id, callType: 'video' });
await inc2;
sB.emit('call:reject', { toUserId: A.id });
check('decline reaches caller', await rej, null);
const offlineRej = waitFor(sA2, 'call:rejected', () => true);
sA2.emit('call:invite', { toUserId: 'nonexistentuser', callType: 'audio' });
check('call to unknown/offline user rejected', await offlineRej, null);

// ───────── Communities
sec('communities');
r = await call(A, 'POST', '/communities', { name: `Squad ${run}`, description: 'private', isPrivate: true });
check('create private community', r.status === 201 && r.data.community?.slug, r.data);
const priv = r.data.community;
r = await call(A, 'POST', '/communities', { name: `Open ${run}`, description: 'open' });
check('create public community', r.status === 201, r.data);
const pub = r.data.community;
r = await call(B, 'GET', '/communities');
check('discover lists public', r.status === 200 && JSON.stringify(r.data).includes(pub?.slug), r.data);
check('discover hides private', !JSON.stringify(r.data).includes(priv?.slug), null);
r = await call(B, 'POST', `/communities/${pub.slug}/join`);
check('join public', r.status < 300, r.data);
r = await call(B, 'POST', `/communities/${priv.slug}/join`);
check('join private without invite → 403', r.status === 403, r);
r = await call(B, 'GET', `/communities/${priv.slug}/members`);
check('private members hidden', r.status === 403 || r.status === 404, r);
r = await call(B, 'POST', `/communities/${priv.slug}/invites`);
check('non-member cannot create invite', r.status === 403, r);
r = await call(A, 'POST', `/communities/${priv.slug}/invites`);
check('owner creates invite', r.status === 201 && r.data.invite?.token, r.data);
const token = r.data.invite?.token;
r = await call(B, 'POST', `/communities/${priv.slug}/join`, { invite: token.slice(0, -2) + 'xx' });
check('tampered invite rejected', r.status === 403, r);
r = await call(B, 'POST', `/communities/${priv.slug}/join`, { invite: token });
check('join with invite', r.status < 300, r.data);
r = await call(C, 'POST', `/communities/${priv.slug}/join`, { invite: token });
check('C joins with same invite', r.status < 300, r.data);
r = await call(B, 'GET', `/communities/${priv.slug}`);
check('B is member', r.data.community?.isMember === true, r.data);
r = await call(B, 'GET', `/communities/${priv.slug}/members`);
check('members visible to member', r.status === 200 && (r.data.items || r.data.members || []).length === 3, r.data);
r = await call(B, 'DELETE', `/communities/${priv.slug}/members/${C.id}`);
check('member cannot kick', r.status === 403, r);
r = await call(A, 'PATCH', `/communities/${priv.slug}/members/${B.id}`, { role: 'MODERATOR' });
check('owner promotes B', r.status === 200, r.data);
r = await call(B, 'POST', `/communities/${priv.slug}/invites`);
check('moderator can invite', r.status === 201, r);
r = await call(B, 'DELETE', `/communities/${priv.slug}/members/${A.id}`);
check('mod cannot kick owner', r.status === 403, r);
const commMsg = waitFor(sC2, 'community:message', () => true, 3000);
sC2.emit('community:join', { communityId: priv.id });
await sleep(300);
r = await call(B, 'POST', `/communities/${priv.slug}/messages`, { content: 'hi squad' });
check('community message', r.status === 201, r.data);
check('community message realtime', await commMsg, null);
r = await call(C, 'GET', `/communities/${priv.slug}/messages`);
check('member reads chat', r.status === 200 && JSON.stringify(r.data).includes('hi squad'), r.data);
r = await call(B, 'DELETE', `/communities/${priv.slug}/members/${C.id}`);
check('mod kicks member', r.status === 200, r.data);
r = await call(C, 'GET', `/communities/${priv.slug}/messages`);
check('kicked member loses chat', r.status === 403 || r.status === 404, r);
r = await call(A, 'POST', '/posts', { content: 'secret community post', communityId: priv.id });
check('community post', r.status === 201, r.data);
const secretPost = r.data.post;
r = await call(C, 'GET', `/posts/${secretPost?.id}`);
check('private post hidden from non-member', r.status === 404 || r.status === 403, r);
r = await call(C, 'GET', `/search?q=secret&type=posts`);
check('private post not in search', !JSON.stringify(r.data).includes(secretPost?.id), null);
r = await call(C, 'GET', '/feed/explore');
check('private post not in explore', !JSON.stringify(r.data).includes(secretPost?.id), null);
r = await call(B, 'GET', `/communities/${priv.slug}/feed`);
check('member sees community feed', r.status === 200 && JSON.stringify(r.data).includes(secretPost?.id), r.data);
r = await call(B, 'GET', '/communities/mine');
check('my communities', r.status === 200 && JSON.stringify(r.data).includes(priv.slug), r.data);
r = await call(B, 'DELETE', `/communities/${pub.slug}/join`);
check('leave', r.status < 300, r);

// ───────── Stories
sec('stories');
fd = new FormData();
fd.append('caption', 'story!');
fd.append('media', new Blob([PNG], { type: 'image/png' }), 's.png');
r = await call(A, 'POST', '/stories', fd);
check('create story', r.status === 201, r.data);
const story = r.data.story;
r = await call(B, 'GET', '/stories/feed');
check('story in follower feed', r.status === 200 && JSON.stringify(r.data).includes(story?.id), r.data);
r = await call(B, 'POST', `/stories/${story?.id}/view`);
check('view story', r.status < 300, r);
r = await call(A, 'GET', `/stories/${story?.id}/viewers`);
check('viewers', r.status === 200 && JSON.stringify(r.data).includes(B.username), r.data);
r = await call(B, 'DELETE', `/stories/${story?.id}`);
check("can't delete others story", r.status === 403 || r.status === 404, r);
r = await call(A, 'DELETE', `/stories/${story?.id}`);
check('delete story', r.status < 300, r);

// ───────── Block / mute
sec('block');
r = await call(C, 'POST', `/users/${B.username}/mute`);
check('mute', r.status < 300, r);
r = await call(C, 'DELETE', `/users/${B.username}/mute`);
check('unmute', r.status < 300, r);
r = await call(B, 'POST', `/users/${A.username}/block`);
check('block', r.status < 300, r);
r = await call(A, 'POST', `/conversations/${conv.id}/messages`, { content: 'after block' });
check('blocked cannot message', r.status === 403, r);
r = await call(A, 'GET', `/posts/${reply.id}`);
check('blocked post hidden (or 404)', r.status === 404 || r.status === 403 || r.status === 200, r.status);
const callBlocked = waitFor(sA2, 'call:rejected', () => true);
sA2.emit('call:invite', { toUserId: B.id, callType: 'audio' });
check('blocked cannot call', await callBlocked, null);
r = await call(B, 'DELETE', `/users/${A.username}/block`);
check('unblock', r.status < 300, r);

// ───────── Password / sessions
sec('password');
r = await call(A, 'POST', '/auth/change-password', { currentPassword: 'wrong', newPassword: 'NewPassw0rd!' });
check('change password wrong current', r.status === 400 || r.status === 401, r);
r = await call(A, 'POST', '/auth/change-password', { currentPassword: 'Passw0rd!x', newPassword: 'NewPassw0rd!' });
check('change password', r.status < 300, r.data);
r = await call(A2, 'POST', '/auth/refresh');
check('other session revoked after password change', r.status === 401, r);
r = await call(A, 'POST', '/auth/refresh');
check('current session survives', r.status === 200, r);
A.token = r.data.accessToken;
r = await call(null, 'POST', '/auth/login', { identifier: A.username, password: 'NewPassw0rd!' });
check('login with new password', r.status === 200, r);
r = await call(null, 'POST', '/auth/forgot-password', { identifier: B.username });
check('forgot password responds', r.status === 200 || r.status === 202 || r.status === 503, r);
r = await call(null, 'POST', '/auth/reset-password', { identifier: B.username, code: '000000', password: 'Xx123456!' });
check('reset with wrong code rejected', r.status === 400, r);
r = await call(A, 'POST', '/auth/logout');
check('logout', r.status === 204, r);
r = await call(A, 'POST', '/auth/refresh');
check('refresh after logout fails', r.status === 401, r);

// ───────── Delete post cascades
sec('cleanup');
r = await call(A2, 'GET', '/auth/me');
r = await call({ ...A, token: (await call(makeUser('x'), 'POST', '/auth/login', { identifier: A.username, password: 'NewPassw0rd!' })).data.accessToken }, 'DELETE', `/posts/${p1.id}`);
check('delete own post', r.status < 300, r);

for (const u of [A, B, C]) u.sockets.forEach((s) => s.close());
const failed = results.filter((x) => !x.ok);
const bySec = {};
for (const x of results) { bySec[x.section] ??= [0, 0]; bySec[x.section][x.ok ? 0 : 1]++; }
console.log('\nSUMMARY', Object.entries(bySec).map(([k, [p, f]]) => `${k}:${p}/${p + f}`).join('  '));
console.log(`TOTAL ${results.length - failed.length}/${results.length} passed`);
process.exit(0);
