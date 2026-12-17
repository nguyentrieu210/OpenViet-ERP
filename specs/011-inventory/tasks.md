# SPEC 011

Ca chỉ có trong `scripts/erp-integrity-uat.mjs` (duyệt đồng thời hai phiếu nhập theo cùng đơn, hạn dùng lệch trong một lô bị từ chối khi duyệt) được đưa vào CI ở specs/044-erp-live/tasks.md T003.

- [X] T001 FR-004 Kiểm thử quy tắc mã công khai của relations.rs stock_codes: phiếu kho ghi UUID của mặt hàng hay kho bị 422 (Item và Warehouse không có dãy số nên không có số chứng từ), ghi mã thì lưu được `crates/erp-server/src/tests/operations/integrity.rs` | check: cargo test -p ovf-erp-server stock_codes
- [X] T002 FR-001 FR-004 Kiểm thử tham chiếu tự do không phải đơn: phiếu kho đã duyệt có reference không phải số PO-/SO- đã cấp thì GET và POST /api/accounting/stock-journals/{id} đều 422, không sinh bút toán `crates/erp-server/src/tests/operations.rs` | check: cargo test -p ovf-erp-server inventory_uses_approved_movements_and_shared_masters
- [X] T003 FR-001 Kiểm thử giới hạn 10.000 bản ghi: dựng DocumentRuntime bộ nhớ không gắn STOCK_RULE, nạp 10.001 StockMovement ở trạng thái submitted, submitted() trả Conflict có thông báo rõ thay vì cắt bớt (balances, period và stock-journals đều đi qua hàm này) `crates/erp-server/src/inventory.rs` | check: cargo test -p ovf-erp-server inventory::tests
