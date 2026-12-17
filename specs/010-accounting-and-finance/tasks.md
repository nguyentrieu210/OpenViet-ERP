# SPEC 010

Ca chỉ có trong `scripts/erp-integrity-uat.mjs` (đề nghị chi bị từ chối không giữ khóa gửi) được đưa vào CI ở specs/044-erp-live/tasks.md T003.

- [X] T001 FR-004 Chứng minh trên PostgreSQL: UPDATE và DELETE vào ovf_acc.gl_entry bị trigger ovf_acc_gl_immutable chặn; post ghi đúng một outbox accounting.journal_posted và reverse ghi một accounting.journal_reversed cho đúng journal_id; tắt is_active của tài khoản bằng SQL trong giao dịch có app.tenant_id rồi post bản nháp dùng tài khoản đó bị Validation và sổ cái không đổi `crates/accounting/tests/postgres_rls.rs` | check: cargo test -p ovf-accounting --test postgres_rls -- --ignored (job postgres-rls)
- [X] T002 FR-003 Kiểm thử đơn vị report() với sổ cái giả lập cho các nhánh cần xem xét: TK thu nhập hoặc chi phí ngoài bảng ánh xạ, TK đã ngừng dùng, thiếu TK 911 nhóm kết chuyển, TK 4212 không thuộc vốn chủ sở hữu, TK 911 còn số dư; mỗi ca có warning và closing rỗng, ca đủ điều kiện vẫn đề xuất bút toán qua 911 và 4212 `crates/accounting/src/financial.rs` | check: cargo test -p ovf-accounting financial::tests
