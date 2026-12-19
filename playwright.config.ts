import { defineConfig } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Runs the production build against a throwaway data folder: `npm run build && npm run e2e`.
const PORT = 4321;
const dataDir = mkdtempSync(join(tmpdir(), 'hearth-e2e-'));

export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  use: { baseURL: `http://localhost:${PORT}`, viewport: { width: 1280, height: 800 } },
  webServer: {
    command: 'node --disable-warning=ExperimentalWarning apps/server/src/index.ts',
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    env: { HEARTH_PORT: String(PORT), HEARTH_DATA_DIR: dataDir, HEARTH_GITHUB_POLL_SECONDS: '0', HEARTH_UNFURL: 'off', HEARTH_BROWSER_ACCESS: 'open', NODE_ENV: 'production' },
  },
});
