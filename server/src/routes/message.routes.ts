import { Router } from 'express';
import * as message from '../controllers/message.controller';
import { assertCanSendMessage } from '../services/message.service';
import { asyncHandler } from '../utils/asyncHandler';
import { requireAuth } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { uploadDm } from '../middleware/upload';
import { writeLimiter } from '../middleware/rateLimit';
import {
  startConversationSchema,
  sendMessageSchema,
  cursorQuerySchema,
  reactMessageSchema,
  editMessageSchema,
} from '../validators/schemas';

const router = Router();

// A conversation response contains personal data and must stay fresh after socket updates.
router.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
router.use(requireAuth);
router.get('/', asyncHandler(message.listConversations));
router.post('/', validate({ body: startConversationSchema }), asyncHandler(message.startConversation));
router.get('/:id', asyncHandler(message.getConversation));
router.get('/:id/attachments/:uploadId', asyncHandler(message.getAttachment));
router.get('/:id/messages', validate({ query: cursorQuerySchema }), asyncHandler(message.getMessages));
router.post(
  '/:id/messages',
  writeLimiter,
  asyncHandler(async (req, _res, next) => {
    if (req.is('multipart/form-data')) {
      await assertCanSendMessage(req.params.id, req.userId!);
    }
    next();
  }),
  uploadDm.fields([
    { name: 'image', maxCount: 1 },
    { name: 'audio', maxCount: 1 },
    { name: 'videoNote', maxCount: 1 },
  ]),
  validate({ body: sendMessageSchema }),
  asyncHandler(message.sendMessage),
);
router.post('/:id/read', asyncHandler(message.markRead));
router.post(
  '/:id/messages/:mid/react',
  writeLimiter,
  validate({ body: reactMessageSchema }),
  asyncHandler(message.reactMessage),
);
router.patch(
  '/:id/messages/:mid',
  writeLimiter,
  validate({ body: editMessageSchema }),
  asyncHandler(message.editMessage),
);
router.delete('/:id/messages/:mid', asyncHandler(message.deleteMessage));

export default router;
