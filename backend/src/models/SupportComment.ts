import mongoose, { Schema } from 'mongoose';

const supportCommentSchema = new Schema({
  ticketId:        { type: Schema.Types.ObjectId, ref: 'SupportTicket', required: true },
  authorId:        { type: Schema.Types.ObjectId, ref: 'User', required: true },
  body:            { type: String, required: true, trim: true, maxlength: 5000 },
  isInternal:      { type: Boolean, default: false },
  // Idempotency key — client generates a UUID per message send.
  // Prevents duplicate messages when client retries after network failure.
  clientMessageId: { type: String, sparse: true },
  deliveredTo:     [{ type: Schema.Types.ObjectId, ref: 'User' }],
  readBy:          [{ type: Schema.Types.ObjectId, ref: 'User' }],
}, { timestamps: true });

// Cursor-based pagination query with a stable tie-breaker.
supportCommentSchema.index({ ticketId: 1, createdAt: -1, _id: -1 });

// Idempotency: unique per (sender, clientMessageId)
supportCommentSchema.index(
  { authorId: 1, clientMessageId: 1 },
  { unique: true, sparse: true },
);

supportCommentSchema.set('toJSON', {
  virtuals: true,
  transform: (_doc: unknown, ret: any) => {
    ret.id = ret._id.toString();
    delete ret._id;
    delete ret.__v;
  },
});

export default mongoose.model('SupportComment', supportCommentSchema);
