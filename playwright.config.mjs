// playwright.config.mjs
//
// Browser tests (npm run e2e). Chromium always runs. WebKit, which stands in
// for iPhone Safari, runs only when its browser is installed
// (npx playwright install webkit), so the suite still works on machines that
// only have Chromium. Set PORT to run two test sessions side by side.

import { defineConfig, devices, webkit } from '@playwright/test';
import { existsSync } from 'node:fs';

const port = Number(process.env.PORT ?? 8080);

function isInstalled(browserType) {
  try {
    return existsSync(browserType.executablePath());
  } catch {
    return false;
  }
}

const projects = [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }];
if (isInstalled(webkit)) {
  projects.push({ name: 'webkit', use: { ...devices['iPhone 13'] } });
}

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '*.spec.mjs',
  timeout: 60_000,
  workers: 2,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${port}/bw-print/`,
    trace: 'off',
  },
  webServer: {
    command: `node tools/serve.mjs --port ${port}`,
    port,
    reuseExistingServer: true,
  },
  projects,
});
