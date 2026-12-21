import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { config } from '../src/daemon/config'
import { Engine } from '../src/daemon/engine'
import { toAnthropicMessages, toOpenAiMessages } from '../src/daemon/provider'
import { createServer } from '../src/daemon/server'
import { loadSettings, saveSettings } from '../src/daemon/settings'
import { EventStore } from '../src/daemon/store'
import { isSealedSecret, resetVaultCache, sealSecret, unsealSecret } from '../src/daemon/vault'
import { encodeQrMatrix } from '../src/web/qr'

test('vault encrypts secrets with AES-256-GCM and never writes plaintext keys to settings.json', () => {
  const dir = mkdtempSync(join(tmpdir(), 'telos-vault-'))
  const prevHome = config.home
  const prevModels = config.models
  const prevToken = config.accessToken
  const prevBackend = process.env.TELOS_VAULT_BACKEND
  process.env.TELOS_VAULT_BACKEND = 'file'
  config.home = dir
  resetVaultCache()

  try {
    const sealed = sealSecret('sk-super-secret-key-999', dir)
    assert.equal(isSealedSecret(sealed), true)
    assert.ok(!sealed.includes('sk-super-secret-key-999'))
    assert.equal(unsealSecret(sealed, dir), 'sk-super-secret-key-999')

    // 兼容旧版明文迁移
    assert.equal(unsealSecret('legacy-plain-key', dir), 'legacy-plain-key')

    saveSettings({
      models: [
        {
          name: 'Test GPT',
          protocol: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-never-plaintext-on-disk',
          model: 'gpt-4o-mini',
          tier: 'fast',
          enabled: true,
        },
      ],
      accessToken: 'my-phone-passcode-888',
    })

    const rawFile = readFileSync(join(dir, 'settings.json'), 'utf8')
    assert.ok(!rawFile.includes('sk-never-plaintext-on-disk'), 'API key must be encrypted on disk')
    assert.ok(!rawFile.includes('my-phone-passcode-888'), 'accessToken must be encrypted on disk')
    assert.match(rawFile, /enc:v1:/)

    config.models = []
    config.accessToken = ''
    loadSettings()
    assert.equal(config.models[0]?.apiKey, 'sk-never-plaintext-on-disk')
    assert.equal(config.accessToken, 'my-phone-passcode-888')
  } finally {
    config.home = prevHome
    config.models = prevModels
    config.accessToken = prevToken
    if (prevBackend === undefined) delete process.env.TELOS_VAULT_BACKEND
    else process.env.TELOS_VAULT_BACKEND = prevBackend
    resetVaultCache()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('multimodal attachments upload, serve, and format natively for OpenAI & Anthropic vision APIs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'telos-mm-'))
  const prevHome = config.home
  const prevWorkspace = config.workspace
  const prevToken = config.accessToken
  config.home = dir
  config.workspace = dir
  config.accessToken = ''

  const store = new EventStore(join(dir, 'events.jsonl'), join(dir, 'snapshot.json'))
  const engine = new Engine(store)
  const app = await createServer(engine)

  try {
    const tinyPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    const upImg = await app.inject({
      method: 'POST',
      url: '/api/attachments',
      payload: { name: 'shot.png', mimeType: 'image/png', dataBase64: `data:image/png;base64,${tinyPngB64}` },
    })
    assert.equal(upImg.statusCode, 201)
    const imgAtt = upImg.json() as { id: string; kind: string; workspacePath: string; url: string }
    assert.equal(imgAtt.kind, 'image')
    assert.ok(imgAtt.workspacePath.startsWith('.telos-uploads/'))

    const fetched = await app.inject({ method: 'GET', url: imgAtt.url })
    assert.equal(fetched.statusCode, 200)
    assert.equal(fetched.headers['content-type'], 'image/png')

    const oa = toOpenAiMessages([
      {
        role: 'user',
        content: '这张图里有什么？',
        attachments: [
          {
            id: imgAtt.id,
            name: 'shot.png',
            mimeType: 'image/png',
            size: 68,
            kind: 'image',
            workspacePath: imgAtt.workspacePath,
            imageBase64: tinyPngB64,
          },
        ],
      },
    ])
    const oaContent = oa[0]?.content as Array<{ type: string; image_url?: { url: string } }>
    assert.equal(Array.isArray(oaContent), true)
    assert.equal(oaContent[1]?.type, 'image_url')
    assert.ok(oaContent[1]?.image_url?.url.startsWith('data:image/png;base64,'))

    const ant = toAnthropicMessages([
      {
        role: 'user',
        content: '解释下图片',
        attachments: [
          {
            id: imgAtt.id,
            name: 'shot.png',
            mimeType: 'image/png',
            size: 68,
            kind: 'image',
            workspacePath: imgAtt.workspacePath,
            imageBase64: tinyPngB64,
          },
        ],
      },
    ])
    const antBlocks = ant.messages[0]?.content as Array<{ type: string; source?: { type: string; media_type: string } }>
    assert.equal(antBlocks[0]?.type, 'image')
    assert.equal(antBlocks[0]?.source?.type, 'base64')
    assert.equal(antBlocks[0]?.source?.media_type, 'image/png')
  } finally {
    await app.close()
    config.home = prevHome
    config.workspace = prevWorkspace
    config.accessToken = prevToken
    rmSync(dir, { recursive: true, force: true })
  }
})

test('one-time phone pairing code issues HttpOnly session cookie once and expires after single use', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'telos-pair-'))
  const prevHome = config.home
  const prevWorkspace = config.workspace
  const prevToken = config.accessToken
  config.home = dir
  config.workspace = dir
  config.accessToken = 'pair-secret-2026'

  const store = new EventStore(join(dir, 'events.jsonl'), join(dir, 'snapshot.json'))
  const engine = new Engine(store)
  const app = await createServer(engine)

  try {
    const mint = await app.inject({
      method: 'POST',
      url: '/api/auth/pair-code',
      headers: { authorization: 'Bearer pair-secret-2026' },
    })
    assert.equal(mint.statusCode, 200)
    const pair = mint.json() as { code: string; endpoints: Array<{ pairUrl: string }> }
    assert.ok(pair.code.length >= 16)
    assert.ok(pair.endpoints.length >= 1)

    const mat = encodeQrMatrix(pair.endpoints[0]!.pairUrl)
    assert.ok(mat.length >= 21 && mat.length === mat[0]?.length)

    const scan1 = await app.inject({ method: 'GET', url: `/pair?code=${pair.code}` })
    assert.equal(scan1.statusCode, 302)
    assert.equal(scan1.headers.location, '/')
    const cookie = String(scan1.headers['set-cookie'] ?? '')
    assert.match(cookie, /telos_session=/)
    assert.match(cookie, /HttpOnly/)

    const authed = await app.inject({
      method: 'GET',
      url: '/api/sessions',
      headers: { cookie: cookie.split(';')[0]! },
    })
    assert.equal(authed.statusCode, 200)

    const scan2 = await app.inject({ method: 'GET', url: `/pair?code=${pair.code}` })
    assert.equal(scan2.statusCode, 400)
  } finally {
    await app.close()
    config.home = prevHome
    config.workspace = prevWorkspace
    config.accessToken = prevToken
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Docker one-click deployment files exist and define healthcheck & persistent volumes', () => {
  assert.equal(existsSync('Dockerfile'), true)
  assert.equal(existsSync('docker-compose.yml'), true)
  assert.equal(existsSync('.dockerignore'), true)
  const dockerfile = readFileSync('Dockerfile', 'utf8')
  const compose = readFileSync('docker-compose.yml', 'utf8')
  assert.match(dockerfile, /HEALTHCHECK/)
  assert.match(dockerfile, /TELOS_HOST=0\.0\.0\.0/)
  assert.match(compose, /telos_home:\/data\/home/)
  assert.match(compose, /telos_workspace:\/data\/workspace/)
})

