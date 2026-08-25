import mongoose, { Schema } from 'mongoose';

const passwordResetTokenSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  tokenHash: { type: String, required: true, unique: true, index: true },
  expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
  usedAt: { type: Date },
}, { timestamps: true });

export default mongoose.model('PasswordResetToken', passwordResetTokenSchema);
