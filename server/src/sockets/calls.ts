import type { Server, Socket } from 'socket.io';
import { prisma } from '../config/prisma';
import { hasForegroundSocket, userRoom } from './io';
import { isOnline } from './presence';
import { pushText, pushToUser, userHasPushDevices } from '../services/push.service';

// ─────────────────────────────────────────────────────────────────────────────
// Server-side state for 1:1 WebRTC calls.
//
// The server never sees media. It only relays signalling (SDP / ICE) — but it
// DOES own the call lifecycle, so that:
//   • a user can only be in one call at a time (even across several tabs),
//   • "busy" is answered by the server instead of racing between clients,
//   • signalling is only relayed between the two people actually in a call,
//   • a ringing call can never get stuck (server-side ring timeout),
//   • a call is torn down for the peer if a participant drops off for good.
// ─────────────────────────────────────────────────────────────────────────────

type CallPhase = 'ringing' | 'active';

interface CallerInfo {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  verified: boolean;
}

interface CallRecord {
  callerId: string;
  calleeId: string;
  phase: CallPhase;
  ringTimer: ReturnType<typeof setTimeout> | null;
  callType?: 'audio' | 'video';
  caller?: CallerInfo;
  /** The callee's phone was woken by a push: keep ringing while they open the app. */
  pushed?: boolean;
}

// One entry per participant, both pointing at the same record.
const calls = new Map<string, CallRecord>();
// Pending "participant went offline" checks, keyed by user id.
const dropTimers = new Map<string, ReturnType<typeof setTimeout>>();
// Sliding-window rate limits.
const inviteLog = new Map<string, number[]>();
const signalLog = new Map<string, number[]>();

const RING_TIMEOUT_MS = 50_000; // clients give up at 45s; this is the backstop
const DROP_GRACE_MS = 20_000; // tolerate brief signalling-socket reconnects
const MAX_INVITES_PER_MIN = 6;
const MAX_SIGNALS_PER_10S = 400;
const MAX_SIGNAL_BYTES = 64 * 1024;

// Keep the rate-limit maps from growing forever on a long-lived process.
setInterval(() => {
  const now = Date.now();
  for (const log of [inviteLog, signalLog]) {
    for (const [key, times] of log) {
      if (!times.some((t) => now - t < 60_000)) log.delete(key);
    }
  }
}, 5 * 60_000).unref();

function allow(log: Map<string, number[]>, key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const recent = (log.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    log.set(key, recent);
    return false;
  }
  recent.push(now);
  log.set(key, recent);
  return true;
}

function otherParty(record: CallRecord, userId: string) {
  return record.callerId === userId ? record.calleeId : record.callerId;
}

function clearRecord(record: CallRecord) {
  if (record.ringTimer) clearTimeout(record.ringTimer);
  record.ringTimer = null;
  if (calls.get(record.callerId) === record) calls.delete(record.callerId);
  if (calls.get(record.calleeId) === record) calls.delete(record.calleeId);
}

// The callee's phone got an "incoming call" push but nobody answered: replace
// it with a "missed call" notification (same tag).
function pushMissedCall(record: CallRecord) {
  if (!record.pushed || !record.caller) return;
  const caller = record.caller;
  void pushToUser(record.calleeId, (locale) => ({
    kind: 'missed-call',
    title: caller.displayName || `@${caller.username}`,
    body: pushText(locale, 'missed'),
    tag: `call-${record.callerId}`,
    url: '/messages',
  }));
}

// Ends a call from the server's side and tells whoever is still interested.
function terminate(
  io: Server,
  record: CallRecord,
  reason: 'timeout' | 'disconnected' | 'unavailable',
) {
  const wasRinging = record.phase === 'ringing';
  clearRecord(record);

  if (wasRinging) {
    pushMissedCall(record);
    // Caller hears "no answer"/"unavailable"; every callee tab stops ringing.
    io.to(userRoom(record.callerId)).emit('call:rejected', { fromUserId: record.calleeId, reason });
    io.to(userRoom(record.calleeId)).emit('call:canceled', { fromUserId: record.callerId });
  } else {
    io.to(userRoom(record.callerId)).emit('call:ended', { fromUserId: record.calleeId, reason });
    io.to(userRoom(record.calleeId)).emit('call:ended', { fromUserId: record.callerId, reason });
  }
}

function isSignalPayload(data: unknown): data is Record<string, unknown> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  try {
    return JSON.stringify(data).length <= MAX_SIGNAL_BYTES;
  } catch {
    return false;
  }
}

