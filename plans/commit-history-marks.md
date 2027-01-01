# Git History: tag, commit chưa push, avatar

## 1. Hiện trạng

- Tab *History* của panel Git chỉ hiện tiêu đề, tên tác giả, mã ngắn và thời gian của commit.
- Không biết commit nào đã được đánh tag, commit nào mới chỉ có trên máy.
- Không có avatar; `Co-Authored-By` chỉ thấy được khi mở commit và đọc message.

## 2. Kết quả cuối cùng

- **Tag:** commit có tag hiện nhãn vàng với tên tag; nhiều tag thì nhiều nhãn.
- **Chưa push:** commit chưa có trên remote nào hiện nhãn xanh `↑ Not pushed`. Tính theo lần fetch/push gần nhất. Repo không có remote thì không đánh dấu.
- **Avatar:** đầu mỗi dòng là avatar của tác giả, kế bên là avatar của các `Co-Authored-By`. Mở commit ra thì thấy cả tên từng người.
  - Repo trên GitHub: lấy ảnh từ GitHub theo email trong commit, giống GitHub Desktop.
  - Repo ở nơi khác, email không có tài khoản, hoặc mất mạng: hiện chữ cái đầu của tên trên nền màu. Email không được gửi đi đâu nếu repo không ở GitHub.

## 3. Các file thay đổi

- `src-tauri/src/git_history.rs`: đọc thêm tag, email, co-author, và danh sách commit chưa push.
- `src-tauri/src/git_host.rs`: địa chỉ avatar của một email trên GitHub.
- `src-tauri/src/git_branches.rs`: cho module khác dùng hàm đọc danh sách remote.
- `src/cli/api.ts`: thêm trường vào `Commit`, kiểu `Person`.
- `src/cli/avatar.ts` (mới): vẽ avatar, thay bằng chữ cái đầu khi không có ảnh.
- `src/cli/log.ts`, `src/cli/cli.css`: hiện avatar, nhãn tag, nhãn chưa push.
- `src-tauri/tests/git_history_test.rs`, `src/__tests__/cliLog.test.ts`: test.
- `README.md`: mô tả thêm ở phần History.

## 4. Checklist

- [x] Đọc dữ liệu ở Rust
  - [x] Test: tag, chưa push, không có remote, co-author trùng nhau, avatar chỉ khi repo ở GitHub
  - [x] Viết code
- [x] Giao diện
  - [x] Test: nhãn, avatar, chữ cái đầu khi không có ảnh
  - [x] Viết code và CSS
- [x] Hoàn tất
  - [x] Cập nhật `README.md`
  - [x] Chạy build và toàn bộ test

## 5. Ý tưởng thêm (không làm nếu chưa yêu cầu)

- Avatar từ GitLab: phải hỏi server qua `glab` cho từng email.
- Phân biệt tag đã push và chưa push: phải hỏi remote qua mạng.
