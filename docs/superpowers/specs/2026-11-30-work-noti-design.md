# Thiết kế Work Noti cho macOS

## Mục đích

Xây dựng ứng dụng macOS cá nhân chạy cục bộ để tập trung ticket Jira và tài liệu Confluence liên quan đến Carson. Ứng dụng giúp phát hiện thay đổi cần phản hồi mà không cần mở trình duyệt hoặc dùng tài khoản Apple Developer.

## Mục tiêu

- Hiển thị các ticket được giao cho Carson.
- Gửi thông báo macOS khi có ticket mới được giao; ticket do Carson tạo và giao người khác được xử lý; có bình luận mới trên ticket Carson tạo hoặc được giao; và khi Carson bị nhắc tên trong Confluence.
- Cho phép tạo thư mục bookmark và lưu ticket/JQL hoặc trang Confluence vào các thư mục đó.
- Giữ bí mật truy cập ngoài source code: mật khẩu/token trong macOS Keychain, không nằm trong Git hay log.
- Đồng bộ nền mặc định mỗi 5 phút, có nút làm mới thủ công.

## Ngoài phạm vi MVP

- Chỉnh sửa ticket, bình luận hoặc tài liệu từ app.
- Đồng bộ hai chiều bookmark với Jira/Confluence.
- Push notification từ máy chủ (MVP sử dụng polling).
- Phân phối qua App Store hoặc ký/notarize bằng Apple Developer.

## Ràng buộc

- Nền tảng: macOS cục bộ, có thể chạy unsigned qua Gatekeeper bằng thao tác Open lần đầu.
- Công nghệ: Tauri 2, Rust, TypeScript/HTML/CSS tối thiểu.
- Nguồn dữ liệu: hai MCP remote nội bộ chạy qua `npx mcp-remote`; app điều khiển tiến trình con và trao đổi theo MCP stdio.
- Không đưa token đã cung cấp vào thiết kế, file cấu hình mặc định, fixture hoặc lịch sử Git.
- Chỉ thực hiện truy vấn đọc dữ liệu.

## Các phương án đã cân nhắc

1. **Tauri 2 + Rust (được chọn):** gói nhẹ, dùng WebView macOS, Rust xử lý tiến trình MCP/scheduler/Keychain; UI web nhỏ giúp hoàn thiện MVP nhanh.
2. **SwiftUI thuần:** giao diện native nhất nhưng việc xây MCP client, persistence và test sẽ tốn công hơn; không ưu tiên cho MVP.
3. **Electron:** phát triển nhanh nhưng dung lượng/RAM lớn hơn đáng kể, trái với yêu cầu nhẹ.

## Kiến trúc

`UI Tauri` gọi lệnh Rust. `AppState` lưu cấu hình đã xác thực, bookmark SQLite và ảnh chụp trạng thái lần đồng bộ trước. `McpClient` khởi chạy riêng từng tiến trình `mcp-remote` (Jira và Confluence), khám phá tools lúc khởi động và gọi những tool đọc tương ứng. `SyncService` chuẩn hóa kết quả thành sự kiện, so sánh với snapshot, ghi snapshot mới và phát macOS notification cho event chưa được báo.

## Luồng người dùng

1. Mở app lần đầu, nhập username và token Jira/Confluence; app kiểm tra kết nối rồi lưu token vào Keychain.
2. Trang **Tickets** hiện ticket đang được giao; chọn ticket mở URL gốc trên trình duyệt.
3. Trang **Bookmarks** cho phép tạo/xóa/đổi tên thư mục và thêm trang Confluence, Jira issue hoặc câu JQL; chọn item để mở link hoặc chạy JQL.
4. App tự đồng bộ mỗi 5 phút và khi nhấn Refresh. Badge/notification chỉ xuất hiện với thay đổi mới kể từ snapshot trước.
5. Trang **Activity** cho biết lần đồng bộ gần nhất và các event đã được thông báo.

## Phát hiện sự kiện

| Loại | Điều kiện phát hiện |
| --- | --- |
| Ticket mới được giao | Issue xuất hiện trong tập assigned-to-me nhưng không có trong snapshot trước. |
| Ticket Carson tạo được xử lý | Issue do Carson tạo có `status`, `updated` hoặc `resolution` đổi bởi người khác. |
| Bình luận mới | Comment mới hơn mốc snapshot trên issue Carson tạo hoặc được giao; bỏ qua comment của Carson. |
| Mention Confluence | Tool/query nguồn dữ liệu trả một mention mới dành cho Carson sau mốc snapshot. |

Vì tên/capability tool thực tế của MCP chưa được xác nhận, lớp adapter sẽ khám phá `tools/list`, ánh xạ tool đọc phù hợp qua cấu hình, và hiển thị trạng thái lỗi rõ ràng nếu máy chủ không công bố truy vấn cần thiết. Không suy đoán REST endpoint riêng.

## Dữ liệu cục bộ

- Keychain: credential theo service `work-noti/jira` và `work-noti/confluence`.
- SQLite trong Application Support: `bookmarks`, `bookmark_folders`, `sync_snapshot`, `activity_log`, `app_settings` (không chứa token).
- Bookmark chứa `kind` (`jira_issue`, `jira_jql`, `confluence_page`), `title`, `target`, `folder_id`, và thời điểm tạo/cập nhật.

## Kiểm thử và chất lượng

- Rust unit tests cho diff/suy luận event, validation bookmark và mã hóa state.
- Rust integration tests với MCP transport giả, không dùng token thật.
- UI unit tests cho state bookmark và activity.
- `cargo test`, kiểm tra TypeScript và build Tauri trước khi bàn giao.

## Tiêu chí hoàn thành MVP

- Có thể cấu hình hai kết nối mà token không xuất hiện trong repo/database/log.
- Ticket được giao và bookmark hiển thị được bằng adapter MCP giả lẫn MCP thật khi tool capability tương thích.
- Bốn loại event ở bảng trên được deduplicate đúng qua nhiều lần đồng bộ.
- Folder bookmark và ba loại bookmark hoạt động qua UI.
- App build/run cục bộ trên macOS không cần tài khoản Apple Developer.

## Các quyết định để implementer chốt

- Chọn crate Keychain, SQLite, notification và test runner tương thích Tauri 2 ổn định tại thời điểm cài đặt.
- Sau khi khám phá schema MCP thật, tạo mapping tool/query nhỏ nhất đáp ứng các event; ghi rõ capability nào server không hỗ trợ.
