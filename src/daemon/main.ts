import { config, ensureEnvFile } from './config'
import { Engine } from './engine'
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
  console.error('启动失败：', err)
  process.exit(1)
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void app.close().then(() => process.exit(0))
  })
}
