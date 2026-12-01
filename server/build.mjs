import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../web/package.json', import.meta.url));
const { build } = require('esbuild');
await build({ entryPoints: [fileURLToPath(new URL('./core.ts', import.meta.url))], outfile: fileURLToPath(new URL('./.build/core.mjs', import.meta.url)), bundle: true, platform: 'node', format: 'esm', target: 'node24', sourcemap: true });
