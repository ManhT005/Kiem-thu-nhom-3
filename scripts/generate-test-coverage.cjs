#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { parseCsv, mapping, isAutomated } = require("../tests/automation/catalog-lib.cjs");
const { GAP_CASES } = require("./migrate-test-catalog-v2.cjs");

const ROOT = path.resolve(__dirname, "..");
const DOCS = path.join(ROOT, "docs/testing");
const CATALOG = path.join(ROOT, "tests/catalog/test-cases.csv");
const GAP_PATHS = {
  "PROD-19": "backend/routes/product.routes.js",
  "PROD-20": "backend/routes/product.routes.js",
  "PROD-21": "backend/tests/integration/inventory-integrity.test.js",
  "PROD-22": "backend/tests/integration/inventory-integrity.test.js",
  "PROD-23": "backend/controllers/product.controller.js; backend/services/product-write.service.js",
  "PROD-24": "backend/controllers/product.controller.js; backend/models/Product.js",
  "USER-13": "backend/validators/user.validator.js; backend/tests/user-validator.test.js",
  "USER-14": "backend/controllers/user.controller.js; backend/models/users.js; backend/tests/integration/user-voucher-integrity.test.js",
  "ORDER-26": "backend/services/order.service.js; backend/tests/integration/payment-integrity.test.js",
  "ORDER-27": "backend/services/order.service.js; backend/tests/integration/payment-integrity.test.js",
  "ORDER-28": "backend/services/order.service.js; backend/tests/order-service.test.js",
  "INV-13": "backend/controllers/kho.controller.js; backend/tests/integration/commerce-reporting-journeys.test.js",
  "PAY-11": "backend/repositories/payment-reconciliation.repository.js; backend/tests/integration/dashboard-reporting.test.js",
  "PAY-12": "backend/repositories/payment-reconciliation.repository.js; backend/tests/integration/dashboard-reporting.test.js",
  "PAY-13": "backend/repositories/payment-reconciliation.repository.js; backend/tests/integration/dashboard-reporting.test.js",
  "PAY-14": "backend/services/payment-reconciliation.service.js; backend/tests/integration/dashboard-reporting.test.js",
  "E2E-22": "backend/tests/page-routes.test.js",
  "E2E-23": "backend/tests/page-routes.test.js",
  "E2E-24": "frontend product templates (new dedicated stored-XSS test required)",
  "E2E-25": "frontend order templates (new dedicated stored-XSS test required)",
  "E2E-26": "frontend user audit template (new dedicated stored-XSS test required)",
};

