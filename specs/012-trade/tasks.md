# SPEC 012

Ca chỉ có trong `scripts/erp-integrity-uat.mjs` (số lượng vượt và giá lệch báo giá, cộng dồn số lượng khi duyệt đồng thời, hủy báo giá hoặc đơn khi còn phiếu phụ thuộc đã duyệt) được đưa vào CI ở specs/044-erp-live/tasks.md T003.

- [X] T001 FR-004 Kiểm thử liên kết báo giá và đơn: đơn bán nháp trỏ tới báo giá nháp lưu được (201) nhưng duyệt đơn bị 409 cho tới khi báo giá được duyệt; phiếu kho theo số PO-/SO- sai chiều nhập xuất, sai mặt hàng hoặc sai kho đều 422 `crates/erp-server/src/tests/operations/integrity.rs` | check: cargo test -p ovf-erp-server trade_
