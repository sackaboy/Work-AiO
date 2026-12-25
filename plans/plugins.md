# Plugin: lõi để cài thêm tính năng (0.3.0)

Bản này chỉ làm **lõi**. Plugin duy nhất đi kèm là **Curl**. Plugin Java, Go, theme… viết sau, ở repo riêng.

## 0. Giá trị cốt lõi

1. **Lõi nhỏ, plugin khai báo.** Plugin nói nó thêm gì trong `plugin.json`; lõi vẽ giao diện và chạy lệnh. Code của plugin không chạy trong trang của app.
2. **Tắt là tắt hẳn.** Không còn nút, menu, lệnh chạy ngầm. Dữ liệu người dùng vẫn giữ, bật lại là có.
3. **Người dùng thấy trước khi tin.** Trước khi cài, app hiện nguồn, phiên bản và mọi lệnh plugin có thể chạy. Cài đặt không chạy script nào của repo.
4. **Cài lại ra đúng bản đó.** Giống Go module: địa chỉ là đường dẫn repo, phiên bản là git tag, app ghi lại commit.
5. **Plugin hỏng không làm hỏng app.** Manifest sai hoặc lệnh lỗi thì chỉ plugin đó báo lỗi.
6. **API có phiên bản.** `"api": 1`. Plugin cần API mới hơn thì app từ chối và nói rõ lý do.

## 1. Hiện trạng

- Chưa có cơ chế plugin. Curl gắn thẳng vào `src/cli/app.ts`: panel (`RIGHT_VIEWS`), tab, nút ▶, hộp thoại đóng tab. Editor tự gọi `list_run_points` với mọi file `.java`, `.kt`.
- `src-tauri/src/endpoints.rs` dùng chung cho Curl và tìm kiếm `Shift Shift`, nên không thuộc plugin Curl.
- Menu là mảng viết ngay tại chỗ gọi `openMenu`; chưa có chỗ để thêm mục từ ngoài.
- Màu: biến CSS trong `cli.css`, nhưng terminal (`theme.ts`) và editor (`oneDark`, 3 chỗ) có màu riêng. File chỉ có một icon chung.
- Editor chưa hiện được lỗi code.
- `open_terminal` chỉ mở công cụ có sẵn (`Tool`), chưa chạy được lệnh khác.
- Cửa sổ Carson CLI chưa có Settings. Settings hiện có nằm ở cửa sổ Jira & Wiki, nơi hiện nội dung do người khác viết nên không được phép chạy chương trình.

## 2. Kết quả cuối cùng

**Settings → Plugins (cửa sổ Carson CLI)**
- Nút `⚙` mới trong Carson CLI. Đặt ở đây, không ở cửa sổ Jira & Wiki, vì cài plugin là cho phép chạy chương trình.
- Mỗi plugin một dòng: tên, mô tả, nguồn, phiên bản, công tắc bật/tắt. Plugin cài thêm có **Update** và **Remove**; plugin đi kèm thì không.
- Chọn theme và bộ icon đang dùng, mặc định là của app.

**Curl là plugin mặc định**
- Có sẵn và đang bật, người dùng cũ không thấy gì thay đổi.
- Tắt: mất nút Curl, nút ▶ và tab CarsonCurl; request đang chạy bị dừng; lệnh Curl phía Rust từ chối. Còn thay đổi chưa lưu thì hỏi trước.
- Request đã lưu vẫn còn. Tìm endpoint bằng `Shift Shift` vẫn chạy.

**Cài từ GitHub**
- Nhập `github.com/owner/repo` hoặc `github.com/owner/repo@v1.2.0`. Không ghi phiên bản thì lấy tag semver mới nhất; repo không có tag thì báo lỗi.
- App tải bằng `git`, đọc `plugin.json`, hiện nội dung và các lệnh; bấm **Install** mới cài. Update có lệnh thay đổi thì hỏi lại.
- Chỉ `https://github.com`. Từ chối symlink, file ngoài thư mục plugin, repo quá lớn. Không tải submodule, không chạy script.
- Nằm trong thư mục dữ liệu của app: `plugins/github.com/owner/repo`.

**`plugin.json` (api 1)**

| Mục | Plugin làm được | Lõi làm |
| --- | --- | --- |
| `themes` | Bộ màu cho giao diện, editor, terminal | Chỉ nhận tên màu đã biết và giá trị màu hợp lệ |
| `icons` | File SVG theo đuôi hoặc tên file | Hiện như ảnh, nên SVG không chạy được script |
| `commands` | Lệnh loại `run`, `debug`, `task` | Chạy trong tab terminal của project |
| `menus` | Đưa lệnh vào menu của project, file, code hoặc tab | Hiện khi loại file khớp |
| `checks` | Lệnh kiểm tra code và mẫu để đọc lỗi | Gạch chân lỗi trong editor |
| `panels` | Panel mới bên phải, như Curl | Trang riêng trong khung cách ly (chặng 4) |

- Lệnh là danh sách tham số, ví dụ `["go", "run", "${file}"]`, không ghép thành chuỗi shell. Biến: `${project}`, `${file}`, `${line}`, và `${plugin}` để gọi script nằm trong plugin.
- **Manual run**: chọn từ menu. **Auto run**: `checks` chạy khi lưu file, nhưng mặc định tắt; bật theo từng project, vì lệnh build có thể chạy code của project.
- **Debug** ở bản này mở trình debug dòng lệnh (`dlv`, `jdb`) trong terminal. Breakpoint bấm ngay trong editor cần giao thức DAP, là một tính năng lớn riêng, xem mục 5.