test('UI retains assistant view only, single bottom-left settings button, and standalone mobile pairing menu', () => {
  assert.equal(existsSync('src/web/components/Aside.tsx'), false)
  assert.equal(existsSync('src/web/components/StatusBar.tsx'), false)

  const storeSrc = readFileSync('src/web/store.ts', 'utf8')
  assert.doesNotMatch(storeSrc, /ViewMode|developer/)
  assert.match(storeSrc, /'mobile'/)

  const sidebarSrc = readFileSync('src/web/components/Sidebar.tsx', 'utf8')
  assert.doesNotMatch(sidebarSrc, /side-foot-links|开发者视图|手机扫码 \/ 局域网/)
  assert.match(sidebarSrc, /<strong>设置<\/strong>/)

  const settingsSrc = readFileSync('src/web/components/SettingsDialog.tsx', 'utf8')
  assert.doesNotMatch(settingsSrc, /开发者视图/)
  assert.match(settingsSrc, /id:\s*'mobile',\s*label:\s*'移动端'/)
  const workspaceIdx = settingsSrc.indexOf("section === 'workspace'")
  const mobileIdx = settingsSrc.indexOf("section === 'mobile'")
  const qrIdx = settingsSrc.indexOf('一键局域网 &amp; 手机扫码配对')
  assert.ok(workspaceIdx > 0 && mobileIdx > workspaceIdx && qrIdx > mobileIdx)
  // 模型选择必须是下拉框 (<select>) + 「获取模型」按钮，不再使用纯字符串 <input> 输入模型名
  assert.match(settingsSrc, /获取模型/)
  assert.match(settingsSrc, /aria-label="选择模型"/)
  assert.doesNotMatch(settingsSrc, /模型名（Model ID）/)
})

test('Muse-style animated dolphin companion assets and 5-mood state machine are bundled cleanly', () => {
  for (const file of [
    'public/mascot/avatar.webp',
    'public/mascot/idle.mp4',
    'public/mascot/thinking.mp4',
    'public/mascot/talking.mp4',
    'public/mascot/happy.mp4',
    'public/mascot/sleeping.mp4',
    'assets/icon.icns',
    'assets/icon.ico',
    'assets/icon.png',
  ]) {
    assert.equal(existsSync(file), true, `Missing companion asset: ${file}`)
  }

  const companionSrc = readFileSync('src/web/components/Companion.tsx', 'utf8')
  for (const mood of ['idle', 'thinking', 'talking', 'happy', 'sleeping']) {
    assert.match(companionSrc, new RegExp(`'${mood}'`))
  }
  const chatSrc = readFileSync('src/web/components/Chat.tsx', 'utf8')
  assert.match(chatSrc, /TelosCompanion/)
})
