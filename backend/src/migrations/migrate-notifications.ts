/** Backfills the unified notification fields and 90-day retention for legacy rows. */
import 'dotenv/config';
import mongoose from 'mongoose';

async function run(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI not set');
  await mongoose.connect(uri);
  const collection = mongoose.connection.db!.collection('notifications');
  const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
  const legacy = await collection.find({ $or: [{ eventKey: { $exists: false } }, { expiresAt: { $exists: false } }] }).toArray();
  for (const row of legacy) {
    const eventKey = String(row.eventKey ?? row.dedupeKey ?? `legacy:${row._id.toString()}`);
    await collection.updateOne(
      { _id: row._id },
      { $set: {
        eventKey,
        type: row.type ?? 'legacy.notification',
        category: row.category ?? 'GENERAL',
        severity: row.severity ?? 'INFO',
        groupKey: row.groupKey ?? `${row.entityType ?? 'notification'}:${String(row.entityId ?? eventKey)}`,
        expiresAt: row.expiresAt ?? expiresAt,
        dedupeKey: row.dedupeKey ?? `${eventKey}:${String(row.userId)}`,
      } },
    );
  }
  await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  console.log(`Migrated ${legacy.length} legacy notifications.`);
  await mongoose.disconnect();
}

run().catch((error) => { console.error('Notification migration failed:', error); process.exit(1); });
