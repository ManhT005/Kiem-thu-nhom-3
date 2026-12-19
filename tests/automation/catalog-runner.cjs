#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { spawnSync } = require("node:child_process");
const {
  parseCsv,
  validate,
  select,
  mapping,
  RUNNER_REGISTRY,
  isAutomated,
} = require("./catalog-lib.cjs");
const { runApiCase } = require("./api-catalog-runner.cjs");
const { redactText, safeError } = require("./safe-report.cjs");

const ROOT = path.resolve(__dirname, "../..");
const CATALOG = path.join(ROOT, "tests/catalog/test-cases.csv");
const STATUS_COUNTS = [
  "PASS",
  "FAIL",
  "SKIPPED",
  "BLOCKED",
  "NOT_AUTOMATED",
  "MANUAL_PENDING",
  "BLOCKED_EXTERNAL",
];

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function idPattern(ids) {
  return `(?:^|[^A-Z0-9-])(?:${ids.map(escapeRegex).join("|")})(?![A-Z0-9-])`;
}

function parseTap(output) {
  const results = [];
  let last = null;
  for (const line of String(output).split(/\r?\n/)) {
    const result = line.match(
      /^\s*(ok|not ok)\s+\d+\s+-\s+(.+?)(?:\s+#\s+(SKIP|TODO)(?:\s+(.*))?)?\s*$/i,
    );
    if (result) {
      last = {
        name: result[2].trim(),
        status: result[3]
          ? "SKIPPED"
          : result[1].toLowerCase() === "ok"
            ? "PASS"
            : "FAIL",
        durationMs: 0,
        error: result[4] || "",
      };
      results.push(last);
    } else {
      const duration = line.match(/^\s*duration_ms:\s*([\d.]+)/);
      if (duration && last) last.durationMs += Number(duration[1]);
      const error = line.match(/^\s*error:\s*(.*)$/);
      if (error && last) last.error = error[1];
    }
  }
  return results;
}

function parsePlaywright(output) {
  const report = JSON.parse(output),
    specs = [];
  function visit(suite) {
    for (const spec of suite.specs || []) {
      const tests = spec.tests || [];
      const runs = tests.flatMap((test) => test.results || []);
      const statuses = runs.map((run) => run.status);
      const skipped =
        runs.length > 0 && statuses.every((status) => status === "skipped");
      const pass =
        runs.length > 0 && statuses.every((status) => status === "passed");
      const status = skipped
        ? "SKIPPED"
        : pass && spec.ok === true
          ? "PASS"
          : "FAIL";
      specs.push({
        name: spec.title,
        status,
        durationMs: runs.reduce(
          (sum, run) => sum + Number(run.duration || 0),
          0,
        ),
        error: runs
          .flatMap((run) => run.errors || [])
          .map((error) => error.message || error.value || "")
          .filter(Boolean)
          .join("; "),
      });
    }
    for (const child of suite.suites || []) visit(child);
  }
  for (const suite of report.suites || []) visit(suite);
  return specs;
}

function testEnvironment(source = process.env) {
  return {
    ...source,
    NODE_ENV: "test",
    JWT_SECRET: source.JWT_SECRET || "catalog-test-only-secret",
  };
}

function runnerGroupKey(target) {
  return `${target.type}\n${target.mode}\n${target.script}`;
}

function availablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function execute(
  command,
  args,
  cwd,
  timeout = 180000,
  env = testEnvironment(),
) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env,
    maxBuffer: 20 * 1024 * 1024,
    timeout,
    windowsHide: true,
  });
  return {
    status: result.status ?? 1,
    signal: result.signal || null,
    error: result.error || null,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
  };
}

function startsRecord(row, status, runner, error = "") {
  return {
    testCaseId: row["Test Case ID"],
    status,
    runner,
    startedAt: new Date().toISOString(),
    durationMs: 0,
    error,
  };
}

