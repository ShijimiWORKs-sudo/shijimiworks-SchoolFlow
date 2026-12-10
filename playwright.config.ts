import { defineConfig } from "@playwright/test";

const baseURL=process.env.SF_TEST_APP_ORIGIN??"http://127.0.0.1:3000";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  outputDir: "test-results/artifacts",
  expect: { timeout: 15_000 },
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "test-results/browser-report" }],
  ],
  use: {
    baseURL,
    browserName: "chromium",
    viewport: { width: 390, height: 844 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: process.env.SF_TEST_EXTERNAL_SERVER === "1" ? undefined : {
    command: "npm.cmd run dev",
    url: baseURL+"/v1/status",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
