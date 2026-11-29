import assert from 'node:assert/strict';
import { createServer } from 'vite';
import QRCode from 'qrcode';
import { createFixtures } from '../src/mocks/data.js';

// Browser contract check; real HTTP + PostgreSQL is covered by payment.real.mjs.
export async function runApiCheckoutCheck({ clientRoot, send, evaluate, until, pass, setIntercept }) {
  const previousMode = process.env.VITE_DATA_MODE;
  process.env.VITE_DATA_MODE = 'api';
  const server = await createServer({ root: clientRoot, server: { host: '127.0.0.1', port: 0, strictPort: false } });
  let script;
  const calls = [], failures = [];
  try {
    await server.listen();
    const base = `http://127.0.0.1:${server.httpServer.address().port}`;
    const db = createFixtures(Date.now()), user = db.users[0], booking = db.bookings.find((b) => b.customer_id === user.id && b.status === 'PENDING');
    const payment = { id: crypto.randomUUID(), booking_id: booking.id, transaction_code: 'SANDBOX-TEST',
      status: 'PENDING', sandbox: true, sandbox_enabled: true, amount: booking.total_amount,
      created_at: new Date().toISOString(), qr: { image_url: await QRCode.toDataURL('sportbooking:sandbox:test') } };
    let created = false;
    setIntercept(async ({ requestId, request }) => {
      try {
        const path = new URL(request.url).pathname.replace(/^\/api/, '');
        calls.push({ method: request.method, path });
        let data;
        if (path === '/auth/me') data = { user };
        else if (path === `/bookings/${booking.id}`) data = booking;
        else if (path === `/bookings/${booking.id}/history`) data = { booking, payments: created ? [payment] : [] };
        else if (path === '/payments/create') { created = true; data = payment; }
        else if (path === `/payments/${payment.id}`) data = payment;
        else if (path === '/payments/confirm') { payment.status = 'PAID'; booking.status = 'CONFIRMED'; data = payment; }
        const payload = data ? { success: true, data, server_time: new Date().toISOString() } : { success: false, error: { code: 'TEST_UNEXPECTED_ROUTE', message: 'Unexpected HTTP request' }, server_time: new Date().toISOString() };
        await send('Fetch.fulfillRequest', { requestId, responseCode: data ? 200 : 404, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify(payload)).toString('base64') });
      } catch (error) {
        if (error.message !== 'Invalid InterceptionId.') failures.push(error.message);
      }
    });
    await send('Fetch.enable', { patterns: [{ urlPattern: `${base}/api/*`, requestStage: 'Request' }] });
    script = await send('Page.addScriptToEvaluateOnNewDocument', { source: `if(location.origin===${JSON.stringify(base)})localStorage.setItem('sportbooking.token','test-only-api-session');` });
    await send('Page.navigate', { url: `${base}/checkout/${booking.id}` });
    await until(`!!document.querySelector('.payment-qr img') && !!document.querySelector('.payment-waiting')`);
    assert.equal(calls.filter((call) => call.path === '/payments/create').length, 1);
    await send('Page.reload');
    await until(`document.querySelector('.payment-qr img')?.complete && !!document.querySelector('.payment-waiting')`);
    assert.equal(calls.filter((call) => call.path === '/payments/create').length, 1);
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.includes('Xác nhận thanh toán'))`), false);
    payment.status = 'PAID'; booking.status = 'CONFIRMED';
    await until(`!!document.querySelector('.badge--CONFIRMED') && !!document.querySelector('.success-panel')`);
    assert.deepEqual(failures, []);
    assert.equal(calls.some((call) => call.path === '/payments/confirm'), false);
    pass('API checkout: QR tự hiện, khôi phục sau reload, tự cập nhật khi server báo đã thanh toán, không có nút xác nhận');
  } finally {
    if (script) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
    await send('Fetch.disable').catch(() => {}); setIntercept(null);
    await send('Page.navigate', { url: 'about:blank' }).catch(() => {});
    await server.close();
    if (previousMode === undefined) delete process.env.VITE_DATA_MODE; else process.env.VITE_DATA_MODE = previousMode;
  }
}