function childCaseResult(
  row,
  parsed,
  run,
  parseError = "",
  runner = "NODE_TEST",
  startedAt = new Date().toISOString(),
) {
  const id = row["Test Case ID"];
  const matches = parsed.filter((item) =>
    new RegExp(idPattern([id]), "i").test(item.name),
  );
  const status = parseError
    ? "FAIL"
    : !matches.length
      ? "FAIL"
      : matches.some((item) => item.status === "FAIL")
        ? "FAIL"
        : matches.every((item) => item.status === "PASS")
          ? "PASS"
          : matches.every((item) => item.status === "SKIPPED")
            ? "SKIPPED"
            : "FAIL";
  const reason = parseError
    ? `Report parse failed: ${parseError}`
    : matches.length
      ? matches
          .filter((item) => item.status !== "PASS")
          .map((item) => item.error || item.status)
          .join("; ")
      : "No test title exactly matched this Test Case ID";
  return {
    testCaseId: id,
    status,
    runner,
    startedAt,
    durationMs: matches.reduce((sum, item) => sum + item.durationMs, 0),
    error: status === "PASS" ? "" : reason,
    processExitCode: run.status,
    processSignal: run.signal || "",
    parseError,
    logFile: "safe-run.log",
  };
}

function countStatuses(records) {
  const counts = Object.fromEntries(
    STATUS_COUNTS.map((status) => [
      status.toLowerCase(),
      records.filter((record) => record.status === status).length,
    ]),
  );
  counts.total = records.length;
  return counts;
}

async function runLinkedGroup(rows, target, options = {}) {
  const ids = rows.map((row) => row["Test Case ID"]);
  const pattern = idPattern(ids);
  const absolute = path.resolve(ROOT, target.script);
  const sourceEnv = options.env || process.env;
  const integrationBlocked =
    target.integration &&
    (!/_test$/i.test(sourceEnv.DB_NAME || "") ||
      String(sourceEnv.NODE_ENV || "").toLowerCase() === "production");
  if (integrationBlocked) {
    return {
      records: rows.map((row) =>
        startsRecord(
          row,
          "BLOCKED",
          target.type,
          "Linked integration suite requires a non-production database whose name ends in _test",
        ),
      ),
      log: "",
    };
  }
  const startedAt = new Date().toISOString();
  let run;
  const cwd = target.script.startsWith("backend/")
    ? path.join(ROOT, "backend")
    : ROOT;
  const port = target.type === "PLAYWRIGHT" ? await availablePort() : null;
  const env = testEnvironment(
    port
      ? {
          ...sourceEnv,
          PORT: String(port),
          TEST_BASE_URL: `http://127.0.0.1:${port}`,
        }
      : sourceEnv,
  );
  if (target.type === "PLAYWRIGHT") {
    const cli = path.join(
      ROOT,
      "node_modules",
      "@playwright",
      "test",
      "cli.js",
    );
    run = execute(
      process.execPath,
      [
        cli,
        "test",
        target.script.replaceAll("\\", "/"),
        "--grep",
        pattern,
        "--reporter=json",
      ],
      cwd,
      180000,
      env,
    );
  } else {
    run = execute(
      process.execPath,
      [
        "--test",
        "--test-reporter=tap",
        "--test-name-pattern=" + pattern,
        absolute,
      ],
      cwd,
      180000,
      env,
    );
  }
  const log = [run.stdout, run.stderr].filter(Boolean).join("\n");
  let parsed = [],
    parseError = "";
  try {
    parsed =
      target.type === "PLAYWRIGHT"
        ? parsePlaywright(run.stdout)
        : parseTap(run.stdout);
  } catch (error) {
    parseError = safeError(error);
  }
  const output = [];
  for (const row of rows) {
    output.push(
      childCaseResult(row, parsed, run, parseError, target.type, startedAt),
    );
  }
  return { records: output, log: redactText(log) };
}

function classifyUnrunnable(row) {
  const mode = row["Execution Mode"];
  if (mode === "EXTERNAL")
    return startsRecord(
      row,
      "BLOCKED_EXTERNAL",
      "EXTERNAL",
      "External provider or callback evidence is not executed by the local catalog runner",
    );
  if (mode === "MANUAL" || /^manual$/i.test(row["Automation Status"]))
    return startsRecord(
      row,
      "MANUAL_PENDING",
      "MANUAL",
      "No manual execution record exists for this run",
    );
  if (/^not automated$/i.test(row["Automation Status"]))
    return startsRecord(
      row,
      "NOT_AUTOMATED",
      "NONE",
      "Catalog marks this case as not automated",
    );
  return startsRecord(
    row,
    "NOT_AUTOMATED",
    "NONE",
    "No trusted automation mapping is configured",
  );
}

