import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const rootEnv = new URL('../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const standalone = process.env.SWITCHYARD_STANDALONE === '1';

const config: NextConfig = {
  ...(standalone ? { output: 'standalone' as const, outputFileTracingRoot: fileURLToPath(new URL('..', import.meta.url)) } : {}),
  transpilePackages: ['@switchyard/api', '@switchyard/db', '@switchyard/engine', '@switchyard/keyvault', '@switchyard/shared'],
  serverExternalPackages: ['pg', 'cron-parser'],
};

export default config;
