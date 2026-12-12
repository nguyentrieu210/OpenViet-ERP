# Nâng cấp ERP lên Framework 1.3 và cấu hình Rauthy

ERP ghim bốn crate Rust và Workbench vào commit Framework `712f3553c9ba1dd8f97da72c14ab179531414127`, có phiên bản workspace 1.3.0. Giữ cùng một commit khi cập nhật các dependency. GitHub Actions kiểm tra Workbench bằng lockfile ghim SHA và checksum của tarball, đồng thời dựng API Rust từ chính commit đó. Quy trình này không yêu cầu tạo tag Framework mới.

## Cấu hình Rauthy 0.38.0

ERP và GIS có hai origin HTTPS và hai OAuth client riêng. Dùng discovery của đúng issuer và sao chép nguyên giá trị `issuer`, gồm dấu `/` cuối nếu có. Cấp token bằng RS256. Đặt `OVF_OIDC_JWKS_URL`, `OVF_OIDC_ISSUER`, `OVF_OIDC_AUDIENCE`, `OVF_OIDC_CLIENT_ID`, `OVF_OIDC_AUTHORIZE_URL`, `OVF_OIDC_TOKEN_URL` và `OVF_OIDC_SCOPES` trên API ERP. Hai cấu hình Compose ERP chuyển các biến đó cho API. Có thể dùng issuer được quản trị riêng mà không bật profile IdP của ERP. [Cấu hình nhận dạng Framework](https://github.com/nguyentrieu210/OpenViet-Framework/blob/712f3553c9ba1dd8f97da72c14ab179531414127/docs/identity.md)

| Thuộc tính | ERP | GIS |
| --- | --- | --- |
| Client | `openviet-erp`, công khai | `openvietgis`, bảo mật ở máy chủ GIS |
| Luồng | Authorization Code, PKCE S256 | Authorization Code, PKCE S256 |
| Callback | URI gốc ERP chính xác, ví dụ `https://erp.example.com/` | `https://gis.example.com/api/v1/auth/callback/rauthy` |
| Audience mặc định của Rauthy | `openviet-erp` | `openvietgis` |
| Scope | `openid profile email ovf_tenant` | `openid profile email` |

Cấu hình CORS của client công khai với đúng origin HTTPS ERP. Client công khai có `secret: null`. Giữ secret của GIS trong cấu hình phía máy chủ GIS. Đặt audience ERP theo `aud` của access token được cấp cho client ERP. Đăng ký URI gốc của Workbench nhúng trong ERP, vốn có callback khác với trang đăng nhập Framework độc lập. Dùng danh sách URI đầy đủ và tránh wildcard.

Tạo thuộc tính người dùng `tenant_id` do quản trị viên kiểm soát với `user_editable: false`. Tạo scope `ovf_tenant` và đặt `attr_include_access: ["tenant_id"]`; scope này tạo `custom.tenant_id` trong access token. Gán UUID tenant ERP đã duyệt và vai trò nghiệp vụ `viewer`, `editor`, `approver` hoặc `admin` cho từng người theo công việc. Tài khoản chưa được cấp tenant hoặc vai trò hợp lệ nhận `identity_access_pending`. Vai trò quản trị IdP `rauthy_admin` đứng một mình không cấp quyền ERP. Quyền tổ chức/dự án GIS được kiểm tra độc lập bằng phiên GIS. [Ví dụ bootstrap đúng phiên bản Rauthy](https://github.com/sebadob/rauthy/tree/2b65df9070d02c6b612d933262e818e31d90802c/bootstrap)

API kế toán và tham chiếu GIS dùng cùng phép ánh xạ issuer, subject và trạng thái thành viên như API chứng từ Framework. Nếu đã có liên kết thành viên, thu hồi liên kết đó làm mất quyền trên cả ba API dù access token đã cấp còn hạn. Bút toán vẫn yêu cầu vai trò kế toán tương ứng và cùng tenant. Quyền gắn tham chiếu tuân theo chính sách cập nhật của từng phiếu, kể cả khi phiếu được chia sẻ chỉ đọc cho người khác.

Profile `oidc` tùy chọn dùng image Rauthy `0.38.0` ghim digest. Chỉ khởi động profile khi đã cung cấp tệp cấu hình, bootstrap, thư mục dữ liệu và TLS do người vận hành quản lý. Các tệp cấu hình/TLS được mount chỉ đọc, dữ liệu được ghi bằng UID/GID 10001. Cổng Rauthy nội bộ chỉ publish ở `127.0.0.1:18443`; đưa origin công khai qua reverse proxy đã được phê duyệt. Dùng tệp môi trường riêng cho khóa mã hóa, bí mật cụm và cấu hình email. Không đưa bí mật hoặc tệp dữ liệu thật vào repository. Nếu đang phục vụ một issuer hiện hữu, duy trì issuer, khóa ký và ánh xạ danh tính cho đến khi đã nghiệm thu chuyển đổi.

## Nâng cấp và quay lui

1. Ghi lại SHA ERP cũ, cấu hình issuer/client, tag và digest ảnh ERP cũ, cùng phiên bản PostgreSQL. Ngừng tác vụ ghi khi lấy bản sao nhất quán. Chạy `deploy/prod/backup.sh`, giữ bản `.dump` và `.sha256` cùng bản sao kho tệp đính kèm và cấu hình ánh xạ GIS ở nơi riêng. Sao lưu IdP bằng quy trình của nhà cung cấp nếu có thay đổi IdP.
2. Khôi phục vào một cơ sở dữ liệu cô lập bằng `deploy/prod/restore.sh`. Ứng dụng kết nối bằng role `NOSUPERUSER NOBYPASSRLS`. Khởi động ERP 1.3 trên bản sao với `OVF_AUTO_MIGRATE=1`. Kiểm tra migration Framework bổ sung, tài khoản RLS, phiếu nháp cũ, tham chiếu GIS và báo cáo sổ cái theo tiền tệ.
3. Kiểm tra trên đúng SHA ứng viên. Xác nhận người có quyền phê duyệt cùng tenant duyệt được phiếu, người tạo phiếu và tenant khác bị chặn, và GIS vẫn đánh giá quyền hiện tại khi mở dự án từ ERP. Lưu link GitHub job và thời điểm xác nhận trước khi lấy quyết định triển khai riêng.
4. Khi cần quay lui, dừng phiên bản mới, giữ bản sao dữ liệu mới để đối soát, khôi phục bản sao lưu trước nâng cấp vào cơ sở dữ liệu sạch và bật lại image/cấu hình issuer cũ. Xác minh đọc sổ, phiếu và tham chiếu bằng role ứng dụng rồi mới mở ghi. Đối chiếu các giao dịch phát sinh sau thời điểm sao lưu trước mọi quyết định nhập lại dữ liệu.

## Bằng chứng trên GitHub Actions

Workflow Docker kiểm thử PostgreSQL và bản khôi phục, tiếp đó chạy Chromium lần lượt với Keycloak và Rauthy trên cùng bản GIS ghim. Các ca dùng dữ liệu tổng hợp và TLS riêng của runner. Bước Rauthy xác minh claim lồng, ứng dụng từ chối ID token và phiên thiếu quyền, cùng luồng GIS → ERP → GIS và quyền duyệt phiếu.

Job dựng runtime cũ từ chính commit ERP `42464834bda37c36d12ea78f591eb3ea7aa3aa63` để tạo bộ dữ liệu. Bản sao khôi phục được nâng từ migration Framework 9 lên 24 và phải đọc được báo cáo kế toán và tham chiếu GIS cũ. Ca quay lui khôi phục cùng bản sao lưu trước nâng cấp vào một cơ sở dữ liệu thứ ba, rồi dùng image cũ để kiểm tra lại các bản ghi bằng role ứng dụng.

Trên nhánh PR nâng cấp, job chỉ đóng gói hai image staging sau khi tất cả ca kiểm thử đạt. Job giao hàng kiểm tra SHA-256 của `erp-images.tar.gz` và ID của từng image đúng bằng những gì job nghiệm thu đã ghi, sau đó tải tar lên một bản nháp GitHub riêng tư. Dùng asset ID và SHA-256 từ đúng job summary để tải và đối chiếu trước khi nạp `erp-api:qa-<sha>` và `erp-web:qa-<sha>` lên staging. Bản nháp giữ trạng thái chưa công bố, workflow kiểm tra ref tag vẫn chưa tồn tại và bỏ qua các bước xuất bản GHCR.
