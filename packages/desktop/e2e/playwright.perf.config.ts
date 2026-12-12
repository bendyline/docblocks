import { defineConfig } from '@playwright/test';

/**
 * Memory and performance guards for the source Electron app (`perf/*.perf.ts`).
 *
 * Kept out of the regular desktop suite, whose config takes `*.spec.ts`: these
 * measure, so their bounds leave room for one machine differing from another,
 * and they take minutes. Run them before a release and after work on memory.
 */
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.perf\.ts$/u,
  globalSetup: './global-setup.ts',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: process.env.CI ? 'github' : [['list']],
  timeout: 5 * 60_000,
  expect: {
    timeout: 30_000,
  },
  use: {
    actionTimeout: 15_000,
    trace: 'retain-on-failure',
  },
  outputDir: './test-results/perf',
});
