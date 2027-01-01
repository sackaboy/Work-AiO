# Auto save cho file đang mở

## 1. Hiện trạng

- File chỉ được lưu khi bấm `⌘S` hoặc nút **Save** (`save()` trong `src/cli/editor.ts`).
- Khi lưu, app so phiên bản trên đĩa; nếu chương trình khác đã sửa file thì hỏi người dùng thay vì ghi đè.
- Thay đổi chưa lưu được giữ làm bản nháp, nhưng agent, Git và lệnh build không thấy chúng.

## 2. Kết quả cuối cùng

- `⚙` → **Editor** có ô bật/tắt auto save, mặc định tắt, đổi là áp dụng ngay.
- Khi bật, cứ 5 giây app lưu mọi file đang mở có thay đổi, kể cả tab không hiển thị và project khác.
- Dùng đúng đường lưu của `⌘S`, nên *check khi lưu* cũng chạy.
- File đang báo xung đột thì chờ người dùng chọn, không tự ghi đè.
- Tạm dừng khi có hộp thoại hoặc menu đang mở, để không ghi file lúc app đang hỏi có bỏ thay đổi hay không.

## 3. Các file thay đổi

- `src/cli/editor.ts`: tuỳ chọn auto save, và `autoSave()` của một tab file.
- `src/cli/app.ts`: nhịp 5 giây.
- `src/cli/plugins/settings.ts`: trang **Editor**.
- `src/__tests__/cliEditor.test.ts`: test cho tab file, cho nhịp 5 giây và cho trang **Editor**.
- `README.md`: mô tả tuỳ chọn.

Không đổi gì ở Rust.

## 4. Checklist

- [x] Lưu tự động
  - [x] Test: chỉ lưu file có thay đổi, dừng khi xung đột, dừng khi có hộp thoại
  - [x] Viết `autoSave()` và nhịp 5 giây
- [x] Settings
  - [x] Trang **Editor** với ô bật/tắt
- [x] Hoàn tất
  - [x] Build, toàn bộ test, README

## Ý tưởng thêm (chưa làm)

- Cho chọn số giây.
- Auto save cho request của CarsonCurl.
