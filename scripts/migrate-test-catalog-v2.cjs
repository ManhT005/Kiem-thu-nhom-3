#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { HEADERS } = require("../tests/automation/catalog-lib.cjs");

const ROOT = path.resolve(__dirname, "..");
const CATALOG = path.join(ROOT, "tests/catalog/test-cases.csv");
const GAP_CASES = [
  ["PROD-19", "Reject upload with an unsupported image extension or mismatched MIME type", "P1", "FR-02", "MANUAL", "", "", "MANUAL", "A synthetic SVG or text file and a valid-looking image extension with non-image MIME content are rejected; no product or upload file is created."],
  ["PROD-20", "Reject product image upload at 5 MB plus one byte and verify the 5 MB boundary", "P1", "FR-02", "MANUAL", "", "", "MANUAL", "A valid image at exactly 5 MB is accepted; a 5 MB + 1 byte image is rejected by the configured limit; cleanup leaves no product or orphan file."],
  ["PROD-21", "Do not remove a product-size variant while its stock is positive", "P1", "FR-02", "Needs implementation", "LINKED_INVENTORY_INTEGRITY", "backend/tests/integration/inventory-integrity.test.js", "LINKED_SUITE", "The save request is rejected with VARIANT_HAS_STOCK and the existing variant and stock quantity remain unchanged."],
  ["PROD-22", "Disable a zero-stock product-size variant without deleting its row or inventory history", "P1", "FR-02", "Needs implementation", "LINKED_INVENTORY_INTEGRITY", "backend/tests/integration/inventory-integrity.test.js", "LINKED_SUITE", "The variant row remains with is_active = 0; stock stays zero and prior InventoryMovement rows remain present."],
  ["PROD-23", "Prevent product deletion from removing inventory movement history", "P1", "FR-02", "Manual", "", "", "MANUAL", "Deletion is rejected while an inventory movement references the product; the product, movement rows, and image file remain unchanged."],
  ["PROD-24", "Prevent product deletion from breaking historical order items", "P1", "FR-02", "Manual", "", "", "MANUAL", "Deletion is rejected with HTTP 409 under the current controller contract; product and order item rows remain unchanged."],
  ["USER-13", "Validate Vietnamese mobile number prefixes and ten-digit boundaries", "P1", "FR-01.4", "Needs implementation", "NODE_USER_VALIDATION", "backend/tests/user-validator.test.js", "NODE_TEST", "Accept 03/05/07/08/09 prefixes with eight further digits; reject nine or eleven digits, letters, and unsupported prefixes."],
  ["USER-14", "Prevent profile and address IDOR across profile, default-address, and delete operations", "P0", "FR-01.4", "Needs implementation", "LINKED_USER_VOUCHER_INTEGRITY", "backend/tests/integration/user-voucher-integrity.test.js", "LINKED_SUITE", "Requests authenticated as user A never read or mutate user B data; database snapshots for B are unchanged."],
  ["ORDER-26", "Repeat checkout with the same idempotency key and identical payload", "P0", "FR-04.1", "Needs implementation", "LINKED_ORDER_PAYMENT", "backend/tests/integration/payment-integrity.test.js", "LINKED_SUITE", "Independent retries return the same order ID; exactly one order, one stock decrement, and one ledger/history transition exist."],
  ["ORDER-27", "Reject checkout with the same idempotency key and a changed payload", "P0", "FR-04.1", "Needs implementation", "LINKED_ORDER_PAYMENT", "backend/tests/integration/payment-integrity.test.js", "LINKED_SUITE", "The changed request rejects with IDEMPOTENCY_CONFLICT; order count, stock, voucher usage, and movement history do not change a second time."],
  ["ORDER-28", "Reject duplicate product-size entries in one checkout request", "P1", "FR-04.1", "Needs implementation", "NODE_ORDER_VALIDATION", "backend/tests/order-service.test.js", "NODE_TEST", "The service rejects with ORDER_DUPLICATE_ITEM before transaction creation or repository writes."],
  ["INV-13", "Prevent direct stock changes through the legacy inventory endpoint", "P0", "FR-05.3", "Needs implementation", "LINKED_COMMERCE_JOURNEYS", "backend/tests/integration/commerce-reporting-journeys.test.js", "LINKED_SUITE", "The legacy endpoint returns the contract-defined rejection (409 INVENTORY_ADJUSTMENT_REQUIRED if mounted); stock and InventoryMovement remain unchanged."],
  ["PAY-11", "Flag reconciliation amount mismatch and report the affected order", "P0", "FR-08.4", "Needs implementation", "LINKED_PAYMENT_RECONCILIATION", "backend/tests/integration/dashboard-reporting.test.js", "LINKED_SUITE", "The order is returned with AMOUNT_MISMATCH, correct order ID and amount; summary totals count distinct orders and expose overlapping groups."],
  ["PAY-12", "Flag multiple paid attempts and report overlapping reconciliation groups", "P0", "FR-08.4", "Needs implementation", "LINKED_PAYMENT_RECONCILIATION", "backend/tests/integration/dashboard-reporting.test.js", "LINKED_SUITE", "The order is returned with MULTIPLE_PAID; summary groupsOverlap is true and group counts are not treated as mutually exclusive."],
  ["PAY-13", "Flag voucher redemption state inconsistent with the order payment state", "P1", "FR-08.4", "Needs implementation", "LINKED_PAYMENT_RECONCILIATION", "backend/tests/integration/dashboard-reporting.test.js", "LINKED_SUITE", "The order appears only when its persisted redemption state violates the reconciliation rule; a GET does not modify the order or redemption."],
  ["PAY-14", "Redact payment credentials, provider payload, and customer PII from reconciliation output", "P0", "FR-08.4", "Needs implementation", "LINKED_PAYMENT_RECONCILIATION", "backend/tests/integration/dashboard-reporting.test.js", "LINKED_SUITE", "Serialized list and summary omit payment URL, signature, access token, raw callback payload, email, phone, and customer address; a GET causes no writes."],
  ["E2E-22", "Redirect legacy HTML routes to canonical page routes and preserve query encoding", "P1", "FR-09", "Needs implementation", "LINKED_PAGE_ROUTES", "backend/tests/page-routes.test.js", "LINKED_SUITE", "Legacy routes respond 301 with the expected canonical Location; encoded query values remain intact."],
  ["E2E-23", "Do not serve private HTML, environment files, backend source, or traversal paths", "P0", "FR-09", "Needs implementation", "LINKED_PAGE_ROUTES", "backend/tests/page-routes.test.js", "LINKED_SUITE", "Direct requests for private paths and encoded traversal return 404/403 per the current route contract and never return file contents."],
  ["E2E-24", "Stored product-name markup renders as text and does not execute script", "P0", "FR-09", "Manual", "", "", "MANUAL", "The persisted harmless XSS marker is visible as text in product list, detail, and admin views; no script or event handler executes."],
  ["E2E-25", "Stored order-note markup renders safely in order history and admin detail", "P0", "FR-09", "Manual", "", "", "MANUAL", "The harmless marker is rendered as text in customer and admin order views; no script or event handler executes; fixture is removed afterward."],
  ["E2E-26", "Stored account-lock reason renders safely in the user audit view", "P0", "FR-09", "Manual", "", "", "MANUAL", "The persisted harmless marker is rendered as text in the admin audit view and no script or event handler executes."],
];

