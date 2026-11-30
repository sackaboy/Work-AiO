# Kế hoạch triển khai màn chính và cài đặt thông báo Work Noti

> **Dành cho agent triển khai:** dùng `superpowers:executing-plans`, thực hiện từng chặng và cập nhật checkbox. Giữ cách triển khai Native trên `main` theo lựa chọn trước đó của người dùng. Tài liệu này là kế hoạch để duyệt, chưa cho phép bắt đầu thay đổi mã ứng dụng.

**Mục tiêu:** thay màn chào bằng giao diện macOS chuyên nghiệp, có các menu theo dõi ticket, bookmark theo thư mục và Settings chọn ngày giờ bắt đầu tính thông báo ticket mới được giao.

**Kiến trúc:** giữ Tauri 2 + Rust và frontend TypeScript/Vite hiện có. Rust quản lý MCP, SQLite, Keychain và lịch đồng bộ; frontend hiển thị state qua Tauri commands. Bổ sung phần tích hợp còn thiếu trước khi nối dữ liệu thật vào UI.

**Công nghệ:** Tauri 2.13, TypeScript, CSS, rusqlite, Keychain; dùng notification/opener chính thức của Tauri khi triển khai. Giữ lockfile, xác minh API của dependency tại chặng sử dụng.

**Đặc tả nguồn:** `docs/superpowers/specs/2026-11-30-work-noti-design.md`, yêu cầu bổ sung của người dùng về màn chính và Settings; phần “Thiết kế hành vi” dưới đây ghi cụ thể đề xuất để duyệt.

## Ràng buộc chung

- Ứng dụng macOS dùng local, nhẹ, không yêu cầu Apple Developer; giữ Rust/Tauri.
- Kế hoạch viết tiếng Việt; source, nhãn UI và tài liệu hướng dẫn app viết tiếng Anh theo quy ước hiện tại.
- Token chỉ ở Keychain; frontend chỉ nhập token mới và nhận trạng thái đã cấu hình. Không ghi token vào SQLite, log hoặc Git.
- Ticket, bookmark và Settings phải có persistence thật; dữ liệu mẫu chỉ dùng trong fixture kiểm thử.
- Chỉ đọc Jira/Confluence. Không thay đổi ticket, comment hoặc tài liệu từ app.
- Đồng bộ mặc định 300 giây và có Refresh thủ công.
- Giữ thay đổi đang có trong worktree; hiện `Cargo.toml` có diff thêm `features = []` sau lần build, không hoàn tác tùy tiện.
- Không coi các checkbox hoàn thành ở kế hoạch cũ là bằng chứng tính năng chạy end-to-end; kiểm tra theo tiêu chí mới bên dưới.

## Hiện trạng đã kiểm tra

| Phần | Hiện có | Còn thiếu để đáp ứng yêu cầu |
| --- | --- | --- |
| UI | `renderApp` chỉ hiển thị màn chào | Menu, ticket list, bookmark, Settings, trạng thái loading/error |
| MCP | `probe` khởi chạy tiến trình và gọi `tools/list` | `tools/call`, schema mapping, phân trang, vận hành khi mở bằng Finder |
| Jira/Confluence adapter | Kiểm tra capability dựa trên tên tool | Truy vấn dữ liệu thật, phân tích assignment history/comment/mention |
| Đồng bộ | `run_once` nhận danh sách event đã dựng sẵn, seed lần đầu và lưu fingerprint | Mốc thời gian, checkpoint theo nguồn, scheduler, notification và recovery |
| Bookmark | Validation và insert một bookmark | CRUD, folder tree, Tauri commands và UI |
| Settings | Lưu token Keychain, kiểm tra profile được truyền vào | Lưu profile không nhạy cảm, mốc theo dõi, bật/tắt notification và tải lại khi mở app |

## Thiết kế hành vi đề xuất để duyệt

### 1. Bố cục màn chính

Sidebar trái rộng khoảng 230 px, phía trên là Work Noti và tài khoản hiện tại. Nhóm menu ticket nằm trên danh sách bookmark; Settings cố định cuối sidebar.

