import { io, Socket } from 'socket.io-client';
import { API_ORIGIN, getAccessToken, refreshAccessToken } from './api';

let socket: Socket | null = null;

// Connects (or reconnects) the realtime socket using the current access token.
export function connectSocket(): Socket {
  const token = getAccessToken();
  if (socket) {
    socket.auth = { token };
    if (!socket.connected) socket.connect();
    return socket;
  }
  socket = io(API_ORIGIN, {
    auth: { token },
    autoConnect: true,
    // Allow polling as a fallback so realtime still works behind proxies /
    // networks that block raw WebSocket upgrades. Socket.io upgrades to WS
    // automatically when possible.
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 800,
    reconnectionDelayMax: 5000,
    withCredentials: true,
  });
  // Refresh the auth token on every (re)connection attempt so a rotated
  // access token doesn't break the realtime session.
  socket.on('reconnect_attempt', () => {
    if (socket) socket.auth = { token: getAccessToken() };
  });
  // When the server rejects the handshake (expired access token after a long
  // disconnect), Socket.io gives up for good — realtime would stay dead until a
  // page reload. Refresh the token and reconnect ourselves instead.
  let authRetry: ReturnType<typeof setTimeout> | undefined;
  let authFailures = 0;
  socket.on('connect_error', (err) => {
    const s = socket;
    if (!s || s.active) return; // transport errors: Socket.io retries on its own
    if (!/token|auth/i.test(err.message)) return;
    clearTimeout(authRetry);
    const delay = Math.min(30_000, 1_000 * 2 ** authFailures++);
    authRetry = setTimeout(() => {
      refreshAccessToken()
        .then((token) => {
          if (socket !== s) return;
          s.auth = { token };
          s.connect();
        })
        .catch(() => undefined); // refresh failed → the auth layer logs the user out
    }, delay);
  });
  socket.on('connect', () => {
    authFailures = 0;
    // Mobile app: the server needs to know we're visible (otherwise it pushes).
    socket?.emit('app:state', { active: document.visibilityState !== 'hidden' });
  });
  // Coming back to the tab / app: make sure we're connected.
  const wake = () => {
    if (document.visibilityState === 'visible' && socket && !socket.connected) {
      socket.auth = { token: getAccessToken() };
      socket.connect();
    }
  };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  return socket;
}

export function getSocket(): Socket | null {
  return socket;
}

export function disconnectSocket() {
  socket?.disconnect();
  socket = null;
}
