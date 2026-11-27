// End-to-end tests (e2e/): real browsers against the built binary (dist/), started the way a
// harness starts it. Run with `npm run test:e2e`; the global setup rebuilds dist/ first.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  outputDir: 'test-results/e2e',
  fullyParallel: true,
  forbidOnly: true,
  reporter: [['list']],
  // Traces hold only fixture data, and stay under the ignored test-results/.
  use: { trace: 'retain-on-failure' },
  // Browsers differ in what they send in Origin and Sec-Fetch-Site, which the review server's
  // guards depend on, so every test runs in all three engines.
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
});
