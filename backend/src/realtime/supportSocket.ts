import { z } from 'zod';
import type { Server as HttpServer } from 'http';
import { Server, type Socket } from 'socket.io';
import SupportTicket from '../models/SupportTicket';
import SupportComment from '../models/SupportComment';
import SupportReadCursor from '../models/SupportReadCursor';
import User from '../models/User';
import { createNotifications } from '../notifications/service';
import { type JwtPayload } from '../utils/jwt';
import { authenticateSocket } from './socket.auth';
import { checkRateLimit, clearSocketLimits } from './socket.ratelimit';
import { supportPublisher } from './socket.publisher';

// ── Payload schemas (Zod) ──────────────────────────────────────────────────────
const objectId    = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid ObjectId');
const joinSchema  = z.object({ ticketId: objectId });
const leaveSchema = z.object({ ticketId: objectId });
const typingSchema = z.object({ ticketId: objectId, isTyping: z.boolean() });
const readSchema  = z.object({ ticketId: objectId });
const deliveredSchema = z.object({ ticketId: objectId, commentId: objectId });
const sendSchema  = z.object({
  ticketId:        objectId,
  clientMessageId: z.string().uuid('clientMessageId must be a valid UUID'),
  body:            z.string().trim().min(1).max(5000),
});

// ── Typed ACK responses ────────────────────────────────────────────────────────
type Ack    = { ok: true; comment?: unknown } | { ok: false; code: string; message: string };
const fail  = (code: string, message: string): Ack => ({ ok: false, code, message });

// ── Authorization ──────────────────────────────────────────────────────────────
const participantRoles = new Set([
  'SUPER_ADMIN', 'COMPANY_ADMIN', 'HR', 'FINANCE', 'MANAGER', 'SUPERVISOR', 'EMPLOYEE',
]);

async function canAccessTicket(auth: JwtPayload, ticketId: string): Promise<false | { ticket: any }> {
  if (!participantRoles.has(auth.role)) return false;
  const ticket = await SupportTicket.findById(ticketId)
    .select('companyId userId status')
    .lean();
  if (!ticket || ticket.status === 'CLOSED') return false;
  if (auth.role === 'SUPER_ADMIN') return { ticket };
  if (String(ticket.companyId) !== String(auth.companyId)) return false;
  const ownOnly = ['EMPLOYEE', 'FINANCE', 'MANAGER', 'SUPERVISOR'].includes(auth.role);
  if (ownOnly && String(ticket.userId) !== auth.userId) return false;
  return { ticket };
}

/** Room membership = already passed canAccessTicket. Use as fast auth shortcut for ephemeral events. */
function isInTicketRoom(socket: Socket, ticketId: string): boolean {
  return socket.rooms.has(`support:${ticketId}`);
}

// ── Rule 19: In-memory presence — Map<userId, Set<socketId>> ──────────────────
// A user is ONLINE if their Set is non-empty.
// Supports multiple tabs / devices / reconnects correctly.
// Never written to MongoDB on every event.
const presence = new Map<string, Set<string>>();

function presenceJoin(userId: string, socketId: string): void {
  if (!presence.has(userId)) presence.set(userId, new Set());
  presence.get(userId)!.add(socketId);
}

/** Returns 'offline' when this was the user's last connection. */
function presenceLeave(userId: string, socketId: string): 'online' | 'offline' {
  const sockets = presence.get(userId);
  if (!sockets) return 'offline';
  sockets.delete(socketId);
  if (sockets.size === 0) {
    presence.delete(userId);
    return 'offline';
  }
  return 'online';
}

export function isUserOnline(userId: string): boolean {
  return (presence.get(userId)?.size ?? 0) > 0;
}

// ── Rule 16/17: Read cursor — ONE update per participant per conversation ───────
// Never update each message individually. Advance a cursor to the latest message.
const pendingReads = new Map<string, ReturnType<typeof setTimeout>>(); // `${userId}:${ticketId}`

