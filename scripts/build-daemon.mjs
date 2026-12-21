import { build } from 'esbuild'

await build({
  entryPoints: ['src/daemon/main.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: 'dist/daemon.js',
  packages: 'external',
  sourcemap: true,
  logLevel: 'info',
})
