# Hướng dẫn kiểm thử TC trên Postman và Terminal

Tài liệu này hướng dẫn chạy bộ test case trong `docs/testing/TEST_CASES_REPORT_TC001_TC194.csv`, sinh request Postman từ catalog hiện có, chạy các automation đã liên kết và ghi nhận thủ công từng case.

## 1. Bộ kiểm thử gồm những gì?

Sheet có 194 test case. Runner nối từng dòng với `tests/catalog/test-cases.csv` bằng `Mã TC trong source`; với sheet chỉ có hai cột, runner nối theo nội dung kiểm thử khớp chính xác với `Test Objective`.

Kết quả hiện tại:

| Nhóm | Số lượng | Cách chạy |
|---|---:|---|
| API độc lập, có thể gọi bằng Postman | 122 | Postman app hoặc Newman |
| Case có automation/runner riêng | 38 | Terminal, Node hoặc Playwright theo catalog |
| UI, unit hoặc không phải một request API độc lập | 33 | Terminal/browser theo loại test; không giả làm request Postman |
| External provider | 1 | Không gửi request; luôn giữ `BLOCKED_EXTERNAL` khi chưa có sandbox evidence thật |

Collection kiểm tra HTTP status class và response JSON cơ bản. Các expected result về trạng thái dữ liệu, tồn kho, quyền truy cập, nhiều bước hoặc cleanup vẫn phải được kiểm tra theo mô tả trong case và catalog; một HTTP 2xx/4xx không tự chứng minh các invariant đó.

## 2. Chuẩn bị môi trường local an toàn

### Yêu cầu

- Node.js 22 và npm.
- MySQL 8 đã cài đặt/cấu hình theo dự án.
- Chỉ dùng database dành riêng cho test, tên kết thúc bằng `_test`.
- Không dùng thông tin khách hàng hoặc token production.

Cài dependencies nếu máy chưa có:

```cmd
npm ci
npm --prefix backend ci
```

Kiểm tra ví dụ cấu hình backend, rồi đặt cấu hình local trong `backend/.env` (không commit file này). Chọn database test, ví dụ `clothes_shop_test`; chạy migration nếu database chưa được khởi tạo:

```cmd
npm run db:migrate:status
npm run db:migrate
```

Không chạy `db:reset` để chuẩn bị test. Seed có thể ghi đè fixture cố định; chỉ chạy sau khi audit xác nhận database là test DB và dữ liệu có thể thay thế:

```cmd
npm run db:seed:phase2:audit
```

Thêm bộ fixture riêng cho sheet mà không reset hoặc ghi đè fixture Phase 2:

```cmd
npm run db:seed:sheet
```

Lệnh này chỉ chạy với database loopback có tên kết thúc bằng `_test`. Nó thêm account `sheet194-*`, category, product/stock variants, địa chỉ, cart, một order và một draft receipt; các dòng được đánh dấu riêng để tránh chạm dữ liệu hiện có. Manifest và environment Postman đã điền ID (token vẫn để trống) được ghi dưới `test-results/sheet-fixtures/`. Tài khoản test dùng mật khẩu `Sheet194Test!`; sau khi seed, đăng nhập từng role để lấy token và lưu trong environment local. Lệnh không khôi phục trạng thái nếu case đã thay đổi fixture; cần kiểm tra manifest/ledger trước khi chạy lại case phụ thuộc tồn kho.

Mở **CMD thứ nhất** để chạy app với môi trường test:

```cmd
set "NODE_ENV=test"
set "DB_NAME=clothes_shop_test"
npm run dev
```

Chờ server khởi động thành công tại `http://localhost:3000`. Dùng **CMD thứ hai** cho các lệnh test. Nếu port, database hoặc migration không sẵn sàng, dừng lại và sửa cấu hình trước; không chuyển sang môi trường thật.

## 3. Sinh lại Postman collection từ sheet

Từ thư mục gốc repository:

```cmd
npm run test:sheet:generate
npm run test:sheet:check
```

Import hai file sau vào Postman:

- Collection: `tests/postman/Sheet-Driven.postman_collection.json`
- Environment: `tests/postman/Sheet-Driven.postman_environment.json`

Trong Postman, chọn environment **Sheet-Driven Local Test**. Giữ `baseUrl` là `http://localhost:3000` hoặc `http://127.0.0.1:<port>` local. Collection có pre-request guard và từ chối host không phải loopback.

### Điền environment và fixtures

Environment có các biến token/fixture, ví dụ:

- `userToken`, `staffToken`, `adminToken`
- `userId`, `addressId`, `categoryId`, `productId`, `sizeId`, `orderId`, `receiptId`

Seed tạo environment local có sẵn các ID dùng chung; import `test-results/sheet-fixtures/Sheet-Driven.postman_environment.local.json`. Điền `userToken`, `staffToken` và `adminToken` bằng tài khoản tương ứng (`sheet194-user-a@example.test`, `sheet194-staff@example.test`, `sheet194-admin@example.test`) trước khi gửi request. Chỉ lưu token vào environment local, không commit hoặc chia sẻ environment đã điền credential. Nếu request dùng fixture ID mà biến còn trống, Postman có thể gửi URL/body không hợp lệ; không đánh dấu PASS trong trường hợp đó.

### Chạy một case trong Postman app

