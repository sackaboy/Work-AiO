# Gộp Changes vào Git, và xem thay đổi bằng editor

## 1. Hiện trạng

- Bên phải có hai chỗ cùng liệt kê file chưa commit: **Changes** (xem diff) và **Git → Commit** (chọn file để commit).
- Git mở ra ở tab *Branches*.
- Bấm đúp một file trong Changes thì mở file đó; muốn xem thay đổi chỉ có khung diff hẹp bên dưới danh sách.

## 2. Kết quả cuối cùng

- Không còn nút **Changes** riêng. **Git** có tab **Changes** (tên mới của *Commit*), đứng đầu và mở mặc định.
- Tab này có mọi thứ của hai chỗ cũ: ô chọn và form commit, nhãn staged, bấm một lần để xem nhanh diff.
- Chỉ ô vuông mới chọn hay bỏ chọn file; bấm vào tên là để xem.
- Bấm đúp tên file mở một tab bằng editor: cả file, dòng thêm màu xanh, dòng xoá màu đỏ, đoạn không đổi được gập lại. Tab chỉ đọc và tự cập nhật.
- Nút **Open file** trong tab đó mở file để sửa. File đã xoá thì không có nút này.

## 3. Các file thay đổi

- `src-tauri/src/git_changes.rs`, `files.rs`, `commands/cli.rs`, `lib.rs`: lệnh `read_versions` trả về nội dung ở commit cuối và trên đĩa.
- `src/cli/diffTab.ts` (mới): tab xem thay đổi, dùng `@codemirror/merge`.
- `src/cli/commit.ts`: nhận phần xem diff của panel Changes cũ.
- `src/cli/changes.ts`: chỉ còn những gì dùng chung về trạng thái file.
- `src/cli/git.ts`: tab Changes đứng đầu, mặc định.
- `src/cli/app.ts`, `tabs.ts`, `api.ts`, `cli.css`: bỏ panel cũ, thêm loại tab mới.
- Test của các phần trên; `README.md`; `package.json` (thêm `@codemirror/merge`).

## 4. Checklist

- [x] Backend
  - [x] Test và lệnh `read_versions`: file sửa, mới, xoá, đổi tên, không phải text
- [x] Panel Git
  - [x] Tab Changes mặc định, gộp phần xem diff
  - [x] Bỏ panel Changes cũ, chuyển test sang chỗ mới
- [x] Tab xem thay đổi
  - [x] Màu xanh/đỏ, gập đoạn không đổi, tự cập nhật
  - [x] Nút Open file
- [x] Hoàn tất
  - [x] Build, toàn bộ test, README, xem thử giao diện

## Ý tưởng thêm (chưa làm)

- Mở diff của một commit trong *History* bằng editor.
- Hoàn tác từng đoạn thay đổi ngay trong tab.
