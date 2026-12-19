"use strict";

const fs = require("node:fs");
const { parseCsv } = require("./catalog-lib.cjs");
const { parseCsvRows } = require("../manual/manual-execution.cjs");

const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);
const OUTCOMES = new Set(["accept-or-return-data", "safe-or-read-only", "reject-or-deny"]);
const API_MODE = "MANUAL";

function normalizeHeader(value) {
  return String(value || "").normalize("NFC").trim().toLocaleLowerCase();
}

function readSheet(source) {
  const rows = parseCsvRows(String(source).replace(/^\uFEFF/, ""));
  if (rows.length < 2) throw new Error("Test sheet must contain a header and at least one test case");

  const headers = rows[0].map((value) => value.normalize("NFC").trim());
  if (new Set(headers.map(normalizeHeader)).size !== headers.length) throw new Error("Test sheet contains duplicate headers");

  const findHeader = (aliases, required = true) => {
    const aliasesNormalized = aliases.map(normalizeHeader);
    const index = headers.findIndex((header) => aliasesNormalized.includes(normalizeHeader(header)));
    if (index < 0 && required) throw new Error(`Test sheet is missing a required column: ${aliases[0]}`);
    return index;
  };
  const idIndex = findHeader(["Test Case ID", "Mã TC", "Case ID"], false);
  const sourceIdIndex = findHeader(["Catalog Test Case ID", "Mã TC trong source", "Automation Key"], false);
  const objectiveIndex = findHeader(["Test Objective", "Nội dung kiểm thử", "Trường hợp kiểm thử"]);
  const expectedIndex = findHeader(["Expected Result", "Kết quả mong đợi"]);
  const groupIndex = findHeader(["Feature", "Nhóm chức năng"], false);

  return rows.slice(1).map((values, index) => {
    const rowNumber = index + 2;
    if (values.length > headers.length && values.slice(headers.length).some((value) => value.trim())) {
      throw new Error(`Test sheet row ${rowNumber} contains more fields than its header`);
    }
    const objective = String(values[objectiveIndex] || "").trim();
    const expected = String(values[expectedIndex] || "").trim();
    if (!objective) throw new Error(`Test sheet row ${rowNumber} has an empty test objective`);
    if (!expected) throw new Error(`Test sheet row ${rowNumber} has an empty expected result`);
    return {
      rowNumber,
      sheetId: idIndex < 0 ? "" : String(values[idIndex] || "").trim(),
      catalogId: sourceIdIndex < 0 ? "" : String(values[sourceIdIndex] || "").trim(),
      objective,
      expected,
      group: groupIndex < 0 ? "" : String(values[groupIndex] || "").trim(),
    };
  });
}

function parseCatalog(source) {
  return parseCsv(source);
}

function mapCases(sheetCases, catalogRows) {
  const byId = new Map(catalogRows.map((row) => [row["Test Case ID"], row]));
  const byObjective = new Map();
  for (const row of catalogRows) {
    const key = normalizeHeader(row["Test Objective"]);
    byObjective.set(key, [...(byObjective.get(key) || []), row]);
  }

  const mapped = [];
  const errors = [];
  const seenSheetIds = new Set();
  for (const item of sheetCases) {
    if (item.sheetId && seenSheetIds.has(item.sheetId)) {
      errors.push(`Row ${item.rowNumber}: duplicate test case ID ${item.sheetId}`);
      continue;
    }
    if (item.sheetId) seenSheetIds.add(item.sheetId);

    let catalogRow = item.catalogId ? byId.get(item.catalogId) : undefined;
    if (!catalogRow) {
      const candidates = byObjective.get(normalizeHeader(item.objective)) || [];
      if (candidates.length === 1) catalogRow = candidates[0];
      else if (candidates.length > 1) {
        errors.push(`Row ${item.rowNumber}: objective matches multiple catalog cases; add a catalog ID column`);
        continue;
      }
    }
    if (!catalogRow) {
      errors.push(`Row ${item.rowNumber} (${item.sheetId || item.objective}): no enriched catalog case found; add method/path/request data to tests/catalog/test-cases.csv`);
      continue;
    }
    mapped.push({ ...item, catalogRow, caseId: item.sheetId || catalogRow["Test Case ID"] });
  }
  if (errors.length) throw new Error(errors.join("\n"));
  return mapped;
}

function jsonCell(row, field, caseId) {
  try {
    return JSON.parse(row[field] || "{}");
  } catch (error) {
    throw new Error(`${caseId}: invalid ${field} JSON (${error.message})`);
  }
}

function normalizeOutcome(expected, catalogRow) {
  const expectedResult = jsonCell(catalogRow, "Expected Result (JSON)", catalogRow["Test Case ID"]);
  const outcome = String(expectedResult.outcome || "").trim();
  if (OUTCOMES.has(outcome)) return outcome;
  if (outcome.toUpperCase() === "BLOCKED_EXTERNAL") return "BLOCKED_EXTERNAL";
  if (outcome === "complete-journey") return "complete-journey";
  const text = `${expected} ${expectedResult.oracle || ""}`.toLocaleLowerCase();
  if (/\b(blocked_external|external)\b/.test(text)) return "BLOCKED_EXTERNAL";
  return "unspecified";
}