```text
┌──────────────────────┬───────────────────────────────────────────┐
│ Work Noti            │ Assigned to me                 ↻ Refresh │
│ Carson               │ Last synced · Connection status          │
│                      ├───────────────────────────────────────────┤
│ WORKSPACE            │ Search tickets…         Status ▾ Sort ▾  │
│ ● Assigned to me     │ KEY      SUMMARY       STATUS   UPDATED  │
│   Created by me      │ … dữ liệu Jira thật …                    │
│   Activity           │                                         │
│                      ├───────────────────────────────────────────┤
│ BOOKMARKS      ＋ ⚙ │ Bookmarks                           ＋ Add│
│ ▾ Project A          │ Folder / Recent                         │
│   Sprint query       │ Jira issue · JQL · Wiki page             │
│ ▸ Wiki documents     │                                         │
│                      │                                         │
│ ⚙ Settings           │                                         │
└──────────────────────┴───────────────────────────────────────────┘
```

- **Assigned to me:** menu mặc định, hiện tất cả ticket hiện đang giao cho tài khoản Jira đã cấu hình. Mốc notification không giới hạn danh sách này. Có bộ lọc nhanh trạng thái và lựa chọn ẩn ticket đã hoàn tất; mặc định hiện ticket chưa hoàn tất, kèm lựa chọn All.
- **Created by me:** đề xuất cho cụm “các item được ghi”: hiện ticket do người dùng tạo, có bộ lọc Delegated để xem ticket giao cho người khác.
- **Activity:** các sự kiện assignment, progress, comment và wiki mention cùng trạng thái đã đọc. Badge số chưa đọc, không giả lập số liệu.
- **Bookmarks:** menu dưới nhóm ticket hiển thị hai cấp: cấp 1 là folder hoặc bookmark ở root; mở folder cấp 1 hiển thị các bookmark/folder con ở cấp 2, có thụt lề và icon theo loại. Chọn folder con cấp 2 mở nội dung trong vùng chính, không bung cấp 3 ở sidebar. Trên màn Assigned to me còn có khối bookmark gần đây bên dưới ticket list.
- Header có tiêu đề, số kết quả thực tế, Refresh và thời điểm đồng bộ gần nhất. Loading, chưa cấu hình, rỗng, offline và lỗi quyền là các trạng thái riêng.
- Khi chưa kết nối Jira: hiện hướng dẫn ngắn và nút Open Settings; không hiển thị ticket mẫu như dữ liệu thật.

### 2. Chi tiết danh sách ticket

- Mỗi dòng: issue key, summary, status, priority, assignee và updated time; có hành động Bookmark và Open in Jira.
- Chọn dòng mở phần xem nhanh chỉ đọc: mô tả, người tạo, người được giao, trạng thái, các comment tải được và link gốc. Nếu tool chỉ cung cấp danh sách thì nút Open in Jira vẫn hoạt động, phần chi tiết báo giới hạn.
- Search cục bộ trên các kết quả đã tải; nhãn phân biệt rõ bộ lọc cục bộ với JQL trên server.
- JQL bookmark thực thi ở Jira, có loading/error/phân trang và nút quay về Assigned to me.
- Nội dung Jira/wiki được coi là dữ liệu không tin cậy: render text hoặc HTML đã sanitize, không nội suy trực tiếp vào `innerHTML`.

### 3. Bookmark và folder

