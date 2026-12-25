# Plugin Go: `aio-plugins-go`

Tab **Go**: tự tìm cách khởi động ứng dụng Go, chạy, debug và tắt; dùng đúng phiên bản Go của project; đọc cấu hình của GoLand.

## 1. Hiện trạng

- Repo `aio-plugins-go` còn trống. Guide có mẫu `examples/go`, chỉ gồm lệnh trong menu.
- App đã đủ khả năng (tab trước Files, mở lệnh trong terminal, biến `${input}`), nên không phải sửa app.
- Máy phát triển chưa có Go, GoLand hay project Go: cấu hình GoLand được thử bằng file tự dựng.

## 2. Kết quả cuối cùng

- **Một bộ nút** `Run`, `Debug`, `Stop` cho cấu hình đang chọn, giống tab Java.
- **Khởi động thông minh:** cấu hình chạy lần trước, cấu hình đang chọn trong GoLand, ứng dụng duy nhất hoặc phù hợp nhất. Từ menu của một file: chạy `main` của nó, test của nó, hoặc ứng dụng dùng nó.
- **Thủ công:** chọn trong danh sách mọi package `main` (nhiều module, `go.work`), và đổi tham số, cờ build.
- **GoLand:** đọc trực tiếp Go Build và Go Test. Giá trị biến môi trường và tham số không hiện ra.
- **Phiên bản Go:** tự tìm trên máy; lấy bản GoLand chọn, hoặc bản mà `go.work`/`go.mod` yêu cầu; đổi được; tải và gỡ được.
- **Debug** bằng Delve, có breakpoint đặt từ code. Chưa có Delve thì cài bằng một nút.
- **Lỗi code:** cú pháp, và lỗi kiểu dữ liệu qua `go vet`.

## 3. File cần tạo (`aio-plugins-go`)

- `plugin.json`, `README.md`, `images/`.
- `panel/`: trang của tab.
- `scripts/`: tìm, tải, gỡ Go; cài Delve; chạy, theo dõi và tắt; chạy phần viết bằng Go.
- `src/`: đọc project và cấu hình GoLand, chọn cấu hình và phiên bản, lập lệnh chạy, breakpoint, kiểm tra lỗi. Chỉ dùng thư viện chuẩn.

## 4. Việc cần làm

- [x] Go: tìm, chọn theo project, tải, gỡ
- [x] Tìm package `main`, đọc cấu hình GoLand, chọn thông minh
- [x] Chạy, debug, tắt, breakpoint
- [x] Kiểm tra lỗi
- [x] Tab Go
- [x] Thử thật: một module, nhiều module, `go.work`, đường dẫn có dấu cách, test, project hỏng
- [x] Cài bằng code thật của app, README

## 5. Ý tưởng, chưa làm

- Cmd+Click vào thư viện Go, tự chạy lại khi sửa code (air), Go Remote của GoLand.
