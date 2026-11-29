import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { CheckCircle2, LoaderCircle, QrCode } from 'lucide-react';
import { post } from '../../api/client';
import { money, Notice } from '../../components/shared';

export default function DemoPaymentPage() {
  const { hash } = useLocation();
  const [payment, setPayment] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    setPayment(null); setError('');
    const token = hash.slice(1);
    if (!token) {
      setError('Thiếu thông tin thanh toán. Vui lòng quét mã QR trên trang đặt sân.');
      return () => controller.abort();
    }
    async function transfer(attempt = 0) {
      try {
        const result = await post('/payments/sandbox/scan', { token }, { signal: controller.signal });
        if (!controller.signal.aborted) { setPayment(result.data); setError(''); }
      } catch (e) {
        if (controller.signal.aborted) return;
        if ((!e.status || e.status >= 500) && attempt < 2) {
          timer = setTimeout(() => transfer(attempt + 1), 2000);
        } else setError(e.message);
      }
    }
    transfer();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [hash]);
  return <main className="demo-payment">
    <section className="panel success-panel">
      <span className="chip">THANH TOÁN DEMO</span>
      {payment ? <div className="demo-payment-success" role="status">
        <CheckCircle2 size={64} />
        <h1>Đã chuyển tiền demo</h1>
        <p className="demo-payment-amount">{money(payment.amount)}</p>
        <p>Lịch sân đã được đặt thành công. Trang đặt sân trên máy tính sẽ tự cập nhật.</p>
        <p className="muted">Bạn có thể đóng trang này. Không có tiền thật được chuyển.</p>
      </div> : error ? <><QrCode size={52} /><h1>Chưa thể thanh toán</h1><Notice>{error}</Notice><p className="muted">Vui lòng quay lại trang đặt sân và quét mã còn hiệu lực.</p></>
        : <div role="status"><LoaderCircle size={52} className="spin" /><h1>Đang chuyển tiền demo…</h1><p>Hệ thống đang gửi giao dịch mô phỏng và xác nhận lịch sân của bạn.</p></div>}
    </section>
  </main>;
}
