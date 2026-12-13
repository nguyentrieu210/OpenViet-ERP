# Kiểm tra ERP, Framework và GIS trên máy phát triển

## Dựng lại một phiên bản

Đọc `frameworkWeb` trong `package.json`. Bốn thư viện Rust trong `Cargo.toml`, nguồn Git trong `Cargo.lock`, bản web ERP và máy chủ nhận sự kiện Framework phải cùng mã commit. Mã này phải có trong kho Framework mà Git đọc được. Khi hai nhánh chưa phát hành, chạy từ gốc ERP trong một phiên PowerShell riêng với checkout Framework ở `../fw`.

```powershell
$rev = (Get-Content package.json -Raw | ConvertFrom-Json).frameworkWeb
git -C ../fw cat-file -e "$rev^{commit}"
if ($LASTEXITCODE) { throw 'Thiếu commit Framework' }
$env:GIT_CONFIG_COUNT = '1'
$env:GIT_CONFIG_KEY_0 = 'url.' + ([uri](Get-Item ../fw).FullName).AbsoluteUri + '.insteadOf'
$env:GIT_CONFIG_VALUE_0 = 'https://github.com/nguyentrieu210/OpenViet-Framework.git'
$env:CARGO_NET_GIT_FETCH_WITH_CLI = 'true'
cargo +stable build --locked -p ovf-server -p ovf-erp-server --bin ovf-server --bin ovf-erp-server
node scripts/framework-web.mjs typecheck
node scripts/framework-web.mjs build
cargo +stable test --locked --workspace
```

Ánh xạ Git chỉ tồn tại trong phiên lệnh. Git và Cargo giữ URL gốc trong kho. Trình dựng web đặt bản sao tạm trong `.local-runtime`, kiểm tra đủ 40 ký tự mã commit trước khi cài gói và tạo `apps/web/dist`. Để dựng trên CI hoặc Docker từ xa, cần công bố đúng commit Framework trước.

## Hành trình liên ứng dụng

Dùng dữ liệu tổng hợp, Node 24, Chromium và `@playwright/test` cài trong môi trường QA. Chuẩn bị hai cơ sở dữ liệu trống trên 127.0.0.1 có cổng tường minh, ví dụ `qa_fwtest` và `qa_erptest`. Tài khoản ứng dụng là chủ của cơ sở dữ liệu thử tương ứng, không có đặc quyền quản trị hoặc BYPASSRLS. Đặt các biến sau trong môi trường riêng, bảo vệ chuỗi kết nối và không đưa vào Git.

* `OVF_TEST_DATABASE_URL`, `ERP_TEST_DATABASE_URL` trỏ đến hai cơ sở dữ liệu trên.
* `OVF_SERVER_BIN`, `OVF_ERP_BIN` là đường dẫn tuyệt đối đến hai tệp thực thi đã dựng. `ERP_WEB_DIST` mặc định là `apps/web/dist`.
* Với tùy chọn `--gis-relay`, dùng thêm `OVG_TEST_DATABASE_URL` trỏ đến cơ sở dữ liệu trống tên `gistest` trên loopback. Vai trò thiết lập cần quyền tạo vai trò tạm. Đặt `OVG_OPS_BIN` trỏ đến ovg-ops, `OVG_GIS_ROOT` trỏ đến mã OpenVietGIS chứa migration 0013. Cần psql và OpenSSL trong PATH hoặc chỉ định `OVG_TEST_PSQL`, `OVG_TEST_OPENSSL`. Bộ kiểm thử tạo hai schema thử nghiệm, gửi qua HTTPS cục bộ với quyền RLS có giới hạn rồi dọn hai schema và vai trò này.

```sh
node scripts/qa-local-journey.mjs --browser --gis-relay
node scripts/test-erp-apps-local.mjs --suite
node scripts/test-erp-apps-local.mjs --office-only
node scripts/test-erp-apps-local.mjs --signing --multipage
```

Lệnh đầu tạo sự kiện giao và hoàn thành khảo sát trong outbox tổng hợp, chạy bộ chuyển tiếp GIS, kiểm tra tiếp nhận và thử lại, phê duyệt, ghi sổ, báo cáo, tách tenant và dữ liệu 13 ứng dụng sau khi khởi động lại. Nếu bỏ `--gis-relay`, script tự ký và gửi hai sự kiện. Các lệnh còn lại chạy giao diện với ERP lưu trong bộ nhớ.

Khi đã khởi chạy thêm GIS Workbench QA trên cổng 19741 với máy chủ OIDC tổng hợp trên cổng 19743, truyền `OVG_TEST_ORG` và `OVG_TEST_PROJECT` là UUID dự án thử đã có lớp dữ liệu. Thêm `--gis-workbench` cùng `--browser` để bấm liên kết ERP, chuyển hướng riêng tên miền .test tới loopback, đăng nhập lại ở GIS và kiểm tra dự án. Script không cấp cho GIS token ERP. Bài kiểm tra này chưa bao gồm tạo nhiệm vụ khảo sát qua API GIS hoặc đăng nhập bằng tài khoản thật.
