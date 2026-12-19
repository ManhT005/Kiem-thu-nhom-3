"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseCsv } = require("../automation/catalog-lib.cjs");
const { readSheet, mapCases, toPostmanValue, encodeQueryValue, buildCollection } = require("../automation/testcase-sheet.cjs");
const { parseArgs: parseSheetRunnerArgs, writeSheetExecution, runSequential } = require("../automation/sheet-test-runner.cjs");
const { runCases } = require("../automation/catalog-runner.cjs");

const ROOT = path.resolve(__dirname, "../..");
const SHEET_FILE = path.join(ROOT, "docs", "testing", "TEST_CASES_REPORT_TC001_TC194.csv");
const CATALOG_FILE = path.join(ROOT, "tests", "catalog", "test-cases.csv");

function readCatalog() {
  return parseCsv(fs.readFileSync(CATALOG_FILE, "utf8"));
}

test("two-column sheet rows map to enriched catalog cases by exact objective", () => {
  const rows = readSheet('"Trường hợp kiểm thử","Kết quả mong đợi"\r\n"Khách không đăng nhập xem được danh sách danh mục","Trả về danh sách danh mục"\r\n');
  const mapped = mapCases(rows, readCatalog());
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].catalogRow["Test Case ID"], "CAT-01");
});

test("full TC001-TC194 sheet maps every case and generates runnable API requests only", () => {
  const sheet = readSheet(fs.readFileSync(SHEET_FILE, "utf8"));
  const generated = buildCollection(sheet, readCatalog());
  assert.equal(sheet.length, 194);
  assert.equal(generated.included.length, 122);
  assert.equal(generated.excluded.length, 72);

  const requests = generated.collection.item.flatMap((folder) => folder.item);
  assert.equal(requests.length, 122);
  assert.ok(requests.every((item) => item.request.url.startsWith("{{baseUrl}}/api/")));
  assert.ok(requests.some((item) => item.name.startsWith("TC001 -")));
  assert.ok(generated.excluded.some((item) => item.caseId === "TC170" && item.reason.includes("EXTERNAL")));
});

test("new sheet case without method/path mapping fails instead of producing a fake passing request", () => {
  const rows = readSheet('"Test Objective","Expected Result"\r\n"New test not in catalog","Should pass"\r\n');
  assert.throws(() => mapCases(rows, readCatalog()), /no enriched catalog case found/);
});

test("Postman conversion keeps HTML data intact and converts only fixture placeholders", () => {
  assert.equal(toPostmanValue("<fixture-product-id>"), "{{productId}}");
  assert.equal(toPostmanValue("<img src=x onerror=alert(1)>"), "<img src=x onerror=alert(1)>");
  assert.equal(toPostmanValue("/api/products/{productId}"), "/api/products/{{productId}}");
});

test("query encoding preserves Postman variable tokens while encoding literal values", () => {
  assert.equal(encodeQueryValue("a b-{{orderId}}"), "a%20b-{{orderId}}");
});

test("generated collection restricts its base URL to a local test server", () => {
  const sheet = readSheet(fs.readFileSync(SHEET_FILE, "utf8"));
  const generated = buildCollection(sheet, readCatalog());
  const preRequest = generated.collection.event.find((event) => event.listen === "prerequest");
  assert.ok(preRequest.script.exec.join("\n").includes("localhost"));
  assert.ok(generated.environment.values.some((item) => item.key === "baseUrl" && item.value === "http://localhost:3000"));
});

test("terminal runner executes mapped cases sequentially and accepts interactive all mode", async () => {
  const mapped = ["TC001", "TC002"].map((caseId) => ({ caseId, catalogRow: { "Test Case ID": caseId } }));
  const order = [];
  const result = await runSequential(mapped, {
    execute: async (rows) => {
      order.push(`start:${rows[0]["Test Case ID"]}`);
      return { records: [{ testCaseId: rows[0]["Test Case ID"], status: "PASS", runner: "TEST" }], log: "" };
    },
    onResult: (_item, record) => order.push(`done:${record.testCaseId}`),
  });
  assert.deepEqual(order, ["start:TC001", "done:TC001", "start:TC002", "done:TC002"]);
  assert.equal(result.records.length, 2);
  assert.equal(parseSheetRunnerArgs(["--all", "--interactive"]).interactive, true);
  assert.equal(parseSheetRunnerArgs(["--help", "--interactive"]).help, true);
});

test("linked integration case returns BLOCKED status when the test database gate is not met", async () => {
  const rows = readCatalog();
  const linked = rows.find((row) => row["Test Case ID"] === "USER-14");
  const result = await runCases([linked], { env: { NODE_ENV: "test", DB_NAME: "clothes_shop" } });
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].status, "BLOCKED");
  assert.match(result.records[0].error, /database whose name ends in _test/);
});

test("sheet execution report preserves both sheet and catalog IDs", () => {
  const directory = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "sheet-run-"));
  try {
    writeSheetExecution(directory, [{ sheetCaseId: "TC001", catalogCaseId: "AUTH-01", status: "PASS", runner: "API", error: "" }]);
    const report = fs.readFileSync(path.join(directory, "sheet-execution.csv"), "utf8");
    assert.match(report, /TC001/);
    assert.match(report, /AUTH-01/);
    assert.match(report, /PASS/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
