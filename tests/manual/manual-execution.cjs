#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { parseCsv } = require("../automation/catalog-lib.cjs");
const { redactText } = require("../automation/safe-report.cjs");

const ROOT = path.resolve(__dirname, "../..");
const LOG = path.join(ROOT, "tests/catalog/manual-execution.csv");
const CATALOG = path.join(ROOT, "tests/catalog/test-cases.csv");
const HEADERS = ["Run ID", "Test Case ID", "Tester", "Executed At", "Environment", "Actual Result", "Status", "Evidence", "Defect ID", "Notes"];
const STATUS = new Set(["PASS", "FAIL", "BLOCKED", "SKIPPED", "BLOCKED_EXTERNAL"]);

function parseCsvRows(text) {
  const rows = []; let row = [], cell = "", quoted = false, afterQuote = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quoted) {
      if (ch === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
      else if (ch === '"') { quoted = false; afterQuote = true; }
      else cell += ch;
      continue;
    }
    if (afterQuote && ch !== "," && ch !== "\r" && ch !== "\n" && !/[ \t]/.test(ch)) throw new Error(`Malformed execution CSV near offset ${index}`);
    if (ch === '"') { if (cell.trim()) throw new Error(`Unexpected quote in execution CSV at ${index}`); cell = ""; quoted = true; afterQuote = false; }
    else if (ch === ",") { row.push(afterQuote ? cell : cell.trimEnd()); cell = ""; afterQuote = false; }
    else if (ch === "\n") { row.push(afterQuote ? cell : cell.replace(/\r$/, "").trimEnd()); if (row.some((value) => value.trim())) rows.push(row); row = []; cell = ""; afterQuote = false; }
    else if (!(afterQuote && /[ \t]/.test(ch))) cell += ch;
  }
  if (quoted) throw new Error("Unterminated quoted execution CSV field");
  if (cell || row.length || afterQuote) { row.push(afterQuote ? cell : cell.replace(/\r$/, "")); if (row.some((value) => value.trim())) rows.push(row); }
  return rows;
}

function validateLog(source) {
  const rows = parseCsvRows(source);
  if (!rows.length || rows[0].join(",") !== HEADERS.join(",")) throw new Error("Manual execution CSV header does not match the required schema");
  const errors = [];
  for (let index = 1; index < rows.length; index += 1) {
    const values = rows[index];
    if (values.length !== HEADERS.length) { errors.push(`Row ${index + 1} has ${values.length} values; expected ${HEADERS.length}`); continue; }
    const row = Object.fromEntries(HEADERS.map((header, column) => [header, values[column]]));
    if (!row["Run ID"] || !/^[A-Za-z0-9][A-Za-z0-9_-]{2,80}$/.test(row["Run ID"])) errors.push(`Row ${index + 1}: invalid Run ID`);
    if (!row["Test Case ID"]) errors.push(`Row ${index + 1}: Test Case ID is required`);
    if (!row.Tester || !row.Environment || !row["Actual Result"]) errors.push(`Row ${index + 1}: Tester, Environment, and Actual Result are required`);
    if (!STATUS.has(row.Status)) errors.push(`Row ${index + 1}: unsupported execution Status`);
    if (!/\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(row["Executed At"]) || Number.isNaN(Date.parse(row["Executed At"]))) errors.push(`Row ${index + 1}: Executed At must be ISO-8601 with timezone`);
    if (row.Status === "FAIL" && !row["Defect ID"] && !row.Notes) errors.push(`Row ${index + 1}: FAIL requires a Defect ID or a note explaining why no defect was filed`);
    if (["BLOCKED", "BLOCKED_EXTERNAL"].includes(row.Status) && !row.Notes) errors.push(`Row ${index + 1}: BLOCKED requires a reason in Notes`);
    if (row.Evidence && (!/^(?:test-results\/)?manual\/[A-Za-z0-9_-]+\/[A-Z0-9-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(row.Evidence) || row.Evidence.split(/[\\/]/).includes("..") || /[?&](?:token|signature|secret)=/i.test(row.Evidence))) errors.push(`Row ${index + 1}: Evidence must be a safe relative path under test-results/manual`);
  }
  return errors;
}

function parseArgs(argv) {
  const options = { append: false, validate: false };
  const values = new Set(["--id", "--tester", "--environment", "--status", "--actual", "--evidence", "--defect", "--notes", "--run-id", "--executed-at"]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--append") options.append = true;
    else if (arg === "--validate") options.validate = true;
    else if (values.has(arg)) {
      if (!argv[index + 1] || argv[index + 1].startsWith("--")) throw new Error(`${arg} requires a value`);
      options[arg.slice(2)] = argv[++index];
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  if (options.append === options.validate) throw new Error("Choose exactly one of --append or --validate");
  return options;
}

function appendEntry(options) {
  const catalogRows = parseCsv(fs.readFileSync(CATALOG, "utf8"));
  const row = catalogRows.find((item) => item["Test Case ID"] === options.id);
  if (!row) throw new Error(`Unknown Test Case ID: ${options.id}`);
  if (!options.tester || !options.environment || !options.status || !options.actual) throw new Error("--tester, --environment, --status, and --actual are required");
  if (!STATUS.has(options.status)) throw new Error("Unsupported status; use PASS, FAIL, BLOCKED, SKIPPED, or BLOCKED_EXTERNAL");
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,80}$/.test(options.environment)) throw new Error("Environment must be an alias, not a URL or connection string");
  const timestamp = options.executedAt || new Date().toISOString();
  const runId = options["run-id"] || `manual-${timestamp.replace(/[^0-9TZ]/g, "-")}-${randomUUID().slice(0, 8)}`;
  const record = {
    "Run ID": runId, "Test Case ID": options.id, Tester: redactText(options.tester), "Executed At": timestamp,
    Environment: options.environment, "Actual Result": redactText(options.actual), Status: options.status,
    Evidence: options.evidence || "", "Defect ID": options.defect || "", Notes: redactText(options.notes || ""),
  };
  const quote = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const line = HEADERS.map((header) => quote(record[header])).join(",") + "\r\n";
  const current = fs.existsSync(LOG) ? fs.readFileSync(LOG, "utf8") : HEADERS.join(",") + "\r\n";
  const currentErrors = validateLog(current);
  if (currentErrors.length) throw new Error("Existing manual log is invalid: " + currentErrors.join("; "));
  const candidateErrors = validateLog(current + line);
  if (candidateErrors.length) throw new Error(candidateErrors.join("; "));
  if (!fs.existsSync(LOG)) fs.writeFileSync(LOG, current, { encoding: "utf8", flag: "wx" });
  fs.appendFileSync(LOG, line, "utf8");
  return record;
}

function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.validate) {
    const errors = validateLog(fs.readFileSync(LOG, "utf8"));
    if (errors.length) throw new Error(errors.join("\n"));
    console.log("MANUAL_EXECUTION_LOG_VALID");
    return 0;
  }
  const record = appendEntry(options);
  const errors = validateLog(fs.readFileSync(LOG, "utf8"));
  if (errors.length) throw new Error(errors.join("\n"));
  console.log(JSON.stringify({ appended: true, runId: record["Run ID"], testCaseId: record["Test Case ID"], status: record.Status }, null, 2));
  return 0;
}

if (require.main === module) {
  try { process.exitCode = main(); } catch (error) { console.error(error.stack || error.message); process.exitCode = 2; }
}

module.exports = { HEADERS, STATUS, parseCsvRows, validateLog, parseArgs, appendEntry };
