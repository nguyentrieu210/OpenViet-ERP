# Quản trị doanh nghiệp với OpenViệt ERP

Chọn ứng dụng trên trang chủ hoặc lưu đường dẫn của ứng dụng vào dấu trang. Ô tìm kiếm nhận cả tiếng Việt không dấu. Trong cùng phiên, chuyển ứng dụng sẽ giữ các thẻ và nội dung đang nhập. Hãy lưu bản nháp trước khi tải lại trang hoặc đóng trình duyệt.

## Cấu hình duyệt

Trong ERP, quản trị viên mở **Cấu hình duyệt** cạnh phần chọn công ty. Chọn công ty và loại chứng từ, đặt chế độ rồi bấm **Lưu quy trình**. Những loại chưa thiết lập mặc định không cần duyệt.

- **Không cần duyệt** cho phép người có quyền lưu nháp rồi bấm **Xác nhận**. Khi báo cáo công việc, chọn **Hoàn thành**. Hệ thống ghi người thực hiện và thời điểm, không tạo lượt phê duyệt thay người khác.
- **Duyệt theo vai trò** dùng quy trình của loại chứng từ. Phiếu đang chờ tiếp tục theo luồng đã gửi kể cả khi quản trị viên tắt duyệt.
- **Duyệt theo giá trị** áp dụng cho báo giá, đơn bán, đơn mua, phiếu kho, đề nghị thanh toán và phiếu lương. Chọn tối đa năm người khác nhau, ngưỡng VND tăng dần. Ví dụ đặt cấp một từ 10 triệu, cấp hai từ 50 triệu. Dưới 10 triệu được xác nhận trực tiếp. Từ 50 triệu phải qua cả hai cấp. Đặt mức đầu tiên bằng 0 nếu luôn cần duyệt.

Các mức đã cấu hình được giữ nguyên. Phiếu nghỉ phép, bàn giao tài sản, lệnh sản xuất, báo cáo sản lượng, văn bản đi và công việc hỗ trợ hai chế độ đầu. Để ký văn bản đi, chọn **Trình ký** khi còn nháp. Xác nhận trực tiếp không cấp chữ ký. Hạch toán, ghi sổ và hủy vẫn kiểm tra quyền riêng. Chi liên kết GIS vẫn cần duyệt. Ứng dụng cũ yêu cầu gửi duyệt tường minh vẫn có thể chuyển bản nháp sang chờ.

| Ứng dụng | Đường dẫn | Dữ liệu và chức năng |
| --- | --- | --- |
| Kế toán & Sổ cái | `/?app=accounting` | Tài khoản, nhật ký, bảng cân đối phát sinh và sổ cái |
| Nhân sự | `/?app=people` | Phòng ban và hồ sơ nhân viên |
| Chấm công và nghỉ phép | `/?app=attendance` | Nhật ký chấm công và đơn nghỉ phép |
| Đề nghị thanh toán | `/?app=expenses` | Khoản chi và quy trình duyệt |
| Chi khảo sát GIS | `/?app=gis-expenses` | Liên kết dự án và [Bản đồ chi phí](survey-journey.md) để duyệt phiếu và xem chi phí đã ghi sổ |
| [Văn phòng số](digital-office.md) | `/?app=digital-office` | Văn bản đến, văn bản đi, công việc và biên bản họp |

## Bảy phân hệ tùy chọn

## Cấu hình duyệt

Trong ERP, quản trị viên mở **Cấu hình duyệt** cạnh phần chọn công ty. Chọn công ty và loại chứng từ, đặt chế độ rồi bấm **Lưu quy trình**. Những loại chưa thiết lập mặc định không cần duyệt.

