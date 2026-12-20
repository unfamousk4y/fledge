import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

const onWindows = process.platform === "win32";
const venvPython = onWindows ? ".venv/Scripts/python.exe" : ".venv/bin/python";
const python = existsSync(`../backend/${venvPython}`) ? venvPython : "python";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  workers: 4,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: {
    baseURL: "https://localhost:8443",
    ignoreHTTPSErrors: true, // the certificate is made fresh for each run
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium-desktop", use: devices["Desktop Chrome"] },
    { name: "chromium-phone", use: devices["Pixel 7"] },
    { name: "webkit", use: devices["Desktop Safari"] },
    // Playwright's Firefox doesn't start on the founder's Windows PC (Windows can't
    // load its "mozglue" component), so Firefox runs in CI, which uses Linux.
    ...(onWindows ? [] : [{ name: "firefox", use: devices["Desktop Firefox"] }]),
  ],
  webServer: {
    command: `"${python}" tests/e2e_server.py`,
    cwd: "../backend",
    url: "https://localhost:8443/api/companies",
    ignoreHTTPSErrors: true,
    stdout: "pipe",
  },
});
