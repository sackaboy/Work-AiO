# Xóa chat, kéo thả tab và sắp xếp Pinned

## 1. Hiện trạng

- **AI Chat History** (`src/cli/history.ts`): bấm chuột phải vào chat không có gì. Bản import là file riêng nhưng không có dấu hiệu nào phân biệt với chat thường, nên app không biết chat nào là import nhầm.
- **Tab** (`src/cli/tabs.ts`): thứ tự cố định theo lúc mở. Thanh tab được vẽ lại mỗi khi agent đổi tiêu đề, nên việc kéo có thể bị ngắt giữa chừng nếu không xử lý.
- **Pinned** (`src/cli/spaces.ts`, bảng `pinned_projects`): chỉ lưu có pin hay không, chưa lưu thứ tự.
- Tauri mặc định chặn kéo thả kiểu HTML5 trên macOS, nên phải dùng pointer event như `src/cli/resize.ts`.

## 2. Kết quả cuối cùng

**Xóa chat**
- Chuột phải vào một chat Claude → **Delete chat…** → popup xác nhận → chuyển vào Thùng rác, lấy lại được.
- Áp dụng cho mọi chat Claude trong danh sách, vì không phân biệt được bản import với chat thường. Xóa bản import không ảnh hưởng chat gốc ở project kia.
- Chat đang mở trong một tab thì không xóa, app báo đóng tab trước.
- Chat Codex không có mục này: Codex giữ danh sách trong cơ sở dữ liệu riêng và app cũng không import chat Codex.

**Kéo tab**
- Giữ và kéo tab sang trái/phải. Tab đi theo chuột, các tab khác trượt sang nhường chỗ, thả ra thì trượt vào vị trí.
- Bấm thường vẫn chọn tab, nút `×` và menu chuột phải vẫn như cũ. `Esc` khi đang kéo thì trả về chỗ cũ.
- Tiêu đề đổi trong lúc kéo không làm mất thao tác. Terminal không bị vẽ lại.
- Thứ tự giữ đến khi thoát app, vì hiện tại app chưa khôi phục tab.

**Sắp xếp Pinned**
- Nút `⚙` cạnh tiêu đề **Pinned** bật chế độ sắp xếp: mỗi dòng hiện tay cầm để kéo lên/xuống, cùng hiệu ứng trượt. Bấm `⚙` lần nữa hoặc `Esc` để xong.
- Thứ tự được lưu ngay và còn sau khi mở lại app. Project pin mới nằm cuối.
- Khi đang tìm kiếm thì ẩn nút `⚙`, vì danh sách lúc đó không đủ.
- Project đầu tiên trong Pinned vẫn là project được chọn khi mở app.

## 3. Các file thay đổi

- `src/cli/reorder.ts` (mới): kéo thả có hiệu ứng trượt, dùng chung cho tab (ngang) và Pinned (dọc).
- `src/cli/tabs.ts`, `src/cli/spaces.ts`: gắn kéo thả; thêm nút `⚙` và tay cầm.
- `src/cli/history.ts`: gọi menu khi bấm chuột phải.
- `src/cli/app.ts`: đổi thứ tự tab, hoãn vẽ lại khi đang kéo, menu và popup xóa chat, chế độ sắp xếp.
- `src/cli/api.ts`: thêm `deleteChat`, `reorderPins` và vị trí pin của project.
- `src/cli/cli.css`: hiệu ứng trượt, tab đang kéo, tay cầm.
- `src-tauri/migrations/008_pin_order.sql` (mới), `src-tauri/src/repository.rs`: thêm cột vị trí, giữ thứ tự đang hiển thị.
- `src-tauri/src/spaces.rs`: đọc và lưu thứ tự pin.
- `src-tauri/src/chats.rs`: tìm chat theo id trong project, đưa file và thư mục đi kèm vào Thùng rác.
- `src-tauri/src/files.rs`: tách phần đưa vào Thùng rác để dùng lại.
- `src-tauri/src/commands/cli.rs`, `src-tauri/src/lib.rs`: thêm hai lệnh, chỉ cửa sổ `cli` được gọi.
- Test: `chats_test.rs`, `spaces_test.rs`, `cli_window_test.rs`, `cliHistory.test.ts`, `cliTabs.test.ts`, `cliSpaces.test.ts`.
- `README.md`: mô tả tính năng.

## 4. Checklist

- [x] Xóa chat
  - [x] Test: đúng file bị xóa, chat gốc còn nguyên, id sai, chat ngoài project, chat đang mở
  - [x] Viết phần Rust, menu và popup
- [x] Kéo tab
  - [x] Test: đổi thứ tự, bấm thường không thành kéo, `Esc`, tiêu đề đổi khi đang kéo
  - [x] Viết `reorder.ts`, gắn vào `tabs.ts`
- [x] Sắp xếp Pinned
  - [x] Test: migration giữ thứ tự cũ, lưu và đọc lại, pin mới nằm cuối, project trong thư mục
  - [x] Viết migration, lệnh và giao diện
- [ ] Hoàn tất
  - [x] Cập nhật `README.md`
  - [x] Chạy `npm run verify`
  - [x] Kéo thử trong WKWebView với backend giả
  - [ ] Dùng thử trên app đã build

## 5. Ý tưởng thêm (không làm nếu chưa yêu cầu)

- Đánh dấu bản import trong danh sách.
- Chọn và xóa nhiều chat một lúc.
- Xóa hoặc lưu trữ chat Codex.
- Kéo tab bằng bàn phím; khôi phục tab sau khi mở lại app.