function parseCsv(source) {
  const text = String(source).replace(/^\uFEFF/, "");
  const rows = []; let row = [], cell = "", quoted = false, afterQuote = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quoted) {
      if (ch === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
      else if (ch === '"') { quoted = false; afterQuote = true; }
      else cell += ch;
      continue;
    }
    if (afterQuote && ch !== "," && ch !== "\r" && ch !== "\n" && !/[ \t]/.test(ch)) throw new Error(`Unexpected CSV character at ${index}`);
    if (ch === '"') { if (cell.trim()) throw new Error(`Unexpected quote at ${index}`); cell = ""; quoted = true; afterQuote = false; }
    else if (ch === ",") { row.push(afterQuote ? cell : cell.trim()); cell = ""; afterQuote = false; }
    else if (ch === "\n") { row.push(afterQuote ? cell : cell.replace(/\r$/, "").trimEnd()); if (row.some((value) => value.trim())) rows.push(row); row = []; cell = ""; afterQuote = false; }
    else if (!(afterQuote && /[ \t]/.test(ch))) cell += ch;
  }
  if (quoted) throw new Error("Unterminated quoted CSV field");
  if (cell || row.length || afterQuote) { row.push(afterQuote ? cell : cell.replace(/\r$/, "")); if (row.some((value) => value.trim())) rows.push(row); }
  if (rows.length < 2) throw new Error("Catalog must include a header and at least one case");
  const headers = rows[0].map((value) => value.trim());
  if (new Set(headers).size !== headers.length) throw new Error("Catalog has duplicate headers");
  return { headers, records: rows.slice(1).map((values, index) => {
    if (values.length > headers.length && values.slice(headers.length).some((value) => value.trim())) throw new Error(`Too many CSV values at row ${index + 2}`);
    return Object.fromEntries(headers.map((header, column) => [header, values[column] ?? ""]));
  }) };
}

