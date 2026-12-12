# Ký tay nội bộ trong Văn phòng số

## Ký một văn bản đi

1. Người lập mở **Văn phòng số → Văn bản đi**, lưu văn bản và chọn **Trình duyệt**.
2. Người khác có quyền duyệt chọn **Phê duyệt**. Chính tài khoản này mở bản đã duyệt, chọn **Ký nội bộ** và đọc bản xem trước. Tài khoản phải còn vai trò `approver` hoặc `admin` và đủ quyền đọc, in nội dung. Người lập không thể tự ký.
3. Dùng chuột, bút hoặc ngón tay để ký vào khung **Ký tay**. Dùng **Hoàn tác** để bỏ nét cuối hoặc **Xóa ký lại** để bắt đầu lại. Nếu đã có bản ký tay trên giấy, chọn **Chọn ảnh chữ ký** và mở PNG hoặc JPG tối đa 4 MB. Nên cắt sát chữ ký và dùng nền trắng hoặc trong suốt. Xem lại nét mực xanh trong khung rồi chọn **Xác nhận ký nội bộ**. ERP chèn nét ký ở chân trang cuối của PDF, ghi tài khoản và giờ UTC, rồi ký bằng khóa tổ chức. Mỗi phiên bản chỉ có một bản ký. Gửi lại yêu cầu sẽ nhận lại bản đã lưu. Trạng thái nghiệp vụ vẫn là **Đã duyệt**.
4. Mở **Đã ký nội bộ** để **Tải PDF đã ký** và **Tải chữ ký rời** (JSON). Lưu cả hai tệp cùng nhau. Chữ ký Ed25519 nằm trong JSON. PDF không chứa chữ ký PAdES hay chứng thư cá nhân.
5. Để kiểm tra, dùng **Đối chiếu PDF trên máy** với tệp tối đa 8 MiB. Trình duyệt tính SHA-256 tại chỗ rồi đối chiếu với bản ký đã được máy chủ xác minh. Tệp được chọn không gửi lên máy chủ. Dùng HTTPS hoặc localhost.

Trình duyệt dùng [Signature Pad](https://github.com/szimek/signature_pad) để thu nét ký và chuyển nét vẽ hoặc ảnh thành vùng mực 540 × 180 điểm trước khi gửi. Máy chủ nhận vùng mực khi xác nhận. ERP không lưu tệp ảnh gốc hay tạo kho mẫu chữ ký dùng lại. Người có PDF có thể sao chép hình chữ ký, vì vậy chỉ chia sẻ với người được phép xem. Hệ thống ghi nhận tài khoản xác nhận và tính toàn vẹn của tài liệu, không giám định người viết.

Máy chủ chỉ cho phép tra cứu bản ký của phiên bản hiện hành đã duyệt. Sau khi hủy văn bản, bản ký vẫn lưu trong cơ sở dữ liệu và API từ chối phiên bản cũ. Bản đã tải có thể kiểm tra ngoại tuyến nhưng kết quả đó không cho biết văn bản đã bị hủy hay chưa. ERP không tự gửi bản ký cho nơi nhận.

## Cấu hình PostgreSQL

Bật ứng dụng `digital-office` trong `ERP_APPS`. Đặt `ERP_OFFICE_SIGNING_KEY_FILE` trỏ tới tệp nhị phân gồm đúng **32 byte ngẫu nhiên** dành riêng cho ký nội bộ. Khi thiếu cấu hình này, chức năng ký trả HTTP 503 và quy trình phê duyệt vẫn hoạt động. Chế độ phát triển trong bộ nhớ dùng khóa tạm và mất cả dữ liệu lẫn khóa khi khởi động lại.

Chỉ khi khởi tạo lần đầu trên máy Linux, tạo khóa bên ngoài kho mã nguồn trong thư mục bảo mật đã có sẵn. Ví dụ dưới đây dùng UID 10001 của API trong Docker và ngăn ghi đè tệp đã có.

```sh
(
  set -euC
  umask 077
  openssl rand 32 > /etc/openviet/office-signing.bin
  chown 10001 /etc/openviet/office-signing.bin
  chmod 0400 /etc/openviet/office-signing.bin
)
```

Với Docker Compose, dùng bản dựng chứa tính năng này cho cả API và Web. Sau khi cấu hình môi trường theo [hướng dẫn triển khai](../deploy/prod/README.md), chạy từ thư mục gốc của repo và giữ tệp cấu hình bổ sung trong những lần triển khai sau.

```sh
cd deploy/prod
export ERP_OFFICE_SIGNING_KEY_PATH=/etc/openviet/office-signing.bin
docker compose -f compose.yaml -f compose.signing.yaml up -d --build
```

Tệp bổ sung gắn khóa chỉ đọc vào API. Mọi bản sao API của cùng hệ thống cần cùng khóa gốc. Dùng tài khoản PostgreSQL chịu chính sách RLS. Với `OVF_AUTO_MIGRATE=1`, API chạy [migration](../crates/erp-server/office-migrations/21001_internal_signature.sql) khi đã cấu hình khóa. Nếu quản lý lược đồ thủ công, chạy migration bằng SQLx sau khi tạo bảng tài liệu Framework.

**Sao lưu khóa riêng biệt với cơ sở dữ liệu.** Không dùng lại khóa đăng nhập, không đưa khóa vào Git, log hay ứng dụng Web. Bản này chưa quản lý nhiều đời khóa. Thay hoặc mất khóa gốc khiến API không xác minh được chữ ký cũ. Giữ khóa công khai đã xác nhận của từng tổ chức để kiểm tra bản lưu ngoại tuyến.

## Kiểm tra ngoại tuyến

Quản trị viên lấy `proof.public_key` từ một bản ký đã được xác minh trực tiếp trên ERP của tổ chức, sau đó cấp khóa công khai qua kênh tin cậy độc lập. Không lấy khóa tin cậy từ chính tệp JSON đang cần kiểm tra. Dùng Node.js từ thư mục gốc của repo.

```sh
node scripts/verify-internal-signature.mjs van-ban.pdf van-ban.json "$OFFICE_PUBLIC_KEY_HEX"
```

Khóa công khai gồm 64 ký tự hex. Công cụ trả mã 0 khi khớp và in mã tổ chức, văn bản, phiên bản, tài khoản, giờ ký và SHA-256. Đối chiếu các thông tin này với hồ sơ cần kiểm tra. Mã khác 0 báo lỗi.

Máy chủ dùng HMAC-SHA256 để tách khóa theo mã tổ chức và [ring](https://github.com/briansmith/ring) để ký Ed25519. Chữ ký bao phủ đúng các byte UTF-8 của chuỗi `payload`. Chuỗi chứa mảng JSON theo thứ tự `["OpenViet.Office.v1", tenant, document, version, approver, signed_at, snapshot, pdf_sha256]`. Các giá trị ngoài chuỗi như `can_sign` chỉ phục vụ giao diện. Tài khoản xác nhận được ghi nhận theo phiên đăng nhập ERP. Khóa do máy chủ quản lý chung cho tổ chức.

## Kiểm thử cục bộ

Sau khi dựng API debug và Web, với Playwright và trình duyệt Chromium có sẵn, chạy `node scripts/test-erp-apps-local.mjs --signing`. Thêm `--image` để xác nhận bằng ảnh hoặc `--multipage` để thử tài liệu nhiều trang trong khung nhìn hẹp. Bài kiểm thử dùng hai tài khoản tạm, tải PDF và chữ ký rời, kiểm tra bằng Node.js và thử sai khóa, sai tệp, sửa nội dung, tải lại trang.
