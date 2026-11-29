# Thanh toán QR: frontend TV3 + backend main

Source thống nhất trên nhánh `main` gồm frontend từ `tv3/frontend-complete`, backend và phần thanh toán QR phát triển trên `codex/qr-payment`. Trang `/checkout/:bookingId` kết nối trực tiếp với backend và PostgreSQL; chế độ demo không chuyển tiền thật.

## Chạy local

```bash
npm ci
cp server/.env.example server/.env
cp client/.env.example client/.env
# Thay JWT_SECRET bằng chuỗi ngẫu nhiên ít nhất 32 ký tự.
docker compose up -d --wait db
npm run db:migrate
# Chỉ seed khi database trống; seed xóa dữ liệu demo cũ.
npm run db:seed
npm run dev
```

Frontend mặc định http://localhost:5173, backend http://localhost:4000/api. Vite có thể chọn cổng kế tiếp nếu 5173 đang được sử dụng. `client/.env` đặt `VITE_DATA_MODE=api`, `VITE_API_BASE=/api`, `VITE_PROXY_TARGET=http://localhost:4000`. Các yêu cầu `/api` đi qua proxy tới Express/PostgreSQL.

Tài khoản demo: `customer@example.com` / `Demo@12345`. Chọn sân → giữ chỗ → QR tự hiện → dùng camera điện thoại quét và mở liên kết → trang demo tự ghi nhận giao dịch → trang đặt sân tự hiện “Đã đặt sân thành công”. Không có nút tạo QR hoặc xác nhận thanh toán trên trang checkout. QR demo mở trang mô phỏng, không phải mã quét trong ứng dụng ngân hàng. Backend từ chối sandbox khi `NODE_ENV=production`.

## Nhận tiền qua VietQR + SePay

Điền các biến trong **server/.env** bằng tài khoản nhận tiền đã kết nối với SePay:

```dotenv
PAYMENT_PROVIDER=SEPAY
PAYMENT_SANDBOX_ENABLED=false
PAYMENT_BANK_BIN=970422
PAYMENT_BANK_NAME=MBBank
PAYMENT_ACCOUNT_NUMBER=<so-tai-khoan-nhan>
PAYMENT_ACCOUNT_NAME=<ten-chu-tai-khoan>
SEPAY_WEBHOOK_API_KEY=<khoa-bi-mat-ngau-nhien-it-nhat-32-ky-tu>
```

Mã BIN và tên ngân hàng ở trên chỉ minh họa MBBank. `PAYMENT_BANK_NAME` phải khớp trường `gateway` trong payload SePay. Thông tin nhận tiền được chốt vào payment khi tạo, tránh thay đổi QR cũ khi cấu hình tài khoản thay đổi. Không đặt khóa webhook trong biến `VITE_*` hoặc đưa `.env` lên Git.

Trên SePay, tạo webhook tiền vào cho đúng tài khoản ngân hàng:

- URL: `https://<dia-chi-api-cong-khai>/api/payments/webhooks/sepay`.
- Định dạng: JSON.
- Chứng thực: API Key; nhập cùng khóa `SEPAY_WEBHOOK_API_KEY`.
- Header gửi đến: `Authorization: Apikey <key>`.
- Mã thanh toán: dùng tiền tố `SB` nếu cấu hình bộ lọc mã. Server đọc cả `code` và `content`, nhận tham chiếu đầy đủ `SB` + 32 ký tự hex; không chấp nhận mã khớp một phần hoặc nhiều mã khác nhau trong cùng thông báo.
- Bật gửi lại khi HTTP status ngoài 200–299.

Khởi động lại backend sau khi sửa cấu hình. Địa chỉ `localhost` không nhận được webhook từ SePay; khi kiểm thử dùng địa chỉ HTTPS công khai trỏ về backend. Có thể dùng Test Mode của SePay trước khi thử chuyển tiền thật. Website chỉ hiện thành công khi backend nhận callback hợp lệ; trang checkout tự kiểm tra trạng thái.

