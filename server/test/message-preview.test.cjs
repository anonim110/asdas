const assert = require('node:assert/strict');
const test = require('node:test');

// These fixtures exercise the service without connecting to a database.
const preview = {
  id: 'message-1',
  content: 'A message',
  imageUrl: 'https://example.com/image.png',
  audioUrl: 'https://example.com/voice.ogg',
  videoNoteUrl: 'https://example.com/video.mp4',
  senderId: 'other',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  readAt: null,
  deletedAt: null,
};
const conversation = {
  id: 'conversation-1',
  userAId: 'me',
  userBId: 'other',
  userB: { id: 'other' },
  messages: [preview],
  updatedAt: preview.createdAt,
};
globalThis.prisma = {
  conversation: {
    findMany: async () => [conversation],
    findUnique: async () => conversation,
  },
  message: {
    count: async ({ where }) =>
      preview.readAt === where.readAt &&
      (!Object.hasOwn(where, 'deletedAt') || preview.deletedAt === where.deletedAt) ? 1 : 0,
  },
};
const { getConversation, listConversations } = require('../dist/services/message.service');

test('live message retains its preview and counts as unread', async () => {
  const [listed] = await listConversations('me');
  assert.equal(listed.unread, 1);
  assert.deepEqual(listed.lastMessage, preview);
});

test('deleted preview hides text and media and does not count as unread', async () => {
  preview.deletedAt = new Date('2026-01-01T00:01:00Z');
  try {
    const [listed] = await listConversations('me');
    const opened = await getConversation(conversation.id, 'me');
    for (const result of [listed, opened]) {
      assert.equal(result.unread, 0);
      assert.equal(result.lastMessage.deletedAt, preview.deletedAt);
      for (const key of ['content', 'imageUrl', 'audioUrl', 'videoNoteUrl']) {
        assert.equal(result.lastMessage[key], null);
      }
    }
  } finally {
    preview.deletedAt = null;
  }
});
