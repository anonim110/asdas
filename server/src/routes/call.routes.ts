import { Router } from 'express';
import crypto from 'crypto';
import { requireAuth } from '../middleware/auth';
import { env } from '../config/env';

const router = Router();

const STUN_URLS = ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'];

// Hands the client the ICE servers for a call. Credentials for the TURN relay
// stay on the server (never baked into the client bundle) and, when a shared
// secret is configured, are short-lived (coturn "TURN REST API" scheme).
router.get('/ice', requireAuth, (req, res) => {
  const iceServers: Array<{ urls: string[]; username?: string; credential?: string }> = [{ urls: STUN_URLS }];
  const { urls, username, credential, secret, ttlSeconds } = env.turn;

  if (urls.length) {
    if (secret) {
      const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
      const tempUser = `${expiresAt}:${req.userId}`;
      const tempCredential = crypto.createHmac('sha1', secret).update(tempUser).digest('base64');
      iceServers.push({ urls, username: tempUser, credential: tempCredential });
    } else {
      iceServers.push({ urls, username: username || undefined, credential: credential || undefined });
    }
  }

  res.setHeader('Cache-Control', 'no-store');
  res.json({ iceServers, relayConfigured: urls.length > 0, ttlSeconds });
});

export default router;
