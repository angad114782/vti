import { useEffect, useRef, useState, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import { useAuthStore } from '../store/authStore';
import { SocketContext } from './socketContextValue';

/**
 * ONE shared Socket.IO connection per browser tab.
 * All features (support, notifications, attendance, etc.) share this single connection.
 * Lifecycle: connect on login, disconnect on logout, re-auth on token refresh.
 */
export function SocketProvider({ children }: { children: ReactNode }) {
  const { accessToken } = useAuthStore();
  const socketRef = useRef<Socket | null>(null);
  const [socket, setSocket] = useState<Socket | null>(null);

  // Keep the auth store and Socket.IO handshake token synchronized after an
  // Axios refresh. This prevents reconnects with an expired access token.
  useEffect(() => {
    const onTokenRefreshed = (event: Event) => {
      const detail = (event as CustomEvent<{ accessToken?: string; refreshToken?: string }>).detail;
      if (!detail?.accessToken || !detail.refreshToken) return;
      useAuthStore.getState().setTokens(detail.accessToken, detail.refreshToken);
    };

    window.addEventListener('auth:token-refreshed', onTokenRefreshed);
    return () => window.removeEventListener('auth:token-refreshed', onTokenRefreshed);
  }, []);

  useEffect(() => {
    if (!accessToken) {
      // User logged out — disconnect and destroy
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      setSocket(null);
      return;
    }

    if (socketRef.current) {
      // Token changed (refresh) — update auth and reconnect
      socketRef.current.auth = { token: accessToken };
      socketRef.current.disconnect().connect();
      return;
    }

    // First connect
    const socket = io('/', {
      path: '/socket.io',
      auth: { token: accessToken },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 30_000,
    });

    socket.on('connect_error', (err) => {
      if (err.message !== 'UNAUTHORIZED') {
        console.warn('[socket] connect_error:', err.message);
      }
    });

    // Rule 20: on every (re)connect, dispatch an event so open modals can
    // rejoin rooms and refetch messages they may have missed while offline.
    socket.on('connect', () => {
      window.dispatchEvent(new CustomEvent('socket:reconnect'));
    });

    socketRef.current = socket;
    setSocket(socket);

    return () => {
      socket.disconnect();
      if (socketRef.current === socket) socketRef.current = null;
      setSocket((current) => current === socket ? null : current);
    };
  }, [accessToken]);

  return (
    <SocketContext.Provider value={socket}>
      {children}
    </SocketContext.Provider>
  );
}