function toPostmanValue(value) {
  if (typeof value === "string") {
    return value
      .replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, "{{$1}}")
      .replace(/<(?:fixture|created|existing|seed)-([A-Za-z0-9-]+)>/gi, (_match, name) => `{{${name.replace(/-([a-z0-9])/g, (_part, letter) => letter.toUpperCase())}}}`);
  }
  if (Array.isArray(value)) return value.map(toPostmanValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, toPostmanValue(child)]));
  return value;
}

function authVariable(role) {
  const normalized = String(role || "guest").toLowerCase();
  if (normalized === "customerb") return "userBToken";
  if (["customer", "user", "customera"].includes(normalized)) return "userToken";
  if (normalized === "staff") return "staffToken";
  if (normalized === "admin") return "adminToken";
  return "";
}

function collectVariables(value, variables) {
  if (typeof value === "string") {
    for (const match of value.matchAll(/\{\{([A-Za-z][A-Za-z0-9_]*)\}\}/g)) variables.add(match[1]);
  } else if (Array.isArray(value)) value.forEach((child) => collectVariables(child, variables));
  else if (value && typeof value === "object") Object.values(value).forEach((child) => collectVariables(child, variables));
}

function encodeQueryValue(value) {
  const text = String(value);
  const tokenPattern = /\{\{[A-Za-z][A-Za-z0-9_]*\}\}/g;
  let encoded = "", offset = 0;
  for (const match of text.matchAll(tokenPattern)) {
    encoded += encodeURIComponent(text.slice(offset, match.index)) + match[0];
    offset = match.index + match[0].length;
  }
  return encoded + encodeURIComponent(text.slice(offset));
}

function postmanTests(caseId, outcome) {
  const lines = [
    `const status = pm.response.code;`,
    `let body;`,
    `try { body = pm.response.json(); } catch (_error) { body = undefined; }`,
    `pm.test(${JSON.stringify(`${caseId}: JSON API response`)}, () => pm.expect(body).to.be.an("object"));`,
  ];
  if (outcome === "accept-or-return-data" || outcome === "safe-or-read-only") {
    lines.push(`pm.test(${JSON.stringify(`${caseId}: expected successful response`)}, () => pm.expect(status).to.be.within(200, 299));`);
    lines.push(`if (body && Object.prototype.hasOwnProperty.call(body, "success")) pm.test(${JSON.stringify(`${caseId}: success contract`)}, () => pm.expect(body.success).to.eql(true));`);
  } else if (outcome === "reject-or-deny") {
    lines.push(`pm.test(${JSON.stringify(`${caseId}: expected rejection`)}, () => pm.expect(status >= 400 && status < 500 || (status >= 200 && status < 300 && body && (body.success === false || body.accepted === false))).to.eql(true));`);
    lines.push(`if (body && Object.prototype.hasOwnProperty.call(body, "success")) pm.test(${JSON.stringify(`${caseId}: rejected contract`)}, () => pm.expect(body.success).to.eql(false));`);
  } else {
    lines.push(`pm.test(${JSON.stringify(`${caseId}: no server error`)}, () => pm.expect(status).to.be.below(500));`);
  }
  return lines;
}

