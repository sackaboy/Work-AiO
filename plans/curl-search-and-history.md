# CarsonCurl: tìm kiếm và lịch sử

## 1. Hiện trạng

- Panel **Curl** hiện cây folder và request đã lưu, không có ô tìm kiếm.
- Request đã gửi mà chưa lưu thì mất khi đóng tab. Không có chỗ nào xem lại đã gửi gì.

## 2. Kết quả cuối cùng

- Panel có hai tab **Saved** và **History**, cùng một ô tìm kiếm ở trên danh sách.
- **Saved**: tìm theo tên, URL và tên folder; không phân biệt hoa thường và dấu.
  - Folder khớp tên thì hiện mọi thứ trong nó.
  - Request khớp thì hiện cùng các folder chứa nó. Khi đang tìm, folder tự mở ra; vẫn đóng được bằng tay.
- **History**: mỗi lần *Send* là một dòng, mới nhất ở trên, gồm method, URL đã gửi, status (hoặc *No answer*) và thời gian.
  - Tìm theo URL.
  - Nhấp vào để mở lại trong tab CarsonCurl, đúng như lúc gửi (không tự đổi môi trường). Không tự gửi lại.
  - Chuột phải: xoá một dòng, hoặc xoá hết.
- Lưu trên máy, dùng chung cho mọi project, giữ 500 lần gửi gần nhất. Có cả header và token, giống request đã lưu. Không lưu câu trả lời.

## 3. File thay đổi

| File | Nội dung |
| --- | --- |
| `src-tauri/migrations/016_curl_history.sql` (mới), `src-tauri/src/repository.rs` | Bảng lịch sử |
| `src-tauri/src/curl/history.rs` (mới), `src-tauri/src/curl/mod.rs` | Thêm, liệt kê, đọc, xoá, giữ 500 dòng |
| `src-tauri/src/commands/curl.rs`, `src-tauri/src/lib.rs` | Ba lệnh; `send_request` tự ghi lịch sử lúc gửi, rồi cập nhật status |
| `src/cli/curl/api.ts` | Kiểu dữ liệu và ba lệnh |
| `src/cli/curl/pane.ts` | Gửi kèm thông tin cho lịch sử; giữ nguyên môi trường của request mở từ lịch sử |
| `src/cli/curl/panel.ts`, `plugin.ts`, `src/cli/cli.css` | Hai tab, ô tìm kiếm, danh sách lịch sử, mở lại |
| `src-tauri/tests/curl_test.rs`, `cli_window_test.rs`, `plugins_test.rs`, `src/__tests__/cliCurl.test.ts` | Test |
| `README.md` | Hướng dẫn |

## 4. Checklist

- [x] Backend
  - [x] Test: thứ tự, giới hạn, đọc lại, xoá một và xoá hết
  - [x] Bảng và các lệnh
- [x] Giao diện
  - [x] Test: tìm theo tên, URL, folder; ghi, tìm, mở lại và xoá lịch sử
  - [x] Tab, ô tìm kiếm, danh sách lịch sử
- [x] Hoàn tất
  - [x] README
  - [x] Chạy từng bước của `npm run verify`; bước vitest còn 2 unhandled error có sẵn từ `bd9677d` ở `cliEditor.test.ts`

## 5. Ý tưởng thêm (chưa làm)

- Lưu cả câu trả lời trong lịch sử.
- Dán URL thật như `/orders/5` để tìm ra request đã lưu là `/orders/{id}`.
- Gộp các lần gửi giống nhau, nhóm theo ngày.
- Tắt ghi lịch sử.
