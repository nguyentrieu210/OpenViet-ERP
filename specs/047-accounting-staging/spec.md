# 047 · Công ty trong kiểm thử phục hồi ERP
US1 Người vận hành muốn xác minh phục hồi sổ sách trong công ty có thật trên môi trường thử cô lập.
FR-001 Dùng công ty mặc định OVF-VN của mỗi tổ chức thử. Không thay đổi kiểm soát quyền, số liệu hay vai trò trong sản phẩm.
FR-002 Xác nhận ghi vào công ty chưa khai báo bị từ chối. Giữ kiểm tra cách ly tổ chức, đảo bút toán, số dư trước và sau phục hồi.
SC-001 Bộ thử staging hoàn tất, ghi sai công ty nhận 403, công ty mặc định nhận 201 và số liệu sau phục hồi khớp.
