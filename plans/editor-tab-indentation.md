# Editor: phím Tab và cỡ thụt lề theo project

## 1. Hiện trạng

- `src/cli/editor.ts` dùng `basicSetup` của CodeMirror, vốn không gán phím Tab. Bấm Tab thì focus nhảy khỏi code.
- Không nơi nào đặt cỡ thụt lề, nên Enter luôn thụt 2 dấu cách (mặc định của CodeMirror), kể cả trong file dùng 4 hoặc dùng ký tự tab.

## 2. Kết quả cuối cùng

- **Tab**: chèn tới mốc thụt lề kế tiếp; đang chọn code thì thụt các dòng đang chọn. **Shift+Tab**: lùi một mức.
- Enter tự thụt dòng theo cùng cỡ đó.
- Cỡ được tự nhận cho từng file, lấy nguồn đầu tiên có câu trả lời:
  1. `.editorconfig` của project (`indent_style`, `indent_size`, `tab_width`), file gần nhất được ưu tiên.
  2. Chính nội dung file.
  3. Tối đa 10 file cùng đuôi, gần nhất trong project (cho file mới hoặc chưa có dòng thụt lề).
  4. Mặc định theo ngôn ngữ: Go và Makefile dùng tab, Java/Kotlin/Python/Rust/C... dùng 4, còn lại 2.
- Code thư viện (chỉ đọc) không đổi.

## 3. Các file thay đổi

- `src/cli/indentation.ts` (mới): đọc `.editorconfig`, đoán cỡ từ nội dung, chọn cỡ cho file, gán phím Tab.
- `src/cli/editor.ts`: gắn phần trên vào editor, nhận lại cỡ khi file đổi tên.
- `src/__tests__/cliIndentation.test.ts` (mới): test.

## 4. Checklist

- [x] Nhận cỡ thụt lề
  - [x] Viết test cho nội dung file, `.editorconfig`, file khác trong project, mặc định
  - [x] Làm `indentation.ts`
- [x] Phím Tab
  - [x] Viết test Tab, Shift+Tab, Enter trong editor
  - [x] Gắn vào `editor.ts`
- [x] Chạy `npm run build` và toàn bộ test

## 5. Ý tưởng thêm (không làm nếu chưa được yêu cầu)

- Hiện cỡ đang dùng trên thanh của editor và cho đổi bằng tay.
- Tab để nhận gợi ý đang mở (hiện dùng Enter).
- Phím Tab cho console SQL.
- Đọc `tabWidth` của Prettier.
