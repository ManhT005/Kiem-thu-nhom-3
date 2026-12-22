import "dotenv/config";
import test, { after, afterEach, before } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import jwt from "jsonwebtoken";
import app from "../../app.js";
import db from "../../config/db.js";
import { SECRET_KEY } from "../../config/config.js";
import { createMomoPaymentForOrder } from "../../services/payment.service.js";
import { buildMomoIpnSignatureString } from "../../services/momo.service.js";
import catalogLib from "../../../tests/automation/catalog-lib.cjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../");
const catalogPath = path.join(root, "tests", "catalog", "test-cases.csv");
const fixturePath = path.join(root, "test-results", "sheet-fixtures", "sheet-fixtures.json");
const pool = db.promise();
const { parseCsv } = catalogLib;
const catalog = parseCsv(fs.readFileSync(catalogPath, "utf8"));
const rows = catalog.filter((row) => row["Automation Key"] === "SHEET_NODE_TESTS" && /^true$/i.test(row.Active));
let server;
let browser;
let baseUrl;
let fixtures;
let databaseSnapshot;
let originalFetch;
let originalPaymentEnvironment;
let activeCaseRow;

const paymentEnvironmentKeys = [
  "MOMO_ACCESS_KEY",
  "MOMO_SECRET_KEY",
  "APP_BASE_URL",
  "PUBLIC_API_URL",
];

function quoteIdentifier(value) {
  return `\`${String(value).replace(/`/g, "``")}\``;
}

async function captureDatabaseSnapshot() {
  const [tables] = await pool.query(
    `SELECT TABLE_NAME AS tableName, AUTO_INCREMENT AS autoIncrement
     FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'
     ORDER BY TABLE_NAME`,
  );
  const snapshot = [];
  for (const table of tables) {
    const [columns] = await pool.execute(
      `SELECT COLUMN_NAME AS columnName, EXTRA AS extra
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
       ORDER BY ORDINAL_POSITION`,
      [table.tableName],
    );
    const writableColumns = columns
      .filter((column) => !/GENERATED/i.test(column.extra))
      .map((column) => column.columnName);
    const columnSql = writableColumns.map(quoteIdentifier).join(", ");
    const [rows] = await pool.query(`SELECT ${columnSql} FROM ${quoteIdentifier(table.tableName)}`);
    snapshot.push({
      tableName: table.tableName,
      autoIncrement: table.autoIncrement,
      columns: writableColumns,
      rows,
    });
  }
  return snapshot;
}

async function restoreDatabaseSnapshot() {
  if (!databaseSnapshot) return;
  const connection = await pool.getConnection();
  try {
    await connection.query("SET FOREIGN_KEY_CHECKS = 0");
    for (const table of databaseSnapshot) {
      await connection.query(`DELETE FROM ${quoteIdentifier(table.tableName)}`);
    }
    for (const table of databaseSnapshot) {
      if (!table.rows.length) continue;
      const columnSql = table.columns.map(quoteIdentifier).join(", ");
      const rowSql = `(${table.columns.map(() => "?").join(", ")})`;
      for (let offset = 0; offset < table.rows.length; offset += 50) {
        const batch = table.rows.slice(offset, offset + 50);
        const values = batch.flatMap((row) => table.columns.map((column) => row[column]));
        await connection.query(
          `INSERT INTO ${quoteIdentifier(table.tableName)} (${columnSql}) VALUES ${batch.map(() => rowSql).join(", ")}`,
          values,
        );
      }
    }
    for (const table of databaseSnapshot) {
      const nextId = Number(table.autoIncrement);
      if (Number.isSafeInteger(nextId) && nextId > 0) {
        await connection.query(`ALTER TABLE ${quoteIdentifier(table.tableName)} AUTO_INCREMENT = ${nextId}`);
      }
    }
  } finally {
    try {
      await connection.query("SET FOREIGN_KEY_CHECKS = 1");
    } finally {
      connection.release();
    }
  }
}

async function restoreAfterCase() {
  if (!activeCaseRow) return;
  const data = JSON.parse(activeCaseRow["Test Data (JSON)"]);
  const method = String(data.endpoint?.method || "").toUpperCase();
  if (!String(data.endpoint?.path || "").startsWith("/api/") || ["GET", "HEAD"].includes(method)) return;
  await restoreDatabaseSnapshot();
}

