#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { validateLog } = require("./manual/manual-execution.cjs");

const ROOT = path.resolve(__dirname, "..");
const RUNS = path.join(ROOT, "test-results/catalog");
const MANUAL = path.join(ROOT, "tests/catalog/manual-execution.csv");
const KNOWN = new Set(["PASS", "FAIL", "SKIPPED", "BLOCKED", "NOT_AUTOMATED", "MANUAL_PENDING", "BLOCKED_EXTERNAL"]);
const SECRET_SCAN = /\bBearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/-]{12,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b|(?:password|matKhau|secret|signature|access[_-]?token|refresh[_-]?token|pay[_-]?url)\s*[=:]\s*(?!\[REDACTED\])[^\s,"}]+/i;

function findSummaries() {
  if (!fs.existsSync(RUNS)) return [];
  return fs.readdirSync(RUNS, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    .map((entry) => ({ directory: path.join(RUNS, entry.name), file: path.join(RUNS, entry.name, "summary.json") }))
    .filter((item) => fs.existsSync(item.file))
    .map((item) => ({ ...item, summary: JSON.parse(fs.readFileSync(item.file, "utf8")) }))
    .sort((a, b) => String(a.summary.finishedAt).localeCompare(String(b.summary.finishedAt)));
}

function verifySummary({ directory, file, summary }) {
  const errors = [];
  const cases = summary.cases;
  if (!Array.isArray(cases) || !cases.length) errors.push(`${path.basename(directory)} has no cases`);
  const ids = new Set();
  const totals = {};
  for (const record of cases || []) {
    if (!KNOWN.has(record.status)) errors.push(`${record.testCaseId}: unknown status ${record.status}`);
    if (ids.has(record.testCaseId)) errors.push(`${record.testCaseId}: duplicate case record in run`);
    ids.add(record.testCaseId);
    totals[record.status.toLowerCase()] = (totals[record.status.toLowerCase()] || 0) + 1;
    if (record.status === "PASS" && !record.runner) errors.push(`${record.testCaseId}: PASS has no runner`);
    if (["BLOCKED", "SKIPPED", "FAIL", "MANUAL_PENDING", "BLOCKED_EXTERNAL", "NOT_AUTOMATED"].includes(record.status) && !record.error) errors.push(`${record.testCaseId}: ${record.status} has no reason`);
    if (record.status === "PASS" && record.runner === "API_CATALOG" && (!record.assertionCount || !record.evidence?.assertions?.length)) errors.push(`${record.testCaseId}: API_CATALOG PASS has no assertion evidence`);
    if (record.status === "PASS" && ["NODE_TEST", "PLAYWRIGHT"].includes(record.runner) && record.processExitCode !== 0) errors.push(`${record.testCaseId}: linked suite PASS lacks a zero child exit code`);
  }
  if (summary.counts?.total !== cases?.length) errors.push(`${path.basename(directory)} count total does not equal case records`);
  const countTotal = Object.entries(summary.counts || {}).filter(([key]) => key !== "total").reduce((sum, [, value]) => sum + Number(value || 0), 0);
  if (countTotal !== cases?.length) errors.push(`${path.basename(directory)} status counts do not reconcile`);
  for (const record of cases || []) if (summary.counts?.[record.status.toLowerCase()] !== totals[record.status.toLowerCase()]) errors.push(`${record.testCaseId}: summary status count mismatch`);
  const log = path.join(directory, "safe-run.log");
  if (!fs.existsSync(log)) errors.push(`${path.basename(directory)} is missing safe-run.log`);
  else if (SECRET_SCAN.test(fs.readFileSync(log, "utf8"))) errors.push(`${path.basename(directory)} safe-run.log contains a secret-like value`);
  if (SECRET_SCAN.test(fs.readFileSync(file, "utf8"))) errors.push(`${path.basename(directory)} summary contains a secret-like value`);
  const junit = path.join(directory, "junit.xml"), execution = path.join(directory, "execution.csv"), index = path.join(directory, "evidence-index.json");
  for (const artifact of [junit, execution, index]) if (!fs.existsSync(artifact)) errors.push(`${path.basename(directory)} is missing ${path.basename(artifact)}`);
  return errors;
}

function main(argv = process.argv.slice(2)) {
  const summaries = findSummaries();
  if (!summaries.length) throw new Error("No catalog run summary exists under test-results/catalog");
  const latest = summaries.at(-1);
  const errors = verifySummary(latest);
  if (!fs.existsSync(MANUAL)) errors.push("Manual execution log is missing");
  else errors.push(...validateLog(fs.readFileSync(MANUAL, "utf8")));
  const hardFailures = (latest.summary.cases || []).filter((record) => ["FAIL", "SKIPPED", "BLOCKED", "MANUAL_PENDING", "NOT_AUTOMATED"].includes(record.status));
  for (const record of hardFailures) errors.push(`${record.testCaseId}: run status ${record.status} does not satisfy the evidence gate`);
  if (errors.length) {
    console.error("CATALOG_EVIDENCE_INVALID\n" + [...new Set(errors)].join("\n"));
    return 1;
  }
  const external = (latest.summary.cases || []).filter((record) => record.status === "BLOCKED_EXTERNAL").length;
  console.log(JSON.stringify({ runId: latest.summary.runId, cases: latest.summary.cases.length, evidenceValid: true, blockedExternal: external }, null, 2));
  return 0;
}

if (require.main === module) {
  try { process.exitCode = main(); } catch (error) { console.error(error.stack || error.message); process.exitCode = 1; }
}

module.exports = { findSummaries, verifySummary, main };
