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

// 主控的 MCP 桥单独一个入口：opencode 会把它当子进程起来，所以必须能不依赖
// node_modules 的解析路径直接跑（只用 node 内置模块 + 全局 fetch）。
await build({
  entryPoints: ['src/mcp/main.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: 'dist/mcp-server.js',
  packages: 'external',
  logLevel: 'info',
})
