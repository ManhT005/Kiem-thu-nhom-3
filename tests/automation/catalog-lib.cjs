"use strict";

const { validateApiSpec } = require("./api-catalog-runner.cjs");

const HEADERS = Object.freeze([
  "Test Case ID",
  "Test Objective",
  "Test Design",
  "Test Level",
  "Automation Status",
  "Automation Key",
  "Automation Script / Collection",
  "Requirement ID",
  "Feature",
  "Priority",
  "Preconditions",
  "Test Data (JSON)",
  "Steps (JSON)",
  "Expected Result (JSON)",
  "Execution Mode",
  "Automation Spec (JSON)",
  "Active",
  "Tags",
]);

const RUNNER_REGISTRY = Object.freeze({
  API_CATALOG: {
    type: "API_CATALOG",
    mode: "API_CATALOG",
    script: "tests/automation/api-catalog-runner.cjs",
    design: "ANY",
    integration: true,
  },
  NODE_WHITEBOX_INVENTORY: {
    type: "NODE_TEST",
    mode: "NODE_TEST",
    script: "backend/tests/inventory-movement-whitebox-personal.test.js",
    design: "WHITE_BOX",
    integration: false,
  },
  NODE_USER_VALIDATION: {
    type: "NODE_TEST",
    mode: "NODE_TEST",
    script: "backend/tests/user-validator.test.js",
    design: "WHITE_BOX",
    integration: false,
  },
  NODE_ORDER_VALIDATION: {
    type: "NODE_TEST",
    mode: "NODE_TEST",
    script: "backend/tests/order-service.test.js",
    design: "WHITE_BOX",
    integration: false,
  },
  SHEET_NODE_TESTS: {
    type: "NODE_TEST",
    mode: "NODE_TEST",
    script: "backend/tests/integration/sheet-node-cases.test.js",
    design: "ANY",
    integration: true,
  },
  PLAYWRIGHT_VOUCHER_API: {
    type: "PLAYWRIGHT",
    mode: "PLAYWRIGHT",
    script: "tests/browser/individual-blackbox-voucher.spec.cjs",
    design: "BLACK_BOX",
    integration: true,
  },
  LINKED_PAGE_ROUTES: {
    type: "NODE_TEST",
    mode: "LINKED_SUITE",
    script: "backend/tests/page-routes.test.js",
    design: "HYBRID",
    integration: false,
  },
  LINKED_ORDER_PAYMENT: {
    type: "NODE_TEST",
    mode: "LINKED_SUITE",
    script: "backend/tests/integration/payment-integrity.test.js",
    design: "HYBRID",
    integration: true,
  },
  LINKED_ORDER_LIFECYCLE: {
    type: "NODE_TEST",
    mode: "LINKED_SUITE",
    script: "backend/tests/integration/order-lifecycle.test.js",
    design: "HYBRID",
    integration: true,
  },
  LINKED_INVENTORY_INTEGRITY: {
    type: "NODE_TEST",
    mode: "LINKED_SUITE",
    script: "backend/tests/integration/inventory-integrity.test.js",
    design: "HYBRID",
    integration: true,
  },
  LINKED_PAYMENT_RECONCILIATION: {
    type: "NODE_TEST",
    mode: "LINKED_SUITE",
    script: "backend/tests/integration/dashboard-reporting.test.js",
    design: "HYBRID",
    integration: true,
  },
  LINKED_USER_VOUCHER_INTEGRITY: {
    type: "NODE_TEST",
    mode: "LINKED_SUITE",
    script: "backend/tests/integration/user-voucher-integrity.test.js",
    design: "HYBRID",
    integration: true,
  },
  LINKED_COMMERCE_JOURNEYS: {
    type: "NODE_TEST",
    mode: "LINKED_SUITE",
    script: "backend/tests/integration/commerce-reporting-journeys.test.js",
    design: "HYBRID",
    integration: true,
  },
});

const DESIGN = Object.freeze({
  "white-box": "WHITE_BOX",
  "black-box": "BLACK_BOX",
  hybrid: "HYBRID",
});
const LEVEL = new Set(["UNIT", "API", "INTEGRATION", "UI", "E2E", "MANUAL"]);
const STATUS = new Set([
  "automated",
  "needs implementation",
  "manual",
  "not automated",
]);
const MODE = new Set([
  "MANUAL",
  "API_CATALOG",
  "NODE_TEST",
  "PLAYWRIGHT",
  "NEWMAN",
  "LINKED_SUITE",
  "EXTERNAL",
]);
const PRIORITY = new Set(["P0", "P1", "P2", "P3"]);
const REQUIRED = HEADERS;

