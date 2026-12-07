import { Server } from 'socket.io';

// Holds the Socket.io server instance so services can emit realtime events
// without importing the HTTP bootstrap. Set once during startup.
let io: Server | null = null;

export function setIO(server: Server) {
  io = server;
}

export function getIO(): Server {
  if (!io) throw new Error('Socket.io not initialised');
  return io;
}

// Every authenticated socket joins a personal room named `user:<id>`.
export function userRoom(userId: string): string {
  return `user:${userId}`;
}

// Clients viewing a post join `post:<id>` to receive live count updates.
export function postRoom(postId: string): string {
  return `post:${postId}`;
}

// Members viewing a community chat join `community:<id>` for live messages.
export function communityRoom(communityId: string): string {
  return `community:${communityId}`;
}

// Safe emit: a no-op if the socket layer is not ready yet (e.g. in tests).
export function emitToUser(userId: string, event: string, payload: unknown) {
  if (!io) return;
  io.to(userRoom(userId)).emit(event, payload);
}

export function emitToPost(postId: string, event: string, payload: unknown) {
  if (!io) return;
  io.to(postRoom(postId)).emit(event, payload);
}

export function emitToCommunity(communityId: string, event: string, payload: unknown) {
  if (!io) return;
  io.to(communityRoom(communityId)).emit(event, payload);
}

// Presence updates are only pushed to sockets that asked about a given user.
export function presenceRoom(userId: string): string {
  return `presence:${userId}`;
}

// Safe lookup for code that may run before the socket layer exists.
export function tryGetIO(): Server | null {
  return io;
}

// Removes all of a user's live sockets from a community chat room (used when
// they leave or lose access) so they stop receiving its messages immediately.
export function removeUserFromCommunityRoom(userId: string, communityId: string) {
  if (!io) return;
  io.in(userRoom(userId)).socketsLeave(communityRoom(communityId));
}

/**
 * True when the user has at least one live socket that is in the foreground
 * (web tabs count as foreground; the mobile app reports when it goes to the
 * background via "app:state"). Used to decide whether a push is needed.
 */
export async function hasForegroundSocket(userId: string): Promise<boolean> {
  if (!io) return false;
  try {
    const sockets = await io.in(userRoom(userId)).fetchSockets();
    return sockets.some((s) => s.data?.background !== true);
  } catch {
    return false;
  }
}
