const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('new private chat files are available only to participants and public media is unchanged', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'murmur-dm-test-'));
  const serverRoot = path.join(__dirname, '..');
  const database = 'file:' + path.join(temp, 'fixtures.sqlite');
  const appServer = http.createServer();
  let prisma;

  try {
    await new Promise((resolve, reject) => appServer.once('error', reject).listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + appServer.address().port;
    Object.assign(process.env, {
      NODE_ENV: 'production', DESKTOP: '1', API_URL: origin, CLIENT_URL: origin,
      DATABASE_URL: database, UPLOAD_DIR: path.join(temp, 'uploads'),
      JWT_ACCESS_SECRET: 'isolated-attachment-test-access-key',
      JWT_REFRESH_SECRET: 'isolated-attachment-test-refresh-key',
      CLOUDINARY_CLOUD_NAME: '', CLOUDINARY_API_KEY: '', CLOUDINARY_API_SECRET: '',
    });
    execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'db', 'push', '--skip-generate'], {
      cwd: serverRoot, env: process.env, stdio: 'pipe',
    });
    ({ prisma } = require('../dist/config/prisma'));
    appServer.on('request', require('../dist/app').createApp());

    const api = async (route, { token, method = 'GET', body } = {}) => fetch(origin + route, {
      method,
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}),
      },
      body,
    });
    const register = async (username) => {
      const res = await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ username, displayName: username, email: username + '@example.test', password: 'LocalOnly-password10' }),
      });
      assert.equal(res.status, 201, await res.clone().text());
      return (await res.json()).accessToken;
    };
    const [sender, participant, other] = await Promise.all(['sender', 'participant', 'other'].map(register));
    const started = await api('/api/conversations', {
      method: 'POST', token: sender, body: JSON.stringify({ username: 'participant' }),
    });
    assert.equal(started.status, 201);
    const chat = (await started.json()).conversation.id;
    const messages = '/api/conversations/' + chat + '/messages';
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6wAAAABJRU5ErkJggg==', 'base64');
    const photo = () => new Blob([png], { type: 'image/png' });
    const form = new FormData();
    form.append('image', photo(), 'fixture.png');
    const posted = await api(messages, { method: 'POST', token: sender, body: form });
    assert.equal(posted.status, 201, await posted.clone().text());
    const message = (await posted.json()).message;

    for (const token of [sender, participant]) {
      const file = await api(message.imageUrl, { token });
      assert.equal(file.status, 200);
      assert.equal(file.headers.get('content-type'), 'image/png');
      assert.equal(file.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), png);
    }
    assert.equal((await api(message.imageUrl)).status, 401);
    assert.equal((await api(message.imageUrl, { token: other })).status, 404);
    const uploadId = message.imageUrl.split('/').at(-1);
    assert.equal((await api('/uploads/' + uploadId)).status, 404);

    const before = await prisma.storedUpload.count();
    const invalid = new FormData();
    invalid.append('audio', photo(), 'fixture.png');
    assert.equal((await api(messages, { method: 'POST', token: sender, body: invalid })).status, 400);
    const invalidReply = new FormData();
    invalidReply.append('image', photo(), 'fixture.png');
    invalidReply.append('replyToId', 'c123456789012345678901234');
    assert.equal((await api(messages, { method: 'POST', token: sender, body: invalidReply })).status, 400);
    assert.equal(await prisma.storedUpload.count(), before);

    const publicForm = new FormData();
    publicForm.append('content', 'Normal public post');
    publicForm.append('media', photo(), 'fixture.png');
    const publicPost = await api('/api/posts', { token: sender, method: 'POST', body: publicForm });
    assert.equal(publicPost.status, 201, await publicPost.clone().text());
    const publicUrl = (await publicPost.json()).post.media[0].url;
    const normalImage = await fetch(publicUrl);
    assert.equal(normalImage.status, 200);
    assert.deepEqual(Buffer.from(await normalImage.arrayBuffer()), png);

    // Simulate an older message whose media was already stored under a public URL.
    const legacy = await prisma.message.create({
      data: { conversationId: chat, senderId: message.senderId, imageUrl: publicUrl },
    });
    const history = await (await api(messages, { token: participant })).json();
    assert.equal(history.items.find((item) => item.id === legacy.id).imageUrl, publicUrl);
    assert.equal((await api(messages + '/' + legacy.id, { token: sender, method: 'DELETE' })).status, 204);
    assert.equal((await fetch(publicUrl)).status, 200);

    assert.equal((await api(messages + '/' + message.id, { token: sender, method: 'DELETE' })).status, 204);
    assert.equal((await api(message.imageUrl, { token: participant })).status, 404);
    assert.equal(await prisma.storedUpload.findUnique({ where: { id: uploadId } }), null);
  } finally {
    await new Promise((resolve) => appServer.close(resolve));
    await prisma?.$disconnect();
    await fs.rm(temp, { recursive: true, force: true });
  }
});