- **Không cần duyệt** cho phép người có quyền lưu nháp rồi bấm **Xác nhận**. Khi báo cáo công việc, chọn **Hoàn thành**. Hệ thống ghi người thực hiện và thời điểm, không tạo lượt phê duyệt thay người khác.
- **Duyệt theo vai trò** dùng quy trình của loại chứng từ. Phiếu đang chờ tiếp tục theo luồng đã gửi kể cả khi quản trị viên tắt duyệt.
- **Duyệt theo giá trị** áp dụng cho báo giá, đơn bán, đơn mua, phiếu kho, đề nghị thanh toán và phiếu lương. Chọn tối đa năm người khác nhau, ngưỡng VND tăng dần. Ví dụ đặt cấp một từ 10 triệu, cấp hai từ 50 triệu. Dưới 10 triệu được xác nhận trực tiếp. Từ 50 triệu phải qua cả hai cấp. Đặt mức đầu tiên bằng 0 nếu luôn cần duyệt.

Các mức đã cấu hình được giữ nguyên. Phiếu nghỉ phép, bàn giao tài sản, lệnh sản xuất, báo cáo sản lượng, văn bản đi và công việc hỗ trợ hai chế độ đầu. Để ký văn bản đi, chọn **Trình ký** khi còn nháp. Xác nhận trực tiếp không cấp chữ ký. Hạch toán, ghi sổ và hủy vẫn kiểm tra quyền riêng. Chi liên kết GIS vẫn cần duyệt. Ứng dụng cũ yêu cầu gửi duyệt tường minh vẫn có thể chuyển bản nháp sang chờ.

| Ứng dụng | Đường dẫn | Chức năng |
| --- | --- | --- |
| Tiền lương | `/?app=payroll` | Tính lương theo nhân viên và ngày đầu kỳ, xác nhận phiếu lương |
| Kho | `/?app=inventory` | Kho, mặt hàng, phiếu nhập xuất và tồn kho theo mặt hàng |
| Khách hàng | `/?app=crm` | Khách hàng, cơ hội, lịch liên hệ |
| Mua hàng | `/?app=purchasing` | Nhà cung cấp và xác nhận đơn mua |
| Bán hàng | `/?app=sales` | Báo giá, đơn bán, khách hàng và kho |
| Sản xuất | `/?app=manufacturing` | Định mức, lệnh sản xuất và báo cáo sản lượng |
| Tài sản cố định | `/?app=assets` | Nguyên giá, khấu hao lũy kế, giá trị còn lại và bàn giao |

Để bật đủ 13 phân hệ, cấu hình API và dùng phiên bản web tương ứng.

```sh
ERP_APPS=accounting,people,attendance,expenses,gis-expenses,digital-office,payroll,inventory,crm,purchasing,sales,manufacturing,assets
```

Tiền lương và tài sản dùng danh mục nhân viên. Ngoài quản trị viên, người xem và người xử lý bảng lương cần vai trò nghiệp vụ `payroll` cùng quyền thao tác tương ứng. Tạo một phiếu cho mỗi nhân viên và ngày đầu kỳ. Thực lĩnh bằng số đơn vị nhân đơn giá, cộng phụ cấp và trừ khấu trừ. Doanh nghiệp nhập các khoản này bằng đồng Việt Nam. Chưa tự lấy ngày công, tính bảo hiểm hay thuế. Khi bật duyệt, người phê duyệt phải khác người lập.

Đơn mua, đơn bán và lệnh sản xuất tham chiếu danh mục kho. Mỗi chứng từ mua bán hiện ghi một mặt hàng. Nhập phiếu kho riêng khi thực nhận hoặc thực giao. Báo cáo `GET /api/erp/inventory/balances` cộng nhập và trừ xuất từ tối đa 10.000 phiếu đã xác nhận mà người dùng được xem. Bấm **Cập nhật tồn kho** sau khi xác nhận. Phiếu nháp không giữ chỗ. Khi xác nhận hoặc hủy, máy chủ kiểm tra lại tồn theo thứ tự ngày, kho, mặt hàng và lô để ngăn âm kho. Ghi sổ cái là bước riêng. Khấu hao lũy kế do kế toán cung cấp. Tắt phân hệ bằng cách bỏ mã trong cấu hình và khởi động lại API sau khi xử lý các ứng dụng phụ thuộc.