function scheduleRead(auth: JwtPayload, ticketId: string): void {
  const key = `${auth.userId}:${ticketId}`;
  clearTimeout(pendingReads.get(key));
  pendingReads.set(
    key,
    setTimeout(() => {
      pendingReads.delete(key);
      void processReadCursor(auth, ticketId);
    }, 500), // Rule 17: debounce — send once, not per visible message
  );
}

async function processReadCursor(auth: JwtPayload, ticketId: string): Promise<void> {
  // Find the latest message in this ticket from someone else
  const latest = await SupportComment.findOne({
    ticketId,
    authorId: { $ne: auth.userId },
  })
    .select('_id createdAt')
    .sort({ createdAt: -1 })
    .lean();

  if (!latest) return;

  // One upsert = progress through ALL messages up to this point
  await SupportReadCursor.findOneAndUpdate(
    { ticketId, userId: auth.userId },
    {
      $set: {
        lastReadMessageId:      latest._id,
        lastReadAt:             (latest as any).createdAt,
        lastDeliveredMessageId: latest._id,
        lastDeliveredAt:        (latest as any).createdAt,
      },
    },
    { upsert: true },
  );

  // Emit ONE cursor event that covers all messages up to latest
  // Rule 17: lastReadMessageId = message103 (not 100 individual receipts)
  supportPublisher.readCursor(ticketId, {
    userId:            auth.userId,
    lastReadMessageId: String(latest._id),
    lastReadAt:        ((latest as any).createdAt as Date)?.toISOString?.() ?? new Date().toISOString(),
    lastDeliveredMessageId: String(latest._id),
    lastDeliveredAt:        ((latest as any).createdAt as Date)?.toISOString?.() ?? new Date().toISOString(),
  });
}

/** Advance delivery only after the authenticated recipient receives a notification. */
async function processDeliveryCursor(auth: JwtPayload, ticketId: string, commentId: string): Promise<void> {
  const access = await canAccessTicket(auth, ticketId);
  if (!access) return;

  await advanceDeliveryCursor(ticketId, auth.userId, commentId);
}

/**
 * Advance delivery for an authenticated online user. This is intentionally a
 * cursor write, not a per-message receipt write, and is safe to retry.
 */
async function advanceDeliveryCursor(ticketId: string, userId: string, commentId: string): Promise<void> {
  if (!isUserOnline(userId)) return;

  const comment = await SupportComment.findOne({
    _id: commentId,
    ticketId,
    authorId: { $ne: userId },
  }).select('_id createdAt').lean();
  if (!comment) return;

  const current = await SupportReadCursor.findOne({ ticketId, userId })
    .select('lastDeliveredAt')
    .lean();
  if (current?.lastDeliveredAt && current.lastDeliveredAt >= (comment as any).createdAt) return;

  await SupportReadCursor.findOneAndUpdate(
    { ticketId, userId },
    {
      $set: {
        lastDeliveredMessageId: comment._id,
        lastDeliveredAt: (comment as any).createdAt,
      },
    },
    { upsert: true },
  );

  supportPublisher.deliveryCursor(ticketId, {
    userId,
    lastDeliveredMessageId: String(comment._id),
    lastDeliveredAt: ((comment as any).createdAt as Date)?.toISOString?.() ?? new Date().toISOString(),
  });
}

