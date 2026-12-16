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

## Quyền chi nhánh và phòng ban

Trong **Phân quyền**, chọn một vai trò cụ thể rồi mở **Toàn công ty** dưới vai trò đó. Chọn chi nhánh để lấy tất cả phòng ban đang hoạt động trực thuộc, kể cả phòng ban mới thêm sau này. Có thể chọn thêm từng phòng ban riêng. Các lựa chọn được cộng lại. Bấm **Cho phép toàn công ty** để gỡ giới hạn, hoặc chọn **Không truy cập** để thu hồi quyền.

Quyền được lưu bằng ID đơn vị theo công ty. Chứng từ dùng trường liên kết Phòng ban. Nhân viên bị giới hạn chỉ đọc và lập phiếu có phòng ban trong phạm vi, kể cả khi dùng API. Dữ liệu cũ chưa gắn phòng ban bị ẩn với nhóm này. Chức danh là danh mục dùng chung. Bút toán, báo cáo sổ cái, chi phí khảo sát theo sổ và hợp nhất chưa có dữ liệu phân bổ phòng ban nên cần quyền toàn công ty tại từng đơn vị báo cáo. Giới hạn hiện tại là 100 chi nhánh và 100 phòng ban sau khi mở rộng lựa chọn.

Trước khi bật giới hạn, quản trị viên cần kiểm tra chi nhánh, liên kết phòng ban, nhân sự, kho, vật tư và đối tác của từng phòng. Giữ mã đơn vị ổn định. Không tái sử dụng mã của đơn vị đã ngừng hoạt động cho đơn vị mới. Không tự chuyển hồ sơ chưa phân loại cho thành viên.

## Quy trình duyệt theo giá trị

Trong **Duyệt theo giá trị**, chọn công ty và loại chứng từ. Cấu hình tối đa 5 cấp với ngưỡng nguyên VND tăng dần và người duyệt khác nhau. Để duyệt mọi phiếu từ cấp đầu tiên, nhập 0 tại ngưỡng đầu. Ví dụ hai mốc 0 và 10.000.000 sẽ yêu cầu cả hai người duyệt khi giá trị đúng 10.000.000. Ví dụ này chỉ minh họa cách đặt ngưỡng. Không có ngưỡng mặc định.

- Áp dụng cho đơn mua, đơn bán, báo giá, phiếu kho, phiếu lương theo thực lĩnh và đề nghị thanh toán theo tổng VND. Các trường tính toán dùng kết quả do máy chủ lưu. Giá trị được so sánh theo trị tuyệt đối. Không quy đổi ngoại tệ.
- Người duyệt cần có quyền phê duyệt tại công ty và quyền truy cập hồ sơ. Quy tắc vai trò của phiếu gốc vẫn áp dụng, kể cả yêu cầu quản trị viên của đề nghị thanh toán giá trị cao. Không chọn người lập hoặc người gửi làm người duyệt.
- Dưới mốc đầu hoặc chưa cấu hình thì áp dụng quy trình gốc. Khi gửi, máy chủ lưu phiên bản quy trình và danh sách duyệt. Sửa quy trình không đổi danh sách của phiếu đã gửi. Mỗi cấp chỉ người được chỉ định có thể duyệt hoặc từ chối. Chỉ bước cuối mới chuyển sang đã duyệt. Nếu bị từ chối, mở lại nháp và gửi lại để áp dụng cấu hình mới. Kiểm tra các phiếu chờ trước khi khóa hoặc thu hồi quyền của người duyệt.
- Cập nhật cả Framework và ERP cùng phiên bản. Chạy migration Framework 0037 và ERP 10006 trước khi dùng. Dữ liệu cũ giữ nguyên, cần phân loại thủ công nếu muốn giới hạn theo phòng.