function requirementFor(id, feature) {
  const gap = GAP_CASES.find((item) => item[0] === id);
  if (gap) return gap[3];
  if (feature === "AUTH") return "P6-REQ-03";
  if (feature === "USER") return "FR-01.4;P6-REQ-03";
  if (["CAT", "PROD"].includes(feature)) return "FR-02;P6-REQ-06";
  if (feature === "VOUCHER") return "P6-REQ-01;P6-REQ-06";
  if (feature === "CART") return "P6-REQ-01;P6-REQ-06";
  if (feature === "ORDER") return /^ORDER-(?:26|27|28)$/.test(id) ? "FR-04.1" : "P6-REQ-01;P6-REQ-06";
  if (feature === "INV") return id === "INV-13" ? "FR-05.3" : "FR-05;P6-REQ-02";
  if (feature === "DASH") return /DASH-0[123]/.test(id) ? "P5-REQ-03" : /DASH-10/.test(id) ? "P5-REQ-09" : "P5-REQ-01;P5-REQ-02;P5-REQ-04";
  if (feature === "PAY") return Number(id.split("-").at(-1)) >= 11 ? "FR-08.4;P5-REQ-09" : id === "PAY-10" ? "P5-REQ-10" : "P5-REQ-06;P5-REQ-07;P5-REQ-08";
  if (feature === "E2E") return Number(id.split("-").at(-1)) >= 22 ? "FR-09;P6-REQ-05" : "P6-REQ-01;P6-REQ-05";
  if (feature === "WB-INV") return "P6-REQ-02;P6-REQ-07";
  return "P6-REQ-06";
}

function featureFor(id) {
  if (/^WB-INV-/.test(id)) return "INV";
  if (/^BB-V-/.test(id)) return "VOUCHER";
  return id.split("-")[0];
}

