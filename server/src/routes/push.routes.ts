import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../utils/asyncHandler';
import { pushConfigured, registerPushToken, unregisterPushToken } from '../services/push.service';

const router = Router();

const registerSchema = z.object({
  token: z.string().min(16).max(4096),
  platform: z.enum(['android', 'ios']),
  locale: z.string().max(10).optional(),
});
const unregisterSchema = z.object({ token: z.string().min(16).max(4096) });

// What the server can deliver (lets the app explain why pushes don't arrive).
router.get('/config', (_req, res) => res.json(pushConfigured()));

router.post(
  '/register',
  requireAuth,
  validate({ body: registerSchema }),
  asyncHandler(async (req, res) => {
    await registerPushToken(req.userId!, req.body.token, req.body.platform, req.body.locale);
    res.status(204).end();
  }),
);

router.post(
  '/unregister',
  requireAuth,
  validate({ body: unregisterSchema }),
  asyncHandler(async (req, res) => {
    await unregisterPushToken(req.userId!, req.body.token);
    res.status(204).end();
  }),
);

export default router;
