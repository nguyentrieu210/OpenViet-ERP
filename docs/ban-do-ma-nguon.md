# OpenViệt ERP | Bản đồ mã nguồn

ERP xử lý chứng từ, duyệt nghiệp vụ và ghi sổ. Người dùng thấy các phân hệ trong Workbench của Framework. Máy chủ ERP chọn phân hệ được bật và kiểm tra quyền trước khi xử lý yêu cầu.

## Từ màn hình đến dữ liệu

1. [package.json](../package.json) chỉ định phiên bản giao diện qua `frameworkWeb`. [Chương trình dựng web](../scripts/framework-web.mjs) sử dụng mã từ [Framework](https://github.com/nguyentrieu210/OpenViet-Framework/tree/f2b7ddf82f4e4d89f071f7d0c5023b910d8282c5/apps/web/src/erp). Khi nâng cấp, đối chiếu phiên bản này với các thư viện Rust được chọn trong [Cargo.toml](../Cargo.toml).
2. [Máy chủ ERP](../crates/erp-server/src/main.rs) lấy cấu hình `ERP_APPS`. Hàm [resolve_apps](../crates/erp-server/src/business_apps.rs) bổ sung các phân hệ phụ thuộc. Giao diện lấy danh mục cuối cùng qua `GET /api/erp/apps`.
3. [Khai báo trong modules](../modules) mô tả các loại hồ sơ và quy trình. Các nghiệp vụ như tính tồn kho, xác nhận chữ ký và ghi sổ còn có mã Rust riêng.

## 13 phân hệ

| Nhóm | Phân hệ | Điểm bắt đầu |
| --- | --- | --- |
| Mặc định | Kế toán và sổ cái | [Dịch vụ kế toán](../crates/accounting/src/service.rs), [báo cáo](../crates/accounting/src/reports.rs) |
| Mặc định | Nhân sự, chấm công và nghỉ phép | [Phòng ban và nhân viên](../modules/erp-core), [chấm công và nghỉ phép](../modules/hrm) |
| Mặc định | Đề nghị thanh toán, chi khảo sát GIS | [Phiếu chi](../modules/expenses), [liên kết GIS](../crates/erp-server/src/gis_reference.rs), [chi khảo sát](../crates/erp-server/src/survey_expenses.rs) |
| Mặc định | Văn phòng số | [Văn bản và công việc](digital-office.md), [ký tay trên PDF](internal-signing.md), [mã xử lý chữ ký](../crates/erp-server/src/office_signing.rs) |
| Tùy chọn | Tiền lương, tài sản cố định | [Tiền lương](../modules/payroll), [tài sản](../modules/assets) |
| Tùy chọn | Kho, mua hàng, bán hàng, sản xuất | [Tồn kho](../crates/erp-server/src/inventory.rs), [đơn mua](../modules/purchasing), [đơn bán](../modules/sales), [sản xuất](../modules/manufacturing) |
| Tùy chọn | Khách hàng | [CRM](../modules/crm) |

Ví dụ, `ERP_APPS=sales` kéo theo khách hàng và kho. `ERP_APPS=gis-expenses` kéo theo đề nghị thanh toán rồi đến nhân sự. Xem [cấu hình, đường dẫn và giới hạn từng phân hệ](business-apps.md) trước khi chọn cấu hình.

## Theo dấu chứng từ

- **Đề nghị chi khảo sát** — từ [liên kết dự án](gis-expense-reference.md) đến [đối chiếu sự kiện](gis-survey-settlement.md), [chi phí dự án](../crates/accounting/src/survey.rs) và [kịch bản kiểm thử](survey-journey.md). Bản đồ chi phí dùng điểm đại diện của dự án. GIS quản lý lớp và hình học chi tiết.
- **Bút toán** — đọc [mô hình](../crates/accounting/src/model.rs), [quyền kế toán](../crates/accounting/src/authz.rs) và [lưu trữ](../crates/accounting/src/store.rs). Sổ đã ghi được điều chỉnh bằng bút toán đảo. Xem kiểm thử [gửi lặp](../crates/accounting/tests/journal_idempotency.rs) và [phân tách dữ liệu trên PostgreSQL](../crates/accounting/tests/postgres_rls.rs).
- **Quy trình duyệt** — [crates/enterprise](../crates/enterprise) chứa luồng phê duyệt tham chiếu với GoRules ZEN và tùy chọn Temporal. Đọc [phạm vi P0](p0-runtime.md) trước khi áp dụng cho một chứng từ cụ thể.

## Kiểm tra khi thay đổi

Dùng [hướng dẫn chạy cục bộ](local-dev.md), [kiểm thử các phân hệ](../scripts/erp-apps-browser-uat.mjs), [kiểm thử ký tay](../scripts/internal-signing-uat.mjs) và [kiểm thử liên ứng dụng](qa-framework-gis.md) theo phạm vi thay đổi. Kịch bản thử dùng môi trường riêng. Kết quả vận hành cần được kiểm tra trên đúng phiên bản và cấu hình triển khai.
