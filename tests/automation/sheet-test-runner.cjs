#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const readline = require("node:readline/promises");
const { parseCsv, validate, runCases, writeReports } = require("./catalog-runner.cjs");
const { readSheet, mapCases } = require("./testcase-sheet.cjs");
const { appendEntry } = require("../manual/manual-execution.cjs");

const ROOT = path.resolve(__dirname, "../..");
const DEFAULT_SHEET = path.join(ROOT, "docs", "testing", "TEST_CASES_REPORT_TC001_TC194.csv");
const CATALOG = path.join(ROOT, "tests", "catalog", "test-cases.csv");
const NON_PASS = new Set(["FAIL", "BLOCKED", "NOT_AUTOMATED", "MANUAL_PENDING", "BLOCKED_EXTERNAL", "SKIPPED", "NOT_RUN"]);
const MANUAL_STATUS = new Map([["p", "PASS"], ["f", "FAIL"], ["b", "BLOCKED"], ["s", "SKIPPED"]]);

function parseArgs(argv) {
  const options = { input: DEFAULT_SHEET };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--all") options.all = true;
    else if (arg === "--interactive") options.interactive = true;
    else if (arg === "--id") {
      if (!argv[index + 1] || argv[index + 1].startsWith("--")) throw new Error("--id requires a sheet test case ID");
      options.id = argv[++index];
    } else if (arg === "--tester" || arg === "--environment") {
      if (!argv[index + 1] || argv[index + 1].startsWith("--")) throw new Error(`${arg} requires a value`);
      options[arg.slice(2)] = argv[++index];
    } else if (arg === "--input") {
      if (!argv[index + 1] || argv[index + 1].startsWith("--")) throw new Error("--input requires a CSV path");
      options.input = path.resolve(ROOT, argv[++index]);
    } else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!options.help && options.all === Boolean(options.id)) throw new Error("Choose exactly one of --all or --id <sheet-case-id>");
  if (!options.help && options.interactive && !options.all && !options.id) throw new Error("--interactive requires --all or --id <sheet-case-id>");
  return options;
}

function printCase(item, index, total) {
  const row = item.catalogRow;
  const data = JSON.parse(row["Test Data (JSON)"]);
  const steps = JSON.parse(row["Steps (JSON)"]);
  console.log(`\n[${String(index + 1).padStart(String(total).length, "0")}/${total}] ${item.caseId} [${row["Test Case ID"]}]`);
  console.log(`Test: ${item.objective}`);
  console.log(`Expected: ${item.expected}`);
  if (data.endpoint) console.log(`Request design: ${data.endpoint.method} ${data.endpoint.path}`);
  for (const [stepIndex, step] of steps.entries()) {
    console.log(`  Step ${stepIndex + 1}: ${step.action}`);
    console.log(`    Observe: ${step.observation}`);
  }
}

function writeSheetExecution(reportDirectory, display) {
  const headers = ["Sheet Test Case ID", "Catalog Test Case ID", "Status", "Runner", "Error"];
  const quote = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const contents = [headers, ...display.map((item) => [item.sheetCaseId, item.catalogCaseId, item.status, item.runner, item.error])]
    .map((row) => row.map(quote).join(",")).join("\n") + "\n";
  fs.writeFileSync(path.join(reportDirectory, "sheet-execution.csv"), contents, "utf8");
}

async function runSequential(mapped, options = {}) {
  const execute = options.execute || runCases;
  const records = [];
  const logs = [];
  for (const [index, item] of mapped.entries()) {
    if (options.onStart) options.onStart(item, index, mapped.length);
    const result = await execute([item.catalogRow]);
    if (!result.records || result.records.length !== 1) throw new Error(`Runner returned an unexpected result count for ${item.caseId}`);
    records.push(result.records[0]);
    if (result.log) logs.push(`## ${item.caseId} [${item.catalogRow["Test Case ID"]}]\n${result.log}`);
    if (options.onResult) options.onResult(item, result.records[0], index, mapped.length);
  }
  return { records, log: logs.join("\n\n") };
}

