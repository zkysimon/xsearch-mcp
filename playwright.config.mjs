import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./test/browser",
  testMatch: "**/*.spec.mjs",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:8791",
    browserName: "chromium",
    channel: process.platform === "win32" ? "msedge" : undefined,
    viewport: { width: 1440, height: 1100 },
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "node test/browser/server.mjs",
    url: "http://127.0.0.1:8791/admin",
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