export function registerCallHandlers(io: Server, socket: Socket, userId: string) {
  // ── caller → callee ─────────────────────────────────────────────
  socket.on('call:invite', async (payload: { toUserId?: unknown; callType?: unknown }) => {
    const toUserId = payload?.toUserId;
    if (typeof toUserId !== 'string' || toUserId === userId) return;

    if (!allow(inviteLog, userId, MAX_INVITES_PER_MIN, 60_000)) {
      socket.emit('call:rejected', { fromUserId: toUserId, reason: 'rate-limited' });
      return;
    }
    if (calls.has(userId)) {
      socket.emit('call:rejected', { fromUserId: toUserId, reason: 'self-busy' });
      return;
    }
    if (calls.has(toUserId)) {
      socket.emit('call:busy', { fromUserId: toUserId });
      return;
    }

    // Reserve both ends immediately so two simultaneous invites cannot both
    // pass the checks above while the database lookups are in flight.
    const record: CallRecord = { callerId: userId, calleeId: toUserId, phase: 'ringing', ringTimer: null };
    calls.set(userId, record);
    calls.set(toUserId, record);

    const [userAId, userBId] = userId < toUserId ? [userId, toUserId] : [toUserId, userId];
    let blocked: unknown = null;
    let conversation: unknown = null;
    let caller: CallerInfo | null = null;
    try {
      [blocked, conversation, caller] = await Promise.all([
        prisma.block.findFirst({
          where: {
            OR: [
              { blockerId: userId, blockedId: toUserId },
              { blockerId: toUserId, blockedId: userId },
            ],
          },
          select: { blockerId: true },
        }),
        prisma.conversation.findUnique({
          where: { userAId_userBId: { userAId, userBId } },
          select: { id: true },
        }),
        prisma.user.findUnique({
          where: { id: userId },
          select: { id: true, username: true, displayName: true, avatarUrl: true, verified: true },
        }),
      ]);
    } catch {
      // fall through: treated as unavailable
    }

    // The caller may have cancelled (or been torn down) while we were checking.
    if (calls.get(userId) !== record) return;

    if (blocked || !conversation || !caller) {
      clearRecord(record);
      socket.emit('call:rejected', { fromUserId: toUserId, reason: 'unavailable' });
      return;
    }
    const callType = payload?.callType === 'video' ? 'video' : 'audio';
    record.callType = callType;
    record.caller = caller;
    const online = isOnline(toUserId);

    // Wake the callee's phone when the app is closed or in the background.
    let pushed = false;
    if (!(online && (await hasForegroundSocket(toUserId))) && (await userHasPushDevices(toUserId))) {
      const who = caller;
      pushed =
        (await pushToUser(toUserId, (locale) => ({
          kind: 'call',
          title: who.displayName || `@${who.username}`,
          body: pushText(locale, callType === 'video' ? 'videoCall' : 'voiceCall'),
          tag: `call-${userId}`,
          url: '/messages',
          ttlSeconds: Math.round(RING_TIMEOUT_MS / 1000),
          data: { callerId: userId, callType },
        }))) > 0;
    }
    if (calls.get(userId) !== record) return; // cancelled while we were sending

    if (!online && !pushed) {
      clearRecord(record);
      socket.emit('call:rejected', { fromUserId: toUserId, reason: 'offline' });
      return;
    }
    record.pushed = pushed;

    record.ringTimer = setTimeout(() => terminate(io, record, 'timeout'), RING_TIMEOUT_MS);
    io.to(userRoom(toUserId)).emit('call:incoming', { fromUserId: userId, caller, callType });
  });

  // ── callee answers ──────────────────────────────────────────────
  socket.on('call:accept', (payload: { toUserId?: unknown }) => {
    const record = calls.get(userId);
    if (!record || record.phase !== 'ringing' || record.calleeId !== userId) return;
    if (payload?.toUserId !== record.callerId) return;

    if (record.ringTimer) clearTimeout(record.ringTimer);
    record.ringTimer = null;
    record.phase = 'active';

    io.to(userRoom(record.callerId)).emit('call:accepted', { fromUserId: userId });
    // The user's other tabs stop ringing.
    socket.to(userRoom(userId)).emit('call:answered-elsewhere', { fromUserId: record.callerId });
  });

  socket.on('call:reject', (payload: { toUserId?: unknown; reason?: unknown }) => {
    const record = calls.get(userId);
    if (!record || record.phase !== 'ringing' || record.calleeId !== userId) return;
    if (payload?.toUserId !== record.callerId) return;

    clearRecord(record);
    io.to(userRoom(record.callerId)).emit('call:rejected', {
      fromUserId: userId,
      reason: payload?.reason === 'timeout' ? 'timeout' : 'declined',
    });
    socket.to(userRoom(userId)).emit('call:canceled', { fromUserId: record.callerId });
  });

  socket.on('call:cancel', (payload: { toUserId?: unknown }) => {
    const record = calls.get(userId);
    if (!record || record.phase !== 'ringing' || record.callerId !== userId) return;
    if (payload?.toUserId !== record.calleeId) return;

    clearRecord(record);
    pushMissedCall(record);
    io.to(userRoom(record.calleeId)).emit('call:canceled', { fromUserId: userId });
  });

  socket.on('call:end', (payload: { toUserId?: unknown }) => {
    const record = calls.get(userId);
    if (!record) return;
    const peerId = otherParty(record, userId);
    if (payload?.toUserId !== peerId) return;

    const wasRinging = record.phase === 'ringing';
    clearRecord(record);
    if (wasRinging && record.callerId === userId) {
      pushMissedCall(record);
      io.to(userRoom(peerId)).emit('call:canceled', { fromUserId: userId });
    } else if (wasRinging) {
      io.to(userRoom(peerId)).emit('call:rejected', { fromUserId: userId, reason: 'declined' });
      socket.to(userRoom(userId)).emit('call:canceled', { fromUserId: peerId });
    } else {
      io.to(userRoom(peerId)).emit('call:ended', { fromUserId: userId });
    }
  });

  // ── SDP offers/answers and ICE candidates ───────────────────────
  socket.on('call:signal', (payload: { toUserId?: unknown; data?: unknown }) => {
    const record = calls.get(userId);
    if (!record || record.phase !== 'active') return;
    if (payload?.toUserId !== otherParty(record, userId)) return;
    if (!isSignalPayload(payload.data)) return;
    if (!allow(signalLog, userId, MAX_SIGNALS_PER_10S, 10_000)) return;

    io.to(userRoom(otherParty(record, userId))).emit('call:signal', {
      fromUserId: userId,
      data: payload.data,
    });
  });

  // After a signalling reconnect (or an API restart that wiped our in-memory
  // state) a client whose media is still flowing asks to resume its call so
  // renegotiation (camera on, screen share…) keeps working.
  socket.on('call:resume', async (payload: { toUserId?: unknown }) => {
    const peerId = payload?.toUserId;
    if (typeof peerId !== 'string' || peerId === userId) return;

    const mine = calls.get(userId);
    if (mine) {
      // Already tracked: just confirm, or tell the client its call is gone.
      if (otherParty(mine, userId) === peerId && mine.phase === 'active') return;
      socket.emit('call:ended', { fromUserId: peerId, reason: 'disconnected' });
      return;
    }
    if (calls.has(peerId)) {
      socket.emit('call:ended', { fromUserId: peerId, reason: 'disconnected' });
      return;
    }
    if (!isOnline(peerId)) {
      socket.emit('call:ended', { fromUserId: peerId, reason: 'disconnected' });
      return;
    }

    const [userAId, userBId] = userId < peerId ? [userId, peerId] : [peerId, userId];
    const [blocked, conversation] = await Promise.all([
      prisma.block.findFirst({
        where: {
          OR: [
            { blockerId: userId, blockedId: peerId },
            { blockerId: peerId, blockedId: userId },
          ],
        },
        select: { blockerId: true },
      }),
      prisma.conversation.findUnique({ where: { userAId_userBId: { userAId, userBId } }, select: { id: true } }),
    ]).catch(() => [true, null] as const);

    if (blocked || !conversation || calls.has(userId) || calls.has(peerId)) {
      socket.emit('call:ended', { fromUserId: peerId, reason: 'disconnected' });
      return;
    }
    const record: CallRecord = { callerId: userId, calleeId: peerId, phase: 'active', ringTimer: null };
    calls.set(userId, record);
    calls.set(peerId, record);
  });
}

