import mongoose, { Schema } from 'mongoose';

const notificationPreferenceSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  eventType: { type: String, required: true },
  enabled: { type: Boolean, required: true },
}, { timestamps: true });

notificationPreferenceSchema.index({ userId: 1, eventType: 1 }, { unique: true });

export default mongoose.model('NotificationPreference', notificationPreferenceSchema);
