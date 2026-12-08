import test from "node:test";
import assert from "node:assert/strict";
import { validationResult } from "express-validator";
import { profileValidation } from "../validators/user.validator.js";

test("USER-13: accepts Vietnamese mobile prefixes and rejects invalid digits and length boundaries", async () => {
  const cases = [
    ["0300000000", true], ["0500000000", true], ["0700000000", true],
    ["0800000000", true], ["0900000000", true],
    ["090000000", false], ["09000000000", false], ["09000000a0", false],
    ["0400000000", false], ["0200000000", false],
  ];
  for (const [phone, valid] of cases) {
    const request = { body: { username: "Synthetic QA", phone } };
    for (const chain of profileValidation) await chain.run(request);
    assert.equal(validationResult(request).isEmpty(), valid, `phone ${phone}`);
  }
});
