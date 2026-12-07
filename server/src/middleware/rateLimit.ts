import type { Request } from 'express';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';

// Count signed-in users individually instead of per IP: many people can share
// one IP (home Wi-Fi, mobile carrier NAT, office) and would otherwise exhaust a
// single shared budget. Anonymous requests still fall back to the client IP.
function userOrIpKey(req: Request): string {
  if (req.userId) return `u:${req.userId}`;
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    try {
      const payload = jwt.verify(header.slice(7), env.jwt.accessSecret) as { sub?: string };
      if (payload?.sub) return `u:${payload.sub}`;
    } catch {
      /* invalid/expired token → treat as anonymous */
    }
  }
  return `ip:${req.ip ?? 'unknown'}`;
}

// Generous global limiter applied to every API route.
export const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1500,
  keyGenerator: userOrIpKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { message: 'Too many requests, please slow down.' } },
});

// Strict limiter for authentication endpoints to throttle brute-force attempts.
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { message: 'Too many attempts. Try again later.' } },
});

// Limiter for write-heavy actions (creating posts, messages).
export const writeLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 90,
  keyGenerator: userOrIpKey,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { message: 'You are doing that too often.' } },
});

// Token refresh is called by every tab on startup / expiry, so it gets a
// roomier budget than login — but still bounded.
export const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { message: 'Too many refresh attempts.' } },
});
