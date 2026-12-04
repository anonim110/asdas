import { Server } from 'socket.io';
import type { Server as HttpServer } from 'http';
import { env } from '../config/env';
import { prisma } from '../config/prisma';
import { verifyAccessToken } from '../utils/jwt';
import { setIO, userRoom } from './io';
import { canSendTyping, markConversationRead } from '../services/message.service';
import { addConnection, removeConnection, isOnline } from './presence';

// Initialises Socket.io on top of the existing HTTP server.
// Authentication: the client passes its access token via `auth.token` in the
// handshake; we verify it and attach the user id to the socket.
export function initSockets(httpServer: HttpServer): Server {
  const io = new Server(httpServer, {
    cors: { origin: env.clientUrls, credentials: true },
  });

  io.use((socket, next) => {
    const token = socket.handshake.auth?.token as string | undefined;
    if (!token) return next(new Error('Authentication required'));
    try {
      socket.data.userId = verifyAccessToken(token).sub;
      next();
    } catch {
      next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.data.userId as string;
    socket.join(userRoom(userId));

    // Presence: announce online status on the first connection for this user.
    if (addConnection(userId)) {
      io.emit('presence:update', { userId, online: true });
    }

    // Reply with the current online state for a set of user ids.
    socket.on('presence:get', (payload?: { userIds?: string[] } | null) => {
      const userIds = payload?.userIds;
      const requested = Array.isArray(userIds) ? userIds.filter((id) => typeof id === 'string').slice(0, 200) : [];
      const online = requested.filter(isOnline);
      socket.emit('presence:state', { online, activities: {} });
    });

    // Subscribe/unsubscribe to live engagement counts for a specific post.
    socket.on('post:subscribe', (payload?: { postId?: string } | null) => {
      const postId = payload?.postId;
      if (typeof postId === 'string') socket.join(`post:${postId}`);
    });
    socket.on('post:unsubscribe', (payload?: { postId?: string } | null) => {
      const postId = payload?.postId;
      if (typeof postId === 'string') socket.leave(`post:${postId}`);
    });

    // Typing indicator within a DM conversation.
    let lastTypingAt = 0;
    socket.on('dm:typing', async (payload?: { toUserId?: string } | null) => {
      const toUserId = payload?.toUserId;
      if (typeof toUserId !== 'string' || !toUserId || toUserId.length > 128) return;
      const now = Date.now();
      if (now - lastTypingAt < 750) return;
      lastTypingAt = now;
      try {
        if ((await canSendTyping(userId, toUserId)) && socket.connected) {
          io.to(userRoom(toUserId)).emit('dm:typing', { fromUserId: userId });
        }
      } catch {
        // No typing preview if access is blocked or the check is unavailable.
      }
    });

    // Mark a conversation as read; notifies the other participant.
    socket.on('dm:read', async (payload?: { conversationId?: string } | null) => {
      const conversationId = payload?.conversationId;
      if (typeof conversationId !== 'string') return;
      try {
        const otherId = await markConversationRead(conversationId, userId);
        if (otherId) {
          io.to(userRoom(otherId)).emit('dm:read', { conversationId, readerId: userId });
        }
      } catch {
        // ignore invalid conversation
      }
    });

    socket.on('disconnect', async () => {
      // Presence: on the user's last disconnect, persist "last seen" and
      // broadcast that they went offline.
      if (removeConnection(userId)) {
        const lastSeenAt = new Date();
        await prisma.user.update({ where: { id: userId }, data: { lastSeenAt } }).catch(() => {});
        io.emit('presence:update', { userId, online: false, lastSeenAt });
      }
    });
  });

  setIO(io);
  return io;
}
