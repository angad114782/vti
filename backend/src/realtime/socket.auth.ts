import type { Socket } from 'socket.io';
import { verifyAccessToken, type JwtPayload } from '../utils/jwt';
import User from '../models/User';

/**
 * Socket.IO authentication middleware.
 * Verifies the JWT from handshake auth, checks session version,
 * and stores the decoded payload on socket.data.auth.
 * Never trusts any identity provided in event payloads.
 */
export async function authenticateSocket(socket: Socket, next: (err?: Error) => void): Promise<void> {
  try {
    const token = socket.handshake.auth?.token;
    if (typeof token !== 'string' || !token) return next(new Error('UNAUTHORIZED'));
    const auth = verifyAccessToken(token);
    const user = await User.findById(auth.userId).select('isActive sessionVersion').lean();
    if (!user?.isActive || Number(user.sessionVersion ?? 0) !== Number(auth.sessionVersion ?? 0)) {
      return next(new Error('UNAUTHORIZED'));
    }
    socket.data.auth = auth as JwtPayload;
    next();
  } catch {
    next(new Error('UNAUTHORIZED'));
  }
}