- Tạo, đổi tên, di chuyển và xóa folder; hỗ trợ folder lồng nhau, chặn di chuyển folder vào chính nó hoặc hậu duệ.
- Thêm/sửa/di chuyển/xóa bookmark; ba loại: Jira issue, Jira JQL, Confluence page. Cho lưu URL trang web HTTP(S) bất kỳ theo yêu cầu gốc, bằng loại `web_page` riêng.
- Modal Add bookmark gồm Title, Type, Target và Folder. Tự điền title/key khi thêm từ ticket; lưu JQL từ kết quả truy vấn được giữ nguyên nội dung.
- Xóa folder có nội dung phải có xác nhận và mô tả rõ: chuyển bookmark/folder con lên folder cha; không âm thầm xóa bookmark con.
- Sidebar hiển thị tối đa **2 cấp**; folder cấp 1 có chevron để thu gọn/mở rộng. Click chevron chỉ toggle, click tên folder mở danh sách vùng chính. Lưu trạng thái mở/đóng qua restart. Folder sâu hơn vẫn tồn tại và được quản lý trong màn Bookmarks, không bị xóa hoặc di chuyển chỉ vì giới hạn hiển thị sidebar.
- Nút bánh răng cạnh tiêu đề Bookmarks mở dialog **Customize bookmark menu**, cũng truy cập được từ Settings → Appearance → Bookmark menu.
- Dialog hiển thị preview hai cấp và cho sắp thứ tự cả folder lẫn bookmark: kéo thả trong cùng cấp/parent; nút Move up/Move down cho keyboard và người không muốn kéo thả. Folder di chuyển mang theo các mục con; không đổi parent khi reorder. Đổi parent dùng Move to… riêng.
- Thứ tự root và từng folder được lưu riêng. Save áp dụng toàn bộ thay đổi trong một transaction và cập nhật sidebar ngay; Cancel giữ nguyên thứ tự đã lưu. Khối Recent bookmarks ở dashboard tiếp tục theo lần sử dụng gần nhất, không bị đổi bởi thứ tự menu.
- Mục mới được thêm vào cuối danh sách cùng parent; mục chuyển folder được nối vào cuối folder đích. Migration giữ thứ tự hiển thị hiện có nếu xác định được; nếu chưa có order thì gán lần đầu ổn định theo ID, không tự sort lại mỗi lần mở app.
- Bookmark dữ liệu từ phiên trước phải hiện ngay cả khi Jira/Confluence đang offline.

### 4. Settings và mốc bắt đầu tính thông báo

Các nhóm Settings:

| Nhóm | Trường và hành vi |
| --- | --- |
| Connections | Username, endpoint Jira/Confluence; token mới; Save connection; Test connection; trạng thái kết nối |
| Notifications | `Notify about new assignments from` với bộ chọn ngày và giờ, hiển thị múi giờ; shortcut Now, Start of today, Custom |
| Notification types | Bật/tắt từng loại: New assignment, Delegated ticket progress, Comments, Wiki mentions |
| Sync | Chu kỳ theo phút, mặc định 5; tối thiểu 1, tối đa 60; Refresh now |
| System | Quyền notification macOS, Open notification settings, Run at login tùy chọn; mặc định tắt |

Quy tắc mốc thời gian:

1. UI nhận ngày giờ local và chuyển thành UTC RFC3339 trước khi lưu; hiển thị lại đúng local timezone, gồm offset để tránh nhầm.
2. Mặc định là thời điểm lưu thiết lập ban đầu. Ví dụ chọn 30/11 lúc 09:00 thì assignment trước 09:00 không thông báo, từ 09:00 trở đi đủ điều kiện.
3. Dựa trên **thời điểm assignment chuyển sang người dùng** trong Jira history/changelog, không dùng ngày tạo issue hoặc lần `updated` bất kỳ.
4. Issue tạo từ tuần trước nhưng vừa giao lúc 10:00 vẫn là assignment mới. Issue tạo hôm nay nhưng đã giao trước mốc không phát thông báo.
5. Giữ all assigned tickets trong menu theo bộ lọc hiển thị; mốc chỉ ảnh hưởng notification loại New assignment. Các loại còn lại mặc định theo dõi từ khi bật chúng, tránh suy diễn mốc assignment thành mốc chung.
6. Chọn mốc quá khứ: sau khi Save, chạy truy vấn lịch sử từ mốc đến hiện tại; ghi các event đủ điều kiện vào Activity, gửi một notification tổng hợp cho đợt dữ liệu cũ. Event mới sau đó được thông báo bình thường.
7. Chuyển mốc lùi về quá khứ: quét thêm khoảng thời gian mới, không phát lại event đã được đánh dấu xử lý. Chuyển mốc lên mới hơn: giữ Activity cũ, dừng các event chưa xử lý có timestamp trước mốc mới. Không xóa lịch sử.
8. Assignment có timestamp bằng mốc được tính; độ phân giải truy vấn server được bù bằng cửa sổ chồng lấn và lọc UTC chính xác ở Rust.
9. Cùng ticket bị giao đi rồi giao lại phải tạo event assignment mới theo ID lịch sử, không dedup chỉ bằng issue key.
10. Nếu MCP không cung cấp history/timestamp: UI hiển thị “Historical assignments unavailable”. Có thể theo dõi assignment mới quan sát được từ lần sync thành công đầu tiên; không tuyên bố đã quét đúng mốc quá khứ. Lần seed không báo cả tập ticket hiện có.
11. Mốc trong tương lai được phép lưu với trạng thái Scheduled; chưa gửi assignment notification trước mốc. Thời gian invalid bị chặn ở frontend và Rust.

