#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { HEADERS, parseCsv } = require("../tests/automation/catalog-lib.cjs");
const ROOT = path.resolve(__dirname, "..");
const FILE = path.join(ROOT, "tests/catalog/test-cases.csv");
const ID = "OPS-01";

function quote(value) { return `"${String(value ?? "").replace(/"/g, '""')}"`; }
function main() {
  const source = fs.readFileSync(FILE, "utf8"), rows = parseCsv(source);
  if (rows.some((row) => row["Test Case ID"] === ID)) throw new Error(`${ID} already exists; refusing to overwrite it`);
  const row = {
    "Test Case ID": ID,
    "Test Objective": "The public health endpoint returns a valid UP response to a guest caller",
    "Test Design": "Black-box", "Test Level": "API", "Automation Status": "Needs implementation",
    "Automation Key": "API_CATALOG", "Automation Script / Collection": "tests/automation/api-catalog-runner.cjs",
    "Requirement ID": "P6-REQ-06", Feature: "OPS", Priority: "P1",
    Preconditions: JSON.stringify(["The local backend is running", "The runner uses an isolated *_test database name"]),
    "Test Data (JSON)": JSON.stringify({ endpoint: { method: "GET", path: "/api/health" }, requestBody: {} }),
    "Steps (JSON)": JSON.stringify([{ action: "GET /api/health as a guest", input: {}, observation: "Capture the HTTP status and the success/data.status fields" }]),
    "Expected Result (JSON)": JSON.stringify({ outcome: "success", assertions: ["HTTP 200", "success is true", "data.status equals UP"] }),
    "Execution Mode": "API_CATALOG",
    "Automation Spec (JSON)": JSON.stringify({ request: { method: "GET", path: "/api/health", auth: "guest", headers: { Accept: "application/json" } }, expect: { status: 200, json: { success: true, data: { status: "UP" } } } }),
    Active: "true", Tags: JSON.stringify(["health", "smoke", "api-catalog"]),
  };
  const backupDirectory = path.join(ROOT, "test-results/catalog/backups");
  fs.mkdirSync(backupDirectory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(backupDirectory, `test-cases-before-${ID}-${stamp}.csv`);
  fs.copyFileSync(FILE, backup, fs.constants.COPYFILE_EXCL);
  const output = source.replace(/\r?\n$/, "") + "\r\n" + HEADERS.map((header) => quote(row[header])).join(",") + "\r\n";
  const temporary = `${FILE}.${process.pid}.tmp`;
  try { fs.writeFileSync(temporary, output, { encoding: "utf8", flag: "wx" }); fs.renameSync(temporary, FILE); }
  catch (error) { try { fs.rmSync(temporary, { force: true }); } catch {} throw error; }
  console.log(`Added ${ID}; backup: ${path.relative(ROOT, backup)}`);
}

if (require.main === module) { try { main(); } catch (error) { console.error(error.stack || error.message); process.exitCode = 1; } }
module.exports = { main };
