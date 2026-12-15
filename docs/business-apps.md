# Quản trị doanh nghiệp với OpenViệt ERP

Chọn ứng dụng trên trang chủ hoặc lưu đường dẫn của ứng dụng vào dấu trang. Ô tìm kiếm nhận cả tiếng Việt không dấu. Trong cùng phiên, chuyển ứng dụng sẽ giữ các thẻ và nội dung đang nhập. Hãy lưu bản nháp trước khi tải lại trang hoặc đóng trình duyệt.

| Ứng dụng | Đường dẫn | Dữ liệu và chức năng |
| --- | --- | --- |
| Kế toán & Sổ cái | `/?app=accounting` | Tài khoản, nhật ký, bảng cân đối phát sinh và sổ cái |
| Nhân sự | `/?app=people` | Phòng ban và hồ sơ nhân viên |
| Chấm công và nghỉ phép | `/?app=attendance` | Nhật ký chấm công và đơn nghỉ phép |
| Đề nghị thanh toán | `/?app=expenses` | Khoản chi và quy trình duyệt |
| Chi khảo sát GIS | `/?app=gis-expenses` | Liên kết dự án và [Bản đồ chi phí](survey-journey.md) để duyệt phiếu và xem chi phí đã ghi sổ |
| [Văn phòng số](digital-office.md) | `/?app=digital-office` | Văn bản đến, văn bản đi, công việc và biên bản họp |

## Bảy phân hệ tùy chọn

| Ứng dụng | Đường dẫn | Chức năng |
| --- | --- | --- |
| Tiền lương | `/?app=payroll` | Tính lương theo nhân viên và ngày đầu kỳ, duyệt phiếu lương |
| Kho | `/?app=inventory` | Kho, mặt hàng, phiếu nhập xuất và tồn kho theo mặt hàng |
| Khách hàng | `/?app=crm` | Khách hàng, cơ hội, lịch liên hệ |
| Mua hàng | `/?app=purchasing` | Nhà cung cấp và duyệt đơn mua |
| Bán hàng | `/?app=sales` | Báo giá, đơn bán, khách hàng và kho |
| Sản xuất | `/?app=manufacturing` | Định mức, lệnh sản xuất và báo cáo sản lượng |
| Tài sản cố định | `/?app=assets` | Nguyên giá, khấu hao lũy kế, giá trị còn lại và bàn giao |

Để bật đủ 13 phân hệ, cấu hình API và dùng phiên bản web tương ứng.

```sh
ERP_APPS=accounting,people,attendance,expenses,gis-expenses,digital-office,payroll,inventory,crm,purchasing,sales,manufacturing,assets
```

Tiền lương và tài sản dùng danh mục nhân viên. Ngoài quản trị viên, người xem và người xử lý bảng lương cần vai trò nghiệp vụ `payroll` cùng quyền thao tác tương ứng. Tạo một phiếu cho mỗi nhân viên và ngày đầu kỳ. Thực lĩnh bằng số đơn vị nhân đơn giá, cộng phụ cấp và trừ khấu trừ. Doanh nghiệp nhập các khoản này bằng đồng Việt Nam. Chưa tự lấy ngày công, tính bảo hiểm hay thuế. Người phê duyệt phải khác người lập.

Đơn mua, đơn bán và lệnh sản xuất tham chiếu danh mục kho. Mỗi chứng từ mua bán hiện ghi một mặt hàng. Nhập phiếu kho riêng khi thực nhận hoặc thực giao. Báo cáo `GET /api/erp/inventory/balances` cộng nhập và trừ xuất từ tối đa 10.000 phiếu đã duyệt mà người dùng được xem. Bấm **Cập nhật tồn kho** sau khi duyệt. Báo cáo không giữ chỗ, không chặn tồn âm và không tự ghi sổ cái. Khấu hao lũy kế do kế toán cung cấp. Tắt phân hệ bằng cách bỏ mã trong cấu hình và khởi động lại API sau khi xử lý các ứng dụng phụ thuộc.

Chạy `node scripts/test-erp-apps-local.mjs --suite` sau khi dựng web và API để kiểm tra danh mục mở rộng bằng tài khoản tạm trong bộ nhớ.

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

## Kho và sổ cái

Trong **Kho → Nhập xuất tồn**, chọn kỳ, chuyển giữa số lượng và giá trị, lọc theo kho, mã hàng, số lô hoặc hạn dùng. Ngày đầu và cuối kỳ đều được tính. Chỉ các phiếu đã duyệt mà người xem được phép đọc mới tham gia báo cáo. Phiếu cũ không có số lô thuộc nhóm để trống. Khi xuất hàng cần nhập đúng số lô của phiếu nhập.

Báo cáo tính lại từ các phiếu theo ngày ghi nhận, sau đó theo thời điểm tạo và mã bản ghi. Giá vốn tạm tính theo bình quân di động riêng cho từng kho, mặt hàng và lô. Giá trị xuất được làm tròn đến sáu chữ số thập phân, lần xuất hết lấy toàn bộ giá trị còn lại. Nếu từng âm kho, báo cáo để trống giá vốn chưa xác định và tổng cuối kỳ. Nếu một lô có nhiều hạn dùng, cần kiểm tra lại phiếu. Mốc sắp hết hạn là 30 ngày kể từ cuối kỳ và chỉ tính cho lô còn hàng.

Trong **Kế toán & Sổ cái → Đối chiếu kho và sổ cái**, chọn các tài khoản tài sản bằng VND đã phát sinh để so sánh với giá trị kho cuối kỳ. Phần đối chiếu cần bật cả hai phân hệ. Số dư sổ là Nợ trừ Có đến ngày cuối kỳ. Chênh lệch là tồn cuối trừ số dư các tài khoản được chọn. Bộ lọc và tìm kiếm chỉ thay đổi các dòng trong bảng và tệp CSV. Khi bị giới hạn quyền theo đơn vị, số liệu kho có thể chỉ là một phần số liệu của công ty. Cần kiểm tra phạm vi trước khi kết luận.

Hai nguồn được đọc độc lập. Hãy làm mới nếu có thay đổi trong lúc đối chiếu. Báo cáo không tạo bút toán, không thay thế bước khóa sổ và không tự khớp từng chứng từ. Giới hạn hiện tại là 10.000 phiếu đã duyệt trong phạm vi được đọc, kể cả phiếu trước kỳ.
