#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { buildFromFiles } = require("./testcase-sheet.cjs");

const ROOT = path.resolve(__dirname, "../..");
const DEFAULT_SHEET = path.join(ROOT, "docs", "testing", "TEST_CASES_REPORT_TC001_TC194.csv");
const CATALOG = path.join(ROOT, "tests", "catalog", "test-cases.csv");
const OUTPUT_COLLECTION = path.join(ROOT, "tests", "postman", "Sheet-Driven.postman_collection.json");
const OUTPUT_ENVIRONMENT = path.join(ROOT, "tests", "postman", "Sheet-Driven.postman_environment.json");

function parseArgs(argv) {
  const options = { input: DEFAULT_SHEET, check: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--check") options.check = true;
    else if (arg === "--input") {
      if (!argv[index + 1] || argv[index + 1].startsWith("--")) throw new Error("--input requires a CSV path");
      options.input = path.resolve(ROOT, argv[++index]);
    } else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

function writeOrCheck(file, content, check) {
  const serialized = JSON.stringify(content, null, 2) + "\n";
  if (check) {
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== serialized) {
      throw new Error(`${path.relative(ROOT, file)} is out of date; run npm run test:sheet:generate`);
    }
    return;
  }
  fs.writeFileSync(file, serialized, "utf8");
}

function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log("node tests/automation/generate-postman-from-sheet.cjs [--input <csv>] [--check]");
    return 0;
  }
  const result = buildFromFiles(options.input, CATALOG);
  writeOrCheck(OUTPUT_COLLECTION, result.collection, options.check);
  writeOrCheck(OUTPUT_ENVIRONMENT, result.environment, options.check);
  const groups = result.excluded.reduce((counts, item) => {
    const category = item.reason.startsWith("External provider") ? "blocked external"
      : item.reason.startsWith("Run through") ? "terminal or browser" : "not a standalone API request";
    counts[category] = (counts[category] || 0) + 1;
    return counts;
  }, {});
  console.log(JSON.stringify({
    sheetCases: result.included.length + result.excluded.length,
    postmanRequests: result.included.length,
    excludedFromPostman: result.excluded.length,
    excludedReasons: groups,
    collection: path.relative(ROOT, OUTPUT_COLLECTION),
    environment: path.relative(ROOT, OUTPUT_ENVIRONMENT),
  }, null, 2));
  return 0;
}

if (require.main === module) {
  try { process.exitCode = main(); } catch (error) {
    console.error(error.stack || error.message);
    process.exitCode = 2;
  }
}

module.exports = { parseArgs, writeOrCheck, main };
