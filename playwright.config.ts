import { defineConfig } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Runs the production build against a throwaway data folder: `npm run build && npm run e2e`.
// The journeys sign up several strangers who each start an org, so the server runs open (the closed defaults are covered by apps/server/test/hosting.test.ts).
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
    env: { HEARTH_PORT: String(PORT), HEARTH_DATA_DIR: dataDir, HEARTH_GITHUB_POLL_SECONDS: '0', HEARTH_UNFURL: 'off', HEARTH_BROWSER_ACCESS: 'open', HEARTH_JOIN_APPROVAL: 'off', HEARTH_SIGNUP: 'open', HEARTH_ORG_CREATION: 'anyone', NODE_ENV: 'production' },
  },
});