**An toàn**
- Lệnh của plugin chạy với quyền của người dùng như mọi chương trình khác. Lõi không cách ly được chúng, nên màn hình cài đặt nói rõ điều này.
- Giao diện chỉ gửi id của lệnh. Rust tự đọc lệnh từ manifest đã cài và kiểm tra plugin đang bật.
- Chỉ cửa sổ `cli` gọi được các lệnh plugin.

## 3. Các file thay đổi

**Rust**
- `src-tauri/migrations/014_plugins.sql` (mới), `src/repository.rs`: bảng plugin (id, bật/tắt).
- `src-tauri/migrations/015_installed_plugins.sql` (mới): phiên bản, commit của từng tag, dữ liệu của panel. Theme, icon và project bật auto run nằm trong `localStorage` như các tùy chọn khác của Carson CLI.
- `src-tauri/src/plugins/` (mới): `mod.rs` (danh sách, plugin đi kèm, bật/tắt), `manifest.rs` (đọc và kiểm tra `plugin.json`), `install.rs` (địa chỉ, tag, tải, cập nhật, gỡ), `run.rs` (điền biến, chạy lệnh và `checks`, đọc lỗi), `page.rs` (trang của panel).
- `src-tauri/src/commands/plugins.rs` (mới), `commands/mod.rs`, `lib.rs`: lệnh cho giao diện.
- `src-tauri/src/commands/curl.rs`: từ chối khi Curl tắt, sau bước kiểm tra cửa sổ.
- `src-tauri/src/terminal.rs`: mở terminal với một lệnh của plugin.
- `src-tauri/src/git_branches.rs`: cho module plugin dùng chung phần chạy git và đọc output có giới hạn.
- `src-tauri/src/commands/cli.rs`: tách phần gửi output của terminal để dùng chung.
- `src-tauri/tests/plugins_test.rs`, `tests/plugins_install_test.rs` (mới), `tests/cli_window_test.rs`, `tests/navigation_test.rs`: test.

**Frontend**
- `src/cli/plugins/` (mới): `api.ts`, `registry.ts` (panel, menu, nút trong editor của plugin đang bật), `settings.ts` (hộp thoại Settings), `look.ts` (áp màu và icon), `installed.ts` (menu, lệnh, `checks`), `panel.ts` (khung cách ly).
- `src/cli/curl/plugin.ts` (mới): chuyển phần Curl trong `app.ts` sang đây, giữ nguyên hành vi.
- `src/cli/app.ts`, `api.ts`, `tabs.ts`, `files.ts`: lấy panel, menu, icon từ registry; nút `⚙`; tab chạy lệnh plugin không bị tính là agent.
- `src/cli/editor.ts`, `terminal.ts`, `theme.ts`, `curl/pane.ts`, `database/consoleTab.ts`: màu lấy từ một chỗ; bật/tắt ▶ và lỗi code không phải mở lại file.
- `src/cli/cli.css`: Settings, icon, gạch chân lỗi.
- `src/__tests__/cliPlugins.test.ts`, `src/__tests__/cliInstalledPlugins.test.ts` (mới): test giao diện.
- `package.json`: khai báo `@codemirror/lint`.

**Tài liệu và phiên bản**
- `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`: 0.3.0.
- `README.md`, `docs/plugins.md` (mới, tiếng Anh): cách dùng và cách viết plugin.

## 4. Checklist

- [x] **Chặng 1: registry, Settings và Curl**
  - [x] Test trước: bật/tắt, giữ dữ liệu, từ chối lệnh khi tắt
  - [x] Bảng plugin, danh sách, bật/tắt
  - [x] Nút `⚙` và mục Plugins
  - [x] Chuyển Curl thành plugin; toàn bộ test Curl cũ vẫn qua mà không sửa
- [x] **Chặng 2: manifest và cài từ GitHub**
  - [x] Đọc, kiểm tra `plugin.json` và phiên bản API
  - [x] Cài, cập nhật, gỡ; test bằng repo git tạm trên máy
  - [x] Màn hình xác nhận nguồn, phiên bản và lệnh
  - [x] Thử với một repo GitHub thật: tải được, từ chối vì không có `plugin.json`
  - [ ] Cài trọn vẹn một plugin thật từ GitHub (chưa có repo plugin nào)
- [x] **Chặng 3: các điểm mở rộng**
  - [x] Theme và icon
  - [x] Lệnh và menu
  - [x] `checks`: đọc lỗi, gạch chân, auto run theo project
  - [x] Thử bằng plugin mẫu trong thư mục test (không phát hành)
- [x] **Chặng 4: panel của plugin**
  - [x] Thử trước: khung cách ly không gọi được lệnh Tauri. Không chặn được thì dừng và báo lại
  - [x] Panel, lưu dữ liệu riêng của plugin, gọi lệnh đã khai báo
  - [x] Chặn WebRTC, vì CSP không quản được nó (đo trên app thật: trước 8 gói tin, sau 0)
  - [ ] Còn hở: `<link rel="preconnect">` vẫn mở kết nối trống tới máy chủ mà trang chọn
- [x] **Hoàn tất**
  - [x] Đổi phiên bản, `README.md`, `docs/plugins.md`
  - [x] `npm run verify`; thử bản build riêng với plugin mẫu
  - [ ] Dùng thử trên app cài thật

## 5. Ý tưởng thêm (không làm nếu chưa yêu cầu)

- Debug với breakpoint, biến và call stack trong editor (DAP).
- Language server (LSP) cho lỗi code và gợi ý khi đang gõ, không cần lưu.
- DB, Git và Notes cũng thành plugin tắt được.
- Theme cho cửa sổ Jira & Wiki và Carson Notes.
- Danh sách plugin để tìm trong app; GitLab nội bộ; plugin phụ thuộc plugin khác.
