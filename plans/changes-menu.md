# Menu chuột phải trong tab Changes, thứ tự tab của Git

## 1. Hiện trạng

- Tab *Changes* (`src/cli/commit.ts`) chỉ có tick chọn, xem khác biệt và commit. Chuột phải vào file không có gì.
- Thứ tự tab: Changes, Branches, Pull Requests, History.
- Menu dùng chung (`src/cli/menu.ts`) chưa có đường kẻ, mục bị khoá và menu con.

## 2. Kết quả cuối cùng

- Thứ tự tab: **Changes, History, Branches, Pull Requests**.
- Chuột phải vào file trong *Changes*:
  - **Discard Changes…**: hỏi trước, đưa bản hiện tại vào Trash rồi khôi phục như commit cuối. File mới thì chỉ vào Trash. Khoá khi đang merge, đang conflict hoặc git đang chạy.
  - **Ignore File**, **Ignore Folder ›** (các thư mục cha, gần nhất trước), **Ignore All .xml Files**: thêm dòng vào `.gitignore` ở thư mục gốc của repository. File git đã theo dõi thì hỏi lại, vì `.gitignore` không có tác dụng với nó.
  - **Copy File Path**, **Copy Relative File Path** (tính từ thư mục gốc của repository).

## 3. Các file thay đổi

- `src-tauri/src/git_worktree.rs` (mới): bỏ thay đổi của một file, thêm dòng vào `.gitignore`.
- `src-tauri/src/git_branches.rs`, `src-tauri/src/lib.rs`: ba hành động mới của `run_git`.
- `src-tauri/src/git_changes.rs`: trả thêm thư mục gốc của repository, để copy đường dẫn đầy đủ.
- `src/cli/api.ts`: kiểu dữ liệu tương ứng.
- `src/cli/menu.ts`: đường kẻ, mục bị khoá, menu con.
- `src/cli/commit.ts`: menu của file.
- `src/cli/git.ts`: thứ tự tab, truyền hộp thoại vào tab Changes.
- `src/cli/cli.css`, `README.md`: kiểu dáng và hướng dẫn.
- Test: `git_worktree_test.rs` (mới), `cli_window_test.rs`, `cliCommit.test.ts`.

## 4. Checklist

- [x] Backend
  - [x] Test và code Discard: file sửa, mới, xoá, đổi tên, chưa có commit
  - [x] Test và code Ignore: file, thư mục, đuôi file, ký tự đặc biệt
- [x] Giao diện
  - [x] Menu con, đường kẻ, mục bị khoá
  - [x] Menu của file, hộp thoại hỏi trước
  - [x] Thứ tự tab
- [x] Kiểm tra
  - [x] Xem trong trình duyệt
  - [x] Toàn bộ các bước của `npm run verify`

## 5. Ý tưởng thêm (không làm nếu chưa được yêu cầu)

- Chọn nhiều file rồi Discard một lượt.
- *Reveal in Finder*, *Open file* trong cùng menu.
- Bỏ theo dõi file (`git rm --cached`) khi Ignore một file git đã theo dõi.
