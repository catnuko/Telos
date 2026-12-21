import { createRelayServer } from './server'

process.on('unhandledRejection', (reason) => {
  console.error('[Telos Relay] 未处理的 Promise 异常：', reason)
})
process.on('uncaughtException', (err) => {
  console.error('[Telos Relay] 未捕获的运行时异常：', err)
})

const port = Number(process.env.TELOS_RELAY_PORT ?? 8790)
const host = process.env.TELOS_RELAY_HOST ?? '0.0.0.0'
const baseDomain = (process.env.TELOS_RELAY_BASE_DOMAIN ?? 'relay.localhost').trim()
const extraDomains = (process.env.TELOS_RELAY_EXTRA_DOMAINS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
const publicScheme = process.env.TELOS_RELAY_SCHEME === 'http' ? 'http' : 'https'
const authToken = (process.env.TELOS_RELAY_AUTH_TOKEN ?? '').trim()

const app = await createRelayServer({
  baseDomain,
  extraDomains,
  publicScheme,
  authToken,
})

await app.listen({ port, host })
console.log('')
console.log('  ◈  Telos Relay 远程中继服务已启动')
console.log(`     监听地址     ${host}:${port}`)
console.log(`     泛域名后缀   *.${baseDomain} (${publicScheme})`)
console.log(`     私有鉴权口令 ${authToken ? '已启用' : '公开模式（仅凭 Ed25519 密钥指纹绑定子域名）'}`)
console.log('')

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void app.close().then(() => process.exit(0))
  })
}
