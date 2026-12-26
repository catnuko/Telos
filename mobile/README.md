# Telos 移动端客户端（双模纯原生 SwiftUI iOS + Jetpack Compose Android）

Telos 移动端采用 **「手机免电脑独立运行 + 连电脑满血进化 + 多端双向无感同步」** 的双模原生架构：

- **模式一：手机本机独立运行（免装电脑服务端）**  
  打开 iPhone 客户端无需绑定电脑，内置纯 Swift 轻量 Agent 引擎（`LocalStandaloneEngine`）即可直接连接 OpenAI / Anthropic / 局域网网关（如 Ollama / LM Studio / 聚合网关）进行流式对话、维护本地 Markdown 人格与人际记忆、追踪事务、通过对话动态沉淀资源、抓取网页并调用云端 Streamable HTTP MCP 连接器。
- **模式二：扫码连主电脑满血升级（多台电脑皆可作为资源协同）**  
  随时扫码接入 macOS / Windows / Linux / Docker 上的 Telos 守护进程，按 **局域网直连（LAN） → Tailscale → 公网 HTTPS 隧道 → Telos Relay 远程中继** 四级自动优选与无感热切，瞬间解锁宿主电脑终端编译、本地文件系统、**Ego Lite (macOS) 实时浏览器触控接管** 与 **24×7 Cron 后台定时任务**。
- **双向无感延续（Continuity Sync）**  
  连上电脑时，客户端自动将电脑已配好的模型网关（若电脑填的是本机 `localhost` 回环网关，同步到手机时会自动智能改写为宿主电脑局域网 IP）与加密密钥安全同步至 iOS 系统 Keychain，并持续镜像会话历史、记忆文件、事务、动态资源与定时计划。**断开电脑切回手机后数据完整保留、绝不重置为空**（仅对依赖电脑终端/浏览器的项清晰标注「需连电脑」），在手机独立模式下新增的对话、记忆与资源也会在重连电脑时自动增量合并回主机。

---

## 1. iOS 客户端亮点（100% 纯 Swift + SwiftUI + Liquid Glass）

`mobile/ios` 采用 **100% 纯苹果原生 SwiftUI（iOS 17.0+ `@Observable`，在 iOS 26+ 原生启用 Liquid Glass 液态玻璃折射材质）** 构建，零 `WKWebView` 依赖：

- **灵动伴侣与无遮挡状态胶囊**：主聊界面居中展示五态情绪伴侣形象，名字胶囊独立位于形象正下方并前置连接指示灯（`● 昵称`：绿色代表已连主电脑，灰色代表手机独立运行）；轻点形象呼出 **5-Tab 助手主页**（`处理的事情` · `审批的记录` · `浏览器界面` · `定时任务` · `助手的记忆`）。
- **平推式并排工作区与原生手势**：屏幕左缘右滑平推展开 `主聊 + 独立旁聊列表`，交互式下拉自然收起键盘，底部采用极简无字图标四栏导航（**对话 · 事务 · 资源 · 设置**）。
- **聊天流原生 Generative UI 小卡片**：在对话消息流内原生渲染可交互的 **动态资源确认/开关/编辑小卡片**、**事务进度小卡片**、**定时任务小卡片** 与 **`render_ui_card` 通用动态卡片**。
- **开放式动态资源库**：初始干净为空，既可在对话中由助手感知询问后一键沉淀，也可点搜索框右侧 `+` 手动添加单元模型、加密 API Key、远程电脑设备、技能 SOP 或任意自定义分类资源。
- **精简四行设置中心**：浓缩为 **主机与连接**（独立/连主机切换与扫码配对）、**模型接口**、**连接器**（支持搜索框右侧 `+` 自定义扩展与一键添加常用 MCP 连接器预设）与 **预算与安全护栏**。

### iOS 模拟器一键构建运行

前置依赖：Xcode 与 `xcodegen`（`brew install xcodegen`）。

```sh
cd mobile/ios
./build-install.sh
```

### iOS 真机无线编译与签名安装

在 `mobile/ios/.env.local`（已被 Git 忽略，切勿提交仓库）中填入你的个人 Apple 开发者 Team ID：

```sh
DEVELOPMENT_TEAM=你的AppleTeamID
PRODUCT_BUNDLE_IDENTIFIER=ai.telos.mobile
```

将 iPhone 与 Mac 置于同一局域网（或通过数据线连接）并保持解锁后运行：

```sh
./mobile/ios/install-device.sh
```

---

## 2. 电脑守护进程配对说明（可选扩展）

当你希望让手机客户端连接主力电脑以获得终端编译、实时浏览器（内置 Moli 或 Mac 上的 Ego Lite）与后台常驻调度能力时，在电脑上打开桌面端 `Telos.app` 或启动守护进程（默认监听 `8787` 端口）：

```sh
pnpm build && pnpm start
```

在电脑端 **「设置 → 移动端连接」** 点击生成一次性 **全通道智能配对二维码**，使用 iPhone 客户端内 **「设置 → 主机与连接 → 扫码连接主机」** 扫描即可完成绑定与网关/历史自动同步。

---

## 3. Android 纯原生客户端（100% Kotlin + Jetpack Compose）

`mobile/android` 已全面升级为 **100% 纯原生 Kotlin + Jetpack Compose（Material 3）** 客户端，与 `mobile/ios` 保持 **1:1 界面风格、交互架构与双模能力对齐**（零 WebView）：

- **1:1 还原 iOS 界面与毛玻璃质感**：支持晴空雾蓝浅色 / 深海雾蓝暗色双主题与通透玻璃卡片/胶囊材质、底部极简无字图标四栏导航（**对话 · 事务 · 资源 · 设置**）、顶部居中五态循环动画伴侣头像与无遮挡 `● 昵称` 状态胶囊、手势平推并排主聊/旁聊工作区、**5-Tab 助手主页** 与聊天流原生 **Generative UI** 交互小卡片。
- **完整双模引擎（免电脑独立运行 + 连主机双向无感同步）**：内置纯 Kotlin 本机 Agent 引擎（`LocalStandaloneEngine`，支持直连 OpenAI / Anthropic / 局域网模型网关 SSE 流式对话、本地 Markdown 记忆档案、开放式动态资源库、`web_fetch` 与 Streamable HTTP MCP 连接器）、Android Keystore（`EncryptedSharedPreferences`）加密凭据库、内置 CameraX + ZXing 无 GMS 依赖二维码扫描与配对码生成，以及四级路由热切（LAN → Tailscale → 公网 HTTPS 隧道 → Telos Relay）。

### Android APK 一键构建与安装

前置依赖：JDK 17、Android SDK Platform 35、Android Build Tools 35.0.0。

```sh
cd mobile/android
./build.sh
```

构建产物位于 `mobile/android/app/build/outputs/apk/debug/app-debug.apk`。连接安卓真机（开启 USB 调试）或模拟器后，可直接执行安装：

```sh
adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

> **网络说明**：`TelosUrlPolicy` 严格仅允许对本机回环 / 局域网私网 / Tailscale 放行明文 HTTP，公网地址强制要求 HTTPS。模拟器也可通过 `adb reverse tcp:8787 tcp:8787` 直连宿主电脑。


[浏览器模式与部署](../docs/ego-lite.md)