function endpointFor(id, feature, objective) {
  const number = Number(id.split("-").at(-1));
  if (feature === "WB-INV") return { method: "NODE_TEST", path: "backend/tests/inventory-movement-whitebox-personal.test.js" };
  if (feature === "AUTH") return number <= 9 ? { method: "POST", path: "/api/auth/register" }
    : number <= 14 ? { method: "POST", path: "/api/auth/login" } : { method: "GET", path: "/api/cart" };
  if (feature === "USER") {
    if (number <= 2) return { method: "GET", path: "/api/users/profile" };
    if (number <= 7 || number === 13) return { method: "PUT", path: "/api/users/profile" };
    if (number === 8) return { method: "POST", path: "/api/users/address" };
    if (number === 9) return { method: "PUT", path: "/api/users/address/{addressId}" };
    if (number === 10 || number === 14) return { method: "DELETE", path: "/api/users/address/{addressId}" };
    if (number === 11) return { method: "PUT", path: "/api/users/address/{addressId}/default" };
    if (number === 12) return { method: "PUT", path: "/api/admin/users/{userId}/lock" };
  }
  if (feature === "CAT") {
    if (number <= 3) return { method: "GET", path: number === 1 ? "/api/categories" : "/api/categories/{categoryId}" };
    if (number === 6) return { method: "PUT", path: "/api/categories/{categoryId}" };
    if (number === 7) return { method: "DELETE", path: "/api/categories/{categoryId}" };
    return { method: "POST", path: "/api/categories" };
  }
  if (feature === "PROD") {
    if (number <= 3) return { method: "GET", path: number === 1 || number === 18 ? "/api/products" : "/api/products/{productId}" };
    if (number === 8 || number === 9 || number === 16 || number === 17 || number === 21 || number === 22) return { method: "PUT", path: "/api/products/{productId}" };
    if (number === 10 || number === 23 || number === 24) return { method: "DELETE", path: "/api/products/{productId}" };
    return { method: "POST", path: "/api/products" };
  }
  if (feature === "CART") {
    if (number === 8 || number === 9 || number === 12 || number === 13 || number === 15) return { method: "GET", path: "/api/cart" };
    if (number === 10) return { method: "PUT", path: "/api/cart/update" };
    if (number === 11) return { method: "POST", path: "/api/cart/remove" };
    return { method: "POST", path: "/api/cart/add" };
  }
  if (feature === "ORDER") {
    if (number <= 12 || number >= 26) return { method: "POST", path: "/api/orders/create" };
    if (number === 13 || number === 22) return { method: "GET", path: number === 13 ? "/api/orders/my-orders" : "/api/orders/admin/filter" };
    if (number === 14 || number === 15) return { method: "GET", path: "/api/orders/{orderId}/history" };
    if (number >= 16 && number <= 20) return { method: "PUT", path: "/api/orders/{orderId}/cancel" };
    if (number === 21) return { method: "GET", path: "/api/orders/admin/filter" };
    return { method: "PUT", path: "/api/orders/{orderId}/status" };
  }
  if (feature === "INV") {
    if (number === 13) return { method: "PUT", path: "/api/kho/{productId}" };
    if (number === 1) return { method: "GET", path: "/api/kho" };
    if (number === 12) return { method: "PUT", path: "/api/kho/{productId}" };
    if (number <= 4) return { method: "POST", path: "/api/inventory/receipts" };
    if (number === 5) return { method: "GET", path: "/api/inventory/receipts/{receiptId}" };
    if (number === 6 || number === 8) return { method: "POST", path: "/api/inventory/receipts/{receiptId}/post" };
    if (number === 7) return { method: "GET", path: "/api/inventory/movements" };
    if (number === 9) return { method: "PUT", path: "/api/inventory/receipts/{receiptId}" };
    if (number === 10 || number === 11) return { method: "GET", path: "/api/inventory/low-stock" };
  }
  if (feature === "DASH") {
    if (number === 7) return { method: "GET", path: "/api/admin/dashboard/top-products" };
    if ([5, 6, 8, 9].includes(number)) return { method: "GET", path: "/api/admin/dashboard/revenue-chart" };
    return { method: "GET", path: "/api/admin/dashboard/summary" };
  }
  if (feature === "PAY") {
    if (number >= 11) return { method: "GET", path: "/api/admin/payments/reconciliation" };
    if (number === 9) return { method: "GET", path: "/api/payments/momo/orders/{orderId}/status" };
    if (number === 5 || number === 6 || number === 7 || number === 8 || number === 10) return { method: "POST", path: "/api/payments/momo/ipn" };
    return { method: "POST", path: "/api/payments/momo/create" };
  }
  if (feature === "VOUCHER") return { method: "POST", path: number === 3 || number === 4 || number === 19 || number === 20 ? "/api/admin/vouchers" : "/api/vouchers/validate" };
  if (feature === "E2E") {
    if ([1, 14].includes(number)) return { method: "GET", path: "/register" };
    if ([12, 15, 20].includes(number)) return { method: "GET", path: "/login" };
    if ([2, 11, 12, 18, 24].includes(number)) return { method: "GET", path: "/products/{productId}" };
    if ([3, 4, 7, 16].includes(number)) return { method: "GET", path: "/cart" };
    if ([5, 10, 17, 25].includes(number)) return { method: "GET", path: "/orders" };
    if ([6, 18, 26].includes(number)) return { method: "GET", path: "/admin" };
    if (number === 8) return { method: "GET", path: "/staff" };
    if (number === 9) return { method: "GET", path: "/admin" };
    if (number === 13) return { method: "GET", path: "/products" };
    if (number === 19) return { method: "GET", path: "/products/{productId}" };
    if (number === 21) return { method: "GET", path: "/" };
    if (number === 22) return { method: "GET", path: "/html/login.html" };
    if (number === 23) return { method: "GET", path: "/.env" };
  }
  return { method: "GET", path: "/" };
}

