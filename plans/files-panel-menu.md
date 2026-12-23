# Files: theo file đang mở và menu chuột phải

## 1. Hiện trạng

- Panel Files (`src/cli/files.ts`) chỉ tô sáng dòng vừa bấm, không biết tab nào đang mở. Mở file từ Search hoặc Changes thì cây thư mục không đổi.
- Bấm chuột phải vào file/thư mục không có gì. Đã có sẵn `openMenu` và `openConfirmDialog` để dùng lại.
- Rust (`src-tauri/src/files.rs`) mới chỉ đọc thư mục, đọc và lưu file. `locate()` đi theo symlink, nên dùng thẳng để xóa sẽ xóa nhầm file đích của link.

## 2. Kết quả cuối cùng

**Theo file đang mở**
- Chuyển sang tab code nào thì Files tự mở các thư mục cha, tô sáng file đó và cuộn tới.
- Nút bật/tắt nằm trên tiêu đề Files, mặc định bật, nhớ lựa chọn sau khi mở lại app.
- Chỉ nhảy khi đổi tab, nên thư mục vừa tự tay đóng không bị mở lại.

**Menu chuột phải trên file/thư mục**

| Mục | Hành vi |
| --- | --- |
| Copy | Nhớ file/thư mục trong Carson CLI |
| Paste | Chép vào thư mục được bấm (bấm vào file thì chép cạnh file đó). Trùng tên thì thành `a copy.ts`, không ghi đè |
| Delete… | Popup xác nhận, sau đó đưa vào Thùng rác. Tab của file bị xóa được đóng; popup báo trước nếu có nội dung chưa lưu |
| Reload from Disk | Đọc lại cây và các tab đang mở của file/thư mục đó. Có nội dung chưa lưu thì hỏi trước khi bỏ |
| Reveal in Finder | Mở Finder và chọn đúng file/thư mục |
| Rename… | Đổi tên tại chỗ, không đè file khác. Tab đang mở đi theo tên mới, giữ nội dung chưa lưu |

**An toàn**
- Mọi thao tác chỉ trong project, không đụng `.git` và thư mục gốc của project.
- Gặp symlink thì xóa/chép chính link, không đụng file đích.
- Không chép thư mục vào trong chính nó.

## 3. Các file thay đổi

- `src-tauri/src/files.rs`: thêm chép, đổi tên, đưa vào Thùng rác và tìm vị trí mà không đi theo link ở phần cuối đường dẫn.
- `src-tauri/src/commands/cli.rs`, `src-tauri/src/lib.rs`: thêm và đăng ký bốn lệnh copy, rename, delete, reveal; chỉ cửa sổ `cli` được gọi.
- `src-tauri/Cargo.toml`: khai báo trực tiếp `objc2-foundation` (đã có trong `Cargo.lock`) để dùng Thùng rác của macOS.
- `src/cli/api.ts`: thêm bốn hàm tương ứng.
- `src/cli/files.ts`: nút bật/tắt, theo file đang mở, gọi menu khi bấm chuột phải.
- `src/cli/app.ts`: báo file của tab hiện tại cho Files, dựng menu, popup xác nhận, đóng/đọc lại tab liên quan.
- `src/cli/editor.ts`: cho phép đọc lại file và bỏ nội dung chưa lưu.
- `src/cli/cli.css`: kiểu cho nút bật/tắt.
- `src-tauri/tests/files_test.rs`, `src/__tests__/cliFiles.test.ts`, `src/__tests__/cliEditor.test.ts`: test mới.
- `README.md`: mô tả tính năng.

## 4. Checklist

- [x] Theo file đang mở
  - [x] Test: mở thư mục cha, tô sáng, cuộn, tắt/bật, nhớ lựa chọn
  - [x] Sửa `files.ts`, `app.ts`, `cli.css`
- [x] Thao tác file ở Rust
  - [x] Test: trùng tên, symlink, `.git`, ngoài project, chép vào chính nó
  - [x] Sửa `files.rs`, thêm lệnh và đăng ký
- [x] Menu chuột phải
  - [x] Test: từng mục, popup xác nhận, tab có nội dung chưa lưu
  - [x] Sửa `api.ts`, `files.ts`, `app.ts`, `editor.ts`
- [ ] Hoàn tất
  - [x] Cập nhật `README.md`
  - [x] Chạy đủ các bước của `npm run verify`
  - [ ] Thử trên app thật

## 5. Ý tưởng thêm (không làm nếu chưa yêu cầu)

- Copy/paste qua lại với Finder.
- Phím tắt `Cmd+C`, `Cmd+V`, `Cmd+Delete` trong cây thư mục.
- Tạo file/thư mục mới.
