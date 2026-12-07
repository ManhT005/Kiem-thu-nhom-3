"use strict";

function readPath(value, path) {
  if (typeof path !== "string" || !path || path.split(".").some((part) => ["__proto__", "prototype", "constructor"].includes(part))) {
    throw new Error("Invalid assertion path");
  }
  return path.split(".").reduce((current, part) => {
    if (current === null || current === undefined) return undefined;
    const index = /^\d+$/.test(part) ? Number(part) : part;
    return Object.hasOwn(Object(current), index) ? current[index] : undefined;
  }, value);
}

function compare(actual, operator, expected) {
  switch (operator) {
    case "equals": return Object.is(actual, expected);
    case "notEquals": return !Object.is(actual, expected);
    case "exists": return actual !== undefined && actual !== null;
    case "notExists": return actual === undefined || actual === null;
    case "contains": return Array.isArray(actual) ? actual.some((item) => Object.is(item, expected)) : typeof actual === "string" && actual.includes(String(expected));
    case "notContains": return Array.isArray(actual) ? !actual.some((item) => Object.is(item, expected)) : typeof actual === "string" && !actual.includes(String(expected));
    case "matches": {
      if (typeof actual !== "string" || typeof expected !== "string" || expected.length > 256 || /\(\?|\\[1-9]|(?:\*|\+|\{\d+(?:,\d*)?\})\s*(?:\*|\+|\{)/.test(expected)) return false;
      return new RegExp(expected).test(actual);
    }
    case "greaterThan": return Number.isFinite(Number(actual)) && Number(actual) > Number(expected);
    case "lessThan": return Number.isFinite(Number(actual)) && Number(actual) < Number(expected);
    case "isArray": return Array.isArray(actual);
    case "arrayLength": return Array.isArray(actual) && actual.length === Number(expected);
    default: throw new Error(`Unsupported assertion operator: ${operator}`);
  }
}

function subset(actual, expected, prefix = "") {
  const results = [];
  for (const [key, wanted] of Object.entries(expected || {})) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (wanted && typeof wanted === "object" && !Array.isArray(wanted) && Object.hasOwn(wanted, "operator")) {
      const found = readPath(actual, path);
      results.push({ path, operator: wanted.operator, pass: compare(found, wanted.operator, wanted.value) });
    } else if (wanted && typeof wanted === "object" && !Array.isArray(wanted)) {
      results.push(...subset(actual, wanted, path));
    } else {
      const found = readPath(actual, path);
      results.push({ path, operator: "equals", pass: compare(found, "equals", wanted) });
    }
  }
  return results;
}

function evaluateAssertions(expectation, response) {
  const checks = [];
  if (!Number.isInteger(expectation?.status)) throw new Error("API expectation requires an integer status");
  checks.push({ path: "status", operator: "equals", pass: response.status === expectation.status });
  if (expectation.json !== undefined) checks.push(...subset(response.json, expectation.json));
  for (const assertion of expectation.assertions || []) {
    if (assertion.type === "header") {
      const name = String(assertion.path || "").toLowerCase();
      checks.push({ path: `header:${name}`, operator: assertion.operator, pass: compare(response.headers.get(name), assertion.operator, assertion.value) });
    } else if (assertion.type === "jsonPath") {
      checks.push({ path: assertion.path, operator: assertion.operator, pass: compare(readPath(response.json, assertion.path), assertion.operator, assertion.value) });
    } else throw new Error(`Unsupported assertion type: ${assertion.type}`);
  }
  return checks;
}

module.exports = { readPath, compare, subset, evaluateAssertions };
