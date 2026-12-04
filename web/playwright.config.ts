import { defineConfig, devices } from "@playwright/test";

// End-to-end tests drive the real stack: the Vite dev server on 5173, the Vesper server on 8080,
// and LiveKit on 7880. Start all three first (see the header of web/e2e/call.spec.ts); this config starts none.
// The dev server is required because the tests read the LiveKit room that the app exposes on
// window only in development builds.
export default defineConfig({
  testDir: "e2e",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.VESPER_E2E_BASE_URL ?? "http://127.0.0.1:5173",
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    permissions: ["microphone", "camera"],
    launchOptions: {
      // Fake devices give a steady tone and a test pattern, and auto-accept the permission prompt.
      args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
    },
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
