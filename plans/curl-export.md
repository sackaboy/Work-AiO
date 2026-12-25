# CarsonCurl: export collection

## 1. Hiện trạng

- Panel **Curl** import được Hoppscotch, Postman và OpenAPI, nhưng chưa đưa request ra ngoài được.
- `import.ts` và `openapi.ts` đã có sẵn hiểu biết về từng định dạng, dùng lại được cho test hai chiều (export rồi import lại phải ra như cũ).
- Request giữ cả token trong header, và môi trường giữ cả header lấy từ config của project.
- App chưa có chỗ nào ghi file qua hộp Save của macOS. Plugin `dialog` đã cài và đang dùng để chọn folder.

## 2. Kết quả cuối cùng

- Có ở ba chỗ:
  - Menu `＋` của panel Curl: **Export all…**
  - Chuột phải vào folder: **Export…** (gồm mọi folder con)
  - Chuột phải vào request: **Export…**
- Hộp thoại có hai mục, rồi mở hộp Save của macOS:
  - **Format**: Hoppscotch JSON, OpenAPI 3.1 (JSON), OpenAPI 3.1 (YAML), Postman Collection v2.1.
  - **Include sign-in values**: mặc định tắt. Khi tắt, giá trị của header và query như `Authorization`, `Cookie`, token, API key bị để trống, tên vẫn giữ.
- Lấy bản **đã lưu**. Phần đang sửa dở trong tab chưa lưu thì không có trong file.
- Giữ cây folder. OpenAPI không có folder lồng nhau nên tag là đường dẫn, ví dụ `Shop / Orders`.
- Biến `{id}` thành `:id` (Postman), `<<id>>` (Hoppscotch), tham số path (OpenAPI), kèm giá trị đã điền.
- Môi trường thành `servers` trong OpenAPI. Postman và Hoppscotch chỉ nhận URL đang chọn.
- OpenAPI chỉ chứa được một request cho mỗi cặp method và path. Request trùng thì giữ cái đầu, và app báo những cái bị bỏ.
- Không ghi thông tin nguồn (`ƒ`, đường dẫn file trong máy) và header của các môi trường khác ra file.

## 3. File thay đổi

| File | Nội dung |
| --- | --- |
| `src/cli/curl/export.ts` (mới) | Chuyển cây folder và request thành Hoppscotch, Postman, OpenAPI |
| `src/cli/curl/panel.ts` | Các mục menu, hộp chọn định dạng, báo kết quả |
| `src/cli/curl/api.ts` | Lệnh lưu file |
| `src-tauri/src/commands/curl.rs`, `src-tauri/src/lib.rs` | Lệnh mở hộp Save và ghi file, chỉ cửa sổ Carson CLI được gọi |
| `src/__tests__/curlExport.test.ts` (mới), `src/__tests__/cliCurl.test.ts`, `src-tauri/tests/cli_window_test.rs` | Test |
| `README.md` | Hướng dẫn |

Không thêm thư viện: `yaml` đã có từ phần import.

## 4. Checklist

- [x] Bộ chuyển
  - [x] Test: export rồi import lại, folder lồng nhau, biến, giá trị đăng nhập bị để trống, request trùng trong OpenAPI
  - [x] Hoppscotch và Postman
  - [x] OpenAPI JSON và YAML
- [x] Giao diện
  - [x] Lệnh lưu file và test quyền cửa sổ
  - [x] Export all, folder, request
- [x] Hoàn tất
  - [x] README
  - [x] `npm run verify`

## 5. Ý tưởng thêm (chưa làm)

- Copy as cURL cho từng request; dán lệnh `curl` để tạo request.
- Định dạng riêng của CarsonCurl, giữ đủ môi trường và dấu `ƒ`, để chuyển sang máy khác.
- Export môi trường thành file environment riêng của Postman và Hoppscotch.
