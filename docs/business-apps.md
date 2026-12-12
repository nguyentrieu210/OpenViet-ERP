# Ứng dụng nghiệp vụ OpenViet ERP

Chọn ứng dụng trên trang chủ hoặc lưu đường dẫn của ứng dụng vào dấu trang. Ô tìm kiếm nhận cả tiếng Việt không dấu. Trong cùng phiên, chuyển ứng dụng sẽ giữ các thẻ và nội dung đang nhập. Hãy lưu bản nháp trước khi tải lại trang hoặc đóng trình duyệt.

| Ứng dụng | Đường dẫn | Dữ liệu và chức năng |
| --- | --- | --- |
| Kế toán & Sổ cái | `/?app=accounting` | Tài khoản, nhật ký, bảng cân đối phát sinh và sổ cái |
| Nhân sự | `/?app=people` | Phòng ban và hồ sơ nhân viên |
| Chấm công và nghỉ phép | `/?app=attendance` | Nhật ký chấm công và đơn nghỉ phép |
| Đề nghị thanh toán | `/?app=expenses` | Khoản chi và quy trình duyệt |
| Chi khảo sát GIS | `/?app=gis-expenses` | Liên kết dự án và [Bản đồ chi phí](survey-journey.md) để duyệt phiếu và xem chi phí đã ghi sổ |
| [Văn phòng số](digital-office.md) | `/?app=digital-office` | Văn bản đến, văn bản đi, công việc và biên bản họp |

## Chọn ứng dụng cho một bản triển khai

Mặc định máy chủ bật cả sáu ứng dụng. Đặt biến môi trường `ERP_APPS` cho dịch vụ API rồi khởi động lại dịch vụ để chọn một nhóm. Ví dụ, `ERP_APPS=digital-office` bật Văn phòng số cùng Nhân sự để tra cứu người phụ trách và phòng ban. `ERP_APPS=accounting,expenses` bật Kế toán, Đề nghị thanh toán và Nhân sự. Tên sai hoặc giá trị rỗng sẽ dừng khởi động và báo lỗi.

- Chấm công, Đề nghị thanh toán và Văn phòng số dùng danh mục Nhân sự. Chi khảo sát GIS cần Đề nghị thanh toán. Chức năng quyết toán khảo sát có khóa xác thực yêu cầu bật cả Kế toán và Chi khảo sát GIS.
- Máy chủ chỉ đăng ký biểu mẫu và tuyến API chuyên biệt của các ứng dụng đã bật. Tắt ứng dụng giữ nguyên dữ liệu lưu trong PostgreSQL. Cấu hình áp dụng cho toàn bộ tiến trình API. Vẫn cần phân quyền người dùng, tổ chức và hồ sơ ở máy chủ.
- API và web cần phát hành cùng phiên bản. Web đọc danh sách từ `GET /api/erp/apps`. Mã ứng dụng trên thanh điều hướng khác với vùng tên lưu trữ. Khi bật đủ sáu ứng dụng, `/api/health` báo ba nhóm metadata gồm `erp_core`, `hrm` và `digital_office`. Kế toán và GIS có dịch vụ riêng. Các định nghĩa chi phí trong `modules/expenses/doctypes.json` được ghép vào `erp_core` để giữ nguyên mã phiếu, dòng chi, quyền và tham chiếu GIS.
- Mã giao diện nằm trong OpenViet-Framework tại `apps/web/src/erp`. Lệnh `corepack pnpm build` tải commit `frameworkWeb` từ `package.json`, kiểm tra mã commit và dùng lockfile của Framework để dựng giao diện ERP. Thư mục `apps/web/dist` chỉ chứa kết quả dựng. Khi thay đổi giao diện, sửa trong Framework rồi kiểm thử với API trước khi cập nhật commit được ghim.

## Kiểm thử cục bộ

Sau khi chạy `cargo build -p ovf-erp-server`, `corepack pnpm install --frozen-lockfile` và `corepack pnpm build`, dùng Node với `@playwright/test` và Chromium. Có thể đặt `ERP_BROWSER_CHANNEL=chrome` nếu dùng Chrome đã cài.

```sh
node scripts/test-erp-apps-local.mjs
node scripts/test-erp-apps-local.mjs --office-only
```

Kịch bản dùng cổng loopback 5217 và 8217, tạo phiên thử nghiệm ngắn hạn và lưu dữ liệu trong bộ nhớ. Các tiến trình thử nghiệm tự dừng khi hoàn tất. Bộ kiểm thử Rust chạy bằng `cargo test --workspace`.
