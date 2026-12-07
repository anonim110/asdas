import { Server } from 'socket.io';
import type { Server as HttpServer } from 'http';
import { env } from '../config/env';
import { prisma } from '../config/prisma';
import { verifyAccessToken } from '../utils/jwt';
import { presenceRoom, setIO, userRoom } from './io';
import { markConversationRead } from '../services/message.service';
import { registerCallHandlers, handleCallParticipantDisconnect, resumeRingingFor } from './calls';
import {
  activityForUsers,
  addConnection,
  clearActivity,
  removeConnection,
  isOnline,
  setActivity,
} from './presence';

const MAX_WATCHED_USERS = 500;
const PAIR_CACHE_MS = 60_000;

// Short-lived cache of "may these two users interact?" answers so a burst of
// typing events doesn't hit the database every keystroke.
const pairCache = new Map<string, { ok: boolean; expires: number }>();

async function canInteract(userId: string, otherId: string): Promise<boolean> {
  const key = userId < otherId ? `${userId}|${otherId}` : `${otherId}|${userId}`;
  const cached = pairCache.get(key);
  const now = Date.now();
  if (cached && cached.expires > now) return cached.ok;

  const [userAId, userBId] = userId < otherId ? [userId, otherId] : [otherId, userId];
  const [conversation, blocked] = await Promise.all([
    prisma.conversation.findUnique({ where: { userAId_userBId: { userAId, userBId } }, select: { id: true } }),
    prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: userId, blockedId: otherId },
          { blockerId: otherId, blockedId: userId },
        ],
      },
      select: { blockerId: true },
    }),
  ]).catch(() => [null, null] as const);

  const ok = Boolean(conversation) && !blocked;
  pairCache.set(key, { ok, expires: now + PAIR_CACHE_MS });
  if (pairCache.size > 5000) {
    for (const [k, v] of pairCache) if (v.expires < now) pairCache.delete(k);
  }
  return ok;
}

// Initialises Socket.io on top of the existing HTTP server.
// Authentication: the client passes its access token via `auth.token` in the
// handshake; we verify it and attach the user id to the socket.

// Presence: delay "offline" so reconnects inside this window are invisible.
const OFFLINE_GRACE_MS = 12_000;
const pendingOffline = new Map<string, ReturnType<typeof setTimeout>>();

