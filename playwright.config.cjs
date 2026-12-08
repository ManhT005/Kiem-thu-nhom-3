const { defineConfig } = require("@playwright/test");
const baseURL = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
const base = new URL(baseURL);
if (base.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]", "::1"].includes(base.hostname)) {
  throw new Error("Playwright catalog runs require a loopback HTTP base URL");
}
const port = Number(process.env.PORT || base.port || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535 || (base.port && Number(base.port) !== port)) {
  throw new Error("Playwright PORT must match the loopback TEST_BASE_URL");
}
module.exports = defineConfig({
  testDir: "./tests/browser",
  timeout: 30000,
  workers: 1,
  reporter: [["list"], ["junit", { outputFile: "test-results/browser.xml" }]],
  outputDir: "test-results/browser",
  use: { baseURL, trace: "retain-on-failure", screenshot: "only-on-failure" },
  webServer: {
    command: "node backend/server.js",
    url: `${baseURL.replace(/\/$/, "")}/api/health`,
    reuseExistingServer: false,
    env: { NODE_ENV: "test", JWT_SECRET: "browser-test-only-secret", DOTENV_CONFIG_PATH: "backend/.env", PORT: String(port) },
  },
});
