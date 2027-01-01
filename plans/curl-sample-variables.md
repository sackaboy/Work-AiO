# CarsonCurl: biến mẫu

## 1. Hiện trạng

- Bấm `▶` thì app tạo request từ code. Biến `{id}` trong URL, param và header để trống; body chỉ có giá trị ví dụ như `"string"`, `1`.
- Muốn gửi được thì lần nào cũng phải gõ lại cùng những giá trị đó (`userId`, `Authorization`…).

## 2. Kết quả cuối cùng

- Menu `＋` của panel Curl có thêm **Sample variables** (biến mẫu), mở một tab riêng. Giao diện app là tiếng Anh nên nhãn cũng là tiếng Anh.
- Trong tab: thêm, sửa, xoá biến (tên và giá trị), lưu bằng *Save* hoặc `Cmd+S`. Danh sách dùng chung cho mọi project, chỉ mở một tab.
- Request tạo bằng `▶` được điền sẵn theo tên:
  - Biến trong URL, param, header, cookie, form, và field của body JSON ở mọi cấp.
  - Tên so không phân biệt hoa thường, `_` và `-`: `userId`, `user_id`, `User-Id` là một. Vì vậy không lưu được hai biến trùng nhau theo cách so này.
  - Param và header được điền thì được tích để gửi.
  - Biến mẫu thắng giá trị mặc định và ví dụ trong code.
- Không điền khi:
  - Header đã có giá trị từ code hoặc config của project, kể cả ở môi trường khác.
  - `{server}`, là chỗ app chờ bạn chọn môi trường khi chỉ có production.
  - Giá trị không hợp kiểu của field trong body, ví dụ `abc` cho một số: giữ ví dụ cũ.
  - Biến để trống giá trị.
- Request đã lưu và request import không bị đổi.

## 3. File thay đổi

| File | Nội dung |
| --- | --- |
| `src-tauri/src/curl/samples.rs` (mới) | Kiểu dữ liệu, tìm theo tên, đọc và lưu trong `app_settings` |
| `src-tauri/src/curl/mod.rs`, `example.rs` | Điền biến mẫu khi tạo request |
| `src-tauri/src/commands/curl.rs`, `src-tauri/src/lib.rs` | Hai lệnh đọc và lưu |
| `src/cli/curl/samples.ts` (mới) | Tab biến mẫu |
| `src/cli/curl/api.ts`, `panel.ts`, `plugin.ts`, `src/cli/app.ts`, `cli.css` | Lệnh, mục menu, mở tab, câu hỏi khi đóng tab chưa lưu |
| `src-tauri/tests/curl_test.rs`, `cli_window_test.rs`, `src/__tests__/cliCurl.test.ts` | Test |
| `README.md` | Hướng dẫn |

## 4. Checklist

- [x] Backend
  - [x] Test: điền vào từng chỗ, các trường hợp không điền, lưu và báo trùng
  - [x] Lưu trữ và hai lệnh
  - [x] Điền khi tạo request
- [x] Giao diện
  - [x] Test: thêm, sửa, xoá, chỉ một tab, lỗi khi lưu
  - [x] Tab và mục menu
- [x] Hoàn tất
  - [x] README
  - [x] `npm run verify`

## 5. Ý tưởng thêm (chưa làm)

- Thêm header như `Authorization` vào mọi request, kể cả khi method không khai báo nó.
- Giá trị tự sinh (`uuid`, thời gian hiện tại).
- Biến mẫu riêng cho từng project hoặc môi trường.
- Điền cho request import từ OpenAPI.
