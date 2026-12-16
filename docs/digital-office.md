# Văn phòng số

[Ứng dụng `digital_office`](../modules/digital-office/app.json) dùng chung danh mục phòng ban và nhân viên của `erp_core`. Mỗi hồ sơ có mã nội bộ tự tăng theo năm. Số, ký hiệu trên văn bản do người dùng nhập được lưu riêng.

## Tiếp nhận văn bản và theo dõi công việc

1. Mở **Văn bản đến** (`IncomingDocument`), nhập số, ký hiệu, trích yếu, nơi gửi và ngày đến. Có thể ghi đơn vị xử lý, hạn phản hồi và ý kiến chỉ đạo. Lưu hồ sơ để nhận mã `DEN`.
2. Nếu tổ chức họp, lập **Biên bản họp** (`MeetingMinute`, mã `BBH`) với chủ đề, ngày họp, người chủ trì và kết luận.
3. Mở **Công việc** (`OfficeTask`, mã `CV`), nhập tên công việc, chọn nhân viên phụ trách và đặt hạn hoàn thành. Có thể liên kết văn bản đến, biên bản họp hoặc cả hai. Tạo một hồ sơ cho mỗi đầu việc cần theo dõi riêng.
4. Khi xong việc, chọn **Báo cáo kết quả** và ghi kết quả vào ô nhận xét. Người duyệt chọn **Xác nhận hoàn thành** hoặc **Yêu cầu làm lại** kèm lý do. Khi được trả lại, hồ sơ trở về **Đang xử lý** và có thể sửa.

Trường **Người phụ trách** lưu liên kết nghiệp vụ đến nhân viên. Để thông báo cho tài khoản của người nhận, dùng **Trao đổi & Giao việc** trên hồ sơ đã lưu. Người giao cần quyền cập nhật và người nhận phải có quyền đọc trước khi được giao.

## Trình duyệt văn bản đi

Trong **Văn bản đi** (`OutgoingDocument`, mã `DI`), nhập số, ký hiệu, trích yếu, nơi nhận, ngày dự kiến ban hành và nội dung. Có thể chọn văn bản đến cần trả lời. Dùng số đầy đủ kèm năm để tránh trùng giữa các kỳ. Hệ thống kiểm tra trùng số văn bản đi trong cùng tổ chức, kể cả bản nháp. Khi hủy, số đó có thể được sử dụng lại.

Chọn **Trình duyệt** để khóa nội dung. Một người khác có quyền duyệt chọn **Phê duyệt** hoặc **Trả lại để sửa** kèm lý do. Người tạo không thể thực hiện hai thao tác này, kể cả khi có quyền quản trị.

Tạo mẫu riêng tại **Văn phòng số → Chữ ký của tôi**. Sau khi **Đã duyệt**, chính người phê duyệt có thể chọn **Ký nội bộ**, dùng mẫu đã lưu hoặc ký mới, chọn trang và kéo chữ ký đến vị trí muốn ký rồi xác nhận. Người có quyền xem và in đủ nội dung có thể mở **Đã ký nội bộ** để tải bản ký hoặc kiểm tra PDF trên máy. ERP không tự gửi văn bản đi. Xem [hướng dẫn ký tay và cấu hình khóa](internal-signing.md).

## Quyền và phạm vi dữ liệu

- Trong phạm vi được cấp, `viewer` xem danh sách và hồ sơ. `editor` tạo, sửa hồ sơ đang mở, trình duyệt và báo cáo kết quả. `approver` xét duyệt, xác nhận hoặc trả lại hồ sơ và có thể hủy hồ sơ đã xác nhận. `admin` có các khả năng trên, vẫn chịu ràng buộc về người tạo văn bản đi.
- Văn bản đến và biên bản họp dùng thao tác xác nhận và hủy chuẩn của Framework. Văn bản đi và công việc dùng quy trình riêng, yêu cầu ghi lý do khi hủy. Không sửa nội dung trong thời gian chờ duyệt, chờ xác nhận hoặc sau khi đã xác nhận.
- Các trường phòng ban và nhân viên không tự giới hạn người xem. Trước khi lưu nội dung hạn chế truy cập, quản trị viên cần thiết lập và kiểm tra quyền đọc, sửa, duyệt, phạm vi bản ghi và trường ẩn cho từng loại hồ sơ. Có thể dùng liên kết `department` trên cả bốn loại hoặc `assignee` trên công việc làm điều kiện phạm vi dữ liệu. Với tài khoản đã giới hạn theo liên kết, bản ghi thiếu giá trị liên kết đó sẽ không thuộc phạm vi được cấp.

## Kiểm tra hạn xử lý

Văn bản đến có thể chưa xác định hạn xử lý. Khi nhập hạn, chọn ngày nhận hoặc một ngày sau đó. Hồ sơ sai hạn phải được sửa ở bản nháp trước khi trình duyệt.
