# Phân quyền công ty trong OpenViệt ERP

Quản trị viên vào **Quản lý công ty → Phân quyền**, chọn thành viên đang hoạt động, đặt quyền từng công ty rồi bấm **Lưu quyền**. Nếu chỉ có một công ty được phép truy cập, ERP tự chọn công ty đó. Lựa chọn được nhớ trong phiên trình duyệt theo tổ chức và tài khoản.

| Quyền | Thao tác trong phạm vi quyền Framework đã cấp |
| --- | --- |
| Không truy cập | Ẩn công ty và từ chối truy vấn trực tiếp |
| Chỉ xem | Tra cứu dữ liệu và đọc báo cáo |
| Kế toán | Xem, lập và sửa phiếu theo quyền editor |
| Giám đốc | Xem, phê duyệt và đảo bút toán theo quyền approver |

Một thành viên cần cả editor lẫn approver ở cấp tổ chức để lập phiếu tại công ty A và phê duyệt tại B. Các quy tắc duyệt, quyền phân hệ và giới hạn bản ghi vẫn áp dụng. Quản trị viên tổ chức quản lý mọi công ty. Chỉ quản trị viên được quản lý cấu trúc và lưu điều chỉnh hợp nhất.

- Tổ chức chỉ có một công ty và thành viên chưa cấu hình quyền riêng sẽ giữ quyền đang có. Lưu danh sách quyền rỗng sẽ thu hồi quyền, kể cả ở công ty duy nhất.
- Khi có nhiều công ty, thành viên thường phải được cấp quyền riêng từng công ty. Hãy chuẩn bị danh sách thành viên trước khi thêm công ty thứ hai. Quyền ở công ty mẹ không tự mở công ty con. Báo cáo hợp nhất yêu cầu quyền trên toàn bộ cây có liên quan.
- Trong **Nhân sự**, tạo chi nhánh và chức danh theo công ty. Phòng ban liên kết chi nhánh, nhân viên liên kết phòng ban và chức danh. Các liên kết mới là tùy chọn để hồ sơ cũ vẫn hợp lệ.

## Vận hành và tích hợp

Áp dụng migration `10005_company_rights.sql` bằng cơ chế migration của ERP trước khi chạy phiên bản này, kể cả với cấu hình không mở giao diện Kế toán. Cần sao lưu đồng bộ dữ liệu Framework, tệp và schema `ovf_acc`, gồm cả bảng ánh xạ `company_space`. Không phục hồi riêng từng bảng hoặc đưa máy chủ ERP cũ trở lại phục vụ sau khi đã phân quyền.

Với dữ liệu cũ, công ty duy nhất hoặc OVF-VN trong tổ chức nhiều công ty dùng vùng chứng từ gốc khi chưa có ánh xạ. Mỗi công ty khác có vùng riêng do máy chủ cấp. Nếu nhiều công ty đã dùng chung chứng từ, hoặc tổ chức có nhiều công ty mà không có OVF-VN, phải đối soát và lập phương án tách dữ liệu trước khi chuyển đổi. Phiên bản này không tự phân loại chứng từ cũ. Các cấu hình theo vùng dữ liệu như liên kết dự án GIS và quy tắc biểu mẫu riêng cần kiểm tra lại ở từng công ty.

Ứng dụng đọc danh sách bằng `GET /api/accounting/companies`. Các yêu cầu chứng từ ERP gửi mã đã chọn trong `X-OVF-Company`. Nếu không gửi, máy chủ chỉ tự chọn khi có đúng một công ty khả dụng. API kế toán và chi phí khảo sát kiểm tra mã công ty trong dữ liệu hoặc tham số của chính yêu cầu. Không sử dụng máy chủ Framework độc lập để phục vụ trực tiếp kho chứng từ ERP.

Quản trị viên đọc và lưu toàn bộ quyền của một thành viên qua `GET` và `PUT /api/erp/company-rights?user=<user_id>`. Nội dung gồm `version` nhận từ lần đọc gần nhất và `companies` ánh xạ mã công ty sang `viewer`, `accountant` hoặc `director`. Bỏ mã công ty để thu hồi quyền. Nếu nhận HTTP 409 hãy tải lại trước khi sửa tiếp.
