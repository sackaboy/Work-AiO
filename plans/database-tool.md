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
| Redis | `redis.clients:jedis` (kèm `slf4j-api`) | Redis | Maven Central |
| MongoDB | `org.mongodb:mongodb-driver-sync` (kèm `mongodb-driver-core`, `bson`) | MongoDB | Maven Central |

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

**Sửa dữ liệu (chặng 2: MySQL, MariaDB, PostgreSQL)**
- Mỗi connection có ô **Read-only**, mặc định bật. Tắt đi mới sửa được, và nhãn môi trường chuyển sang màu đỏ. Oracle và SQL Server vẫn chỉ đọc.
- Trong tab dữ liệu: bấm đúp để sửa ô, đặt `NULL`, thêm dòng, xóa dòng. Thay đổi được tô màu và chỉ nằm trong tab.
- **Submit** cho xem trước câu SQL rồi ghi tất cả trong một transaction; một dòng lỗi thì không ghi gì. **Revert** để bỏ. Đóng tab, đổi filter, sắp xếp hay sang trang khi còn sửa dở thì app hỏi trước.
- Chỉ ghi cột đã sửa, tìm dòng theo khóa: khóa chính, hoặc unique index có mọi cột `NOT NULL`. **Không có cả hai thì chỉ xem.**
- Trước khi ghi, app khóa dòng và so với giá trị đang hiện. Người khác đã đổi thì báo xung đột, không ghi đè. Mỗi thay đổi phải trúng đúng 1 dòng, nếu không thì rollback.
- Ô chỉ hiện một phần (text quá dài, BLOB) thì không sửa được.

**Console có transaction (chặng 2)**
- Thay đổi nằm trong một transaction qua nhiều câu lệnh, cho đến khi bấm **Commit** hoặc **Rollback**. Đóng tab khi chưa commit thì app hỏi.
- Nút Commit và Rollback luôn hiện khi được phép ghi, nhưng chỉ bấm được khi server báo có thay đổi thật (hoặc đang giữ khóa dòng). Câu lệnh không trúng dòng nào, hay gọi hàm và thủ tục chỉ đọc, thì nút vẫn mờ.
- `UPDATE`/`DELETE` không có `WHERE`, `DROP`, `TRUNCATE` phải xác nhận. MySQL và MariaDB tự commit với lệnh DDL, app báo trước điều này nếu còn thay đổi chưa commit.
- Mất kết nối khi chưa commit thì app báo rõ, không lặng lẽ nối lại.

**Redis (chặng 3)**
- Cây: connection → `db0`, `db3`… → **All keys**. Key không nằm trong cây vì có thể tới hàng triệu.
- **All keys**: key, kiểu, thời gian còn lại, kích thước, đoạn đầu của chuỗi; lọc bằng mẫu `MATCH`. Đọc bằng `SCAN` (không dùng `KEYS`), mỗi trang dừng sau 5 giây nếu ít key khớp.
- Bấm đúp vào key để mở tab riêng: hash, list, set, zset, stream, string, JSON, có phân trang.
- Key là byte bất kỳ (như key Java serialize) vẫn hiện và mở đúng.

**MongoDB (chặng 4)**
- Cây: connection → database → collection, view → index. **View details** có dung lượng, tùy chọn và index.
- Tab collection: mỗi trường một cột, lọc bằng `{…}`, bấm tiêu đề để sắp xếp.
- Console nhận câu lệnh kiểu mongosh nhưng **không chạy JavaScript**: app tự tách câu lệnh, chỉ nhận phương thức đã biết, tham số do thư viện BSON đọc. Nhờ vậy Read-only mới chặn chắc được. Vì lý do này không dùng driver JDBC của JetBrains như dự định ban đầu.
- **Stop** dừng câu lệnh ngay trên server (`killSessions`).

**Chung cho Redis và MongoDB**
- Không có Commit: lệnh ghi có hiệu lực ngay, chỉ ghi được trong console. Lệnh có thể xóa hoặc đổi tất cả thì hỏi trước.
- Read-only: Redis chỉ nhận lệnh trong danh sách lệnh đọc; MongoDB chỉ nhận phương thức đọc, không nhận `$out` và `$merge`.

**An toàn**
- Mật khẩu bị che trong mọi thông báo lỗi. Có server lặp lại nguyên lệnh đăng nhập khi từ chối.
- Connection Read-only có ba lớp: chỉ nhận một câu lệnh đọc mỗi lần (`SELECT`, `SHOW`, `EXPLAIN`…), phiên được đặt read-only ở server, và luôn rollback sau mỗi câu.
- Chỉ cửa sổ `cli` gọi được các lệnh DB.
- Mật khẩu lưu ở bảng riêng trong SQLite của app, giống token Jira hiện tại, không gửi lại giao diện, không nằm trên dòng lệnh. Mật khẩu này **không được mã hóa** trên đĩa.

**Cách chạy driver**
- Mỗi connection đang mở có một tiến trình Java nhỏ (`Bridge.java`, có sẵn trong app) nạp driver đã tải. Rust gửi yêu cầu qua stdin và nhận JSON. Thoát Carson thì tiến trình này dừng theo.
- Cần JDK 17 trở lên. Không có thì app báo rõ.

## 3. Các file thay đổi

