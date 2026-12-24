# Editor: hết nhảy code và thanh tìm kiếm mới

## 1. Hiện trạng

**Nhảy code** (đã tái hiện trên WKWebView, engine của app)
- Bấm chuột phải lên code đang chọn thì menu giữ focus. Khi menu đóng, `src/cli/menu.ts` trả focus về editor bằng `focus()` thường, WebKit liền cuộn editor về dòng 1.
- Bị ở mọi cách đóng menu: chọn Cut/Copy/Paste, Escape, bấm ra ngoài để bỏ chọn. Bấm vào code thì con trỏ còn rơi nhầm chỗ, vì code đã cuộn trước khi cú bấm được xử lý.
- Cut bằng bàn phím không bị.
- `src/cli/finder.ts` và `src/dialog.ts` trả focus theo cùng cách nên có thể bị giống vậy (chưa tái hiện riêng).

**Tìm trong file**
- Đang dùng thanh mặc định của CodeMirror: nằm dưới đáy, nút và checkbox không theo giao diện app, luôn chiếm hai dòng, không cho biết có bao nhiêu kết quả.

## 2. Kết quả cuối cùng

**Nhảy code**: đóng menu, popup hay ô tìm kiếm thì code đứng yên, con trỏ rơi đúng chỗ bấm.

**Tìm trong file**
- Thanh tìm nằm trên cùng của editor, cùng kiểu với Find in Files (`Cc`, `W`, `.*`).
- Hiện vị trí và tổng số: `3/12`, `No results`, hoặc báo regex sai.
- Gõ tới đâu nhảy tới kết quả gần nhất tới đó, kết quả ngoài màn hình được đưa vào giữa, đang thấy rồi thì code không cuộn.
- Enter / Shift+Enter: kết quả sau / trước. Escape: đóng, con trỏ ở lại kết quả đang xem.
- Dòng Replace ẩn sẵn, bấm mũi tên bên trái để mở: Replace và Replace all.

## 3. Các file thay đổi

- `src/cli/menu.ts`, `src/cli/finder.ts`, `src/dialog.ts`: trả focus mà không cuộn.
- `src/cli/searchPanel.ts` (mới): thanh tìm kiếm, dùng lại phần tìm và thay thế có sẵn của CodeMirror.
- `src/cli/editor.ts`: gắn thanh tìm kiếm vào editor.
- `src/cli/cli.css`: kiểu dáng thanh tìm kiếm.
- `package.json`, `package-lock.json`: khai báo trực tiếp `@codemirror/search` (đã được cài kèm `codemirror`).
- `src/__tests__/cliEditor.test.ts`: test trả focus không cuộn, đếm kết quả, chuyển kết quả, thay thế.

## 4. Checklist

- [x] Hết nhảy code
  - [x] Viết test cho menu, finder, dialog
  - [x] Sửa ba chỗ trả focus
  - [x] Chạy lại Cut, Escape, bấm ra ngoài trên WKWebView
- [x] Thanh tìm kiếm
  - [x] Viết test
  - [x] Làm thanh tìm kiếm và gắn vào editor
  - [x] Chụp màn hình trên WKWebView để kiểm tra giao diện
- [x] Chạy `npm run build` và toàn bộ test

## 5. Ý tưởng thêm (không làm nếu chưa được yêu cầu)

- Dùng thanh tìm kiếm này cho console SQL trong panel DB.
- Đánh dấu vị trí các kết quả trên thanh cuộn.
