"use strict";

const { PlaceholderError, resolveValue, AUTH_ENV, SEED_ENV } = require("./placeholder-resolver.cjs");
const { evaluateAssertions } = require("./assertion-engine.cjs");
const { safeError } = require("./safe-report.cjs");

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);
const AUTH_ALIASES = new Set(["guest", "customerA", "staff", "admin"]);
const HEADER_ALLOWLIST = new Set(["accept", "content-type", "if-match", "if-none-match"]);
const SEED_ALIASES = new Set(Object.keys(SEED_ENV));
const ASSERTION_OPERATORS = new Set(["equals", "notEquals", "exists", "notExists", "contains", "notContains", "matches", "greaterThan", "lessThan", "isArray", "arrayLength"]);
const MAX_RESPONSE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10000;

function hasOnlyKeys(value, allowed) {
  return value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every((key) => allowed.has(key));
}

function inspectPlaceholders(value, errors, label) {
  if (typeof value === "string") {
    for (const match of value.matchAll(/\{\{([^{}]+)\}\}/g)) {
      const token = match[1];
      const known = token === "uuid" || token === "timestamp"
        || /^data\.[A-Za-z0-9_.-]+$/.test(token)
        || (token.startsWith("auth.") && AUTH_ENV[token.slice(5)])
        || (token.startsWith("seed.") && SEED_ALIASES.has(token.slice(5)));
      if (!known) errors.push(`${label} contains unknown placeholder {{${token}}}`);
    }
  } else if (Array.isArray(value)) value.forEach((item, index) => inspectPlaceholders(item, errors, `${label}[${index}]`));
  else if (value && typeof value === "object") Object.entries(value).forEach(([key, item]) => inspectPlaceholders(item, errors, `${label}.${key}`));
}

