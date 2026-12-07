#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "../..");
const CATALOG = path.join(ROOT, "tests/catalog/test-cases.csv");
const WHITEBOX_SCRIPT = "backend/tests/inventory-movement-whitebox-personal.test.js";
const VOUCHER_SCRIPT = "tests/browser/individual-blackbox-voucher.spec.cjs";
const RUNNERS = {
  WHITE_BOX: { pattern: /^WB-INV-\d{2,}$/i, script: WHITEBOX_SCRIPT, type: "NODE" },
  BLACK_BOX: { pattern: /^BB-V-\d{2,}$/i, script: VOUCHER_SCRIPT, type: "PLAYWRIGHT" },
};
const DESIGN = { "white-box": "WHITE_BOX", "black-box": "BLACK_BOX", whitebox: "WHITE_BOX", blackbox: "BLACK_BOX", hybrid: "HYBRID" };
const LEVEL = { unit: "UNIT", api: "API", integration: "INTEGRATION", ui: "UI", e2e: "E2E", manual: "MANUAL" };
const REQUIRED = ["Test Case ID", "Test Objective", "Test Design", "Test Level", "Automation Status", "Automation Key", "Automation Script / Collection"];

function parseCsv(source) {
  const text = String(source).replace(/^\uFEFF/, "");
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && !cell) quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") {
      row.push(cell.replace(/\r$/, ""));
      if (row.some((v) => v.trim())) rows.push(row);
      row = []; cell = "";
    } else cell += ch;
  }
  if (quoted) throw new Error("Unterminated quoted CSV field");
  if (cell || row.length) { row.push(cell.replace(/\r$/, "")); if (row.some((v) => v.trim())) rows.push(row); }
  if (rows.length < 2) throw new Error("Catalog must have a header and at least one case");
  const headers = rows[0].map((v) => v.trim());
  if (new Set(headers).size !== headers.length) throw new Error("Duplicate CSV header");
  const missing = REQUIRED.filter((h) => !headers.includes(h));
  if (missing.length) throw new Error("Missing columns: " + missing.join(", "));
  return rows.slice(1).map((values, index) => {
    if (values.length > headers.length) throw new Error("Too many values at CSV row " + (index + 2));
    const record = Object.fromEntries(headers.map((h, i) => [h, (values[i] || "").trim()]));
    record.__row = index + 2;
    return record;
  });
}