// Called after a socket disconnects and the presence counter was updated.
// If the user is now completely offline mid-call, wait out a short grace period
// (mobile networks flap) and then end the call for the other participant.
/**
 * A socket just connected: if this user is being called (typically they opened
 * the app from the "incoming call" push), show them the ringing call.
 */
export function resumeRingingFor(socket: Socket, userId: string) {
  const record = calls.get(userId);
  if (!record || record.phase !== 'ringing' || record.calleeId !== userId || !record.caller) return;
  const pending = dropTimers.get(userId);
  if (pending) {
    clearTimeout(pending);
    dropTimers.delete(userId);
  }
  socket.emit('call:incoming', { fromUserId: record.callerId, caller: record.caller, callType: record.callType ?? 'audio' });
}

export function handleCallParticipantDisconnect(io: Server, userId: string) {
  if (!calls.has(userId) || isOnline(userId)) return;
  const current = calls.get(userId);
  // A pushed callee closing the app keeps ringing until the ring timeout.
  if (current?.phase === 'ringing' && current.calleeId === userId && current.pushed) return;
  if (dropTimers.has(userId)) return;

  const timer = setTimeout(() => {
    dropTimers.delete(userId);
    const record = calls.get(userId);
    if (!record || isOnline(userId)) return;
    terminate(io, record, record.callerId === userId || record.phase === 'active' ? 'disconnected' : 'unavailable');
  }, DROP_GRACE_MS);
  dropTimers.set(userId, timer);
}

// Used by other parts of the server (e.g. blocking a user mid-call).
export function endCallsBetween(io: Server, a: string, b: string) {
  const record = calls.get(a);
  if (record && otherParty(record, a) === b) terminate(io, record, 'unavailable');
}