**Rust và Java**
- `src-tauri/bridge/Bridge.java` (mới): nạp driver, đọc cấu trúc, chạy và dừng câu lệnh.
- `src-tauri/migrations/009_databases.sql`, `010_database_changes.sql` (mới), `src-tauri/src/repository.rs`: bảng group, connection, mật khẩu, quyền ghi.
- `src-tauri/src/database/` (mới): `engine.rs` (từng loại DB, tạo câu SQL, chặn lệnh ghi), `drivers.rs` (tải và kiểm tra driver), `changes.rs` (thay đổi trên bảng), `store.rs` (lưu group và connection), `bridge.rs` (nói chuyện với Java), `mod.rs`.
- `src-tauri/src/commands/database.rs` (mới), `src-tauri/src/commands/mod.rs`, `src-tauri/src/lib.rs`: các lệnh cho giao diện, dừng Java khi thoát.
- `src-tauri/tests/database_test.rs` (mới), `src-tauri/tests/cli_window_test.rs`: test.

**Frontend**
- `src/cli/database/` (mới): `api.ts`, `panel.ts` (cây), `dialogs.ts` (group, connection, driver), `grid.ts`, `draft.ts` (thay đổi chưa ghi), `dataTab.ts`, `consoleTab.ts`.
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
- [x] **Chặng 2: sửa dữ liệu (MySQL, MariaDB, PostgreSQL)**
  - [x] Ô **Read-only** cho từng connection, mặc định bật
  - [x] Sửa ô, thêm, xóa dòng, xem trước SQL, Submit và Revert
  - [x] Tìm dòng theo khóa, báo xung đột, chỉ xem khi không có khóa
  - [x] Console: transaction qua nhiều câu lệnh, Commit và Rollback
  - [x] Xác nhận câu lệnh nguy hiểm
  - [x] Thử với MySQL 8.4, MySQL 5.7, PostgreSQL 17, MariaDB 11 thật
- [x] **Sửa theo code review (2026-12-24)**
  - [x] Tab cũ không ghi được sang server khác sau khi sửa connection (số phiên bản, migration 11)
  - [x] DDL lỗi vẫn commit ngầm: app báo đúng trạng thái; `ROLLBACK` báo phần không hoàn tác được
  - [x] Bảng không có transaction (MyISAM) thì chỉ xem
  - [x] Giữ nguyên CRLF; phân biệt `NULL`, chuỗi rỗng và chữ `NULL` khi nhập
  - [x] Read-only: hiểu `E'…'`, comment lồng nhau, `$` trong tên, nhiều lệnh không có `;` của SQL Server; PostgreSQL chặn ghi ở cấp phiên
  - [x] `WHERE` trong subquery không được tính; hàm có ghi trong `SELECT` thì chờ Commit
  - [x] Hỏi trước khi Disconnect hoặc sửa connection làm mất thay đổi; khóa bảng khi đang ghi
  - [x] Phân trang theo khóa; giới hạn bộ nhớ và thời gian chạy; cảnh báo khi xuất giá trị bị cắt; chặn công thức trong CSV
  - [x] Tên DB, môi trường, server và quyền ghi hiện ở góc phải phía trên, dưới hàng tab
  - [x] Commit chỉ bấm được khi có thay đổi thật, đo bằng bộ đếm của phiên (MySQL, MariaDB) hoặc số transaction (PostgreSQL)
  - [x] Phát hiện thay đổi ở phần bị cắt khi xóa dòng; kiểm tra JSON trước khi gửi
- [x] **Xem chi tiết bảng (chỉ xem, không sửa cấu trúc)**
  - [x] Chuột phải vào bảng hoặc view → *View details*: cây columns, keys, foreign keys, indexes, checks, triggers, grants; thuộc tính bên phải; DDL bên dưới
  - [x] Đọc từ `information_schema` (MySQL, MariaDB) và `pg_catalog` (PostgreSQL) trong `database/details.rs`; Oracle và SQL Server chỉ có cột và index
- [x] **Nhật ký SQL ở cuối tab bảng và tab query**
  - [x] Mỗi lần đọc trang, đọc DDL hoặc Submit là một mục: giờ, câu SQL, kết quả hoặc lỗi; giữ 200 mục gần nhất trong tab
  - [x] Tab query: mỗi câu đã chạy, kể cả Commit và Rollback; câu phải xác nhận thì không hiện hai lần
- [x] **Chặng 3: Redis**
  - [x] Driver nhiều file jar; phần Java chung tách ra `Wire.java`
  - [x] Duyệt key bằng `SCAN`, xem giá trị theo kiểu, TTL, phân trang
  - [x] Console chạy lệnh Redis, chỉ cho lệnh đọc khi Read-only, hỏi trước lệnh nguy hiểm
  - [x] Thử với Redis 8 và Redis 5 thật
  - [ ] Thử với cluster và TLS
- [x] **Chặng 4: MongoDB**
  - [x] Cây database → collection → index, xem document có lọc, sắp xếp và phân trang
  - [x] Console kiểu mongosh, chặn ghi khi Read-only, hỏi trước lệnh nguy hiểm, dừng câu lệnh
  - [x] Thử với MongoDB 8 và MongoDB 5 thật
  - [ ] Thử với replica set và TLS
- [ ] **Hoàn tất mỗi chặng**
  - [ ] Cập nhật `README.md`, chạy `npm run verify`
  - [ ] Dùng thử trên app đã build

## 5. Ý tưởng thêm (không làm nếu chưa yêu cầu)

- Mở lại tab đã pin sau khi khởi động lại app.
- Chọn phiên bản driver, thêm driver từ file `.jar` riêng.
- Nhân bản connection sang môi trường khác; tô màu theo môi trường.
- Nhập kết nối từ `.idea/dataSources.xml` (không có mật khẩu, phải nhập lại).
- SSH tunnel, đăng nhập Aurora bằng IAM.
- Redis Cluster (tự đi theo node), MongoDB Atlas (`mongodb+srv`), sửa key và document ngay trên lưới.
- SQLite, H2, ClickHouse và các DB khác.
- Sơ đồ quan hệ bảng, so sánh cấu trúc giữa hai môi trường, import CSV.
