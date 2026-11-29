import { createHmac, timingSafeEqual } from 'node:crypto';
import QRCode from 'qrcode';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/http.js';

export function assertPaymentConfiguration(method) {
  if (env.paymentProvider === 'SANDBOX') {
    if (!env.paymentSandboxEnabled) {
      throw new AppError(503, 'PAYMENT_NOT_CONFIGURED', 'Thanh toán demo đang tắt. Vui lòng liên hệ cơ sở.');
    }
    return;
  }
  if (env.paymentProvider !== 'SEPAY' || !/^\d{6}$/.test(env.paymentBankBin) ||
      !/^[a-zA-Z0-9]{1,19}$/.test(env.paymentAccountNumber) ||
      !env.paymentAccountName.trim() || !env.paymentBankName.trim() || env.sepayWebhookApiKey.length < 32) {
    throw new AppError(503, 'PAYMENT_NOT_CONFIGURED', 'Cơ sở chưa cấu hình đầy đủ thanh toán QR. Vui lòng liên hệ cơ sở.');
  }
  if (method !== 'BANK_TRANSFER') {
    throw new AppError(400, 'PAYMENT_METHOD_UNAVAILABLE', 'Hiện chỉ hỗ trợ chuyển khoản bằng mã QR.');
  }
}

export function bankDetails() {
  return {
    bank_bin: env.paymentBankBin, bank_name: env.paymentBankName,
    account_number: env.paymentAccountNumber, account_name: env.paymentAccountName,
  };
}

export function sandboxScanUrl(payment, slot) {
  let url;
  try {
    url = new URL('/demo-payment', env.paymentSandboxPublicUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
  } catch {
    throw new AppError(503, 'INVALID_DEMO_URL', 'Địa chỉ trang thanh toán demo chưa được cấu hình đúng.');
  }
  // A compact, purpose-specific signature keeps the QR easy to scan on a phone.
  const expires = Math.floor(new Date(slot.held_until).getTime() / 1000);
  const payload = `v1.${payment.id.replaceAll('-', '')}.${expires.toString(36)}`;
  const signature = createHmac('sha256', env.jwtSecret).update(`sandbox-payment:${payload}`).digest('base64url');
  const token = `${payload}.${signature}`;
  // The fragment is not sent in HTTP access logs or referrer headers.
  url.hash = token;
  return url.toString();
}

export function readSandboxScanToken(token) {
  if (!env.paymentSandboxEnabled || env.paymentProvider !== 'SANDBOX')
    throw new AppError(403, 'SANDBOX_DISABLED', 'Thanh toán demo đang tắt.');
  const match = /^v1\.([a-f0-9]{32})\.([a-z0-9]{1,10})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match)
    throw new AppError(400, 'INVALID_DEMO_QR', 'Mã QR demo không hợp lệ. Vui lòng quét lại mã trên trang đặt sân.');
  const payload = `v1.${match[1]}.${match[2]}`;
  const expected = createHmac('sha256', env.jwtSecret).update(`sandbox-payment:${payload}`).digest();
  const actual = Buffer.from(match[3], 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    throw new AppError(400, 'INVALID_DEMO_QR', 'Mã QR demo không hợp lệ. Vui lòng quét lại mã trên trang đặt sân.');
  const expires = Number.parseInt(match[2], 36);
  if (!Number.isSafeInteger(expires) || expires <= Math.floor(Date.now() / 1000))
    throw new AppError(410, 'DEMO_QR_EXPIRED', 'Mã QR đã hết hạn. Vui lòng chọn lại lịch sân.');
  return match[1].replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

export async function paymentView(payment, booking, slot) {
  const expired = booking.status === 'EXPIRED' || (booking.status === 'PENDING' &&
    (!slot.held_until || new Date(slot.held_until).getTime() <= Date.now()));
  const result = {
    ...payment, sandbox: payment.provider === 'SANDBOX',
    sandbox_enabled: payment.provider === 'SANDBOX' && env.paymentProvider === 'SANDBOX' && env.paymentSandboxEnabled,
    booking_status: booking.status, expires_at: booking.status === 'PENDING' ? slot.held_until : null,
    expired, qr: null,
  };
  if (payment.status !== 'PENDING' || booking.status !== 'PENDING' || expired) return result;
  if (payment.provider === 'SANDBOX') {
    if (!result.sandbox_enabled) return result;
    const scanUrl = sandboxScanUrl(payment, slot);
    result.qr = {
      image_url: await QRCode.toDataURL(scanUrl, { width: 360, margin: 3, errorCorrectionLevel: 'M' }),
      scan_url: scanUrl,
      content: payment.transaction_code,
    };
  } else if (payment.qr_details) {
    const details = payment.qr_details;
    const params = new URLSearchParams({ amount: String(payment.amount), addInfo: payment.transaction_code, accountName: details.account_name });
    result.qr = {
      ...details, content: payment.transaction_code,
      image_url: `https://img.vietqr.io/image/${details.bank_bin}-${details.account_number}-compact2.svg?${params}`,
    };
  }
  return result;
}

export function authenticateWebhook(header) {
  if (env.paymentProvider !== 'SEPAY' || env.sepayWebhookApiKey.length < 32) {
    throw new AppError(503, 'WEBHOOK_DISABLED', 'Webhook thanh toán chưa được cấu hình.');
  }
  const expected = Buffer.from(`Apikey ${env.sepayWebhookApiKey}`);
  const actual = Buffer.from(header || '');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new AppError(401, 'INVALID_WEBHOOK_KEY', 'Thông tin xác thực webhook không hợp lệ.');
  }
}

export function transferCode(input) {
  // Match the whole generated reference, never a partial order number.
  const matches = `${input.code || ''} ${input.content || ''}`.toUpperCase()
    .match(/\bSB[A-F0-9]{32}\b/g);
  const codes = [...new Set(matches || [])];
  return codes.length === 1 ? codes[0] : null;
}