function inspectAssertionPaths(value, errors, prefix = "expect.json") {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) { value.forEach((item, index) => inspectAssertionPaths(item, errors, `${prefix}.${index}`)); return; }
  for (const [key, child] of Object.entries(value)) {
    if (key.split(".").some((part) => ["__proto__", "prototype", "constructor"].includes(part))) errors.push(`${prefix} contains an unsafe JSON path`);
    if (child && typeof child === "object" && !Array.isArray(child) && Object.hasOwn(child, "operator")) {
      if (!ASSERTION_OPERATORS.has(child.operator)) errors.push(`${prefix}.${key} uses an unsupported assertion operator`);
      if (child.operator === "matches" && (typeof child.value !== "string" || child.value.length > 256 || /\(\?|\\[1-9]|(?:\*|\+|\{\d+(?:,\d*)?\})\s*(?:\*|\+|\{)/.test(child.value))) errors.push(`${prefix}.${key} contains an unsafe regular expression`);
    } else inspectAssertionPaths(child, errors, `${prefix}.${key}`);
  }
}

function validateApiSpec(spec) {
  const errors = [];
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return ["Automation Spec must be a JSON object"];
  if (Object.keys(spec).some((key) => !["request", "expect"].includes(key))) errors.push("Automation Spec has unsupported top-level keys");
  const request = spec.request;
  if (!request || typeof request !== "object" || Array.isArray(request)) return errors.concat("request must be an object");
  if (Object.keys(request).some((key) => !["method", "path", "auth", "headers", "query", "body"].includes(key))) errors.push("request has unsupported keys");
  if (typeof request.method !== "string" || !METHODS.has(request.method.toUpperCase())) errors.push("request.method must be an allowed HTTP method");
  if (typeof request.path !== "string" || !request.path.startsWith("/api/") || request.path.startsWith("//") || /[\\?#]/.test(request.path) || request.path.split("/").some((part) => part === ".." || part === ".")) errors.push("request.path must be a safe relative /api/ path; put query parameters in request.query");
  if (request.auth !== undefined && !AUTH_ALIASES.has(request.auth)) errors.push("request.auth must be guest, customerA, staff, or admin");
  if (request.headers !== undefined) {
    if (!request.headers || typeof request.headers !== "object" || Array.isArray(request.headers)) errors.push("request.headers must be an object");
    else for (const name of Object.keys(request.headers)) if (!HEADER_ALLOWLIST.has(name.toLowerCase())) errors.push(`request header is not allowed: ${name}`);
  }
  if (request.query !== undefined && (!request.query || typeof request.query !== "object" || Array.isArray(request.query))) errors.push("request.query must be an object");
  if (["GET", "HEAD"].includes(String(request.method).toUpperCase()) && request.body !== undefined) errors.push("GET and HEAD requests cannot define a body");
  const expectation = spec.expect;
  if (!expectation || typeof expectation !== "object" || Array.isArray(expectation)) errors.push("expect must be an object");
  else {
    if (!Number.isInteger(expectation.status) || expectation.status < 100 || expectation.status > 599) errors.push("expect.status must be an HTTP status code");
    if (expectation.assertions !== undefined && !Array.isArray(expectation.assertions)) errors.push("expect.assertions must be an array");
    for (const assertion of expectation.assertions || []) {
      if (!assertion || typeof assertion !== "object" || Array.isArray(assertion)) { errors.push("assertions must contain objects"); continue; }
      if (assertion.type === "jsonPath") {
        if (typeof assertion.path !== "string" || !assertion.path) errors.push("jsonPath assertion requires a path");
        if (!ASSERTION_OPERATORS.has(assertion.operator)) errors.push(`unsupported assertion operator: ${assertion.operator}`);
      } else if (assertion.type === "header") {
        if (typeof assertion.path !== "string" || !/^[A-Za-z0-9-]{1,80}$/.test(assertion.path)) errors.push("header assertion requires a safe header name");
        if (!ASSERTION_OPERATORS.has(assertion.operator)) errors.push(`unsupported assertion operator: ${assertion.operator}`);
      } else errors.push(`unsupported assertion type: ${assertion.type}`);
    }
    if (expectation.json !== undefined && (!expectation.json || typeof expectation.json !== "object" || Array.isArray(expectation.json))) errors.push("expect.json must be an object");
    inspectAssertionPaths(expectation.json, errors);
  }
  inspectPlaceholders(request, errors, "request");
  inspectPlaceholders(expectation, errors, "expect");
  return errors;
}

function validatedBaseUrl(env = process.env) {
  if (String(env.NODE_ENV || "").toLowerCase() === "production") throw new Error("API catalog runner is disabled in production");
  if (!/_test$/i.test(env.DB_NAME || "")) throw new Error("API catalog runner requires DB_NAME ending in _test");
  if (!env.TEST_BASE_URL) throw new Error("TEST_BASE_URL is required");
  const base = new URL(env.TEST_BASE_URL);
  if (base.username || base.password || base.search || base.hash) throw new Error("TEST_BASE_URL cannot contain credentials, query or fragment");
  const host = base.hostname.toLowerCase();
  const loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host);
  const allowed = String(env.TEST_ALLOWED_HOSTS || "").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
  const explicitlyAllowed = allowed.includes(host);
  if (!loopback && !explicitlyAllowed) throw new Error("TEST_BASE_URL host is not loopback or listed in TEST_ALLOWED_HOSTS");
  if (!(["http:", "https:"].includes(base.protocol)) || (base.protocol === "http:" && !loopback)) throw new Error("TEST_BASE_URL must use HTTPS for non-loopback test hosts");
  return base;
}

function safePath(path) {
  if (!path.startsWith("/api/") || path.startsWith("//") || /[\\?#]/.test(path) || /%2f|%5c/i.test(path)) return false;
  let decoded;
  try { decoded = decodeURIComponent(path); } catch { return false; }
  return !decoded.split("/").some((part) => part === ".." || part === ".") && !/^https?:/i.test(decoded);
}

async function readLimited(response) {
  if (!response.body) return "";
  const reader = response.body.getReader(), chunks = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("API response exceeded the 1 MB safety limit");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function resolveAuth(auth, env) {
  if (!auth || auth === "guest") return "";
  const envName = AUTH_ENV[auth];
  const token = envName && env[envName];
  if (!token) {
    const error = new Error(`Authentication context is unavailable: ${auth}`);
    error.blocked = true;
    throw error;
  }
  return token;
}

async function runApiCase(row, options = {}) {
  const startedAt = new Date().toISOString();
  const env = options.env || process.env;
  const id = row["Test Case ID"];
  let base;
  try { base = validatedBaseUrl(env); }
  catch (error) { return { testCaseId: id, status: "BLOCKED", runner: "API_CATALOG", startedAt, durationMs: 0, error: safeError(error) }; }

  let spec, data;
  try {
    spec = JSON.parse(row["Automation Spec (JSON)"]);
    data = JSON.parse(row["Test Data (JSON)"]);
  } catch (error) {
    return { testCaseId: id, status: "FAIL", runner: "API_CATALOG", startedAt, durationMs: 0, error: "Invalid JSON in catalog: " + safeError(error) };
  }
  const specErrors = validateApiSpec(spec);
  if (specErrors.length) return { testCaseId: id, status: "FAIL", runner: "API_CATALOG", startedAt, durationMs: 0, error: specErrors.join("; ") };

  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Request timed out")), REQUEST_TIMEOUT_MS);
  try {
    const context = { data, env };
    const request = resolveValue(spec.request, context);
    const expectation = resolveValue(spec.expect, context);
    if (!safePath(request.path)) throw new Error("Resolved API path failed safety validation");
    const url = new URL(request.path, base);
    for (const [key, value] of Object.entries(request.query || {})) {
      const items = Array.isArray(value) ? value : [value];
      for (const item of items) url.searchParams.append(key, String(item));
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers || {})) {
      if (!HEADER_ALLOWLIST.has(name.toLowerCase())) throw new Error(`Request header is not allowed: ${name}`);
      if (typeof value !== "string") throw new Error(`Request header must resolve to text: ${name}`);
      headers.set(name, value);
    }
    const token = resolveAuth(request.auth || "guest", env);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    let body;
    if (request.body !== undefined) {
      body = JSON.stringify(request.body);
      if (Buffer.byteLength(body, "utf8") > MAX_RESPONSE_BYTES) throw new Error("API request body exceeded the 1 MB safety limit");
      if (!headers.has("content-type")) headers.set("Content-Type", "application/json");
    }
    const response = await fetch(url, { method: request.method.toUpperCase(), headers, body, redirect: "manual", signal: controller.signal });
    if (response.status >= 300 && response.status < 400) throw new Error("API redirects are not followed by the catalog runner");
    const text = await readLimited(response);
    let json;
    if (text) {
      try { json = JSON.parse(text); }
      catch (error) {
        if (response.headers.get("content-type")?.includes("json")) throw new Error("API returned malformed JSON");
        json = undefined;
      }
    }
    const checks = evaluateAssertions(expectation, { status: response.status, headers: response.headers, json });
    const failed = checks.filter((check) => !check.pass);
    return {
      testCaseId: id, status: failed.length ? "FAIL" : "PASS", runner: "API_CATALOG", startedAt,
      durationMs: Date.now() - started, assertionCount: checks.length,
      error: failed.map((check) => `${check.path} ${check.operator} assertion failed`).join("; "),
      evidence: { method: request.method.toUpperCase(), path: request.path, status: response.status, assertions: checks.map(({ path, operator, pass }) => ({ path, operator, pass })) },
    };
  } catch (error) {
    const status = error.blocked || error.name === "AbortError" || error.name === "TypeError" ? "BLOCKED" : "FAIL";
    return { testCaseId: id, status, runner: "API_CATALOG", startedAt,
      durationMs: Date.now() - started, error: safeError(error) };
  } finally { clearTimeout(timer); }
}

module.exports = { METHODS, AUTH_ALIASES, HEADER_ALLOWLIST, validateApiSpec, validatedBaseUrl, safePath, readLimited, runApiCase };