function parseCsv(source) {
  const text = String(source).replace(/^\uFEFF/, "");
  const rows = [];
  let row = [],
    cell = "",
    quoted = false,
    afterQuote = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
        afterQuote = true;
      } else cell += ch;
      continue;
    }
    if (
      afterQuote &&
      ch !== "," &&
      ch !== "\r" &&
      ch !== "\n" &&
      !/[ \t]/.test(ch)
    )
      throw new Error(
        `Unexpected character after closing quote at CSV offset ${i}`,
      );
    if (ch === '"') {
      if (cell.trim())
        throw new Error(
          `Unexpected quote in unquoted CSV field at offset ${i}`,
        );
      cell = "";
      quoted = true;
      afterQuote = false;
    } else if (ch === ",") {
      row.push(afterQuote ? cell : cell.replace(/^[ \t]+|[ \t]+$/g, ""));
      cell = "";
      afterQuote = false;
    } else if (ch === "\n") {
      row.push(afterQuote ? cell : cell.replace(/\r$/, "").trimEnd());
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
      cell = "";
      afterQuote = false;
    } else if (!(afterQuote && /[ \t]/.test(ch))) cell += ch;
  }
  if (quoted) throw new Error("Unterminated quoted CSV field");
  if (cell || row.length || afterQuote) {
    row.push(afterQuote ? cell : cell.replace(/\r$/, ""));
    if (row.some((value) => value.trim())) rows.push(row);
  }
  if (rows.length < 2)
    throw new Error("Catalog must have a header and at least one case");
  const headers = rows[0].map((value) => value.trim());
  if (new Set(headers).size !== headers.length)
    throw new Error("Duplicate CSV header");
  const missing = REQUIRED.filter((header) => !headers.includes(header));
  if (missing.length) throw new Error("Missing columns: " + missing.join(", "));
  return rows.slice(1).map((values, index) => {
    if (
      values.length > headers.length &&
      values.slice(headers.length).some((value) => value.trim())
    )
      throw new Error("Too many values at CSV row " + (index + 2));
    const record = Object.fromEntries(
      headers.map((header, column) => [header, values[column] ?? ""]),
    );
    record.__row = index + 2;
    return record;
  });
}

function design(value) {
  return (
    DESIGN[
      String(value || "")
        .trim()
        .toLowerCase()
    ] ||
    String(value || "")
      .trim()
      .toUpperCase()
  );
}
function parseJsonCell(row, field, errors) {
  try {
    return JSON.parse(row[field]);
  } catch (error) {
    errors.push(
      `Row ${row.__row} (${row["Test Case ID"]}): ${field} is invalid JSON (${error.message})`,
    );
    return undefined;
  }
}
function mapping(row) {
  const id = row["Test Case ID"] || "";
  if (
    row["Automation Key"] === id &&
    /^WB-INV-\d{2,}$/i.test(id) &&
    row["Automation Script / Collection"] ===
      RUNNER_REGISTRY.NODE_WHITEBOX_INVENTORY.script &&
    row["Execution Mode"] === "NODE_TEST" &&
    design(row["Test Design"]) === "WHITE_BOX"
  )
    return RUNNER_REGISTRY.NODE_WHITEBOX_INVENTORY;
  if (
    row["Automation Key"] === id &&
    /^BB-V-\d{2,}$/i.test(id) &&
    row["Automation Script / Collection"] ===
      RUNNER_REGISTRY.PLAYWRIGHT_VOUCHER_API.script &&
    row["Execution Mode"] === "PLAYWRIGHT" &&
    design(row["Test Design"]) === "BLACK_BOX"
  )
    return RUNNER_REGISTRY.PLAYWRIGHT_VOUCHER_API;
  const runner = RUNNER_REGISTRY[row["Automation Key"]];
  if (
    !runner ||
    row["Execution Mode"] !== runner.mode ||
    row["Automation Script / Collection"] !== runner.script ||
    (runner.design !== "ANY" && design(row["Test Design"]) !== runner.design)
  )
    return null;
  return runner;
}
function isAutomated(row) {
  return /^automated$/i.test(row["Automation Status"] || "");
}

