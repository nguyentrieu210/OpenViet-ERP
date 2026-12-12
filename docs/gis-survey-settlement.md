# Liên kết nghiệm thu khảo sát GIS và hạch toán trên ERP

ERP tạo đề nghị thanh toán khi nhận sự kiện hoàn thành đã xác thực cho đúng
assignment mà quản trị viên đã đăng ký. Đề nghị của luồng này có phiên bản, hai
người duyệt độc lập và liên kết đến journal trong phân hệ kế toán.

## Cấu hình trên môi trường nghiệm thu

- Chạy ERP với PostgreSQL, tài khoản ứng dụng `NOSUPERUSER NOBYPASSRLS`, và
  danh tính Framework hiện hành. Runner cô lập dùng
  `OVF_BIND_ADDR=127.0.0.1:18092`, `OVF_AUTO_MIGRATE=1` và
  `DATABASE_URL` trỏ đến PostgreSQL tạm. Bản triển khai môi trường thật áp dụng
  chính sách xác thực production hiện có.
- Dùng `ERP_GIS_ORIGIN` và `ERP_GIS_PROJECTS` như phần liên kết dự án ERP.
  Origin là tên miền HTTPS chính xác; mỗi GIS organization có duy nhất một
  ERP tenant trong cấu hình settlement. Nhiều dự án của cùng GIS organization
  có thể ánh xạ vào tenant đó.
- Đặt `ERP_SURVEY_COMPLETION_HMAC_KEY` bằng secret riêng chiều Framework →
  ERP, 32–256 byte UTF-8. `POST /api/erp/integrations/survey-events`
  nhận `X-OVF-Timestamp` (giây UNIX, sai lệch tối đa 300 giây) và
  `X-OVF-Signature: sha256=<hex chữ thường>` của HMAC-SHA256 trên chuỗi
  timestamp ASCII, dấu `.` và toàn bộ thân JSON nguyên gốc. Tạo timestamp và
  chữ ký mới mỗi lần giao. Bảo toàn nội dung sự kiện, kể cả ID, khi gửi lại.
  Khi chưa có secret, API settlement trả HTTP 503.
- Tùy chọn `ERP_SURVEY_OVERVIEW_POINTS` nhận danh sách
  `{tenant_id, organization_id, project_id, longitude, latitude}`. Chỉ nhập
  tâm minh họa đã được duyệt ứng với đúng mapping. Khi không có tâm, API trả
  `longitude: null` và `latitude: null`. Payload sự kiện từ GIS không cung
  cấp vị trí khảo sát cho báo cáo.

Migration thêm các bảng settlement và lịch sử vào cùng schema `ovf_acc`.
Backup PostgreSQL cần gồm toàn bộ schema và quyền của vai trò ứng dụng. Khi
quay lui binary, giữ migration và dữ liệu đã ghi. Dùng luồng reverse chuẩn
của kế toán để hiệu chỉnh journal đã post.

## Các bước giao nhận

1. Khi GIS phát sinh assignment, hệ thống nghiệm thu ghi nhận GIS
   organization, project, assignment UUID và revision. Quản trị viên ERP xác
   minh chúng với dự án được phê duyệt. Vì envelope sự kiện chỉ có tổ chức và
   assignment, thao tác đăng ký ERP là nguồn thẩm quyền cho project, vai trò
   được phân công, ngày ghi sổ, tài khoản và số tiền.
2. Quản trị viên gọi `PUT /api/erp/survey-expenses/assignments/{assignment_id}`
   với `source_tenant_id, project_id, assigned_revision, company_code,
   requester_id, reviewer1_id, reviewer2_id, amount_vnd, expense_account_code,
   payable_account_code, posting_date`. Ba ID người dùng là danh tính ERP đã
   xác thực, đôi một khác nhau. Số tiền là chuỗi số nguyên VND dương, tối đa
   một nghìn tỷ. Tài khoản phải đang hoạt động, đồng VND, đúng công ty và đúng
   loại expense/liability. Gửi lại cùng điều khoản giữ nguyên ID; đổi điều
   khoản trên assignment đã đăng ký trả HTTP 409.