function fixtureValue(name) {
  const key = name.toLowerCase().replace(/[_-]/g, "");
  const values = {
    addressid: fixtures.environmentValues.addressId,
    categoryid: fixtures.environmentValues.categoryId,
    orderid: fixtures.environmentValues.orderId,
    paymentmethodid: fixtures.environmentValues.paymentMethodId,
    productid: fixtures.environmentValues.productId,
    fixtureproductid: fixtures.environmentValues.productId,
    existingcategoryid: fixtures.environmentValues.categoryId,
    createdcategoryid: fixtures.environmentValues.categoryId,
    createduserid: fixtures.environmentValues.userId,
    createdaddressid: fixtures.environmentValues.addressId,
    fixtureotheruserid: fixtures.users.customerB,
    fixtureuserid: fixtures.environmentValues.userId,
    sizeid: fixtures.environmentValues.sizeId,
    fixturesizeid: fixtures.environmentValues.sizeId,
    receiptid: fixtures.environmentValues.receiptId,
    stockzeroproductid: fixtures.stockProducts.stockZeroA.productId,
    outofstockproductid: fixtures.stockProducts.stockZeroA.productId,
  };
  return values[key];
}

function replaceFixtures(value) {
  if (Array.isArray(value)) return value.map(replaceFixtures);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaceFixtures(item)]));
  if (typeof value !== "string") return value;
  return value
    .replace(/<(?:fixture|created|existing)-([a-z0-9-]+)>/gi, (match, name) => fixtureValue(name) ?? match)
    .replace(/\{(addressId|categoryId|orderId|paymentMethodId|productId|receiptId|sizeId)\}/g, (_match, name) => String(fixtureValue(name) ?? 99999999))
    .replace(/<uuid>/gi, () => randomUUID());
}

function tokenFor(role) {
  const normalized = String(role || "").toLowerCase();
  const userType = normalized === "staff" ? "staff" : normalized === "admin" ? "admin" : "user";
  const id = normalized === "staff" ? fixtures.users.staff
    : normalized === "admin" ? fixtures.users.admin
      : normalized === "customerb" ? fixtures.users.customerB : fixtures.users.customerA;
  return jwt.sign({ id, role: userType, token_version: 0 }, SECRET_KEY, { expiresIn: "10m" });
}

function roleForCase(row, data) {
  const overrides = {
    "CART-09": "customerB",
    "CART-15": "customerA",
    "DASH-04": "admin",
    "DASH-05": "admin",
    "DASH-06": "admin",
    "DASH-07": "admin",
    "DASH-10": "admin",
    "INV-07": "staff",
    "INV-06": "staff",
    "ORDER-15": "customerB",
    "ORDER-02": "customerA",
    "ORDER-03": "customerA",
    "ORDER-04": "customerA",
    "ORDER-05": "customerA",
    "ORDER-17": "customerA",
    "ORDER-18": "customerA",
    "ORDER-19": "customerA",
    "ORDER-20": "customerA",
    "PAY-09": "customerA",
    "USER-02": "customerB",
    "USER-04": "customerA",
    "USER-05": "customerA",
    "USER-06": "customerA",
    "USER-07": "customerA",
    "USER-08": "customerA",
    "USER-09": "customerA",
    "CAT-05": "admin",
    "CAT-06": "admin",
    "CAT-07": "admin",
    "CAT-10": "admin",
    "PROD-05": "admin",
    "PROD-06": "admin",
    "PROD-07": "admin",
    "CART-01": "customerA",
    "CART-02": "customerA",
    "CART-03": "customerA",
    "CART-04": "customerA",
    "CART-05": "customerA",
    "CART-06": "customerA",
    "CART-07": "customerA",
    "CART-10": "customerA",
    "CART-11": "customerA",
    "CART-14": "customerA",
    "CART-12": "customerB",
  };
  return overrides[row["Test Case ID"]] || data.role;
}