### 5. Chất lượng giao diện

- Phong cách desktop gọn, sáng mặc định; nền xám nhạt, vùng nội dung trắng, accent indigo, đường phân cách mảnh và radius 10–12 px. Đây là đề xuất thiết kế, chưa phải lựa chọn màu được người dùng xác nhận.
- Dùng font hệ thống macOS, body 13–14 px, tiêu đề 22–26 px, spacing theo bước 4/8 px; icon SVG đồng nhất.
- Màu status có chữ đi kèm; focus ring rõ; label cho mọi input; hỗ trợ keyboard, Escape đóng dialog và trả focus về nút gọi.
- Hoạt động từ kích thước cửa sổ hiện có 880 × 560; bảng cuộn ngang khi cần, sidebar không che nội dung, khối bookmark không biến mất dưới danh sách dài.
- Không thêm framework UI lớn, hình trang trí AI hoặc dependency chỉ phục vụ animation.

## Review focus

- Cutoff sai timezone hoặc nhầm `created`/`updated` với assignment timestamp → kiểm thử chặng 1 và 4.
- Schema/transport MCP thực tế không giống giả định hiện tại → kiểm thử hợp đồng chặng 2, trạng thái degraded ở chặng 5.
- Sync lỗi một nguồn nhưng vẫn tăng checkpoint hoặc seed nguồn kia → checkpoint riêng và transaction ở chặng 4.
- Restart/đổi mốc làm gửi lại notification, mất event hoặc trộn hai tài khoản → scope identity, outbox và regression ở chặng 1, 4.
- Folder cycle, mất bookmark, nội dung summary có HTML/script → backend validation chặng 3 và UI escaping chặng 5.

## Chặng 1 — Hợp đồng dữ liệu và lưu Settings

**File:** sửa `src-tauri/src/models.rs`, `src-tauri/src/repository.rs`; thêm `src-tauri/src/settings.rs`, `src-tauri/src/commands/settings.rs`, `src-tauri/migrations/002_dashboard.sql`, `src-tauri/tests/settings_test.rs`.

**Interface:** `NotificationSettings { assignment_since_utc: String, poll_interval_seconds: u32, enabled_types: Vec<EventKind> }`; `get_settings() -> SettingsView`; `save_settings(input: SettingsInput) -> SettingsView`; profile chỉ lưu username/endpoint ở SQLite. `SourceScope` định danh account + endpoint + nguồn dữ liệu để tách checkpoint/dedup khi đổi tài khoản.

- [ ] Viết test settings round-trip sau khi mở lại SQLite; cutoff các múi giờ tương đương phải về cùng UTC; interval 60–3600 giây; invalid date bị từ chối.
- [ ] Chạy `cargo test --manifest-path src-tauri/Cargo.toml --test settings_test`; xác nhận RED đúng feature còn thiếu.
- [ ] Implement migration có version, typed settings và hai Tauri commands; giữ settings cũ/default khi upgrade; test đổi account không kế thừa checkpoint.
- [ ] Chạy lại test; yêu cầu PASS. Commit: `feat: persist notification cutoff and dashboard settings`.

