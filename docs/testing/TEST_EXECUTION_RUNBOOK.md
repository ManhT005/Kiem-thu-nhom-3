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
