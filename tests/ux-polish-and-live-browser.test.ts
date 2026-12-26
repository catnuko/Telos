import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { parseUserAgent, resetClientsForTest } from '../src/daemon/clients'
import { config } from '../src/daemon/config'
import { Engine } from '../src/daemon/engine'
import { createServer } from '../src/daemon/server'

test('parseUserAgent accurately classifies Telos iOS app, Electron desktop, mobile Safari, and web browsers', () => {
  const iosApp = parseUserAgent(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) TelosMobile/1.0',
  )
  assert.equal(iosApp.kind, 'mobile')
  assert.equal(iosApp.os, 'iPhone')
  assert.equal(iosApp.name, 'iPhone · Telos 移动端')

  const electronMac = parseUserAgent(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6_0) AppleWebKit/537.36 Chrome/134.0.0.0 Electron/45.6.1 Safari/537.36',
  )
  assert.equal(electronMac.kind, 'desktop')
  assert.equal(electronMac.name, 'macOS · Telos 桌面端')

  const safariIphone = parseUserAgent(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
  )
  assert.equal(safariIphone.kind, 'mobile')
  assert.equal(safariIphone.name, 'iPhone · Safari')
})

test('GET /api/devices tracks connected phones/clients and DELETE /api/devices/:id revokes access until re-login', async () => {
  resetClientsForTest()
  const dir = mkdtempSync(join(tmpdir(), 'telos-devices-'))
  const prevHome = config.home
  const prevWs = config.workspace
  const prevToken = config.accessToken
  config.home = dir
  config.workspace = dir
  config.accessToken = ''

  const engine = new Engine()
  const app = await createServer(engine)

  try {
    const phoneHeaders = {
      'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 TelosMobile/1.0',
      'x-forwarded-for': '192.168.1.88',
    }
    const desktopHeaders = {
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6_0) Electron/45.6.1',
    }

    const phonePing = await app.inject({ method: 'GET', url: '/api/sessions', headers: phoneHeaders })
    assert.equal(phonePing.statusCode, 200)

    const listRes = await app.inject({ method: 'GET', url: '/api/devices', headers: desktopHeaders })
    assert.equal(listRes.statusCode, 200)
    const { devices } = listRes.json() as {
      devices: Array<{ id: string; name: string; kind: string; ip: string; isCurrent: boolean; online: boolean }>
    }
    assert.ok(devices.length >= 2)

    const phoneDev = devices.find((d) => d.kind === 'mobile')
    const desktopDev = devices.find((d) => d.kind === 'desktop')
    assert.ok(phoneDev)
    assert.equal(phoneDev!.name, 'iPhone · Telos 移动端')
    assert.equal(phoneDev!.ip, '192.168.1.88')
    assert.equal(phoneDev!.isCurrent, false)
    assert.ok(desktopDev?.isCurrent)

    // 断开该手机设备后，其后续请求返回 401，直到重新登录确认
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/devices/${phoneDev!.id}`,
      headers: desktopHeaders,
    })
    assert.equal(delRes.statusCode, 200)

    const blockedRes = await app.inject({ method: 'GET', url: '/api/sessions', headers: phoneHeaders })
    assert.equal(blockedRes.statusCode, 401)

    const relogin = await app.inject({ method: 'POST', url: '/api/auth/login', headers: phoneHeaders, payload: {} })
    assert.equal(relogin.statusCode, 200)

    const allowedAgain = await app.inject({ method: 'GET', url: '/api/sessions', headers: phoneHeaders })
    assert.equal(allowedAgain.statusCode, 200)
  } finally {
    await app.close()
    resetClientsForTest()
    config.home = prevHome
    config.workspace = prevWs
    config.accessToken = prevToken
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Live browser takeover and handback endpoints toggle controlMode cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'telos-live-browser-'))
  const prevHome = config.home
  const prevWs = config.workspace
  config.home = dir
  config.workspace = dir

  const engine = new Engine()
  const app = await createServer(engine)

  try {
    const initial = await app.inject({ method: 'GET', url: '/api/live/browser' })
    assert.equal(initial.statusCode, 200)
    assert.equal((initial.json() as { controlMode: string }).controlMode, 'agent')

    const took = await app.inject({
      method: 'POST',
      url: '/api/live/browser/action',
      payload: { action: 'takeover' },
    })
    assert.equal(took.statusCode, 200)
    assert.equal((took.json() as { controlMode: string }).controlMode, 'user')

    const back = await app.inject({
      method: 'POST',
      url: '/api/live/browser/action',
      payload: { action: 'handback' },
    })
    assert.equal(back.statusCode, 200)
    assert.equal((back.json() as { controlMode: string }).controlMode, 'agent')
  } finally {
    await app.close()
    config.home = prevHome
    config.workspace = prevWs
    rmSync(dir, { recursive: true, force: true })
  }
})

test('UI & iOS code satisfies all 7 Muse/Magpie UX refinements and Muse center-avatar AssistantSheet', () => {
  const chatTsx = readFileSync('src/web/components/Chat.tsx', 'utf8')
  const assistantSheetTsx = readFileSync('src/web/components/AssistantSheet.tsx', 'utf8')
  const settingsTsx = readFileSync('src/web/components/SettingsDialog.tsx', 'utf8')
  const liveWsTsx = readFileSync('src/web/components/LiveWorkspace.tsx', 'utf8')
  const stylesCss = readFileSync('src/web/styles.css', 'utf8')
  const iosNetSwift = readFileSync('mobile/ios/Sources/Core/TelosNetworking.swift', 'utf8')
  const iosChatSwift = readFileSync('mobile/ios/Sources/Features/Chat/ChatTabView.swift', 'utf8')

  // 1. thinking-row 对齐包裹器
  assert.match(chatTsx, /thinking-row-wrap/)
  assert.match(stylesCss, /\.thinking-row-wrap/)

  // 2. 已连接设备管理
  assert.match(settingsTsx, /已连接设备管理/)
  assert.match(settingsTsx, /\/api\/devices/)

  // 3. iOS 纯原生 SwiftUI 软键盘交互式收起 + Web visualViewport
  // The composer and conversation share the keyboard-resized VStack.
  assert.match(iosChatSwift, /VStack\(spacing: 0\) \{[^{}]*conversationStreamView[^{}]*NativeComposerBar\(/)
  assert.match(iosChatSwift, /\.scrollDismissesKeyboard\(\.interactively\)/)
  assert.match(iosNetSwift, /TelosMobile\/2\.0/)
  assert.match(stylesCss, /is-keyboard-open/)

  // 4. 非全屏圆角设置弹窗
  assert.match(stylesCss, /width:\s*min\(520px,\s*92vw\)/)

  // 5. 仿照 Muse 顶部正中常驻伴侣头像 + 点击展开助手信息页（含 5 栏菜单与浏览器卡片）
  assert.match(chatTsx, /muse-center-avatar/)
  assert.match(chatTsx, /openAssistantSheet/)
  assert.match(assistantSheetTsx, /assistant-menu-bar/)
  assert.match(assistantSheetTsx, /打开浏览器/)

  // 6. 实时浏览器视窗与接管/交还
  assert.match(liveWsTsx, /接管操作/)
  assert.match(liveWsTsx, /交还给助手/)
  const iosBrowser = readFileSync('mobile/ios/Sources/Features/Chat/LiveBrowserSheet.swift', 'utf8')
  assert.doesNotMatch(iosBrowser, /转到 Mac|mac_handoff/)
  assert.match(iosBrowser, /action: "takeover"/)
  assert.match(iosBrowser, /action: "handback"/)
  assert.match(iosBrowser, /主机正在操作，请在主机浏览器中交还/)

  // 7. Magpie 风格可折叠模型卡片
  assert.match(settingsTsx, /magpie-model-card/)
  assert.match(settingsTsx, /magpie-switch/)
})

test('iOS display settings resize only main chat and keep refresh above the model picker', () => {
  const settings = readFileSync('mobile/ios/Sources/Features/Settings/SettingsTabView.swift', 'utf8')
  const chat = readFileSync('mobile/ios/Sources/Features/Chat/ChatTabView.swift', 'utf8')
  const app = readFileSync('mobile/ios/Sources/TelosMobileApp.swift', 'utf8')
  const store = readFileSync('mobile/ios/Sources/Core/TelosStore.swift', 'utf8')
  assert.match(settings, /SettingsDestination\.appearance/)
  assert.doesNotMatch(settings + chat, /算力档位|步数上限|单轮最大|budgetPreset|maxSteps/)
  const browser = readFileSync('mobile/ios/Sources/Features/Settings/EgoBrowserSettings.swift', 'utf8')
  assert.match(browser, /status\.supported == false/)
  assert.doesNotMatch(browser, /Mac 上的|网站授权/)
  assert.match(settings, /Slider\(value: \$chatSize/)
  assert.match(settings, /恢复默认字号/)
  const avatar = readFileSync('mobile/ios/Sources/Core/CompanionAvatarView.swift', 'utf8')
  for (const view of [chat, settings]) assert.match(view, /@AppStorage\(MainChatAppearance\.avatarKey\)/)
  assert.match(settings, /Slider\(value: \$avatarDiameter, in: MainChatAppearance\.avatarRange/)
  assert.match(settings, /恢复默认头像大小.*avatarDiameter = MainChatAppearance\.defaultAvatar/)
  assert.match(settings, /CompanionAvatarView\(mood: \.idle, customImage: store\.customAvatarImage, size: avatarDiameter\)/)
  assert.match(chat, /avatarDiameter: isSideSession \? MainChatAppearance\.defaultAvatar : avatarDiameter/)
  assert.match(chat, /CompanionCenterHeaderBadge\(store: store, avatarDiameter: avatarDiameter\)/)
  assert.match(avatar, /size: avatarDiameter/)
  for (const view of [avatar, settings]) assert.match(view, /CompanionNameLabel\(name: store.assistantName, connected: store.wsConnected, avatarDiameter: avatarDiameter, baseFontSize: 12\)/)
  assert.match(avatar, /baseFontSize \* avatarDiameter \/ MainChatAppearance.defaultAvatar/)
  assert.match(avatar, /shape\.fill\(\.ultraThinMaterial\)/)
  assert.match(settings, /\.companionNameGlass\(\)/)
  assert.match(avatar, /next\.layer\.isReadyForDisplay[\s\S]*self\.displayed\?\.detach\(\)/)
  assert.match(chat, /ForEach\(Array\(segments\.enumerated\(\)\), id: \\\.offset\)/)
  assert.doesNotMatch(chat.slice(chat.indexOf('private struct RichAssistantBubble'), chat.indexOf('private struct ToolCallsGroupView')), /UUID\(\)/)
  assert.match(chat, /\.onChange\(of: update\)/)
  assert.doesNotMatch(chat, /\.onChange\(of: store\.activeMessages\.(count|last)/)
  assert.match(avatar, /\.frame\(minHeight: avatarDiameter \+ 50, alignment: \.top\)/)
  for (const view of [chat, settings]) assert.match(view, /@AppStorage\(MainChatAppearance\.sizeKey\)/)
  assert.match(chat, /guard !isSideSession, chatSize != MainChatAppearance\.standard/)
  assert.match(chat, /Text\(message\.text\)\s*\.font\(chatType\.body\)/)
  assert.match(chat, /Text\(inlineAttr\(p\)\)\s*\.font\(chatType\.body\)/)
  assert.match(chat, /\.font\(chatType\.body\)\s*\.lineLimit\(1\.\.\.6\)/)
  const section = settings.split('Section("模型选择")')[1]!.split('Toggle("启用该模型接口"')[0]!
  const button = section.indexOf('刷新可用模型列表')
  assert.ok(button >= 0 && button < section.indexOf('DiscoveredModelPickerView('))
  assert.doesNotMatch(app, /ToastCapsuleOverlay|\.overlay\(alignment: \.top\)/)
  assert.doesNotMatch(chat, /其他会话有.*等待你批准/)
  assert.match(chat, /InlineApprovalCard\(approval:/)
  assert.match(store, /guard level == "warn" \|\| level == "error"/)
  assert.match(app, /\.safeAreaInset\(edge: \.bottom[^]*InlineIssue\(issue:/)
})
