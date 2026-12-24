# CarsonCurl: chạy thử API ngay từ code

## 1. Hiện trạng

- Editor (`src/cli/editor.ts`) chỉ xem và sửa file, chưa có nút nào trong code.
- `src-tauri/src/endpoints.rs` đã đọc được endpoint của Spring controller và Feign client: nối path của class với path của method, hiểu hằng số. Nó phục vụ tìm kiếm `Shift Shift`, chưa đọc tham số, header, body và chưa hiểu Quarkus (JAX-RS).
- App chưa gửi được HTTP request nào do người dùng soạn. `git_host.rs` và `drivers.rs` đã dùng `/usr/bin/curl` của macOS.
- Tab ở giữa nhận nội dung bất kỳ; panel bên phải theo giao diện `SidePanel`.

## 2. Kết quả cuối cùng

**Nút ▶ trong editor**
- File `.java`, `.kt` có annotation HTTP thì cuối dòng annotation có nút ▶. Nhận ra theo annotation, không theo tên file.
  - Spring: `@GetMapping`, `@PostMapping`, `@PutMapping`, `@DeleteMapping`, `@PatchMapping`, `@RequestMapping` trên method.
  - Quarkus / JAX-RS: `@GET`, `@POST`, `@PUT`, `@DELETE`, `@PATCH`, `@HEAD`, `@OPTIONS` cùng `@Path`.
  - Client: `@FeignClient`, `@RegisterRestClient` (Quarkus), `@HttpExchange` và `@GetExchange`… (Spring 6).
- Đọc từ nội dung đang mở, kể cả khi chưa lưu. Annotation có nhiều path thì bấm ▶ hiện menu để chọn.

**Bấm ▶ ở controller**
- Mở tab CarsonCurl với `http://localhost:8080` + path đầy đủ (context path nếu có trong config + class + method).

**Bấm ▶ ở client**
- URL lấy từ config: `application*.yml|yaml|properties`, `bootstrap*`, nhiều document trong một file, `%dev.` của Quarkus, placeholder lồng nhau `${A:${B:mặc định}}`.
- Có ô chọn môi trường. Mỗi profile tính ra được URL là một môi trường; production luôn xếp cuối và không được chọn sẵn khi còn môi trường khác. App nhớ môi trường chọn lần trước.
- Repo nhiều module: module của client được ưu tiên. Hai module cho hai URL khác nhau thì tên môi trường kèm tên module.

**Tham số, header và body mẫu (cả controller lẫn client)**
- Path variable, query, header lấy từ tham số của method. Tham số bắt buộc được tích sẵn.
- Body là JSON mẫu từ DTO, đủ mọi field:
  - class, record, Kotlin class; field của class cha; DTO lồng nhau; generic; `List`, `Map`, mảng, enum.
  - Tên field theo `@JsonProperty`, `@SerializedName`, `@JsonNaming`, `property-naming-strategy` trong config, và cách Lombok đặt tên cho `boolean isX`.
  - Bỏ `static`, `transient`, `@JsonIgnore`, `@JsonIgnoreProperties`, field chỉ đọc.
- Kiểu nằm trong thư viện, không có trong project, thì field là `null` và tab ghi rõ kiểu nào không tìm thấy.

**Tab CarsonCurl**
- Method, URL, môi trường, nút Send (`Cmd+Enter`) và Cancel; ba mục Params, Headers, Body.
- Dòng URL cuối cùng luôn hiện bên dưới. Còn `{id}` chưa điền thì không gửi.
- Kết quả: status, thời gian, dung lượng, body (JSON được xuống dòng, số lớn giữ nguyên) và header.
- Chỉ gửi khi bấm Send. Không tự đi theo redirect.

**Lưu**
- Panel **Curl** bên phải: cây folder nhiều cấp và request, dùng chung cho mọi project. Tạo, đổi tên, chuyển chỗ, xóa folder và request.
- Xóa folder thì nội dung bên trong chuyển lên folder cha, giống Bookmarks.
- `Cmd+S` lưu request. Đóng tab còn sửa dở thì app hỏi trước.

## 3. File thay đổi

| File | Nội dung |
| --- | --- |
| `src-tauri/src/endpoints.rs` | Đọc thêm JAX-RS, HTTP exchange, `RegisterRestClient`; giữ lại dòng annotation, danh sách tham số, URL của client |
| `src-tauri/src/curl/mod.rs` | Kiểu dữ liệu chung; ghép endpoint, config và DTO thành một request |
| `src-tauri/src/curl/config.rs` | Đọc yml/properties, profile, placeholder, danh sách môi trường |
| `src-tauri/src/curl/example.rs` | JSON mẫu và danh sách field từ DTO |
| `src-tauri/src/curl/send.rs` | Gửi bằng `/usr/bin/curl`, dừng giữa chừng |
| `src-tauri/src/curl/store.rs`, `migrations/013_curl.sql` | Lưu folder và request |
| `src-tauri/src/commands/curl.rs`, `commands/mod.rs`, `lib.rs` | Lệnh Tauri, chỉ cửa sổ Carson CLI được gọi |
| `src/cli/curl/api.ts`, `src/cli/api.ts` | Kiểu và lệnh phía giao diện |
| `src/cli/curl/runButtons.ts`, `src/cli/editor.ts` | Nút ▶ trong editor |
| `src/cli/curl/pane.ts`, `src/cli/curl/json.ts` | Tab CarsonCurl, xuống dòng JSON |
| `src/cli/curl/panel.ts` | Panel Curl bên phải |
| `src/cli/app.ts`, `src/cli/tabs.ts`, `src/cli/cli.css` | Nối tab và panel vào cửa sổ |
| `README.md` | Hướng dẫn |

## 4. Checklist

- [x] Backend đọc code
  - [x] Mở rộng `endpoints.rs`, test cũ giữ nguyên
  - [x] Config và môi trường
  - [x] JSON mẫu từ DTO
  - [x] Thử trên các project Java thật
- [x] Backend gửi và lưu
  - [x] Gửi, dừng, giới hạn dung lượng
  - [x] Bảng folder và request
  - [x] Lệnh Tauri và test quyền cửa sổ
- [x] Giao diện
  - [x] Nút ▶ trong editor
  - [x] Tab CarsonCurl
  - [x] Panel Curl
  - [x] Test giao diện
- [x] Hoàn tất
  - [x] README
  - [x] Build, test, fmt, quét secret

## 5. Ý tưởng thêm (chưa làm)

- Sao chép thành lệnh `curl`, dán lệnh `curl` để tạo request.
- Gửi file (multipart), bỏ qua chứng chỉ tự ký, đi theo redirect.
- Đọc cổng từ `server.port` thay cho 8080.
- Feign thuần (`@RequestLine`), Retrofit; tìm endpoint Quarkus trong `Shift Shift`.
- Nút ▶ cho chỗ gọi `RestTemplate`, `WebClient` (không có annotation để gắn nút).
