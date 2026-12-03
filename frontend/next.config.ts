import { existsSync } from 'node:fs';
import type { NextConfig } from 'next';

// Local development shares one .env at the repo root with the worker.
// In production (Netlify) the variables come from the site settings instead.
const rootEnv = new URL('../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const config: NextConfig = {
  // Workspace packages ship TypeScript source; Next compiles them.
  transpilePackages: ['@switchyard/api', '@switchyard/db', '@switchyard/engine', '@switchyard/keyvault', '@switchyard/shared'],
  serverExternalPackages: ['pg'],
};

export default config;