function validate(rows) {
  const errors = [],
    ids = new Set();
  for (const row of rows) {
    const id = row["Test Case ID"] || "";
    const fail = (message) =>
      errors.push(`Row ${row.__row} (${id}): ${message}`);
    if (!id) {
      fail("Test Case ID is required");
      continue;
    }
    if (!/^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d{2,}$/i.test(id))
      fail("ID must end with a number, e.g. WB-INV-01");
    if (ids.has(id)) fail("Duplicate ID");
    ids.add(id);
    for (const field of ["Test Objective", "Requirement ID", "Feature"])
      if (!String(row[field] || "").trim()) fail(`${field} is required`);
    if (!Object.values(DESIGN).includes(design(row["Test Design"])))
      fail("Unsupported Test Design");
    if (
      !LEVEL.has(
        String(row["Test Level"] || "")
          .trim()
          .toUpperCase(),
      )
    )
      fail("Unsupported Test Level");
    const status = String(row["Automation Status"] || "")
      .trim()
      .toLowerCase();
    if (!STATUS.has(status)) fail("Unsupported Automation Status");
    if (!PRIORITY.has(row.Priority)) fail("Priority must be P0, P1, P2, or P3");
    if (!MODE.has(row["Execution Mode"])) fail("Unsupported Execution Mode");
    if (!/^(true|false)$/i.test(row.Active || ""))
      fail("Active must be true or false");
    const requirements = String(row["Requirement ID"] || "")
      .split(/[;,]/)
      .map((value) => value.trim())
      .filter(Boolean);
    if (
      !requirements.length ||
      requirements.some(
        (value) => !/^[A-Z][A-Z0-9]*(?:[.-][A-Z0-9]+)*$/i.test(value),
      )
    )
      fail("Requirement ID contains an invalid identifier");
    const json = {};
    for (const field of [
      "Preconditions",
      "Test Data (JSON)",
      "Steps (JSON)",
      "Expected Result (JSON)",
      "Automation Spec (JSON)",
      "Tags",
    ])
      json[field] = parseJsonCell(row, field, errors);
    if (
      !Array.isArray(json.Preconditions) ||
      json.Preconditions.some(
        (value) => typeof value !== "string" || !value.trim(),
      )
    )
      fail("Preconditions must be a JSON array of non-empty strings");
    if (
      !json["Test Data (JSON)"] ||
      typeof json["Test Data (JSON)"] !== "object" ||
      Array.isArray(json["Test Data (JSON)"])
    )
      fail("Test Data (JSON) must be an object");
    if (!Array.isArray(json["Steps (JSON)"]) || !json["Steps (JSON)"].length)
      fail("Steps (JSON) must be a non-empty array");
    else
      json["Steps (JSON)"].forEach((step, index) => {
        if (
          !step ||
          typeof step !== "object" ||
          typeof step.action !== "string" ||
          !step.action.trim() ||
          !Object.hasOwn(step, "input") ||
          typeof step.observation !== "string" ||
          !step.observation.trim()
        )
          fail(
            `Steps (JSON)[${index}] requires action, input, and observation`,
          );
      });
    if (
      !json["Expected Result (JSON)"] ||
      typeof json["Expected Result (JSON)"] !== "object" ||
      Array.isArray(json["Expected Result (JSON)"]) ||
      !Object.keys(json["Expected Result (JSON)"]).length
    )
      fail("Expected Result (JSON) must be a non-empty object");
    if (
      !json["Automation Spec (JSON)"] ||
      typeof json["Automation Spec (JSON)"] !== "object" ||
      Array.isArray(json["Automation Spec (JSON)"])
    )
      fail("Automation Spec (JSON) must be an object");
    if (!Array.isArray(json.Tags)) fail("Tags must be a JSON array");
    if (row["Execution Mode"] === "API_CATALOG")
      for (const message of validateApiSpec(json["Automation Spec (JSON)"]))
        fail(message);
    if (
      row["Execution Mode"] !== "API_CATALOG" &&
      json["Automation Spec (JSON)"] &&
      Object.keys(json["Automation Spec (JSON)"]).length
    )
      fail("Automation Spec (JSON) must be empty outside API_CATALOG mode");
    if (
      ["manual", "not automated"].includes(status) &&
      !["MANUAL", "EXTERNAL"].includes(row["Execution Mode"])
    )
      fail(
        `${row["Automation Status"]} cases must use MANUAL or EXTERNAL execution mode`,
      );
    if (isAutomated(row)) {
      const runner = mapping(row);
      if (!runner)
        fail("No trusted runner mapping for automation key/mode/design/script");
      if (!row["Automation Key"] || !row["Automation Script / Collection"])
        fail("Automated cases require an automation key and trace path");
    }
  }
  return errors;
}

function select(rows, options = {}) {
  return rows
    .filter(
      (row) =>
        options.includeInactive || !/^false|0|no$/i.test(row.Active || "true"),
    )
    .filter((row) => !options.id || row["Test Case ID"] === options.id)
    .filter(
      (row) =>
        !options.design ||
        design(row["Test Design"]) === design(options.design),
    )
    .filter(
      (row) =>
        !options.layer ||
        String(row["Test Level"]).toUpperCase() ===
          String(options.layer).toUpperCase(),
    )
    .filter((row) => !options.mode || row["Execution Mode"] === options.mode)
    .filter((row) => !options.feature || row.Feature === options.feature)
    .filter((row) => !options.priority || row.Priority === options.priority)
    .filter((row) => !options.automated || isAutomated(row));
}

module.exports = {
  HEADERS,
  RUNNER_REGISTRY,
  parseCsv,
  validate,
  select,
  mapping,
  design,
  isAutomated,
};
