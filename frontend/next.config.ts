import { existsSync } from 'node:fs';
import type { NextConfig } from 'next';

const rootEnv = new URL('../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const config: NextConfig = {
  transpilePackages: ['@switchyard/api', '@switchyard/db', '@switchyard/engine', '@switchyard/keyvault', '@switchyard/shared'],
  serverExternalPackages: ['pg', 'cron-parser'],
};

export default config;
