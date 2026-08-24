import mongoose, { Schema } from 'mongoose';

const notificationSchema = new Schema({
  userId:     { type: Schema.Types.ObjectId, ref: 'User', required: true },
  // companyId is optional — SUPER_ADMIN notifications have no companyId
  companyId:  { type: Schema.Types.ObjectId, ref: 'Company' },
  type:       { type: String, required: true },
  eventType:  String,
  category:   String,
  severity:   { type: String, enum: ['INFO', 'SUCCESS', 'WARNING', 'CRITICAL'], default: 'INFO' },
  title:      { type: String, required: true },
  message:    { type: String, required: true },
  groupKey:   String,
  action:     { type: Schema.Types.Mixed },
  metadata:   { type: Schema.Types.Mixed },
  entityType: String,
  entityId:   Schema.Types.ObjectId,
  commentId:  { type: Schema.Types.ObjectId, ref: 'SupportComment' },
  readAt:     Date,
  dedupeKey:  { type: String, required: true },
  eventKey:   String,
  expiresAt:  Date,
}, { timestamps: true });

notificationSchema.index({ userId: 1, readAt: 1, createdAt: -1 });

// Fixed: deduplication is per-user, not per-company.
// The old { companyId, dedupeKey } index broke for SUPER_ADMIN (no companyId).
notificationSchema.index({ userId: 1, dedupeKey: 1 }, { unique: true });
notificationSchema.index({ userId: 1, eventKey: 1 }, { unique: true, sparse: true });
notificationSchema.index({ userId: 1, createdAt: -1, _id: -1 });
notificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model('Notification', notificationSchema);
