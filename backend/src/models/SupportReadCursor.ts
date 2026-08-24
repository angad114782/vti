import mongoose, { Schema } from 'mongoose';

/**
 * Rule 16: One cursor per (ticket, user) pair instead of per-message readBy[]/deliveredTo[] arrays.
 * A single update to this document advances the "read position" through arbitrarily many messages.
 */
const readCursorSchema = new Schema({
  ticketId: { type: Schema.Types.ObjectId, ref: 'SupportTicket', required: true },
  userId:   { type: Schema.Types.ObjectId, ref: 'User', required: true },
  // Last message this user has READ (seen and acknowledged)
  lastReadMessageId: { type: Schema.Types.ObjectId, ref: 'SupportComment', default: null },
  lastReadAt:        { type: Date, default: null },
  // Last message DELIVERED to this user (received while app open, may not be "read")
  lastDeliveredMessageId: { type: Schema.Types.ObjectId, ref: 'SupportComment', default: null },
  lastDeliveredAt:        { type: Date, default: null },
}, { timestamps: true });

// One cursor per participant per conversation — must be unique
readCursorSchema.index({ ticketId: 1, userId: 1 }, { unique: true });
// Fast lookup: which conversations has a user read?
readCursorSchema.index({ userId: 1, lastReadAt: 1 });

export default mongoose.model('SupportReadCursor', readCursorSchema);
