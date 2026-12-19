"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parseCsv, validate, select, mapping, parseTap, parsePlaywright, childCaseResult, countStatuses, idPattern, testEnvironment, runnerGroupKey } = require("../automation/catalog-runner.cjs");
const { validateApiSpec, validatedBaseUrl, safePath, runApiCase } = require("../automation/api-catalog-runner.cjs");
const { resolveValue, PlaceholderError } = require("../automation/placeholder-resolver.cjs");
const { evaluateAssertions } = require("../automation/assertion-engine.cjs");
const { redactValue, redactText } = require("../automation/safe-report.cjs");
const { HEADERS, RUNNER_REGISTRY } = require("../automation/catalog-lib.cjs");
const { validateLog: validateManualLog, HEADERS: MANUAL_HEADERS, parseCsvRows: parseManualCsv } = require("../manual/manual-execution.cjs");
const { buildReport, writeReports } = require("../automation/result-aggregator.cjs");
const { verifySummary } = require("../verify-catalog-evidence.cjs");

const manualRow = (id = "MAN-001", overrides = {}) => ({
  "Test Case ID": id,
  "Test Objective": "Reject a synthetic invalid request without changing protected state",
  "Test Design": "Black-box",
  "Test Level": "API",
  "Automation Status": "Manual",
  "Automation Key": "",
  "Automation Script / Collection": "",
  "Requirement ID": "P6-REQ-06",
  Feature: "ORDER",
  Priority: "P1",
  Preconditions: JSON.stringify(["Test API is running", "Use an isolated *_test database"]),
  "Test Data (JSON)": JSON.stringify({ id, request: { count: 0 } }),
  "Steps (JSON)": JSON.stringify([{ action: "POST /api/orders/create", input: { count: 0 }, observation: "Capture the rejection response" }]),
  "Expected Result (JSON)": JSON.stringify({ outcome: "rejected", invariants: ["No order is written"] }),
  "Execution Mode": "MANUAL",
  "Automation Spec (JSON)": "{}",
  Active: "true",
  Tags: JSON.stringify(["negative", "api"]),
  ...overrides,
});

function toCsv(records, headers = HEADERS) {
  const quote = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  return [headers, ...records.map((record) => headers.map((header) => record[header] ?? ""))].map((row) => row.map(quote).join(",")).join("\r\n");
}

test("CSV parser handles BOM, quoted commas, escaped quotes, Unicode and multiline JSON cells", () => {
  const row = manualRow("MAN-002", {
    "Test Objective": "Kiểm tra, dữ liệu có \"dấu nháy\" ",
    "Steps (JSON)": JSON.stringify([{ action: "one\ntwo", input: "áo đỏ", observation: "ok" }]),
  });
  const [parsed] = parseCsv("\uFEFF" + toCsv([row]));
  assert.equal(parsed["Test Objective"], row["Test Objective"]);
  assert.equal(JSON.parse(parsed["Steps (JSON)"])[0].action, "one\ntwo");
  assert.equal(JSON.parse(parsed["Test Data (JSON)"]).id, "MAN-002");
});

test("existing inventory cases retain a trusted node:test mapping", () => {
  const row = manualRow("WB-INV-01", {
    "Test Objective": "ORDER movement decreases stock and writes ledger",
    "Test Design": "White-box", "Test Level": "Unit", "Automation Status": "Automated",
    "Automation Key": "WB-INV-01", "Automation Script / Collection": "backend/tests/inventory-movement-whitebox-personal.test.js",
    "Execution Mode": "NODE_TEST",
  });
  assert.deepEqual(validate([row]), []);
  assert.equal(mapping(row).type, "NODE_TEST");
});

test("duplicate IDs and automation trace paths outside the registry are rejected", () => {
  const automated = manualRow("WB-INV-02", {
    "Test Design": "White-box", "Test Level": "Unit", "Automation Status": "Automated",
    "Automation Key": "WB-INV-02", "Automation Script / Collection": "../../malicious.cmd", "Execution Mode": "NODE_TEST",
  });
  const errors = validate([manualRow("MAN-002"), manualRow("MAN-002"), automated]);
  assert.ok(errors.some((error) => error.includes("Duplicate ID")));
  assert.ok(errors.some((error) => error.includes("No trusted runner mapping")));
});