function requestBodyFor(feature, id, objective) {
  const text = objective.toLowerCase(), email = `qa-${id.toLowerCase()}@example.test`;
  if (feature === "AUTH") {
    if (Number(id.split("-").at(-1)) >= 15) {
      if (id === "AUTH-16") return { authorization: "Bearer malformed-test-token" };
      if (id === "AUTH-17") return { authorizationFixture: "Create an already-expired JWT with the test-only signing key" };
      return {};
    }
    const authEmail = text.includes("đã tồn tại") ? `existing-${id.toLowerCase()}@example.test`
      : /thiếu ký tự @/.test(text) ? `qa-${id.toLowerCase()}example.test`
        : /thiếu phần domain/.test(text) ? `qa-${id.toLowerCase()}@`
          : /khoảng trắng/.test(text) ? `qa ${id.toLowerCase()}@example.test`
            : /email không tồn tại/.test(text) ? `unknown-${id.toLowerCase()}@example.test` : email;
    const password = /ngắn hơn|short/.test(text) ? "short" : /32 ký tự/.test(text) ? "A".repeat(32) : /dài hơn 32/.test(text) ? "A".repeat(33) : /mật khẩu sai/.test(text) ? "WrongPass!123" : "ValidPass!123";
    if (/đăng nhập|login/.test(text)) return { email: /bỏ trống email/.test(text) ? "" : authEmail, password: /bỏ trống mật khẩu/.test(text) ? "" : password };
    return { ten: `QA ${id}`, email: authEmail, matKhau: password };
  }
  if (feature === "USER") return { username: `QA ${id}`, phone: /chứa chữ/.test(text) ? "09012345x7" : /ngắn hơn/.test(text) ? "090123456" : /dài hơn/.test(text) ? "09012345678" : "0901234567", address: `Synthetic address ${id}`, userId: "<created-user-id>", addressId: "<created-address-id>" };
  if (feature === "CAT") return { tenDanhMuc: `QA ${id}`, categoryId: "<created-category-id>" };
  if (feature === "PROD") {
    const product = { tenSP: `QA ${id}`, gia: 2500, moTa: `Synthetic product ${id}`, categories: ["<existing-category-id>"], sizes: ["M"] };
    if (id === "PROD-21") product.sizes = ["M"];
    if (id === "PROD-22") product.sizes = [];
    if (/upload|ảnh/.test(text) || /^PROD-(?:19|20)$/.test(id)) {
      product.multipartField = "anhSP";
      product.fileVariants = id === "PROD-19" ? [
        { fileName: "qa.svg", mimeType: "image/svg+xml", bytes: 256 },
        { fileName: "qa.txt", mimeType: "text/plain", bytes: 256 },
        { fileName: "qa.png", mimeType: "text/plain", bytes: 256 },
      ] : id === "PROD-20" ? [
        { fileName: "qa-boundary.png", mimeType: "image/png", bytes: 5242880 },
        { fileName: "qa-too-large.png", mimeType: "image/png", bytes: 5242881 },
      ] : [{ fileName: "qa-image.png", mimeType: /không phải ảnh/.test(text) ? "text/plain" : "image/png", bytes: /vượt/.test(text) ? 5242881 : 256 }];
    }
    return product;
  }
  if (feature === "CART") return { maSP: "<fixture-product-id>", maSize: "<fixture-size-id>", soLuong: /bằng 0/.test(text) ? 0 : /số âm/.test(text) ? -1 : /không phải số nguyên/.test(text) ? 1.5 : 1, userId: "<created-user-id>" };
  if (feature === "ORDER") return { maPTTT: "<fixture-payment-method-id>", items: [{ maSP: "<fixture-product-id>", maSize: "<fixture-size-id>", soLuongMua: /bằng 0/.test(text) ? 0 : 1 }], idempotencyKey: `qa-${id}-<uuid>`, tenNguoiNhan: "QA Recipient", sdt: "0901234567", diaChiGiaoHang: `Synthetic address ${id}` };
  if (feature === "INV") return { maSP: "<fixture-product-id>", maSize: "<fixture-size-id>", soLuongTon: 5, items: [{ maSP: "<fixture-product-id>", maSize: "<fixture-size-id>", soLuongNhap: 5, donGiaNhap: 100 }], reason: `QA ${id}`, idempotencyKey: `qa-${id}-<uuid>` };
  if (feature === "PAY") return { orderId: "<fixture-order-id>", from: "<ISO-8601-start>", to: "<ISO-8601-end>", status: id === "PAY-11" ? "AMOUNT_MISMATCH" : id === "PAY-12" ? "MULTIPLE_PAID" : id === "PAY-13" ? "VOUCHER_MISMATCH" : "ALL" };
  if (feature === "VOUCHER") return { voucherCode: `QA-${id}`, items: [{ maSP: "<fixture-product-id>", maSize: "<fixture-size-id>", soLuongMua: 1, gia: 1 }], subtotal: 1 };
  if (feature === "E2E" && /xss|script|HTML|markup|hiển thị an toàn/i.test(objective)) {
    return { harmlessMarker: "<img src=x onerror=\"document.documentElement.dataset.qaXss='executed'\">", targetField: id === "E2E-24" ? "tenSP" : id === "E2E-25" ? "ghiChu" : "reason" };
  }
  return {};
}