async function runCases(rows, options = {}) {
  const records = [],
    groups = new Map(),
    logs = [];
  for (const row of rows) {
    if (!/^true$/i.test(row.Active || "true") && !options.includeInactive) {
      records.push(
        startsRecord(
          row,
          "SKIPPED",
          "NONE",
          "Inactive case excluded; pass --include-inactive to run it",
        ),
      );
      continue;
    }
    if (
      ["MANUAL", "EXTERNAL"].includes(row["Execution Mode"]) ||
      ["Manual", "Not automated"].includes(row["Automation Status"])
    ) {
      records.push(classifyUnrunnable(row));
      continue;
    }
    if (row["Execution Mode"] === "API_CATALOG") {
      if (!mapping(row)) {
        records.push(
          startsRecord(
            row,
            "NOT_AUTOMATED",
            "NONE",
            "API_CATALOG runner mapping is missing or does not match the trusted registry",
          ),
        );
        continue;
      }
      const record = await runApiCase(row, options);
      records.push(record);
      continue;
    }
    const target = mapping(row);
    if (!target) {
      records.push(classifyUnrunnable(row));
      continue;
    }
    const groupKey = runnerGroupKey(target);
    if (!groups.has(groupKey)) groups.set(groupKey, { target, rows: [] });
    groups.get(groupKey).rows.push(row);
  }
  for (const { target, rows: groupRows } of groups.values()) {
    const result = await runLinkedGroup(groupRows, target, options);
    records.push(...result.records);
    logs.push(`## ${target.script}\n${result.log}`);
  }
  return { records, log: logs.filter(Boolean).join("\n\n") };
}

function makeRunId() {
  return (
    "catalog-" +
    new Date().toISOString().replace(/[:.]/g, "-") +
    "-" +
    process.pid
  );
}
function writeReports(records, log = "", runId = makeRunId()) {
  const dir = path.join(ROOT, "test-results", "catalog", runId);
  fs.mkdirSync(dir, { recursive: true });
  const counts = countStatuses(records);
  const summary = {
    runId,
    startedAt:
      records
        .map((record) => record.startedAt)
        .filter(Boolean)
        .sort()[0] || new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    environment: process.env.DB_NAME || "not-set",
    counts,
    cases: records,
  };
  fs.writeFileSync(
    path.join(dir, "summary.json"),
    JSON.stringify(summary, null, 2) + "\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "safe-run.log"),
    log || "No child-process output was produced.\n",
    "utf8",
  );
  const xml = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (char) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&apos;",
        })[char],
    );
  const failed = records.filter((record) => record.status === "FAIL").length;
  const skipped = records.filter((record) =>
    [
      "SKIPPED",
      "BLOCKED",
      "NOT_AUTOMATED",
      "MANUAL_PENDING",
      "BLOCKED_EXTERNAL",
    ].includes(record.status),
  ).length;
  const cases = records
    .map(
      (record) =>
        `<testcase classname="catalog" name="${xml(record.testCaseId)}" time="${(record.durationMs / 1000).toFixed(3)}"><properties><property name="runner" value="${xml(record.runner)}"/></properties>${record.status === "FAIL" ? `<failure message="${xml(record.error || "Assertion failed")}"/>` : ""}${["SKIPPED", "BLOCKED", "NOT_AUTOMATED", "MANUAL_PENDING", "BLOCKED_EXTERNAL"].includes(record.status) ? `<skipped message="${xml(record.status + ": " + record.error)}"/>` : ""}</testcase>`,
    )
    .join("");
  fs.writeFileSync(
    path.join(dir, "junit.xml"),
    `<?xml version="1.0"?><testsuite name="catalog" tests="${records.length}" failures="${failed}" skipped="${skipped}">${cases}</testsuite>\n`,
    "utf8",
  );
  const quote = (value) => '"' + String(value ?? "").replace(/"/g, '""') + '"';
  const fields = ["Test Case ID", "Status", "Duration ms", "Runner", "Error"];
  fs.writeFileSync(
    path.join(dir, "execution.csv"),
    fields.join(",") +
      "\n" +
      records
        .map((record) =>
          [
            record.testCaseId,
            record.status,
            record.durationMs,
            record.runner,
            record.error,
          ]
            .map(quote)
            .join(","),
        )
        .join("\n") +
      "\n",
    "utf8",
  );
  const evidence = records
    .filter((record) => record.evidence)
    .map((record) => ({ testCaseId: record.testCaseId, ...record.evidence }));
  fs.writeFileSync(
    path.join(dir, "evidence-index.json"),
    JSON.stringify({ runId, items: evidence }, null, 2) + "\n",
    "utf8",
  );
  return { id: runId, dir, counts };
}

