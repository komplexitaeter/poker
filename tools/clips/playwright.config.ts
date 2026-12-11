import { defineConfig, devices } from '@playwright/test';

// B-175: the clips of the tools for the website (tools/clips/README.md). The app has to be running already
// (tests/e2e/setup.sh); started from tests/e2e with "npm run clips".
const baseURL = process.env.CLIPS_BASE_URL ?? 'http://localhost:8080';

export default defineConfig({
  testDir: '.',
  testMatch: 'record.spec.ts',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1, // one clip after the other: the recorded board gets the whole machine (smooth video)
  retries: 0,
  reporter: 'list',
  outputDir: './out/.results',
  use: { ...devices['Desktop Chrome'], baseURL },
});
