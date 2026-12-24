# DB: công cụ cơ sở dữ liệu kiểu IntelliJ

## 1. Hiện trạng

- Bên phải có ba nút **Files**, **Changes**, **Git** (`RIGHT_VIEWS` trong `src/cli/app.ts`), đều theo giao diện `SidePanel`. Thêm một panel mới không phải đổi cấu trúc.
- Tab ở giữa nhận được nội dung bất kỳ (terminal, file, lịch sử chat), nên bảng dữ liệu và console mở được thành tab.
- App chưa kết nối được tới DB nào. `rusqlite` chỉ dùng cho dữ liệu của app.
- IntelliJ trên máy đang dùng **MySQL** (5.7, 8.4, Aurora), **Redis** và **MongoDB**. Nó tải driver JDBC do chính hãng phát hành trên Maven Central, riêng Redis và MongoDB lấy từ `download.jetbrains.com`.
- Driver JDBC cần Java. Máy đã có Java 17, 21, 25.
- `src/cli/reorder.ts` đã có sẵn để kéo thả đổi thứ tự.

## 2. Kết quả cuối cùng

**Driver**
- Nút **Drivers** mở danh sách driver: tên, phiên bản, hãng phát hành, nguồn tải, dung lượng, trạng thái. Mỗi dòng có **Download** hoặc **Remove**.
- Chỉ tải qua HTTPS từ nguồn chính thống, phiên bản cố định:

| DB | Driver | Hãng | Nguồn |
| --- | --- | --- | --- |
| MySQL, Aurora MySQL | `com.mysql:mysql-connector-j` | Oracle | Maven Central |
| MariaDB | `org.mariadb.jdbc:mariadb-java-client` | MariaDB | Maven Central |
| PostgreSQL | `org.postgresql:postgresql` | PostgreSQL | Maven Central |
| Oracle | `com.oracle.database.jdbc:ojdbc11` | Oracle | Maven Central |
| SQL Server | `com.microsoft.sqlserver:mssql-jdbc` | Microsoft | Maven Central |
| Redis (chặng 3) | `redis-jdbc-driver` | JetBrains | `download.jetbrains.com` |
| MongoDB (chặng 4) | `mongo-jdbc-standalone` | JetBrains | `download.jetbrains.com` |

- Mã SHA-256 của từng driver nằm sẵn trong app. File tải về sai mã thì bị xóa và báo lỗi, không bao giờ được chạy.
- Driver nằm trong thư mục dữ liệu của app, chỉ tải khi người dùng bấm. Tạo DB group mà chưa có driver thì app mời tải.

**DB group → connection theo môi trường (panel DB bên phải)**
- **DB group** là thư mục lớn: tên DB, loại DB (quyết định driver), mô tả. Mở ra và thu lại được, app nhớ trạng thái.
- Trong group là các **connection**. Mỗi connection **bắt buộc có tên môi trường** (dev, qa, staging, production…), không trùng trong cùng group; kèm host, port, user, mật khẩu, database, tham số thêm (ví dụ `sslMode=REQUIRED`) và nút **Test connection**.
- Kéo thả để đổi thứ tự các group, và thứ tự các connection trong một group. Thứ tự được lưu lại.
- Group thuộc project đang chọn, có ô **Show in all projects**. Gỡ project khỏi Carson thì group chuyển thành dùng chung, không mất.
- Mở connection: schema → bảng/view → cột, khóa, index. Chỉ tải khi mở nhánh. Có ô lọc theo tên bảng.

**Tab dữ liệu (bấm đúp vào bảng)**
- 500 dòng mỗi trang, ô `WHERE` và `ORDER BY`, bấm tiêu đề cột để sắp xếp, `NULL` hiển thị riêng.
- Xem DDL (MySQL, MariaDB), sao chép ô hoặc dòng, xuất trang đang xem ra CSV.
- Tên tab ghi rõ môi trường, ví dụ `orders · production`.

**Tab console**
- Soạn SQL có tô màu và gợi ý tên bảng, cột. `Cmd+Enter` chạy câu lệnh tại con trỏ hoặc phần đang chọn.
- Kết quả hiện bên dưới, tối đa 500 dòng, kèm thời gian chạy. Có nút dừng câu lệnh.
- Nội dung console được giữ lại sau khi mở lại app.

**Pin tab DB**
- Chuột phải vào tab dữ liệu hoặc console → **Pin tab in all projects**. Tab nằm đầu tiên, có dấu 📌 và hiện ở mọi project.
- Bấm vào tab đã pin thì vẫn ở project hiện tại. Vẫn là cùng một tab, nên kết quả và câu SQL giữ nguyên.
- Chỉ mất khi **Unpin tab** (trở về project ban đầu) hoặc đóng. Gỡ project ban đầu khỏi Carson thì tab đã pin vẫn còn.
- Kéo thả đổi thứ tự được trong nhóm đã pin; tab thường không chen lên trước.

