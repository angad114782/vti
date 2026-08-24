/**
 * One-time migration: fix Notification unique index.
 *
 * Old index: { companyId: 1, dedupeKey: 1 } unique
 *   → Breaks for SUPER_ADMIN notifications (no companyId → all collide on null)
 *
 * New index: { userId: 1, dedupeKey: 1 } unique
 *   → Correct: deduplication is per-user, regardless of role
 *
 * Run once:  npx ts-node src/migrations/fix-notification-index.ts
 */
import 'dotenv/config';
import mongoose from 'mongoose';

async function run(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI not set');

  await mongoose.connect(uri);
  const db  = mongoose.connection.db!;
  const col = db.collection('notifications');

  const existing = await col.indexes();
  const oldIndex = existing.find(
    (idx) => idx.key && idx.key.companyId === 1 && idx.key.dedupeKey === 1,
  );

  if (oldIndex?.name) {
    console.log(`Dropping old index: ${oldIndex.name}`);
    await col.dropIndex(oldIndex.name);
    console.log('Old index dropped.');
  } else {
    console.log('Old index not found — already migrated or never existed.');
  }

  console.log('Creating new index { userId: 1, dedupeKey: 1 } unique...');
  await col.createIndex({ userId: 1, dedupeKey: 1 }, { unique: true, sparse: false });
  console.log('New index created. Migration complete.');

  await mongoose.disconnect();
}

run().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
