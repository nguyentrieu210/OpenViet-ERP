# SPEC 013

Ca chỉ có trong `scripts/erp-integrity-uat.mjs` (chấm công và phiếu lương trùng qua mã, UUID, số chứng từ khi ghi đồng thời; hủy phiếu lương giải phóng kỳ) được đưa vào CI ở specs/044-erp-live/tasks.md T003. Câu duyệt độc lập trong spec.md đã ghi rõ ngoại lệ của SPEC 045.

- [ ] T001 FR-001 FR-003 Kiểm thử chiều được phép của vai trò lương: tạo hồ sơ vai trò payroll (quyền editor) và một người dùng không phải quản trị mang vai trò đó qua /api/admin/roles và /api/admin/users; người này đọc danh sách và tạo PaySlip được (200, 201), editor thường vẫn 403 `crates/erp-server/src/tests/operations.rs` | check: cargo test -p ovf-erp-server payroll_
