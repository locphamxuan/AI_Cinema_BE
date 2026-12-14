# Hợp đồng sản xuất phim (MF-1)

Hệ thống tự sinh hợp đồng từ dữ liệu thật trong DB; không còn file PDF mẫu cố định nào trong repo.

## Dữ liệu điền vào hợp đồng

| Phần | Lấy từ | Ai nhập |
|---|---|---|
| Bên A (tên công ty, địa chỉ, MST, tài khoản, đại diện, chức vụ, nơi ký) | `platform_settings.contract_*` | Admin, trang Cài đặt hệ thống (`PATCH /api/platform-settings`) |
| Bên B: tên, email nhận hợp đồng, điện thoại, người đại diện `contact_name` | `studios` | Admin, Danh mục Hãng phim (`POST/PATCH /api/studios`) |
| Bên B: hồ sơ pháp lý (địa chỉ trụ sở, MST, số tài khoản, ngân hàng, chức vụ người đại diện) | `studios` | Studio tự nhập trên Studio Web (`GET/PUT /api/studio-portal/profile`); Admin chỉ xem |
| Phim, thể loại, độ tuổi, danh sách tập, hạn giao | dự án / phim / tập | Quản lý nội dung khi tạo dự án |
| Giá trị đề nghị = ngân sách sản xuất | sổ chi phí (`production_cost_entries`) | Quản lý nội dung (dòng BUDGET) |

Bản chưa ký được sinh lại mỗi lần tải nên Bên B luôn là hồ sơ hiện tại. Trường Bên A chưa nhập in thành dòng chấm. Studio phải điền đủ hồ sơ pháp lý (và Bên A phải có người đại diện) trước khi ký: thiếu thì API trả 409 `STUDIO_PROFILE_INCOMPLETE` kèm danh sách trường thiếu.

Kiểm tra hồ sơ: MST 10 chữ số hoặc 10 chữ số + `-` + 3 chữ số; số tài khoản 6–19 chữ số (khoảng trắng, dấu chấm, gạch được bỏ đi); các trường bắt buộc, được cắt khoảng trắng.

## Luồng ký bằng ảnh chữ ký

1. Quản lý nội dung hoàn tất kịch bản: hệ thống mở vòng hợp đồng 1 (`SENT`) với giá trị = ngân sách sản xuất và hoa hồng mặc định, báo Hãng phim trong ứng dụng (BR-38, BR-66). Email chỉ dùng cho mã OTP đặt lại mật khẩu (BR-47).
2. Hãng phim tải hợp đồng chưa ký: `GET /api/studio-portal/contracts/:id/template` (Quản lý nội dung/Admin: `GET /api/contracts/:id/template`). PDF có 15 điều + Phụ lục 01 (BR-65).
3. Mỗi bên lưu ảnh chữ ký một lần: Hãng phim ở Hồ sơ (`POST /api/me/signature`), AI Cinema ở Cài đặt nền tảng (`POST /api/admin/platform-settings/contract-signature`, Admin tải). Ảnh PNG/JPEG, tối đa 2 MB, tối thiểu 150x50 px (BR-78).
4. Hãng phim ký đúng đề xuất hoặc đề xuất giá trị và hoa hồng khác: `POST /api/studio-portal/contracts/:id/propose`. Hệ thống vẽ ảnh chữ ký vào ô "ĐẠI DIỆN BÊN B", lưu bản `STUDIO`.
5. Quản lý nội dung ký lại (`POST /api/contracts/:id/sign`), Bên A luôn mang ảnh chữ ký AI Cinema; hệ thống lưu bản `ADMIN` và `FINAL`, bàn giao dự án (`IN_PRODUCTION`, BR-51). Chỉ đề xuất lại (`POST /api/contracts/:id/counter`) sau khi Hãng phim đã đề xuất (BR-66); mỗi lần mở vòng mới.

Ảnh chữ ký mỗi vòng lưu riêng tư ở bảng `contract_signatures`; các bản PDF đã ký ở `contract_documents`. Mọi bản ký có cùng số trang và bố cục với bản chưa ký.
