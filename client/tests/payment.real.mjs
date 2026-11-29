import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createServer } from 'vite';
import { launchChrome } from './real/chrome.mjs';
import { runApiCheckoutCheck } from './api.browser.mjs';

// Always create a fresh, isolated local test database. Never reset an existing DB.
const name = `sportbooking_qr_${Date.now()}_test`;
const adminUrl = process.env.QR_TEST_ADMIN_URL || 'postgres://sportbooking:sportbooking_dev@127.0.0.1:5432/postgres';
const adminAddress = new URL(adminUrl);
if (!['localhost', '127.0.0.1', '[::1]'].includes(adminAddress.hostname)) throw new Error('QR test requires local PostgreSQL.');
const admin = new pg.Client({ connectionString: adminUrl });
await admin.connect();
try { await admin.query(`CREATE DATABASE "${name}"`); } finally { await admin.end(); }
adminAddress.pathname = `/${name}`;
process.env.DATABASE_URL = adminAddress.toString();
process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.NODE_ENV = 'test';
process.env.PAYMENT_PROVIDER = 'SANDBOX';
process.env.PAYMENT_SANDBOX_ENABLED = 'true';
process.env.VITE_DATA_MODE = 'api';
const { app } = await import('../../server/src/app.js');
const { db } = await import('../../server/src/db/knex.js');
const { env } = await import('../../server/src/config/env.js');
const { expireHolds } = await import('../../server/src/jobs/holdExpiration.job.js');
const artifacts = new URL('./test-artifacts/payment/', new URL('../', import.meta.url));
await mkdir(artifacts, { recursive: true });
let backend, vite, browser, phone;
try {
  await db.migrate.latest({ directory: fileURLToPath(new URL('../../server/src/db/migrations', import.meta.url)) });
  await db.seed.run({ directory: fileURLToPath(new URL('../../server/src/db/seeds', import.meta.url)) });
  backend = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const apiBase = `http://127.0.0.1:${backend.address().port}`;
  vite = await createServer({ root: fileURLToPath(new URL('../', import.meta.url)), server: { host: '127.0.0.1', port: 0, strictPort: false, proxy: { '/api': { target: apiBase, changeOrigin: true } } } });
  await vite.listen();
  const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  env.paymentSandboxPublicUrl = base;
  async function api(path, body, token, headers = {}) {
    const response = await fetch(`${apiBase}/api${path}`, { method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const payload = await response.json(); assert.equal(payload.success, true, JSON.stringify(payload)); return payload.data;
  }
  const { token } = await api('/auth/login', { email: 'customer@example.com', password: 'Demo@12345' });
  async function hold() {
    const slot = await db('time_slots').where({ status: 'AVAILABLE' })
      .whereRaw("(slot_date + start_time) AT TIME ZONE 'Asia/Ho_Chi_Minh' > clock_timestamp() + interval '1 day'")
      .orderBy('slot_date').orderBy('start_time').first();
    return api('/bookings/online', { time_slot_id: slot.id }, token);
  }
  browser = await launchChrome(artifacts);
  const { send, evaluate, until, click, shot } = browser;
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `if(location.origin===${JSON.stringify(base)})localStorage.setItem('sportbooking.token',${JSON.stringify(token)});` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1365, height: 1000, deviceScaleFactor: 1, mobile: false });
  const booking = await hold();
  await browser.navigate(`${base}/checkout/${booking.id}`);
  await until(`document.querySelector('.payment-qr img')?.naturalWidth > 0 && !!document.querySelector('.payment-waiting')`);
  await shot('sandbox-qr-desktop');
  const payment = await db('payments').where({ booking_id: booking.id }).first();
  await browser.navigate(`${base}/checkout/${booking.id}`);
  await until(`!!document.querySelector('.payment-qr img')`);
  assert.equal(Number((await db('payments').where({ booking_id: booking.id }).count('* as n').first()).n), 1);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await shot('sandbox-qr-mobile');
  assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.includes('thanh toán'))`), false);
  const view = await api(`/payments/${payment.id}`, null, token);
  const scannedUrl = view.qr.scan_url;
  // Loading the URL without running the phone page must never record a payment.
  assert.equal((await fetch(scannedUrl)).status, 200);
  assert.equal((await db('payments').where({ id: payment.id }).first()).status, 'PENDING');
  phone = await launchChrome(artifacts);
  await phone.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await phone.navigate(scannedUrl);
  await phone.until(`!!document.querySelector('.demo-payment-success')`);
  assert.equal(await phone.evaluate(`localStorage.getItem('sportbooking.token')`), null);
  await phone.shot('phone-scan-success');
  const retryUrl = new URL(scannedUrl); retryUrl.searchParams.set('retry', '1');
  await phone.navigate(retryUrl.toString());
  await phone.until(`!!document.querySelector('.demo-payment-success')`);
  assert.equal(Number((await db('audit_logs').where({ entity_id: payment.id, action: 'PAYMENT_CONFIRMED_SANDBOX' }).count('* as n').first()).n), 1);
  await phone.close(); phone = null;
  await until(`!!document.querySelector('.badge--CONFIRMED') && !!document.querySelector('.success-panel')`);
  assert.equal((await db('payments').where({ id: payment.id }).first()).status, 'PAID');
  assert.equal((await db('time_slots').where({ id: booking.time_slot_id }).first()).status, 'BOOKED');
  await shot('sandbox-success');
  console.log('PASS real browser + HTTP + PostgreSQL: automatic QR, second unauthenticated phone browser opens scanned URL, checkout automatically becomes PAID/CONFIRMED/BOOKED');

  Object.assign(env, { paymentProvider: 'SEPAY', paymentBankBin: '970422', paymentBankName: 'MBBank',
    paymentAccountNumber: '123456789', paymentAccountName: 'SPORTBOOKING TEST', sepayWebhookApiKey: randomBytes(32).toString('hex') });
  const realBooking = await hold();
  await browser.navigate(`${base}/checkout/${realBooking.id}`);
  await until(`!!document.querySelector('.payment-qr img') && document.body.innerText.includes('SPORTBOOKING TEST')`);
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.includes('Xác nhận thanh toán demo'))`), false);
  const transfer = await db('payments').where({ booking_id: realBooking.id }).first();
  // Verify the generated VietQR URL, without moving money or requiring the QR host to be online.
  assert.equal(new URL(transfer.qr_details ? (await api(`/payments/${transfer.id}`, null, token)).qr.image_url : '').searchParams.get('addInfo'), transfer.transaction_code);
  await api('/payments/webhooks/sepay', { id: 9000001, gateway: 'MBBank', accountNumber: '123456789',
    transferType: 'in', transferAmount: transfer.amount, content: transfer.transaction_code }, null,
    { Authorization: `Apikey ${env.sepayWebhookApiKey}` });
  await until(`!!document.querySelector('.badge--CONFIRMED') && !!document.querySelector('.success-panel')`);
  await shot('sepay-webhook-success');
  console.log('PASS real browser: SePay authenticated test callback automatically updates checkout');

  const lateBooking = await hold();
  await browser.navigate(`${base}/checkout/${lateBooking.id}`);
  await until(`!!document.querySelector('.payment-qr img')`);
  await db('time_slots').where({ id: lateBooking.time_slot_id }).update({ held_until: db.raw("clock_timestamp() - interval '1 second'") });
  await expireHolds();
  await until(`!!document.querySelector('.badge--EXPIRED') && !document.querySelector('.payment-qr img')`);
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Tạo mã QR thanh toán')`), false);
  await shot('expired');
  assert.deepEqual(browser.errors, []);
  console.log(`PASS real browser: expiration removes QR. Evidence: ${fileURLToPath(artifacts)}. Database retained: ${name}`);
  await runApiCheckoutCheck({ clientRoot: fileURLToPath(new URL('../', import.meta.url)), ...browser, pass: console.log });
} finally {
  await phone?.close(); await browser?.close(); await vite?.close();
  if (backend) await new Promise((resolve) => backend.close(resolve));
  await db.destroy();
}