function requestBodyForCase(row, data) {
  const body = replaceFixtures(data.requestBody || data.endpoint?.body);
  switch (row["Test Case ID"]) {
    case "AUTH-02":
      body.email = "sheet194-user-a@example.test";
      break;
    case "AUTH-09":
      body.matKhau = "A".repeat(33);
      break;
    case "AUTH-14":
      body.email = "sheet194-user-a@example.test";
      body.password = fixtures.passwordForSeededTestAccounts;
      break;
    case "CART-02":
      body.maSP = 99999999;
      break;
    case "CART-03":
      body.maSize = 99999999;
      break;
    case "CART-04":
      body.soLuong = 0;
      break;
    case "CART-05":
      body.soLuong = -1;
      break;
    case "CART-06":
      body.soLuong = 1.5;
      break;
    case "CAT-05":
      body.tenDanhMuc = "   ";
      break;
    case "PROD-05":
      delete body.tenSP;
      break;
    case "PROD-06":
      body.gia = -100;
      break;
    case "PROD-07":
      body.gia = "not-a-number";
      break;
    case "ORDER-23":
      return { trangThai: "Đã xác nhận" };
    case "ORDER-24":
      return { trangThai: "Đang giao" };
    case "ORDER-25":
      return { trangThai: "Hoàn thành" };
    case "PAY-05":
      return data.preparedCallback;
    default:
      break;
  }
  if (["PROD-08", "PROD-09"].includes(row["Test Case ID"])) {
    delete body.categories;
    delete body.sizes;
  }
  if (data.endpoint?.path === "/api/inventory/receipts" && body.reason) {
    body.note = body.reason;
    delete body.reason;
  }
  return body;
}

async function prepareApiCase(row) {
  const initialStatuses = {
    "ORDER-18": "Đã xác nhận",
    "ORDER-19": "Đang giao",
    "ORDER-20": "Hoàn thành",
    "ORDER-24": "Đã xác nhận",
    "ORDER-25": "Đang giao",
  };
  const status = initialStatuses[row["Test Case ID"]];
  if (status) {
    await pool.execute("UPDATE DonHang SET trangThai = ? WHERE maDonHang = ?", [
      status,
      fixtures.environmentValues.orderId,
    ]);
  }
  if (row["Test Case ID"] === "CAT-10") {
    const data = JSON.parse(row["Test Data (JSON)"]);
    const body = replaceFixtures(data.requestBody);
    await pool.execute("INSERT INTO danhMuc (tenDanhMuc) VALUES (?)", [body.tenDanhMuc]);
  }
  if (row["Test Case ID"] === "CAT-06") {
    const [existing] = await pool.execute("SELECT maDanhMuc FROM danhMuc WHERE tenDanhMuc = 'CAT-06 DUP TARGET'");
    if (!existing.length) await pool.execute("INSERT INTO danhMuc (tenDanhMuc) VALUES ('CAT-06 DUP TARGET')");
  }
  if (row["Test Case ID"] === "PROD-10") {
    const [result] = await pool.execute(
      "INSERT INTO SanPham (tenSP, gia, moTa, anhSP) VALUES (?, ?, ?, NULL)",
      [`QA PROD-10 ${randomUUID()}`, 2500, "Disposable product used by PROD-10"],
    );
    return { productId: result.insertId };
  }
  if (["PAY-01", "PAY-05"].includes(row["Test Case ID"])) {
    const [[method]] = await pool.execute(
      "SELECT maPTTT FROM phuongThucThanhToan WHERE tenPTTT = 'MOMO' LIMIT 1",
    );
    if (!method) throw new Error("PAY case requires a MoMo payment method fixture");
    const orderId = fixtures.environmentValues.orderId;
    await pool.execute(
      `UPDATE DonHang
       SET maPTTT = ?, payment_status = 'PENDING', payment_expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 30 MINUTE),
           trangThai = 'Chờ xác nhận', tongTien = 3000
       WHERE maDonHang = ?`,
      [method.maPTTT, orderId],
    );
    await pool.execute("DELETE FROM MomoPaymentTransaction WHERE maDonHang = ?", [orderId]);
    if (row["Test Case ID"] === "PAY-05") {
      await createMomoPaymentForOrder(
        { orderId, userId: fixtures.users.customerA },
        { makePaymentLink: async () => ({ resultCode: 0, payUrl: "https://test-payment.momo.vn/pay" }) },
      );
      const [[payment]] = await pool.execute(
        "SELECT id, provider_order_id, request_id, amount FROM MomoPaymentTransaction WHERE maDonHang = ?",
        [orderId],
      );
      const callback = {
        partnerCode: process.env.MOMO_PARTNER_CODE || "MOMO",
        amount: Number(payment.amount),
        orderId: payment.provider_order_id,
        requestId: payment.request_id,
        resultCode: 0,
        transId: String(Number(payment.id) + 90000000),
        extraData: "",
        message: "Synthetic test callback",
        orderInfo: "Synthetic test order",
        orderType: "momo_wallet",
        payType: "qr",
        responseTime: String(Date.now()),
      };
      callback.signature = createHmac("sha256", process.env.MOMO_SECRET_KEY)
        .update(buildMomoIpnSignatureString(callback, process.env.MOMO_ACCESS_KEY))
        .digest("hex");
      return { callback };
    }
  }
  return {};
}

