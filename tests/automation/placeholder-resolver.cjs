"use strict";

const { randomUUID } = require("node:crypto");

class PlaceholderError extends Error {
  constructor(message, blocked = false) {
    super(message);
    this.name = "PlaceholderError";
    this.blocked = blocked;
  }
}

const AUTH_ENV = Object.freeze({
  customerA: "TEST_AUTH_CUSTOMERA_TOKEN",
  staff: "TEST_AUTH_STAFF_TOKEN",
  admin: "TEST_AUTH_ADMIN_TOKEN",
});
const SEED_ENV = Object.freeze({
  productInStockId: "TEST_FIXTURE_PRODUCT_IN_STOCK_ID",
  outOfStockProductId: "TEST_FIXTURE_OUT_OF_STOCK_PRODUCT_ID",
  sizeId: "TEST_FIXTURE_SIZE_ID",
  paymentMethodId: "TEST_FIXTURE_PAYMENT_METHOD_ID",
});

function getPath(object, path) {
  return path.split(".").reduce((value, key) => value && Object.hasOwn(value, key) ? value[key] : undefined, object);
}

function resolveToken(token, context) {
  if (token === "uuid") return context.uuid || (context.uuid = randomUUID());
  if (token === "timestamp") return context.timestamp || (context.timestamp = new Date().toISOString());
  if (token.startsWith("data.")) {
    const value = getPath(context.data || {}, token.slice(5));
    if (value === undefined) throw new PlaceholderError(`Missing test data value: ${token.slice(5)}`);
    return value;
  }
  if (token.startsWith("seed.")) {
    const key = token.slice(5), envKey = SEED_ENV[key];
    if (!envKey) throw new PlaceholderError(`Unknown placeholder: {{${token}}}`);
    const value = context.env?.[envKey] ?? process.env[envKey];
    if (value === undefined || value === "") throw new PlaceholderError(`Test fixture is unavailable: seed.${key}`, true);
    if (!/^\d+$/.test(String(value))) throw new PlaceholderError(`Test fixture seed.${key} must be a numeric identifier`);
    return Number(value);
  }
  if (token.startsWith("auth.")) {
    const alias = token.slice(5), envKey = AUTH_ENV[alias];
    if (!envKey) throw new PlaceholderError(`Unknown auth alias: ${alias}`);
    const value = context.env?.[envKey] ?? process.env[envKey];
    if (!value) throw new PlaceholderError(`Authentication context is unavailable: ${alias}`, true);
    return value;
  }
  throw new PlaceholderError(`Unknown placeholder: {{${token}}}`);
}

function resolveValue(value, context) {
  if (Array.isArray(value)) return value.map((item) => resolveValue(item, context));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveValue(item, context)]));
  }
  if (typeof value !== "string") return value;
  const exact = value.match(/^\{\{([A-Za-z0-9_.-]+)\}\}$/);
  if (exact) return resolveToken(exact[1], context);
  return value.replace(/\{\{([^{}]+)\}\}/g, (_match, token) => {
    const resolved = resolveToken(token, context);
    if (resolved !== null && typeof resolved === "object") throw new PlaceholderError(`Placeholder {{${token}}} must be a scalar when embedded in text`);
    return String(resolved);
  });
}

function validatePlaceholders(value, context = {}) {
  try {
    resolveValue(value, { ...context, env: context.env || {} });
    return [];
  } catch (error) {
    return [error.message];
  }
}

module.exports = { AUTH_ENV, SEED_ENV, PlaceholderError, resolveValue, validatePlaceholders };