## Chặng 2 — Hoàn thiện MCP và lấy dữ liệu ticket thật

**File:** sửa `src-tauri/src/mcp/client.rs`, `src-tauri/src/mcp/protocol.rs`, `src-tauri/src/adapters/jira.rs`, `src-tauri/src/adapters/confluence.rs`, `src-tauri/src/commands/config.rs`; mở rộng `src-tauri/tests/mcp_protocol_test.rs`, `src-tauri/tests/adapter_contract_test.rs`; thêm `src-tauri/tests/mcp_client_test.rs`.

**Interface:** `McpClient::list_tools`, `McpClient::call_read_tool`; `ToolDescriptor { name, input_schema }`; `JiraAdapter::{list_assigned, list_created, search_jql, assignment_history, get_issue}`; `Page<T> { items, next_cursor }`; chuẩn hóa `Ticket` và `AssignmentChange { history_id, issue_key, assignee_id, assigned_at_utc }`.

- [ ] Xác minh transport stdio của `mcp-remote` đang dùng và schema tool thực tế bằng discovery đọc; không mặc định Content-Length đã tương thích. Fixtures dùng JSON đã bỏ dữ liệu cá nhân/token.
- [ ] Viết test hợp đồng cho phân trang, framing chia nhỏ/gộp, timeout, lỗi tool và cleanup child khi mọi nhánh trả lỗi; fake process không cần credential thật. Chạy tests xác nhận RED.
- [ ] Implement JSON-RPC tương ứng transport thực tế, correlate response ID, deadline toàn request; chỉ gọi whitelist read tool đã map schema. Không phân loại capability chỉ dựa vào substring tên như hiện tại.
- [ ] Resolve Node/npx từ cấu hình/PATH đã lưu cho app mở bằng Finder; pin phiên bản `mcp-remote` được kiểm tra. Truyền secret qua cơ chế env/header mà phiên bản đó hỗ trợ, tránh token literal trong process arguments; redact lỗi trước khi trả frontend.
- [ ] Query đầy đủ ticket đang giao và ticket do người dùng tạo, history/comment/mention trong khả năng server. Thiếu history/mention phải trả capability flag và reason; không thay bằng mốc `updated` phỏng đoán.
- [ ] Run `cargo test --manifest-path src-tauri/Cargo.toml --test mcp_protocol_test --test mcp_client_test --test adapter_contract_test`; yêu cầu PASS. Commit: `feat: query jira tickets through validated mcp adapters`.

## Chặng 3 — CRUD bookmark/folder và mở URL/JQL

**File:** sửa `src-tauri/src/models.rs`, `src-tauri/src/repository.rs`, migration chặng 1; thêm `src-tauri/src/commands/bookmarks.rs`; mở rộng `src-tauri/tests/repository_test.rs`.

**Interface:** `Folder { id, name, parent_id, sort_order }`, `Bookmark { id, folder_id, kind, title, target, sort_order }`; commands `list_bookmarks`, `create_folder`, `rename_folder`, `move_folder`, `delete_folder`, `save_bookmark`, `move_bookmark`, `delete_bookmark`, `open_bookmark`. `save_bookmark` nhận ID optional để phân biệt thêm/sửa; JQL gọi adapter chặng 2. Thêm `MenuItemRef { kind: folder | bookmark, id }` để ID hai bảng không xung đột; `get_bookmark_menu() -> BookmarkMenuView` trả mixed siblings đúng order; `save_bookmark_menu_order(groups: Vec<MenuSiblingOrder>) -> BookmarkMenuView`, mỗi group gồm `parent_id` nullable và `ordered_items: Vec<MenuItemRef>`.