3. Framework gửi envelope v1 gồm `version, source_tenant_id, id, resource_id,
   resource_version, kind, occurred_at`. `survey_assigned` chỉ được ghi nhận;
   `survey_completed` với revision mới hơn chuyển bản đăng ký sang draft.
   HTTP 404 nghĩa là đăng ký còn thiếu và có thể gửi lại sau khi đăng ký.
   Cùng ID và cùng nội dung trả cùng liên kết. Xung đột ID hoặc hoàn thành lần
   thứ hai với event khác trả HTTP 409.
4. Người lập có quyền accounting create draft, hai người duyệt có quyền
   accounting post. Mỗi người thực thi đúng phần việc được giao qua
   `POST /api/erp/survey-expenses/{id}/actions`.

| Trạng thái | Phiên bản | Hành động |
| --- | --- | --- |
| `awaiting_survey` | 1 | Nhận sự kiện hoàn thành hợp lệ |
| `draft` | 2 | `{"action":"submit","expected_version":2}` |
| `awaiting_level_one` | 3 | `{"action":"approve_level_one","expected_version":3}` |
| `awaiting_level_two` | 4 | `{"action":"approve_level_two","expected_version":4}` |
| `posted` | 5 | Xem journal đã post |

Hai hành động duyệt kiểm tra quyền hiện hành, người được phân công và phiên
bản. Lần duyệt thứ hai khóa bản ghi và lưu quyết định, hai dòng GL và outbox
kế toán trong cùng giao dịch. Retry từ cùng người dùng trả journal cũ. Journal
ghi Nợ chi phí, Có phải trả và không thực hiện chuyển tiền. Đề nghị khảo sát
là record nghiệp vụ riêng với `GET /api/erp/survey-expenses/{id}`; generic
`ExpenseClaim` có vòng đời riêng.

## API Project Cost Overview

- `GET /api/erp/survey-expenses/projects?company=OVF-VN` trả các dự án được
  ánh xạ vào tenant đã xác thực cho người có quyền Accounting Report. URL
  đến GIS bắt nguồn từ cấu hình ERP. GIS kiểm tra phiên và quyền dự án ở nơi đến.
- `GET /api/erp/survey-expenses?company=OVF-VN&project_id=<UUID>` trả
  `{claims,next_before}`, mỗi claim gồm `id,version,status,amount_vnd` và
  `allowed_actions` do server tính. Dùng `before=<next_before>` nếu có
  trang sau. Người dùng thường chỉ thấy bản ghi được giao; quản trị ERP được
  xem các bản ghi thuộc dự án trong tenant.
- `GET /api/erp/survey-expenses/report?company=OVF-VN&project_id=<UUID>` trả
  `project_id, company_code, currency, posted_claims, expense_debit,
  expense_credit, actual_cost_vnd`. Giá trị tiền là chuỗi chính xác. Báo cáo
  đọc các dòng GL đã post, kể cả dòng reverse liên quan; vì vậy một reversal
  có thể đưa chi phí ròng về 0 trong khi số đề nghị từng hạch toán vẫn giữ 1.
  Báo cáo chỉ tổng hợp chi phí khảo sát đã hạch toán theo quy trình này.

## Nghiệm thu GitHub Actions

- Job PostgreSQL trong CI khởi động ERP trên runner với DB thật và danh tính
  test riêng. Nó kiểm tra chữ ký và timestamp, quyền tenant, xung đột,
  mất đăng ký rồi gửi lại, chống tự duyệt, hai lần duyệt đồng thời, số dư
  journal, outbox bền vững, RLS và reversal.
- Hành trình liên ứng dụng có thể nhập `registerSurveyExpense` và
  `settleSurveyExpense` từ `scripts/support/survey-expense-journey.mjs`.
  Tại hook `survey-assigned`, truyền `erpOrigin, tokens, witness` để đăng ký
  trước khi hoàn thành khảo sát. Sau khi Framework bắt đầu giao event, gọi
  hàm settle kèm `claimId` từ bước đăng ký. Witness dùng trường
  `gis_organization_id, gis_project_id, gis_assignment_id, assigned_revision,
  completed_event_id, completed_revision`. `tokens` giữ các cặp
  `{token,subject}` của admin, requester, reviewer1, reviewer2 và outsider
  tùy chọn. Hành trình dùng fixture riêng, với chi phí dự án ban đầu bằng 0.
