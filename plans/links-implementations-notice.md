# Mở link trong terminal, xem implementation của interface, thông báo đóng được

## 1. Hiện trạng

- Terminal: `Cmd+Click` mở được file, class và ảnh, nhưng `placeIn` bỏ qua địa chỉ web. Link ẩn (OSC 8) dùng cách mở mặc định của xterm, không chạy trong Tauri.
- Editor: `Cmd+Option+B` đã tìm được implementation, nhưng khi mở một interface thì không có gì cho biết nó có implementation nào.
- Thông báo lỗi (`.notice`) cao theo nội dung. Lỗi dài của plugin Java đẩy thanh công cụ ra khỏi màn hình, và không có nút đóng.

## 2. Kết quả cuối cùng

- **Terminal**: giữ `Cmd` thì link http(s) gạch chân, `Cmd+Click` mở bằng trình duyệt mặc định. Đúng cả với link có `?a=b&c=d`, link trong ngoặc, link bị ngắt qua nhiều dòng và link ẩn.
- **Editor**: sau tên interface (Java, TypeScript) và sau từng method của interface Java có `6 usages  2 implementations`, đứng trước tên tác giả. Cạnh số dòng có icon khi có implementation. Bấm vào thì mở thẳng nếu chỉ có một nơi, có nhiều nơi thì hiện danh sách.
- **Thông báo**: cao tối đa 4 dòng, dài hơn thì cuộn bên trong, có nút `×`.

**Giới hạn**: số đếm lấy từ tìm kiếm theo tên của git như `Option+F7`, không phải từ compiler, nên method trùng tên ở class khác cũng được tính vào usages.

## 3. Các file thay đổi

- `src/cli/links.ts`: tìm địa chỉ web trên màn hình, ghép phần bị ngắt dòng.
- `src/cli/terminal.ts`: mở địa chỉ web, kể cả link ẩn.
- `src/cli/implementations.ts` (mới): tìm interface trong code, hiện số đếm và icon.
- `src/cli/editor.ts`: hỏi số đếm khi mở, khi lưu và khi quay lại file.
- `src/cli/app.ts`: nút đóng thông báo.
- `src/cli/cli.css`, `README.md`: kiểu dáng và hướng dẫn.
- Test: `cliLinks.test.ts`, `cliImplementations.test.ts` (mới), `code_search_test.rs`.

## 4. Checklist

- [x] Link trong terminal
  - [x] Test và code tìm link, ghép dòng
  - [x] Mở bằng trình duyệt, gồm cả link ẩn
- [x] Implementation của interface
  - [x] Test và code số đếm, icon
  - [x] Bấm vào thì mở đúng nơi
- [x] Thông báo
  - [x] Giới hạn chiều cao, nút đóng
- [x] Kiểm tra
  - [x] Xem trong trình duyệt
  - [x] `npm run verify`

## 5. Ý tưởng thêm (không làm nếu chưa được yêu cầu)

- Hiện số đếm cho class thường, abstract class và trait của Rust.
- Icon ngược lại: từ method có `@Override` lên interface.
- Tùy chọn tắt số đếm trong `⚙` → *Editor*.
