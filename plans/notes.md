# Notes: ghi chú kiểu Obsidian

## 1. Hiện trạng

- App có hai cửa sổ: `main` (Jira, wiki) và `cli` (Carson CLI). Chưa có chỗ nào để ghi chú.
- Đã có sẵn CodeMirror 6 (kèm Markdown), menu, hộp thoại, kéo giãn panel, và cách lưu file không ghi đè thay đổi của chương trình khác.
- `src-tauri/src/files.rs` tìm file theo gốc của repo git. Vault nằm trong một repo sẽ bị hiểu sai gốc, nên cần tách phần này ra.
- `src-tauri/src/mcp/` mới chỉ là MCP **client**. Phần đọc và ghi gói tin dùng lại được cho server.
- Obsidian ghi danh sách vault ở `~/Library/Application Support/obsidian/obsidian.json`. Máy này có 2 vault, tổng 166 note, note lớn nhất 38 KB.
- Cú pháp các vault đang dùng (số note): bảng 108, frontmatter 112, wikilink 91, mermaid 14, callout 6, embed 4, dataview 4, công thức toán 1.
- Một vault có plugin Local REST API. Cấu hình plugin có thể chứa khóa bí mật.
- Đã có skill `obsidian-docs` và `obsidian-query` cho cả Claude và Codex.

## 2. Kết quả cuối cùng

Cửa sổ riêng **Carson Notes**, mở từ menu bar, menu Window hoặc sidebar.

```text
┌────────────────┬─────────────────────────────┬──────────────┐
│ Vault ▾     ⚙  │ Note A ×  │ Note B ×  │ ＋  │ Backlinks    │
│ Files │ Search ├─────────────────────────────┤ Outline      │
│ ▾ Folder       │ # Tiêu đề                   │ Tags         │
│   Note A       │ nội dung, [[Note B]]        │              │
└────────────────┴─────────────────────────────┴──────────────┘
```

**Vault**
- Vault là một thư mục chứa file `.md` bình thường, không có định dạng riêng. Có thể có nhiều vault và chuyển qua lại.
- **Create vault**: đặt tên, chọn nơi lưu. Mặc định là `~/Carson Notes/<tên>`.
- **Open folder as vault**: dùng thẳng thư mục có sẵn, kể cả vault Obsidian. Hai app cùng sửa một bộ file.
- **Import from Obsidian**: tự tìm vault, hiện tên, đường dẫn, số note để tick chọn, rồi **chép thành bản riêng**. Vault gốc không đổi. Từ lúc đó hai bản độc lập, không đồng bộ.
- Gỡ vault chỉ bỏ khỏi danh sách, không xóa file.

**Note**
- Cây thư mục: tạo, đổi tên, kéo để di chuyển, xóa vào Trash. Nhiều tab, tự lưu.
- Ba chế độ: Live Preview (mặc định), Reading, Source.
- Hỗ trợ `[[wikilink]]` (alias, heading, block), `![[embed]]`, tag, frontmatter, callout, bảng, checkbox, highlight, footnote, mermaid.
- Gõ `[[` hoặc `#` thì có gợi ý. Bấm link tới note chưa có thì tạo note đó.
- Đổi tên hoặc di chuyển note thì link trỏ tới nó tự cập nhật.
- Backlinks, Outline, Tags, tìm toàn vault, `Cmd+O` mở nhanh, `Cmd+P` bảng lệnh, Daily note, Template, Graph view.

**MCP** (mặc định tắt)
- Công tắc **AI access** trong ⚙. Bật lên thì Claude Code và Codex, nếu đã cài, được đăng ký MCP `carson-notes` và có skill `carson-notes`. Tắt thì gỡ cả hai.
- Claude hoặc Codex tự chạy chính file chương trình của Carson ở chế độ MCP qua stdio. Không mở cổng mạng, và app đóng vẫn dùng được.
- Công cụ: `list_vaults`, `list_notes`, `search_notes`, `read_note`, `get_backlinks`, `create_note`, `update_note`, `append_note`. Không có công cụ xóa.
- Note mà AI vừa sửa sẽ tự cập nhật trên màn hình nếu không có chỗ đang sửa dở.

**An toàn**
- Mọi đường dẫn phải nằm trong vault, kể cả sau khi đi theo symlink. Thư mục ẩn không đọc và không ghi được.
- `update_note` bắt buộc gửi phiên bản đã đọc. Note đã đổi trong lúc đó thì từ chối, không ghi đè.
- Tắt AI access thì server từ chối ngay, kể cả phiên đang chạy.
- Bật AI access là cho AI đọc **mọi vault** trong Carson. Màn hình bật nói rõ điều này.
- Import bỏ qua `.obsidian/plugins`, `.git`, `.trash`, vì có thể chứa khóa bí mật.
- Không ghi đè MCP hoặc skill trùng tên mà Carson không tạo ra.
- HTML trong note hiện thành chữ, không chạy. Cửa sổ `notes` không mở được terminal.

**Giới hạn**
- Không có: plugin Obsidian, Canvas, Bases, Sync, Publish, theme. File loại này vẫn được import và giữ nguyên.
- Dataview hiện thành khối code, công thức toán hiện nguyên văn.
- Hai skill Obsidian sẵn có vẫn làm việc với vault gốc, không phải bản import.

## 3. Các file thay đổi