function cell(value) { return String(value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " "); }
function endpoint(row) {
  try { return JSON.parse(row["Test Data (JSON)"]).endpoint || null; } catch { return null; }
}
function normalizePath(value) {
  return String(value || "").split("?")[0].split("/").map((part) => /^\{[^}]+\}$/.test(part) || /^:[^/]+$/.test(part) || /^\{\{[^}]+\}\}$/.test(part) ? ":param" : part).join("/").replace(/\/$/, "") || "/";
}
function coverageStatus(row) {
  if (isAutomated(row)) return "Automated mapping; rerun evidence for release";
  if (mapping(row)) return "Mapped suite; execution required before Automated";
  if (row["Execution Mode"] === "EXTERNAL") return "External; BLOCKED_EXTERNAL until sandbox evidence";
  if (row["Execution Mode"] === "MANUAL") return "Manual specification; manual run pending";
  return "Missing test code or allowlist mapping";
}
function gapRegister(rows) {
  const byId = new Map(rows.map((row) => [row["Test Case ID"], row]));
  const automatedGaps = GAP_CASES.map(([id]) => id).filter((id) => isAutomated(byId.get(id)));
  const mappedPendingGaps = GAP_CASES.map(([id]) => id).filter((id) => mapping(byId.get(id)) && !isAutomated(byId.get(id)));
  const body = GAP_CASES.map(([id, objective, , requirement, , key, script, , oracle]) => {
    const row = byId.get(id), hasMapping = row && mapping(row);
    const status = isAutomated(row) ? "Automated; passing runner evidence recorded" : hasMapping ? "Mapped assertion; execution evidence required before Automated" : "Needs new automated test or manual execution evidence";
    return `| ${id} | ${cell(requirement)} | ${cell(objective)} | ${cell(GAP_PATHS[id])} | ${cell(script || "none")} | ${cell(status)} | ${cell(oracle)} |`;
  }).join("\n");
  return `# Coverage gap register\n\n## Baseline\n\n- Branch: \`feature/unified-test-case-automation\`; baseline commit recorded before implementation was \`0da9da8\`.\n- Catalog expanded from 200 to 221 unique cases; the original 200 IDs and seven original columns were retained.\n- The repo does not contain a standalone SRS file. Traceability uses the accepted contract docs in [Phase 6 scope baseline](../phase%206/PHASE_6_SCOPE_AND_CONTRACT_BASELINE.md), [Phase 6 RTM](../phase%206/PHASE_6_REQUIREMENT_TRACEABILITY_MATRIX.md), and feature test plans. Requirement IDs marked \`FR-*\` below are the identifiers supplied by the implementation plan; P5/P6 IDs link to the RTM.\n- At baseline, 49 cases were marked Automated and allowlisted; 151 were manual. Automated status remains evidence-based and must not be inferred from a source implementation alone.\n\n## Gap status\n\n| Case ID | Requirement | Scenario | Source and test evidence | Allowlisted suite | Status | Expected oracle / remaining action |\n|---|---|---|---|---|---|---|\n${body}\n\n## Baseline suite inventory\n\n| Suite | Scope verified on this branch | Catalog mapping | Status\n|---|---|---|---|\n| \`backend/tests/inventory-movement-whitebox-personal.test.js\` | 23 domain assertions for inventory movement rules | \`WB-INV-01..23\` | Existing allowlisted node:test suite |\n| \`tests/browser/individual-blackbox-voucher.spec.cjs\` | 26 API/voucher scenarios run with Playwright | \`BB-V-01..26\` | Existing allowlisted Playwright suite |\n| \`backend/tests/integration/*.test.js\` | Order, payment, inventory, user/voucher, dashboard and migration invariants | Linked-suite gaps tagged with IDs where an assertion exists | Requires explicit *_test database and evidence run |\n| \`tests/postman/*.postman_collection.json\` | Managed API regression requests | Suite-level evidence only; no per-request catalog ID mapping yet | Do not label individual catalog rows Automated from collection presence |\n\n## Unresolved contract or implementation work\n\n- PROD-19/20 still need isolated HTTP upload tests for extension/MIME mismatch and exact 5 MB boundaries; Multer currently writes accepted uploads under the frontend asset directory, so cleanup must be limited to the test-created file.\n- PROD-23/24 need separate database-backed delete tests that prove both InventoryMovement history and order-item references are retained.\n- E2E-24/25/26 need distinct harmless stored-XSS browser tests for product names, order notes, and account-lock reasons; the existing generic XSS journey is not enough to prove these contexts.\n- USER-14 requires a database-backed run to verify the ownership guard; the current default-address model reset could previously mutate the authenticated user's defaults before checking requested address ownership, so the guard was fixed and the regression is tagged.\n- USER-11 is mapped to the implemented default-address endpoint. The repository has no address-edit endpoint; confirm with the requirement owner whether changing the default address is the intended acceptance behavior before treating this case as complete.\n- PAY-11..14, ORDER-26..28, INV-13, PROD-21/22, and E2E-22/23 are linked to existing or newly tagged assertions. They remain \`Needs implementation\` until the suite actually passes in the controlled environment.\n- A human review of case-specific requirements, roles, fixtures, HTTP response contracts, and expected values remains required before treating the generated manual specifications as approved acceptance criteria.\n`;
}