function requestFor(item, variables) {
  const row = item.catalogRow;
  const data = jsonCell(row, "Test Data (JSON)", row["Test Case ID"]);
  const spec = jsonCell(row, "Automation Spec (JSON)", row["Test Case ID"]);
  const endpoint = data.endpoint || spec.request || {};
  const method = String(endpoint.method || "").toUpperCase();
  const path = String(endpoint.path || "");
  if (!HTTP_METHODS.has(method)) return { skip: `Non-HTTP execution mode: ${method || row["Execution Mode"]}` };
  if (!path.startsWith("/api/") || path.startsWith("//") || /[?#\\]/.test(path) || path.split("/").some((part) => part === "." || part === "..")) {
    return { skip: "Not an API route; run through the catalog runner or UI test layer" };
  }
  if (row["Execution Mode"] === "EXTERNAL") return { skip: "External provider case remains BLOCKED_EXTERNAL and is not sent" };
  const nodeTestApiCase = row["Execution Mode"] === "NODE_TEST" && row["Automation Key"] === "SHEET_NODE_TESTS";
  if (row["Execution Mode"] !== API_MODE && !nodeTestApiCase) return { skip: `Run through ${row["Execution Mode"] || "the catalog runner"} instead of a single Postman request` };

  const outcome = normalizeOutcome(item.expected, row);
  if (outcome === "BLOCKED_EXTERNAL" || outcome === "complete-journey") return { skip: `Not a standalone API case (${outcome})` };

  const resolvedPath = toPostmanValue(path);
  collectVariables(resolvedPath, variables);
  const query = toPostmanValue(data.requestQuery || endpoint.query || {});
  collectVariables(query, variables);
  const queryText = Object.entries(query).flatMap(([key, value]) => (Array.isArray(value) ? value : [value]).map((part) => `${encodeURIComponent(key)}=${encodeQueryValue(part)}`)).join("&");
  const headers = Object.entries(toPostmanValue(data.requestHeaders || endpoint.headers || {})).map(([key, value]) => ({ key, value: String(value) }));
  if (!headers.some((header) => header.key.toLowerCase() === "content-type") && ["POST", "PUT", "PATCH"].includes(method)) {
    headers.push({ key: "Content-Type", value: "application/json" });
  }
  const tokenVariable = authVariable(data.role || endpoint.auth);
  if (tokenVariable) headers.push({ key: "Authorization", value: `Bearer {{${tokenVariable}}}` });

  const request = {
    method,
    header: headers,
    url: `{{baseUrl}}${resolvedPath}${queryText ? `?${queryText}` : ""}`,
  };
  const requestBody = toPostmanValue(data.requestBody || endpoint.body);
  if (requestBody !== undefined && ["POST", "PUT", "PATCH"].includes(method)) {
    collectVariables(requestBody, variables);
    request.body = { mode: "raw", raw: JSON.stringify(requestBody, null, 2), options: { raw: { language: "json" } } };
  }
  return { request, outcome };
}

function buildCollection(sheetCases, catalogRows) {
  const mapped = mapCases(sheetCases, catalogRows);
  const variables = new Set(["baseUrl", "userToken", "staffToken", "adminToken"]);
  const folders = new Map();
  const included = [];
  const excluded = [];

  for (const item of mapped) {
    const generated = requestFor(item, variables);
    if (!generated.request) {
      excluded.push({ caseId: item.caseId, catalogId: item.catalogRow["Test Case ID"], reason: generated.skip });
      continue;
    }
    const data = jsonCell(item.catalogRow, "Test Data (JSON)", item.catalogRow["Test Case ID"]);
    const category = item.group || item.catalogRow.Feature || "Other";
    if (!folders.has(category)) folders.set(category, []);
    const caseId = item.caseId;
    const description = [
      `Source case: ${caseId}`,
      `Catalog case: ${item.catalogRow["Test Case ID"]}`,
      `Test objective: ${item.objective}`,
      `Expected result: ${item.expected}`,
      `Role: ${data.role || "guest"}`,
      `Fixture instructions: ${data.fixturePolicy || "Use disposable fixtures in an isolated test database."}`,
      "The Postman assertions verify the generic HTTP outcome only. Also verify the stated data/state invariants manually or through the catalog runner.",
    ].join("\n\n");
    folders.get(category).push({
      name: `${caseId} - ${item.objective}`,
      request: generated.request,
      event: [{ listen: "test", script: { type: "text/javascript", exec: postmanTests(caseId, generated.outcome) } }],
      description,
    });
    included.push(item);
  }

  const collection = {
    info: {
      name: "Sheet-driven API tests",
      description: "Generated from the test sheet and enriched by tests/catalog/test-cases.csv. Use only a local test instance and disposable fixtures. Non-API and multi-step cases run through the terminal catalog runner.",
      schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    event: [{
      listen: "prerequest",
      script: {
        type: "text/javascript",
        exec: [
          'const baseUrl = pm.environment.get("baseUrl") || "";',
          'if (!/^http:\\/\\/(?:localhost|127\\.0\\.0\\.1|\\[::1\\])(?::\\d+)?$/i.test(baseUrl)) {',
          '  throw new Error("Safety check: baseUrl must point to a local test server (localhost/127.0.0.1).");',
          "}",
        ],
      },
    }],
    item: [...folders.entries()].map(([name, items]) => ({ name, item: items })),
    variable: [],
  };
  const environment = {
    id: "sheet-driven-local",
    name: "Sheet-Driven Local Test",
    values: [...variables].sort().map((key) => ({
      key,
      value: key === "baseUrl" ? "http://localhost:3000" : "",
      enabled: true,
      type: "default",
    })),
    _postman_variable_scope: "environment",
  };
  return { collection, environment, included, excluded };
}

function buildFromFiles(sheetFile, catalogFile) {
  const sheetCases = readSheet(fs.readFileSync(sheetFile, "utf8"));
  const catalogRows = parseCatalog(fs.readFileSync(catalogFile, "utf8"));
  return buildCollection(sheetCases, catalogRows);
}

module.exports = {
  readSheet,
  parseCatalog,
  mapCases,
  normalizeOutcome,
  toPostmanValue,
  authVariable,
  encodeQueryValue,
  requestFor,
  buildCollection,
  buildFromFiles,
};
