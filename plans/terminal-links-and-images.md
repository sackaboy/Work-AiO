# Terminal: xem ảnh local và Cmd+click vào path, class

## 1. Hiện trạng

- Terminal (`src/cli/terminal.ts`) chỉ vẽ chữ. Path ảnh mà Claude in ra không xem được, phải tự mở bằng Finder.
- Path và tên class trong terminal không bấm được. Editor thì đã có Cmd+click (`src/cli/navigation.ts`).
- Backend chỉ đọc file text trong project (`src-tauri/src/files.rs`), trong khi ảnh thường nằm ở thư mục tạm.
- Claude Code tự ngắt dòng path dài, nên một path có thể nằm trên nhiều dòng, dòng sau thụt vào.

## 2. Kết quả cuối cùng

**Ảnh**
- Ở tab của agent, ảnh local có path đang thấy trên màn hình hiện thành ảnh nhỏ ở góc phải trên của terminal (tối đa 5 ảnh dưới cùng). Cuộn qua thì ảnh đổi theo.
- Nhấp vào ảnh nhỏ thì ảnh to ra bằng cả cửa sổ; nhấp lần nữa hoặc bấm Escape thì nhỏ lại. `×` ẩn ảnh đang che chữ.
- Hỗ trợ PNG, JPEG, GIF, WebP, tối đa 30 MB.

**Cmd+click** (mọi terminal)
- Giữ Cmd và rê chuột: path hoặc class tìm thấy thì gạch chân.
- Path trong project: mở tab, tới đúng dòng nếu có `:12`, `:12:5`, `#L12`. Hiểu path tuyệt đối, `~/`, path tương đối, tên file ngắn (`Shop.java:42`) và path bị ngắt dòng.
- Tên class, interface, enum…: mở tab tại dòng khai báo. Nhiều nơi trùng tên thì hiện danh sách để chọn.
- Path ảnh: hiện ảnh to.

**Ngoài phạm vi**: file text ngoài project không mở được, vì editor chỉ mở file của project.

## 3. Các file thay đổi

- `src-tauri/src/files.rs`: tìm nhiều path một lượt; đọc file ảnh.
- `src-tauri/src/terminal.rs`: cho dùng chung hàm nhận dạng ảnh.
- `src-tauri/src/commands/cli.rs`, `src-tauri/src/lib.rs`: hai command mới, chỉ cửa sổ CLI được gọi.
- `src/cli/api.ts`: hai hàm tương ứng.
- `src/cli/links.ts` (mới): tách từ trên màn hình, ghép path bị ngắt dòng, tìm nơi nó trỏ tới, gạch chân và Cmd+click.
- `src/cli/images.ts` (mới): ảnh nhỏ, ảnh to.
- `src/cli/terminal.ts`: gắn hai phần trên vào terminal.
- `src/cli/app.ts`: mở tab từ nơi đã bấm.
- `src/cli/cli.css`, `README.md`: kiểu dáng và hướng dẫn.
- Test: `cliLinks.test.ts`, `cliImages.test.ts` (mới), `cliTerminal.test.ts`, `files_test.rs`, `cli_window_test.rs`.

## 4. Checklist

- [x] Backend
  - [x] Test và code tìm path, đọc ảnh
  - [x] Đăng ký command, kiểm tra chỉ cửa sổ CLI được dùng
- [x] Cmd+click
  - [x] Test và code tách từ, ghép dòng, tìm file và class
  - [x] Gắn vào terminal, mở tab đúng dòng
- [x] Ảnh
  - [x] Test và code ảnh nhỏ, ảnh to, ẩn ảnh
- [x] Kiểm tra
  - [x] Chạy với xterm thật trong trình duyệt
  - [x] `npm run build`, toàn bộ test

## 5. Ý tưởng thêm (không làm nếu chưa được yêu cầu)

- Cmd+click vào tên hàm, method.
- Mở file text ngoài project ở chế độ chỉ đọc.
- Mở ảnh thành tab khi bấm trong panel Files.