Chạy `node scripts/test-erp-apps-local.mjs --suite` sau khi dựng web và API để kiểm tra danh mục mở rộng bằng tài khoản tạm trong bộ nhớ.

## Chọn ứng dụng cho một bản triển khai

Mặc định máy chủ bật cả sáu ứng dụng. Đặt biến môi trường `ERP_APPS` cho dịch vụ API rồi khởi động lại dịch vụ để chọn một nhóm. Ví dụ, `ERP_APPS=digital-office` bật Văn phòng số cùng Nhân sự để tra cứu người phụ trách và phòng ban. `ERP_APPS=accounting,expenses` bật Kế toán, Đề nghị thanh toán và Nhân sự. Tên sai hoặc giá trị rỗng sẽ dừng khởi động và báo lỗi.

- Chấm công, Đề nghị thanh toán và Văn phòng số dùng danh mục Nhân sự. Chi khảo sát GIS cần Đề nghị thanh toán. Chức năng quyết toán khảo sát có khóa xác thực yêu cầu bật cả Kế toán và Chi khảo sát GIS.
- Máy chủ chỉ đăng ký biểu mẫu và tuyến API chuyên biệt của các ứng dụng đã bật. Tắt ứng dụng giữ nguyên dữ liệu lưu trong PostgreSQL. Cấu hình áp dụng cho toàn bộ tiến trình API. Vẫn cần phân quyền người dùng, tổ chức và hồ sơ ở máy chủ.
- API và web cần phát hành cùng phiên bản. Web đọc danh sách từ `GET /api/erp/apps`. Mã ứng dụng trên thanh điều hướng khác với vùng tên lưu trữ. Khi bật đủ sáu ứng dụng, `/api/health` báo ba nhóm metadata gồm `erp_core`, `hrm` và `digital_office`. Kế toán và GIS có dịch vụ riêng. Các định nghĩa chi phí trong `modules/expenses/doctypes.json` được ghép vào `erp_core` để giữ nguyên mã phiếu, dòng chi, quyền và tham chiếu GIS.
- Mã giao diện nằm trong OpenViet-Framework tại `apps/web/src/erp`. Lệnh `corepack pnpm build` tải commit `frameworkWeb` từ `package.json`, kiểm tra mã commit và dùng lockfile của Framework để dựng giao diện ERP. Thư mục `apps/web/dist` chỉ chứa kết quả dựng. Khi thay đổi giao diện, sửa trong Framework rồi kiểm thử với API trước khi cập nhật commit được ghim.

Đơn nghỉ phép cần số ngày nguyên dương trong khoảng ngày đã chọn, tính cả hai đầu. Có thể nhập ít ngày hơn nếu có ngày nghỉ xen kẽ. Chọn Xác nhận hoặc gửi cho người duyệt nếu công ty yêu cầu. Hủy qua quy trình và ghi lý do. Với định mức sản xuất, chọn thành phẩm và nguyên liệu khác nhau. Báo cáo sản lượng không tự xuất kho.

## Kiểm thử cục bộ

Sau khi chạy `cargo build -p ovf-erp-server`, `corepack pnpm install --frozen-lockfile` và `corepack pnpm build`, dùng Node với `@playwright/test` và Chromium. Có thể đặt `ERP_BROWSER_CHANNEL=chrome` nếu dùng Chrome đã cài.

```sh
node scripts/test-erp-apps-local.mjs
node scripts/test-erp-apps-local.mjs --office-only
```

Kịch bản dùng cổng loopback 5217 và 8217, tạo phiên thử nghiệm ngắn hạn và lưu dữ liệu trong bộ nhớ. Các tiến trình thử nghiệm tự dừng khi hoàn tất. Bộ kiểm thử Rust chạy bằng `cargo test --workspace`.

## Từ đơn mua, đơn bán đến nhật ký