// ── Rule 20: Pending delivery sweep on connect ─────────────────────────────────
// On reconnect: sweep missed deliveries. MongoDB is the source of truth.
async function deliverPendingOnConnect(auth: JwtPayload): Promise<void> {
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const ticketFilter: Record<string, unknown> = {
    status: { $ne: 'CLOSED' },
    updatedAt: { $gte: thirtyDaysAgo },
  };
  if (auth.role !== 'SUPER_ADMIN') {
    if (!auth.companyId) return;
    ticketFilter.companyId = auth.companyId;
    if (['EMPLOYEE', 'FINANCE', 'MANAGER', 'SUPERVISOR'].includes(auth.role)) {
      ticketFilter.userId = auth.userId;
    }
  }

  // Cap at 50 tickets to avoid full-collection scans for SUPER_ADMIN
  const tickets = await SupportTicket.find(ticketFilter).select('_id').limit(50).lean();
  if (!tickets.length) return;

  // For each ticket, find the user's current delivery cursor
  const ticketIds = tickets.map((t) => t._id);
  const cursors   = await SupportReadCursor.find({ ticketId: { $in: ticketIds }, userId: auth.userId })
    .select('ticketId lastDeliveredAt')
    .lean();

  const cursorMap = new Map(cursors.map((c) => [String(c.ticketId), (c as any).lastDeliveredAt as Date | null]));

  for (const ticket of tickets) {
    const tid             = String(ticket._id);
    const lastDeliveredAt = cursorMap.get(tid) ?? null;

    // Find the latest undelivered message
    const latestFilter: Record<string, unknown> = {
      ticketId:  ticket._id,
      authorId:  { $ne: auth.userId },
    };
    if (lastDeliveredAt) latestFilter.createdAt = { $gt: lastDeliveredAt };

    const latest = await SupportComment.findOne(latestFilter)
      .select('_id createdAt')
      .sort({ createdAt: -1 })
      .lean();

    if (!latest) continue;

    // Advance delivery cursor in one write
    await SupportReadCursor.findOneAndUpdate(
      { ticketId: ticket._id, userId: auth.userId },
      {
        $set: {
          lastDeliveredMessageId: latest._id,
          lastDeliveredAt:        (latest as any).createdAt,
        },
      },
      { upsert: true },
    );

    supportPublisher.deliveryCursor(tid, {
      userId: auth.userId,
      lastDeliveredMessageId: String(latest._id),
      lastDeliveredAt: ((latest as any).createdAt as Date)?.toISOString?.() ?? new Date().toISOString(),
    });
  }
}

// ── Notification helper ────────────────────────────────────────────────────────
async function notifyRecipientsLegacy(
  auth: JwtPayload,
  ticket: { _id: any; ticketNo: string; userId: any; companyId: any },
  comment: { _id: any; body: string },
): Promise<void> {
  const recipientIds: string[] =
    auth.role === 'SUPER_ADMIN'
      ? [String(ticket.userId)]
      : (await User.find({ role: 'SUPER_ADMIN', isActive: true }).select('_id').lean()).map((u) => String(u._id));
  await createNotifications({
    eventType: 'support.ticket.reply',
    category: 'SUPPORT',
    title: `New reply on ${ticket.ticketNo}`,
    message: `${auth.role === 'SUPER_ADMIN' ? 'Support' : 'Customer'}: ${comment.body.slice(0, 120)}`,
    recipientIds: recipientIds.filter((id) => id !== auth.userId),
    eventKey: `support:reply:${comment._id}`,
    groupKey: `SupportTicket:${ticket._id}`,
    entityType: 'SupportTicket',
    entityId: ticket._id,
    commentId: comment._id,
    companyId: ticket.companyId,
    action: { type: 'support.ticket.open' },
  });
  await Promise.all(
    recipientIds
      .filter((recipientId) => recipientId !== auth.userId && isUserOnline(recipientId))
      .map((recipientId) => advanceDeliveryCursor(String(ticket._id), recipientId, String(comment._id))),
  );
}

