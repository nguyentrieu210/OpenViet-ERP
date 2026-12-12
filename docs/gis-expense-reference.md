# Tham chiếu dự án GIS trên phiếu chi khảo sát

ERP lưu một tham chiếu chỉ đọc từ phiếu **Đề nghị thanh toán** đã tồn tại sang một dự án OpenVietGIS. Người dùng có quyền đọc và cập nhật phiếu mở **Chi khảo sát GIS** trong Workbench hoặc bảng lệnh, chọn phiếu nháp, chọn dự án và xác nhận. ERP giữ nguyên trạng thái, phiên bản và nội dung phiếu. Luồng này không tạo phiếu, ghi sổ, gửi duyệt, phê duyệt hay đồng bộ dữ liệu hình học.

## Cấu hình

- PostgreSQL và xác thực ERP phải hoạt động. Trong môi trường `production`, tính năng yêu cầu xác thực OIDC của ERP. Mặc định cả hai biến cấu hình bên dưới đều trống và tính năng tắt.
- `ERP_GIS_ORIGIN` là đúng một origin HTTPS do quản trị viên phê duyệt, ví dụ `https://gis.example.org`. Không thêm đường dẫn, cổng khác 443, query, fragment hay thông tin đăng nhập. ERP chỉ dùng origin để tạo liên kết và không gọi mạng sang host đó.
- `ERP_GIS_PROJECTS` chứa danh sách ánh xạ do quản trị viên duyệt. Mỗi phần tử chỉ công bố tên dự án đã được phép hiển thị trong ERP cho một tenant cụ thể. Giá trị minh họa dùng UUID giả lập.

```json
[
  {
    "tenant_id": "11111111-1111-4111-8111-111111111111",
    "project": {
      "reference": {
        "version": 1,
        "organization_id": "33333333-3333-4333-8333-333333333333",
        "project_id": "44444444-4444-4444-8444-444444444444"
      },
      "label": "Dự án khảo sát thử"
    }
  }
]
```

Compose truyền các biến tùy chọn và chạy migration `20001` khi tính năng được cấu hình với `OVF_AUTO_MIGRATE=1`. Nếu triển khai tắt tự động migrate, áp dụng cùng migration đã duyệt trước khi cho phép truy cập. Backup PostgreSQL bao gồm bảng tham chiếu. Sau restore, kiểm thử đọc lại bằng role của ứng dụng và nạp cấu hình ánh xạ đã duyệt cho tenant đó. Thu hồi một ánh xạ bằng cách bỏ mục tương ứng khỏi cấu hình và khởi động lại API. ERP giữ dấu vết đã gắn và ngừng hiển thị liên kết đến mục vừa thu hồi.

## Hợp đồng

- GIS mở trang ERP `/?ovg_org=<uuid>&ovg_project=<uuid>` bằng origin ERP đã được cấu hình. Khi đăng nhập OIDC, ERP giữ hai UUID trong phiên của tab trong tối đa 10 phút và đọc một lần khi trình duyệt quay về callback. Khi người dùng mở panel và chọn phiếu đã được cấp quyền, ERP chỉ chọn trước dự án có trong danh sách từ API. URL không tạo hoặc sửa phiếu.
- `GET /api/erp/expense-claims/{id}/gis-reference` kiểm tra phiên ERP và quyền đọc đúng phiếu. Phản hồi gồm phiên bản phiếu, danh sách tùy chọn nếu có quyền gắn, liên kết đã lưu hoặc chỉ báo ánh xạ đã bị thu hồi.
- `PUT /api/erp/expense-claims/{id}/gis-reference` nhận `expected_expense_version` và `reference` theo cấu trúc v1 bên trên. Quyền cập nhật được kiểm tra ở API, phiếu phải còn ở trạng thái nháp ban đầu, và dự án phải khớp chính xác ánh xạ của tenant. Có thể gửi lại cùng tham chiếu trên cùng phiên bản nháp. Yêu cầu đổi dự án sau khi gắn hoặc lưu vào phiên bản phiếu đã cũ trả xung đột. Phiếu đã gửi duyệt vẫn có thể mở liên kết nếu còn quyền đọc.
- Liên kết mở GIS theo đường dẫn `/app/organizations/{organization_id}/projects/{project_id}/map`. Trình duyệt mở GIS trong ứng dụng của GIS và GIS kiểm tra phiên, tổ chức và quyền dự án tại đích. Ánh xạ ERP chỉ cấp quyền lưu và xem tham chiếu trong ERP. Nó không cấp quyền GIS và không chứng minh người dùng đã từng mở dự án.

Tham chiếu được lưu theo khóa `(tenant_id, expense_id)`, có khóa ngoại đến phiếu đúng tenant và RLS bắt buộc. Giao dịch gắn tham chiếu khóa bản ghi phiếu để tránh ghi đồng thời với đổi trạng thái hoặc đổi phiên bản. ERP lưu người gắn và thời điểm gắn. Giao thức xác nhận quyền từ xa, tạo nháp qua handoff và chuyển tiếp token giữa các ứng dụng nằm ngoài hợp đồng này.

## Kiểm chứng trên GitHub Actions

Workflow **Docker Build & Smoke Test** khởi động ERP và PostgreSQL cô lập. Các ca HTTP kiểm tra gắn, gửi lại, từ chối sai tenant hoặc sai quyền, từ chối phiên bản cũ, từ chối phiếu đã gửi duyệt và đọc lại sau restore bằng role ứng dụng.

Trong cùng job của bản dựng ngoài release tag, workflow kiểm tra SHA GIS `dc6efbfa1339e6892244d3ead706dbd956db100f`, dựng frontend với `VITE_OVG_ERP_ORIGIN=https://127.0.0.1:44174` và dùng Chromium mở **Kết nối phần mềm**. Trình duyệt mô phỏng phản hồi API GIS cho tài khoản, dự án và danh mục, gồm cả phản hồi từ chối quyền. Trình duyệt bấm liên kết từ bundle GIS đã build và mở ERP thật qua TLS loopback. Phía ERP dùng Web, API, PostgreSQL thật và JWT HS256 dùng một lần chạy cho tài khoản thử nghiệm.

Ca thử trình duyệt chọn phiếu nháp đã lưu, kiểm tra UUID từ URL chỉ gợi ý dự án, hủy hộp thoại và xác nhận chưa có yêu cầu ghi. Sau khi xác nhận, ca thử đòi đúng một `PUT`, đọc lại liên kết bằng quyền viewer và kiểm tra phiên bản và trạng thái phiếu. Tìm các dòng `PASS` trong bước **Accept accounting recovery and GIS handoff in isolated staging**. Có thể chạy lại workflow trên đúng ref ERP để xác minh lại cặp commit.

Bước **Accept real GIS and ERP sessions on isolated RS256 OIDC staging** còn chạy Chromium với GIS Rust API, PostGIS, ERP và Keycloak 26.5.7 trên các địa chỉ loopback riêng. Dùng hai OIDC client và dữ liệu giả lập được tạo trong runner. Ca thử xác nhận luồng GIS → ERP → GIS, quyền tenant độc lập và việc mở lại dự án bằng cùng phiên sau khi thu hồi quyền GIS. Xem [cấu hình và phạm vi ca OIDC](./gis-real-stage.md).
