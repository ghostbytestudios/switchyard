import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

await build({
  absWorkingDir: root,
  entryPoints: {
    migrate: 'backend/db/src/migrate.ts',
    seed: 'backend/db/src/seed.ts',
    'generate-keys': 'backend/keyvault/src/generate-keys.ts',
    user: 'backend/api/src/user-cli.ts',
  },
  outdir: 'dist/tools',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['pg-native'],
  banner: { js: "import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);" },
  logLevel: 'info',
});
