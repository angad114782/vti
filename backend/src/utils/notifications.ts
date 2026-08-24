import mongoose from 'mongoose';
import { createNotifications } from '../notifications/service';

export async function createNotification(input: {
  userId: mongoose.Types.ObjectId | string;
  companyId: mongoose.Types.ObjectId | string;
  type: string;
  title: string;
  message: string;
  entityType?: string;
  entityId?: mongoose.Types.ObjectId | string;
  dedupeKey: string;
}): Promise<void> {
  await createNotifications({
    eventType: input.type,
    category: 'WORKFLOW',
    severity: 'INFO',
    title: input.title,
    message: input.message,
    recipientIds: [String(input.userId)],
    eventKey: input.dedupeKey,
    groupKey: `${input.entityType ?? 'notification'}:${String(input.entityId ?? input.dedupeKey)}`,
    entityType: input.entityType,
    entityId: input.entityId,
    companyId: input.companyId,
  });
}
