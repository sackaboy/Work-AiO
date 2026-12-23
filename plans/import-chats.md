# Import chat vào AI Chat History

## 1. Hiện trạng

- AI Chat History chỉ hiện chat chạy trong project đang chọn. Chat của project khác không hiện và không mở tiếp ở đây được.
- `src-tauri/src/chats.rs` chỉ đọc, chưa ghi gì vào thư mục của Claude.
- Đã thử với Claude thật: chép file chat sang project khác, đổi id và thư mục, thì mở tiếp được và vẫn thấy nội dung cũ.
- Codex giữ danh sách chat trong cơ sở dữ liệu riêng, nên không thể chỉ chép file. Cách chính thức là `codex fork`, nhưng lệnh này mở luôn một phiên cho từng chat.

## 2. Kết quả cuối cùng

- Nút **Import chats…** nằm cạnh tiêu đề AI Chat History, ở cả tab và màn hình trống.
- Bấm nút thì mở hộp thoại liệt kê chat Claude của **các project khác trên máy này**, mới nhất ở trên. Mỗi dòng có ô chọn, tiêu đề, thư mục gốc và thời gian.
- Có ô tìm theo tiêu đề hoặc thư mục. Tìm kiếm không làm mất các chat đã chọn.
- Nút xác nhận ghi số chat đã chọn, ví dụ **Import 3 chats**. Chưa chọn gì thì nút bị khóa.
- Import xong thì danh sách tự cập nhật. Chat nào lỗi thì báo tên chat đó, các chat còn lại vẫn được import.
- Bản import là bản sao độc lập: giữ tiêu đề và thời gian cũ, chat gốc không đổi.
- Import lại cùng một chat thì tạo thêm một bản sao mới.

**An toàn**
- Giao diện chỉ gửi id. Rust tự tìm file gốc và thư mục đích.
- Id mới được tạo ngẫu nhiên, không ghi đè file nào có sẵn. Ghi vào file tạm trước, xong mới đổi tên, nên lỗi giữa chừng không để lại chat hỏng.

**Giới hạn**
- Đường dẫn file nhắc tới trong nội dung chat cũ vẫn trỏ về project gốc.
- Kết quả quá dài mà Claude lưu ở file riêng không được chép theo; Claude vẫn đọc được khi chat gốc còn trên máy.

## 3. Các file thay đổi

- `src-tauri/src/chats.rs`: liệt kê chat Claude của project khác, chép một chat sang project đang chọn.
- `src-tauri/src/commands/cli.rs`, `src-tauri/src/lib.rs`: thêm hai lệnh `list_other_chats` và `import_chats`, chỉ cửa sổ `cli` được gọi.
- `src/cli/api.ts`: thêm hai hàm tương ứng.
- `src/cli/importChats.ts` (mới): hộp thoại tìm và chọn chat.
- `src/cli/history.ts`, `src/cli/app.ts`: nút import, cập nhật danh sách sau khi xong.
- `src/cli/cli.css`: kiểu cho nút và hộp thoại.
- `src-tauri/tests/chats_test.rs`, `src-tauri/tests/cli_window_test.rs`, `src/__tests__/cliHistory.test.ts`: test.
- `README.md`: mô tả tính năng.

## 4. Checklist

- [x] Import ở Rust
  - [x] Test: đổi id và thư mục, giữ tiêu đề và thời gian, chat gốc không đổi, id sai, lỗi giữa chừng
  - [x] Viết phần liệt kê, chép và đăng ký lệnh
- [x] Giao diện
  - [x] Test: tìm, chọn một hoặc nhiều, nút bị khóa, báo lỗi, cập nhật danh sách
  - [x] Viết `importChats.ts`, sửa `api.ts`, `history.ts`, `app.ts`, `cli.css`
- [x] Hoàn tất
  - [x] Cập nhật `README.md`
  - [x] Chạy đủ các bước của `npm run verify`
  - [x] Mở thử một chat đã import bằng Claude thật

## 5. Ý tưởng thêm (không làm nếu chưa yêu cầu)

- Import từ file `.jsonl` chép từ máy khác.
- Import chat Codex bằng `codex fork`.
- Xuất chat ra file để mang sang máy khác.
