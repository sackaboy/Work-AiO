# Menu New của plugin Java trong Files

## 1. Hiện trạng

- Chuột phải vào thư mục hay file trong Files đều có *New File…* và *New Folder…*, giống nhau ở mọi project.
- Chuột phải vào chỗ trống của tab Files không hiện gì.
- File Java mới là file trống. `plugin.json` chưa có cách để plugin thêm mục tạo file.

## 2. Kết quả cuối cùng

| Chuột phải vào | Project thường | Project Java, plugin Java đang bật |
| --- | --- | --- |
| Thư mục | New File…, New Folder…, rồi Copy, Rename… | Java Class, Groovy Class, Kotlin Class/File, File, Package, package-info.java, rồi Copy, Rename… |
| Chỗ trống trong tab Files | New File…, New Folder… | 6 mục như trên, tạo ở thư mục của project |
| File | Không có mục tạo mới | Không có mục tạo mới |

- **Nhận ra project Java:** thư mục được bấm, hoặc một thư mục phía trên nó trong project, có `pom.xml`, `build.gradle(.kts)`, `settings.gradle(.kts)` hoặc file `.java`. Repo có cả backend lẫn frontend thì chỉ phần Java có menu này.
- **Class:** có sẵn dòng `package` và khung class. Gõ `order.Shop` thì tạo luôn package `order`. Gõ thừa đuôi `.java` cũng được.
- **Package:** gõ `com.example.shop` tạo đủ các cấp. Ngoài `src/*/java` (kotlin, groovy, scala) thì tạo đúng một thư mục theo tên đã gõ.
- **package-info.java:** tạo ngay, không hỏi tên; mờ đi khi thư mục không nằm trong package nào.
- Không ghi đè file nào.

Menu do plugin khai báo trong `plugin.json` (trường `new`), app chỉ vẽ và tạo file. App không chứa gì riêng cho Java.

## 3. Các file thay đổi

**work-noti**
- `src-tauri/src/plugins/manifest.rs`: đọc và kiểm tra trường `new`.
- `src-tauri/src/plugins/mod.rs`, `commands/plugins.rs`, `lib.rs`: lệnh đọc icon của các mục.
- `src-tauri/src/files.rs`, `commands/cli.rs`: tạo file kèm nội dung và các thư mục ở giữa; danh sách thư mục cho biết đường dẫn của nó.
- `src/cli/plugins/create.ts` (mới): tính package, tên và nội dung từ mẫu.
- `src/cli/plugins/api.ts`, `installed.ts`, `settings.ts`, `src/cli/api.ts`: kiểu dữ liệu, tìm plugin hợp với thư mục.
- `src/cli/files.ts`, `src/cli/app.ts`: menu ở chỗ trống, menu theo project.
- Test, `docs/plugins.md`, `README.md`, `docs/release-notes/0.5.1.md`.

**aio-plugins-java:** `plugin.json`, `icons/`, `README.md`.

**aio-plugins-guide:** `README.md`, `docs/03-plugin-json.md`.

## 4. Checklist

- [x] App
  - [x] Trường `new` và lệnh đọc icon, có test
  - [x] Tạo file kèm nội dung và thư mục ở giữa, có test
  - [x] Menu theo project, menu ở chỗ trống, bỏ mục tạo mới ở file, có test
  - [x] Tài liệu
- [x] Plugin Java
  - [x] Khai báo 6 mục và icon
  - [x] README, guide
- [x] Hoàn tất
  - [x] Chạy `npm run verify`
  - [x] Xem giao diện trên trình duyệt với `plugin.json` thật

## 5. Ý tưởng thêm (không làm nếu chưa yêu cầu)

- Chọn Interface, Record, Enum, Annotation khi tạo Java Class.
- Menu tương tự cho plugin Go.
- Phím tắt `Cmd+N` trong cây thư mục.
