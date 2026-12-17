# SPEC 016

Ca tài sản đã thanh lý trong `scripts/erp-integrity-uat.mjs` được đưa vào CI ở specs/044-erp-live/tasks.md T003.

- [ ] T001 FR-001 FR-004 Kiểm thử tài sản: cost bằng 0, depreciated âm và depreciated lớn hơn cost đều 422; bàn giao trước joined_date của nhân viên (tài sản đã ghi tăng từ trước) 422; lập bàn giao nháp hợp lệ, đổi status_asset của tài sản sang "Thanh lý", rồi trình và duyệt bàn giao thì bước duyệt bị 422 `crates/erp-server/src/tests/operations/integrity.rs` | check: cargo test -p ovf-erp-server asset_
