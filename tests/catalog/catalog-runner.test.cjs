"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parseCsv, validate, select, mapping, parseTap, parsePlaywright,
} = require("../automation/catalog-runner.cjs");

const header = "Test Case ID,Test Objective,Test Design,Test Level,Automation Status,Automation Key,Automation Script / Collection";
const row = (id = "WB-INV-01", overrides = {}) => ({
  "Test Case ID": id,
  "Test Objective": "A test objective",
  "Test Design": "White-box",
  "Test Level": "Unit",
  "Automation Status": "Automated",
  "Automation Key": id,
  "Automation Script / Collection": "backend/tests/inventory-movement-whitebox-personal.test.js",
  ...overrides,
});

test("CSV parser handles BOM, quoted commas and escaped quotes", () => {
  const rows = parseCsv(`\uFEFF${header}\r\nWB-INV-01,"objective, with comma",White-box,Unit,Automated,WB-INV-01,backend/tests/inventory-movement-whitebox-personal.test.js`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]["Test Objective"], "objective, with comma");
});

test("existing White-box case maps to the trusted node:test runner", () => {
  assert.deepEqual(validate([row()]), []);
  assert.equal(mapping(row()).type, "NODE");
});

test("duplicate IDs and arbitrary script paths are rejected", () => {
  const tampered = row("WB-INV-02", { "Automation Script / Collection": "../../malicious.sh" });
  const errors = validate([row(), row(), tampered]);
  assert.ok(errors.some((error) => error.includes("Duplicate ID")));
  assert.ok(errors.some((error) => error.includes("No trusted runner mapping")));
});

test("manual test cases remain selectable but are not marked automated", () => {
  const manual = row("MAN-001", {
    "Test Design": "Black-box",
    "Test Level": "Manual",
    "Automation Status": "Manual",
    "Automation Key": "",
    "Automation Script / Collection": "",
  });
  assert.deepEqual(validate([manual]), []);
  assert.equal(select([manual], { automated: true }).length, 0);
});

test("filters select by ID, test design and test level", () => {
  const voucher = row("BB-V-01", {
    "Test Design": "Black-box",
    "Test Level": "API",
    "Automation Key": "BB-V-01",
    "Automation Script / Collection": "tests/browser/individual-blackbox-voucher.spec.cjs",
  });
  const rows = [row(), voucher];
  assert.equal(select(rows, { id: "BB-V-01" }).length, 1);
  assert.equal(select(rows, { design: "WHITE_BOX" }).length, 1);
  assert.equal(select(rows, { layer: "api" }).length, 1);
});

test("Node TAP parser extracts test names and status", () => {
  const result = parseTap("TAP version 13\n# Subtest: WB-INV-01 decrements stock\nok 1 - WB-INV-01 decrements stock\n  ---\n  duration_ms: 5.5\n  type: 'test'\n  ...\n");
  assert.equal(result.length, 1);
  assert.equal(result[0].name, "WB-INV-01 decrements stock");
  assert.equal(result[0].status, "PASS");
  assert.equal(result[0].durationMs, 5.5);
});

test("Playwright parser identifies passed voucher tests", () => {
  const report = JSON.stringify({
    suites: [{
      specs: [{
        title: "BB-V-01 voucher preview requires authentication",
        ok: true,
        tests: [{ results: [{ status: "passed", duration: 11 }] }],
      }],
    }],
  });
  const result = parsePlaywright(report);
  assert.equal(result.length, 1);
  assert.equal(result[0].status, "PASS");
  assert.equal(result[0].durationMs, 11);
});

test("Playwright parser does not turn a failed spec into PASS", () => {
  const report = JSON.stringify({
    suites: [{
      specs: [{
        title: "BB-V-99 fails",
        ok: false,
        tests: [{ results: [{ status: "failed", duration: 4 }] }],
      }],
    }],
  });
  assert.equal(parsePlaywright(report)[0].status, "FAIL");
});

test("invalid Test Case ID format is rejected", () => {
  assert.ok(validate([row("WHITEBOX")]).some((error) => error.includes("must end with a number")));
});