async function runInteractive(mapped, options, prompt) {
  const records = [];
  const logs = [];
  const runId = `sheet-${Date.now()}-${randomUUID().slice(0, 8)}`;
  for (const [index, item] of mapped.entries()) {
    printCase(item, index, mapped.length);
    const row = item.catalogRow;
    if (row["Execution Mode"] === "EXTERNAL") {
      const notes = "External provider execution was not attempted; real sandbox callback evidence is required.";
      appendEntry({ id: row["Test Case ID"], tester: options.tester, environment: options.environment, status: "BLOCKED_EXTERNAL",
        actual: "Not executed: external provider evidence is unavailable", notes, "run-id": runId });
      records.push({ testCaseId: row["Test Case ID"], status: "BLOCKED_EXTERNAL", runner: "EXTERNAL", startedAt: new Date().toISOString(), durationMs: 0, error: notes });
      console.log(`STATUS: BLOCKED_EXTERNAL — ${item.caseId}; ${notes}`);
      continue;
    }

    if (!["MANUAL", "EXTERNAL"].includes(row["Execution Mode"])) {
      const result = await runCases([row]);
      if (!result.records || result.records.length !== 1) throw new Error(`Runner returned an unexpected result count for ${item.caseId}`);
      records.push(result.records[0]);
      if (result.log) logs.push(`## ${item.caseId} [${row["Test Case ID"]}]\n${result.log}`);
      console.log(`STATUS: ${result.records[0].status} — ${item.caseId}${result.records[0].error ? `; ${result.records[0].error}` : ""}`);
      continue;
    }

    let status;
    while (true) {
      const answer = (await prompt("Enter result [p=PASS, f=FAIL, b=BLOCKED, s=SKIPPED, q=quit]: ")).trim().toLowerCase();
      if (answer === "q") {
        records.push({ testCaseId: row["Test Case ID"], status: "SKIPPED", runner: "MANUAL", startedAt: new Date().toISOString(), durationMs: 0, error: "Interactive run stopped by tester" });
        console.log(`STATUS: SKIPPED — ${item.caseId}; run stopped by tester`);
        for (const remaining of mapped.slice(index + 1)) {
          const remainingRow = remaining.catalogRow;
          records.push({ testCaseId: remainingRow["Test Case ID"], status: "SKIPPED", runner: "NONE", startedAt: new Date().toISOString(), durationMs: 0, error: "Not reached after interactive run was stopped" });
          console.log(`STATUS: SKIPPED — ${remaining.caseId}; not reached`);
        }
        return { records, log: logs.join("\n\n"), stopped: true };
      }
      status = MANUAL_STATUS.get(answer);
      if (status) break;
      console.log("Invalid choice. Enter p, f, b, s, or q.");
    }

    const actual = (await prompt("Actual result (short summary): ")).trim();
    const needsNotes = ["FAIL", "BLOCKED", "BLOCKED_EXTERNAL"].includes(status);
    const notes = needsNotes ? (await prompt("Notes / reason: ")).trim() : "";
    const record = appendEntry({
      id: row["Test Case ID"], tester: options.tester, environment: options.environment,
      status, actual: actual || `Tester recorded ${status}`, notes, "run-id": runId,
    });
    records.push({
      testCaseId: row["Test Case ID"],
      status,
      runner: "MANUAL",
      startedAt: record["Executed At"],
      durationMs: 0,
      error: status === "PASS" ? "" : notes || status,
    });
    console.log(`STATUS: ${status} — ${item.caseId}${notes ? `; ${notes}` : ""}`);
  }
  return { records, log: logs.join("\n\n"), stopped: false };
}

async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log("npm run test:sheet -- --id TC001\nnpm run test:sheet -- --all\nnpm run test:sheet:interactive -- --all");
    return 0;
  }

  const sheetCases = readSheet(fs.readFileSync(options.input, "utf8"));
  const catalogRows = parseCsv(fs.readFileSync(CATALOG, "utf8"));
  const catalogErrors = validate(catalogRows);
  if (catalogErrors.length) throw new Error("Catalog validation failed:\n" + catalogErrors.join("\n"));
  let mapped = mapCases(sheetCases, catalogRows);
  if (options.id) mapped = mapped.filter((item) => item.caseId === options.id || item.catalogRow["Test Case ID"] === options.id);
  if (!mapped.length) throw new Error(options.id ? `No sheet or catalog case found for ${options.id}` : "No cases selected");

  let promptInterface;
  let interactiveOptions = {};
  if (options.interactive) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Interactive mode requires a terminal");
    promptInterface = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      interactiveOptions.tester = options.tester || (await promptInterface.question("Tester name/ID: ")).trim();
      interactiveOptions.environment = options.environment || "local_test";
      if (!interactiveOptions.tester) throw new Error("Tester name/ID is required");
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,80}$/.test(interactiveOptions.environment)) throw new Error("Environment must be an alias such as local_test");
    } catch (error) {
      promptInterface.close();
      throw error;
    }
  }

  const started = Date.now();
  let result;
  try {
    result = options.interactive
      ? await runInteractive(mapped, interactiveOptions, (question) => promptInterface.question(question))
      : await runSequential(mapped, {
        onStart: printCase,
        onResult: (item, record, index, total) => {
          console.log(`[${String(index + 1).padStart(String(total).length, "0")}/${total}] STATUS: ${record.status} — ${item.caseId}${record.error ? `; ${record.error}` : ""}`);
        },
      });
  } finally {
    if (promptInterface) promptInterface.close();
  }
  const report = writeReports(result.records, result.log);
  const byCatalogId = new Map(result.records.map((record) => [record.testCaseId, record]));
  const display = mapped.map((item) => {
    const record = byCatalogId.get(item.catalogRow["Test Case ID"]);
    if (!record) return { sheetCaseId: item.caseId, catalogCaseId: item.catalogRow["Test Case ID"], status: "NOT_RUN", runner: "NONE", error: "Not reached after interactive stop" };
    return { sheetCaseId: item.caseId, catalogCaseId: item.catalogRow["Test Case ID"], status: record.status, runner: record.runner, error: record.error };
  });
  writeSheetExecution(report.dir, display);
  const failed = display.filter((item) => NON_PASS.has(item.status)).length;
  console.log(JSON.stringify({
    total: display.length,
    pass: display.filter((item) => item.status === "PASS").length,
    notPassed: failed,
    stopped: Boolean(result.stopped),
    durationMs: Date.now() - started,
    reportDirectory: path.relative(ROOT, report.dir),
  }, null, 2));
  return failed ? 1 : 0;
}

if (require.main === module) main().then((code) => { process.exitCode = code; }).catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 2;
});

module.exports = { parseArgs, printCase, writeSheetExecution, runSequential, runInteractive, main };
