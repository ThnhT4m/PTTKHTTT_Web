import { z } from 'zod';
import { ok } from '../../lib/http.js';
import * as service from './payments.service.js';
import { authenticateWebhook } from './payments.qr.js';

const createSchema = z
  .object({
    booking_id: z.string().uuid(),
    method: z.enum(['BANK_TRANSFER', 'CREDIT_CARD', 'E_WALLET']),
  })
  .strict();
const confirmSchema = z.object({ transaction_code: z.string().trim().min(1).max(120) }).strict();
export const create = async (req, res) =>
  ok(res, await service.createPayment(req.user, createSchema.parse(req.body)), 201);
export const confirm = async (req, res) =>
  ok(res, await service.confirmPayment(req.user, confirmSchema.parse(req.body)));
export const detail = async (req, res) =>
  ok(res, await service.getPayment(req.user, z.string().uuid().parse(req.params.id)));
export const sandboxScan = async (req, res) => {
  const { token } = z.object({ token: z.string().min(10).max(4096) }).strict().parse(req.body);
  ok(res, await service.receiveSandboxScan(token));
};

const webhookSchema = z.object({
  id: z.number().int().positive().safe(),
  gateway: z.string().min(1).max(100),
  accountNumber: z.string().min(1).max(100),
  transferType: z.enum(['in', 'out']),
  transferAmount: z.number().int().nonnegative().safe(),
  code: z.string().max(500).nullish(),
  content: z.string().max(5000).nullish(),
}).passthrough();
export const webhook = async (req, res) => {
  authenticateWebhook(req.headers.authorization);
  ok(res, await service.receiveSepayWebhook(webhookSchema.parse(req.body)), 201);
};
