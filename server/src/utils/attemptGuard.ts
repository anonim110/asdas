import { ApiError } from './apiError';

interface Entry {
  count: number;
  windowStart: number;
  lockedUntil?: number;
}

// Small in-memory counter guard (per key) used to throttle sensitive flows such
// as password-reset code guessing. Single-process; back with Redis if the API
// is ever scaled to several instances.
export function createAttemptGuard(options: { max: number; windowMs: number; lockMs: number; message: string }) {
  const entries = new Map<string, Entry>();

  function sweep(now: number) {
    if (entries.size < 2000) return;
    for (const [key, e] of entries) {
      if (now - e.windowStart > options.windowMs && (!e.lockedUntil || e.lockedUntil < now)) entries.delete(key);
    }
  }

  return {
    assertAllowed(key: string) {
      const now = Date.now();
      sweep(now);
      const e = entries.get(key);
      if (e?.lockedUntil && e.lockedUntil > now) throw ApiError.tooManyRequests(options.message);
    },
    // Records an attempt (call on failure, or on every try for rate limiting).
    hit(key: string) {
      const now = Date.now();
      const e = entries.get(key);
      if (!e || now - e.windowStart > options.windowMs) {
        entries.set(key, { count: 1, windowStart: now });
        return;
      }
      e.count += 1;
      if (e.count >= options.max) e.lockedUntil = now + options.lockMs;
    },
    reset(key: string) {
      entries.delete(key);
    },
  };
}