function requestQueryFor(feature, id) {
  const number = Number(id.split("-").at(-1));
  if (feature === "DASH") return { from: "2091-01-01", to: "2091-01-08", ...(number === 7 ? { limit: 5, sort: "quantity" } : number === 5 || number === 9 ? { groupBy: "day" } : {}) };
  if (feature === "PAY" && number >= 11) return { from: "2091-01-01", to: "2091-01-08", status: number === 11 ? "AMOUNT_MISMATCH" : number === 12 ? "MULTIPLE_PAID" : number === 13 ? "VOUCHER_MISMATCH" : "ALL" };
  if (feature === "ORDER" && [21, 22].includes(number)) return { trangThai: "Chờ xác nhận", page: 1, limit: 20 };
  if (feature === "INV" && [10, 11].includes(number)) return { threshold: 5 };
  if (feature === "PROD" && number === 18) return { keyword: "<script>alert(1)</script>" };
  return {};
}

function outcomeFor(objective) {
  const text = objective.toLowerCase();
  if (/external|sandbox/.test(text)) return { outcome: "BLOCKED_EXTERNAL", oracle: objective, assertions: ["Do not report provider acceptance without a real signed callback against the approved sandbox."] };
  if (/xss|script|markup|html/.test(text)) return { outcome: "safe-render", oracle: objective, assertions: ["The harmless marker is displayed as text.", "The QA execution marker is not set; no script or event handler runs."] };
  if (/không đăng nhập xem được|guest.*can view|không làm giảm tồn kho|không consume|không tiêu thụ|không tính đơn đã hủy|không để lộ|không hiển thị stack trace/.test(text)) return { outcome: "safe-or-read-only", oracle: objective, invariants: ["The visible result matches the objective and no unrelated or protected state is changed."] };
  if (/không|từ chối|reject|cannot|invalid|not found|ngăn|prevent|đã tồn tại|sai/.test(text)) return { outcome: "reject-or-deny", oracle: objective, invariants: ["Capture the contract response and confirm the protected record or resource did not change."] };
  if (/luồng|journey/.test(text)) return { outcome: "complete-journey", oracle: objective, invariants: ["Verify each state transition and its persisted inventory/order/payment effects."] };
  return { outcome: "accept-or-return-data", oracle: objective, invariants: ["Verify the requested response and the corresponding persisted state or returned data."] };
}

