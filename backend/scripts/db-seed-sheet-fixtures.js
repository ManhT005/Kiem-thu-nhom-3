import "dotenv/config";
import bcrypt from "bcryptjs";
import db from "../config/db.js";
import { createOrder } from "../services/order.service.js";
import { createReceipt } from "../services/inventory-documents.service.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const databaseName = process.env.DB_NAME || "";
const databaseHost = (process.env.DB_HOST || "127.0.0.1").replace(/^\[|\]$/g, "").toLowerCase();
if (!/_test$/i.test(databaseName)) throw new Error("Sheet fixtures require a database ending in _test");
if (!["localhost", "127.0.0.1", "::1"].includes(databaseHost)) {
  throw new Error("Sheet fixtures require a loopback database host");
}

const root = fileURLToPath(new URL("../../", import.meta.url));
const pool = db.promise();
const lockName = `sheet-fixtures-${databaseName}`;
const testPassword = "Sheet194Test!";
const definitions = [
  { key: "stockZeroA", name: "SHEET194 Stock Zero A", marker: "SHEET194:STOCK_ZERO_A", price: 1000, stock: 0 },
  { key: "stockOne", name: "SHEET194 Stock One", marker: "SHEET194:STOCK_ONE", price: 2000, stock: 1 },
  { key: "stockFive", name: "SHEET194 Stock Five", marker: "SHEET194:STOCK_FIVE", price: 3000, stock: 5 },
  { key: "stockTen", name: "SHEET194 Stock Ten", marker: "SHEET194:STOCK_TEN", price: 4000, stock: 10 },
  { key: "stockZeroB", name: "SHEET194 Stock Zero B", marker: "SHEET194:STOCK_ZERO_B", price: 5000, stock: 0 },
  { key: "baseProduct", name: "SHEET194 Postman Base Product", marker: "SHEET194:BASE_PRODUCT", price: 3000, stock: 25 },
];

async function ensureNamedRow(connection, table, idColumn, nameColumn, name) {
  const [rows] = await connection.execute(
    `SELECT ${idColumn} AS id FROM ${table} WHERE ${nameColumn} = ?`,
    [name],
  );
  if (rows.length > 1) throw new Error(`Ambiguous ${table} fixture: ${name}`);
  if (rows.length === 1) return Number(rows[0].id);
  const [inserted] = await connection.execute(`INSERT INTO ${table} (${nameColumn}) VALUES (?)`, [name]);
  return Number(inserted.insertId);
}

async function ensureUser(connection, definition) {
  const [rows] = await connection.execute(
    "SELECT id, ten, role, status, matKhau FROM users WHERE email = ?",
    [definition.email],
  );
  if (rows.length > 1) throw new Error(`Ambiguous sheet fixture account: ${definition.email}`);
  if (rows.length === 1) {
    const user = rows[0];
    if (user.ten !== definition.name || user.role !== definition.role || user.status !== "ACTIVE"
      || !await bcrypt.compare(testPassword, user.matKhau)) {
      throw new Error(`Sheet fixture account needs review before reuse: ${definition.email}`);
    }
    return Number(user.id);
  }

  const passwordHash = await bcrypt.hash(testPassword, 10);
  const [inserted] = await connection.execute(
    `INSERT INTO users (ten, email, sdt, matKhau, role, status, token_version)
     VALUES (?, ?, ?, ?, ?, 'ACTIVE', 0)`,
    [definition.name, definition.email, definition.phone, passwordHash, definition.role],
  );
  return Number(inserted.insertId);
}

async function ensureVariant(connection, productId, sizeId, stock, marker) {
  const [variants] = await connection.execute(
    "SELECT soLuongTon, is_active FROM ChiTietSanPham WHERE maSP = ? AND maSize = ?",
    [productId, sizeId],
  );
  let createdVariant = false;
  if (!variants.length) {
    await connection.execute(
      "INSERT INTO ChiTietSanPham (maSP, maSize, soLuongTon, is_active) VALUES (?, ?, ?, 1)",
      [productId, sizeId, stock],
    );
    await connection.execute(
      `INSERT INTO InventoryMovement
        (maSP, maSize, event_type, reference_type, reference_id, delta, quantity_before, quantity_after, reason)
       VALUES (?, ?, 'OPENING', 'OPENING', ?, ?, 0, ?, 'SHEET194_TEST_FIXTURE_OPENING')`,
      [productId, sizeId, `SHEET194-OPEN-${marker}-${productId}-${sizeId}`, stock, stock],
    );
    createdVariant = true;
  }

  const [[state]] = await connection.execute(
    `SELECT ct.soLuongTon, ct.is_active, COALESCE(SUM(m.delta), 0) AS ledgerQuantity
     FROM ChiTietSanPham ct
     LEFT JOIN InventoryMovement m ON m.maSP = ct.maSP AND m.maSize = ct.maSize
     WHERE ct.maSP = ? AND ct.maSize = ?
     GROUP BY ct.soLuongTon, ct.is_active`,
    [productId, sizeId],
  );
  if (!state || Number(state.soLuongTon) !== Number(state.ledgerQuantity)) {
    throw new Error(`Sheet fixture inventory ledger does not reconcile: ${marker}`);
  }

  return {
    sizeId,
    stock: Number(state.soLuongTon),
    expectedInitialStock: stock,
    baselineMatches: Number(state.soLuongTon) === stock,
    active: Boolean(state.is_active),
    createdVariant,
  };
}