1. Xác nhận đơn mua hoặc đơn bán, mở đơn và chọn **Tạo phiếu nhập** hoặc **Tạo phiếu xuất**. Mỗi lần giao hàng có thể lập một phiếu riêng. Nhập đúng lô và ngày thực tế. Sau khi xác nhận, vào **Kho → Phiếu nhập xuất**, chọn dòng phiếu và bấm **Hạch toán** ở khung chi tiết.
2. Kiểm tra đối tác, giá trị và tài khoản. Khi có sẵn tài khoản VND đang hoạt động, giao diện gợi ý tài khoản theo mã. Người lập phải kiểm tra đúng tài khoản kho của hàng hóa, nguyên vật liệu hoặc thành phẩm và đúng tính chất giao dịch. Phiếu nhập tạo cặp tăng kho và phải trả. Phiếu xuất tạo hai cặp phải thu và doanh thu, giá vốn và giảm kho. Giá vốn lấy theo bình quân của kho, mặt hàng và lô đến thời điểm xuất. Số tiền được làm tròn đến bốn chữ số thập phân theo độ chính xác của sổ.
3. Chọn **Tạo bút toán nháp**. Bản nháp chưa làm thay đổi số dư. Người có quyền ghi sổ có thể kiểm tra trong **Kế toán & Sổ cái → Bút toán nhật ký** hoặc ngay trên phiếu kho. Lọc **Từ kho**, **Mua · Phải trả** hoặc **Bán · Phải thu** và tìm theo số phiếu, số đơn, mã đối tác hoặc tài khoản trong danh sách gần nhất. Trên phiếu, chọn **Ghi sổ → Xác nhận ghi sổ**.
4. Mỗi phiếu có một liên kết bút toán riêng theo công ty và tổ chức. Mở lại hoặc làm mới để xem trạng thái sau khi mạng gián đoạn. Máy chủ kiểm tra lại đơn, phiếu và giá vốn trước khi cho ghi sổ. Khi có phiếu nhập lùi ngày, thiếu tồn, sai lô hoặc đơn thay đổi, cần đối chiếu và xử lý nguồn. Không ghi lại bằng bút toán thủ công nếu chưa kiểm tra liên kết.
5. Nếu hủy phiếu sau khi đã ghi sổ, mở **Kiểm tra bút toán** và đối chiếu với nhật ký. Người có quyền đảo thực hiện đảo trong nhật ký với lý do và ngày đảo. Thao tác hủy chứng từ không tự thay đổi sổ. Phiếu đã đảo không tự sinh thêm một bút toán.

Chức năng này dành cho giao dịch công nợ đơn giản bằng VND chưa tách thuế. Chỉ dùng khi giá trị theo đơn phù hợp với giá trị cần hạch toán và thời điểm ghi nhận đã được kiểm tra. Chưa xử lý VAT, chiết khấu, thu tiền, thanh toán, cấn trừ, công nợ đến hạn hay tự đánh giá lại các kỳ đã ghi sổ. Các bộ lọc kho trên nhật ký không phải báo cáo dư nợ. Nếu giá vốn thay đổi sau khi lưu nháp, hệ thống chặn ghi sổ nháp cũ. Chưa có thao tác thay thế nháp cũ trực tiếp.

## Kho và sổ cái

Trong **Kho → Nhập xuất tồn**, chọn kỳ, chuyển giữa số lượng và giá trị, lọc theo kho, mã hàng, số lô hoặc hạn dùng. Ngày đầu và cuối kỳ đều được tính. Chỉ các phiếu đã xác nhận mà người xem được phép đọc mới tham gia báo cáo. Phiếu cũ không có số lô thuộc nhóm để trống. Khi xuất hàng cần nhập đúng số lô của phiếu nhập.

