import type { Server } from 'socket.io';

let io: Server | null = null;

/**
 * Centralized realtime publisher.
 * Call init() once after the Socket.IO server is created.
 * Use these methods everywhere instead of scattering io.to(...).emit() calls.
 * Designed to remain easy to migrate to Redis pub/sub when horizontal scaling requires it.
 */
export const supportPublisher = {
  init(server: Server): void {
    io = server;
  },

  /** Broadcast a new comment to everyone in the ticket room. */
  commentCreated(ticketId: string, comment: unknown): void {
    io?.to(`support:${ticketId}`).emit('support:comment', { ticketId, comment });
  },

  /** Broadcast a ticket status/priority/assignment change to the ticket room. */
  ticketUpdated(ticketId: string, ticket: unknown): void {
    io?.to(`support:${ticketId}`).emit('support:ticket-updated', { ticketId, ticket });
  },

  /** Send a notification directly to a specific user's room. */
  userNotification(userId: string, notification: unknown): void {
    io?.to(`user:${userId}`).emit('notification:created', notification);
  },

  /** Broadcast delivery/read receipt updates to the ticket room. */
  receipt(
    ticketId: string,
    payload: { field: 'deliveredTo' | 'readBy'; userId: string; commentIds: string[] },
  ): void {
    io?.to(`support:${ticketId}`).emit('support:receipt', { ticketId, ...payload });
  },

  /**
   * Rule 16/17: Emit a single cursor update representing all messages up to lastReadMessageId.
   * One event covers N messages — never emit one receipt per message.
   */
  readCursor(
    ticketId: string,
    payload: {
      userId: string;
      lastReadMessageId: string;
      lastReadAt: string;
      lastDeliveredMessageId?: string;
      lastDeliveredAt?: string;
    },
  ): void {
    io?.to(`support:${ticketId}`).emit('support:read:cursor', { ticketId, ...payload });
  },

  /** Emit delivery progress without implying that the recipient opened the conversation. */
  deliveryCursor(
    ticketId: string,
    payload: { userId: string; lastDeliveredMessageId: string; lastDeliveredAt: string },
  ): void {
    io?.to(`support:${ticketId}`).emit('support:delivered:cursor', { ticketId, ...payload });
  },

  /**
   * Rule 19: Broadcast presence change to the ticket room.
   */
  userPresence(ticketId: string, payload: { userId: string; online: boolean }): void {
    io?.to(`support:${ticketId}`).emit('support:presence', { ticketId, ...payload });
  },
};
