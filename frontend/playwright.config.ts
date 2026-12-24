import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  // e2e/sandbox/** needs a live local Soroban sandbox with CONTRACT_ID set (see
  // e2e-sandbox.yml, which sets E2E_SANDBOX=true and targets it explicitly via
  // `playwright test e2e/sandbox`) -- excluded here so the plain `npm run test:e2e`
  // webServer-driven run doesn't try to hit a chain that was never deployed.
  testIgnore: process.env.E2E_SANDBOX ? undefined : '**/sandbox/**',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
  ],
  webServer: {
    command: 'npm run build -w @pactum/next-frontend && npm run start -w @pactum/next-frontend -- -p 5173',
    url: 'http://localhost:5173',
    reuseExistingServer: !process.env.CI,
    timeout: 300 * 1000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
