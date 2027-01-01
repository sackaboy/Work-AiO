# Cmd+Click nhảy đúng nơi khai báo

Làm ở hai project: `work-noti` (app) và `aio-plugins-java` (plugin).

## 1. Hiện trạng

Ví dụ: `OrderStatus.PAID.equals(orderDto.getStatus())`: click `orderDto` không lên tham số của method, click `getStatus` không tới field `status`.

- **Plugin Java** dùng compiler nên biết chính xác tên dẫn tới đâu (khoảng 0,1 giây), nhưng trả `null` khi nơi đó nằm trong project. Nó cũng không biết cột được click, nên một dòng có hai tên giống nhau thì có thể chọn nhầm.
- **App** vì vậy phải đoán bằng `git grep` và regex:
  - Tham số của method, lambda, `for`, `catch` không được nhận là khai báo.
  - Field không có `private` (`@FieldDefaults`, `@Value`) bị coi là biến cục bộ, nên getter của Lombok không tìm ra.
  - `a.b().c()`, chuỗi `.builder()` xuống dòng và `A::b` bị coi là không có gì đứng trước, nên nhảy nhầm vào class đang mở.
  - Kiểu của biến lấy từ chỗ đầu tiên trong file có tên đó, kể cả khi thuộc method khác.
- App lấy kết quả của `git grep` nếu nó xong trước plugin, dù kém chính xác hơn.

## 2. Kết quả cuối cùng

- Click biến, tham số: nhảy tới khai báo đang có hiệu lực, ngay lập tức, không cần plugin (Java, TypeScript, JavaScript).
- Click method, field, class, constant trong file Java: plugin trả đúng file, dòng, cột.
- Method do Lombok sinh ra (`getX`, `isX`, `setX`, `withX`, builder): có method thật thì tới method, không thì tới field. `builder()`, `build()`, `log` tới class.
- Không có plugin, hoặc plugin chưa trả lời kịp: app đoán như trước, nhưng đã sửa các lỗi ở trên. Không chắc thì hiện danh sách thay vì nhảy bừa.
- App cũ với plugin mới, và app mới với plugin cũ, vẫn chạy như trước.

## 3. Các file thay đổi

`aio-plugins-java`:

- `src/Sources.java`: trả vị trí trong project khi app hỏi `places`; tìm theo cột; nhận cả khai báo và biến.
- `src/Lombok.java` (mới): thêm phần Lombok sinh ra vào code mà compiler đọc, không chạy Lombok, không đổi số dòng.
- `src/Compiler.java`: cho phép đọc code nguồn qua bước trên; bỏ qua `.jar` hỏng, vì chỉ một file như vậy làm compiler không đọc gì nữa.
- `src/Service.java`: chỉ chờ Maven khi tên nằm ở thư viện.
- `tests/ask.py`, `tests/check.sh`, `README.md`: test và hướng dẫn.

`work-noti`:

- `src/cli/navigation.ts`: nhận biết dấu chấm sau `)` và ở đầu dòng, `::`; thêm cột.
- `src/cli/declarations.ts` (mới): tìm khai báo của biến theo phạm vi bằng cây cú pháp của editor.
- `src/cli/app.ts`, `src/cli/plugins/api.ts`, `src/cli/plugins/installed.ts`: ưu tiên biến cục bộ, rồi plugin, rồi tìm kiếm; mở vị trí mà plugin trả về.
- `src-tauri/src/code_search.rs`: field không có modifier, kiểu của biến theo khai báo gần nhất.
- Test tương ứng, `README.md`.

- `docs/plugins.md`: mô tả `column`, `places` và câu trả lời mới của service.

## 4. Checklist

- [x] Plugin
  - [x] Trả vị trí trong project, tìm theo cột
  - [x] Lombok: getter, setter, with, builder, constructor, log
  - [x] Test
- [x] App
  - [x] Nhận đúng cái đứng trước dấu chấm
  - [x] Biến cục bộ và tham số theo phạm vi
  - [x] Ưu tiên plugin, rồi mới tới tìm kiếm
  - [x] Sửa phần đoán trong `code_search.rs`
  - [x] Test
- [x] Kiểm tra
  - [x] Click thử ngẫu nhiên trên project thật, so với Lombok thật
  - [x] `npm run verify`, `tests/check.sh`

## 5. Ý tưởng thêm (không làm nếu chưa được yêu cầu)

- `Option+F7` và `Cmd+Option+B` chính xác theo compiler thay vì theo tên.
- Danh sách chọn method khi có nhiều bản overload mà code đang sai cú pháp.
- Điều hướng chính xác cho Go bằng `gopls` trong `aio-plugins-go`.