function design(value) { return DESIGN[String(value || "").trim().toLowerCase()] || String(value || "").trim().toUpperCase(); }
function level(value) { return LEVEL[String(value || "").trim().toLowerCase()] || String(value || "").trim().toUpperCase(); }
function isAutomated(row) {
  return /^automated$/i.test(row["Automation Status"] || "")
    && Boolean((row["Automation Key"] || "").trim())
    && Boolean((row["Automation Script / Collection"] || "").trim());
}
function mapping(row) {
  const id = row["Test Case ID"] || "";
  const target = RUNNERS[design(row["Test Design"])];
  if (!target || !target.pattern.test(id) || row["Automation Key"] !== id || row["Automation Script / Collection"] !== target.script) return null;
  return target;
}
function validate(rows) {
  const errors = [], ids = new Set();
  rows.forEach((row) => {
    const id = row["Test Case ID"] || "";
    const fail = (message) => errors.push("Row " + row.__row + " (" + id + "): " + message);
    if (!id) { fail("Test Case ID is required"); return; }
    if (!/^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d{2,}$/i.test(id)) fail("ID must end with a number, e.g. WB-INV-01");
    if (ids.has(id)) fail("Duplicate ID");
    ids.add(id);
    if (!row["Test Objective"]) fail("Test Objective is required");
    if (!["WHITE_BOX", "BLACK_BOX", "HYBRID"].includes(design(row["Test Design"]))) fail("Unsupported Test Design");
    if (!Object.values(LEVEL).includes(level(row["Test Level"]))) fail("Unsupported Test Level");
    const status = (row["Automation Status"] || "").toLowerCase();
    if (!["automated", "needs implementation", "manual", "not automated"].includes(status)) fail("Unsupported Automation Status");
    if (status === "automated" && !mapping(row)) fail("No trusted runner mapping for ID/design/script");
  });
  return errors;
}
function select(rows, options) {
  return rows.filter((r) => !/^false|0|no$/i.test(r.Active || "true"))
    .filter((r) => !options.id || r["Test Case ID"] === options.id)
    .filter((r) => !options.design || design(r["Test Design"]) === design(options.design))
    .filter((r) => !options.layer || level(r["Test Level"]) === level(options.layer))
    .filter((r) => !options.automated || isAutomated(r));
}
function parseTap(output) {
  const results = [];
  let last = null, name = "";
  for (const line of String(output).split(/\r?\n/)) {
    const title = line.match(/^\s*# Subtest: (.+)$/);
    if (title) { name = title[1].trim(); continue; }
    const result = line.match(/^\s*(ok|not ok)\s+\d+\s+-\s+(.+?)(?:\s+#\s+(SKIP|TODO).*)?$/i);
    if (result) {
      last = { name: result[2].trim() || name, status: result[3] ? "SKIPPED" : result[1].toLowerCase() === "ok" ? "PASS" : "FAIL", durationMs: 0, error: result[3] || "" };
      results.push(last); name = ""; continue;
    }
    const duration = line.match(/^\s*duration_ms:\s*([\d.]+)/);
    if (duration && last) last.durationMs = Number(duration[1]);
  }
  return results;
}
function parsePlaywright(output) {
  const report = JSON.parse(output), specs = [];
  function visit(suite) {
    for (const spec of suite.specs || []) {
      const tests = spec.tests || [];
      const runs = tests.flatMap((test) => test.results || []);
      const skipped = runs.length && runs.every((run) => run.status === "skipped");
      const pass = spec.ok === true || (spec.ok === undefined && runs.length && runs.every((run) => run.status === "passed"));
      specs.push({ name: spec.title, status: pass ? "PASS" : skipped ? "SKIPPED" : "FAIL",
        durationMs: runs.reduce((sum, run) => sum + Number(run.duration || 0), 0),
        error: runs.flatMap((run) => run.errors || []).map((e) => e.message || e.value || "").filter(Boolean).join("; ") });
    }
    for (const child of suite.suites || []) visit(child);
  }
  for (const suite of report.suites || []) visit(suite);
  return specs;
}
function execute(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env: process.env, maxBuffer: 20 * 1024 * 1024, timeout: 600000 });
  if (result.error) throw result.error;
  return { status: result.status ?? 1, stdout: result.stdout || "", stderr: result.stderr || "" };
}
async function runCases(rows) {
  const records = [], groups = { NODE: [], PLAYWRIGHT: [] };
  for (const row of rows) {
    const target = mapping(row);
    if (!isAutomated(row) || !target) {
      records.push({ testCaseId: row["Test Case ID"], status: "NOT_AUTOMATED", runner: "NONE", durationMs: 0, error: "No trusted automation mapping" });
    } else groups[target.type].push(row);
  }
  if (groups.NODE.length) {
    const ids = groups.NODE.map((r) => r["Test Case ID"]);
    const startedAt = new Date().toISOString();
    const run = execute(process.execPath, ["--test", "--test-reporter=tap", "--test-name-pattern=" + "(?:" + ids.join("|") + ")", "tests/inventory-movement-whitebox-personal.test.js"], path.join(ROOT, "backend"));
    const parsed = parseTap(run.stdout);
    for (const id of ids) {
      const matches = parsed.filter((item) => item.name.includes(id));
      records.push({ testCaseId: id, status: !matches.length ? "FAIL" : matches.some((x) => x.status === "FAIL") ? "FAIL" : matches.every((x) => x.status === "PASS") ? "PASS" : "SKIPPED",
        runner: "NODE_TEST", startedAt, durationMs: matches.reduce((sum, x) => sum + x.durationMs, 0),
        error: matches.filter((x) => x.status !== "PASS").map((x) => x.error || x.status).join("; ") || (matches.length ? "" : run.stderr.slice(-1200) || "No coded test matched ID") });
    }
  }
  if (groups.PLAYWRIGHT.length) {
    const ids = groups.PLAYWRIGHT.map((r) => r["Test Case ID"]);
    if (!/_test$/i.test(process.env.DB_NAME || "")) {
      ids.forEach((id) => records.push({ testCaseId: id, status: "BLOCKED", runner: "PLAYWRIGHT", durationMs: 0, error: "Requires DB_NAME ending in _test" }));
    } else {
      const startedAt = new Date().toISOString();
      const cli = path.join(ROOT, "node_modules", "@playwright", "test", "cli.js");
      const run = execute(process.execPath, [cli, "test", VOUCHER_SCRIPT, "--grep", "(?:" + ids.join("|") + ")", "--reporter=json"], ROOT);
      const parsed = parsePlaywright(run.stdout);
      for (const id of ids) {
        const matches = parsed.filter((item) => item.name.includes(id));
        records.push({ testCaseId: id, status: !matches.length ? "FAIL" : matches.some((x) => x.status === "FAIL") ? "FAIL" : matches.every((x) => x.status === "PASS") ? "PASS" : "SKIPPED",
          runner: "PLAYWRIGHT", startedAt, durationMs: matches.reduce((sum, x) => sum + x.durationMs, 0),
          error: matches.filter((x) => x.status !== "PASS").map((x) => x.error || x.status).join("; ") || (matches.length ? "" : run.stderr.slice(-1200) || "No Playwright test matched ID") });
      }
    }
  }
  return records;
}
function writeReports(records) {
  const id = "catalog-" + new Date().toISOString().replace(/[:.]/g, "-") + "-" + process.pid;
  const dir = path.join(ROOT, "test-results", "catalog", id);
  fs.mkdirSync(dir, { recursive: true });
  const counts = { total: records.length, pass: 0, fail: 0, skipped: 0, blocked: 0, not_automated: 0 };
  records.forEach((r) => { const key = r.status.toLowerCase(); counts[key] = (counts[key] || 0) + (key === "total" ? 0 : 1); });
  const summary = { runId: id, startedAt: records[0]?.startedAt || new Date().toISOString(), finishedAt: new Date().toISOString(), environment: process.env.DB_NAME || "not-set", counts, cases: records };
  fs.writeFileSync(path.join(dir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  const xml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
  const failures = records.filter((r) => r.status === "FAIL").length;
  const skipped = records.filter((r) => ["SKIPPED", "BLOCKED", "NOT_AUTOMATED"].includes(r.status)).length;
  const cases = records.map((r) => "<testcase classname=\"catalog\" name=\"" + xml(r.testCaseId) + "\" time=\"" + (r.durationMs / 1000).toFixed(3) + "\">"
    + "<properties><property name=\"runner\" value=\"" + xml(r.runner) + "\"/></properties>"
    + (r.status === "FAIL" ? "<failure message=\"" + xml(r.error || "Assertion failed") + "\"/>" : "")
    + (["SKIPPED", "BLOCKED", "NOT_AUTOMATED"].includes(r.status) ? "<skipped message=\"" + xml(r.status + ": " + r.error) + "\"/>" : "")
    + "</testcase>").join("");
  fs.writeFileSync(path.join(dir, "junit.xml"), "<?xml version=\"1.0\"?><testsuite name=\"catalog\" tests=\"" + records.length + "\" failures=\"" + failures + "\" skipped=\"" + skipped + "\">" + cases + "</testsuite>\n");
  const quote = (v) => '"' + String(v ?? "").replace(/"/g, '""') + '"';
  fs.writeFileSync(path.join(dir, "execution.csv"), "Test Case ID,Status,Duration ms,Runner,Error\n" + records.map((r) => [r.testCaseId, r.status, r.durationMs, r.runner, r.error].map(quote).join(",")).join("\n") + "\n");
  return { id, dir, counts };
}
function args(argv) {
  const result = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--validate") result.validate = true;
    else if (argv[i] === "--automated") result.automated = true;
    else if (["--id", "--design", "--layer"].includes(argv[i])) {
      if (!argv[i + 1] || argv[i + 1].startsWith("--")) throw new Error(argv[i] + " requires a value");
      result[argv[i].slice(2)] = argv[++i];
    } else if (argv[i] === "--help" || argv[i] === "-h") result.help = true;
    else throw new Error("Unknown argument: " + argv[i]);
  }
  return result;
}
async function main() {
  const options = args(process.argv.slice(2));
  if (options.help) {
    console.log("npm run test:catalog:validate\nnpm run test:catalog -- --id WB-INV-01\nnpm run test:catalog -- --design WHITE_BOX\nnpm run test:catalog -- --layer API\nnpm run test:catalog -- --automated");
    return;
  }
  const rows = parseCsv(fs.readFileSync(CATALOG, "utf8"));
  const errors = validate(rows);
  if (errors.length) { console.error("CATALOG_INVALID\n" + errors.join("\n")); process.exitCode = 2; return; }
  console.log("CATALOG_VALID: " + rows.length + " cases");
  if (options.validate) return;
  if (!options.id && !options.design && !options.layer && !options.automated) throw new Error("Specify --id, --design, --layer or --automated");
  const chosen = select(rows, options);
  if (!chosen.length) throw new Error("Filter matched zero test cases");
  if (options.id && chosen.length !== 1) throw new Error("Expected exactly one case for " + options.id);
  const records = await runCases(chosen);
  const report = writeReports(records);
  console.log(JSON.stringify({ runId: report.id, counts: report.counts, reportDirectory: path.relative(ROOT, report.dir) }, null, 2));
  if (records.some((r) => ["FAIL", "BLOCKED", "NOT_AUTOMATED"].includes(r.status))) process.exitCode = 1;
}
if (require.main === module) main().catch((error) => { console.error(error.stack || error.message); process.exitCode = 1; });

module.exports = { parseCsv, validate, select, mapping, parseTap, parsePlaywright };
