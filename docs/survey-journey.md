# Khảo sát, duyệt chi và ghi sổ theo dự án

## Mục đích và giới hạn

Phạm vi thử là một dự án tổng hợp, một điểm đã duyệt, một đề nghị chi 120.000 đồng và hai người phê duyệt khác nhau. Bản đồ chi phí đọc số liệu đã hạch toán và tâm đại diện của dự án. Không gửi dữ liệu ra dịch vụ nền bản đồ. Dùng liên kết mở GIS khi cần xem lớp địa chính hay hình học thật. GIS kiểm tra lại quyền trên đích.

Chỉ bật luồng chốt khảo sát trong QA theo cờ ứng dụng, cấu hình nguồn và đăng ký trong PostgreSQL. Runner tạo môi trường mới cho từng lần chạy. Không tái sử dụng tenant thật, tài khoản khách hàng hoặc khóa vận hành. Một lần chạy có mười kết quả PASS và cùng chuỗi ID ở cuối mới là bằng chứng cho cả quy trình.

## Hướng dẫn cho người thử

1. Vào OpenViet qua SSO của tổ chức. Trình duyệt phải trở về đúng ứng dụng. Không chuyển token qua URL hay dán token của ERP sang Framework.
2. Người quản lý vào GIS, tạo dự án, chọn lớp và tuyến, kiểm tra tọa độ điểm đại diện trong hệ WGS 84. Tâm này do quản trị viên công bố để tổng hợp chi phí. Không mặc định đưa vị trí nhân viên lên báo cáo.
3. Giao nhiệm vụ cho người khảo sát. Quản trị viên dùng mã phân công và chủ thể đã xác minh để ánh xạ vào Hộp việc Framework và cấu hình dự trù trong ERP. Xem [hợp đồng chi tiết](gis-survey-settlement.md). Các thao tác đăng ký dùng API quản trị. Người tạo khoản dự trù không thể tự cấp quyền duyệt từ giao diện.
4. Người được gán mở Portal của Framework, chọn **Việc khảo sát GIS** và **Xem dòng thời gian**. Đối chiếu mã giao việc. Người không được gán không được xem lịch sử riêng.
5. Người khảo sát ghi nhận điểm, độ chính xác và phiên bản dữ liệu rồi nộp khảo sát trong GIS. Bài tự động dùng tọa độ tổng hợp lấy từ API lớp bản đồ và gọi API nghiệp vụ. Không có phép đo GPS ngoài hiện trường.
6. Quản lý GIS kiểm tra, duyệt, gắn bằng chứng và chốt qua API QA. Cần quyền quản lý và đúng revision. Xác nhận chỉ xuất hiện một sự kiện chốt trong lịch sử.
7. Vào ERP, chọn **Chi khảo sát GIS → Bản đồ chi phí**, nhập mã công ty, chọn dự án. Khi ERP đã đối chiếu sự kiện hoàn thành, phiếu dự trù chuyển từ *Chờ nghiệm thu* sang *Nháp*. Người lập kiểm tra số tiền, ID và bấm **Trình duyệt**.
8. Hai người được chỉ định đăng nhập bằng hai tài khoản riêng. Người thứ nhất bấm **Duyệt cấp 1**. Người thứ hai kiểm tra lại rồi bấm **Duyệt cấp 2 và ghi sổ**. Nếu phiên bản đổi, đọc lại phiếu trước khi thao tác.
9. Mở **Kế toán & Sổ cái**. Tìm phiếu đã ghi và đối chiếu bút toán tương ứng. Mẫu QA dùng tài khoản chi phí 642 và phải trả 331 với cùng giá trị 120.000 VND. Đây là dữ liệu kiểm thử. Doanh nghiệp phải cấu hình theo chính sách được phê duyệt.
10. Chọn lại công ty và dự án trên bản đồ. Kiểm tra số phiếu, phát sinh Nợ, phát sinh Có và thực chi. Ví dụ có một phiếu đã ghi, Nợ 120.000, Có 0 trên tài khoản chi phí. Liên kết mở đúng dự án ở GIS. Nếu thiếu tâm dự án, vẫn đọc được báo cáo dạng số. Chi phí sau đảo bút toán dùng số thuần.

## Tổ chức triển khai

