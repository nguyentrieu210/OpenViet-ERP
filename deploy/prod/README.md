# Triển khai Staging / Production (`OpenViet-ERP`)

Khi bật [ký nội bộ cho Văn phòng số](../../docs/internal-signing.md), dùng bản dựng có hỗ trợ ký cùng `compose.signing.yaml` và tệp khóa riêng của API.

Chạy trực tiếp từ GitHub Container Registry (`ghcr.io/nguyentrieu210/openviet-erp-*:v0.2.0`), không cần biên dịch Rust hay Node trên VPS.

## 1. Dựng Staging trong < 1 phút

```sh
cd deploy/prod
cp .env.example .env
# Sửa mật khẩu Postgres/MinIO/S3, OVF_SITE_ADDRESS và cấu hình OIDC (hoặc OVF_AUTH_SECRET + OVF_ALLOW_HS256_IN_PROD=1 cho staging)
docker compose -f compose.ghcr.yaml --profile backup up -d
```

## 2. Kiểm tra trạng thái & Nghiệm thu Staging

```sh
docker compose -f compose.ghcr.yaml ps
curl -fsS http://127.0.0.1:8089/api/health
```

- Mở trình duyệt tới `http://<VPS_IP>:8089` (hoặc domain HTTPS).
- Trên Windows Desktop (`OpenVietFramework_1.2.1_x64-setup.exe`), nhập URL staging `http://<VPS_IP>:8089` hoặc `https://<domain>` trong mục **API Server URL**, bấm **Kiểm tra kết nối** → **Lưu máy chủ** → đăng nhập.
- **Lưu ý dữ liệu thực tế (Lotus)**: chỉ chạy dữ liệu thử nghiệm / đối chiếu song song trên staging; tuyệt đối không ghi đè dữ liệu lương, kế toán và kho đang vận hành trước khi nghiệm thu xong phân quyền giữa các tenant/vườn.
