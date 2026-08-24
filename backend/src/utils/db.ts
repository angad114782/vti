import mongoose from 'mongoose';
import { logger } from '../core/logger';
import { recordDatabaseOperation } from './metrics';

const connectDB = async (): Promise<void> => {
  const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/vook';
  await mongoose.connect(uri, { monitorCommands: true });
  const started = new Map<number, bigint>();
  const client = mongoose.connection.getClient();
  client.on('commandStarted', (event) => started.set(event.requestId, process.hrtime.bigint()));
  client.on('commandSucceeded', (event) => {
    const start = started.get(event.requestId);
    started.delete(event.requestId);
    if (start) recordDatabaseOperation(Number(process.hrtime.bigint() - start) / 1_000_000);
  });
  client.on('commandFailed', (event) => {
    const start = started.get(event.requestId);
    started.delete(event.requestId);
    if (start) recordDatabaseOperation(Number(process.hrtime.bigint() - start) / 1_000_000, true);
  });
  if (process.env.REQUIRE_MONGODB_REPLICA_SET === 'true') {
    const hello = await mongoose.connection.db?.admin().command({ hello: 1 });
    if (!hello?.setName) {
      await mongoose.disconnect();
      throw new Error('MongoDB replica set is required when REQUIRE_MONGODB_REPLICA_SET=true');
    }
  }
  logger.info('database.connected', { database: mongoose.connection.name });
};

export default connectDB;