function buildCaseDetails(row, gap) {
  const id = row["Test Case ID"], objective = row["Test Objective"], feature = featureFor(id);
  const endpoint = /^WB-INV-/.test(id) ? { method: "NODE_TEST", path: "backend/tests/inventory-movement-whitebox-personal.test.js" } : endpointFor(id, feature, objective);
  const roleMatch = objective.match(/admin|staff|khách hàng|khách|customer|user/i);
  const role = id === "AUTH-18" ? "customer" : /admin/i.test(roleMatch?.[0] || "") ? "admin" : /staff/i.test(roleMatch?.[0] || "") ? "staff" : /khách hàng|khách|customer|user/i.test(roleMatch?.[0] || "") ? "customer" : "guest";
  const requestBody = requestBodyFor(feature, id, objective);
  const requestQuery = requestQueryFor(feature, id);
  const requestHeaders = requestBody.authorization ? { Authorization: requestBody.authorization } : id === "AUTH-17" ? { Authorization: "Bearer <expired-test-only-token>" } : {};
  if (requestBody.authorization) delete requestBody.authorization;
  if (requestBody.authorizationFixture) delete requestBody.authorizationFixture;
  const commonData = { caseId: id, fixtureAccount: `qa-${id.toLowerCase()}@example.test`, role, endpoint, requestHeaders, requestBody, requestQuery,
    fixturePolicy: "Create all records with this case ID as a prefix in the isolated *_test database; replace <fixture-...> with IDs recorded from setup.",
    syntheticOnly: true };
  const automated = row["Automation Status"] === "Automated";
  let preconditions, steps, expected;
  if (automated) {
    preconditions = ["Run the allowlisted test file shown in Automation Script / Collection.", "For database suites, use NODE_ENV=test and a dedicated database ending in _test."];
    steps = [{ action: "Execute the selected Test Case ID through the catalog runner", input: { id, automationKey: row["Automation Key"] }, observation: "The runner reports an exact test-title match and its assertions." }];
    expected = { oracle: objective, evidence: ["Every assertion in the mapped test file passes; a missing title or non-zero child exit is not a pass."] };
  } else {
    const isUi = feature === "E2E";
    preconditions = ["Use a local or approved test environment only; its database name must end in _test.", `Prepare a disposable ${role} account and synthetic fixture records for ${feature}; use the exact values in Test Data (JSON).`, "Record starting state for any product, order, stock, voucher, or payment row that this case can mutate."];
    steps = isUi ? [
      { action: `Open the canonical UI route ${endpoint.path}`, input: commonData, observation: "The requested page loads in the test session without exposing a private file route." },
      { action: "Perform the interaction described in Test Objective with the supplied synthetic data", input: requestBody, observation: "The UI response matches the outcome described in the case objective." },
      { action: "Inspect the resulting page and persisted state, then capture redacted evidence", input: { evidence: "screenshot and relevant state delta" }, observation: "The result and cleanup state match Expected Result (JSON)." },
    ] : [
      { action: `Prepare the fixture records and account for ${id}`, input: commonData, observation: "The test-only account and prerequisite records exist; starting counts are recorded." },
      { action: `Send ${endpoint.method} ${endpoint.path}`, input: { method: endpoint.method, path: endpoint.path, role, headers: requestHeaders, query: requestQuery, body: requestBody, multipartField: requestBody.multipartField || "" }, observation: "Record HTTP status and the response fields needed to evaluate the case objective." },
      { action: "Check the independent data oracle and clean up only records created for this case", input: { verify: "starting versus ending state", cleanupPrefix: `qa-${id}` }, observation: "The response and persisted-state outcome match the documented contract; no unrelated record changes." },
    ];
    expected = outcomeFor(objective);
  }
  const tags = [...new Set([feature.toLowerCase(), ...(id === "PROD-19" || id === "PROD-20" ? ["upload", "boundary"] : []), ...(id === "USER-14" ? ["security", "idor"] : []), ...(id.startsWith("ORDER-2") ? ["idempotency", "checkout"] : []), ...(id.startsWith("PAY-1") ? ["payment", "reconciliation"] : []), ...(id.startsWith("E2E-2") ? ["security", "ui"] : [])])];
  const requirement = requirementFor(id, feature);
  return {
    "Requirement ID": requirement || "", Feature: feature,
    Priority: gap?.[2] || (/payment|voucher|stock|security|auth|role|idempotency|hủy|xóa/i.test(objective) ? "P1" : "P2"),
    Preconditions: JSON.stringify(preconditions), "Test Data (JSON)": JSON.stringify(commonData),
    "Steps (JSON)": JSON.stringify(steps), "Expected Result (JSON)": JSON.stringify(expected),
    "Execution Mode": gap?.[7] || (id === "PAY-10" ? "EXTERNAL" : row["Automation Status"] === "Automated" ? (/^WB-INV/.test(id) ? "NODE_TEST" : "PLAYWRIGHT") : "MANUAL"),
    "Automation Spec (JSON)": "{}", Active: "true", Tags: JSON.stringify(tags),
  };
}

function quoteCsv(value) { return `"${String(value ?? "").replace(/"/g, '""')}"`; }
function serialize(headers, records) { return [headers, ...records.map((record) => headers.map((header) => record[header] ?? ""))].map((row) => row.map(quoteCsv).join(",")).join("\r\n") + "\r\n"; }