export function initSockets(httpServer: HttpServer): Server {
  const io = new Server(httpServer, {
    cors: { origin: env.corsOrigins, credentials: true },
    // Signalling payloads are small; cap anything bigger.
    maxHttpBufferSize: 128 * 1024,
    pingInterval: 15_000,
    pingTimeout: 20_000,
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
    const joinedCommunities = new Set<string>();
    const watchedUsers = new Set<string>();
    socket.join(userRoom(userId));

    // Presence: announce online status on the first connection for this user,
    // but only to sockets that asked about them (never a global broadcast).
    if (addConnection(userId)) {
      const pending = pendingOffline.get(userId);
      if (pending) {
        // Came back within the grace period (reload, flaky mobile network):
        // watchers never saw them go offline, so there is nothing to announce.
        clearTimeout(pending);
        pendingOffline.delete(userId);
      } else {
        io.to(presenceRoom(userId)).emit('presence:update', { userId, online: true });
      }
    }

    // Subscribe to presence for a set of users and reply with who is online.
    // Blocked users (either direction) are never revealed.
    socket.on('presence:get', async (payload: { userIds?: unknown }) => {
      const requested = Array.isArray(payload?.userIds)
        ? (payload.userIds as unknown[]).filter((id): id is string => typeof id === 'string').slice(0, 200)
        : [];
      if (!requested.length) return;

      const blocks = await prisma.block
        .findMany({
          where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
          select: { blockerId: true, blockedId: true },
        })
        .catch(() => []);
      const hidden = new Set(blocks.flatMap((b) => [b.blockerId, b.blockedId]));
      const visible = requested.filter((id) => !hidden.has(id));

      for (const id of visible) {
        if (watchedUsers.has(id)) continue;
        if (watchedUsers.size >= MAX_WATCHED_USERS) {
          const oldest = watchedUsers.values().next().value as string;
          watchedUsers.delete(oldest);
          socket.leave(presenceRoom(oldest));
        }
        watchedUsers.add(id);
        socket.join(presenceRoom(id));
      }

      const online = visible.filter(isOnline);
      socket.emit('presence:state', { requested: visible, online, activities: activityForUsers(online) });
    });

    socket.on('activity:set', ({ game }: { game?: string | null }) => {
      const normalized = typeof game === 'string' ? game.trim().slice(0, 60) : '';
      if (normalized) setActivity(userId, normalized, socket.id);
      else if (!clearActivity(userId, socket.id)) return;
      io.to(presenceRoom(userId)).emit('activity:update', { userId, game: normalized || null });
    });

    // Subscribe/unsubscribe to live engagement counts for a specific post.
    socket.on('post:subscribe', ({ postId }: { postId: string }) => {
      if (typeof postId === 'string' && postId.length < 64) socket.join(`post:${postId}`);
    });
    socket.on('post:unsubscribe', ({ postId }: { postId: string }) => {
      if (typeof postId === 'string') socket.leave(`post:${postId}`);
    });

    // Join / leave a community chat room for live group messages.
    socket.on('community:join', async ({ communityId }: { communityId: string }) => {
      if (typeof communityId !== 'string') return;
      const membership = await prisma.communityMember
        .findUnique({
          where: { communityId_userId: { communityId, userId } },
          select: { userId: true },
        })
        .catch(() => null);
      if (!membership) return;
      joinedCommunities.add(communityId);
      socket.join(`community:${communityId}`);
    });
    socket.on('community:leave', ({ communityId }: { communityId: string }) => {
      if (typeof communityId === 'string') {
        joinedCommunities.delete(communityId);
        socket.leave(`community:${communityId}`);
      }
    });
    // Typing indicator inside a community chat.
    socket.on('community:typing', ({ communityId }: { communityId: string }) => {
      if (typeof communityId === 'string' && joinedCommunities.has(communityId)) {
        socket.to(`community:${communityId}`).emit('community:typing', { communityId, userId });
      }
    });

    // Typing indicator within a DM conversation — only between two people who
    // actually have a conversation and haven't blocked each other.
    socket.on('dm:typing', async ({ toUserId }: { toUserId: string }) => {
      if (typeof toUserId !== 'string' || toUserId === userId) return;
      if (!(await canInteract(userId, toUserId))) return;
      io.to(userRoom(toUserId)).emit('dm:typing', { fromUserId: userId });
    });

    // 1:1 voice/video calls (state machine + signalling relay).
    registerCallHandlers(io, socket, userId);
    resumeRingingFor(socket, userId);

    // The mobile app reports foreground/background so the server knows when a
    // push notification is needed even though the socket is still connected.
    socket.data.background = socket.handshake.auth?.background === true;
    socket.on('app:state', (payload: { active?: unknown }) => {
      socket.data.background = payload?.active === false;
    });

    // Mark a conversation as read; notifies the other participant.
    socket.on('dm:read', async ({ conversationId }: { conversationId: string }) => {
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
      if (clearActivity(userId, socket.id)) {
        io.to(presenceRoom(userId)).emit('activity:update', { userId, game: null });
      }
      // Presence: on the user's last disconnect, persist "last seen" and
      // broadcast that they went offline.
      if (removeConnection(userId)) {
        handleCallParticipantDisconnect(io, userId);
        // Only announce "offline" if they stay away for a few seconds, so page
        // reloads and short network drops don't make the status flicker.
        const lastSeenAt = new Date();
        const timer = setTimeout(async () => {
          pendingOffline.delete(userId);
          if (isOnline(userId)) return;
          await prisma.user.update({ where: { id: userId }, data: { lastSeenAt } }).catch(() => {});
          io.to(presenceRoom(userId)).emit('presence:update', { userId, online: false, lastSeenAt });
        }, OFFLINE_GRACE_MS);
        pendingOffline.set(userId, timer);
      }
    });
  });

  setIO(io);
  return io;
}
