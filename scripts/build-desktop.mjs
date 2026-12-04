import { build, context } from 'esbuild'

const watch = process.argv.includes('--watch')
const shared = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
}

const entries = [
  { entryPoints: ['desktop/main.ts'], outfile: 'dist/desktop/main.cjs' },
  { entryPoints: ['desktop/preload.ts'], outfile: 'dist/desktop/preload.cjs' },
]

if (watch) {
  const contexts = await Promise.all(entries.map((entry) => context({ ...shared, ...entry })))
  await Promise.all(contexts.map((ctx) => ctx.watch()))
} else {
  for (const entry of entries) await build({ ...shared, ...entry })
}
