# Git: bố cục rõ ràng hơn cho tab History

## 1. Hiện trạng

- Bấm một commit thì mô tả, người viết và các file mở ra **ngay giữa danh sách commit** (`src/cli/log.ts`), đẩy các commit khác đi. Commit có nhiều file thì phải cuộn rất xa mới tới commit kế tiếp.
- Tiêu đề, mô tả, người viết và file có cùng kiểu chữ, không có đề mục nên khó phân biệt.
- Khác biệt của file nằm ở khung thứ ba dưới cùng, xa file vừa bấm.
- Ở tab Changes, bấm đúp một file sẽ mở cả file trong tab lớn. History chưa có.

## 2. Kết quả cuối cùng

- **Hai khung tách biệt, cuộn riêng**: danh sách commit ở trên, chi tiết commit đang chọn ở dưới. Khi kéo khung bên phải đủ rộng, hai khung nằm cạnh nhau.
- **Danh sách**: chia theo ngày (Today, Yesterday, ngày cụ thể); commit đang chọn có vạch màu bên trái.
- **Chi tiết**: tiêu đề đậm, mô tả (dài thì cuộn bên trong), mã commit và thời gian, người viết; rồi đến đề mục *Files* kèm số file. Nút `×` hoặc bấm lại commit để đóng.
- **File**: bấm để xem khác biệt ngay bên dưới tên file; tên file dính ở trên khi cuộn. Bấm đúp, hoặc nút `⤢`, để xem cả file trong một tab, so với commit trước đó.

## 3. Các file thay đổi

- `src/cli/log.ts`: tách danh sách và chi tiết, chia theo ngày, khác biệt nằm dưới file, mở trong tab.
- `src/format.ts`: tên của ngày.
- `src/cli/diffTab.ts`: có thể xem file của một commit thay vì bản trên đĩa.
- `src/cli/git.ts`, `src/cli/app.ts`: chuyển yêu cầu mở tab của History.
- `src/cli/api.ts`, `src-tauri/src/commands/cli.rs`, `src-tauri/src/lib.rs`: lệnh mới `read_commit_versions`.
- `src-tauri/src/git_history.rs`, `src-tauri/src/git_changes.rs`: đọc cả file trước và sau một commit.
- `src/cli/cli.css`: kiểu cho bố cục mới.
- `README.md`: mô tả tab History.
- Test: `cliLog.test.ts`, `cliDiffTab.test.ts`, `cliEditor.test.ts`, `git_history_test.rs`, `cli_window_test.rs`.

## 4. Checklist

- [x] Đọc file của một commit ở Rust
  - [x] Test: sửa, thêm, xoá, đổi tên, commit đầu tiên, mã commit không hợp lệ, file không thuộc commit
  - [x] Viết `read_commit_versions`, thêm lệnh và đăng ký
- [x] Giao diện
  - [x] Test: chi tiết nằm ngoài danh sách, chia theo ngày, khác biệt nằm dưới file, đóng, mở trong tab
  - [x] Viết lại phần vẽ của `log.ts`; tab xem file của commit
  - [x] CSS cho khung hẹp và khung rộng
- [x] Hoàn tất
  - [x] Cập nhật `README.md`
  - [x] Chạy toàn bộ test, build, fmt, kiểm tra secrets
  - [x] Xem trên trình duyệt với backend giả lập

## 5. Ý tưởng thêm (không làm nếu chưa yêu cầu)

- Kéo để đổi chiều cao giữa hai khung.
- Phím mũi tên để chuyển sang commit kế tiếp.
- Tìm commit theo mô tả, tác giả hoặc file.
- Số dòng thêm/bớt của từng file.
