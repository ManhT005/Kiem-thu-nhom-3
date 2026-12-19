# Test Case Catalog

`test-cases.csv` is the version-controlled, Excel-compatible specification for the 222 test cases. The original 200 IDs and first seven columns are retained. The appended v2 fields hold requirement links, feature/priority, preconditions, synthetic test data, steps, expected results, execution mode, safe automation specs, active state, and tags.

## Run from Windows CMD

Run these commands from the repository root:

```cmd
npm run test:catalog:validate
npm run test:catalog -- --id WB-INV-01
npm run test:catalog -- --id BB-V-12
npm run test:catalog -- --design WHITE_BOX
npm run test:catalog -- --layer API
npm run test:catalog -- --feature ORDER --priority P1
npm run test:catalog -- --automated
```

`--all` includes manual-pending and unmapped cases in the report. Inactive cases require `--include-inactive`. Database-backed suites require `NODE_ENV=test` and a `DB_NAME` ending in `_test`; the runner refuses unsafe database targets. `db:reset` is never called by a catalog command.

## Catalog maintenance

Edit the CSV as UTF-8, preserve all 18 headers, and keep IDs unique. `Automation Status` describes implementation maturity; execution outcomes are stored separately. Only use `Automated` when the exact ID is present in an allowlisted test suite and that suite has passing evidence. Keep externally dependent cases in `EXTERNAL` until sandbox evidence exists.

The Excel importer is a one-way specification import. Preview and then apply from CMD:

```cmd
python scripts/sync-test-catalog.py path\to\test-tracker.xlsx --dry-run
python scripts/sync-test-catalog.py path\to\test-tracker.xlsx
```

Legacy seven-column workbooks preserve the v2-only fields already in the catalog. New rows require all v2 fields. Each write creates a backup under `test-results/catalog/backups/` and replaces the catalog atomically.

## Manual execution and reports

Manual results append to `tests/catalog/manual-execution.csv`; they never modify a case definition. Validate the log and generate reports with:

```cmd
npm run test:manual:validate
npm run test:report
npm run test:catalog:evidence
npm run test:catalog:coverage
```

Catalog run artifacts live in `test-results/catalog/<run-id>/`. Reports and evidence must not contain tokens, passwords, customer data, or unredacted request/response bodies.

## Runner safety

- The `Automation Script / Collection` field is display metadata; it is never executed as a command or loaded as a module.
- Runner types, suite paths, HTTP methods, placeholders, and assertion operators are allowlisted in code.
- `API_CATALOG` accepts only loopback hosts or explicitly approved HTTPS test hosts, restricts requests to `/api/`, checks `_test` database naming, caps request/response size and timeout, and does not follow redirects or retry requests.
- Missing test IDs, malformed reports, failed child processes, skipped tests, or blocked dependencies cannot become `PASS`.
- Automated and manual evidence remains separate from the test specification, with explicit outcomes for `PASS`, `FAIL`, `SKIPPED`, `BLOCKED`, `NOT_AUTOMATED`, `MANUAL_PENDING`, and `BLOCKED_EXTERNAL`.

See [the Windows CMD runbook](../../docs/testing/TEST_EXECUTION_RUNBOOK.md), [runner architecture](../../docs/testing/TEST_AUTOMATION_ARCHITECTURE.md), and [coverage gap register](../../docs/testing/COVERAGE_GAP_REGISTER.md) for environment setup, current limitations, and test ownership.