- [ ] Test CRUD qua reopen SQLite, chặn folder cycle, parent không tồn tại; xóa folder chuyển nội dung lên parent trong transaction; JQL rỗng/URL sai bị chặn. Chạy repository suite xác nhận RED.
- [ ] Implement commands và validation với parsed HTTP(S) URL, Jira key hợp lệ; `web_page` mở URL bất kỳ hợp lệ bằng opener. Không thực thi shell từ target.
- [ ] Thêm migration `sort_order` cho folder/bookmark. Reorder xác thực mỗi group chứa đúng tập sibling hiện có, không ID trùng/thiếu/ngoài parent; dữ liệu stale bị từ chối để UI reload. Lưu mọi group trong một transaction; không thay parent. Test mixed folder/bookmark order qua restart, rollback khi một group invalid, thêm/move nối cuối và xóa không đảo thứ tự còn lại.
- [ ] Run `cargo test --manifest-path src-tauri/Cargo.toml --test repository_test`; yêu cầu PASS. Commit: `feat: manage bookmark folders and saved queries`.

## Chặng 4 — Mốc thời gian, đồng bộ nền và notification

**File:** sửa `src-tauri/src/sync.rs`, `src-tauri/src/adapters/mod.rs`, `src-tauri/src/repository.rs`, `src-tauri/src/models.rs`; thêm `src-tauri/src/scheduler.rs`, `src-tauri/src/commands/activity.rs`, `src-tauri/tests/scheduler_test.rs`; mở rộng `src-tauri/tests/sync_test.rs`; tích hợp tại `src-tauri/src/lib.rs`.

**Interface:** `SyncContext { source_scope, assignment_since_utc, checkpoint }`; pipeline `fetch → normalize → filter → transaction(activity/checkpoint/outbox) → notify`; `refresh_now() -> SyncSummary`; `get_status() -> AppStatus`; `list_activity(cursor) -> Page<ActivityEntry>`; `mark_activity_read(ids)`.

- [ ] Viết RED tests: trước/đúng/sau cutoff; ticket cũ vừa nhận; giao lại cùng ticket; restart; di chuyển cutoff hai chiều; cutoff tương lai; batch backfill chỉ gửi một notification tổng hợp.
- [ ] Thêm tests nguồn lỗi không tăng checkpoint, nguồn không có history seed im lặng, account mới có state riêng, Refresh cùng lúc scheduler chỉ tạo một sync. Dùng clock/fake notifier để test không chờ thời gian thật.
- [ ] Implement checkpoint riêng từng nguồn, lọc UTC ở Rust, ID event từ history/comment/mention. Ghi event/activity/outbox cùng transaction; bảo toàn item chờ gửi khi app dừng. Đánh dấu mốc sync sau khi dữ liệu đã lưu thành công.
- [ ] Phát event vào Activity kể cả macOS từ chối quyền notification. Persist ID notification/outbox, tránh resend khi restart thông thường; ghi rõ crash đúng giữa gửi native notification và xác nhận gửi vẫn có khả năng trùng vì hai hệ thống không có transaction chung.
- [ ] Poll mặc định 300 giây; cập nhật interval không tạo nhiều loop; khi đóng cửa sổ ẩn xuống menu bar và tiếp tục sync; menu bar có Open, Refresh, Quit. Quit dừng scheduler/child process. Run at login dùng lựa chọn chặng Settings, chỉ bật khi người dùng chọn.
- [ ] Run `cargo test --manifest-path src-tauri/Cargo.toml --test sync_test --test scheduler_test`; yêu cầu PASS. Commit: `feat: respect assignment cutoff and deliver background notifications`.

## Chặng 5 — Màn chính và bookmark UI

**File:** sửa `src/App.ts`, `src/main.ts`, `src/styles.css`; thêm `src/api.ts`, `src/types.ts`, `src/components/Sidebar.ts`, `src/components/BookmarkMenuConfig.ts`, `src/components/StatusBanner.ts`, `src/views/TicketsView.ts`, `src/views/BookmarksView.ts`, `src/views/ActivityView.ts`, `src/__tests__/dashboard.test.ts`, `src/__tests__/bookmarks.test.ts`, `src/__tests__/bookmark-menu.test.ts`.

**Interface:** `src/api.ts` là nơi duy nhất gọi Tauri; state gồm `activeView`, filter, ticket pages, folders, bookmarks và health. Consume commands chặng 2–4, không nhúng dữ liệu mẫu vào runtime.