Tài liệu chính thức: [VietQR Quick Link](https://www.vietqr.io/qr-dong), [SePay webhook và API Key](https://docs.sepay.vn/tich-hop-webhooks.html). Chưa có tài khoản ngân hàng/khóa SePay của chủ dự án trong cấu hình được bàn giao, nên mặc định local chạy SANDBOX. Kiểm thử tích hợp sử dụng callback SePay thử nghiệm có xác thực, chưa phát sinh giao dịch ngân hàng thật.

## API và trạng thái

| API | Quyền | Kết quả |
|---|---|---|
| `POST /api/payments/create` | CUSTOMER, chủ đơn | Body `{booking_id, method:"BANK_TRANSFER"}`; tạo hoặc dùng lại giao dịch PENDING cùng phương thức/provider |
| `GET /api/payments/:id` | CUSTOMER, chủ đơn | Payment, `qr`, `expires_at`, `expired`, `sandbox`, `sandbox_enabled`, `booking_status` |
| `POST /api/payments/confirm` | CUSTOMER, chủ đơn, SANDBOX | API tương thích cũ; frontend không gọi và không có nút xác nhận |
| `POST /api/payments/sandbox/scan` | Token quét QR có chữ ký, SANDBOX | Trang điện thoại tự POST `{token}` để mô phỏng giao dịch khi mở liên kết QR |
| `POST /api/payments/webhooks/sepay` | API Key SePay | Callback ngân hàng, HTTP 201 và `{success:true,data:{received:true,result}}` |

`qr.image_url` là PNG data URL trong sandbox, hoặc VietQR Quick Link trong SePay. `qr.scan_url` của sandbox là liên kết `/demo-payment#<token>` có chữ ký và hạn bằng thời gian giữ chỗ. Token nằm trong fragment để không xuất hiện trong HTTP access log/referrer; trang điện thoại không cần phiên đăng nhập của khách. GET ảnh/link không cập nhật tiền; JavaScript trên trang mô phỏng gửi POST, kiểm tra chữ ký/mục đích/hạn trước khi chuyển trạng thái. Mã giả, hết hạn, sai provider hoặc sandbox tắt đều bị từ chối. Endpoint quét có giới hạn số yêu cầu và xử lý lặp an toàn. `qr` là null sau thanh toán hoặc hết hạn. Số tiền lấy từ booking đã chốt trên server, không nhận số tiền/tài khoản/QR từ client.

Frontend kiểm tra đơn và payment mỗi 4 giây khi còn PENDING, tránh request chồng nhau và dừng khi rời trang/đơn kết thúc. Trang checkout tự tạo giao dịch khi chưa có; sau tải lại, khôi phục giao dịch đang chờ từ lịch sử, không tạo mã mới. Không tự ghi nhận tiền theo timer: chỉ trang được mở qua mã QR demo mới gửi giao dịch, hoặc callback SePay khi dùng provider SEPAY. Đếm ngược dùng `server_time` và `held_until`; QR bị ẩn khi hết thời hạn. Có sao chép số tài khoản, số tiền, nội dung và thông tin chuyển khoản thay thế khi ảnh QR không tải được.

Một callback chỉ được xác nhận khi khớp tài khoản nhận, ngân hàng, nội dung riêng của payment và đúng số tiền. Chuyển `payment PAID`, `booking CONFIRMED`, `slot BOOKED` cùng transaction và audit. Khóa dòng theo thứ tự venue → court → slot → booking → payment; kiểm tra deadline lần nữa ngay khi chuyển slot sang BOOKED.

Migration `002_qr_payments.js` thêm provider/thông tin QR chốt theo giao dịch, mã giao dịch ngân hàng duy nhất và bảng `payment_webhook_events`. ID webhook là khóa duy nhất: callback lặp được trả thành công, một giao dịch ngân hàng không thể trả tiền cho hai đơn. Transaction lỗi sẽ rollback để lần gửi lại có thể xử lý.

## Đối soát ngoại lệ

Không tự xác nhận khi sai số tiền, sai tài khoản/ngân hàng, đã có khoản thanh toán khác hoặc tiền đến sau hạn. Callback đã xác thực được lưu với kết quả:

- `PAID`: xác nhận thành công.
- `REVIEW`: nhận được tiền nhưng không thể tự khớp; lưu audit `PAYMENT_REQUIRES_REVIEW` để quản trị đối soát.
- `IGNORED`: tiền ra, mã không tìm thấy hoặc nội dung chứa nhiều mã.

Giữ nguyên giao dịch cần đối soát; không tự hoàn tiền hoặc chiếm lại slot đã được khách khác giữ. Admin xem audit qua màn hình nhật ký/API `/api/admin/audit-logs?action=PAYMENT_REQUIRES_REVIEW`; payload đầy đủ nằm ở `payment_webhook_events` trong database. Hoàn tiền thực tế cần nhân sự xử lý qua ngân hàng; chức năng này không phát lệnh hoàn tiền ngân hàng tự động.

## Kiểm chứng

```bash
npm run check:server
npm test
npm test -w client
npm run build
# Cần Chrome/Chromium; đặt CHROME_PATH theo máy.
CHROME_PATH=/duong/dan/chrome npm run test:payment:browser -w client
```

Backend sử dụng database `_test` riêng. Bộ `test:payment:browser` tạo database local mới `sportbooking_qr_<timestamp>_test`, không reset database có sẵn, chạy Express + Vite thật và kiểm tra PostgreSQL sau thao tác trình duyệt. Có thể đổi kết nối PostgreSQL quản trị local qua `QR_TEST_ADMIN_URL`. Giữ database test và ảnh trong `client/test-artifacts/payment/` để đối chiếu.

Đã kiểm chứng: QR demo và VietQR URL theo đơn, tải lại giữ nguyên payment, giao diện 390px không tràn ngang, trang điện thoại thứ hai không đăng nhập mở liên kết QR và tự cập nhật PAID/CONFIRMED/BOOKED trên checkout, callback SePay thử nghiệm tự cập nhật UI, hết hạn ẩn QR. Backend bổ sung các trường hợp callback trùng/đồng thời, sai thông tin nhận/số tiền, hạn đã qua, ID webhook dùng lại cho đơn khác, quyền chủ đơn và thiếu cấu hình. Đây là kiểm thử phần mềm với callback thử nghiệm; chưa kiểm chứng nhận tiền từ tài khoản SePay thật.

Kết quả lần bàn giao: backend **54/54 đạt**, kiểm tra cú pháp backend và build frontend đạt; toàn bộ 9 file kiểm thử unit/mock/API frontend đạt; kiểm thử payment riêng trên Chrome + HTTP + PostgreSQL và HTTP fixture đều đạt. Đã xem ảnh giao diện điện thoại để kiểm tra bố cục. Bộ `test:browser` tổng của nhánh TV3 dừng ở `client/tests/customer.browser.mjs:56` khi đổi ngày lịch sân (trước phần thanh toán); chưa coi bộ tổng đó là đạt. Bằng chứng payment nằm trong bộ kiểm thử độc lập nêu trên.

Theo lựa chọn của chủ dự án, cấu hình local giữ `PAYMENT_PROVIDER=SANDBOX` và `PAYMENT_SANDBOX_ENABLED=true`: chỉ mô phỏng, không yêu cầu tài khoản ngân hàng hoặc SePay.


## Quét QR demo bằng điện thoại

Đặt `PAYMENT_SANDBOX_PUBLIC_URL` trong `server/.env` bằng địa chỉ frontend mà điện thoại truy cập được. Ví dụ `http://192.168.1.10:5173`; thay bằng địa chỉ Wi-Fi thực tế của máy chạy frontend. Điện thoại và máy tính cùng Wi-Fi, backend/frontend đang chạy. Nếu đổi Wi-Fi/IP hoặc cổng Vite, cập nhật địa chỉ này và khởi động lại backend. Không dùng `localhost` trong mã dành cho điện thoại vì nó sẽ trỏ vào chính điện thoại.

Dùng camera hoặc trình quét QR để mở liên kết; trang “Thanh toán demo” tự mô phỏng chuyển tiền và hiển thị thành công. Trang checkout trên máy tính tự đổi trạng thái trong tối đa khoảng 4 giây sau khi backend ghi nhận giao dịch. Không dùng ứng dụng ngân hàng cho mã demo này. Bộ kiểm thử payment chạy hai phiên Chrome độc lập, xác nhận trang điện thoại không có token đăng nhập, mở lại mã không ghi trùng, và trang checkout không gửi `/payments/confirm`.
