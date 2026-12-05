import { defineConfig, devices } from "@playwright/test";

// End-to-end tests drive the real stack: the web app on 5173, the Vesper server on 8080, and
// LiveKit on 7880. Start all three first (see the header of web/e2e/call.spec.ts); this config starts none.
//
// Two projects, because they need different web servers on 5173:
//   dev      every spec but offline.spec.ts, against the Vite dev server (npm run e2e). The call
//            specs read the LiveKit room that the app exposes on window only in development builds.
//   preview  offline.spec.ts, against a production build served by vite preview (npm run e2e:offline),
//            because only a production build registers the service worker.
export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/global-setup.ts",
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
      // The fake UI also answers getDisplayMedia with the whole (fake) screen, for screen share.
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        "--auto-select-desktop-capture-source=Entire screen",
      ],
    },
  },
  projects: [
    { name: "dev", use: { browserName: "chromium" }, testIgnore: /offline\.spec\.ts$/ },
    { name: "preview", use: { browserName: "chromium" }, testMatch: /offline\.spec\.ts$/ },
  ],
});
