# Carson CLI

## 1. Hiện trạng

- App có một cửa sổ `main` (Tauri 2 + TypeScript thuần, không framework) để xem ticket, Activity và bookmark. Chưa có terminal, quản lý project hay đọc git.
- `render()` trong `src/App.ts` dựng lại toàn bộ DOM mỗi lần state đổi. Terminal đặt trong màn này sẽ bị gỡ ra liên tục.
- App mở từ Finder nên không có sẵn `PATH` và `LANG` của shell. Hiện chỉ xử lý riêng cho `npx`.
- SQLite đang ở `user_version` 4. Đóng cửa sổ chỉ ẩn đi, app thoát bằng Quit.
- Máy đã có `claude`, `codex`, `gemini`, `opencode` và `git`.

## 2. Kết quả cuối cùng

Carson CLI là **cửa sổ riêng, giao diện tối** trong cùng app Work Noti, mở từ sidebar hoặc menu bar.

```text
┌───────────────┬──────────────────────────────┬──────────────┐
│ Spaces     ＋ │ zsh ×  │ Claude ×  │ ＋      │ Changes   3  │
│ ■ work-noti   ├──────────────────────────────┤ M src/App.ts │
│ ▾ GitHub      │ Claude Code  ~/…/work-noti   │ A plans/…    │
│   ■ project-a │                              │ ? notes.md   │
│   ■ project-b │ (terminal)                   ├──────────────┤
│               │                              │ diff của file│
└───────────────┴──────────────────────────────┴──────────────┘
```

**Trái: Spaces**
- `＋` có hai lựa chọn: *Add project* (một thư mục) và *Open folder of projects* (thư mục cha).
- Thư mục cha hiện thành nhóm, tự liệt kê các repo git nằm ngay bên trong (một cấp).
- Mỗi dòng có tên và nhánh git hiện tại. Đổi tên hoặc gỡ Space chỉ tác động lên danh sách, không động vào file trên ổ đĩa.

**Giữa: terminal**
- Mỗi Space có các tab riêng. `＋` mở menu: Terminal, Claude Code, Codex, Gemini, OpenCode. Chỉ hiện công cụ đã cài trên máy.
- Màu 24-bit, theme tối, font JetBrains Mono đóng gói kèm app (đủ dấu tiếng Việt).
- Gõ tiếng Việt bằng bộ gõ của macOS và bộ gõ ngoài (EVKey, OpenKey).
- Bôi đen rồi `Cmd+C` để copy, `Cmd+V` để dán.
- Dán ảnh: lưu ảnh vào thư mục tạm của app rồi chèn đường dẫn vào dòng lệnh, để Claude hoặc Codex đọc file đó.
- Nhảy con trỏ: `Option+Click` tới vị trí, `Option+←/→` theo từ, `Cmd+←/→` về đầu hoặc cuối dòng.
- Ẩn cửa sổ thì phiên vẫn chạy. Đóng tab đang chạy lệnh thì hỏi lại. Quit thì dừng hết tiến trình con.

**Phải: Changes**
- Danh sách file chưa commit (staged, unstaged, untracked) của Space đang chọn. Bấm vào file để xem diff có màu.
- Tự làm mới khi cửa sổ được focus và mỗi 3 giây khi panel đang mở. Panel này **chỉ đọc**, không stage, commit hay discard.

**Quyết định kỹ thuật**
- Terminal dùng `@xterm/xterm` ở frontend và `portable-pty` ở Rust. Chọn thư mục bằng `tauri-plugin-dialog`.
- Các lệnh mở terminal chỉ nhận từ cửa sổ `cli`. Cửa sổ `main` hiển thị nội dung từ Jira/wiki nên không được phép chạy shell.
- Frontend chỉ gửi loại công cụ (`shell`, `claude`…) và id của Space. Rust tự quyết định lệnh và đường dẫn.
- Không lưu nội dung terminal xuống ổ đĩa.

## 3. Các file thay đổi

**Rust: file mới**
- `src-tauri/migrations/005_spaces.sql`: bảng Space gồm tên, đường dẫn, loại (project hoặc folder).
- `src-tauri/src/spaces.rs`: thêm, đổi tên, gỡ Space và quét repo con.
- `src-tauri/src/terminal.rs`: mở, ghi, đổi kích thước, đóng phiên PTY.
- `src-tauri/src/tools.rs`: tìm công cụ đã cài và lệnh mở từng công cụ.
- `src-tauri/src/git_changes.rs`: đọc nhánh, danh sách thay đổi và diff.
- `src-tauri/src/files.rs`: đọc thư mục, đọc và lưu file trong project.
- `src-tauri/src/git_branches.rs`, `git_host.rs`: thao tác nhánh; tài khoản và merge request.
- `src-tauri/migrations/006_tokens.sql`, `007_pins.sql`: token kết nối và project được pin.
- `src-tauri/src/commands/cli.rs`: các Tauri command cho cửa sổ `cli`, gồm cả lưu ảnh dán.
- `src-tauri/capabilities/cli.json`: quyền riêng cho cửa sổ `cli`.
- `src-tauri/tests/spaces_test.rs`, `terminal_test.rs`, `tools_test.rs`, `git_changes_test.rs`, `cli_window_test.rs`: test cho các module trên và quyền của cửa sổ.

**Rust: file sửa**
- `src-tauri/Cargo.toml`: thêm `portable-pty` và `tauri-plugin-dialog`.
- `src-tauri/src/repository.rs`: chạy migration 5.
- `src-tauri/src/commands/mod.rs`: khai báo module `cli`.
- `src-tauri/src/lib.rs`: đăng ký command, tạo cửa sổ `cli`, thêm mục menu bar, dừng PTY khi thoát.

