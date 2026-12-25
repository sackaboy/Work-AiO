# Settings: nhiều menu, và Marketplace cho plugin

## 1. Hiện trạng

- Settings của Carson CLI (`src/cli/plugins/settings.ts`) là một hộp thoại một cột: danh sách plugin, ô nhập địa chỉ GitHub, rồi theme, icon và *check khi lưu* nằm chung bên dưới.
- Muốn cài plugin thì phải biết trước địa chỉ repo; app không gợi ý gì.

## 2. Kết quả cuối cùng

Hộp thoại có menu bên trái, nội dung bên phải:

| Menu | Nội dung |
| --- | --- |
| **Plugins** (mặc định) | Hai tab: **Installed** và **Marketplace** |
| **Appearance** | Theme và icon của file |
| **Checks** | Bật/tắt kiểm tra file khi lưu, cho project đang mở |

- **Installed**: như danh sách cũ, có bật/tắt, *Update…*, *Remove…*.
- **Marketplace**: gợi ý sẵn 4 plugin (themes, Java, Maven, Go), mỗi dòng có nút *Get…*, hoặc chữ *Installed* nếu đã cài. Bên dưới vẫn có ô nhập địa chỉ GitHub khác.
- *Get…* đi đúng đường cũ: tải về, hiện phiên bản và các lệnh, bấm **Install** mới cài.
- Appearance và Checks chưa có gì để chọn thì nói rõ là cần plugin nào, không để trang trống.

Danh sách gợi ý nằm cố định trong app, không tải từ mạng.

## 3. Các file thay đổi

- `src/cli/plugins/suggested.ts` (mới): danh sách plugin gợi ý.
- `src/cli/plugins/settings.ts`: menu, hai tab, danh sách gợi ý.
- `src/cli/cli.css`: bố cục hai cột của hộp thoại.
- `src/__tests__/cliInstalledPlugins.test.ts`: test cho menu, tab và Marketplace.
- `README.md`: mô tả Settings mới.

Không đổi gì ở Rust.

## 4. Checklist

- [x] Giao diện
  - [x] Test: chuyển menu, chuyển tab, cài từ gợi ý, trang chưa có gì để chọn
  - [x] Viết `suggested.ts`, sửa `settings.ts`, thêm CSS
- [x] Hoàn tất
  - [x] Cập nhật `README.md`
  - [x] Chạy build và test, xem giao diện thật trong trình duyệt

## 5. Ý tưởng thêm (không làm nếu chưa yêu cầu)

- Tải danh sách gợi ý từ một file trên GitHub, để thêm plugin mà không phải ra bản app mới.
- Tìm plugin; báo khi có phiên bản mới.
