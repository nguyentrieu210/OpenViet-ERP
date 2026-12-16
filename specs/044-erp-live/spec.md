# 044 · Cập nhật ERP trên giao diện dùng chung
US1 Người dùng cần dùng các kiểm soát chứng từ và bút toán đã thử trên phiên bản ERP được phục vụ.
FR-001 Áp dụng SPEC 003 và 010–016, công việc 005, 032, 037 và 039. Giữ nguyên giao diện GIS, xử lý chi khảo sát và cấu hình triển khai. Không áp dụng bản thử tích hợp 1.0, không đổi dữ liệu hoặc cài đặt của khách hàng bằng dữ liệu mẫu.
FR-002 Giữ mã đã liên kết, hạn lô, tính tiền chính xác, kiểm tra nguồn mua bán, công, lương, nghỉ phép, tài sản và sản lượng. Khi mất phản hồi phải đối chiếu bản gốc theo quyền hiện hành. Không ghi lặp hoặc sửa sổ đã ghi.
SC-001 Khóa cùng mã Framework trong web và Rust. Đối chiếu giao diện, thử quyền, PostgreSQL và thao tác gián đoạn trên bản ghép. Giữ nguyên migrations, cấu hình định danh và cổng hiện có. Kiểm tra mã gói trước chuyển, chuẩn bị quay lại mà không hoàn nguyên dữ liệu.
