import { Router } from 'express';
import { authenticate } from '../middleware/auth.middleware';
import { getNotifications, markAllNotificationsRead, markNotificationRead, markNotificationsRead } from '../controllers/notifications.controller';
import { getNotificationPreferences, updateNotificationPreferences } from '../controllers/notificationPreferences.controller';
import { idParamsSchema, markNotificationsReadSchema, updateNotificationPreferencesSchema, validateBody, validateParams } from '../utils/validate';

const router = Router();
router.use(authenticate);
router.get('/', getNotifications);
router.patch('/read', validateBody(markNotificationsReadSchema), markNotificationsRead);
router.patch('/read-all', markAllNotificationsRead);
router.get('/preferences', getNotificationPreferences);
router.put('/preferences', validateBody(updateNotificationPreferencesSchema), updateNotificationPreferences);
router.patch('/:id/read', validateParams(idParamsSchema), markNotificationRead);
export default router;
