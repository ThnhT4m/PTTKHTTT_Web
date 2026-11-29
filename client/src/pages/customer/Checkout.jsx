import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { QrCode, ShieldCheck, CheckCircle2, RefreshCw, Copy } from 'lucide-react';
import { DATA_MODE, get, post } from '../../api/client';
import { BookingSummary, PageHeader, Loading, Notice, StatusBadge, money } from '../../components/shared';

export default function CheckoutPage() {
  const { bookingId } = useParams();
  return <Checkout key={bookingId} bookingId={bookingId} />;
}

function Checkout({ bookingId }) {
  const [booking, setBooking] = useState(null);
  const [payment, setPayment] = useState(null);
  const [error, setError] = useState('');
  const [offset, setOffset] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [revision, setRevision] = useState(0);
  const [copied, setCopied] = useState('');
  const [imageFailed, setImageFailed] = useState(false);
  const [imageRevision, setImageRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function load() {
      let pending = true;
      try {
        const result = await get(`/bookings/${bookingId}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setBooking(result.data);
        setOffset(Date.parse(result.server_time) - Date.now());
        pending = result.data.status === 'PENDING';
        if (pending && DATA_MODE === 'api') {
          // Resume an existing payment after reload without creating a new reference.
          const history = await get(`/bookings/${bookingId}/history`, { signal: controller.signal });
          const attempt = [...history.data.payments].filter((p) => p.status === 'PENDING')
            .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
          if (attempt) {
            const response = await get(`/payments/${attempt.id}`, { signal: controller.signal });
            if (!controller.signal.aborted) setPayment(response.data);
          } else if (!controller.signal.aborted && Date.parse(result.data.held_until) > Date.parse(result.server_time)) {
            const response = await post('/payments/create', { booking_id: bookingId, method: 'BANK_TRANSFER' }, { signal: controller.signal });
            if (!controller.signal.aborted) setPayment(response.data);
          }
        }
        if (!controller.signal.aborted) setError('');
      } catch (e) {
        if (!controller.signal.aborted) setError(e.message);
      } finally {
        if (!controller.signal.aborted && pending) timer = setTimeout(load, 4000);
      }
    }
    load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [bookingId, revision]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => { setImageFailed(false); }, [payment?.id]);

  const remaining = booking?.held_until && offset !== null
    ? Math.max(0, Math.ceil((Date.parse(booking.held_until) - now - offset) / 1000)) : 0;
  const paid = booking && ['CONFIRMED', 'COMPLETED'].includes(booking.status);
  const expired = booking && (booking.status === 'EXPIRED' || (booking.status === 'PENDING' && offset !== null && remaining === 0));
  const payable = booking?.status === 'PENDING' && !expired && offset !== null;
  async function copy(value, label) {
    try { await navigator.clipboard.writeText(String(value)); setCopied(`Đã sao chép ${label}.`); }
    catch { setCopied('Không thể sao chép tự động. Bạn có thể chọn và sao chép thông tin bên dưới.'); }
  }
  const refresh = () => { setError(''); setRevision((n) => n + 1); };
  if (!booking) return error ? <><Notice>{error}</Notice><button className="button button--secondary" onClick={refresh}>Thử lại</button><Link className="text-link" to="/my-bookings">Về lịch sử đặt sân</Link></> : <Loading />;
  return <>
    <PageHeader eyebrow="HOÀN TẤT LỊCH HẸN" title={paid ? 'Đã đặt sân thành công' : 'Thanh toán bằng mã QR'}
      description={paid ? 'Thanh toán đã được ghi nhận và sân của bạn đã được xác nhận.' : 'Quét mã QR để thanh toán. Lịch sân tự xác nhận khi nhận được giao dịch thành công.'} />
    <div className="checkout-grid">
      <div>
        <Notice>{error}</Notice>
        {paid ? <div className="panel success-panel">
          <CheckCircle2 size={52} /><h2>Đã đặt sân thành công!</h2>
          <p>Xem thông tin sân và giao dịch trong lịch sử đặt sân của bạn.</p>
          <Link to="/my-bookings" className="button button--primary">Xem lịch đặt của tôi</Link>
        </div> : <div className="panel">
          <div className="panel__header"><h2><QrCode size={20} /> Chuyển khoản QR</h2>
            {payment && <span className="chip">{payment.sandbox ? 'DEMO' : 'VIETQR'}</span>}
          </div>
          <div className="panel__body">
            {booking.status === 'PENDING' || expired ? <div className={`countdown ${expired ? 'countdown--expired' : ''}`} role="timer" aria-live="off">
              <span>{expired ? 'Thời hạn giữ chỗ đã kết thúc' : 'Thời gian giữ chỗ còn lại'}</span>
              <strong>{String(Math.floor(remaining / 60)).padStart(2, '0')}:{String(remaining % 60).padStart(2, '0')}</strong>
            </div> : <Notice>Đơn đã kết thúc và không thể thanh toán.</Notice>}
            {expired && <Notice>Đơn đã hết hạn. Không chuyển tiền theo mã cũ. Nếu đã chuyển khoản, vui lòng liên hệ cơ sở kèm mã giao dịch để được đối soát.</Notice>}
            {DATA_MODE === 'mock' && <Notice type="info">Bạn đang xem dữ liệu mẫu. Thanh toán QR khả dụng khi ứng dụng kết nối với máy chủ.</Notice>}
            {payable && DATA_MODE === 'api' && (!payment ? <>
              {!error && <p className="payment-waiting" role="status"><RefreshCw size={16} className="spin" /> Đang tạo mã QR…</p>}
            </> : <>
              {payment.sandbox && <Notice type="info">Dùng camera điện thoại quét mã và mở liên kết. Trang demo sẽ tự mô phỏng chuyển tiền, lịch sân ở đây tự cập nhật. Hai thiết bị cần kết nối cùng Wi-Fi.</Notice>}
              {payment.status === 'PENDING' && payment.qr ? <>
                <div className="payment-qr">
                  {imageFailed ? <><Notice>Không tải được ảnh QR. Bạn có thể thử lại hoặc chuyển khoản bằng thông tin bên dưới.</Notice><button className="button button--secondary" onClick={() => { setImageFailed(false); setImageRevision((n) => n + 1); }}>Tải lại mã QR</button></>
                    : <img key={`${payment.id}-${imageRevision}`} src={payment.qr.image_url} alt={payment.sandbox ? 'Mã QR thanh toán demo, không chuyển tiền' : `Mã VietQR thanh toán ${money(payment.amount)}`} width="320" height={payment.sandbox ? '320' : '380'} onError={() => setImageFailed(true)} />}
                </div>
                <dl className="summary-list payment-details">
                  {!payment.sandbox && <>
                    <div className="summary-list__row"><dt>Ngân hàng</dt><dd>{payment.qr.bank_name}</dd></div>
                    <div className="summary-list__row"><dt>Chủ tài khoản</dt><dd>{payment.qr.account_name}</dd></div>
                    <div className="summary-list__row"><dt>Số tài khoản</dt><dd>{payment.qr.account_number}<button className="icon-button" aria-label="Sao chép số tài khoản" onClick={() => copy(payment.qr.account_number, 'số tài khoản')}><Copy size={16} /></button></dd></div>
                  </>}
                  <div className="summary-list__row"><dt>Số tiền</dt><dd>{money(payment.amount)}<button className="icon-button" aria-label="Sao chép số tiền" onClick={() => copy(payment.amount, 'số tiền')}><Copy size={16} /></button></dd></div>
                  <div className="summary-list__row"><dt>Nội dung</dt><dd><code>{payment.transaction_code}</code><button className="icon-button" aria-label="Sao chép nội dung" onClick={() => copy(payment.transaction_code, 'nội dung chuyển khoản')}><Copy size={16} /></button></dd></div>
                </dl>
                <Notice type="info">{payment.sandbox ? 'Đây là môi trường thử nghiệm, không thu tiền thật.' : 'Giữ nguyên số tiền và nội dung chuyển khoản. Trang tự cập nhật khi ngân hàng báo giao dịch thành công.'}</Notice>
                <p className="payment-waiting" role="status"><RefreshCw size={16} className="spin" /> Đang chờ xác nhận thanh toán…</p>
              </> : <Notice>Giao dịch này không còn khả dụng. Hãy kiểm tra trạng thái đơn.</Notice>}
            </>)}
            <Notice type="success">{copied}</Notice>
            <div className="payment-actions">
              <Link className="button button--secondary button--wide" to="/my-bookings">Xem lịch sử đặt sân</Link>
              {expired && <Link className="button button--secondary button--wide" to={`/courts/${booking.court_id}/schedule`}>Chọn lại lịch sân</Link>}
            </div>
            <p className="secure-note"><ShieldCheck size={15} /> Thời hạn được tính theo thời gian máy chủ.</p>
          </div>
        </div>}
      </div>
      <aside className="panel"><div className="panel__header"><h2>Chi tiết đặt sân</h2><StatusBadge status={booking.status} /></div>
        <div className="panel__body"><BookingSummary booking={booking} /><small className="muted">Mã đơn: {booking.id}</small></div>
      </aside>
    </div>
  </>;
}
