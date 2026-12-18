import type { FastifyInstance } from 'fastify'
import { config, ensureEnvFile } from './config'
import { Engine } from './engine'
import { createServer } from './server'
import { loadSettings } from './settings'

ensureEnvFile()
loadSettings()

const engine = new Engine()
engine.init()
engine.startScheduler()

let currentApp: FastifyInstance | null = null
let rebinding = false

async function startListener(host: string): Promise<FastifyInstance> {
  const nextApp = await createServer(engine, {
    onRebindHost: (targetHost) => {
      void rebindHost(targetHost)
    },
  })
  await nextApp.listen({ port: config.port, host })
  currentApp = nextApp
  return nextApp
}

async function rebindHost(targetHost: string): Promise<void> {
  if (rebinding) return
  rebinding = true
  try {
    const prev = currentApp
    currentApp = null
    if (prev) await prev.close()
    await startListener(targetHost)
    console.log(`  ◈  监听地址已切换至 ${targetHost}:${config.port}`)
  } catch (err) {
    console.error('切换监听地址失败：', err)
  } finally {
    rebinding = false
  }
}

try {
  await startListener(config.host)
  const url = `http://${config.host === '0.0.0.0' ? '127.0.0.1' : config.host}:${config.port}`
  console.log('')
  console.log('  ◈  Telos 守护进程已启动')
  console.log(`     终端入口   ${url}`)
  console.log(`     数据目录   ${config.home}`)
  console.log(`     工作区     ${config.workspace}`)
  console.log(`     默认模型   ${engine.providerName} / ${engine.model}`)
  console.log(`     预算档位   ${config.budgetPreset}`)
  console.log(`     批准策略   ${config.approval === 'ask' ? '写操作需人工批准' : '全部放行'}`)
  console.log('')
} catch (err) {
  // 端口被占是最常见的一次性故障：上一次的 daemon 还在跑，或另一个终端开着 dev。
  // 裸栈退出会让人以为是代码坏了，这里直接把「谁占着、怎么处理」说清楚。
  const code = (err as { code?: string }).code
  if (code === 'EADDRINUSE') {
    console.error('')
    console.error(`  ◈  启动失败：端口 ${config.port} 已被占用`)
    console.error(`     多半是上一次的 daemon 还没退出。排查：`)
    console.error(`       Windows   netstat -ano | findstr :${config.port}`)
    console.error(`       macOS/Linux  lsof -i :${config.port}`)
    console.error(`     确认后结束该进程，或换个端口启动：TELOS_PORT=8788 npm start`)
    console.error('')
  } else {
    console.error('启动失败：', err)
  }
  process.exit(1)
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    engine.stopScheduler()
    void (currentApp?.close() ?? Promise.resolve()).then(() => process.exit(0))
  })
}