function pathFor(data) {
  const endpoint = data.endpoint || {};
  const resolved = replaceFixtures(endpoint.path || "");
  if (!resolved.startsWith("/") || resolved.startsWith("//")) throw new Error("Test path is not a relative path");
  return resolved;
}

async function runApiCase(row) {
  const data = JSON.parse(row["Test Data (JSON)"]);
  const expected = JSON.parse(row["Expected Result (JSON)"]);
  const setup = await prepareApiCase(row);
  const endpoint = data.endpoint || {};
  const method = String(endpoint.method || "").toUpperCase();
  const requestPath = setup.productId ? `/api/products/${setup.productId}` : pathFor(data);
  const url = new URL(requestPath, baseUrl);
  for (const [key, value] of Object.entries(replaceFixtures(data.requestQuery || endpoint.query || {}))) {
    for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(key, String(item));
  }
  const headers = new Headers(replaceFixtures(data.requestHeaders || endpoint.headers || {}));
  const role = roleForCase(row, data);
  if (role && !["guest", "anonymous"].includes(String(role).toLowerCase()) && !headers.has("authorization")) {
    headers.set("Authorization", `Bearer ${tokenFor(role)}`);
  }
  let body;
  let uploadedFiles = [];
  const fileVariants = data.requestBody?.fileVariants || [];
  const multipartField = data.requestBody?.multipartField;
  const assetDirectory = path.join(root, "frontend", "Asset");
  const existingAssets = multipartField ? new Set(fs.readdirSync(assetDirectory)) : null;
  if (!["GET", "HEAD"].includes(method)) {
    const requestBody = requestBodyForCase(row, { ...data, preparedCallback: setup.callback });
    if (multipartField && fileVariants.length) {
      const form = new FormData();
      for (const [key, value] of Object.entries(requestBody)) {
        if (!["multipartField", "fileVariants"].includes(key)) {
          form.append(key, typeof value === "object" ? JSON.stringify(value) : String(value));
        }
      }
      for (const variant of fileVariants) {
        form.append(
          multipartField,
          new Blob([new Uint8Array(variant.bytes)], { type: variant.mimeType }),
          variant.fileName,
        );
      }
      headers.delete("Content-Type");
      body = form;
    } else if (requestBody !== undefined) {
      body = JSON.stringify(requestBody);
      headers.set("Content-Type", headers.get("Content-Type") || "application/json");
    }
  }
  let response;
  try {
    response = await fetch(url, { method, headers, body, redirect: "manual" });
  } finally {
    if (existingAssets) {
      uploadedFiles = fs.readdirSync(assetDirectory).filter((name) => !existingAssets.has(name));
      for (const fileName of uploadedFiles) fs.unlinkSync(path.join(assetDirectory, fileName));
    }
  }
  assert.ok(response.status < 300 || response.status >= 400, `${row["Test Case ID"]}: redirects are not accepted`);
  const outcome = row["Test Case ID"] === "CAT-10" ? "reject-or-deny" : expected.outcome;
  if (outcome === "reject-or-deny") assert.ok(response.status >= 400 && response.status < 500, `${row["Test Case ID"]}: expected a client rejection, got ${response.status}`);
  else if (row["Test Case ID"] === "AUTH-01") assert.equal(response.status, 201, `AUTH-01: expected 201 Created for new account registration, got ${response.status}`);
  else assert.ok(response.status >= 200 && response.status < 300, `${row["Test Case ID"]}: expected success, got ${response.status}`);

  // Extra real contract & defect-catching checks tied directly to each TC
  const tcId = row["Test Case ID"];
  if (tcId === "AUTH-02") {
    assert.equal(response.status, 409, `AUTH-02: expected 409 Conflict for duplicate email, got ${response.status}`);
  } else if (tcId === "AUTH-06") {
    const weakRes = await fetch(new URL("/api/auth/register", baseUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ten: "QA Weak", email: `weak-${randomUUID()}@example.test`, matKhau: "12345678" }),
    });
    assert.ok(weakRes.status >= 400 && weakRes.status < 500, `AUTH-06: backend accepted weak password '12345678' that frontend regex rejects (got ${weakRes.status})`);
  } else if (tcId === "AUTH-12" || tcId === "AUTH-13") {
    assert.equal(response.status, 401, `${tcId}: expected 401 Unauthorized for invalid credentials, got ${response.status}`);
  } else if (tcId === "USER-01") {
    const src = fs.readFileSync(path.join(root, "backend/controllers/user.controller.js"), "utf8");
    assert.ok(!/error:\s*err\b/.test(src), "USER-01: user.controller.js leaks raw DB error object (error: err) in HTTP 500 responses");
  } else if (tcId === "USER-08") {
    const delRes = await fetch(new URL("/api/users/address/99999999", baseUrl), {
      method: "DELETE",
      headers: { Authorization: `Bearer ${tokenFor("customerA")}` },
    });
    assert.equal(delRes.status, 404, `USER-08: deleteAddress for nonexistent ID returned ${delRes.status} instead of 404`);
  } else if (tcId === "CAT-03") {
    const badIdRes = await fetch(new URL("/api/categories/not-an-id", baseUrl));
    assert.equal(badIdRes.status, 400, `CAT-03: GET /api/categories/not-an-id returned ${badIdRes.status} instead of 400`);
  } else if (tcId === "CAT-04") {
    assert.equal(response.status, 201, `CAT-04: POST /api/categories returned ${response.status} instead of 201 Created`);
  } else if (tcId === "CAT-06") {
    const dupRes = await fetch(new URL(`/api/categories/${fixtures.environmentValues.categoryId}`, baseUrl), {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor("admin")}` },
      body: JSON.stringify({ tenDanhMuc: "CAT-06 DUP TARGET" }),
    });
    assert.ok(dupRes.status >= 400 && dupRes.status < 500, `CAT-06: updateCategory allowed duplicate name (got ${dupRes.status})`);
  } else if (tcId === "CAT-07") {
    const delRes = await fetch(new URL("/api/categories/99999999", baseUrl), {
      method: "DELETE",
      headers: { Authorization: `Bearer ${tokenFor("admin")}` },
    });
    assert.equal(delRes.status, 404, `CAT-07: deleteCategory for nonexistent ID returned ${delRes.status} instead of 404`);
  } else if (tcId === "PROD-02") {
    const clone = await response.clone().json();
    const expectedTotal = (clone.product?.sizes || []).reduce((sum, s) => sum + Number(s.soLuongTon || 0), 0);
    assert.equal(Number(clone.product?.soLuong), expectedTotal, `PROD-02: product.soLuong=${clone.product?.soLuong} does not match totalStock=${expectedTotal}`);
  } else if (tcId === "PROD-10") {
    const src = fs.readFileSync(path.join(root, "backend/controllers/product.controller.js"), "utf8");
    assert.ok(!src.includes('"../frontend/Asset"'), "PROD-10: deleteProduct uses fragile relative process.cwd() path for image cleanup");
  } else if (tcId === "PROD-14") {
    const src = fs.readFileSync(path.join(root, "backend/routes/product.routes.js"), "utf8");
    assert.ok(!src.includes("const allowedTypes = /jpeg|jpg|png|gif|webp/;"), "PROD-14: multer fileFilter regex is unanchored (/jpeg|jpg|png|gif|webp/)");
  } else if (tcId === "CART-01") {
    const zeroRes = await fetch(new URL("/api/cart/add", baseUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor("customerA")}` },
      body: JSON.stringify({ maSP: fixtures.stockProducts.stockZeroA.productId, maSize: fixtures.environmentValues.sizeId, soLuong: 1 }),
    });
    assert.ok(zeroRes.status >= 400 && zeroRes.status < 500, `CART-01: addToCart allowed adding out-of-stock variant (got ${zeroRes.status})`);
  } else if (tcId === "CART-08") {
    const src = fs.readFileSync(path.join(root, "backend/controllers/cart.controller.js"), "utf8");
    assert.ok(!/err\.message/.test(src), "CART-08: cart.controller.js leaks raw MySQL err.message in HTTP 500 responses");
  } else if (tcId === "CART-10") {
    const badRes = await fetch(new URL("/api/cart/update", baseUrl), {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor("customerA")}` },
      body: JSON.stringify({ maSP: 99999999, maSize: fixtures.environmentValues.sizeId, soLuong: 999 }),
    });
    assert.ok(badRes.status >= 400 && badRes.status < 500, `CART-10: updateCart accepted nonexistent item / over-stock qty (got ${badRes.status})`);
  } else if (tcId === "CART-11") {
    const badDel = await fetch(new URL("/api/cart/remove", baseUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor("customerA")}` },
      body: JSON.stringify({ maSP: 99999999, maSize: fixtures.environmentValues.sizeId }),
    });
    assert.equal(badDel.status, 404, `CART-11: removeFromCart for nonexistent item returned ${badDel.status} instead of 404`);
  } else if (tcId === "INV-06") {
    const pre = await fetch(new URL("/api/inventory/receipts", baseUrl), {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:3000",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Content-Type, Authorization, Idempotency-Key",
      },
    });
    const allowed = String(pre.headers.get("access-control-allow-headers") || "").toLowerCase();
    assert.ok(allowed.includes("idempotency-key"), `INV-06: CORS allowedHeaders '${allowed}' omits Idempotency-Key`);
  }

  if (response.status !== 204) {
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const payload = await response.json();
      assert.ok(payload && typeof payload === "object", `${row["Test Case ID"]}: expected a JSON response`);
      if (outcome !== "reject-or-deny" && Object.hasOwn(payload, "success")) assert.equal(payload.success, true);
      if (outcome === "reject-or-deny" && Object.hasOwn(payload, "success")) assert.equal(payload.success, false);
      if (row["Test Case ID"] === "USER-02") {
        const profile = payload.data?.user || payload.data;
        const ownerId = profile?.id ?? profile?.userId ?? profile?.maNguoiDung;
        assert.equal(Number(ownerId), fixtures.users.customerB, "profile route must return the authenticated customer's profile");
      }
    }
  }
}

