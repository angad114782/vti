import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import NotificationPreference from '../models/NotificationPreference';
import { notificationDefaults } from '../notifications/registry';

export const getNotificationPreferences = async (req: AuthRequest, res: Response): Promise<void> => {
  const saved = await NotificationPreference.find({ userId: req.user!.userId }).lean();
  const preferences: Record<string, boolean> = {};
  for (const [eventType, defaults] of Object.entries(notificationDefaults)) preferences[eventType] = defaults.enabled;
  for (const preference of saved) preferences[preference.eventType] = preference.enabled;
  res.json({ preferences });
};

export const updateNotificationPreferences = async (req: AuthRequest, res: Response): Promise<void> => {
  const input = req.body?.preferences;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    res.status(400).json({ message: 'preferences must be an object' });
    return;
  }
  const entries = Object.entries(input).filter((entry): entry is [string, boolean] => typeof entry[0] === 'string' && typeof entry[1] === 'boolean');
  if (entries.length > 100) {
    res.status(400).json({ message: 'Too many preferences' });
    return;
  }
  await NotificationPreference.bulkWrite(entries.map(([eventType, enabled]) => ({
    updateOne: {
      filter: { userId: req.user!.userId, eventType },
      update: { $set: { enabled } },
      upsert: true,
    },
  })));
  res.json({ preferences: Object.fromEntries(entries) });
};
