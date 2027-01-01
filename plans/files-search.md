# Files: tìm theo tên file và thư mục

## 1. Hiện trạng

- Tab Files (`src/cli/files.ts`) chỉ có cây thư mục, phải mở từng cấp để tới file cần tìm.
- `list_names` (Search Everywhere) có danh sách file nhưng còn quét cả class và endpoint, và không có thư mục.

## 2. Kết quả cuối cùng

- Ô *Search files and folders* nằm ngay dưới tiêu đề Files.
- Gõ là lọc: khớp tên như Search Everywhere (`orsi` ra `OrderServiceImpl`); có dấu `/` thì khớp cả đường dẫn.
- Kết quả là danh sách phẳng kèm thư mục chứa, tối đa 200 dòng, dư thì ghi `and N more`.
- Bấm đúp vào kết quả, hoặc `Enter` trong ô tìm để lấy kết quả đầu: file thì mở, thư mục thì tới đúng chỗ trong cây và mở ra.
- Xóa ô tìm thì cây trở lại, dòng vừa chọn được hiện ra. Menu chuột phải vẫn dùng được trên kết quả.
- File/thư mục bị git bỏ qua (`.env`, `node_modules`) vẫn tìm được, nhưng không tìm bên trong thư mục bị bỏ qua.

## 3. Các file thay đổi

- `src-tauri/src/code_search.rs`: tách phần liệt kê file, thêm `list_paths`.
- `src-tauri/src/commands/cli.rs`, `src-tauri/src/lib.rs`: thêm và đăng ký lệnh `list_paths`.
- `src/cli/api.ts`: thêm `listPaths`.
- `src/cli/files.ts`, `src/cli/cli.css`: ô tìm và danh sách kết quả.
- `src-tauri/tests/code_search_test.rs`, `src-tauri/tests/cli_window_test.rs`, `src/__tests__/cliFiles.test.ts`: test.
- `README.md`: mô tả tính năng.

## 4. Checklist

- [x] Rust
  - [x] Test: file, thư mục, mục bị bỏ qua, project nằm trong thư mục con, không có git
  - [x] Thêm `list_paths` và đăng ký
- [x] Giao diện
  - [x] Test: lọc, mở file, tới thư mục, xóa ô tìm, đổi project, lỗi
  - [x] Sửa `api.ts`, `files.ts`, `cli.css`
- [ ] Hoàn tất
  - [x] Cập nhật `README.md`
  - [x] Chạy đủ các bước của `npm run verify`
  - [ ] Thử trên app thật

## 5. Ý tưởng thêm (chưa làm)

- Dùng phím mũi tên để đi trong danh sách kết quả.
