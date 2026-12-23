# AI Chat History

## 1. Hiện trạng

- Khi project chưa mở tab nào, Carson CLI chỉ hiện các nút mở Terminal/Claude Code/Codex. Muốn mở lại chat cũ phải tự gõ `claude --resume` hoặc `codex resume`.
- `Tool::command` (`src-tauri/src/tools.rs`) chỉ mở được phiên mới.
- Dữ liệu chat đã có sẵn trên máy:
  - Claude: `~/.claude/projects/<thư mục>/<id>.jsonl`. Thư mục chạy nằm ở đầu file, tiêu đề nằm trong 64 KB cuối, nên không cần đọc cả file (tổng hơn 500 MB).
  - Codex: bảng `threads` trong `~/.codex/state_5.sqlite` (id, thư mục, tiêu đề, thời gian, đã lưu trữ hay chưa).

## 2. Kết quả cuối cùng

- Danh sách gồm chat Claude và Codex của **project đang chọn**, kể cả chat chạy trong thư mục con. Mới nhất ở trên. Mỗi dòng có biểu tượng, tiêu đề và thời gian.
- Hiện ở hai nơi:
  - Project chưa mở tab nào: ngay dưới các nút hiện có.
  - Tab **AI Chat History**: mở từ nút `＋`. Mỗi project chỉ có một tab này, mở lại thì chuyển tới tab cũ.
- Bấm vào một dòng thì chat được mở tiếp trong tab mới, đúng thư mục cũ. Chat đã mở từ danh sách rồi thì chuyển tới tab đó, không chạy hai lần.
- Claude mở lại với `--dangerously-skip-permissions`, giống mục "Claude Code" hiện tại.
- Tiêu đề Claude lấy theo thứ tự: tên tự đặt, tên AI đặt, tin nhắn đầu tiên.
- Không hiện: chat của subagent, chat chạy tự động qua SDK, chat Codex đã lưu trữ, chat có thư mục không còn tồn tại.

**An toàn**
- Chỉ đọc dữ liệu của Claude/Codex, không sửa hay xóa.
- Id phải đúng dạng UUID mới được đưa vào lệnh. Thư mục chạy do Rust tự tìm lại theo id và phải nằm trong project, không nhận từ giao diện.
- Thiếu dữ liệu hoặc Codex đổi cấu trúc thì vẫn hiện phần đọc được, kèm thông báo lỗi của phần còn lại.

## 3. Các file thay đổi

- `src-tauri/src/chats.rs` (mới): đọc danh sách chat Claude và Codex theo thư mục, tìm một chat theo id.
- `src-tauri/src/tools.rs`: thêm lệnh mở tiếp chat cho Claude và Codex.
- `src-tauri/src/commands/cli.rs`, `src-tauri/src/lib.rs`: thêm lệnh `list_chats`; `open_terminal` nhận thêm id chat (không bắt buộc).
- `src/cli/api.ts`: thêm `listChats` và id chat khi mở terminal.
- `src/cli/history.ts` (mới): danh sách dùng chung cho màn hình trống và tab.
- `src/cli/tabs.ts`: thêm loại tab "AI Chat History".
- `src/cli/terminal.ts`, `src/cli/app.ts`: mở tiếp chat, thêm mục trong menu `＋`, hiện danh sách khi chưa có tab. Tab này không tính là agent đang chạy.
- `src/cli/cli.css`: kiểu cho danh sách.
- `src-tauri/tests/chats_test.rs`, `src/__tests__/cliHistory.test.ts` (mới), `src-tauri/tests/tools_test.rs`: test.
- `README.md`: mô tả danh sách chat và Shift+Enter.

## 4. Checklist

- [x] Shift+Enter xuống hàng
  - [x] Thêm `newLineKey` và test
  - [x] Thử chuỗi phím với Claude và Codex thật
- [x] Đọc lịch sử ở Rust
  - [x] Test: tiêu đề, thứ tự, thư mục con, chat bị ẩn, thiếu dữ liệu, id sai
  - [x] Viết `chats.rs`, lệnh mở tiếp, đăng ký lệnh
- [x] Giao diện
  - [x] Test: màn hình trống, tab, mở tiếp, không mở trùng, lỗi
  - [x] Viết `history.ts`, sửa `api.ts`, `tabs.ts`, `terminal.ts`, `app.ts`, `cli.css`
- [ ] Hoàn tất
  - [x] Cập nhật `README.md`
  - [x] Chạy đủ các bước của `npm run verify`
  - [ ] Thử trên app thật

## 5. Ý tưởng thêm (không làm nếu chưa yêu cầu)

- Lịch sử của Gemini và OpenCode.
- Xem chat của mọi project trong một danh sách.
- Ô tìm kiếm theo tiêu đề.
- Đổi tên, xóa chat.
