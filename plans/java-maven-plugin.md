# Plugin Maven: `aio-plugins-java-maven`

Một tab **Maven** nằm bên trái tab **Files**: tìm Maven đang có trên máy, tải thêm phiên bản, và chạy các lệnh Maven thường dùng cho project đang mở.

## 1. Hiện trạng

- Repo `aio-plugins-java-maven` còn trống. Guide có mẫu `examples/java-maven`, nhưng chỉ là lệnh trong menu và kiểm tra lỗi, không có tab.
- App 0.3.0 thiếu hai thứ mà plugin này cần:
  - **Vị trí tab:** nút của plugin luôn đứng sau Files, Changes, Git, DB, Curl.
  - **Chạy lệnh lâu từ panel:** panel chỉ chạy lệnh ngầm được, tối đa 2 phút và chỉ thấy kết quả khi xong. `install`, `deploy` thường lâu hơn và cần xem log trực tiếp.
- Đã kiểm tra: Maven Central có file tải kèm checksum cho cả bản cũ lẫn mới (bản cũ như 3.6.3 chỉ có SHA-1, bản mới có SHA-512).

## 2. Kết quả cuối cùng

### Tab Maven

- **Chọn Maven:** danh sách mọi bản tìm thấy, kèm phiên bản và nguồn. Mặc định *Auto*: dùng `mvnw` nếu project có, không thì `mvn` trong `PATH`. Lựa chọn lưu riêng cho từng project.
- **Tự tìm ở:** `mvnw` của project, `PATH`, Homebrew, SDKMAN, `~/.m2/wrapper/dists`, `/opt` và `/usr/local`, IntelliJ, và các bản plugin đã tải.
- **Tải phiên bản:** chọn từ danh sách lấy ở Maven Central (ẩn alpha, beta, rc), kiểm tra checksum rồi mới giải nén. Lưu ở `~/Library/Application Support/aio-maven/`, không đụng `PATH` hay Maven đang có. Gỡ được những bản do plugin tải.
- **Lệnh:** Load, Clean, Compile, Test, Package, Verify, Install, Deploy. Mỗi lệnh mở một tab terminal, xem log trực tiếp và dừng bằng `Ctrl+C`.
  - *Load* đọc lại `pom.xml` và tải thư viện.
  - *Deploy* đẩy lên kho chung, nên phải bấm xác nhận lần hai.
- **Giao diện:** cây như IntelliJ (boss yêu cầu sau khi xem bản đầu): Profiles, rồi từng project với Lifecycle, Plugins, Dependencies, Repositories và các module con. Bấm đúp để chạy.
- **Project con:** mọi `pom.xml` trong repo đều được nhận ra, kể cả project không nằm trong `<modules>`.
- **Tùy chọn:** profile, bỏ qua test. Module được chọn ngay trên cây.
- Project không có `pom.xml` thì tab nói rõ như vậy.
- Các lệnh chính cũng có trong menu chuột phải của project.

### App

- `"first": true` ở `panels`: nút đứng trước **Files**.
- Panel có thêm lệnh `open`: mở một lệnh của chính plugin đó trong tab terminal. Vẫn chỉ là các lệnh đã khai báo và đã hiện ra khi cài. Trang gửi kèm được một đoạn chữ cho biến `${input}`, luôn là một tham số và không bao giờ là tên chương trình.

## 3. File cần sửa

### `work-noti` (nhánh `feat/plugins`)

- `src-tauri/src/plugins/manifest.rs`: thêm trường `first` cho panel.
- `src/cli/plugins/api.ts`, `installed.ts`: đọc `first`, chuyển yêu cầu mở lệnh tới tab terminal.
- `src/cli/plugins/panel.ts`: thêm phương thức `open`.
- `src/cli/app.ts`: xếp panel có `first` trước Files.
- `src-tauri/tests/plugins_install_test.rs`, `src/__tests__/cliInstalledPlugins.test.ts`: test cho hai phần trên.
- `docs/plugins.md`: mô tả `first` và `open`.

### `aio-plugins-guide` (`main`)

- `docs/03-plugin-json.md`, `docs/07-panels.md`, `examples/todo-panel/panel/bridge.js`: thêm `first` và `open`.

### `aio-plugins-java-maven` (`main`)

- `plugin.json`: panel, các lệnh, menu.
- `panel/`: trang của tab (`index.html`, `style.css`, `app.js`, `bridge.js`).
- `scripts/find.sh`: tìm các bản Maven và đọc `pom.xml`.
- `scripts/versions.sh`, `download.sh`, `remove.sh`: danh sách, tải, gỡ phiên bản.
- `scripts/choose.sh`: lưu lựa chọn của project.
- `scripts/mvn.sh`: chạy một lệnh với Maven và tùy chọn đã chọn.
- `README.md`: cài đặt, cách dùng, plugin chạy và tải những gì (tiếng Anh, kèm ảnh).

## 4. Việc cần làm

- [x] App
  - [x] Viết test trước cho `first` và `open`
  - [x] Thêm `first` và `open`
  - [x] Cập nhật `docs/plugins.md` và guide
- [x] Script của plugin
  - [x] Tìm Maven trên máy, đọc module và profile
  - [x] Liệt kê, tải có kiểm tra checksum, và gỡ phiên bản
  - [x] Lưu lựa chọn và chạy lệnh
- [x] Tab Maven
  - [x] Trang, trạng thái trống, lỗi, xác nhận Deploy
  - [x] Menu của project
- [x] Kiểm tra
  - [x] Project một module, nhiều module, đường dẫn có dấu cách, và project không có `pom.xml`
  - [x] Load trên project nhiều module chưa từng `install` (module phụ thuộc lẫn nhau)
  - [x] Checksum sai thì không cài; Deploy thử vào một thư mục tạm, không đụng kho thật
  - [x] Cài bằng code thật của app, chụp ảnh cho README

## 5. Ý tưởng, chưa làm

- Chọn JDK cho từng project.
- Đánh dấu lỗi biên dịch trong editor, chạy và debug Spring Boot, như mẫu của guide.
- Cây thư viện, ô nhập lệnh Maven tự do, hiện các bản alpha, beta, rc.
