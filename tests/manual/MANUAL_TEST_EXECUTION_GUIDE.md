# Manual test execution guide

## Safety and setup

1. Use a local test environment or an explicitly approved test host. The database name must end with `_test`; never run manual write cases against production or a shared development database.
2. Start the backend and frontend using the project's normal local commands. Keep `NODE_ENV=test` and use synthetic accounts, addresses, payment values, and product data only.
3. Read the selected catalog row's Preconditions, Test Data, Steps, and Expected Result. Resolve any `<fixture-...>` marker by creating a disposable fixture and recording its generated ID in the run notes.
4. Record the starting state before a case can change an order, payment, voucher, account, image, stock value, or inventory movement.
5. Do not use real credentials or copy authorization headers, cookies, payment URLs, signatures, customer email, phone, or address into evidence.

## Execute and record a case

Use the append-only execution log. `Executed At` is generated in ISO-8601 UTC format when omitted.

```cmd
node tests/manual/manual-execution.cjs --append --id PROD-19 --tester "QA-01" --environment "local-clothes_shop_test" --status BLOCKED --actual "Upload endpoint returned an unhandled error; no assertion was made" --notes "Confirm the error middleware contract before retest"
```

For a failure, provide either `--defect DEF-123` or a note explaining why no defect was filed. Pass only after every expected oracle has been checked. Blocked cases need a concrete reason. Evidence paths must be relative to `test-results/manual/<run-id>/<case-id>/` and contain redacted artifacts.

Validate all accumulated rows with:

```cmd
npm run test:manual:validate
```

Each new execution is appended. Never edit an earlier execution row to represent a rerun.

## Evidence and cleanup

- API: capture method/path without auth headers, status, redacted response fields, and assertion outcome.
- Database: capture only the row counts or state deltas needed by the expected result.
- Browser: capture the page and relevant console outcome; do not include a signed-in user's sensitive profile.
- Upload: use synthetic files; record the byte count and MIME type; remove only files created by the current test.
- XSS: use a harmless marker; confirm it renders as text and does not run, then remove the fixture.
- After the case, restore fixture data or remove records created for that case. Record cleanup failure as a note and keep the run non-PASS.

If the catalog objective leaves the endpoint contract or expected outcome unresolved, mark the execution `BLOCKED`, describe the missing contract, and do not guess an HTTP code.
