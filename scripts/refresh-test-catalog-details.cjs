#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { HEADERS, parseCsv, validate } = require("../tests/automation/catalog-lib.cjs");
const { GAP_CASES, buildCaseDetails } = require("./migrate-test-catalog-v2.cjs");
const ROOT = path.resolve(__dirname, "..");
const FILE = path.join(ROOT, "tests/catalog/test-cases.csv");

function quote(value) { return `"${String(value ?? "").replace(/"/g, '""')}"`; }
function serialize(rows) { return [HEADERS, ...rows.map((row) => HEADERS.map((header) => row[header] ?? ""))].map((row) => row.map(quote).join(",")).join("\r\n") + "\r\n"; }

function main() {
  const source = fs.readFileSync(FILE, "utf8"), rows = parseCsv(source), gaps = new Map(GAP_CASES.map((item) => [item[0], item]));
  const updated = rows.map((row) => {
    if (row["Test Case ID"] === "OPS-01") return Object.fromEntries(HEADERS.map((header) => [header, row[header] || ""]));
    const gap = gaps.get(row["Test Case ID"]);
    const detail = buildCaseDetails(row, gap);
    const refreshed = { ...Object.fromEntries(HEADERS.map((header) => [header, row[header] || ""])), "Test Data (JSON)": detail["Test Data (JSON)"], "Steps (JSON)": detail["Steps (JSON)"] };
    if (row["Test Case ID"] === "PAY-10") refreshed["Execution Mode"] = "EXTERNAL";
    if (gap) {
      const expected = JSON.parse(refreshed["Expected Result (JSON)"]);
      expected.assertions = [gap[8]];
      refreshed["Expected Result (JSON)"] = JSON.stringify(expected);
    }
    if (row["Test Case ID"] === "USER-11") {
      const expected = JSON.parse(refreshed["Expected Result (JSON)"]);
      expected.assertions = ["Try selecting an address owned by user B as user A's default via PUT /api/users/address/{addressId}/default. The request must be denied and neither user's default address may change. The current API has no address-edit endpoint; confirm whether this default-address operation is the intended acceptance check."];
      refreshed["Expected Result (JSON)"] = JSON.stringify(expected);
    }
    return refreshed;
  });
  const errors = validate(updated);
  if (errors.length) throw new Error(errors.join("\n"));
  const backupDirectory = path.join(ROOT, "test-results/catalog/backups");
  fs.mkdirSync(backupDirectory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(backupDirectory, `test-cases-before-detail-refresh-${stamp}.csv`);
  fs.copyFileSync(FILE, backup, fs.constants.COPYFILE_EXCL);
  const temporary = `${FILE}.${process.pid}.tmp`;
  try { fs.writeFileSync(temporary, serialize(updated), { encoding: "utf8", flag: "wx" }); fs.renameSync(temporary, FILE); }
  catch (error) { try { fs.rmSync(temporary, { force: true }); } catch {} throw error; }
  console.log(`Refreshed endpoint and request details for ${updated.length - 1} catalog cases; backup: ${path.relative(ROOT, backup)}`);
}

if (require.main === module) { try { main(); } catch (error) { console.error(error.stack || error.message); process.exitCode = 1; } }
module.exports = { main };