test("manual case requires structured preconditions, test data, steps, and expected result", () => {
  const invalid = manualRow("MAN-003", { "Steps (JSON)": "[]", "Expected Result (JSON)": "{}" });
  const errors = validate([invalid]);
  assert.ok(errors.some((error) => error.includes("Steps (JSON) must be a non-empty array")));
  assert.ok(errors.some((error) => error.includes("Expected Result (JSON) must be a non-empty object")));
});

test("catalog parser rejects malformed quoting and schema validation reports JSON field and row", () => {
  assert.throws(() => parseCsv(toCsv([manualRow("MAN-004")]).replace("MAN-004", "MAN-004\"bad")), /quote|character/i);
  const invalid = manualRow("MAN-005", { Preconditions: "[broken" });
  assert.ok(validate([invalid]).some((error) => error.includes("Preconditions is invalid JSON")));
});

test("filters exclude inactive rows by default and include them only by explicit override", () => {
  const active = manualRow("MAN-006");
  const inactive = manualRow("MAN-007", { Active: "false" });
  assert.deepEqual(validate([active, inactive]), []);
  assert.equal(select([active, inactive], { all: true }).length, 1);
  assert.equal(select([active, inactive], { all: true, includeInactive: true }).length, 2);
});

test("API declarative specs reject external URLs, traversal, unsupported methods, and unknown placeholders", () => {
  const base = { request: { method: "GET", path: "/api/products", auth: "guest" }, expect: { status: 200 } };
  assert.deepEqual(validateApiSpec(base), []);
  assert.ok(validateApiSpec({ ...base, request: { ...base.request, path: "https://example.com/api" } }).some((error) => error.includes("safe relative")));
  assert.ok(validateApiSpec({ ...base, request: { ...base.request, path: "/api/../private" } }).some((error) => error.includes("safe relative")));
  assert.ok(validateApiSpec({ ...base, request: { ...base.request, method: "TRACE" } }).some((error) => error.includes("allowed HTTP method")));
  assert.ok(validateApiSpec({ ...base, request: { ...base.request, path: "/api/products/{{shell.command}}" } }).some((error) => error.includes("unknown placeholder")));
  assert.equal(safePath("/api/products/12"), true);
  assert.equal(safePath("/api/%2e%2e/backend/server.js"), false);
});

test("API host guard requires test DB, blocks production, and accepts only loopback or explicit hosts", () => {
  assert.throws(() => validatedBaseUrl({ TEST_BASE_URL: "http://127.0.0.1:3000", DB_NAME: "clothes_shop" }), /_test/);
  assert.throws(() => validatedBaseUrl({ TEST_BASE_URL: "http://127.0.0.1:3000", DB_NAME: "clothes_shop_test", NODE_ENV: "production" }), /production/);
  assert.throws(() => validatedBaseUrl({ TEST_BASE_URL: "http://example.com", DB_NAME: "clothes_shop_test" }), /host is not loopback/);
  assert.equal(validatedBaseUrl({ TEST_BASE_URL: "http://127.0.0.1:3000", DB_NAME: "clothes_shop_test" }).hostname, "127.0.0.1");
  assert.equal(validatedBaseUrl({ TEST_BASE_URL: "https://qa.example.test", TEST_ALLOWED_HOSTS: "qa.example.test", DB_NAME: "clothes_shop_test" }).hostname, "qa.example.test");
});