1. Tìm request theo mã `TCxxx` trong folder chức năng tương ứng.
2. Đọc phần **Description**: objective, expected result, role, fixture instructions.
3. Chuẩn bị dữ liệu và token test đúng với case.
4. Chạy request.
5. Đọc tab **Test Results**. PASS ở đây chỉ xác nhận các assertion HTTP tổng quát của collection.
6. Đối chiếu response và trạng thái dữ liệu thực tế với expected result. Nếu invariant yêu cầu database snapshot, owner khác, tồn kho hoặc cleanup thì kiểm tra riêng.
7. Ghi nhận kết quả qua terminal interactive ở mục 5.

Không chạy toàn collection một cách mù quáng nếu chưa chuẩn bị fixtures: một số request tạo/sửa/xóa dữ liệu và không tự seed hay cleanup fixture cho từng case.

### Chạy collection từ Terminal bằng Newman

Sau khi đã chọn environment và điền token/fixture phù hợp:

```cmd
npm run test:sheet:postman
```

Newman gửi tuần tự các request có trong collection và in status/test result theo từng request. Newman không chạy 72 case UI, unit, linked-suite hoặc external nằm ngoài collection.

## 4. Chạy automation theo từng TC trên Terminal

Chạy một case theo mã trên sheet:

```cmd
npm run test:sheet -- --id TC131
```

Chạy toàn bộ mapping theo thứ tự sheet:

```cmd
npm run test:sheet -- --all
```

Với mỗi case, runner in số thứ tự, mã TC, objective, expected result, request design/steps và trạng thái trước khi chuyển sang case kế tiếp. Những case đã có automation được chạy qua runner tương ứng. Các case `MANUAL` sẽ hiện `MANUAL_PENDING` trong chế độ này; runner không tự gửi request hoặc tự khẳng định PASS cho case thủ công.

### Walkthrough tương tác cho case thủ công

Để chạy từng case thủ công một cách tuần tự, mở Postman/browser thực hiện case đang hiển thị rồi nhập kết quả vào Terminal:

```cmd
npm run test:sheet:interactive -- --all
```

Có thể chọn một case:

```cmd
npm run test:sheet:interactive -- --id TC001
```

Runner hỏi tester ID nếu chưa truyền `--tester`; environment mặc định là `local_test`. Ví dụ chỉ định rõ:

```cmd
npm run test:sheet:interactive -- --all --tester QA-01 --environment local_test
```

Tại mỗi case thủ công:

1. Đọc objective, expected result, endpoint design và các bước được in.
2. Thực hiện request/flow trong Postman hoặc browser.
3. Nhập kết quả:
   - `p`: PASS
   - `f`: FAIL
   - `b`: BLOCKED
   - `s`: SKIPPED
   - `q`: dừng walkthrough
4. Nhập actual result. Với FAIL/BLOCKED, nhập thêm defect ID hoặc ghi chú/lý do.

Mỗi kết quả được append vào `tests/catalog/manual-execution.csv`; `q` giữ nguyên các kết quả đã ghi trước đó. Case external không được gọi và được ghi `BLOCKED_EXTERNAL`. Interactive mode ghi nhận kết quả do tester cung cấp, không tự xác minh response hay database.

## 5. Đọc status và report

| Status | Ý nghĩa |
|---|---|
| `PASS` | Automation thành công hoặc tester xác nhận expected result đạt |
| `FAIL` | Assertion/test hoặc kết quả thực tế không đạt |
| `MANUAL_PENDING` | Chưa có kết quả thủ công; không phải PASS |
| `BLOCKED` | Không thể chạy do thiếu database, token, fixture hoặc điều kiện môi trường |
| `BLOCKED_EXTERNAL` | Cần evidence thật từ provider/sandbox; không gọi callback external |
| `SKIPPED` | Tester chủ động bỏ qua case |

Terminal tạo report theo mỗi lượt tại `test-results/catalog/<run-id>/`, gồm `summary.json`, `execution.csv`, `sheet-execution.csv` (giữ cả mã TC trên sheet và mã catalog), `junit.xml` và log. Kết quả manual được lưu riêng trong `tests/catalog/manual-execution.csv`. Mã thoát khác 0 nghĩa là còn FAIL, BLOCKED, MANUAL_PENDING hoặc trạng thái chưa đạt khác; xem status của từng TC thay vì chỉ dựa vào mã thoát.

## 6. Thêm test case mới

Sheet hai cột chỉ chứa objective và expected result, nên không đủ thông tin để tự suy ra method, endpoint, role, body, fixture hoặc oracle. Để case mới thực thi được:

1. Thêm objective và expected result vào sheet.
2. Thêm một enriched case tương ứng vào `tests/catalog/test-cases.csv` với ID duy nhất, preconditions, test data, steps, expected result, execution mode và runner phù hợp.
3. Nếu dùng sheet hai cột, objective phải khớp chính xác với `Test Objective` của catalog; nếu dùng sheet đầy đủ, điền `Mã TC trong source`.
4. Sinh lại và xác minh collection:

```cmd
npm run test:sheet:generate
npm run test:sheet:check
```

5. Chạy case mới bằng `npm run test:sheet -- --id <TC-ID>` hoặc chọn `--interactive` nếu là manual.

Nếu thiếu mapping, generator dừng và nêu dòng chưa được enrich; không tạo request giả hay kết quả PASS-shaped.

## 7. Xác minh bộ công cụ

Các lệnh kiểm tra mapping/generator:

```cmd
npm run test:catalog:unit
npm run test:sheet:check
```

Nếu cần kiểm tra log manual:

```cmd
npm run test:manual:validate
```
