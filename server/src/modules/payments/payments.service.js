import { randomUUID } from 'node:crypto';
import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/http.js';
import { assertOperational } from '../../lib/locking.js';
import { writeAudit } from '../../lib/audit.js';
import { assertPaymentConfiguration, bankDetails, paymentView, transferCode, readSandboxScanToken } from './payments.qr.js';
import {
  locateBooking,
  lockBooking,
  assertBookingAccess,
} from '../bookings/bookings.repository.js';

const conflict = (code, message) => new AppError(409, code, message);

function assertPayable({ booking, slot, now }) {
  if (booking.status !== 'PENDING' || booking.source !== 'ONLINE') {
    throw conflict('BOOKING_NOT_PAYABLE', 'Đơn này không còn chờ thanh toán online.');
  }
  if (slot.status !== 'HELD' || !slot.held_until || new Date(slot.held_until) <= new Date(now)) {
    throw conflict('HOLD_EXPIRED', 'Thời gian giữ chỗ đã hết. Vui lòng chọn khung giờ khác.');
  }
}

export async function createPayment(user, input) {
  assertPaymentConfiguration(input.method);
  const snapshot = await locateBooking(db, input.booking_id);
  return db.transaction(async (trx) => {
    const context = await lockBooking(trx, snapshot);
    assertBookingAccess(user, context);
    assertOperational(context.court);
    assertPayable(context);
    if (env.paymentProvider === 'SEPAY' && Number(context.booking.total_amount) <= 0)
      throw conflict('INVALID_PAYMENT_AMOUNT', 'Số tiền chuyển khoản QR phải lớn hơn 0.');
    const existing = await trx('payments').where({ booking_id: context.booking.id, method: input.method, provider: env.paymentProvider, status: 'PENDING' }).orderBy('created_at', 'desc').first();
    if (existing) return paymentView(existing, context.booking, context.slot);
    const [payment] = await trx('payments')
      .insert({
        booking_id: context.booking.id,
        method: input.method,
        transaction_code: env.paymentProvider === 'SANDBOX' ? `SANDBOX-${randomUUID()}` : `SB${randomUUID().replaceAll('-', '').toUpperCase()}`,
        provider: env.paymentProvider,
        qr_details: env.paymentProvider === 'SEPAY' ? bankDetails() : null,
        status: 'PENDING',
        amount: context.booking.total_amount,
      })
      .returning('*');
    return paymentView(payment, context.booking, context.slot);
  });
}

export async function confirmPayment(user, input) {
  if (!env.paymentSandboxEnabled || env.paymentProvider !== 'SANDBOX') {
    throw new AppError(
      403,
      'SANDBOX_DISABLED',
      'Xác nhận thanh toán demo đang tắt. Cần tích hợp callback có chữ ký từ cổng thanh toán thật.',
    );
  }
  const paymentSnapshot = await db('payments')
    .where({ transaction_code: input.transaction_code })
    .first();
  if (!paymentSnapshot)
    throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Không tìm thấy giao dịch thanh toán.');
  const snapshot = await locateBooking(db, paymentSnapshot.booking_id);
  return db.transaction(async (trx) => {
    const context = await lockBooking(trx, snapshot);
    assertBookingAccess(user, context);
    const payment = await trx('payments').where({ id: paymentSnapshot.id }).forUpdate().first();
    if (payment.provider !== 'SANDBOX')
      throw new AppError(403, 'REAL_PAYMENT_REQUIRES_WEBHOOK', 'Thanh toán ngân hàng chỉ được xác nhận từ webhook.');
    return settlePayment(trx, context, payment, user.id);
  });
}

export async function receiveSandboxScan(token) {
  const id = readSandboxScanToken(token);
  const paymentSnapshot = await db('payments').where({ id, provider: 'SANDBOX' }).first();
  if (!paymentSnapshot) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Không tìm thấy giao dịch demo.');
  const snapshot = await locateBooking(db, paymentSnapshot.booking_id);
  return db.transaction(async (trx) => {
    const context = await lockBooking(trx, snapshot);
    const payment = await trx('payments').where({ id }).forUpdate().first();
    const paid = await settlePayment(trx, context, payment, null);
    return { payment_id: paid.id, amount: paid.amount, status: paid.status, demo: true };
  });
}

