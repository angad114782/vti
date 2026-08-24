type MetricBucket = { count: number; failures: number; totalMs: number; maxMs: number; samples: number[] };
const MAX_SAMPLES = 2048;

const bucket = (): MetricBucket => ({ count: 0, failures: 0, totalMs: 0, maxMs: 0, samples: [] });
const requestMetrics = bucket();
const mutationMetrics = bucket();
const workflowMetrics = bucket();
const payrollMetrics = bucket();
const databaseMetrics = bucket();
const notificationMetrics = { created: 0, deduplicated: 0, preferenceSuppressed: 0, socketPublished: 0, reconnectRecovered: 0 };

export function recordNotificationMetric(name: keyof typeof notificationMetrics, amount = 1): void {
  notificationMetrics[name] += amount;
}

function record(bucket: MetricBucket, statusCode: number, durationMs: number): void {
  bucket.count += 1;
  if (statusCode >= 400) bucket.failures += 1;
  bucket.totalMs += durationMs;
  bucket.maxMs = Math.max(bucket.maxMs, durationMs);
  if (bucket.samples.length === MAX_SAMPLES) bucket.samples.shift();
  bucket.samples.push(durationMs);
}

export function recordRequest(method: string, path: string, statusCode: number, durationMs: number): void {
  record(requestMetrics, statusCode, durationMs);
  const mutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase());
  if (mutation) record(mutationMetrics, statusCode, durationMs);
  if (mutation && (path.includes('/actions') || path.includes('/leaves/') || path.includes('/employees/'))) {
    record(workflowMetrics, statusCode, durationMs);
  }
  if (mutation && path.includes('/payroll')) record(payrollMetrics, statusCode, durationMs);
}

function snapshot(bucket: MetricBucket) {
  return {
    count: bucket.count,
    failures: bucket.failures,
    averageMs: bucket.count ? Number((bucket.totalMs / bucket.count).toFixed(2)) : 0,
    maxMs: Number(bucket.maxMs.toFixed(2)),
    p50Ms: percentile(bucket.samples, 0.5),
    p95Ms: percentile(bucket.samples, 0.95),
    p99Ms: percentile(bucket.samples, 0.99),
  };
}

export function getMetrics() {
  return {
    requests: snapshot(requestMetrics),
    mutations: snapshot(mutationMetrics),
    workflows: snapshot(workflowMetrics),
    payroll: snapshot(payrollMetrics),
    database: snapshot(databaseMetrics),
    notifications: { ...notificationMetrics },
  };
}

export function recordDatabaseOperation(durationMs: number, failed = false): void {
  record(databaseMetrics, failed ? 500 : 200, durationMs);
}

function percentile(samples: number[], value: number): number {
  if (!samples.length) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  return Number(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * value) - 1)].toFixed(2));
}
