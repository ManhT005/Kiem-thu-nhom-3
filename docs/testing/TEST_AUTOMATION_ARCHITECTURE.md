# Test automation architecture

## Data flow

`test-cases.csv` is the versioned test specification. `catalog-runner.cjs` validates it, filters active cases, and dispatches only to a registry entry compiled into the runner. API cases use `api-catalog-runner.cjs`, which reads declarative request/assertion JSON and sends requests only to a loopback host or an explicitly allowed HTTPS test host. Linked Node and Playwright suites require exact Test Case ID tokens in their titles.

Execution results are written under `test-results/catalog/<run-id>/`. Each run has a JSON summary, CSV execution list, JUnit report, safe runner log, and evidence index. Manual results append to `tests/catalog/manual-execution.csv`; they never update catalog definitions. `result-aggregator.cjs` combines the newest result per case and emits run and requirement reports. `verify-catalog-evidence.cjs` checks run counts, result/evidence consistency, skip/block reasons, and secret-like output.

The Excel importer is intentionally one-way: workbook specification → catalog. It merges rows by Test Case ID, preserves v2 fields when the workbook has only the legacy seven columns, rejects unknown data columns, writes a backup, then atomically replaces the CSV.

## Sheet-driven Postman collection

`generate-postman-from-sheet.cjs` reads the TC sheet and joins each case to the enriched catalog by source ID or exact objective. It writes the Postman v2.1 collection and local environment under `tests/postman/`. Only standalone `MANUAL` API cases become HTTP requests; UI, unit, linked, Playwright, multi-step, and external cases remain with their proper terminal/browser runner. The collection is loopback-only and reports generic HTTP outcome checks; data-state invariants still require the catalog runner or a separate state oracle. Missing mappings are errors, never inferred requests.

The terminal `sheet-test-runner.cjs` uses the same mapping and existing trusted catalog runners for a selected sheet ID or all mapped cases. New sheet rows need a corresponding enriched catalog entry before generation or execution.

## Trusted runner registry

| Automation Key | Runner | Code-owned target | Environment gate |
|---|---|---|---|
| `API_CATALOG` | Declarative HTTP | `tests/automation/api-catalog-runner.cjs` | `TEST_BASE_URL`; loopback or `TEST_ALLOWED_HOSTS`; `DB_NAME` ends in `_test`; never production |
| `WB-INV-*` legacy IDs | Node test | `backend/tests/inventory-movement-whitebox-personal.test.js` | No database fixture |
| `BB-V-*` legacy IDs | Playwright API test | `tests/browser/individual-blackbox-voucher.spec.cjs` | Dedicated `_test` database |
| `NODE_USER_VALIDATION` | Node test | `backend/tests/user-validator.test.js` | No database fixture |
| `NODE_ORDER_VALIDATION` | Node test | `backend/tests/order-service.test.js` | No database fixture |
| `LINKED_*` | Node integration suite | Fixed paths in `catalog-lib.cjs` | `NODE_ENV` is not production and `DB_NAME` ends in `_test` |

The `Automation Script / Collection` field is display-only. CSV values never become shell commands, SQL, JavaScript, import paths, or arbitrary URL hosts.

## API_CATALOG contract

Allowed methods are GET, POST, PUT, PATCH, DELETE and HEAD. A path must remain under `/api/`; query values are encoded separately. Request headers use a small allowlist, redirects are not followed, requests are not retried, request and response payloads are capped at 1 MB, and each request times out after ten seconds.

Placeholders are limited to `{{uuid}}`, `{{timestamp}}`, `{{data.<key>}}`, four named `{{seed.*}}` fixtures, and `{{auth.customerA}}`, `{{auth.staff}}`, or `{{auth.admin}}`. Auth tokens are read from environment variables and remain in memory. A missing credential or fixture blocks before sending. Unknown placeholders and unsafe paths fail validation.

Supported assertions include status, JSON path operators (`equals`, `notEquals`, `exists`, `notExists`, `contains`, `notContains`, `matches`, `greaterThan`, `lessThan`, `isArray`, `arrayLength`) and response header comparisons. Assertions are data only; CSV never supplies executable functions.

## Status model

Automation status is separate from execution status. A linked suite or API spec stays `Needs implementation` until a passing run is recorded and reviewed. Manual cases remain `Manual` after a manual pass. A skipped, blocked, missing-title, malformed-report, or non-zero child process cannot be reported as PASS. External-provider cases remain `BLOCKED_EXTERNAL` until verified against the provider sandbox.

## Database boundary

Database-backed suites require an explicit database name ending in `_test`. `db:reset` is not called by any test script. `db:seed:phase2` is a destructive upsert fixture: it deletes orders for users 92001/92002, replaces inventory movements for products 93001–93005, and overwrites fixed users/products/stock IDs. Run it only on the isolated test DB after reviewing current fixtures. Do not include it in an implicit catalog run.
