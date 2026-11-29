import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth, requireRole } from '../../middlewares/auth.js';
import { AppError, asyncHandler } from '../../lib/http.js';
import * as controller from './payments.controller.js';

const router = Router();
router.use('/payments', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.post('/payments/sandbox/scan', rateLimit({
  windowMs: 60000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
  handler: (req, res, next) => next(new AppError(429, 'RATE_LIMITED', 'Quá nhiều lần quét mã. Vui lòng thử lại sau.')),
}), asyncHandler(controller.sandboxScan));
router.post('/payments/webhooks/sepay', asyncHandler(controller.webhook));
router.use('/payments', requireAuth, requireRole(['CUSTOMER']));
router.post('/payments/create', asyncHandler(controller.create));
router.post('/payments/confirm', asyncHandler(controller.confirm));
router.get('/payments/:id', asyncHandler(controller.detail));
export default router;
