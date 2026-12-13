import { defineConfig } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { demoURL } from './e2e/fixtures.js';

// Share a single output directory with Playwright's worker processes.
process.env.TILAPIERS_E2E_REPORT_DIR ??= join(tmpdir(), `tilapiers-playwright-output-${process.pid}`);

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.js',
  outputDir: process.env.TILAPIERS_E2E_REPORT_DIR,
  fullyParallel: true,
  workers: 4,
  reporter: 'list',
  use: {
    baseURL: demoURL,
    browserName: 'chromium',
    reducedMotion: 'reduce',
  },
});
