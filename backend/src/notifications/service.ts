import Notification from '../models/Notification';
import { supportPublisher } from '../realtime/socket.publisher';
import { notificationDefaults, type NotificationIntent } from './registry';
import NotificationPreference from '../models/NotificationPreference';
import { recordNotificationMetric } from '../utils/metrics';
import User from '../models/User';

const RETENTION_DAYS = 90;

export async function createNotifications(intent: NotificationIntent): Promise<void> {
  const recipients = [...new Set(intent.recipientIds.filter(Boolean).map(String))];
  if (!recipients.length) return;

  const severity = intent.severity ?? notificationDefaults[intent.eventType]?.severity ?? 'INFO';
  const recipientUsers = await User.find({
    _id: { $in: recipients },
    isActive: true,
    accountStatus: 'ACTIVE',
    ...(intent.companyId ? { $or: [{ companyId: intent.companyId }, { role: 'SUPER_ADMIN' }] } : {}),
  }).select('_id').lean();
  const scopedRecipients = recipientUsers.map((user) => String(user._id));
  const preferences = await NotificationPreference.find({ userId: { $in: scopedRecipients }, eventType: intent.eventType }).lean();
  const disabled = new Set(preferences.filter((preference) => !preference.enabled).map((preference) => String(preference.userId)));
  const eligibleRecipients = severity === 'CRITICAL' ? scopedRecipients : scopedRecipients.filter((recipient) => !disabled.has(recipient));
  recordNotificationMetric('preferenceSuppressed', recipients.length - scopedRecipients.length);
  recordNotificationMetric('preferenceSuppressed', scopedRecipients.length - eligibleRecipients.length);
  if (!eligibleRecipients.length) return;
  const eventKey = intent.eventKey;
  const expiresAt = new Date(Date.now() + RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const rows = eligibleRecipients.map((userId) => ({
    updateOne: {
      filter: { userId, eventKey },
      update: {
        $setOnInsert: {
          userId,
          companyId: intent.companyId,
          type: intent.eventType,
          eventType: intent.eventType,
          category: intent.category,
          severity,
          title: intent.title,
          message: intent.message,
          groupKey: intent.groupKey ?? `${intent.entityType ?? 'notification'}:${String(intent.entityId ?? eventKey)}`,
          action: intent.action,
          metadata: intent.metadata,
          entityType: intent.entityType,
          entityId: intent.entityId,
          commentId: intent.commentId,
          dedupeKey: `${eventKey}:${userId}`,
          eventKey,
          expiresAt,
        },
      },
      upsert: true,
    },
  }));

  const result: any = await Notification.bulkWrite(rows as any, { ordered: false });
  const insertedIds = Object.values(result.upsertedIds ?? {}) as unknown[];
  recordNotificationMetric('deduplicated', eligibleRecipients.length - insertedIds.length);
  if (!insertedIds.length) return;

  const created = await Notification.find({ _id: { $in: insertedIds } }).lean();
  for (const notification of created) {
    recordNotificationMetric('created');
    supportPublisher.userNotification(String(notification.userId), {
      id: String(notification._id),
      eventType: notification.eventType ?? notification.type,
      category: notification.category ?? 'GENERAL',
      severity: notification.severity ?? 'INFO',
      title: notification.title,
      message: notification.message,
      groupKey: notification.groupKey,
      action: notification.action,
      metadata: notification.metadata,
      entityType: notification.entityType,
      entityId: notification.entityId ? String(notification.entityId) : undefined,
      commentId: notification.commentId ? String(notification.commentId) : undefined,
      createdAt: notification.createdAt,
    });
    recordNotificationMetric('socketPublished');
  }
}
