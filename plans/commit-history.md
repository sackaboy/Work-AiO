# Git: lịch sử commit (History)

## 1. Hiện trạng

- Panel Git (`src/cli/git.ts`) có ba tab: Branches, Pull Requests, Commit. Không có chỗ nào xem được các commit đã có.
- `src-tauri/src/git_changes.rs` đã có sẵn phần chạy git chỉ đọc, giới hạn dung lượng và phân tích diff, nhưng chỉ so commit cuối với file trên đĩa.
- Phần vẽ diff nằm bên trong `src/cli/changes.ts`, chưa dùng lại được ở chỗ khác.

## 2. Kết quả cuối cùng

Thêm tab thứ tư **History** trong panel Git:

- Danh sách commit của branch hiện tại, mới nhất ở trên: tiêu đề, tác giả, mã ngắn, thời gian.
- Mỗi lần đọc 100 commit; nút *Load more* ở cuối đọc thêm 100.
- Bấm một commit: mở ra nội dung message đầy đủ và các file đã đổi. Bấm lần nữa để đóng.
- Bấm một file trong commit: xem diff của file đó, giống tab Changes.
- Tự cập nhật sau khi commit, pull hoặc đổi branch; không vẽ lại khi không có gì mới, để giữ vị trí cuộn.
- Merge commit: so với commit cha thứ nhất, tức là những gì merge đó mang vào.
- Repo chưa có commit: hiện "No commits yet."

Chỉ đọc, không thay đổi repo. Mã commit nhận từ giao diện phải là chuỗi hex, nên không thể chèn tham số vào git.

## 3. Các file thay đổi

- `src-tauri/src/git_history.rs` (mới): đọc danh sách commit, các file của một commit, và diff của một file trong commit.
- `src-tauri/src/git_changes.rs`: cho module mới dùng chung phần đọc có giới hạn và phân tích diff.
- `src-tauri/src/commands/cli.rs`, `src-tauri/src/lib.rs`: thêm và đăng ký ba lệnh; chỉ cửa sổ `cli` được gọi.
- `src/cli/api.ts`: kiểu dữ liệu và ba hàm tương ứng.
- `src/cli/diff.ts` (mới): phần vẽ diff, chuyển ra từ `changes.ts`.
- `src/cli/changes.ts`: dùng `diff.ts`, hành vi giữ nguyên.
- `src/cli/log.ts` (mới): giao diện History (`history.ts` đã dùng cho AI Chat History).
- `src/cli/git.ts`: thêm tab History và báo cho nó khi đổi project hoặc cần đọc lại.
- `src/cli/cli.css`: kiểu cho danh sách commit và bốn tab trên panel hẹp.
- `src-tauri/tests/git_history_test.rs`, `src/__tests__/cliLog.test.ts` (mới): test.
- `src-tauri/tests/cli_window_test.rs`: thêm ba lệnh mới vào phần kiểm tra quyền của cửa sổ.
- `README.md`: mô tả tab History.

## 4. Checklist

- [x] Đọc lịch sử ở Rust
  - [x] Test: thứ tự, đọc thêm, repo chưa có commit, commit đầu tiên, merge, đổi tên file, tên file có dấu, mã commit không hợp lệ
  - [x] Viết `git_history.rs`, thêm lệnh và đăng ký
- [x] Giao diện History
  - [x] Test: danh sách, mở/đóng commit, xem diff, *Load more*, đổi project khi đang đọc, báo lỗi
  - [x] Tách `diff.ts`; test của Changes vẫn chạy đúng mà không phải sửa
  - [x] Viết `log.ts`, gắn vào `git.ts`, thêm CSS
- [ ] Hoàn tất
  - [x] Cập nhật `README.md`
  - [x] Chạy `npm run verify` (dừng ở 2 lỗi CodeMirror có sẵn trong `cliEditor.test.ts`; các bước còn lại chạy riêng và đều qua)
  - [ ] Thử trên app thật

## 5. Ý tưởng thêm (không làm nếu chưa yêu cầu)

- Tìm commit theo message, tác giả hoặc file.
- Xem lịch sử của branch khác mà không cần chuyển sang, hoặc lịch sử của riêng một file.
- Đánh dấu commit chưa push; mở commit trên GitHub/GitLab.
- Revert, cherry-pick, reset, tạo branch từ một commit.
- Vẽ đồ thị các nhánh.
