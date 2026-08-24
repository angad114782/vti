import { Response } from 'express';
import SupportTicket from '../models/SupportTicket';
import SupportComment from '../models/SupportComment';
import SupportReadCursor from '../models/SupportReadCursor';
import Company from '../models/Company';
import User from '../models/User';
import { AuthRequest } from '../middleware/auth.middleware';
import { escapeRegex, clampLimit } from '../utils/query';
import { getAuth } from '../utils/authContext';
import { getCompanyReference } from '../utils/companyReference';
import { logActivity } from '../utils/activity';
import { nextSupportTicketNumber } from '../utils/ticketNumber';
import { supportPublisher } from '../realtime/socket.publisher';
import { createNotifications } from '../notifications/service';

const managementRoles = new Set(['SUPER_ADMIN', 'COMPANY_ADMIN', 'HR']);
const companyScope = (req: AuthRequest) =>
  req.user?.role === 'SUPER_ADMIN' ? {} : { companyId: req.user?.companyId };
const populateTicket = (query: any) =>
  query
    .populate('userId', 'id name email role')
    .populate('assignedTo', 'id name email role')
    .populate('companyId', 'id name companyCode');

type CommentCursor = { createdAt: string; id: string };

function encodeCommentCursor(comment: { _id: unknown; createdAt: Date }): string {
  return Buffer.from(JSON.stringify({
    createdAt: comment.createdAt.toISOString(),
    id: String(comment._id),
  })).toString('base64url');
}

function decodeCommentCursor(value: unknown): CommentCursor | null {
  if (typeof value !== 'string' || value.length > 256) return null;
  try {
    const cursor = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as CommentCursor;
    if (!/^[a-f\d]{24}$/i.test(cursor.id) || Number.isNaN(new Date(cursor.createdAt).getTime())) return null;
    return cursor;
  } catch {
    return null;
  }
}

export const getTickets = async (req: AuthRequest, res: Response): Promise<void> => {
  const auth = getAuth(req);
  const page  = Math.max(1, parseInt(String(req.query.page ?? '1'), 10) || 1);
  const limit = clampLimit(req.query.limit as string | undefined, 20);
  const skip  = (page - 1) * limit;

  const where: Record<string, any> = { ...companyScope(req) };
  if (['EMPLOYEE', 'FINANCE', 'MANAGER', 'SUPERVISOR'].includes(auth.role)) where.userId = auth.userId;
  if (auth.role === 'SUPER_ADMIN' && req.query.company && req.query.company !== 'ALL') where.companyId = req.query.company;
  if (req.query.status && req.query.status !== 'ALL') where.status = req.query.status;
  if (req.query.priority && req.query.priority !== 'ALL') where.priority = req.query.priority;
  if (req.query.search) {
    const re = escapeRegex(String(req.query.search));
    where.$or = [{ ticketNo: re }, { ticketNoSearch: re }, { subject: re }, { subjectSearch: re }, { category: re }, { categorySearch: re }];
  }

  const [tickets, total, open, inProgress, resolved] = await Promise.all([
    populateTicket(SupportTicket.find(where).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit)),
    SupportTicket.countDocuments(where),
    SupportTicket.countDocuments({ ...companyScope(req), status: 'PENDING' }),
    SupportTicket.countDocuments({ ...companyScope(req), status: 'IN_PROGRESS' }),
    SupportTicket.countDocuments({ ...companyScope(req), status: 'RESOLVED' }),
  ]);

  res.json({ tickets, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) }, stats: { total, open, inProgress, resolved } });
};

export const getTicket = async (req: AuthRequest, res: Response): Promise<void> => {
  const auth  = getAuth(req);
  const where: Record<string, any> = { _id: req.params.id, ...companyScope(req) };
  if (['EMPLOYEE', 'FINANCE', 'MANAGER', 'SUPERVISOR'].includes(auth.role)) where.userId = auth.userId;
  const ticket = await populateTicket(SupportTicket.findOne(where));
  if (!ticket) { res.status(404).json({ message: 'Ticket not found' }); return; }
  res.json(ticket);
};

export const createTicket = async (req: AuthRequest, res: Response): Promise<void> => {
  const auth = getAuth(req);
  const { category, subject, description, priority } = req.body as Record<string, string>;
  const companyId = auth.role === 'SUPER_ADMIN' ? req.body.companyId : auth.companyId;
  if (!companyId || !category?.trim() || !subject?.trim() || !description?.trim()) {
    res.status(400).json({ message: 'Company, category, subject, and description are required' }); return;
  }
  if (auth.role === 'SUPER_ADMIN' && !await Company.exists({ _id: companyId, isDeleted: { $ne: true } })) {
    res.status(404).json({ message: 'Company not found' }); return;
  }
  const ticket = await SupportTicket.create({
    ticketNo: await nextSupportTicketNumber(),
    userId: auth.userId,
    companyId,
    category: category.trim(),
    subject: subject.trim(),
    description: description.trim(),
    priority: (priority ?? 'MEDIUM') as any,
  });
  logActivity(req, `Created support ticket ${ticket.ticketNo}: ${ticket.subject}`, 'Support');
  const recipients = await User.find({ role: 'SUPER_ADMIN', isActive: true }).select('_id').lean();
  void createNotifications({
    eventType: 'support.ticket.created',
    category: 'SUPPORT',
    title: `New support ticket ${ticket.ticketNo}`,
    message: `${ticket.subject} was submitted for support.`,
    recipientIds: recipients.map((user) => String(user._id)),
    eventKey: `support:ticket-created:${ticket._id}`,
    groupKey: `SupportTicket:${ticket._id}`,
    entityType: 'SupportTicket',
    entityId: ticket._id,
    companyId,
    action: { type: 'support.ticket.open' },
  }).catch(() => undefined);
  res.status(201).json(await populateTicket(SupportTicket.findById(ticket._id)));
};