**An toàn**
- Chặng 1 **chỉ đọc hoàn toàn**, có ba lớp: chỉ nhận một câu lệnh đọc mỗi lần (`SELECT`, `SHOW`, `EXPLAIN`…), phiên được đặt read-only ở server, và luôn rollback sau mỗi câu.
- Chỉ cửa sổ `cli` gọi được các lệnh DB.
- Mật khẩu lưu ở bảng riêng trong SQLite của app, giống token Jira hiện tại, không gửi lại giao diện, không nằm trên dòng lệnh. Mật khẩu này **không được mã hóa** trên đĩa.

**Cách chạy driver**
- Mỗi connection đang mở có một tiến trình Java nhỏ (`Bridge.java`, có sẵn trong app) nạp driver đã tải. Rust gửi yêu cầu qua stdin và nhận JSON. Thoát Carson thì tiến trình này dừng theo.
- Cần JDK 17 trở lên. Không có thì app báo rõ.

## 3. Các file thay đổi

**Rust và Java**
- `src-tauri/bridge/Bridge.java` (mới): nạp driver, đọc cấu trúc, chạy và dừng câu lệnh.
- `src-tauri/migrations/009_databases.sql` (mới), `src-tauri/src/repository.rs`: bảng group, connection, mật khẩu.
- `src-tauri/src/database/` (mới): `engine.rs` (từng loại DB, tạo câu SQL, chặn lệnh ghi), `drivers.rs` (tải và kiểm tra driver), `store.rs` (lưu group và connection), `bridge.rs` (nói chuyện với Java), `mod.rs`.
- `src-tauri/src/commands/database.rs` (mới), `src-tauri/src/commands/mod.rs`, `src-tauri/src/lib.rs`: các lệnh cho giao diện, dừng Java khi thoát.
- `src-tauri/tests/database_test.rs` (mới), `src-tauri/tests/cli_window_test.rs`: test.

**Frontend**
- `src/cli/database/` (mới): `api.ts`, `panel.ts` (cây), `dialogs.ts` (group, connection, driver), `grid.ts`, `dataTab.ts`, `consoleTab.ts`.
- `src/cli/api.ts`, `src/cli/app.ts`, `src/cli/tabs.ts`: nút **DB** và hai loại tab mới.
- `src/cli/cli.css`: kiểu cho cây, lưới và console.
- `package.json`: khai báo trực tiếp `@codemirror/lang-sql` (đã có sẵn qua `@codemirror/language-data`).
- `src/__tests__/cliDatabase.test.ts` (mới): test giao diện.
- `README.md`: mô tả tính năng.

## 4. Checklist

- [x] **Chặng 1: driver, DB group, môi trường và xem dữ liệu (MySQL, MariaDB, PostgreSQL, Oracle, SQL Server)**
  - [x] Danh sách driver: tải, kiểm tra mã, gỡ
  - [x] DB group và connection: tạo, sửa, xóa, mở/thu, kéo thả thứ tự
  - [x] Test connection, cây cấu trúc
  - [x] Tab dữ liệu: phân trang, lọc, sắp xếp, DDL, sao chép, CSV
  - [x] Console: chạy, dừng, gợi ý tên, giữ nội dung
  - [x] Thử với MySQL 8.4, MySQL 5.7, PostgreSQL 17, MariaDB 11 thật, gồm chỉ đọc, tiếng Việt, ngày giờ, số lớn, BLOB
  - [ ] Thử với Oracle và SQL Server thật
- [x] **Pin tab DB ở mọi project**
  - [x] Test: đổi project, unpin, đóng, gỡ project, chỉ có ở tab DB
- [ ] **Chặng 2: sửa dữ liệu**
  - [ ] Ô **Read-only** cho từng connection, mặc định bật
  - [ ] Sửa ô, thêm, xóa dòng, Submit và Revert trong một transaction; bảng không có khóa chính thì chỉ xem
  - [ ] Xác nhận câu lệnh nguy hiểm: `UPDATE`/`DELETE` không có `WHERE`, `DROP`, `TRUNCATE`
- [ ] **Chặng 3: Redis**
  - [ ] Duyệt key bằng `SCAN` (không dùng `KEYS`), xem giá trị theo kiểu, TTL
  - [ ] Console chạy lệnh Redis, chỉ cho lệnh đọc khi Read-only
- [ ] **Chặng 4: MongoDB**
  - [ ] Cây database → collection → index, xem document có lọc và phân trang, console
- [ ] **Hoàn tất mỗi chặng**
  - [ ] Cập nhật `README.md`, chạy `npm run verify`
  - [ ] Dùng thử trên app đã build

## 5. Ý tưởng thêm (không làm nếu chưa yêu cầu)

- Mở lại tab đã pin sau khi khởi động lại app.
- Chọn phiên bản driver, thêm driver từ file `.jar` riêng.
- Nhân bản connection sang môi trường khác; tô màu theo môi trường.
- Nhập kết nối từ `.idea/dataSources.xml` (không có mật khẩu, phải nhập lại).
- SSH tunnel, đăng nhập Aurora bằng IAM.
- SQLite, H2, ClickHouse và các DB khác.
- Sơ đồ quan hệ bảng, so sánh cấu trúc giữa hai môi trường, import CSV.
