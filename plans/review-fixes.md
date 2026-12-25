# Sửa lỗi từ đợt review toàn ứng dụng (0.2.0)

## 1. Hiện trạng

Review toàn bộ code ở `b59e055` tìm ra 10 lỗi cần sửa trước khi phát hành, cùng các lỗi mức trung bình và thấp.

| # | Lỗi | Nơi |
| --- | --- | --- |
| 1 | Console DB: sau `USE` / `SET search_path`, lệnh tiếp theo vẫn chạy ở database trong dropdown | `Bridge.java`, `consoleTab.ts` |
| 2 | "Commit merge" commit cả file không liên quan; conflict nhị phân hoặc sửa/xóa bị lấy bản của mình | `git_branches.rs`, `commit.ts` |
| 3 | Submit thành công nhưng đọc lại lỗi thì bản nháp còn nguyên, Submit nữa sẽ ghi trùng | `dataTab.ts` |
| 4 | PostgreSQL `END` / `ABORT` không được coi là Commit / Rollback | `engine.rs`, `consoleTab.ts` |
| 5 | CarsonCurl chọn sẵn production khi chỉ production có địa chỉ, hoặc `default` đứng trước `local` | `curl/mod.rs`, `curl/config.rs` |
| 6 | Export vẫn ghi giá trị header `Authentication` | `export.ts` |
| 7 | Dán text vào file CRLF làm lẫn kiểu xuống dòng (chỉ editor của Carson CLI) | `cli/editor.ts` |
| 8 | `mcp-remote` chết giữa hai lần đồng bộ thì không kết nối lại | `mcp/client.rs` |
| 9 | Sót bình luận khi có hơn 50 ticket; sót đổi trạng thái của ticket đã rời kết quả truy vấn | `adapters/jira.rs`, `sync.rs`, `live_sources.rs` |
| 10 | Test connection chạy trên luồng chính, treo app | `commands/config.rs` |

## 2. Kết quả mong muốn

- Lệnh trong console chạy đúng ở database mà dropdown đang hiện; `USE` / `SET search_path` đổi luôn dropdown.
- Commit merge chỉ gồm những gì thuộc về merge. File không liên quan ở lại, không được tick. Conflict mà git không ghép được phải do người dùng chọn.
- Sau khi ghi thành công, bản nháp luôn được xóa. `END` / `ABORT` cho trạng thái giao dịch đúng.
- Chỉ production có địa chỉ thì không môi trường nào được chọn sẵn, và không gửi được cho tới khi chọn.
- Kết nối hỏng được mở lại ở lần đồng bộ sau; bình luận và đổi trạng thái không bị sót.
- Test connection không làm treo cửa sổ.

## 3. File cần đổi

**Nhánh `fix/database-review`** (lỗi 1, 3, 4)
- `src-tauri/bridge/Bridge.java`: sau lệnh phiên, trả về database/schema hiện tại; giữ nguyên cả `search_path` của người dùng.
- `src-tauri/src/database/engine.rs`: `END`, `ABORT` của PostgreSQL là Commit, Rollback.
- `src/cli/database/consoleTab.ts`, `src/cli/database/api.ts`: cập nhật dropdown theo câu trả lời; nhận ra `ABORT`.
- `src/cli/database/dataTab.ts`: xóa bản nháp ngay khi ghi xong.

**Nhánh `fix/git-and-editor-review`** (lỗi 2, 7)
- `src-tauri/src/git_branches.rs`: khi merge chỉ stage file đã staged hoặc có conflict; từ chối conflict không có dấu hiệu để giải quyết.
- `src/cli/commit.ts`: khi merge chỉ tick file thuộc về merge.
- `src/cli/editor.ts`: đổi xuống dòng của text dán vào theo file.
- `src/__tests__/cliCommit.test.ts`: test "finishes a merge as a whole" đang yêu cầu đúng hành vi lỗi, nên đổi theo hành vi mới.

**Nhánh `fix/jira-and-curl-review`** (lỗi 5, 6, 8, 9, 10)
- `src-tauri/src/curl/mod.rs`, `src-tauri/src/curl/config.rs`: không chọn sẵn production; `local` đứng trước `default`.
- `src/cli/curl/export.ts`: coi `Authentication` là thông tin đăng nhập.
- `src-tauri/src/mcp/client.rs`: lỗi ghi vào process được báo là mất kết nối.
- `src-tauri/src/adapters/jira.rs`, `src-tauri/src/live_sources.rs`: đọc hết các trang; `src-tauri/src/sync.rs`: giữ trạng thái cuối của ticket đã rời kết quả.
- `src-tauri/src/commands/config.rs`: chạy ngoài luồng chính.

Giai đoạn 2 sửa các lỗi trung bình và thấp trong những file mà báo cáo review đã nêu, cũng chia theo khu vực.

## 4. Checklist

- [x] Giai đoạn 1: 10 lỗi cần sửa trước
  - [x] Nhánh Databases: test, sửa, verify, commit
  - [x] Nhánh Git và editor: test, sửa, verify, commit
  - [x] Nhánh Jira và Curl: test, sửa, verify, commit
  - [x] Hợp nhất ba nhánh vào `main`, chạy lại verify
- [x] Giai đoạn 2: lỗi trung bình và thấp
  - [x] Carson CLI
  - [x] Jira & Wiki
  - [x] Carson Notes
  - [x] Databases
  - [x] CarsonCurl
  - [x] Hợp nhất vào `main`, chạy lại verify

## 5. Khác với kế hoạch ban đầu

- Quét lịch sử assignment: nâng giới hạn từ 200 lên 2.000 ticket thay vì chia nhỏ khoảng thời gian, vì đơn giản hơn và chỉ phải quét dài một lần.
- Hai mục "chưa chắc chắn" đã kiểm chứng: MariaDB có từ chối ghi khi chỉ đọc (không phải lỗi); nhiều query dài làm nghẽn nút Stop là lỗi thật, đã sửa.
- Thêm chặn điều hướng cho mọi cửa sổ, và báo lỗi khi Jira/Confluence trả lời sai định dạng.
- Thêm hai thư viện Rust: `encoding_rs` (đọc EUC-KR…) và `tokio` (đã có sẵn qua Tauri, nay khai báo trực tiếp).

## 6. Ý tưởng thêm (không làm khi chưa được yêu cầu)

- Nút chọn "bản của mình / bản của họ" cho conflict nhị phân ngay trong app.
- Khi import OpenAPI chỉ có server production, cũng không chọn sẵn.
- Cảnh báo khi địa chỉ trong `application.yml` gốc trông giống production; tên profile không cho biết điều này.
