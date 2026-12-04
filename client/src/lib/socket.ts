import { io, Socket } from 'socket.io-client';
import { API_ORIGIN, getAccessToken } from './api';

let socket: Socket | null = null;

// Connects (or reconnects) the realtime socket using the current access token.
export function connectSocket(): Socket {
  if (socket) {
    if (!socket.connected) socket.connect();
    return socket;
  }
  socket = io(API_ORIGIN, {
    // Read the current token for each handshake, including automatic reconnects.
    auth: (callback) => callback({ token: getAccessToken() }),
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
  return socket;
}

export function getSocket(): Socket | null {
  return socket;
}

export function disconnectSocket() {
  socket?.disconnect();
  socket = null;
}
