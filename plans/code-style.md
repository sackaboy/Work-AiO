# Settings → Code Style: cấu hình format file như IntelliJ

## 1. Hiện trạng

- Editor tự nhận cỡ thụt lề (xem `editor-tab-indentation.md`), nhưng không có chỗ để chọn, và app không format được file.
- Tự viết bộ format thì chỉ hiểu một phần style, kết quả lệch với IntelliJ của team. IntelliJ trên máy có lệnh `idea format`: chạy không cần giao diện, khoảng 3 giây một file, hiểu mọi tùy chọn và `.editorconfig`.

## 2. Kết quả cuối cùng

**Settings → Code Style**
- Chọn style. Mặc định là **Google Style** (file IntelliJ chính thức của Google cho Java: thụt 2, nối dòng 4, tab 2).
- **Import…** một file *IntelliJ IDEA code style XML*, kể cả `.idea/codeStyles/Project.xml`. Mọi tùy chọn trong file đều có tác dụng khi format.
- Bảng theo ngôn ngữ: Indent, Continuation, Tab size, Use tabs. Sửa là có tác dụng ngay với file đang mở. Google Style có *Restore defaults*, style import có *Remove*.
- Ô chọn *khi gõ thì theo cỡ mà file hoặc project đang dùng* (mặc định bật, như IntelliJ).

**Reformat file** (`⌥⌘L`, menu của tab, menu của code đang chọn)
- Dùng IntelliJ IDEA trên máy với style đang chọn. Kết quả là một thay đổi chưa lưu, `⌘Z` để quay lại.
- Chạy trên bản sao, với thư mục cấu hình riêng: không ghi vào project, không đụng tới IntelliJ của người dùng.
- Không có IntelliJ hoặc loại file không hỗ trợ thì báo rõ.

**Thứ tự ưu tiên**
- Khi gõ: `.editorconfig` → file → file cùng loại trong project → style.
- Khi format: `.editorconfig` → style (như IntelliJ).
- Style có tắt `.editorconfig` thì bỏ qua `.editorconfig`.

## 3. Các file thay đổi

- `src/cli/google-java-style.xml` (mới): style chính thức, CC BY 3.0, có ghi nguồn.
- `src/cli/codeStyle.ts` (mới): lưu, đọc, import, sửa style.
- `src/cli/codeStyleSettings.ts` (mới): trang trong Settings.
- `src/cli/plugins/settings.ts`, `src/cli/app.ts`, `src/cli/cli.css`: thêm menu, thêm lệnh format.
- `src/cli/indentation.ts`: mặc định lấy từ style. `src/cli/editor.ts`: format và phím tắt.
- `src-tauri/src/formatter.rs` (mới), `commands/cli.rs`, `lib.rs`, `src/cli/api.ts`: lệnh `format_code`.
- Test và `README.md`.

## 4. Checklist

- [x] Rust: chạy bộ format của IntelliJ
  - [x] Test với chương trình giả, và một test với IntelliJ thật (mặc định bỏ qua)
  - [x] `formatter.rs` và lệnh `format_code`
- [x] Giao diện
  - [x] Test đọc, import, sửa style; test trang Settings
  - [x] `codeStyle.ts`, trang Code Style, CSS
- [x] Editor
  - [x] Test format, phím tắt, đổi style khi file đang mở
  - [x] Gắn vào editor và các menu
- [x] README, build, toàn bộ test, thử với file thật

## 5. Ý tưởng thêm (không làm nếu chưa được yêu cầu)

- Chỉ format đoạn đang chọn; format khi lưu; format nhiều file.
- Tự dùng style của project trong `.idea/codeStyles`.
- Import style của Eclipse.