async function endpointMatrix(rows) {
  const hadJwtSecret = Object.hasOwn(process.env, "JWT_SECRET");
  const previousJwtSecret = process.env.JWT_SECRET;
  if (!process.env.JWT_SECRET) process.env.JWT_SECRET = "catalog-inventory-only-secret";
  let endpointInventory;
  try { ({ endpointInventory } = await import(pathToFileURL(path.join(ROOT, "backend/scripts/api-endpoint-inventory.js")))); }
  finally { if (hadJwtSecret) process.env.JWT_SECRET = previousJwtSecret; else delete process.env.JWT_SECRET; }
  const endpoints = endpointInventory();
  const suiteConfig = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/postman/suites.json"), "utf8"));
  const managedRequests = [];
  for (const suite of suiteConfig) {
    const collection = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/postman", suite.collection), "utf8"));
    const visit = (items) => {
      for (const item of items || []) {
        if (item.item) { visit(item.item); continue; }
        if (!item.request) continue;
        const raw = typeof item.request.url === "string" ? item.request.url : item.request.url?.raw || "";
        const marker = raw.indexOf("/api/");
        if (marker < 0) continue;
        const requestPath = raw.slice(marker).split("?")[0].replace(/\{\{[^}]+\}\}/g, ":param");
        managedRequests.push({ method: String(item.request.method || "GET").toUpperCase(), path: requestPath, name: `${suite.name}: ${item.name}` });
      }
    };
    visit(collection.item);
  }
  const entries = endpoints.map((endpointItem) => {
    const matches = rows.filter((row) => {
      const target = endpoint(row);
      return target && target.path.startsWith("/api/") && target.method.toUpperCase() === endpointItem.method && normalizePath(target.path) === normalizePath(endpointItem.path);
    });
    const caseIds = matches.map((row) => `${row["Test Case ID"]} (${coverageStatus(row)})`).join(", ") || "No catalog case maps to this endpoint";
    const managed = managedRequests.filter((request) => request.method === endpointItem.method && normalizePath(request.path) === normalizePath(endpointItem.path));
    const managedNames = managed.map((request) => request.name).join(", ") || "—";
    const evidence = matches.map((row) => mapping(row)?.script).filter(Boolean).filter((value, index, all) => all.indexOf(value) === index).join(", ") || "—";
    const status = matches.length ? "Catalog scenario mapped" : managed.length ? "Managed suite request exists; catalog trace gap" : "Missing scenario";
    return `| ${cell(endpointItem.method)} | \`${cell(endpointItem.path)}\` | ${cell(caseIds)} | ${cell(managedNames)} | ${cell(evidence)} | ${status} |`;
  });
  const apiCases = rows.filter((row) => { const target = endpoint(row); return target?.path?.startsWith("/api/"); });
  const apiCovered = new Set(rows.filter((row) => endpoint(row)?.path?.startsWith("/api/")).map((row) => `${endpoint(row).method.toUpperCase()} ${normalizePath(endpoint(row).path)}`));
  const managedCovered = new Set(managedRequests.map((request) => `${request.method} ${normalizePath(request.path)}`));
  return `# Endpoint test matrix\n\nGenerated from the mounted Express router inventory, the current Postman suites, and the v2 catalog. Endpoint presence is only scenario presence; it does not replace branch/decision coverage. Collection requests are listed as managed-suite evidence and do not automatically mark a catalog case Automated.\n\n- Mounted API operations: ${endpoints.length}\n- Catalog API scenarios: ${apiCases.length}\n- Catalog-mapped operations: ${endpoints.filter((item) => apiCovered.has(`${item.method} ${normalizePath(item.path)}`)).length}/${endpoints.length}\n- Managed Postman request coverage: ${endpoints.filter((item) => managedCovered.has(`${item.method} ${normalizePath(item.path)}`)).length}/${endpoints.length}\n\n| Method | Endpoint | Catalog cases and status | Managed suite requests | Coded test evidence | Coverage |\n|---|---|---|---|---|---|\n${entries.join("\n")}\n\n## Per-case traceability\n\n| Requirement ID | Endpoint/module | Branch or rule (from objective) | Test Case ID | Test file | Level | Coverage status | Evidence rule |\n|---|---|---|---|---|---|---|---|\n${rows.map((row) => {
    const target = endpoint(row), file = mapping(row)?.script || (row["Execution Mode"] === "MANUAL" ? "Manual specification" : "—");
    return `| ${cell(row["Requirement ID"])} | ${target ? `${target.method} ${target.path}` : cell(row.Feature)} | ${cell(row["Test Objective"])} | ${cell(row["Test Case ID"])} | \`${cell(file)}\` | ${cell(row["Test Level"])} | ${cell(coverageStatus(row))} | ${isAutomated(row) ? "Runner + passing execution record" : row["Execution Mode"] === "MANUAL" ? "Manual run log and evidence" : "Exact test ID match and passing child exit"} |`;
  }).join("\n")}\n`;
}

async function main() {
  const rows = parseCsv(fs.readFileSync(CATALOG, "utf8"));
  fs.mkdirSync(DOCS, { recursive: true });
  const byId = new Map(rows.map((row) => [row["Test Case ID"], row]));
  const automatedGaps = GAP_CASES.map(([id]) => id).filter((id) => isAutomated(byId.get(id)));
  const mappedPendingGaps = GAP_CASES.map(([id]) => id).filter((id) => mapping(byId.get(id)) && !isAutomated(byId.get(id)));
  const register = gapRegister(rows)
    .replace("Catalog expanded from 200 to 221 unique cases;", `Catalog expanded from 200 to ${rows.length} unique cases, including 21 planned gaps and the OPS-01 health smoke case;`)
    .replace("- PAY-11..14, ORDER-26..28, INV-13, PROD-21/22, and E2E-22/23 are linked to existing or newly tagged assertions. They remain `Needs implementation` until the suite actually passes in the controlled environment.",
      `- Gap cases promoted to \`Automated\` after an exact allowlisted test pass: ${automatedGaps.join(", ") || "none"}.\n- Mapped gap cases still awaiting a passing execution: ${mappedPendingGaps.join(", ") || "none"}. Re-run the suite in the release environment and keep that run's report as release evidence.`);
  fs.writeFileSync(path.join(DOCS, "COVERAGE_GAP_REGISTER.md"), register, "utf8");
  fs.writeFileSync(path.join(DOCS, "ENDPOINT_TEST_MATRIX.md"), await endpointMatrix(rows), "utf8");
  console.log(`Wrote coverage docs for ${rows.length} cases`);
}

if (require.main === module) main().catch((error) => { console.error(error.stack || error.message); process.exitCode = 1; });
module.exports = { gapRegister, endpointMatrix, normalizePath, coverageStatus };
