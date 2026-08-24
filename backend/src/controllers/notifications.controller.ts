import { Response } from 'express';
import Notification from '../models/Notification';
import { AuthRequest } from '../middleware/auth.middleware';

/** Build a query filter scoped to the requesting user only (no companyId filter — dedup is now per-user). */
const userFilter = (req: AuthRequest) => ({ userId: req.user!.userId });

export const getNotifications = async (req: AuthRequest, res: Response): Promise<void> => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);
  const status = String(req.query.status ?? 'unread');
  const where: Record<string, any> = {
    ...userFilter(req),
    ...(status === 'unread' ? { readAt: { $exists: false } } : {}),
  };
  if (req.query.cursor) {
    try {
      const cursor = JSON.parse(Buffer.from(String(req.query.cursor), 'base64url').toString('utf8')) as { createdAt: string; id: string };
      const date = new Date(cursor.createdAt);
      if (!Number.isNaN(date.getTime())) {
        where.$or = [
          { createdAt: { $lt: date } },
          { createdAt: date, _id: { $lt: cursor.id } },
        ];
      }
    } catch { /* Invalid cursors start from the newest page. */ }
  }

  const [notifications, unread] = await Promise.all([
    Notification.find(where).sort({ createdAt: -1, _id: -1 }).limit(limit).lean(),
    Notification.countDocuments({ ...userFilter(req), readAt: { $exists: false } }),
  ]);

  const last = notifications[notifications.length - 1];
  const nextCursor = notifications.length === limit && last
    ? Buffer.from(JSON.stringify({ createdAt: last.createdAt, id: String(last._id) })).toString('base64url')
    : null;

  const items = notifications.map((n: any) => ({
    id:         String(n._id),
    type:       n.type,
    eventType:  n.eventType ?? n.type,
    category:   n.category ?? 'GENERAL',
    severity:   n.severity ?? 'INFO',
    title:      n.title,
    message:    n.message,
    groupKey:   n.groupKey,
    action:     n.action,
    metadata:   n.metadata,
    entityType: n.entityType,
    entityId:   n.entityId   ? String(n.entityId)   : undefined,
    commentId:  n.commentId  ? String(n.commentId)  : undefined,
    readAt:     n.readAt,
    createdAt:  n.createdAt,
  }));

  res.json({
    items,
    notifications: items,
    nextCursor,
    unreadCount: unread,
    unread,
  });
};

export const markNotificationRead = async (req: AuthRequest, res: Response): Promise<void> => {
  const notification = await Notification.findOneAndUpdate(
    { _id: req.params.id, ...userFilter(req) },
    { $set: { readAt: new Date() } },
    { returnDocument: 'after' },
  );
  if (!notification) { res.status(404).json({ message: 'Notification not found' }); return; }
  res.json(notification);
};

export const markNotificationsRead = async (req: AuthRequest, res: Response): Promise<void> => {
  const ids = Array.isArray(req.body?.ids)
    ? req.body.ids.filter((id: unknown): id is string => typeof id === 'string').slice(0, 100)
    : [];
  if (!ids.length) { res.status(400).json({ message: 'ids are required' }); return; }

  const result = await Notification.updateMany(
    { _id: { $in: ids }, ...userFilter(req), readAt: { $exists: false } },
    { $set: { readAt: new Date() } },
  );
  res.json({ marked: result.modifiedCount });
};

export const markAllNotificationsRead = async (req: AuthRequest, res: Response): Promise<void> => {
  const result = await Notification.updateMany(
    { ...userFilter(req), readAt: { $exists: false } },
    { $set: { readAt: new Date() } },
  );
  res.json({ marked: result.modifiedCount });
};
