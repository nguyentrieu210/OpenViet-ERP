# GIS API và SSO trong môi trường thử nghiệm ERP

Ca trình duyệt dùng OpenVietGIS tại `dc6efbfa1339e6892244d3ead706dbd956db100f`. GitHub Actions dựng frontend, API Rust và trình migration từ cùng bản mã nguồn. `scripts/support/gis-real-stage.mjs` khởi tạo PostGIS bằng service `postgres-test` của GIS và áp dụng migration Core cùng module. API chạy với role `openvietgis_runtime` của GIS. Ba tiến trình GIS, ERP và nhà cung cấp OIDC chạy trong runner cô lập.

## Địa chỉ và dữ liệu thử

| Thành phần | Địa chỉ trong runner |
| --- | --- |
| Workbench GIS và API người dùng, qua proxy TLS | `https://gis.openviet.test` → `127.0.0.2` |
| Tiến trình API Rust GIS | `http://127.0.0.1:44176` |
| PostGIS GIS | `127.0.0.1:54330`, `openvietgis_test` |
| Workbench và API ERP | `https://127.0.0.1:44174` |
| Nhà cung cấp OIDC | `https://localhost:18443`, dùng issuer chính xác đã đăng ký |

Máy chủ GIS, ERP và OIDC dùng tên host riêng để trình duyệt tách cookie. GIS cấu hình callback `/api/v1/auth/callback/{providerKey}` trên origin GIS. Client `openvietgis` dùng authorization code, PKCE S256 và secret sinh cho lần chạy. API GIS tin CA thử nghiệm cho đúng issuer loopback. Hai tài khoản người dùng dùng `issuer` và `subject` thật từ nhà cung cấp đang chạy. Mỗi ứng dụng giữ phiên và kiểm tra quyền riêng.

SQL mẫu chỉ tạo tài khoản, liên kết danh tính, thành viên và dự án trong PostGIS thử nghiệm. Người được phép là chủ của tổ chức khảo sát. Người còn lại có phiên hợp lệ và là chủ của một tổ chức khác. Fixture giữ thêm một chủ nội bộ ở tổ chức khảo sát để ca kiểm thử có thể thu hồi quyền người thứ nhất mà tổ chức luôn có chủ. Cặp UUID tổ chức và dự án khảo sát trùng với ánh xạ ERP thử nghiệm.

## Chạy trong GitHub Actions

Workflow ERP checkout đúng SHA GIS, cài `libgdal-dev` và dựng hai binary bằng lệnh sau trong thư mục GIS.

```sh
cargo build --locked -p openvietgis-api-rust --bin openvietgis-api-rust -p ovg-storage --bin ovg-migrate
```

Sau khi tạo TLS và đăng ký OIDC client, bộ thử nghiệm gọi `startGisStage` với đường dẫn checkout, origin GIS, issuer, đường dẫn CA, secret client, hai định danh `{subject, userId, role}`, và UUID dự án/tổ chức. Đặt `role: 'owner'` cho tài khoản được cấp quyền. Bộ thử nghiệm chuyển tiếp `/api/v1/` đến `apiOrigin` được trả về và gọi `stop()` khi kết thúc. `revokeOwnerProjectAccess()` chỉ tác động đến thành viên tổng hợp trong PostGIS của job.

Ca nghiệm thu kiểm tra người dùng GIS đã đăng nhập mở được danh mục dự án, đăng nhập tiếp vào ERP qua phiên OIDC của nhà cung cấp thử nghiệm, xác nhận gắn phiếu nháp và mở liên kết trở lại GIS. Với tài khoản ở tổ chức khác hoặc sau khi thu hồi quyền, phiên GIS vẫn xác thực được danh tính và API từ chối đọc dự án khảo sát. Kết quả CI với issuer Keycloak xác minh tích hợp OIDC RS256, GIS API và ERP API. Nghiệm thu Rauthy của chính hai ứng dụng cần cấu hình issuer Rauthy tương thích với cả hai verifier.
