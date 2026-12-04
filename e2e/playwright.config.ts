import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const root = fileURLToPath(new URL('..', import.meta.url));
const rootEnv = new URL('../.env', import.meta.url);
if (!process.env.DATABASE_URL && existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const webPort = Number(process.env.E2E_WEB_PORT ?? 3000);
const workerPort = Number(process.env.E2E_WORKER_PORT ?? 8787);
const baseURL = `http://localhost:${webPort}`;
const workerURL = `http://localhost:${workerPort}`;

const stackEnv = {
  AUTH_SECRET: process.env.AUTH_SECRET || 'switchyard-e2e-only-auth-secret-value',
  AUTH_TRUST_HOST: 'true',
  SWITCHYARD_DEMO_AUTH: '1',
  SWITCHYARD_DEMO_EXTERNAL: '',
  AUTH_LOCAL: '1',
  AUTH_LOCAL_SIGNUP: '1',
  DEMO_USER_EMAIL: process.env.DEMO_USER_EMAIL || 'demo@switchyard.dev',
  WORKER_URL: workerURL,
};

export default defineConfig({
  testDir: 'tests',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 60_000,
  expect: { timeout: 20_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: [
    {
      command: 'cargo run --manifest-path backend/worker-rs/Cargo.toml --locked',
      cwd: root,
      url: `${workerURL}/health`,
      env: { PORT: String(workerPort) },
      timeout: 600_000,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `npm run start --workspace @switchyard/frontend -- --port ${webPort}`,
      cwd: root,
      url: `${baseURL}/login`,
      env: stackEnv,
      timeout: 120_000,
      reuseExistingServer: !process.env.CI,
    },
  ],
});