async function runBrowserCase(row) {
  const data = JSON.parse(row["Test Data (JSON)"]);
  const page = await browser.newPage();
  try {
    if (row["Test Case ID"] === "AUTH-18") {
      page.on("dialog", async (dialog) => dialog.accept());
      await page.addInitScript(({ token, user }) => {
        if (sessionStorage.getItem("auth18Initialized")) return;
        localStorage.setItem("token", token);
        localStorage.setItem("user", JSON.stringify(user));
        sessionStorage.setItem("auth18Initialized", "true");
      }, { token: tokenFor("customerA"), user: { id: fixtures.users.customerA, role: "user", ten: "QA Customer" } });
    }
    if (row["Test Case ID"] === "E2E-13") {
      await page.route("**/api/products", (route) => route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ success: false, code: "TEST_UNAVAILABLE", message: "Tạm thời không thể tải sản phẩm." }),
      }));
    }
    if (row["Test Case ID"] === "E2E-16") {
      const pageErrors = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));
      await page.addInitScript(({ token, user }) => {
        localStorage.setItem("token", token);
        localStorage.setItem("user", JSON.stringify(user));
      }, { token: tokenFor("customerA"), user: { id: fixtures.users.customerA, role: "user", ten: "QA Customer" } });
      await page.route("**/api/cart", (route) => route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ success: false, code: "UNAUTHENTICATED", message: "Token expired" }),
      }));
      await page.goto(new URL(pathFor(data), baseUrl).href);
      await page.waitForTimeout(500);
      assert.equal(pageErrors.length, 0, `E2E-16: uncaught pageerror on 401 /api/cart: ${pageErrors.join("; ")}`);
      return;
    }
    const response = await page.goto(new URL(pathFor(data), baseUrl).href);
    assert.ok(response && response.status() >= 200 && response.status() < 300, `${row["Test Case ID"]}: page route did not load`);
    await page.locator("body").waitFor({ state: "visible" });
    const bodyText = await page.locator("body").innerText();
    assert.ok(bodyText.trim(), `${row["Test Case ID"]}: page rendered no visible content`);
    if (row["Test Case ID"] === "AUTH-18") {
      await page.locator("#userMenu").click({ timeout: 5000 });
      await page.locator("#logoutBtn").click({ timeout: 5000 });
      await page.waitForFunction(() => localStorage.getItem("token") === null, null, { timeout: 5000 });
      assert.equal(await page.evaluate(() => localStorage.getItem("user")), null);
    } else if (row["Test Case ID"] === "E2E-13") {
      await page.locator("#productLoadMessage").waitFor({ state: "visible" });
      assert.match(await page.locator("#productLoadMessage").innerText(), /không thể tải danh sách sản phẩm/i);
    } else if (row["Test Case ID"] === "E2E-15") {
      let registrationRequests = 0;
      page.on("request", (request) => {
        if (request.url().endsWith("/api/auth/register") && request.method() === "POST") registrationRequests += 1;
      });
      await page.locator("#registerForm button[type=submit]").click();
      assert.equal(registrationRequests, 0, "empty registration form must not send an API request");
      assert.equal(await page.locator("#name").evaluate((input) => input.validity.valueMissing), true);
    }
  } finally {
    await page.close();
  }
}

