# Test execution runbook (Windows CMD)

All commands below run from the repository root in `cmd.exe`. The project must have Node dependencies installed (`npm ci`). Keep credentials in the ignored `backend/.env`; never paste them into commands, logs, or reports.

## Catalog and code checks

```cmd
npm run check
npm run test:catalog:unit
npm run test:catalog:validate
npm run test:unit
npm run test:routes
```

Run all currently Automated catalog cases:

```cmd
npm run test:catalog -- --automated
```

Run one mapped or manual case by exact ID, or filter the catalog:

```cmd
npm run test:catalog -- --id WB-INV-01
npm run test:catalog -- --feature ORDER --priority P1
npm run test:catalog -- --all
```

`--all` includes manual-pending and not-automated results in its report and exits non-zero while any required case remains unresolved. `--include-inactive` is required to run inactive cases.

## Local API_CATALOG smoke

Start one CMD window with the isolated test database and app environment:

```cmd
set "NODE_ENV=test"
set "DB_NAME=clothes_shop_test"
npm run dev
```

In a second CMD window, keep the same test DB name, point at the local API, then run the health smoke:

```cmd
set "NODE_ENV=test"
set "DB_NAME=clothes_shop_test"
set "TEST_BASE_URL=http://127.0.0.1:3000"
npm run test:catalog -- --id OPS-01
```

For a live API spec, missing named fixture IDs or auth contexts return BLOCKED; they are not replaced with fake PASS results. Set only the documented `TEST_FIXTURE_*_ID` and `TEST_AUTH_*_TOKEN` values when matching records/tokens already exist in the isolated test environment.

## TC sheet → Postman and terminal

The TC sheet is the case list; `tests/catalog/test-cases.csv` supplies the method, API path, role, request body, fixtures, and execution mode. The generator matches by `Mã TC trong source` when present, otherwise by an exact test objective. It fails on an unmapped case instead of inventing a request.

Generate or check the Postman artifacts:

```cmd
npm run test:sheet:generate
npm run test:sheet:check
```

Import these files into Postman:

- `tests/postman/Sheet-Driven.postman_collection.json`
- `tests/postman/Sheet-Driven.postman_environment.json`

The collection contains 123 standalone API cases. The remaining cases are assigned to a terminal/browser runner or stay `BLOCKED_EXTERNAL`; they are not sent as invented HTTP requests. Enter the test server URL and the needed `userToken`, `staffToken`, or `adminToken` in the imported local environment. The collection blocks non-loopback hosts; also start the backend with `NODE_ENV=test` and a database ending in `_test`. Request bodies may reference fixture variables, which must be set to disposable records in that test database. Postman checks the broad HTTP outcome and JSON contract; check persisted-state invariants and multi-step journeys using the expected result and the terminal catalog runner.

Run mapped catalog automation and inspect results in the terminal:

```cmd
npm run test:sheet -- --id TC001
npm run test:sheet -- --all
```

The terminal shows each TC's objective, expected result, execution design, and status before moving to the next TC. To walk through manual cases one at a time, execute each case in Postman/the browser when prompted, then record the observed result:

```cmd
npm run test:sheet:interactive -- --all
```

Interactive results append to `tests/catalog/manual-execution.csv`; `q` stops the walkthrough and preserves results already entered. The terminal report links each sheet ID to its catalog ID and reports manual, blocked, and external cases explicitly. UI, unit, linked-suite, multi-step, and external cases are not converted into fake single-request Postman tests. See [TC_SHEET_POSTMAN_TERMINAL_GUIDE.md](./TC_SHEET_POSTMAN_TERMINAL_GUIDE.md) for the detailed walkthrough.

When adding a case, add its objective and expected result to the sheet, then add a matching enriched case to `tests/catalog/test-cases.csv` with request/fixture details and an approved execution mode. Run `test:sheet:generate` to pick up the new case. Two-column sheets are supported when the objective exactly matches one catalog case.

## Database-backed suites

First verify the selected database and migrations. Do not run a reset command.

```cmd
set "NODE_ENV=test"
set "DB_NAME=clothes_shop_test"
npm run db:migrate:status
```

Then run integration, managed API, and browser suites:

```cmd
set "ORDER_CONCURRENCY_TEST=1"
npm run test:integration
npm run test:api:managed
npm run test:browser
npm run test:catalog -- --mode LINKED_SUITE
```

The Phase 2 fixture seed is not automatic. It overwrites fixed IDs and data. First run the read-only audit; seed only when it prints `"safeToSeed": true` and the fixed IDs contain disposable QA data:

```cmd
npm run db:seed:phase2:audit
npm run db:seed:phase2
```

`npm run test:all` runs the audit before it can seed. If the audit returns nonzero, it stops before changing fixture data. It never runs `db:reset`.

## Manual results, reports, and evidence

```cmd
npm run test:manual:validate
npm run test:report
npm run test:catalog:evidence
```

Append one manual result per execution. Example:

```cmd
node tests/manual/manual-execution.cjs --append --id PROD-19 --tester "QA-01" --environment "local-clothes_shop_test" --status BLOCKED --actual "No upload assertion was made" --notes "Confirm the Multer error response contract before retest"
```

Run artifacts are written under `test-results/catalog/<run-id>/`; reports are written under `test-results/reports/`. These paths are ignored by Git. Do not commit screenshots, response bodies, tokens, customer data, or secrets.

## Excel specification import

Preview an import before writing. The importer preserves extended catalog columns if the workbook has only seven legacy fields.

```cmd
python scripts/sync-test-catalog.py path\to\test-tracker.xlsx --dry-run
python scripts/sync-test-catalog.py path\to\test-tracker.xlsx
```

Every write creates a backup under `test-results/catalog/backups/` and uses atomic replacement. Duplicate IDs, unknown columns, missing headers, and empty sheets fail without replacing the catalog.