async function settlePayment(trx, context, payment, actorId, providerTransactionId = null) {
  // Same transaction code can be delivered again safely, even after the
  // booking was completed or rescheduled; no second debit or state changes.
  if (payment.status === 'PAID') return { ...payment, idempotent: true };
  if (payment.status !== 'PENDING')
    throw conflict('PAYMENT_FINALIZED', 'Giao dịch đã kết thúc, không thể xác nhận lại.');
  assertOperational(context.court);
  assertPayable(context);
  if (Number(payment.amount) !== Number(context.booking.total_amount)) {
    throw conflict('PAYMENT_AMOUNT_MISMATCH', 'Số tiền giao dịch không khớp với đơn.');
  }
  const [paid] = await trx('payments')
    .where({ id: payment.id })
    .update({ status: 'PAID', ...(providerTransactionId ? { provider_transaction_id: providerTransactionId } : {}), updated_at: trx.fn.now() })
    .returning('*');
  // A successful attempt closes all alternatives. They must not remain
  // apparently payable after the booking was confirmed.
  await trx('payments').where({ booking_id: context.booking.id, status: 'PENDING' })
    .whereNot({ id: payment.id }).update({ status: 'FAILED', updated_at: trx.fn.now() });
  await trx('bookings')
    .where({ id: context.booking.id })
    .update({ status: 'CONFIRMED', updated_at: trx.fn.now() });
  // Check the deadline at the actual state transition as well. The clock
  // captured in lockBooking may be stale after database/payment work.
  const reserved = await trx('time_slots')
    .where({ id: context.slot.id, status: 'HELD' })
    .where('held_until', '>', trx.raw('clock_timestamp()'))
    .update({
      status: 'BOOKED',
      held_until: null,
      version: trx.raw('version + 1'),
      updated_at: trx.fn.now(),
    });
  if (reserved !== 1)
    throw conflict('HOLD_EXPIRED', 'Thời gian giữ chỗ đã hết trước khi xác nhận thanh toán.');
  await writeAudit(trx, {
    actorId,
    action: providerTransactionId ? 'PAYMENT_CONFIRMED_SEPAY' : 'PAYMENT_CONFIRMED_SANDBOX',
    entityType: 'payment',
    entityId: payment.id,
    before: { status: payment.status },
    after: { status: paid.status, booking_id: payment.booking_id, amount: payment.amount },
  });
  return paid;
}

export async function getPayment(user, id) {
  const payment = await db('payments').where({ id }).first();
  if (!payment) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Không tìm thấy giao dịch thanh toán.');
  const booking = await locateBooking(db, payment.booking_id);
  assertBookingAccess(user, booking);
  const slot = await db('time_slots').where({ id: booking.time_slot_id }).first();
  return paymentView(payment, booking, slot);
}

export async function receiveSepayWebhook(input) {
  const eventId = String(input.id);
  const code = transferCode(input);
  const paymentSnapshot = code ? await db('payments').where({ transaction_code: code, provider: 'SEPAY' }).first() : null;
  const snapshot = paymentSnapshot ? await locateBooking(db, paymentSnapshot.booking_id) : null;
  return db.transaction(async (trx) => {
    // Keep the booking lock hierarchy identical to confirm and hold expiration.
    const context = snapshot ? await lockBooking(trx, snapshot) : null;
    const inserted = await trx('payment_webhook_events').insert({
      id: eventId, payment_id: paymentSnapshot?.id || null, payload: input, result: 'RECEIVED',
    }).onConflict('id').ignore().returning('id');
    if (!inserted.length) return { received: true, duplicate: true };
    let result = 'IGNORED';
    let reason = 'Không tìm thấy mã thanh toán hoặc giao dịch không phải tiền vào.';
    if (context && input.transferType === 'in') {
      const payment = await trx('payments').where({ id: paymentSnapshot.id }).forUpdate().first();
      const details = payment.qr_details;
      result = 'REVIEW';
      reason = 'Sai tài khoản nhận, ngân hàng hoặc số tiền; cần đối soát thủ công.';
      if (details && input.accountNumber === details.account_number &&
          input.gateway.toLowerCase() === details.bank_name.toLowerCase() &&
          Number(input.transferAmount) === Number(payment.amount) &&
          Number(payment.amount) === Number(context.booking.total_amount)) {
        if (payment.provider_transaction_id === eventId) {
          result = 'PAID';
        } else if (payment.status === 'PENDING') {
          try {
            // A savepoint retains the webhook for reconciliation if settlement fails.
            await trx.transaction((settlement) => settlePayment(settlement, context, payment, null, eventId));
            result = 'PAID';
          } catch (error) {
            if (!(error instanceof AppError) || error.status !== 409) throw error;
            reason = error.message;
          }
        } else {
          reason = 'Đã có giao dịch khác hoặc đơn đã kết thúc; cần đối soát khoản tiền này.';
        }
      }
      if (result === 'REVIEW') await writeAudit(trx, {
        actorId: null, action: 'PAYMENT_REQUIRES_REVIEW', entityType: 'payment', entityId: payment.id,
        after: { webhook_id: eventId, amount: input.transferAmount }, reason,
      });
    }
    await trx('payment_webhook_events').where({ id: eventId }).update({ result });
    return { received: true, result };
  });
}
