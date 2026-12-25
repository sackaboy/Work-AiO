# Plugin Java: `aio-plugins-java`

Tab **Java**: quản lý phiên bản Java, tự tìm cách khởi động ứng dụng, chạy và debug. Thêm kiểm tra lỗi cú pháp, và Cmd+Click mở được class của thư viện.

## 1. Hiện trạng

- Repo `aio-plugins-java` còn trống.
- App chỉ nhảy tới class có trong repo; class của thư viện thì chỉ hiện danh sách nơi dùng.
- Đã xem project mẫu: `stadium` (Spring Boot, 6 ứng dụng, Java 25), `myindie-api` (2 ứng dụng, có `mvnw`), `partners-sns-api` (Java 17), `partners-storee` (Spring Boot, Java 8), `partners-community` (WAR, Tomcat 9, Java 8). Mọi project đều dùng Maven và có cấu hình trong `.idea/workspace.xml`.
- Máy có 8 JDK trong `~/Library/Java/JavaVirtualMachines` và Tomcat 9.0.118 trong `~/Documents`.

## 2. Kết quả cuối cùng

### Java

- Tự tìm JDK: `~/Library/Java`, `/Library/Java`, Homebrew, SDKMAN, `~/.jdks`, và bản plugin đã tải.
- Tải JDK (Amazon Corretto 8 đến bản mới nhất), kiểm tra SHA-256, gỡ được bản đã tải. Lưu riêng, không đổi `java` mặc định của máy.
- Mỗi project tự chọn JDK theo `java.version` trong `pom.xml`, và đổi được bằng tay.

### Khởi động

- Tự tìm: class có `main`, Spring Boot, Quarkus (`quarkus:dev`), WAR trên Tomcat tìm thấy ở máy.
- Đọc trực tiếp cấu hình của IntelliJ: Spring Boot, Application, JUnit, Maven, Tomcat. Giá trị biến môi trường và VM options không bao giờ hiện ra trang hay log.
- **Smart run** chọn theo thứ tự: cấu hình chạy lần trước, cấu hình đang chọn trong IntelliJ, ứng dụng duy nhất hoặc phù hợp nhất. Từ menu của một file thì chọn theo file đó. Không bao giờ tự chọn profile `live`.
- **Debug:** chạy kèm cổng debug và mở `jdb` ở tab thứ hai. Đặt breakpoint từ menu của dòng code.
- Đổi được cho từng cấu hình: Spring profile, VM options, tham số, Maven profile.

### Code

- Kiểm tra cú pháp bằng trình biên dịch của Java, chỉ báo lỗi cú pháp nên không báo nhầm vì Lombok hay thư viện thiếu.
- Cmd+Click vào class, method của thư viện hoặc của JDK: mở mã nguồn nếu có, không thì dịch ngược. Tab chỉ đọc, và Cmd+Click tiếp được từ đó.

### App

- Điểm mở rộng chung `sources` trong `plugin.json`: một lệnh trả về mã nguồn của một tên không có trong project. App mở trong tab chỉ đọc.

## 3. File cần sửa

- `work-noti`: `manifest.rs` (kiểm tra `sources`), `plugins/api.ts`, `plugins/installed.ts` (hỏi plugin), `editor.ts` (chế độ chỉ đọc), `app.ts` (mở tab), test, `docs/plugins.md`.
- `aio-plugins-guide`: `docs/03`, `docs/05`, `docs/11`.
- `aio-plugins-java`: `plugin.json`, `panel/`, `scripts/` (tìm, tải JDK; chạy phần viết bằng Java), `src/` (đọc project, chọn cấu hình, chạy, kiểm tra cú pháp, tìm mã nguồn), `README.md`.

## 4. Việc cần làm

- [x] App
  - [x] Test, rồi thêm `sources` và tab chỉ đọc
  - [x] Tài liệu và guide
- [x] Plugin
  - [x] JDK: tìm, tải, gỡ, chọn cho project
  - [x] Tìm cách khởi động, đọc cấu hình IntelliJ, Smart run
  - [x] Chạy và debug: Java, Spring Boot, Quarkus, Tomcat, JUnit
  - [x] Kiểm tra cú pháp
  - [x] Mã nguồn của thư viện
  - [x] Tab Java
- [x] Kiểm tra
  - [x] Project mẫu tự dựng cho từng kiểu; với project thật chỉ đọc cấu hình, không khởi động ứng dụng
  - [x] Cài bằng code thật của app, chụp ảnh cho README

## 5. Ý tưởng, chưa làm

- Gradle, Kotlin, breakpoint ngay trong editor, lỗi kiểu dữ liệu khi lưu, sửa biến môi trường trong tab.
