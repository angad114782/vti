import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import { createServer } from 'http';
import { timingSafeEqual } from 'crypto';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import connectDB from './utils/db';
import { errorHandler } from './core/errorHandler';
import { authenticate } from './middleware/auth.middleware';
import { downloadFile } from './controllers/file.controller';
import { getCacheStats } from './utils/cache';
import { getMetrics, recordRequest } from './utils/metrics';
import { apiResponseEnvelope } from './core/apiResponse';
import { logger } from './core/logger';

import authRoutes from './routes/auth.routes';
import companiesRoutes from './routes/companies.routes';
import subscriptionsRoutes from './routes/subscriptions.routes';
import activityRoutes from './routes/activity.routes';
import modulesRoutes from './routes/modules.routes';
import supportRoutes from './routes/support.routes';
import hrRoutes from './routes/hr.routes';
import financeRoutes from './routes/finance.routes';
import employeeRoutes from './routes/employee.routes';
import companyAdminRoutes from './routes/company-admin.routes';
import notificationsRoutes from './routes/notifications.routes';
import searchRoutes from './routes/search.routes';
import settingsRoutes from './routes/settings.routes';
import paymentsRoutes from './routes/payments.routes';
import onboardingRoutes from './routes/onboarding.routes';
import { razorpayWebhook } from './controllers/onboarding.controller';
import { startWorkflowWorker } from './workers/workflow.worker';
import { initRealtimeServer } from './realtime/supportSocket';

// ── Env validation ──────────────────────────────────────────────
const required = ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'MONGODB_URI'];
const missing  = required.filter((k) => !process.env[k]);
if (missing.length) {
  logger.error('startup.missing_environment', { missing });
  process.exit(1);
}

const isProd = process.env.NODE_ENV === 'production';

if (isProd && !process.env.CLIENT_URL) {
  logger.error('startup.missing_environment', { missing: ['CLIENT_URL'] });
  process.exit(1);
}