- [ ] Viết interaction tests cần thiết: chọn Assigned to me gọi đúng query; click folder đổi nội dung; Add JQL rỗng không submit; search không hiển thị kết quả chưa tải; summary chứa HTML chỉ render thành text.
- [ ] Implement layout ở wireframe, token màu/spacing thống nhất, table/list, folder tree, bookmark modal và quick detail ticket; giữ bookmark gần đây dưới danh sách ticket ở trang mặc định.
- [ ] Sidebar render đúng hai cấp; persist expanded folder IDs bằng settings không nhạy cảm. Click folder cấp 2 dẫn sang màn Bookmarks để xem dữ liệu sâu hơn. Kiểm thử folder rỗng, tên dài, collapse/expand và trạng thái chọn item sau reorder.
- [ ] Implement Customize bookmark menu với draft order riêng; drag handle cùng parent, Move up/Move down, Save/Cancel. Test Save cập nhật root/folder order đúng backend, Cancel không gọi mutation, nhóm stale giữ draft và báo cần reload; focus/keyboard hoạt động, folder mang theo con, chặn drop sang parent khác.
- [ ] Thêm loading skeleton, empty state có hành động, lỗi retry và badge unread; giữ dữ liệu cache khi lỗi mạng, ghi rõ last successful sync.
- [ ] Chạy `npm run test -- --run` và `npm run build`; yêu cầu PASS. Kiểm tra trực quan tại 1080×720 và 880×560, keyboard/focus và nội dung dài. Commit: `feat: add professional ticket and bookmark dashboard`.

## Chặng 6 — Settings UI và hành vi lưu

**File:** thêm `src/views/SettingsView.ts`, `src/__tests__/settings.test.ts`; nối `src/App.ts`, `src/api.ts`, `src/types.ts`, `src/styles.css`; thêm dependency time/notification cần thiết ở manifest và capability có scope tối thiểu.

**Interface:** SettingsView consume `get_settings`, `save_settings`, `save_connection`, `test_connection`, `get_status`. Ngày giờ local ↔ UTC là helper có test độc lập. Thay đổi form chỉ áp dụng sau Save; Cancel trả lại state đã lưu.

- [ ] Viết RED tests: chọn Custom và lưu đúng UTC; reopen giữ mốc; Cancel không đổi backend; token đã lưu không quay lại DOM; lỗi validation giữ form; trạng thái Scheduled/degraded hiển thị rõ.
- [ ] Implement form Connections/Notifications/Sync/System, shortcuts thời gian, timezone label, preview “Assignments from … will be monitored”; hiển thị last sync và cutoff hiện hành sau Save.
- [ ] Thêm Appearance → Bookmark menu mở cùng dialog Customize bookmark menu như nút bánh răng ở sidebar, dùng chung draft/Save/Cancel và nguồn order để tránh hai cấu hình lệch nhau.
- [ ] Khi Save cutoff quá khứ, UI báo đang tải lịch sử và số event đã tìm; khi không có history, báo giới hạn đúng quy tắc số 10. Test connection thất bại không xóa credential hoặc settings đang dùng.
- [ ] Run `npm run test -- --run` và `npm run build`; yêu cầu PASS. Commit: `feat: configure assignment monitoring start time`.

## Chặng 7 — Kiểm chứng và build bản macOS dùng được

