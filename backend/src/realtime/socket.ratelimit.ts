/**
 * Simple per-socket in-memory token bucket rate limiter.
 * No Redis required for single-process deployment.
 * Call clearSocketLimits() on disconnect to free memory.
 */

interface Bucket {
  count: number;
  resetAt: number;
}

const store = new Map<string, Bucket>();

export function checkRateLimit(
  socketId: string,
  event: string,
  maxPerWindow: number,
  windowMs = 10_000,
): boolean {
  const key = `${socketId}:${event}`;
  const now = Date.now();
  const bucket = store.get(key);

  if (!bucket || now >= bucket.resetAt) {
    store.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }

  if (bucket.count >= maxPerWindow) return false;
  bucket.count++;
  return true;
}

/** Free all rate-limit entries for a disconnected socket. */
export function clearSocketLimits(socketId: string): void {
  for (const key of store.keys()) {
    if (key.startsWith(`${socketId}:`)) store.delete(key);
  }
}
