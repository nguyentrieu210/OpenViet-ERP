# SPEC 014

Ca chỉ có trong `scripts/erp-integrity-uat.mjs` (định mức trùng cặp qua bí danh, duyệt đồng thời phiếu sản lượng, hủy lệnh khi còn phiếu đã duyệt) được đưa vào CI ở specs/044-erp-live/tasks.md T003.

- [ ] T001 FR-001 FR-004 Kiểm thử phiếu sản lượng: lập nháp khi lệnh sản xuất còn nháp được, duyệt phiếu bị 409 tới khi lệnh được duyệt; sản lượng đạt cộng dồn của phiếu đã duyệt không vượt kế hoạch (kế hoạch 10: 6 rồi 5 bị 409, 4 thì được); reject_qty lớn không tính vào sản lượng đạt; output_qty 0 và reject_qty âm bị 422 `crates/erp-server/src/tests/operations/integrity.rs` | check: cargo test -p ovf-erp-server production_receipt