- Chọn ba commit đã duyệt. Workflow `.github/workflows/survey-journey.yml` kiểm tra mã nguồn từng checkout. Build trên GitHub Actions, môi trường HTTPS loopback của runner, PostGIS cho GIS, hai database độc lập trên PostgreSQL 17 cho ERP và Framework. Mỗi tài khoản ứng dụng bị giới hạn quyền, không có SUPERUSER hoặc BYPASSRLS.
- Tạo bộ cấu hình thử Rauthy với năm chủ thể và hai client PKCE tách biệt. Hai client kiểm tra cùng issuer và đúng audience. Khóa ký và mật khẩu sinh mới trong từng job. Các phiên quản lý và khảo sát của fixture GIS do kho định danh thử của GIS thiết lập, tách khỏi hai client Rauthy. Đăng nhập trực tiếp ERP và GIS bằng trình duyệt thật có bài riêng trong Docker CI.
- Khai báo các cặp tổ chức và dự án qua ERP_GIS_PROJECTS. Cấu hình ERP_SURVEY_OVERVIEW_POINTS chỉ dùng tọa độ được duyệt trong đúng cặp. ERP từ chối cấu hình không khớp. Không đưa chi tiết vị trí, tiền hay người chịu trách nhiệm vào sự kiện liên hệ thống.
- Cấu hình Framework với nguồn gis-ci, OVF_ECOSYSTEM_SOURCES, OVF_ECOSYSTEM_FORWARDING, OVF_OUTBOX_WORKER=1. Dùng hai khóa riêng cho hai chiều gửi. Chuyển tiếp ERP chỉ nhận survey_completed. HTTPS bắt buộc cho đích bên ngoài. Trên runner, đường nội bộ tới ERP chỉ lắng nghe trên 127.0.0.1.
- Cấu hình tác vụ chuyển tiếp của GIS bằng tài khoản PostgreSQL được phép đọc các cột sự kiện của đúng tổ chức. Timer trên staging P0 chỉ chuyển giao việc mỗi 30 giây. Trong workflow tạm, tiến trình gửi lặp ngắn và được cho phép chuyển cả sự kiện chốt. Khi kết thúc, xóa riêng các container, volume và dữ liệu thử của lượt đó.

## Chạy lại trên GitHub

Vào **Actions** của kho ERP, chọn workflow `survey-journey.yml` và **Run workflow** trên nhánh đã duyệt. Mặc định workflow dùng các SHA được ghim để tái lập lần thử của PR. Sau khi tích hợp, chọn nhánh `main` và bật `main_dependencies` để lấy một lần SHA của hai nhánh `main` công khai. Ba SHA thực tế nằm trong phần tóm tắt. So sánh với phiên bản dự kiến trước khi xác nhận. Mỗi lần thử tạo khóa, ID và hồ sơ mới.

Để chấp nhận, kiểm tra đủ mười dòng PASS theo thứ tự trong cùng job và chuỗi định danh dự án, giao việc, khảo sát, hai sự kiện, phiếu và nhật ký ở cuối. Kiểm tra thêm CI và Docker cùng commit ERP, gồm đăng nhập Keycloak và Rauthy với GIS. Job bị chặn trước khi có runner hoặc thiếu bằng chứng thì chưa đạt.

## Xử lý lỗi và quay lui

| Hiện tượng | Việc cần kiểm tra |
|---|---|
| Không thấy việc | Kiểm tra đăng ký nguồn, quyền tổ chức và người được gán. Chỉ mở lại khi danh tính đúng. |
| Sự kiện tồn đọng | So event ID với biên nhận và mục giao ERP trong quản trị Framework. Kiểm tra đích, giờ máy, khóa theo từng chiều, revision và ánh xạ. Chỉ thử lại cùng event ID sau khi xác định nguyên nhân. |
| Người duyệt nhận 403 hoặc 409 | Kiểm tra vai trò, đúng cấp duyệt, khác người lập và phiên bản mới nhất. Không cấp admin để né kiểm tra. |
| Không rõ PUT hoặc POST đã ghi chưa | Tải lại phiếu, kiểm tra trạng thái và journal_id. Không tạo một phiếu khác để thay thế. |
| Bản đồ thiếu điểm | Kiểm tra cấu hình điểm theo tổ chức, dự án, trật tự kinh độ và vĩ độ. Xác nhận quyền GIS ở đích. |

Trước khi cập nhật, lưu phiên bản, checksum image, bản sao cơ sở dữ liệu, tệp đính kèm và trạng thái hàng đợi. Đóng tiếp nhận giao việc mới khi quay lui. Dừng bộ chuyển tiếp và worker sau khi chụp biên nhận. Phục hồi vào database tách riêng, đối chiếu quyền, dữ liệu, tổng sổ, tệp và danh sách sự kiện đã nhận. Chỉ chuyển đích nếu mã nguồn khớp schema và các phép đối chiếu đạt. Không tự động phục hồi phiên hoặc quyền đã bị thu hồi. Không xóa sự kiện để dọn hàng đợi.
