# Editor: git blame, breakpoint, bookmark, Javadoc, và Java phản hồi ngay

Chạm vào ba repo: `work-noti`, `aio-plugins-java`, `aio-plugins-go`.

## 1. Hiện trạng

- Editor chưa có blame, bookmark, tiến/lùi, đóng tab bằng con lăn. Javadoc hiện thô.
- Breakpoint chỉ đặt được qua menu của đoạn code đang chọn, không thấy trong editor, và chỉ có tác dụng từ lần debug sau.
- Thu gọn code: Java đã gập được nhưng nút rất mờ; Go không gập được `struct` và `interface`.
- Kiểm tra Java chỉ chạy **sau khi lưu**, vì plugin đọc file từ đĩa. Không có gợi ý code.
- Mỗi lần kiểm tra hay Cmd+Click đều khởi động một JVM mới. Đo trên project thật (783 file): Cmd+Click 0,8 giây, kiểm tra 1,0 giây, gần như toàn bộ là khởi động.
- Khi Maven từng lỗi, **mỗi** Cmd+Click lại gọi Maven, tối đa 90 giây. Đây là lúc chậm nhất.

### Học được gì từ IntelliJ Community

- Kiểm tra lại 300 ms sau khi ngừng gõ (`DaemonCodeAnalyzerSettings`), trên nội dung đang mở chứ không phải trên đĩa.
- Tên class của thư viện nằm trong chỉ mục **trên đĩa**, không giữ trong RAM.
- Tác giả của một hàm là người có nhiều dòng nhất, kèm `+N` người khác, và `*` khi có dòng chưa commit (`VcsCodeVisionProvider`).
- Javadoc dựng hình bật/tắt được cho từng editor (`DocRenderManager`).

Chỉ học cách làm, không chép mã.

## 2. Kết quả cuối cùng

### Editor

- **Annotate with Git Blame:** menu chuột phải ở lề trái hoặc ở tab. Mỗi dòng hiện ngày và tác giả; rê chuột để xem commit.
- **Tác giả** hiện mờ ở cuối dòng khai báo của mỗi hàm, class. Tắt được trong `⚙` → *Editor*.
- **Breakpoint:** bấm vào lề trái, hoặc `Cmd+F8`. Đi theo code khi sửa. Với Java có tác dụng ngay cả khi đang debug; với Go thì từ lần debug sau.
- **Bookmark:** `F3` hoặc menu ở lề trái; `Cmd+F3` mở danh sách của project.
- **Thu gọn / mở ra:** nút rõ ràng cho hàm và class, Go gập được cả `struct` và `interface`; có thu gọn tất cả và mở tất cả.
- **Javadoc:** hiện đã dựng hình, cả HTML và Markdown (`///`). Code của thư viện thì bật sẵn; file của project thì bật bằng nút *Docs*. Đưa con trỏ vào thì hiện lại dạng thô để sửa.
- **`Cmd+[` / `Cmd+]`:** lùi và tiến giữa các nơi đã đến.
- **Con lăn chuột:** bấm vào tab để đóng, vẫn hỏi khi còn thay đổi chưa lưu.

### Java

- Lỗi hiện khoảng 0,3 giây sau khi ngừng gõ, không cần lưu.
- Gợi ý: thành viên sau dấu chấm, biến, hàm, class (tự thêm `import`), từ khóa và mẫu câu lệnh.
- Cmd+Click vào thư viện mở gần như ngay.

### RAM

- **Một** tiến trình Java dùng chung cho **mọi** project, chỉ chạy khi có file `.java` được mở, tự tắt sau 2 phút không dùng, và có trần heap 256 MB.
- Chỉ giữ thư viện của module đang dùng; nghỉ là trả lại. Danh sách class nằm trên đĩa.
- App không giữ bản sao nào của blame, lỗi hay gợi ý ngoài tab đang mở.

### Điểm mở rộng mới cho plugin

- `service`: một chương trình chạy lâu, mỗi dòng một câu hỏi JSON. Trả lỗi, gợi ý, mã nguồn thư viện. App tự bật, tự tắt.
- `breakpoints`: các loại file đặt được breakpoint; `${breakpoints}` là file danh sách do app ghi.