test("API catalog runner resolves data placeholders, checks the live response, and blocks missing auth before sending", async (t) => {
  let requests = 0;
  const server = http.createServer((_request, response) => {
    requests += 1;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ success: true, data: { status: "UP", marker: "from-test-data" } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const env = { DB_NAME: "clothes_shop_test", NODE_ENV: "test", TEST_BASE_URL: `http://127.0.0.1:${server.address().port}` };
  const row = {
    "Test Case ID": "OPS-01",
    "Test Data (JSON)": JSON.stringify({ marker: "from-test-data" }),
    "Automation Spec (JSON)": JSON.stringify({ request: { method: "GET", path: "/api/health", auth: "guest" }, expect: { status: 200, json: { success: true, data: { status: "UP", marker: "{{data.marker}}" } } } }),
  };
  const pass = await runApiCase(row, { env });
  assert.equal(pass.status, "PASS");
  assert.equal(pass.assertionCount, 4);
  assert.equal(pass.evidence.status, 200);
  const blocked = await runApiCase({ ...row, "Test Case ID": "OPS-02", "Automation Spec (JSON)": JSON.stringify({ request: { method: "GET", path: "/api/health", auth: "admin" }, expect: { status: 200 } }) }, { env });
  assert.equal(blocked.status, "BLOCKED");
  assert.equal(requests, 1, "missing auth context must not send a request");
});

test("placeholder resolver preserves JSON types and rejects missing or unknown aliases without echoing secrets", () => {
  const result = resolveValue({ id: "{{uuid}}", email: "qa-{{data.caseId}}@example.test", count: "{{data.count}}" }, { data: { caseId: "A-1", count: 3 }, env: {} });
  assert.match(result.id, /^[0-9a-f-]{36}$/);
  assert.equal(result.email, "qa-A-1@example.test");
  assert.equal(result.count, 3);
  assert.throws(() => resolveValue("{{auth.admin}}", { env: {} }), (error) => error instanceof PlaceholderError && error.blocked);
  assert.throws(() => resolveValue("{{unknown}}", {}), /Unknown placeholder/);
  assert.throws(() => resolveValue("{{seed.productInStockId}}", { env: {} }), (error) => error.blocked);
});

test("assertion engine checks response status, JSON paths, headers, and safe operators", () => {
  const checks = evaluateAssertions({ status: 201, json: { success: true, data: { id: { operator: "exists" } } }, assertions: [
    { type: "jsonPath", path: "data.count", operator: "greaterThan", value: 0 },
    { type: "header", path: "content-type", operator: "matches", value: "^application/json" },
  ] }, { status: 201, json: { success: true, data: { id: 4, count: 2 } }, headers: new Headers({ "content-type": "application/json" }) });
  assert.equal(checks.length, 5);
  assert.ok(checks.every((check) => check.pass));
  assert.throws(() => evaluateAssertions({ status: 200, json: { "__proto__.polluted": true } }, { status: 200, json: {}, headers: new Headers() }), /Invalid assertion path/);
});

test("secret and common PII fields are redacted in JSON and logs", () => {
  const safe = redactValue({ Authorization: "Bearer abc", email: "x@example.test", nested: { password: "test", value: "ok" } });
  assert.equal(safe.Authorization, "[REDACTED]");
  assert.equal(safe.email, "[REDACTED_PII]");
  assert.equal(safe.nested.password, "[REDACTED]");
  assert.doesNotMatch(redactText("Authorization: Bearer eyJabcdefghijk.abcdefghijk.abcdefghijk password=hunter2"), /eyJabcdefghijk|hunter2/);
});

test("TAP and Playwright parsers preserve skipped, retry failures, and interrupted states", () => {
  const tap = parseTap("TAP version 13\nnot ok 1 - USER-13 fails # TODO blocked\nok 2 - ORDER-28 duplicate items\n");
  assert.deepEqual(tap.map((item) => item.status), ["SKIPPED", "PASS"]);
  const failedRetry = parsePlaywright(JSON.stringify({ suites: [{ specs: [{ title: "ORDER-26 retry", ok: true, tests: [{ results: [
    { status: "failed", duration: 1, errors: [{ message: "first attempt" }] }, { status: "passed", duration: 1 },
  ] }] }] }] }));
  assert.equal(failedRetry[0].status, "FAIL");
  const empty = parsePlaywright(JSON.stringify({ suites: [{ specs: [{ title: "empty", ok: true, tests: [] }] }] }));
  assert.equal(empty[0].status, "FAIL");
  assert.throws(() => parsePlaywright("not json"));
});

test("catalog case status follows its exact test result, not a sibling test failure", () => {
  const row = manualRow("ORDER-2");
  const parsed = [{ name: "ORDER-20: different case", status: "PASS", durationMs: 2 }];
  assert.equal(childCaseResult(row, parsed, { status: 0 }).status, "FAIL");
  const exact = [{ name: "ORDER-2: exact case", status: "PASS", durationMs: 5 }];
  assert.equal(childCaseResult(row, exact, { status: 1 }).status, "PASS");
  assert.equal(childCaseResult(row, [{ ...exact[0], status: "FAIL" }], { status: 0 }).status, "FAIL");
  assert.equal(childCaseResult(row, exact, { status: 0 }).status, "PASS");
  assert.match(idPattern(["ORDER-2"]), /ORDER-2/);
});

test("linked child processes receive test mode and a safe fallback signing key", () => {
  const generated = testEnvironment({ DB_NAME: "clothes_shop_test" });
  assert.equal(generated.NODE_ENV, "test");
  assert.equal(generated.JWT_SECRET, "catalog-test-only-secret");
  const provided = testEnvironment({ NODE_ENV: "production", JWT_SECRET: "fixture-only-secret" });
  assert.equal(provided.NODE_ENV, "test");
  assert.equal(provided.JWT_SECRET, "fixture-only-secret");
});

test("catalog groups IDs by trusted runner target instead of unique legacy automation keys", () => {
  const first = { ...RUNNER_REGISTRY.NODE_WHITEBOX_INVENTORY, automationKey: "WB-INV-01" };
  const second = { ...RUNNER_REGISTRY.NODE_WHITEBOX_INVENTORY, automationKey: "WB-INV-02" };
  assert.equal(runnerGroupKey(first), runnerGroupKey(second));
  assert.notEqual(runnerGroupKey(first), runnerGroupKey(RUNNER_REGISTRY.PLAYWRIGHT_VOUCHER_API));
});

test("summary counts reconcile all result states", () => {
  const counts = countStatuses(["PASS", "FAIL", "SKIPPED", "BLOCKED", "NOT_AUTOMATED", "MANUAL_PENDING", "BLOCKED_EXTERNAL"].map((status) => ({ status })));
  assert.equal(counts.total, 7);
  assert.equal(Object.entries(counts).filter(([key]) => key !== "total").reduce((sum, [, value]) => sum + value, 0), counts.total);
});

test("manual execution log is append-oriented, validates status and timezone, and parses multiline CSV", () => {
  const quote = (value) => `"${String(value).replace(/"/g, '""')}"`;
  const valid = ["manual-2026-12-07T10-00Z", "PROD-19", "QA-01", "2026-12-07T10:00:00+07:00", "local_test", "No matching product created\nsecond line", "BLOCKED", "", "", "Multer contract needs clarification"].map(quote).join(",");
  const csv = [MANUAL_HEADERS.join(","), valid].join("\r\n") + "\r\n";
  assert.deepEqual(validateManualLog(csv), []);
  assert.equal(parseManualCsv(csv)[1].length, MANUAL_HEADERS.length);
  const failedWithoutReason = ["manual-2026-12-07T10-00Z", "PROD-19", "QA-01", "2026-12-07T10:00:00", "local_test", "Failed", "FAIL", "", "", ""].map(quote).join(",");
  assert.ok(validateManualLog([MANUAL_HEADERS.join(","), failedWithoutReason].join("\n")).some((error) => error.includes("Defect ID or a note")));
});

test("report aggregator separates automation state from latest execution state", () => {
  const manual = manualRow("MAN-101", { "Requirement ID": "P6-REQ-06" });
  const automated = manualRow("WB-INV-99", { "Automation Status": "Automated", "Automation Key": "WB-INV-99", "Automation Script / Collection": "backend/tests/inventory-movement-whitebox-personal.test.js", "Test Design": "White-box", "Test Level": "Unit", "Execution Mode": "NODE_TEST", "Requirement ID": "P6-REQ-02" });
  const execution = { latest: new Map([["WB-INV-99", { status: "PASS", runId: "catalog-run", finishedAt: "2026-12-07T10:00:00Z" }]]) };
  const report = buildReport([manual, automated], execution, new Map());
  assert.equal(report.activeCases, 2);
  assert.equal(report.automatedCatalogCases, 1);
  assert.equal(report.statusCounts.PASS, 1);
  assert.equal(report.statusCounts.NOT_RUN, 1);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-report-"));
  writeReports(report, directory);
  assert.ok(fs.existsSync(path.join(directory, "execution-report.md")));
  assert.ok(fs.existsSync(path.join(directory, "requirement-coverage.csv")));
  fs.rmSync(directory, { recursive: true, force: true });
});

test("catalog evidence verifier rejects stale linked pass without zero child exit", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-evidence-"));
  const summaryFile = path.join(directory, "summary.json");
  for (const name of ["safe-run.log", "junit.xml", "execution.csv", "evidence-index.json"]) fs.writeFileSync(path.join(directory, name), "{}\n");
  const summary = {
    counts: { pass: 1, fail: 0, skipped: 0, blocked: 0, not_automated: 0, manual_pending: 0, blocked_external: 0, total: 1 },
    cases: [{ testCaseId: "WB-INV-01", status: "PASS", runner: "NODE_TEST", processExitCode: 1 }],
  };
  fs.writeFileSync(summaryFile, JSON.stringify(summary));
  assert.ok(verifySummary({ directory, file: summaryFile, summary }).some((error) => error.includes("zero child exit code")));
  fs.rmSync(directory, { recursive: true, force: true });
});
