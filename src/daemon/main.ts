import {shutdownBrowser} from './browser'
import type { FastifyInstance } from 'fastify'
import { config, ensureEnvFile, LOOPBACK_HOST } from './config'
import { Engine } from './engine'
import { createServer } from './server'
import { loadSettings } from './settings'
import { relayTunnel } from './tunnel'

process.on('unhandledRejection', (reason) => {
  console.error('[Telos Daemon] 未处理的 Promise 异常：', reason)
})
process.on('uncaughtException', (err) => {
  console.error('[Telos Daemon] 未捕获的运行时异常：', err)
})

ensureEnvFile()
loadSettings()
if (process.env.TELOS_SERVER_MODE === '1') {
  if (!config.accessToken) throw Error('服务器模式必须配置访问口令')
  // Do not pass server credentials to spawned browser and tool processes.
  for (const key of ['TELOS_ACCESS_TOKEN', 'TELOS_RELAY_AUTH_TOKEN', 'TELOS_OPENAI_API_KEY', 'TELOS_ANTHROPIC_API_KEY'])
    delete process.env[key]
}

const engine = new Engine()
engine.init()
engine.startScheduler()

let currentApp: FastifyInstance | null = null
let activeHost = config.host
let rebinding = false

async function startListener(host: string): Promise<FastifyInstance> {
  const nextApp = await createServer(engine, {
    onRebindHost: (targetHost) => {
      void rebindHost(targetHost)
    },
  })
  await nextApp.listen({ port: config.port, host })
  currentApp = nextApp
  activeHost = host
  return nextApp
}

async function rebindHost(targetHost: string): Promise<void> {
  if (rebinding || targetHost === activeHost) return
  rebinding = true
  const prevHost = activeHost
  try {
    const prev = currentApp
    currentApp = null
    if (prev) await prev.close()
    try {
      await startListener(targetHost)
      console.log(`  ◈  监听地址已切换至 ${targetHost}:${config.port}`)
    } catch (bindErr) {
      console.error(`切换监听地址 ${targetHost} 失败，正在回退至 ${prevHost}：`, bindErr)
      await startListener(prevHost)
    }
  } catch (err) {
    console.error('切换监听地址异常：', err)
  } finally {
    rebinding = false
  }
}

try {
  await startListener(config.host)
  relayTunnel.syncFromConfig()
  const url = `http://${config.host === '0.0.0.0' ? LOOPBACK_HOST : config.host}:${config.port}`
  console.log('')
  console.log('  ◈  Telos 守护进程已启动')
  console.log(`     终端入口   ${url}`)
  if (config.publicUrl) {
    console.log(`     公网入口   ${config.publicUrl}`)
  }
  console.log(`     数据目录   ${config.home}`)
  console.log(`     工作区     ${config.workspace}`)
  console.log(`     默认模型   ${engine.providerName} / ${engine.model}`)
  console.log(`     批准策略   ${config.approval === 'ask' ? '写操作需人工批准' : '全部放行'}`)
  console.log('')
} catch (err) {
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
    relayTunnel.stop()
    engine.stopScheduler()
    void Promise.allSettled([currentApp?.close(),shutdownBrowser()]).then(() => process.exit(0))
  })
}
