import { defineConfig } from '@playwright/test'

process.env.PLACEWRIGHT_SKIP_ONBOARDING ??= '1'
process.env.PLACEWRIGHT_OFFLINE_TOOLCHAIN ??= '1'

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: [['list']],
  use: {
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure'
  }
})
