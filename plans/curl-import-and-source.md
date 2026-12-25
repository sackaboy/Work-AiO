# CarsonCurl: import collection và đánh dấu request tạo từ code

## 1. Hiện trạng

- Panel **Curl** chỉ tạo request bằng tay (`＋`) hoặc bằng nút ▶ trong code rồi Save. Chưa import được file nào.
- Request lưu dạng JSON trong cột `curl_requests.request`. Không có thông tin nó đến từ đâu, nên sau khi lưu thì request từ ▶ và request tạo tay giống hệt nhau.
- `Handler` trong `endpoints.rs` biết tên hàm và số dòng, chưa biết tên class.
- `openFile(path, line)` trong `src/cli/app.ts` đã làm đúng việc cần: tab của file đang mở thì chuyển sang, chưa có thì mở tab mới, rồi nhảy tới dòng. Nó chỉ làm trong project đang chọn.
- Dự án chưa có thư viện đọc YAML phía giao diện.

## 2. Kết quả cuối cùng

### Import
- Menu `＋` của panel Curl có thêm **Import…**, chọn một file `.json`, `.yaml` hoặc `.yml`. App tự nhận ra định dạng theo nội dung:
  - Hoppscotch JSON (một collection hoặc danh sách collection)
  - OpenAPI 3.1 JSON và YAML (3.0 đọc cùng cách)
  - Postman Collection v2.0 và v2.1
- Mỗi collection thành một folder mới ở gốc, giữ nguyên cây folder bên trong. OpenAPI chia folder theo tag đầu tiên.
- Lấy method, URL, biến trên đường dẫn, query, header, body. Auth kiểu Bearer, Basic, API key thành header hoặc query, kể cả khi thừa hưởng từ folder cha.
- Biến `{{ten}}` (Postman), `<<ten>>` (Hoppscotch): có giá trị trong collection thì điền luôn. Không có thì trong URL thành `{ten}` để điền ở Params; header chứa biến đó không được tích sẵn.
- OpenAPI: `servers` thành danh sách môi trường. Body lấy từ `example`, không có thì tạo mẫu từ schema (hiểu `$ref`, dừng khi schema lặp vòng).
- Lưu trong một transaction: lỗi giữa chừng thì không để lại gì.
- Xong thì báo số request đã thêm và những gì không chuyển được (gửi file, script, OAuth2, GraphQL…). File sai định dạng thì báo lỗi rõ ràng, không thêm gì.

### Phân biệt nguồn gốc
- **Request bình thường**: tạo tay và import. Giao diện như hiện nay.
- **Request từ ▶**: ghi lại project, đường dẫn file, tên class, tên hàm, method và path của endpoint. Thông tin này còn nguyên sau khi lưu và mở lại app.
  - Trong tab: dòng `ƒ OrderController.cancel()` dưới thanh URL, nhấp được.
  - Trong danh sách bên phải: dấu `ƒ` cạnh tên, rê chuột thấy class và hàm; menu chuột phải có **Go to code**.
- Nhấp vào thì chuyển về đúng project, tab file đang mở thì dùng lại, chưa có thì mở tab mới, con trỏ đứng ở dòng khai báo hàm.
- Dòng được tìm lại lúc nhấp, không dùng số dòng cũ, nên code bị đẩy lên xuống vẫn đúng. Hàm trùng tên (overload) thì phân biệt bằng method và path.
- Hàm đã đổi tên hoặc bị xóa: vẫn mở file và báo không còn thấy hàm. File hoặc project không còn: báo lỗi.

### Giới hạn
- Request đã lưu từ trước không có thông tin nguồn, nên được xem là request bình thường. Muốn có dấu thì bấm ▶ và lưu lại.
- Import cùng một file hai lần tạo hai folder, không ghi đè.

## 3. File thay đổi

| File | Nội dung |
| --- | --- |
| `src-tauri/src/endpoints.rs` | `Handler` có thêm tên class chứa hàm |
| `src-tauri/src/curl/mod.rs` | Thêm `source` (không bắt buộc) vào `CurlRequest`; `prepare` điền nó; hàm tìm lại dòng của hàm từ `source` |
| `src-tauri/src/curl/store.rs` | Lưu cả cây folder và request của một lần import trong một transaction |
| `src-tauri/src/commands/curl.rs`, `src-tauri/src/lib.rs` | Hai lệnh mới: import và tìm vị trí hàm |
| `src/cli/curl/import.ts` (mới) | Nhận dạng định dạng, chuyển Hoppscotch và Postman thành cây folder và request |
| `src/cli/curl/openapi.ts` (mới) | Chuyển OpenAPI, tạo body mẫu từ schema |
| `src/cli/curl/api.ts` | Kiểu `source` và hai lệnh mới |
| `src/cli/curl/panel.ts` | Mục Import…, hộp kết quả, dấu `ƒ`, Go to code |
| `src/cli/curl/pane.ts` | Dòng nguồn nhấp được; biến đứng đầu URL (`{baseUrl}/x`) không bị mã hóa `://` |
| `src/cli/app.ts` | Mở code từ `source`, chuyển project khi cần |
| `src/cli/cli.css` | Kiểu cho dòng nguồn và dấu `ƒ` |
| `package.json`, `package-lock.json` | Thêm thư viện `yaml` (đọc YAML), chỉ tải khi import |
| `src-tauri/tests/curl_test.rs`, `src/__tests__/cliCurl.test.ts`, `src/__tests__/curlImport.test.ts` (mới) | Test |
| `README.md` | Hướng dẫn |

Không cần migration: `source` nằm trong JSON của request, request cũ thiếu nó vẫn đọc được.

## 4. Checklist

- [x] Nguồn gốc của request
  - [x] Test: tên class, `source`, tìm lại dòng khi code bị đẩy, overload, hàm bị xóa, request cũ
  - [x] Backend: `endpoints.rs`, `curl/mod.rs`, lệnh tìm vị trí
  - [x] Giao diện: dòng nguồn trong tab, dấu `ƒ` và Go to code trong danh sách
  - [x] Mở đúng tab: tab có sẵn, tab mới, project khác
- [x] Import
  - [x] Test với file mẫu của từng định dạng, file sai định dạng, biến, auth thừa hưởng, schema lặp vòng
  - [x] Bộ chuyển Hoppscotch và Postman
  - [x] Bộ chuyển OpenAPI JSON và YAML
  - [x] Lưu trong một transaction
  - [x] Mục Import… và hộp kết quả
- [ ] Hoàn tất
  - [x] README
  - [x] `npm run verify`
  - [ ] Thử trong app thật

## 5. Ý tưởng thêm (chưa làm)

- Export ra các định dạng trên; dán lệnh `curl` để tạo request.
- Import file environment riêng của Postman và Hoppscotch; Swagger 2.0; Postman v1.
- (Đã làm sau đó) Bấm ▶ cho chọn giữa request đã lưu của hàm đó và request mới.
- Tự tìm lại hàm khi file bị đổi tên hoặc chuyển thư mục.