## 3. File cần sửa

### `work-noti`

- `src-tauri/src/git_blame.rs` (mới): đọc `git blame` cho nội dung đang mở.
- `src-tauri/src/plugins/breakpoints.rs` (mới): lưu breakpoint theo project.
- `src-tauri/src/plugins/service.rs` (mới): bật, hỏi, tắt chương trình chạy lâu.
- `src-tauri/src/plugins/manifest.rs`, `mod.rs`, `run.rs`, `commands/plugins.rs`, `commands/cli.rs`, `lib.rs`: nối các phần trên.
- `src/cli/blame.ts`, `marks.ts`, `bookmarks.ts`, `javadoc.ts`, `places.ts`, `plugins/service.ts` (mới): mỗi tính năng một file.
- `src/cli/editor.ts`, `app.ts`, `tabs.ts`, `api.ts`, `plugins/api.ts`, `plugins/installed.ts`, `plugins/settings.ts`, `cli.css`: gắn vào giao diện.
- Test ở cả hai phía, `docs/plugins.md`, `README.md`.

### `aio-plugins-java`

- `src/Service.java`, `src/Completion.java`, `src/Names.java` (mới): vòng hỏi đáp, gợi ý, chỉ mục class trên đĩa.
- `src/Syntax.java`, `src/Sources.java`: dùng lại bộ đọc thư viện, nhận nội dung chưa lưu, không gọi Maven lặp lại.
- `src/Debugger.java`: đọc breakpoint của app, cập nhật khi đang debug.
- `plugin.json`, `scripts/java.sh`, `panel/`, `README.md`, `tests/`.

### `aio-plugins-go`

- `src/debug.go`, `src/main.go`, `plugin.json`, `README.md`: đọc breakpoint của app.

### `aio-plugins-java-maven`

- Không phải sửa: phần chậm nằm ở cách plugin Java gọi Maven.

## 4. Việc cần làm

- [x] Rust
  - [x] Blame, breakpoint, kèm test
  - [x] `service`: bật, hỏi, hết giờ, tự tắt, tắt theo plugin, kèm test
- [x] Editor
  - [x] Blame và tác giả
  - [x] Breakpoint, bookmark, nút thu gọn
  - [x] Javadoc
  - [x] Tiến/lùi, con lăn chuột
  - [x] Lỗi khi gõ và gợi ý từ `service`
- [x] Plugin Java
  - [x] `service`: lỗi, mã nguồn, gợi ý
  - [x] Breakpoint sống khi đang debug
  - [x] Đo lại thời gian và RAM trên project thật
- [x] Plugin Go: breakpoint của app
- [x] Hoàn tất
  - [x] Debug thử thật một chương trình Java và một chương trình Go
  - [x] Xem giao diện thật
  - [x] `docs/plugins.md`, `README.md`, toàn bộ test

Đo lại trên project thật (783 file), khi tiến trình đã chạy:

| | Trước | Sau |
| --- | --- | --- |
| Cmd+Click vào thư viện | 0,8 giây | khoảng 0,09 giây |
| Kiểm tra lỗi | 1,0 giây, sau khi lưu | khoảng 0,12 giây, sau khi ngừng gõ 0,3 giây |
| Gợi ý | không có | khoảng 0,1 giây |

RAM của tiến trình Java: khoảng 300 MB lúc gõ liên tục, 224 MB lúc nghỉ, 0 sau 2 phút không dùng. Lần hỏi đầu tiên mất 1 đến 2 giây.
Project có hơn 300 file chưa compile lại thì chỉ kiểm tra cú pháp, và nhắc compile một lần.

## 5. Ý tưởng, chưa làm

- Tô dòng đang dừng khi debug, xem biến ngay trong editor thay cho `jdb`.
- Gợi ý và kiểm tra khi gõ cho Go (qua `gopls`), Kotlin, Gradle.
- Đổi tên, tự sinh hàm, sửa nhanh cho lỗi.