export const updateTicket = async (req: AuthRequest, res: Response): Promise<void> => {
  const auth = getAuth(req);
  const existing = await SupportTicket.findOne({ _id: req.params.id, ...companyScope(req) });
  if (!existing || !managementRoles.has(auth.role)) {
    res.status(404).json({ message: 'Ticket not found or not permitted' }); return;
  }
  const { status, priority, assignedTo } = req.body as { status?: string; priority?: string; assignedTo?: string };
  const statusChanged = Boolean(status && existing.status !== status);
  const update: Record<string, unknown> = {};
  if (status) {
    update.status = status;
    if (status === 'RESOLVED') update.resolvedAt = new Date();
    if (status === 'CLOSED') update.closedAt = new Date();
  }
  if (priority) update.priority = priority;
  if (assignedTo !== undefined) update.assignedTo = assignedTo || null;

  const ticket = await populateTicket(SupportTicket.findOneAndUpdate(
    { _id: existing._id, ...(statusChanged ? { status: existing.status } : {}) },
    { $set: update, ...(statusChanged ? { $inc: { statusRevision: 1 } } : {}) },
    { returnDocument: 'after' },
  ));
  logActivity(req, `Updated support ticket ${existing.ticketNo}`, 'Support');
  supportPublisher.ticketUpdated(existing._id.toString(), ticket);
  if (statusChanged && existing.userId) {
    void createNotifications({
      eventType: 'support.ticket.status',
      category: 'SUPPORT',
      title: `Ticket ${existing.ticketNo} status updated`,
      message: `Your support ticket is now ${String(status).replace('_', ' ').toLowerCase()}.`,
      recipientIds: [String(existing.userId)],
      eventKey: `support:status:${existing._id}:${status}:${(ticket as any)?.statusRevision ?? Date.now()}`,
      groupKey: `SupportTicket:${existing._id}`,
      entityType: 'SupportTicket',
      entityId: existing._id,
      companyId: existing.companyId,
      metadata: { status },
      action: { type: 'support.ticket.open' },
    }).catch(() => undefined);
  }
  res.json(ticket);
};

/**
 * GET /:id/comments
 * Supports cursor-based pagination:
 *   ?limit=30              → latest 30 messages
 *   ?before=<commentId>    → 30 messages older than that ID (scroll-up)
 */
export const getComments = async (req: AuthRequest, res: Response): Promise<void> => {
  const auth = getAuth(req);
  const ticket = await SupportTicket.findOne({
    _id: req.params.id,
    ...companyScope(req),
    ...(['EMPLOYEE', 'FINANCE', 'MANAGER', 'SUPERVISOR'].includes(auth.role) ? { userId: auth.userId } : {}),
  }).select('_id');
  if (!ticket) { res.status(404).json({ message: 'Ticket not found' }); return; }

  const limit  = Math.min(Math.max(parseInt(String(req.query.limit ?? '50'), 10) || 50, 1), 100);
  const before = decodeCommentCursor(req.query.before);

  const filter: Record<string, any> = {
    ticketId: ticket._id,
    ...(auth.role !== 'SUPER_ADMIN' ? { isInternal: false } : {}),
  };
  // A stable tuple cursor prevents duplicate or skipped messages when several
  // comments share a createdAt timestamp.
  if (before) {
    const createdAt = new Date(before.createdAt);
    filter.$or = [
      { createdAt: { $lt: createdAt } },
      { createdAt, _id: { $lt: before.id } },
    ];
  }

  const comments = await SupportComment.find(filter)
    .populate('authorId', 'id name email role')
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit + 1) // fetch one extra to determine hasMore
    .lean();

  const hasMore    = comments.length > limit;
  const ordered    = comments.slice(0, limit).reverse(); // oldest → newest for UI
  const nextCursor = hasMore && ordered[0] ? encodeCommentCursor(ordered[0] as any) : null;
  const serializedComments = ordered.map((comment: any) => ({
    ...comment,
    id: String(comment._id),
    _id: undefined,
    // lean() bypasses the User model's toJSON transform, so expose a stable
    // author ID explicitly. Receipt cursors use this same string identifier.
    authorId: comment.authorId ? {
      id: String(comment.authorId._id ?? comment.authorId.id),
      name: comment.authorId.name,
      role: comment.authorId.role,
    } : undefined,
  }));

  // Rule 16: return read cursors so frontend can display receipts without per-message arrays
  const readCursors = await SupportReadCursor.find({ ticketId: ticket._id })
    .select('userId lastReadMessageId lastReadAt lastDeliveredMessageId lastDeliveredAt')
    .lean();

  res.json({
    comments: serializedComments,
    hasMore,
    nextCursor,
    readCursors: readCursors.map((c: any) => ({
      userId:                 String(c.userId),
      lastReadMessageId:      c.lastReadMessageId      ? String(c.lastReadMessageId)      : null,
      lastReadAt:             c.lastReadAt             ? (c.lastReadAt as Date).toISOString()             : null,
      lastDeliveredMessageId: c.lastDeliveredMessageId ? String(c.lastDeliveredMessageId) : null,
      lastDeliveredAt:        c.lastDeliveredAt        ? (c.lastDeliveredAt as Date).toISOString()        : null,
    })),
  });
};

