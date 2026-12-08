#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parseCsv } = require("./catalog-lib.cjs");
const { parseCsvRows } = require("../manual/manual-execution.cjs");

const ROOT = path.resolve(__dirname, "../..");
const CATALOG = path.join(ROOT, "tests/catalog/test-cases.csv");
const RUNS = path.join(ROOT, "test-results/catalog");
const OUTPUT = path.join(ROOT, "test-results/reports");

function readJson(file) { return JSON.parse(fs.readFileSync(file, "utf8")); }

function latestRunResults(runDirectory = RUNS) {
  const latest = new Map(), runs = [];
  if (!fs.existsSync(runDirectory)) return { latest, runs };
  for (const entry of fs.readdirSync(runDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(runDirectory, entry.name, "summary.json");
    if (!fs.existsSync(file)) continue;
    const summary = readJson(file);
    runs.push(summary);
    for (const record of summary.cases || []) {
      const existing = latest.get(record.testCaseId);
      const currentTime = Date.parse(summary.finishedAt || record.startedAt || 0) || 0;
      const existingTime = existing ? Date.parse(existing.finishedAt) || 0 : -1;
      if (!existing || currentTime >= existingTime) latest.set(record.testCaseId, { ...record, finishedAt: summary.finishedAt, runId: summary.runId });
    }
  }
  runs.sort((a, b) => String(a.finishedAt).localeCompare(String(b.finishedAt)));
  return { latest, runs };
}

function readManual(file = path.join(ROOT, "tests/catalog/manual-execution.csv")) {
  if (!fs.existsSync(file)) return new Map();
  const rows = parseCsvRows(fs.readFileSync(file, "utf8"));
  if (rows.length < 2) return new Map();
  const headers = rows[0], latest = new Map();
  for (const values of rows.slice(1)) {
    if (values.length !== headers.length) continue;
    const row = Object.fromEntries(headers.map((header, index) => [header, values[index]]));
    const old = latest.get(row["Test Case ID"]);
    if (!old || Date.parse(row["Executed At"]) >= Date.parse(old["Executed At"])) latest.set(row["Test Case ID"], row);
  }
  return latest;
}

function buildReport(catalogRows, execution, manual) {
  const active = catalogRows.filter((row) => !/^false$/i.test(row.Active));
  const byRequirement = new Map();
  for (const row of active) for (const requirement of row["Requirement ID"].split(/[;,]/).map((value) => value.trim()).filter(Boolean)) {
    if (!byRequirement.has(requirement)) byRequirement.set(requirement, []);
    byRequirement.get(requirement).push(row);
  }
  const combined = active.map((row) => {
    const automated = execution.latest.get(row["Test Case ID"]);
    const manualRecord = manual.get(row["Test Case ID"]);
    const result = automated || manualRecord && { status: manualRecord.Status, runId: manualRecord["Run ID"], finishedAt: manualRecord["Executed At"] };
    return { row, result };
  });
  const statusCounts = {};
  for (const { result } of combined) {
    const status = result?.status || "NOT_RUN";
    statusCounts[status] = (statusCounts[status] || 0) + 1;
  }
  const automatedCatalog = active.filter((row) => /^automated$/i.test(row["Automation Status"])).length;
  const executed = combined.filter(({ result }) => result && ["PASS", "FAIL", "BLOCKED", "BLOCKED_EXTERNAL", "SKIPPED"].includes(result.status)).length;
  const pass = combined.filter(({ result }) => result?.status === "PASS").length;
  const requirements = [...byRequirement.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([requirement, rows]) => ({
    requirement, total: rows.length,
    automated: rows.filter((row) => /^automated$/i.test(row["Automation Status"])).length,
    passed: rows.filter((row) => execution.latest.get(row["Test Case ID"])?.status === "PASS" || manual.get(row["Test Case ID"])?.Status === "PASS").length,
    missing: rows.filter((row) => !execution.latest.has(row["Test Case ID"]) && !manual.has(row["Test Case ID"])).length,
  }));
  return {
    generatedAt: new Date().toISOString(), activeCases: active.length, automatedCatalogCases: automatedCatalog,
    automationCoverage: active.length ? automatedCatalog / active.length : 0,
    executionRate: active.length ? executed / active.length : 0,
    passRateOfExecuted: executed ? pass / executed : 0,
    executedCases: executed, passCases: pass, statusCounts, requirements,
    cases: combined.map(({ row, result }) => ({ id: row["Test Case ID"], requirement: row["Requirement ID"], status: result?.status || "NOT_RUN", automationStatus: row["Automation Status"], runId: result?.runId || "" })),
  };
}

function writeReports(report, outputDirectory = OUTPUT) {
  fs.mkdirSync(outputDirectory, { recursive: true });
  const quote = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  fs.writeFileSync(path.join(outputDirectory, "summary.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
  const requirementRows = [["Requirement ID", "Test Cases", "Automated", "Passed", "Not Executed"]];
  for (const row of report.requirements) requirementRows.push([row.requirement, row.total, row.automated, row.passed, row.missing]);
  fs.writeFileSync(path.join(outputDirectory, "requirement-coverage.csv"), requirementRows.map((row) => row.map(quote).join(",")).join("\r\n") + "\r\n", "utf8");
  const statuses = Object.entries(report.statusCounts).sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => `| ${name} | ${count} |`).join("\n");
  const requirements = report.requirements.map((row) => `| ${row.requirement} | ${row.total} | ${row.automated} | ${row.passed} | ${row.missing} |`).join("\n");
  const markdown = `# Test execution report\n\nGenerated: ${report.generatedAt}\n\n## Summary\n\n- Active cases: ${report.activeCases}\n- Catalog marked Automated: ${report.automatedCatalogCases} (${(report.automationCoverage * 100).toFixed(1)}%)\n- Executed: ${report.executedCases} (${(report.executionRate * 100).toFixed(1)}%)\n- Passed: ${report.passCases}\n- Pass rate among executed cases: ${(report.passRateOfExecuted * 100).toFixed(1)}%\n\n## Latest execution status\n\n| Status | Cases |\n|---|---:|\n${statuses}\n\n## Requirement coverage\n\n| Requirement | Cases | Automated | Passed | Not executed |\n|---|---:|---:|---:|---:|\n${requirements}\n\nExecution results are read from per-run catalog summaries and the append-only manual log. Catalog definitions are not modified by this report.\n`;
  fs.writeFileSync(path.join(outputDirectory, "execution-report.md"), markdown, "utf8");
  return outputDirectory;
}

function main() {
  const catalog = parseCsv(fs.readFileSync(CATALOG, "utf8"));
  const execution = latestRunResults();
  const manual = readManual();
  const report = buildReport(catalog, execution, manual);
  const output = writeReports(report);
  console.log(JSON.stringify({ activeCases: report.activeCases, executionRate: report.executionRate, passRateOfExecuted: report.passRateOfExecuted, output: path.relative(ROOT, output) }, null, 2));
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.stack || error.message); process.exitCode = 1; }
}

module.exports = { latestRunResults, readManual, buildReport, writeReports };