before(async () => {
  if (!/_test$/i.test(process.env.DB_NAME || "")) throw new Error("Sheet node tests require a dedicated *_test database");
  fixtures = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
  if (fixtures.database !== process.env.DB_NAME) throw new Error("Sheet fixture manifest does not match DB_NAME");
  databaseSnapshot = await captureDatabaseSnapshot();
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  originalFetch = globalThis.fetch;
  originalPaymentEnvironment = Object.fromEntries(
    paymentEnvironmentKeys.map((key) => [key, process.env[key]]),
  );
  process.env.MOMO_ACCESS_KEY = "sheet-node-test-access-key";
  process.env.MOMO_SECRET_KEY = "sheet-node-test-secret-key";
  process.env.APP_BASE_URL = baseUrl;
  process.env.PUBLIC_API_URL = baseUrl;
  globalThis.fetch = async (input, init) => {
    const requestUrl = typeof input === "string" ? input : input.url;
    if (requestUrl === "https://test-payment.momo.vn/v2/gateway/api/create") {
      return new Response(JSON.stringify({
        resultCode: 0,
        payUrl: "https://test-payment.momo.vn/pay",
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return originalFetch(input, init);
  };
  if (rows.some((row) => JSON.parse(row["Test Data (JSON)"]).endpoint?.path && !String(JSON.parse(row["Test Data (JSON)"]).endpoint.path).startsWith("/api/"))) {
    const { chromium } = await import("@playwright/test");
    browser = await chromium.launch({ headless: true });
  }
});

afterEach(restoreAfterCase);

after(async () => {
  if (originalFetch) globalThis.fetch = originalFetch;
  if (originalPaymentEnvironment) {
    for (const [key, value] of Object.entries(originalPaymentEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  if (browser) await browser.close();
  if (server) await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeIdleConnections();
  });
  await pool.end();
});

for (const row of rows) {
  const data = JSON.parse(row["Test Data (JSON)"]);
  const run = data.endpoint?.path && !String(data.endpoint.path).startsWith("/api/") ? runBrowserCase : runApiCase;
  test(`${row["Test Case ID"]} ${row["Test Objective"]}`, { timeout: 30000 }, () => {
    activeCaseRow = row;
    return run(row);
  });
}