function migrate(source) {
  const { headers: oldHeaders, records: oldRecords } = parseCsv(source);
  const requiredOriginal = HEADERS.slice(0, 7);
  for (const field of requiredOriginal) if (!oldHeaders.includes(field)) throw new Error(`Missing legacy field: ${field}`);
  for (const field of oldHeaders) if (!HEADERS.includes(field)) throw new Error(`Unsupported existing catalog field would be dropped: ${field}`);
  const byId = new Set(oldRecords.map((row) => row["Test Case ID"]));
  if (byId.size !== oldRecords.length) throw new Error("Duplicate Test Case ID in existing catalog");
  const records = oldRecords.map((old) => {
    const gap = GAP_CASES.find((item) => item[0] === old["Test Case ID"]);
    return { ...Object.fromEntries(HEADERS.map((header) => [header, old[header] ?? ""])), ...buildCaseDetails(old, gap) };
  });
  const additions = [];
  for (const [id, objective, priority, requirement, status, key, script, mode, expectedText] of GAP_CASES) {
    if (byId.has(id)) throw new Error(`Gap ID ${id} already exists; inspect it before migration`);
    const gap = GAP_CASES.find((item) => item[0] === id);
    const base = { "Test Case ID": id, "Test Objective": objective, "Test Design": ["PROD-21", "PROD-22", "USER-14", "ORDER-26", "ORDER-27", "INV-13", "PAY-11", "PAY-12", "PAY-13", "PAY-14", "E2E-22", "E2E-23"].includes(id) ? "Hybrid" : ["USER-13", "ORDER-28"].includes(id) ? "White-box" : "Black-box",
      "Test Level": ["PROD-21", "PROD-22", "USER-14", "ORDER-26", "ORDER-27", "INV-13", "PAY-11", "PAY-12", "PAY-13", "PAY-14"].includes(id) ? "Integration" : id.startsWith("E2E") ? "E2E" : id === "USER-13" || id === "ORDER-28" ? "Unit" : "API",
      "Automation Status": status, "Automation Key": key, "Automation Script / Collection": script };
    const details = buildCaseDetails(base, gap);
    const expected = JSON.parse(details["Expected Result (JSON)"]);
    expected.assertions = [expectedText];
    details["Expected Result (JSON)"] = JSON.stringify(expected);
    additions.push({ ...base, ...details });
    byId.add(id);
  }
  records.push(...additions);
  return { records, csv: serialize(HEADERS, records), addedIds: additions.map((row) => row["Test Case ID"]) };
}

function main(argv = process.argv.slice(2)) {
  const dryRun = argv.includes("--dry-run");
  if (argv.some((arg) => !["--dry-run"].includes(arg))) throw new Error("Usage: node scripts/migrate-test-catalog-v2.cjs [--dry-run]");
  const original = fs.readFileSync(CATALOG, "utf8");
  const result = migrate(original);
  console.log(JSON.stringify({ sourceRows: parseCsv(original).records.length, outputRows: result.records.length, addedIds: result.addedIds, dryRun }, null, 2));
  if (dryRun) return;
  if (parseCsv(original).headers.length === HEADERS.length) throw new Error("Catalog already uses the v2 schema; refusing to overwrite it");
  const backupDirectory = path.join(ROOT, "test-results/catalog/backups");
  fs.mkdirSync(backupDirectory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(backupDirectory, `test-cases-before-v2-${stamp}.csv`);
  fs.copyFileSync(CATALOG, backup, fs.constants.COPYFILE_EXCL);
  const temporary = `${CATALOG}.${process.pid}.tmp`;
  try { fs.writeFileSync(temporary, result.csv, { encoding: "utf8", flag: "wx" }); fs.renameSync(temporary, CATALOG); }
  catch (error) { try { fs.rmSync(temporary, { force: true }); } catch {} throw error; }
  console.log(`Backup: ${path.relative(ROOT, backup)}`);
  console.log(`Migrated catalog: ${path.relative(ROOT, CATALOG)}`);
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.stack || error.message); process.exitCode = 1; }
}

module.exports = { GAP_CASES, parseCsv, featureFor, requirementFor, endpointFor, requestBodyFor, outcomeFor, buildCaseDetails, migrate };
