import { build } from 'esbuild';

await build({
  entryPoints: ['server/index.ts'],
  outfile: 'server/server-bundle.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  sourcemap: false,
  logLevel: 'info',
});

console.log('Built the bundled Vercel API entrypoint.');