// ── Main server init ───────────────────────────────────────────────────────────
export function initRealtimeServer(server: HttpServer, origin: string | string[]): Server {
  const io = new Server(server, {
    cors: { origin, credentials: true },
    pingInterval: 25_000,
    pingTimeout:  20_000,
  });

  supportPublisher.init(io);
  io.use(authenticateSocket);

  io.on('connection', (socket) => {
    const auth = socket.data.auth as JwtPayload;

    // Rule 19: join presence
    presenceJoin(auth.userId, socket.id);
    socket.join(`user:${auth.userId}`);

    // Rule 20: sweep missed deliveries on (re)connect
    void deliverPendingOnConnect(auth).catch(() => undefined);

    // ── support:join ─────────────────────────────────────────────────────
    socket.on('support:join', async (payload: unknown, ack?: (r: Ack) => void) => {
      const parsed = joinSchema.safeParse(payload);
      if (!parsed.success) return ack?.(fail('INVALID_PAYLOAD', 'Invalid payload'));
      if (!checkRateLimit(socket.id, 'support:join', 10, 60_000)) {
        return ack?.(fail('RATE_LIMITED', 'Too many join attempts'));
      }

      const { ticketId } = parsed.data;
      const access = await canAccessTicket(auth, ticketId);
      if (!access) return ack?.(fail('FORBIDDEN', 'You cannot access this conversation'));

      socket.join(`support:${ticketId}`);
      ack?.({ ok: true });

      // Rule 17: debounced cursor update (not per message)
      scheduleRead(auth, ticketId);

      // Rule 19: broadcast presence to room
      supportPublisher.userPresence(ticketId, { userId: auth.userId, online: true });
    });

    // ── support:leave ─────────────────────────────────────────────────────
    socket.on('support:leave', (payload: unknown) => {
      const parsed = leaveSchema.safeParse(payload);
      if (!parsed.success) return;
      const { ticketId } = parsed.data;
      socket.leave(`support:${ticketId}`);
      // Rule 19: broadcast offline to room when leaving
      supportPublisher.userPresence(ticketId, { userId: auth.userId, online: false });
    });

    // ── support:typing ────────────────────────────────────────────────────
    // Rule 18: No DB call. No storage. Volatile emit (fire-and-forget).
    // Trust room membership for auth.
    socket.on('support:typing', (payload: unknown) => {
      const parsed = typingSchema.safeParse(payload);
      if (!parsed.success) return;
      const { ticketId, isTyping } = parsed.data;
      if (!isInTicketRoom(socket, ticketId)) return;
      if (!checkRateLimit(socket.id, 'support:typing', 30, 10_000)) return;
      // Volatile: ephemeral, no guarantee. Rule 18: never stored.
      socket.volatile.to(`support:${ticketId}`).emit('support:typing', {
        ticketId,
        userId: auth.userId,
        isTyping,
      });
    });

    // Delivery is distinct from read: receiving a notification is enough for one tick.
    socket.on('support:delivered', (payload: unknown) => {
      const parsed = deliveredSchema.safeParse(payload);
      if (!parsed.success) return;
      if (!checkRateLimit(socket.id, 'support:delivered', 30, 10_000)) return;
      void processDeliveryCursor(auth, parsed.data.ticketId, parsed.data.commentId).catch(() => undefined);
    });

    // ── support:read ──────────────────────────────────────────────────────
    // Rule 16/17: Trigger a CURSOR update (one write covers all messages).
    // Server-side 500ms debounce prevents redundant DB writes.
    socket.on('support:read', (payload: unknown, ack?: (result: Ack) => void) => {
      const parsed = readSchema.safeParse(payload);
      if (!parsed.success) return ack?.(fail('INVALID_PAYLOAD', 'Invalid payload'));
      const { ticketId } = parsed.data;
      if (!checkRateLimit(socket.id, 'support:read', 10, 10_000)) return ack?.(fail('RATE_LIMITED', 'Too many read updates'));
      void (async () => {
        // A notification can be read without opening the conversation modal.
        // Room membership is sufficient for an open conversation; otherwise
        // re-authorize this one receipt against the tenant-scoped ticket.
        if (!isInTicketRoom(socket, ticketId) && !await canAccessTicket(auth, ticketId)) {
          ack?.(fail('FORBIDDEN', 'You cannot access this conversation'));
          return;
        }
        scheduleRead(auth, ticketId);
        ack?.({ ok: true });
      })().catch(() => ack?.(fail('INTERNAL_ERROR', 'Could not record read state')));
    });

    // ── support:message:send ──────────────────────────────────────────────
    // Rule: Persist BEFORE broadcasting. Idempotent via clientMessageId.
    socket.on('support:message:send', async (payload: unknown, ack?: (r: Ack) => void) => {
      const parsed = sendSchema.safeParse(payload);
      if (!parsed.success) {
        return ack?.(fail('INVALID_PAYLOAD', parsed.error.issues[0]?.message ?? 'Invalid payload'));
      }
      if (!checkRateLimit(socket.id, 'support:message:send', 20, 60_000)) {
        return ack?.(fail('RATE_LIMITED', 'Too many messages. Please slow down.'));
      }

      const { ticketId, clientMessageId, body } = parsed.data;
      if (!isInTicketRoom(socket, ticketId)) return ack?.(fail('FORBIDDEN', 'Join the conversation first'));

      const ticket = await SupportTicket.findById(ticketId)
        .select('status companyId userId ticketNo')
        .lean();
      if (!ticket) return ack?.(fail('NOT_FOUND', 'Ticket not found'));
      if (ticket.status === 'CLOSED') return ack?.(fail('TICKET_CLOSED', 'This ticket is closed'));

      try {
        // Idempotent upsert — duplicate sends return the original comment
        let comment: any = await SupportComment.findOne({ authorId: auth.userId, clientMessageId }).lean();
        if (!comment) {
          comment = await SupportComment.create({
            ticketId,
            authorId: auth.userId,
            clientMessageId,
            body,
            isInternal: false,
          });
        }

        const populated: any = await SupportComment.findById(comment._id)
          .populate('authorId', 'id name email role');
        const commentPayload = populated?.toJSON?.() ?? populated?.toObject?.() ?? populated;

        // 1. Persist first — Rule: persist before emit
        supportPublisher.commentCreated(ticketId, commentPayload);
        // 2. ACK sender with persisted comment
        ack?.({ ok: true, comment: commentPayload });
        // 3. Notify recipients (non-blocking)
        void notifyRecipientsLegacy(auth, ticket as any, comment).catch(() => undefined);
      } catch (error: any) {
        if (error.code === 11000) {
          // Duplicate clientMessageId — return existing
          const existing: any = await SupportComment.findOne({ authorId: auth.userId, clientMessageId })
            .populate('authorId', 'id name email role')
            .lean();
          return ack?.({ ok: true, comment: existing });
        }
        console.error('[socket:message:send]', { socketId: socket.id, userId: auth.userId, error: error.message });
        ack?.(fail('INTERNAL_ERROR', 'Failed to send message'));
      }
    });

    // ── disconnect ────────────────────────────────────────────────────────
    socket.on('disconnect', async () => {
      clearSocketLimits(socket.id);

      // Rule 19: update presence; broadcast offline only when last socket disconnects
      const status = presenceLeave(auth.userId, socket.id);
      if (status === 'offline') {
        // Optional: persist lastSeenAt when final connection drops
        void User.updateOne({ _id: auth.userId }, { $set: { lastSeenAt: new Date() } })
          .catch(() => undefined);

        // Broadcast offline to all support rooms this socket was in
        for (const room of socket.rooms) {
          if (room.startsWith('support:')) {
            const ticketId = room.slice('support:'.length);
            supportPublisher.userPresence(ticketId, { userId: auth.userId, online: false });
          }
        }
      }
    });
  });

  return io;
}

// ── Compat exports for REST controller ────────────────────────────────────────
export const emitSupportComment      = (ticketId: string, comment: unknown) => supportPublisher.commentCreated(ticketId, comment);
export const emitSupportTicketUpdate = (ticketId: string, ticket: unknown)  => supportPublisher.ticketUpdated(ticketId, ticket);
export const emitUserNotification    = (userId: string, notification: unknown) => supportPublisher.userNotification(userId, notification);