**Rust: file mới**
- `src-tauri/migrations/012_notes.sql`: bảng vault và trạng thái AI access.
- `src-tauri/src/notes/mod.rs`: danh sách vault, tạo, mở, gỡ.
- `src-tauri/src/notes/vault.rs`: đọc, ghi, đổi tên, di chuyển, xóa note, giới hạn trong vault.
- `src-tauri/src/notes/index.rs`: link, backlink, tag, tìm kiếm. Giữ trong bộ nhớ, chỉ đọc lại file đã đổi.
- `src-tauri/src/notes/obsidian.rs`: tìm vault Obsidian và chép.
- `src-tauri/src/notes/agents.rs`: đăng ký và gỡ MCP, skill cho Claude và Codex.
- `src-tauri/src/notes/skill.md`: nội dung skill, viết tiếng Anh.
- `src-tauri/src/mcp/server.rs`: MCP server qua stdio.
- `src-tauri/src/commands/notes.rs`, `src-tauri/capabilities/notes.json`: lệnh và quyền chỉ dành cho cửa sổ `notes`.
- `src-tauri/tests/notes_test.rs`, `notes_import_test.rs`, `notes_mcp_test.rs`, `notes_window_test.rs`: test.

**Rust: file sửa**
- `src-tauri/src/main.rs`: chạy chế độ MCP khi có tham số `notes-mcp`, không mở cửa sổ.
- `src-tauri/src/lib.rs`: cửa sổ, menu, đăng ký lệnh.
- `src-tauri/src/files.rs`: cho phần note dùng lại hàm đọc file và tính phiên bản. Phần tìm file của vault nằm riêng trong `vault.rs`, vì quy tắc khác với repo.
- `src-tauri/src/repository.rs`, `commands/mod.rs`, `mcp/mod.rs`: migration và khai báo module.

**Frontend: file mới**
- `notes.html`, `src/notes/main.ts`, `api.ts`, `app.ts`, `notes.css`: khung cửa sổ.
- `src/notes/importVaults.ts`, `settings.ts`: import, AI access. Quản lý vault nằm trong `app.ts`.
- `src/notes/tree.ts`, `search.ts`, `sidePanel.ts`: các phần giao diện. `Cmd+O` và `Cmd+P` dùng lại `src/cli/finder.ts`.
- `src/notes/editor.ts`, `syntax.ts`, `livePreview.ts`, `reading.ts`, `diagram.ts`, `complete.ts`, `links.ts`, `daily.ts`: soạn thảo và hiển thị.
- `src/notes/graph.ts`: Graph view.
- `src/__tests__/notes*.test.ts`: test.

**Frontend: file sửa**
- `src-tauri/Cargo.toml`: thêm `unicode-normalization`, để so tên và tìm chữ có dấu.
- `src/cli/editor.ts`: tách hàm `difference` để dùng chung.
- `package.json`: thêm `markdown-it`, `markdown-it-footnote` (chế độ đọc), `mermaid` (chỉ tải khi note có sơ đồ), `d3-force` (graph). Khai báo trực tiếp các gói `@codemirror/*` và `@lezer/*` đã có sẵn.
- `vite.config.ts`: build thêm `notes.html`.
- `src/components/Sidebar.ts`, `src/context.ts`, `src/App.ts`, `src/api.ts`, `src/__tests__/helpers.ts`: nút mở Carson Notes.
- `README.md`: hướng dẫn sử dụng.

## 4. Checklist

Bạn đã chọn làm liền cả bốn chặng.

- [x] **Chặng 1: vault, import và soạn thảo**
  - [x] Test rồi viết phần vault ở Rust: đường dẫn ra ngoài, symlink, tên tiếng Việt, xung đột khi lưu
  - [x] Tìm vault Obsidian, chọn và chép; test vault gốc không đổi, lỗi giữa chừng không để lại bản dở
  - [x] Cửa sổ `notes`, cây thư mục, tab, tự lưu, chế độ Source và Reading
  - [x] Thử import 2 vault thật
- [ ] **Chặng 2: MCP và skill**
  - [x] Tìm kiếm và backlink ở Rust, dùng chung cho giao diện và MCP
  - [x] MCP server; test bắt tay, từng công cụ, tắt giữa chừng, sai phiên bản
  - [x] Công tắc AI access: đăng ký và gỡ MCP, skill; test không đụng mục trùng tên của người dùng
  - [x] Thử đọc, tìm và ghi bằng Claude Code thật
  - [ ] Thử như vậy bằng Codex thật
    - Đăng ký, gỡ MCP và skill cho Codex đã chạy đúng. Chưa gọi được công cụ vì `codex exec` không kết nối được tới máy chủ ChatGPT lúc thử
- [x] **Chặng 3: trải nghiệm Obsidian**
  - [x] Live Preview, gợi ý `[[` và `#`, embed, callout, mermaid
  - [x] Cập nhật link khi đổi tên; panel Backlinks, Outline, Tags; Search
  - [x] `Cmd+O`, `Cmd+P`
- [x] **Chặng 4: phần còn lại**
  - [x] Daily note, Template
  - [x] Graph view
- [ ] **Hoàn tất**
  - [x] Cập nhật `README.md`
  - [x] Các bước của `npm run verify` qua; đã thử bản debug với 2 vault thật trong thư mục HOME tạm
  - [ ] Build bản chính, cài và thử khi mở từ Finder

## 5. Ý tưởng thêm (không làm nếu chưa yêu cầu)

- Chọn từng vault cho AI đọc, hoặc chỉ cho đọc mà không cho ghi.
- Lệnh `carson notes search …` để gõ trực tiếp trong terminal, không qua MCP.
- Import lại phần mới từ vault Obsidian đã import.
- Dán ảnh vào note.
- Công thức toán (KaTeX), Canvas, truy vấn kiểu Dataview.
- Gửi đoạn note đang chọn cho agent đang mở trong Carson CLI.
