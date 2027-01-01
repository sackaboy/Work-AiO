# Tab cuộn ngang và tạo file/thư mục mới

## 1. Hiện trạng

- Mở nhiều tab thì mọi tab co lại tới 64px, không đọc được tên.
- Menu chuột phải trong Files đã có Copy, Paste (hiện sau khi đã Copy), Rename, Delete, nhưng không tạo được file hay thư mục mới.

## 2. Kết quả cuối cùng

**Tab**
- Tab giữ nguyên độ rộng theo tên (tối đa 240px). Hết chỗ thì cả dãy cuộn ngang bằng trackpad hoặc con lăn chuột.
- `＋` và các nút bên phải luôn hiện.
- Chuyển hoặc mở tab thì tự cuộn tới tab đó. Vẽ lại vì lý do khác (đổi tên, trạng thái) thì giữ nguyên chỗ đang cuộn.
- Kéo tab tới mép thì dãy tab cuộn theo, để thả được ở chỗ đang bị khuất.

**Menu chuột phải trong Files**

| Mục | Hành vi |
| --- | --- |
| New File… | Hỏi tên, tạo file trống trong thư mục/package được bấm (bấm vào file thì tạo cạnh file đó), rồi mở trong editor |
| New Folder… | Hỏi tên, tạo thư mục và chọn nó trong cây |
| Copy, Paste | Đã có, giữ nguyên |

- Không ghi đè: trùng tên thì báo lỗi ngay trong popup.
- Chỉ trong project, không đụng `.git`.

## 3. Các file thay đổi

- `src-tauri/src/files.rs`: thêm tạo file/thư mục; dùng chung phần kiểm tra tên với đổi tên.
- `src-tauri/src/commands/cli.rs`, `src-tauri/src/lib.rs`: thêm và đăng ký lệnh `create_entry`.
- `src/cli/api.ts`: thêm hàm tương ứng.
- `src/cli/app.ts`: hai mục menu, popup hỏi tên, giữ vị trí cuộn của dãy tab.
- `src/cli/tabs.ts`: con lăn chuột cuộn ngang.
- `src/cli/reorder.ts`: tính cả phần đã cuộn khi kéo tab.
- `src/cli/cli.css`: tab không co, dãy tab cuộn.
- `src-tauri/tests/files_test.rs`, `src-tauri/tests/cli_window_test.rs`, `src/__tests__/cliFiles.test.ts`, `src/__tests__/cliTabs.test.ts`: test.
- `README.md`: mô tả tính năng.

## 4. Checklist

- [x] Tab cuộn ngang
  - [x] Test: giữ chỗ cuộn, cuộn tới tab vừa chọn, kéo khi đã cuộn
  - [x] Sửa `cli.css`, `tabs.ts`, `app.ts`, `reorder.ts`
- [x] Tạo file/thư mục
  - [x] Test: trùng tên, tên sai, `.git`, ngoài project, mở file sau khi tạo
  - [x] Sửa `files.rs`, lệnh, `api.ts`, `app.ts`
- [ ] Hoàn tất
  - [x] Cập nhật `README.md`
  - [x] Chạy `npm run verify`
  - [x] Xem giao diện trên trình duyệt
  - [ ] Thử trên app thật

## 5. Ý tưởng thêm (không làm nếu chưa yêu cầu)

- Điền sẵn `package …;` và khung class cho file Java mới.
- Gõ `a/b/C.java` hoặc `com.example` để tạo luôn các thư mục ở giữa.
- Phím tắt `Cmd+N`, `Cmd+C`, `Cmd+V` trong cây thư mục.