Báo cáo tính lại từ các phiếu theo ngày ghi nhận, sau đó theo thời điểm tạo và mã bản ghi. Giá vốn tạm tính theo bình quân di động riêng cho từng kho, mặt hàng và lô. Giá trị xuất được làm tròn đến sáu chữ số thập phân, lần xuất hết lấy toàn bộ giá trị còn lại. Nếu từng âm kho, báo cáo để trống giá vốn chưa xác định và tổng cuối kỳ. Nếu một lô có nhiều hạn dùng, cần kiểm tra lại phiếu. Mốc sắp hết hạn là 30 ngày kể từ cuối kỳ và chỉ tính cho lô còn hàng.

Trong **Kế toán & Sổ cái → Đối chiếu kho và sổ cái**, chọn các tài khoản tài sản bằng VND đã phát sinh để so sánh với giá trị kho cuối kỳ. Phần đối chiếu cần bật cả hai phân hệ. Số dư sổ là Nợ trừ Có đến ngày cuối kỳ. Chênh lệch là tồn cuối trừ số dư các tài khoản được chọn. Bộ lọc và tìm kiếm chỉ thay đổi các dòng trong bảng và tệp CSV. Khi bị giới hạn quyền theo đơn vị, số liệu kho có thể chỉ là một phần số liệu của công ty. Cần kiểm tra phạm vi trước khi kết luận.

Hai nguồn được đọc độc lập. Hãy làm mới nếu có thay đổi trong lúc đối chiếu. Báo cáo không tạo bút toán, không thay thế bước khóa sổ và không tự khớp từng chứng từ. Giới hạn hiện tại là 10.000 phiếu đã xác nhận trong phạm vi được đọc, kể cả phiếu trước kỳ.

## Liên kết chứng từ trong bản thử ERP 005

- **Nhân sự** mở hồ sơ nhân viên đang làm việc rồi chọn Chấm công hoặc Lập đơn nghỉ. Mỗi ngày có một trạng thái cho một người. Sửa dòng hiện có nếu nhập sai. Đổi mã chọn sang số hồ sơ không tạo được phiếu lương thứ hai cùng kỳ.
- **Đề nghị thanh toán** nhập thành tiền từng dòng, số lượng dương và tổng bằng đúng tổng các dòng. Ví dụ đi lại hai lượt có tổng 40.000 đồng, thêm tiền ăn 60.000 đồng thì đề nghị 100.000 đồng.
- **Khách hàng** mở khách, chọn Tạo cơ hội hoặc Ghi liên hệ. Từ báo giá đã xác nhận chọn Lập đơn từ báo giá. Giữ nguyên khách, hàng và đơn giá. Nhập kho giao, ngày giao và số lượng không vượt báo giá. Không tự phát sinh thanh toán.
- **Mua hàng** mở nhà cung cấp và chọn Lập đơn mua. Trên đơn đã xác nhận chọn Tạo phiếu nhập. Bán hàng tương tự với phiếu xuất. Dùng mã hàng, mã kho và số đơn đầy đủ do hệ thống cấp. Không dùng UUID làm số đơn. Nếu hai người cùng nhập hoặc xuất vượt lượng còn lại, người sau cần làm mới và đối chiếu. Cùng một lô có tên trong cùng kho và mã hàng chỉ dùng một hạn khi có khai báo.
- **Sản xuất** mở lệnh đã xác nhận và chọn Ghi sản lượng. Số lượng đạt cộng dồn tối đa bằng kế hoạch. Ghi riêng số loại. Khi cần hủy lệnh, xử lý báo cáo đã xác nhận trước.
- **Tài sản** mở thẻ tài sản rồi chọn Lập bàn giao. Chọn ngày không trước ngày mua hoặc ngày nhân viên vào làm. Tài sản đã thanh lý không được bàn giao.
- **Kế toán** chỉ ghi sổ từ nguồn đã đối chiếu. Đảo chứng từ sai theo quyền trước khi xử lý chứng từ kho phụ thuộc. **Văn phòng số** xem [quy trình văn bản](digital-office.md).