**File:** thêm `README.md`, `scripts/verify-no-secrets.sh`; cập nhật `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `.gitignore` khi cần.

- [ ] Tạo `npm run verify` gồm frontend tests/typecheck/build, Rust fmt/test và kiểm tra secret ở source; scan không in giá trị nghi secret.
- [ ] Kiểm tra end-to-end bằng account đã cấu hình trong app: load ticket, folder/bookmark persistence, mở JQL/wiki/web URL, lưu mốc thời gian, Refresh, menu bar và quyền notification. Event scenario dùng fixture trước; không tự tạo/sửa ticket thật để test.
- [ ] Chạy `npm run verify` và `npm run tauri build`; yêu cầu exit 0, xác minh `.app` được tạo. Mở app từ Finder để xác nhận PATH, Keychain và runtime không lệ thuộc terminal đang mở.
- [ ] Review toàn bộ diff và capability permissions; đối chiếu checklist dưới đây. Chỉ thông báo tính năng live đã kiểm chứng, nêu riêng phần MCP không hỗ trợ.
- [ ] README English hướng dẫn build, mở app, credential, mốc bắt đầu, cache/offline, background/quit và giới hạn history. Commit: `docs: verify and package dashboard workflow`.

## Tiêu chí nghiệm thu

- [ ] Mở app thấy menu Assigned to me, Created by me, Activity; bookmark tree bên dưới và Settings ở cuối sidebar.
- [ ] Assigned to me hiện dữ liệu thật của tài khoản cấu hình; default ẩn ticket hoàn tất, có All và phân trang.
- [ ] Bookmark gần đây hiện dưới ticket list; folder/Jira issue/JQL/wiki/web URL có CRUD và lưu qua restart.
- [ ] Sidebar hiển thị root + các mục con thành đúng 2 cấp; có chevron và lưu trạng thái mở/đóng; dữ liệu cấp sâu hơn vẫn truy cập được ở vùng chính.
- [ ] Customize bookmark menu cho đổi thứ tự folder/bookmark ở root và trong folder bằng kéo thả hoặc Move up/Move down; Save áp dụng, Cancel giữ nguyên; restart giữ đúng thứ tự, thao tác reorder không đổi parent hoặc mất mục con.
- [ ] Settings lưu được ngày + giờ bắt đầu; UI hiển thị timezone, lưu UTC và tải lại đúng sau restart.
- [ ] Assignment trước mốc không báo; đúng/sau mốc báo theo history timestamp, không dùng issue created time.
- [ ] Mốc quá khứ tạo Activity và một notification tổng hợp; lùi/tiến mốc không gửi lại những event đã xử lý.
- [ ] Nếu server thiếu lịch sử, app nêu giới hạn và seed đúng; không báo đã quét lịch sử thành công.
- [ ] Progress/comment/mention vẫn theo yêu cầu gốc, có capability status và bật/tắt độc lập.
- [ ] UI chuyên nghiệp, không vỡ ở kích thước tối thiểu, dùng keyboard được, token không xuất hiện lại trong UI/log/SQLite.
- [ ] macOS app build và mở được; đóng cửa sổ vẫn sync qua menu bar, Quit thoát thật; không cần Apple Developer.

## Thứ tự và phạm vi duyệt

Triển khai Native trên `main`: chặng 1 → 2 → 3 → 4 → 5 → 6 → 7. Mỗi chặng có kết quả kiểm chứng/commit riêng; không xin duyệt lại giữa các chặng sau khi kế hoạch này được duyệt. Phạm vi hơn 10 file đã được tách theo phần dữ liệu, tích hợp, đồng bộ, UI và bàn giao để tránh sửa đồng loạt không kiểm soát.

Yêu cầu bổ sung đã ghi nhận: bookmark sidebar hiển thị hai cấp và có UI cấu hình thứ tự. Đề xuất chi tiết: cấp 1 là root, cấp 2 là con trực tiếp; dùng Customize bookmark menu với kéo thả/nút lên xuống, Save/Cancel; di chuyển khác parent dùng Move to… riêng.

Các lựa chọn còn đề xuất trong lần duyệt này: tên Created by me cho cụm “các item được ghi”; giao diện sáng/indigo; mặc định ticket chưa hoàn tất; mốc chỉ áp dụng New assignment; backfill thành một notification tổng hợp; bookmark URL bất kỳ; đóng cửa sổ tiếp tục chạy qua menu bar.

Tự kiểm: yêu cầu menu/bookmark/UI nằm ở chặng 3, 5; ngày giờ và semantics cutoff ở chặng 1, 4, 6; phần backend thiếu được xử lý ở chặng 2, 4; năm Review focus có test cụ thể. Kế hoạch này bổ sung và thay thế các bước còn thiếu của kế hoạch cũ trong phạm vi tương ứng, không lặp lại scaffold/Keychain đã có.
