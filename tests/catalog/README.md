# Test Case Catalog

`test-cases.csv` is the version-controlled, Excel-compatible execution catalog. It starts with the 49 existing individual cases: 23 White-box Inventory (`WB-INV-01..23`) and 26 Black-box Voucher (`BB-V-01..26`). Their JavaScript suites remain the source of executable assertions; the catalog provides traceability and selective execution.

## Edit workflow

1. Open `test-cases.csv` in Excel (select UTF-8 if prompted).
2. Add a row with a unique Test Case ID and objective. Keep existing IDs stable.
3. Save as **CSV UTF-8** to the same path.
4. Run `npm run test:catalog:validate`.
5. Only mark a case `Automated` when its ID has a real coded test in an allowlisted suite and its exact script path/key match the mapping in `tests/automation/catalog-runner.cjs`. Otherwise use `Needs implementation` or `Manual`.

You can also edit the full `.xlsx` tracker. Import its `Test_Cases` sheet with:

```bash
python scripts/sync-test-catalog.py path/to/Team3_Test_Case_Master_and_Automation_Tracker.xlsx
```

The importer uses Python's standard library only and refreshes the compact execution catalog. The full workbook remains the richer design/coverage/owner/evidence view; keep it in sync with the CSV before committing both.

## Run

```bash
npm run test:catalog:validate
npm run test:catalog -- --id WB-INV-01
npm run test:catalog -- --id BB-V-12
npm run test:catalog -- --design WHITE_BOX
npm run test:catalog -- --layer API
npm run test:catalog -- --automated
```

`BB-V-*` executes the existing Playwright API spec. It requires the isolated test database (`DB_NAME` must end in `_test`) and the server/fixtures provided by the repository's Playwright configuration. The runner refuses to launch the voucher suite when the database guard is not met.

## Safety and result semantics

- The catalog's `Execution Command` from the workbook is never executed. No shell command, JavaScript, SQL or arbitrary URL is read from a row.
- Runner type and exact source path are allowlisted in code. No `eval` or dynamic module loading is used.
- Node tests use `node --test --test-name-pattern`; Playwright uses `--grep` with selected Test Case IDs.
- An ID that has no matching coded test is a failure, not a false PASS.
- Each execution writes `summary.json`, `execution.csv` and `junit.xml` under `test-results/catalog/<run-id>/`.
- `PASS`, `FAIL`, `SKIPPED`, `BLOCKED` and `NOT_AUTOMATED` remain distinct.

## Current delivery scope

The first implementation wires the two existing coded suites. It does not claim a new scenario becomes executable by spreadsheet row alone. A new scenario must first be implemented in the appropriate Node/Playwright suite and included in the allowlist; after that, it can be selected by its Test Case ID from the catalog. Other test families remain documented until a dedicated runner is added.
