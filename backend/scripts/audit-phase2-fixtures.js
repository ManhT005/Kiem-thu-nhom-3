import "dotenv/config";
import db from "../config/db.js";

const databaseName = process.env.DB_NAME || "";
if (!/_test$/i.test(databaseName)) throw new Error("Fixture audit requires a database ending in _test");

const pool = db.promise();
try {
  const expectedUsers = new Map([
    [92001, "phase2-user-a@example.test"],
    [92002, "phase2-user-b@example.test"],
    [92003, "phase2-staff@example.test"],
    [92004, "phase2-admin@example.test"],
  ]);
  const expectedProducts = new Map([
    [93001, "Phase 2 stock 0"], [93002, "Phase 2 stock 1"], [93003, "Phase 2 stock 5"],
    [93004, "Phase 2 stock 10"], [93005, "Phase 2 stock 0 second item"],
  ]);
  const [users] = await pool.query("SELECT id,email FROM users WHERE id BETWEEN 92001 AND 92004");
  const [products] = await pool.query("SELECT maSP,tenSP FROM SanPham WHERE maSP BETWEEN 93001 AND 93005");
  const [[ordersForUsers]] = await pool.query("SELECT COUNT(*) AS count FROM DonHang WHERE id IN (92001,92002)");
  const [[ordersForProducts]] = await pool.query(`SELECT COUNT(DISTINCT order_items.maDonHang) AS count
    FROM ChiTietDonHang order_items WHERE order_items.maSP BETWEEN 93001 AND 93005`);
  const [[movements]] = await pool.query(`SELECT COUNT(*) AS count,
    SUM(event_type <> 'OPENING') AS nonOpening FROM InventoryMovement WHERE maSP BETWEEN 93001 AND 93005`);
  const [[size]] = await pool.query("SELECT tenSize FROM `Size` WHERE maSize=92901");
  const [[paymentMethod]] = await pool.query("SELECT tenPTTT FROM phuongThucThanhToan WHERE maPTTT=92901");
  const usersMatchExpected = users.every((row) => expectedUsers.get(Number(row.id)) === row.email);
  const productsMatchExpected = products.every((row) => expectedProducts.get(Number(row.maSP)) === row.tenSP);
  const findings = {
    databaseName,
    userRows: users.length,
    usersMatchExpected: usersMatchExpected && (users.length === 0 || users.length === expectedUsers.size),
    ordersForSeedTargetUsers: Number(ordersForUsers.count),
    productRows: products.length,
    productsMatchExpected: productsMatchExpected && (products.length === 0 || products.length === expectedProducts.size),
    ordersReferencingSeedProducts: Number(ordersForProducts.count),
    inventoryMovementsForSeedProducts: Number(movements.count),
    nonOpeningMovements: Number(movements.nonOpening || 0),
    sizeFixtureMatches: !size || size.tenSize === "P2-M",
    paymentMethodFixtureMatches: !paymentMethod || paymentMethod.tenPTTT === "P2_COD",
  };
  findings.safeToSeed = findings.usersMatchExpected && findings.productsMatchExpected
    && findings.ordersForSeedTargetUsers === 0 && findings.ordersReferencingSeedProducts === 0
    && findings.nonOpeningMovements === 0 && findings.sizeFixtureMatches && findings.paymentMethodFixtureMatches;
  console.log(JSON.stringify(findings, null, 2));
  if (!findings.safeToSeed) process.exitCode = 2;
} finally {
  await pool.end();
}