async function ensureProduct(connection, categoryId, sizeId, definition) {
  const [rows] = await connection.execute(
    "SELECT maSP, tenSP, gia FROM SanPham WHERE moTa = ?",
    [definition.marker],
  );
  if (rows.length > 1) throw new Error(`Ambiguous sheet fixture product: ${definition.marker}`);

  let productId;
  if (rows.length === 1) {
    const product = rows[0];
    if (product.tenSP !== definition.name || Number(product.gia) !== definition.price) {
      throw new Error(`Sheet fixture product needs review before reuse: ${definition.marker}`);
    }
    productId = Number(product.maSP);
  } else {
    const [inserted] = await connection.execute(
      "INSERT INTO SanPham (tenSP, gia, moTa, anhSP) VALUES (?, ?, ?, NULL)",
      [definition.name, definition.price, definition.marker],
    );
    productId = Number(inserted.insertId);
  }

  await connection.execute(
    "INSERT IGNORE INTO SanPham_DanhMuc (maSP, maDanhMuc) VALUES (?, ?)",
    [productId, categoryId],
  );
  return {
    productId,
    primaryVariant: await ensureVariant(connection, productId, sizeId, definition.stock, definition.key),
  };
}

async function ensureAddress(connection, userId, label) {
  const [rows] = await connection.execute(
    "SELECT maDiaChi FROM DiaChi WHERE id = ? AND tenDiaChi = ?",
    [userId, label],
  );
  if (rows.length > 1) throw new Error(`Ambiguous sheet fixture address: ${label}`);
  if (rows.length === 1) return Number(rows[0].maDiaChi);
  const [inserted] = await connection.execute(
    "INSERT INTO DiaChi (tenDiaChi, id, macDinh) VALUES (?, ?, 1)",
    [label, userId],
  );
  return Number(inserted.insertId);
}

async function ensureCart(connection, userId, productId, sizeId) {
  const [carts] = await connection.execute(
    "SELECT maGioHang FROM GioHang WHERE userId = ? ORDER BY maGioHang",
    [userId],
  );
  if (carts.length > 1) throw new Error("Sheet fixture customer has multiple carts; review before seeding");
  let cartId;
  if (carts.length) cartId = Number(carts[0].maGioHang);
  else {
    const [inserted] = await connection.execute("INSERT INTO GioHang (userId) VALUES (?)", [userId]);
    cartId = Number(inserted.insertId);
  }

  const [items] = await connection.execute(
    "SELECT soLuongMua FROM ChiTietGioHang WHERE maGioHang = ? AND maSP = ? AND maSize = ?",
    [cartId, productId, sizeId],
  );
  if (!items.length) {
    await connection.execute(
      "INSERT INTO ChiTietGioHang (maGioHang, maSP, maSize, soLuongMua) VALUES (?, ?, ?, 1)",
      [cartId, productId, sizeId],
    );
  }
  return cartId;
}

