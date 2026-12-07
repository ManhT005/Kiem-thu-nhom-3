"use strict";

const SECRET_KEY = /^(authorization|cookie|set-cookie|password|matkhau|secret|signature|access[_-]?token|refresh[_-]?token|token|pay[_-]?url|raw[_-]?payload)$/i;
const PII_KEY = /^(email|phone|sdt|address|tennguoinhan|customername|fullname)$/i;

function redactValue(value, depth = 0) {
  if (depth > 12) return "[TRUNCATED]";
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => redactValue(item, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).slice(0, 200).map(([key, item]) => [key, SECRET_KEY.test(key) ? "[REDACTED]" : PII_KEY.test(key) ? "[REDACTED_PII]" : redactValue(item, depth + 1)]));
  }
  if (typeof value === "string") return redactText(value);
  return value;
}

function redactText(value) {
  return String(value)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_TOKEN]")
    .replace(/((?:password|matKhau|secret|signature|access[_-]?token|refresh[_-]?token|authorization|cookie|pay[_-]?url)\s*[=:]\s*)[^\s,;]+/gi, "$1[REDACTED]")
    .slice(0, 20000);
}

function safeError(error) {
  return redactText(error?.message || String(error)).slice(0, 1200);
}

module.exports = { redactValue, redactText, safeError };
