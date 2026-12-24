# Agents: khôi phục sau khi app tắt đột ngột, giảm lãng phí, chấm xanh cho project đang mở tab

## 1. Hiện trạng

**Khôi phục**
- Danh sách agent chỉ nằm trong bộ nhớ của cửa sổ (`src/cli/app.ts`), app tắt là mất.
- App chết thì agent chết theo (đã thử: kill tiến trình giữ terminal, Claude Code và Codex đều dừng). Vì vậy không thể gắn lại tiến trình cũ, chỉ có thể nối tiếp chat.
- App chưa biết agent mới mở đang ở chat nào. Id này lấy được từ:
  - Claude Code: `~/.claude/sessions/<pid>.json`, đã thử và đúng cả sau `/clear`.
  - Codex: giữ file `rollout-…-<id>.jsonl` mở từ lúc có tin nhắn đầu tiên.
- `Claude Code (asks first)` chưa nối tiếp chat được.

**Lãng phí tìm thấy**

| Chỗ | Đo được |
| --- | --- |
| Mọi terminal đều giữ WebGL, kể cả khi ẩn | WebKit chỉ cho 16. Với 20 terminal, 4 cái mất tăng tốc, có thể là cái đang xem. Tổng bộ nhớ khoảng 861 MB |
| Tab AI Chat History đọc lại mọi chat mỗi 3 giây khi đang xem | Khoảng 18 MB mỗi lần, 268 file |
| Agent đổi Working/Idle thì cả danh sách Spaces bị vẽ lại | Không cần: Spaces chỉ hiện số lượng agent |
| Mở tiếp một chat Claude phải đọc mọi chat để tìm một chat | Cùng khoảng 18 MB |

Đã xem và thấy ổn: hàng đợi output của terminal, việc hoãn resize, các panel bên phải khi vẽ lại.

## 2. Kết quả cuối cùng

**Khôi phục**
- Mở lại app: tab của các agent quay về đúng project, và tab **Agents** có thêm nhóm **Interrupted**.
- Không agent nào tự chạy. Bấm vào thì agent mới khởi động và nối tiếp đúng chat, với đúng chế độ quyền cũ. Việc đang làm dở không tự chạy tiếp, cần nhắn để agent làm tiếp.
- Bấm `×` để bỏ, chat vẫn còn trong AI Chat History.
- Gemini, OpenCode và agent chưa có tin nhắn nào: tab vẫn quay về, nhưng bấm vào là phiên mới.
- Thoát bằng Quit cũng khôi phục như vậy, vì khởi động lại máy cũng đi qua đường này. Agent đã tự kết thúc hoặc đã đóng tab thì không quay lại.
- Trạng thái được lưu mỗi 5 giây khi có thay đổi. Agent đang nghỉ thì không tốn gì.

**Hiệu năng**
- Chỉ terminal đang xem giữ WebGL. Với 20 terminal: cái đang xem luôn được tăng tốc, tổng bộ nhớ còn khoảng 405 MB (đo trên code thật). Đổi lại, lần chuyển tab chậm nhất là 48 ms (trước là 14–31 ms).
- Danh sách chat chỉ đọc lại khi mở tab hoặc khi quay lại cửa sổ.
- Spaces không vẽ lại khi agent chỉ đổi Working/Idle.
- Mở tiếp một chat Claude chỉ đọc nội dung của chat đó.

**Chấm xanh**
- Project có ít nhất 1 tab bất kỳ (terminal, agent, file, DB…) hiện chấm xanh ở cuối dòng, sau tên branch. Tab Interrupted cũng tính, vì tab đang mở.
- Tab DB đã ghim cho mọi project thì không tính.
- Khi rê chuột, chấm nhường chỗ cho nút 📌 và ⋯.

## 3. Các file thay đổi

- `src-tauri/src/chats.rs`: tìm một chat Claude mà không đọc mọi chat; tìm chat mà một agent đang chạy dùng.
- `src-tauri/src/tools.rs`: `Claude Code (asks first)` nối tiếp được chat, vẫn hỏi quyền.
- `src-tauri/src/terminal.rs`: cho biết nhóm tiến trình của một terminal.
- `src-tauri/src/commands/cli.rs`, `src-tauri/src/lib.rs`: lệnh mới `terminal_chat`, chỉ dành cho cửa sổ Carson CLI.
- `src/cli/api.ts`, `src/cli/terminal.ts`: gọi lệnh đó; bật/tắt WebGL theo việc terminal có đang hiện hay không.
- `src/cli/app.ts`: lưu và khôi phục agent, bớt vẽ lại, bớt đọc lại, truyền danh sách project có tab.
- `src/cli/agents.ts`: nhóm Interrupted.
- `src/cli/spaces.ts`, `src/cli/cli.css`: chấm xanh.
- `src-tauri/tests/{chats,tools,cli_window}_test.rs`, `src/__tests__/cliAgents.test.ts`, test của Spaces: test mới.
- `README.md`: mô tả phần khôi phục và chấm xanh.

## 4. Checklist

- [x] Backend
  - [x] Test trước: tìm chat của Claude và Codex đang chạy, chat ngoài project bị từ chối, nối tiếp ở chế độ hỏi quyền
  - [x] `chats.rs`, `tools.rs`, `terminal.rs`, lệnh `terminal_chat`
- [x] Khôi phục
  - [x] Test trước: tab quay về, không tự chạy, bấm mới chạy, space đã xóa thì bỏ qua, chưa tải xong Spaces thì không ghi đè dữ liệu đã lưu
  - [x] Lưu, khôi phục, nhóm Interrupted
- [x] Hiệu năng
  - [x] WebGL chỉ cho terminal đang xem, đo lại trên WKWebView
  - [x] Bớt vẽ lại Spaces, bớt đọc lại danh sách chat
- [x] Chấm xanh
  - [x] Test, giao diện, chụp màn hình kiểm tra
- [x] Hoàn tất
  - [x] Cập nhật README, chạy `npm run verify`
  - [x] Thử thật: mở agent, `kill -9` app, mở lại, nối tiếp chat

## 5. Ý tưởng thêm (không làm nếu chưa yêu cầu)

- Giữ agent chạy tiếp cả khi app chết, bằng một tiến trình nền riêng như tmux. Thay đổi lớn.
- Khôi phục cả terminal thường và file đang mở.
- Chấm xanh trên folder đang thu gọn.
- Nối tiếp chat của Gemini và OpenCode.