Bản thử dùng dữ liệu mẫu. Kiểm tra các mã danh mục, liên kết cũ và bản trùng trước khi nâng cấp. Không đổi mã danh mục đang được sử dụng. Không tự sửa hay gộp dữ liệu cũ. Khi có hơn 10.000 hồ sơ cùng nhóm cần đối chiếu, dịch vụ từ chối thao tác. Tách điều tra và hỗ trợ vận hành trước khi tiếp tục.

### Sửa danh mục đã có chứng từ

Trong bản thử 032, có thể đổi mã khi chưa sử dụng. Khi còn hồ sơ liên kết, hãy giữ mã và sửa tên hoặc mô tả. Quy tắc áp dụng cho mã nhân viên, đơn vị, chức danh, kho, hàng, khách, nhà cung cấp và tài sản. Liên kết bằng UUID hoặc số hồ sơ cũng được tính, kể cả bản nháp, chứng từ đã hủy còn lưu và phân hệ tạm tắt. Khi có xung đột, tải lại bản ghi trước khi sửa tiếp. Không dùng mã trùng số hồ sơ hay UUID của bản ghi khác.

Ngày vào làm không được dời qua ngày công hoặc bàn giao có hiệu lực. Ngày ghi tăng tài sản không được dời qua ngày bàn giao có hiệu lực. Các kiểm tra áp dụng cho trường Link cấp hồ sơ của phân hệ ERP tích hợp, gồm trường phòng ban tự thêm. Trường văn bản tự do, dữ liệu đã đưa vào thùng rác và liên kết do bên ngoài khai báo nằm ngoài kiểm tra này. Không tự sửa lại lịch sử. Kiểm tra mã trùng, số hồ sơ có thể trùng mã và liên kết thiếu trước khi chuyển dữ liệu.

### Khi không nhận được phản hồi lưu trên biểu mẫu chứng từ

- Nếu đang tạo mới, giữ nguyên biểu mẫu và bấm lưu lại khi có mạng. Với phiếu kho từ đơn hàng, kiểm tra số phiếu chờ trước khi xác nhận. Nếu dữ liệu hoặc quyền đã đổi, kiểm tra danh sách trước khi tạo lại.
- Nếu đang sửa và gặp xung đột hoặc mất kết nối, chọn **Đối chiếu**. Nếu phiên bản vẫn như cũ, kiểm tra nội dung rồi lưu lại. Khi đã có bản mới, xác nhận nạp để thay phần đang nhập hoặc hủy để giữ nội dung trên màn hình. Chỉ nạp bản mà tài khoản còn quyền đọc.
- Nội dung chờ xử lý nằm trong bộ nhớ của phiên. Khi đổi công ty, đăng xuất hoặc tải lại trang, kiểm tra danh sách và lịch sử trước khi thao tác lại. Quy trình trên áp dụng cho biểu mẫu chứng từ, không tự động gửi lại lệnh duyệt hay ghi sổ.

### Khi mất phản hồi ở Bút toán nhật ký

- **Lập nháp**. Giữ nguyên phiên và bấm Lưu bút toán nháp lần nữa. Nếu đã đóng hộp thoại, chọn Mở nháp chờ xác nhận. Nếu cần thay nội dung, kiểm tra nhật ký trước khi bỏ bản đang nhập. Bỏ nội dung trên màn hình không xóa chứng từ đã lưu.
- **Ghi hoặc đảo sổ**. Chọn Đối chiếu bút toán để xem trạng thái hiện tại. Hệ thống chỉ đọc. Kiểm tra số gốc, số đảo và sổ cái trước khi quyết định thao tác tiếp. Nếu quyền đã thay đổi, liên hệ quản trị viên để kiểm tra.
- Trạng thái chờ chỉ giữ trong bộ nhớ phiên. Khi tải lại trang, đổi công ty hay đăng xuất, kiểm tra nhật ký và sổ cái trước khi lập mới. Danh sách gần nhất trên PostgreSQL hiển thị tối đa 100 bút toán.