function args(argv) {
  const result = {};
  const values = new Map([
    ["--id", "id"],
    ["--design", "design"],
    ["--layer", "layer"],
    ["--mode", "mode"],
    ["--feature", "feature"],
    ["--priority", "priority"],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--validate") result.validate = true;
    else if (arg === "--automated") result.automated = true;
    else if (arg === "--all") result.all = true;
    else if (arg === "--include-inactive") result.includeInactive = true;
    else if (values.has(arg)) {
      if (!argv[index + 1] || argv[index + 1].startsWith("--"))
        throw new Error(`${arg} requires a value`);
      result[values.get(arg)] = argv[++index];
    } else if (arg === "--help" || arg === "-h") result.help = true;
    else throw new Error("Unknown argument: " + arg);
  }
  if (
    result.all &&
    ["id", "design", "layer", "mode", "feature", "priority", "automated"].some(
      (key) => result[key],
    )
  )
    throw new Error("--all cannot be combined with case filters");
  if (
    result.mode &&
    ![
      "MANUAL",
      "API_CATALOG",
      "NODE_TEST",
      "PLAYWRIGHT",
      "NEWMAN",
      "LINKED_SUITE",
      "EXTERNAL",
    ].includes(result.mode)
  )
    throw new Error("Unsupported --mode: " + result.mode);
  return result;
}

async function main(argv = process.argv.slice(2)) {
  const options = args(argv);
  if (options.help) {
    console.log(
      "npm run test:catalog:validate\nnpm run test:catalog -- --id WB-INV-01\nnpm run test:catalog -- --mode API_CATALOG\nnpm run test:catalog -- --feature ORDER --priority P1\nnpm run test:catalog -- --automated\nnpm run test:catalog -- --all",
    );
    return 0;
  }
  const rows = parseCsv(fs.readFileSync(CATALOG, "utf8"));
  const errors = validate(rows);
  if (errors.length) {
    console.error("CATALOG_INVALID\n" + errors.join("\n"));
    return 2;
  }
  console.log(`CATALOG_VALID: ${rows.length} cases`);
  if (options.validate) return 0;
  if (
    !options.all &&
    !options.id &&
    !options.design &&
    !options.layer &&
    !options.mode &&
    !options.feature &&
    !options.priority &&
    !options.automated
  )
    throw new Error("Specify a filter or --all");
  const chosen = select(rows, options);
  if (!chosen.length) throw new Error("Filter matched zero test cases");
  if (options.id && chosen.length !== 1)
    throw new Error(`Expected exactly one case for ${options.id}`);
  const result = await runCases(chosen, options);
  const report = writeReports(result.records, result.log);
  console.log(
    JSON.stringify(
      {
        runId: report.id,
        counts: report.counts,
        reportDirectory: path.relative(ROOT, report.dir),
      },
      null,
      2,
    ),
  );
  if (
    result.records.some((record) =>
      [
        "FAIL",
        "BLOCKED",
        "NOT_AUTOMATED",
        "MANUAL_PENDING",
        "BLOCKED_EXTERNAL",
      ].includes(record.status),
    )
  )
    return 1;
  return 0;
}

if (require.main === module)
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error.stack || error.message);
      process.exitCode = 2;
    });

module.exports = {
  parseCsv,
  validate,
  select,
  mapping,
  parseTap,
  parsePlaywright,
  runCases,
  writeReports,
  args,
  idPattern,
  childCaseResult,
  countStatuses,
  testEnvironment,
  runnerGroupKey,
  RUNNER_REGISTRY,
};
