#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { HEADERS, parseCsv, validate, mapping } = require("../tests/automation/catalog-lib.cjs");

const ROOT = path.resolve(__dirname, "..");
const CATALOG = path.join(ROOT, "tests/catalog/test-cases.csv");

function quote(value) { return `"${String(value ?? "").replace(/"/g, '""')}"`; }
function serialize(rows) {
  return [HEADERS, ...rows.map((row) => HEADERS.map((header) => row[header] ?? ""))]
    .map((row) => row.map(quote).join(",")).join("\r\n") + "\r\n";
}

function candidateIds(summaryPaths, rows) {
  const records = new Map();
  for (const inputPath of summaryPaths) {
    const absolute = path.resolve(ROOT, inputPath);
    const summary = JSON.parse(fs.readFileSync(absolute, "utf8"));
    if (!Array.isArray(summary.cases) || summary.counts?.total !== summary.cases.length) {
      throw new Error(`Invalid catalog summary: ${path.relative(ROOT, absolute)}`);
    }
    for (const record of summary.cases) {
      const previous = records.get(record.testCaseId);
      if (!previous || String(summary.finishedAt) >= previous.finishedAt) records.set(record.testCaseId, { ...record, finishedAt: String(summary.finishedAt) });
    }
  }
  const current = new Map(rows.map((row) => [row["Test Case ID"], row]));
  const promote = [];
  for (const [id, record] of records) {
    const row = current.get(id), runner = row && mapping(row);
    if (!row || row["Automation Status"] !== "Needs implementation" || !runner || record.status !== "PASS") continue;
    if (["NODE_TEST", "PLAYWRIGHT"].includes(runner.type) && record.processExitCode !== 0) continue;
    if (runner.type === "API_CATALOG" && (!record.assertionCount || !record.evidence?.assertions?.length)) continue;
    if (record.runner !== runner.type) continue;
    promote.push(id);
  }
  return promote.sort();
}

function main(argv = process.argv.slice(2)) {
  const apply = argv.includes("--apply"), summaries = argv.filter((arg) => arg !== "--apply");
  if (!summaries.length) throw new Error("Usage: node scripts/promote-catalog-automation.cjs [--apply] <summary.json> [summary.json ...]");
  const rows = parseCsv(fs.readFileSync(CATALOG, "utf8"));
  const ids = candidateIds(summaries, rows);
  if (!ids.length) throw new Error("No Needs implementation cases have matching passing allowlisted-runner evidence");
  const updated = rows.map((row) => ids.includes(row["Test Case ID"]) ? { ...row, "Automation Status": "Automated" } : row);
  const errors = validate(updated);
  if (errors.length) throw new Error(errors.join("\n"));
  if (apply) {
    const backupDirectory = path.join(ROOT, "test-results/catalog/backups");
    fs.mkdirSync(backupDirectory, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backup = path.join(backupDirectory, `test-cases-before-automation-promotion-${stamp}.csv`);
    fs.copyFileSync(CATALOG, backup, fs.constants.COPYFILE_EXCL);
    const temporary = `${CATALOG}.${process.pid}.tmp`;
    try { fs.writeFileSync(temporary, serialize(updated), { encoding: "utf8", flag: "wx" }); fs.renameSync(temporary, CATALOG); }
    catch (error) { try { fs.rmSync(temporary, { force: true }); } catch {} throw error; }
    console.log(`Updated ${ids.length} cases; backup: ${path.relative(ROOT, backup)}`);
  } else console.log(`Preview: ${ids.length} cases could be marked Automated`);
  console.log(ids.join(", "));
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.stack || error.message); process.exitCode = 1; }
}

module.exports = { candidateIds, serialize };