async function main() {
  const lockConnection = await pool.getConnection();
  let lockAcquired = false;
  try {
    const [[lock]] = await lockConnection.execute("SELECT GET_LOCK(?, 10) AS acquired", [lockName]);
    if (lock.acquired !== 1) throw new Error("Another sheet fixture seed is running");
    lockAcquired = true;

    const connection = await pool.getConnection();
    let users, categoryId, sizeId, largeSizeId, paymentMethodId, productFixtures, addresses;
    try {
      await connection.beginTransaction();
      users = {
        customerA: await ensureUser(connection, {
          name: "Sheet Fixture Customer A", email: "sheet194-user-a@example.test", phone: "0901940001", role: "user",
        }),
        customerB: await ensureUser(connection, {
          name: "Sheet Fixture Customer B", email: "sheet194-user-b@example.test", phone: "0901940002", role: "user",
        }),
        staff: await ensureUser(connection, {
          name: "Sheet Fixture Staff", email: "sheet194-staff@example.test", phone: "0901940003", role: "staff",
        }),
        admin: await ensureUser(connection, {
          name: "Sheet Fixture Admin", email: "sheet194-admin@example.test", phone: "0901940004", role: "admin",
        }),
      };
      categoryId = await ensureNamedRow(connection, "danhMuc", "maDanhMuc", "tenDanhMuc", "SHEET194 Test Category");
      sizeId = 92901;
      const [[size]] = await connection.execute("SELECT tenSize FROM `Size` WHERE maSize = ?", [sizeId]);
      if (!size || size.tenSize !== "P2-M") throw new Error("Required Phase 2 size fixture 92901 is missing or changed");
      largeSizeId = await ensureNamedRow(connection, "`Size`", "maSize", "tenSize", "SHEET194-L");
      paymentMethodId = await ensureNamedRow(
        connection, "phuongThucThanhToan", "maPTTT", "tenPTTT", "COD",
      );
      productFixtures = {};
      for (const definition of definitions) {
        productFixtures[definition.key] = await ensureProduct(connection, categoryId, sizeId, definition);
      }
      productFixtures.baseProduct.largeVariant = await ensureVariant(
        connection, productFixtures.baseProduct.productId, largeSizeId, 10, "baseProduct-large",
      );
      addresses = {
        customerA: await ensureAddress(connection, users.customerA, "SHEET194 address A"),
        customerB: await ensureAddress(connection, users.customerB, "SHEET194 address B"),
      };
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    const baseProduct = productFixtures.baseProduct;
    const order = await createOrder({
      userId: users.customerA,
      maPTTT: paymentMethodId,
      items: [{ maSP: baseProduct.productId, maSize: sizeId, soLuongMua: 1 }],
      idempotencyKey: "SHEET194ORDER001",
      tenNguoiNhan: "Sheet Fixture Customer A",
      sdt: "0901940001",
      diaChiGiaoHang: "SHEET194 address A",
    });
    const [[baseVariant]] = await pool.execute(
      "SELECT soLuongTon FROM ChiTietSanPham WHERE maSP = ? AND maSize = ?",
      [baseProduct.productId, sizeId],
    );
    baseProduct.primaryVariant.stock = Number(baseVariant.soLuongTon);
    baseProduct.primaryVariant.expectedInitialStock = 24;
    baseProduct.primaryVariant.baselineMatches = Number(baseVariant.soLuongTon) === 24;
    const receipt = await createReceipt({
      actorId: users.staff,
      idempotencyKey: "SHEET194RECEIPT001",
      note: "SHEET194 draft receipt fixture",
      items: [{ maSP: baseProduct.productId, maSize: largeSizeId, soLuongNhap: 2, donGiaNhap: "100.00" }],
    });

    const cartConnection = await pool.getConnection();
    let cartId;
    try {
      await cartConnection.beginTransaction();
      cartId = await ensureCart(cartConnection, users.customerA, baseProduct.productId, sizeId);
      await cartConnection.commit();
    } catch (error) {
      await cartConnection.rollback();
      throw error;
    } finally {
      cartConnection.release();
    }

    const environmentValues = {
      userId: users.customerA,
      addressId: addresses.customerA,
      categoryId,
      productId: baseProduct.productId,
      sizeId,
      largeSizeId,
      paymentMethodId,
      orderId: order.maDonHang,
      receiptId: receipt.maPhieuNhap,
    };
    const templatePath = path.join(root, "tests", "postman", "Sheet-Driven.postman_environment.json");
    const environment = JSON.parse(fs.readFileSync(templatePath, "utf8"));
    for (const value of environment.values) {
      if (Object.hasOwn(environmentValues, value.key)) value.value = String(environmentValues[value.key]);
    }
    const outputDirectory = path.join(root, "test-results", "sheet-fixtures");
    fs.mkdirSync(outputDirectory, { recursive: true });
    const environmentPath = path.join(outputDirectory, "Sheet-Driven.postman_environment.local.json");
    fs.writeFileSync(environmentPath, JSON.stringify(environment, null, 2) + "\n", "utf8");

    const manifest = {
      database: databaseName,
      environmentFile: path.relative(root, environmentPath),
      passwordForSeededTestAccounts: testPassword,
      users,
      environmentValues: { ...environmentValues, cartId },
      stockProducts: Object.fromEntries(
        Object.entries(productFixtures).map(([key, value]) => [key, value]),
      ),
      order: { id: order.maDonHang, status: order.trangThai },
      receipt: { id: receipt.maPhieuNhap, status: receipt.status },
    };
    const manifestPath = path.join(outputDirectory, "sheet-fixtures.json");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
    console.log(JSON.stringify(manifest, null, 2));
  } finally {
    if (lockAcquired) await lockConnection.execute("SELECT RELEASE_LOCK(?)", [lockName]);
    lockConnection.release();
    await db.end();
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