const allowedOrigins = (process.env.CLIENT_URL || 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

function hasMetricsAccess(req: Request): boolean {
  const expected = process.env.METRICS_TOKEN;
  const provided = req.get('X-Metrics-Token');
  if (!expected || !provided) return false;
  const expectedBuffer = Buffer.from(expected);
  const providedBuffer = Buffer.from(provided);
  return expectedBuffer.length === providedBuffer.length && timingSafeEqual(expectedBuffer, providedBuffer);
}

// ── App ─────────────────────────────────────────────────────────
const app  = express();
const PORT = process.env.PORT || 5001;

// Request ID — attached before all routes so it's available in error handler and logs
app.use((req: Request, _res: Response, next: NextFunction) => {
  const incomingRequestId = req.get('X-Request-ID')?.trim();
  req.requestId = incomingRequestId && /^[A-Za-z0-9._:-]{1,128}$/.test(incomingRequestId)
    ? incomingRequestId
    : `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  _res.setHeader('X-Request-ID', req.requestId);
  const startedAt = process.hrtime.bigint();
  _res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    recordRequest(req.method, req.path, _res.statusCode, durationMs);
    logger.info('http.request.completed', { requestId: req.requestId, method: req.method, path: req.path, statusCode: _res.statusCode, durationMs: Number(durationMs.toFixed(2)) });
  });
  next();
});

// Security headers
app.use(helmet());

// Compress responses
app.use(compression() as unknown as express.RequestHandler);

// Normalizes JSON API responses while leaving binary file downloads untouched.
app.use(apiResponseEnvelope);

// CORS — reject unknown origins in all environments
app.use(cors({
  origin: (origin, cb) => {
    // Allow server-to-server requests (no Origin header) and the configured client
    if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
    cb(new Error(`CORS: origin ${origin} not allowed`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID', 'Idempotency-Key', 'X-Metrics-Token'],
}));

// Razorpay signs the exact raw bytes, so this route must precede express.json().
app.post('/api/onboarding/razorpay/webhook', express.raw({ type: 'application/json' }), razorpayWebhook);

app.use(express.json({ limit: '10mb' }));
app.use(cookieParser());

// Global rate limiter
app.use(rateLimit({
  windowMs: 15 * 60 * 1000, // 15 min
  max: 500,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many requests, please try again later.' },
}));

// Stricter rate limit on auth endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { message: 'Too many login attempts, please try again later.' },
});
app.use('/api/auth/login',   authLimiter);
app.use('/api/auth/refresh', authLimiter);
app.use('/api/auth/forgot-password', authLimiter);
app.use('/api/auth/reset-password', authLimiter);
// Uploads are never public; the file controller enforces tenant and role access.
app.use('/api/files', authenticate, downloadFile);

// ── Routes ──────────────────────────────────────────────────────
app.use('/api/auth',          authRoutes);
app.use('/api/companies',     companiesRoutes);
app.use('/api/subscriptions', subscriptionsRoutes);
app.use('/api/activity',      activityRoutes);
app.use('/api/modules',       modulesRoutes);
app.use('/api/support',       supportRoutes);
app.use('/api/hr',            hrRoutes);
app.use('/api/finance',       financeRoutes);
app.use('/api/employee',      employeeRoutes);
app.use('/api/company-admin', companyAdminRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/search',        searchRoutes);
app.use('/api/settings',      settingsRoutes);
app.use('/api/payments',      paymentsRoutes);
app.use('/api/onboarding',    onboardingRoutes);

// Liveness — is the process alive?
app.get('/api/health/live', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Readiness — is the process ready to serve traffic?
app.get('/api/health/ready', (_req, res) => {
  const dbOk = mongoose.connection.readyState === 1;
  res.status(dbOk ? 200 : 503).json({
    status: dbOk ? 'ok' : 'degraded',
    db: dbOk ? 'connected' : 'disconnected',
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/health/metrics', (req, res) => {
  if (!hasMetricsAccess(req)) {
    res.status(404).json({ message: 'Route not found' });
    return;
  }
  const dbOk = mongoose.connection.readyState === 1;
  res.json({
    uptimeSeconds: Math.round(process.uptime()),
    db: dbOk ? 'connected' : 'disconnected',
    cache: getCacheStats(),
    metrics: getMetrics(),
    timestamp: new Date().toISOString(),
  });
});

// Keep the legacy /api/health for backward compatibility with any existing monitors
app.get('/api/health', (_req, res) => {
  const dbOk = mongoose.connection.readyState === 1;
  res.json({ status: 'ok', db: dbOk ? 'connected' : 'disconnected', timestamp: new Date().toISOString() });
});

// 404 handler
app.use((_req, res) => {
  res.status(404).json({ success: false, message: 'Route not found', error: { code: 'NOT_FOUND', message: 'Route not found' } });
});

// Centralized error handler — must be last and have 4 params
app.use(errorHandler as (err: unknown, req: Request, res: Response, next: NextFunction) => void);

// ── Start ────────────────────────────────────────────────────────
connectDB().then(() => {
  const stopWorkflowWorker = startWorkflowWorker();
  const server = createServer(app);
  initRealtimeServer(server, allowedOrigins);
  server.listen(PORT, () => {
    const mongoHost = (process.env.MONGODB_URI || '').replace(/\/\/.*@/, '//<redacted>@');
    logger.info('server.started', { environment: isProd ? 'production' : 'development', port: PORT, allowedOrigins, mongoHost, database: mongoose.connection.name });
  });

  // Graceful shutdown
  const shutdown = (signal: string) => {
    console.log(`${signal} received – shutting down gracefully`);
    stopWorkflowWorker();
    server.close(() => {
      mongoose.connection.close().then(() => {
        logger.info('database.disconnected');
        process.exit(0);
      });
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT',  () => shutdown('SIGINT'));

}).catch((err) => {
  logger.error('startup.database_connection_failed', { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