**Frontend: file mới**
- `cli.html`: trang của cửa sổ `cli`.
- `src/cli/main.ts`, `api.ts`, `app.ts`: khởi động, gọi Rust, quản lý state.
- `src/cli/spaces.ts`, `tabs.ts`, `terminal.ts`, `changes.ts`: bốn phần giao diện; `menu.ts`: menu thả xuống dùng chung.
- `src/cli/cli.css`: giao diện tối và bảng màu terminal.
- `src/__tests__/cli.test.ts`, `cliSpaces.test.ts`, `cliTabs.test.ts`, `cliChanges.test.ts`: test nhập liệu, dán ảnh, Spaces, tab, Changes.

- `src/cli/input.ts`, `activity.ts`, `agents.ts`, `resize.ts`: phím tắt, nhận biết agent đang chạy, tab Agents, kéo giãn.
- `src/cli/panel.ts`, `files.ts`, `editor.ts`, `git.ts`, `commit.ts`: các tab bên phải và trình sửa file.

**Frontend: file sửa**
- `package.json`: thêm xterm, addon fit/webgl/unicode11 và font JetBrains Mono.
- `vite.config.ts`: build thêm trang `cli.html`.
- `src/components/Sidebar.ts`, `src/context.ts`, `src/App.ts`, `src/api.ts`, `src/__tests__/helpers.ts`: thêm nút mở Carson CLI.
- `README.md`: hướng dẫn sử dụng.

## 4. Checklist

- [x] **Chặng 1: terminal chạy được** (làm trước vì rủi ro cao nhất)
  - [x] Tạo cửa sổ `cli`, nút mở từ sidebar và menu bar
  - [x] Nối PTY với xterm: nhập, xuất, đổi kích thước, màu, `PATH` và `LANG` đúng khi mở từ Finder
  - [x] Thử gõ tiếng Việt trong zsh và Claude Code. Nếu lỗi thì dừng lại báo trước khi làm tiếp
    - Đã đạt với phím giả lập kiểu OpenKey và chữ đang soạn. Bạn đã gõ thử và xác nhận ổn
  - [x] Copy, dán chữ, dán ảnh, nhảy con trỏ
  - [x] Chặn lệnh terminal gọi từ cửa sổ `main`, có test
- [x] **Chặng 2: Spaces**
  - [x] Migration, thêm project, mở folder chứa nhiều project
  - [x] Danh sách bên trái, nhánh git, đổi tên, gỡ
  - [x] Mở lại app vẫn còn danh sách
- [x] **Chặng 3: tab và menu mở công cụ**
  - [x] Tab theo từng Space, menu `＋` chỉ hiện công cụ đã cài
  - [x] Hỏi lại khi đóng tab đang chạy, dừng hết tiến trình khi Quit
- [x] **Chặng 4: Changes**
  - [x] Danh sách file và diff có màu, kể cả file mới, file xóa, file đổi tên và tên file tiếng Việt
  - [x] Tự làm mới; trạng thái riêng cho thư mục không phải git và repo không có thay đổi
- [ ] **Hoàn tất**
  - [ ] `npm run verify` qua, build app và thử thật khi mở từ Finder
  - [x] Cập nhật README

- [x] **Bổ sung sau khi dùng thử**
  - [x] Ô tìm project, pin project lên đầu (migration 7)
  - [x] Tab Agents: các agent đang mở ở mọi project, chia Working và Idle
  - [x] Kéo giãn Spaces và Changes
  - [x] Chuột phải vào project để mở công cụ, chặn menu Reload

- [x] **Bổ sung lần hai**
  - [x] `Cmd+W` đóng tab thay vì ẩn cửa sổ
  - [x] Bấm đúp file để mở tab xem và sửa code, không ghi đè thay đổi của agent
  - [x] Tab Files: cây thư mục đầy đủ
  - [x] Commit các file được chọn trong tab Git
  - [x] Tab Git: nhánh, merge request, fetch, pull, push, merge; tài khoản lấy từ glab hoặc GitHub Desktop

- [x] **Tìm kiếm và đi theo code (giống IntelliJ)**
  - [x] `Cmd+Click` tới khai báo, `Cmd+Option+Click` tới implementation, `Option+F7` xem nơi dùng
  - [x] `Cmd+Shift+F` tìm trong mọi file, `Shift` hai lần tìm class, file, method
  - [x] `Shift` hai lần tìm theo path API của Spring: `/{orderId}/cancel`, `/{}/cancel`, `POST /orders`, hoặc dán cả URL
  - [x] File mới: `src-tauri/src/code_search.rs`, `endpoints.rs`, `src/cli/finder.ts`, `search.ts`, `navigation.ts`, `match.ts`

- [x] **Đưa code cho agent và đóng nhanh tab code**
  - [x] Chuột phải vào đoạn code đang chọn: chuyển sang tab agent đang mở và chèn `đường/dẫn/file:từ-đến`
  - [x] Chuột phải vào tab: đóng tất cả tab code, hoặc trừ tab đó; không đụng tab terminal và agent

## 5. Ý tưởng thêm (có trong ảnh, chưa làm nếu bạn không yêu cầu)

- Vòng xoay trạng thái trên tab.
- Tạo, đổi tên, xoá file trong tab Files.
- Mục **This computer**; đi tới class trong thư viện và JDK; quay lại vị trí trước (`Cmd+[`).
- Khôi phục tab sau khi mở lại app.
