"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { migrate, GAP_CASES } = require("../../scripts/migrate-test-catalog-v2.cjs");
const { HEADERS } = require("../automation/catalog-lib.cjs");

const LEGACY_HEADERS = HEADERS.slice(0, 7);
const quote = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
function legacyCsv(records) {
  return [LEGACY_HEADERS, ...records.map((row) => LEGACY_HEADERS.map((header) => row[header] ?? ""))].map((row) => row.map(quote).join(",")).join("\r\n");
}

test("catalog migration preserves every legacy field and appends all 21 gap IDs once", () => {
  const original = {
    "Test Case ID": "MAN-001", "Test Objective": "Synthetic legacy objective", "Test Design": "Black-box",
    "Test Level": "API", "Automation Status": "Manual", "Automation Key": "", "Automation Script / Collection": "",
  };
  const result = migrate(legacyCsv([original]));
  assert.equal(result.records.length, 1 + GAP_CASES.length);
  assert.deepEqual(Object.fromEntries(LEGACY_HEADERS.map((header) => [header, result.records[0][header]])), original);
  assert.equal(new Set(result.records.map((row) => row["Test Case ID"])).size, result.records.length);
  assert.deepEqual(result.addedIds, GAP_CASES.map((row) => row[0]));
  assert.deepEqual(Object.keys(result.records[0]).filter((key) => !key.startsWith("__")), HEADERS);
  const prod20 = result.records.find((row) => row["Test Case ID"] === "PROD-20");
  assert.deepEqual(JSON.parse(prod20["Test Data (JSON)"]).requestBody.fileVariants.map((file) => file.bytes), [5242880, 5242881]);
});

test("migration refuses duplicate or already-used gap identifiers and unknown columns", () => {
  const row = { "Test Case ID": "MAN-001", "Test Objective": "Objective", "Test Design": "Black-box", "Test Level": "API", "Automation Status": "Manual", "Automation Key": "", "Automation Script / Collection": "" };
  assert.throws(() => migrate(legacyCsv([row, row])), /Duplicate Test Case ID/);
  const usedGap = { ...row, "Test Case ID": GAP_CASES[0][0] };
  assert.throws(() => migrate(legacyCsv([usedGap])), /already exists/);
  assert.throws(() => migrate(legacyCsv([row]).replace(/\r?\n/, ",Execution Status\r\n")), /Unsupported existing catalog field/);
});
