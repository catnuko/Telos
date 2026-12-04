import { config, ensureEnvFile } from './config'
import { Engine } from './engine'
import { shutdownOpencode } from './opencode'
import { createServer } from './server'
import { loadSettings } from './settings'

ensureEnvFile()
loadSettings()

const engine = new Engine()
engine.init()

const app = await createServer(engine)

try {
  await app.listen({ port: config.port, host: config.host })
  const url = `http://${config.host === '0.0.0.0' ? '127.0.0.1' : config.host}:${config.port}`
  console.log('')
  console.log('  ◈  Telos 守护进程已启动')
  console.log(`     终端入口   ${url}`)
  console.log(`     数据目录   ${config.home}`)
  console.log(`     工作区     ${config.workspace}`)
  console.log(`     模型       ${engine.providerName} / ${engine.model}`)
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
    void shutdownOpencode()
      .catch(() => undefined)
      .then(() => app.close())
      .then(() => process.exit(0))
  })
}