export const addComment = async (req: AuthRequest, res: Response): Promise<void> => {
  const auth = getAuth(req);
  const ticket = await SupportTicket.findOne({
    _id: req.params.id,
    ...companyScope(req),
    ...(['EMPLOYEE', 'FINANCE', 'MANAGER', 'SUPERVISOR'].includes(auth.role) ? { userId: auth.userId } : {}),
  });
  const body = String(req.body.body ?? '').trim();
  if (!ticket) { res.status(404).json({ message: 'Ticket not found' }); return; }
  if (!body) { res.status(400).json({ message: 'Comment is required' }); return; }
  if (ticket.status === 'CLOSED') {
    res.status(409).json({ message: 'This ticket is closed. Further messages cannot be sent.' }); return;
  }

  const clientMessageId: string | undefined = typeof req.body.clientMessageId === 'string' ? req.body.clientMessageId : undefined;

  // Idempotent upsert when clientMessageId is provided
  let comment: any;
  if (clientMessageId) {
    comment = await SupportComment.findOne({ authorId: auth.userId, clientMessageId }).lean();
  }
  if (!comment) {
    comment = await SupportComment.create({
      ticketId: ticket._id,
      authorId: auth.userId,
      body,
      isInternal: Boolean(req.body.isInternal) && auth.role === 'SUPER_ADMIN',
      ...(clientMessageId ? { clientMessageId } : {}),
    });
  }

  logActivity(req, `Commented on support ticket ${ticket.ticketNo}`, 'Support');

  const populated: any = await SupportComment.findById(comment._id).populate('authorId', 'id name email role');
  const commentPayload = populated?.toJSON?.() ?? populated?.toObject?.() ?? populated;

  // Persist first, then broadcast
  supportPublisher.commentCreated(ticket._id.toString(), commentPayload);

  // Persist and publish a shared notification intent for the opposite participant.
  const recipientIds =
    auth.role === 'SUPER_ADMIN'
      ? [String(ticket.userId)]
      : (await User.find({ role: 'SUPER_ADMIN', isActive: true }).select('_id').lean()).map((u) => String(u._id));

  await createNotifications({
    eventType: 'support.ticket.reply',
    category: 'SUPPORT',
    title: `New reply on ${ticket.ticketNo}`,
    message: `${auth.role === 'SUPER_ADMIN' ? 'Support' : 'Customer'}: ${body.slice(0, 120)}`,
    recipientIds: recipientIds.filter((id) => id !== auth.userId),
    eventKey: `support:reply:${comment._id}`,
    groupKey: `SupportTicket:${ticket._id}`,
    entityType: 'SupportTicket',
    entityId: ticket._id,
    commentId: comment._id,
    companyId: ticket.companyId,
    action: { type: 'support.ticket.open' },
  });

  res.status(201).json(commentPayload);
};

export const getCompaniesForSupport = async (_req: AuthRequest, res: Response): Promise<void> => {
  const req = _req;
  const filter: Record<string, any> = { isDeleted: { $ne: true } };
  if (req.user?.role !== 'SUPER_ADMIN') filter._id = req.user?.companyId;
  const companies = await Company.find(filter).select('id name companyCode').sort({ name: 1 }).lean();
  res.json(companies.map((c: any) => ({ id: c._id.toString(), name: c.name, companyCode: getCompanyReference(c._id, c.companyCode) })));
};

export const getSupportAgents = async (req: AuthRequest, res: Response): Promise<void> => {
  const users = await User.find({
    role: { $in: ['SUPER_ADMIN', 'HR', 'COMPANY_ADMIN'] },
    ...(req.user?.role === 'SUPER_ADMIN' ? {} : { companyId: req.user?.companyId }),
  })
    .select('id name email role')
    .sort({ name: 1 })
    .lean();
  res.json({ users });
};
