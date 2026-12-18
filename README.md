# Telos

**可自托管的个人 AI 助手：一个守护进程，统一资源池，多种终端。**

Telos 把模型、本机命令行（极简 `bash`）、浏览器、已学工作流技能、后台定时任务、外部 MCP 服务与远程设备全部抽象为**统一资源池（Resource Pool）**。你只管在桌面、浏览器或手机上自然交代事情，主控模型根据任务难度与预算档位，自主决定调哪个模型、分多少步数与 token、何时派发给执行者去跑。

> 名字取自希腊语 τέλος：目的、终点。任务有目的，执行有终点。

```text
┌────────────┐  ┌────────────┐  ┌────────────┐  ┌────────────┐
│  macOS /   │  │  浏览器     │  │  iOS /     │  │  CLI 终端  │
│ Windows 端 │  │  Web 终端   │  │ Android 端 │  │            │
└─────┬──────┘  └─────┬──────┘  └─────┬──────┘  └─────┬──────┘
      └───────────────┴───────┬───────┴───────────────┘
                   HTTP + WebSocket + SSE
                              │
                ┌─────────────▼─────────────┐
                │        Telos daemon        │
                │  事件日志（唯一真相）        │
                │  会话 / 事务 / 分层记忆     │
                │  后台 Cron 定时调度器       │
                │  主控 Dispatcher（动态配额） │
                └─────────────┬─────────────┘
                              │ 统一资源池（Resource Pool）
        ┌──────────┬──────────┼──────────┬──────────┐
        ▼          ▼          ▼          ▼          ▼
   OpenAI /     极简单 bash  本机无头     已学流程    外部 MCP /
  Anthropic     执行者       浏览器      Skills     远程设备
   多模型池     (res-bash)   (Chrome)
```

## 核心特性

1. **事件日志是唯一真相**：每次状态变更追加一条事件，重启自动重放恢复；会话、事务、资源池、定时任务与审批状态全部保存在守护进程中，关掉窗口任务照跑。
2. **原生双协议多模型池**：内置 OpenAI 兼容（`/chat/completions`）与 Anthropic 兼容（`/v1/messages`）流式与工具调用实现，支持同时挂载快速 / 均衡 / 强力多档模型，无需依赖任何第三方 CLI 代理内核。
3. **模型自主资源调度与预算保护**：支持一键切换 `省钱 / 均衡 / 全力` 三档预算；主控在 `delegate_task` 时可动态选择模型档位、最大步数与 token 上限并给出调度理由，超预算自动触发人工审批。
4. **极简单 `bash` 执行者 + 零依赖扩展资源**：
   - `res-bash`：将本机文件、代码、系统操作收口为单一 `bash` 工具，让模型直接组合系统命令完成复杂工作。
   - `res-browser`：自动探测本机 Chrome / Edge / Chromium 提供网页访问与全页截图，不捆绑数百 MB 浏览器二进制。
   - **后台 Cron 定时任务**：标准 5 字段 cron 表达式持久化在事件日志中，重启自动恢复定时触发。
   - **外部 MCP & 远程设备**：支持 Streamable HTTP JSON-RPC 2.0，一键探测并挂载外部服务与远程主机/手机节点。
5. **大众化默认视图 + 开发者视图**：默认以「大众个人助手」界面呈现（新手引导卡、内联预算切换、自然语言步骤说明），底部状态栏可随时一键切换为开发者视图。

## 快速开始

需要 Node.js ≥ 22 和 pnpm：

```bash
pnpm install
cp .env.example .env      # Windows: copy .env.example .env
pnpm dev                  # 守护进程 :8787 + 前端 :5173
```

打开浏览器访问 `http://localhost:5173`，点击引导卡即可添加 OpenAI 或 Anthropic 兼容模型接口（支持一键套用 OpenAI、Anthropic、DeepSeek、OpenRouter 等模板）。

生产模式：

```bash
pnpm build                # 前端 -> dist/web，守护进程 -> dist/daemon.js
pnpm start                # 默认监听 http://localhost:8787
```

CLI 终端（与桌面 / 手机接入同一个守护进程）：

```bash
pnpm cli -- send "帮我整理一下工作区里最近修改的文件"
pnpm cli -- tasks
pnpm cli -- status
```

## 桌面端（macOS / Windows）

桌面端使用 Electron 封装本机守护进程与 Web 终端：
- 启动时自动检测同端口是否已有健康守护进程，避免重复打开冲突；
- macOS 下关闭窗口默认保留后台守护进程与定时任务（点击 Dock 重新打开，⌘Q 彻底退出），并自动补齐 Homebrew/本地 CLI 的 `PATH` 以便 `bash` 工具直接调用本机开发工具。

```bash
pnpm dev:desktop          # daemon watch + Vite HMR + Electron
pnpm build:desktop        # 编译 web、daemon 与 Electron 主进程
pnpm package:mac          # macOS 未签名 DMG（release/Telos-<ver>-<arch>.dmg）
pnpm package:win          # Windows x64 NSIS 安装包 + 便携版 ZIP
```

macOS 安装未签名 DMG 后若系统 Gatekeeper 拦截，可执行：

```bash
xattr -dr com.apple.quarantine /Applications/Telos.app
```

## Docker 一键部署（NAS / 云服务器自托管）

仓库内置多阶段 `Dockerfile` 与 `docker-compose.yml`（含数据持久化卷与 `/api/health` 健康检查）：

```bash
TELOS_ACCESS_TOKEN=你的访问口令 docker compose up -d
```

打开 `http://<服务器IP>:8787` 输入口令即可使用，数据持久化在 `telos_home` 与 `telos_workspace` 两个 Docker Volume 中。

## 移动端（iOS PWA 免自签 / 扫码配对 / 原生外壳）

- **最推荐（免自签，永不过期）**：在桌面端打开 **设置 → 预算与审批 → 一键局域网 & 手机扫码配对**，一键开启局域网并生成 **5 分钟单次有效配对二维码**；iPhone 相机扫码即可自动免输口令解锁，再点 Safari 底部「**分享 → 添加到主屏幕**」即可获得无地址栏的全屏 PWA 独立应用体验。
- **原生外壳（`mobile/`）**：提供轻量 iOS（SwiftUI + WKWebView）与 Android（WebView + WindowInsets）原生外壳，直接连接本机或自托管 HTTPS 上的 Telos 守护进程（默认端口 `8787`），与桌面端共享全部会话、记忆与定时任务。

- **iOS 模拟器**：`cd mobile/ios && ./build-install.sh`（需 Xcode 与 `xcodegen`）
- **Android**：`cd mobile/android && ./build.sh`（需 JDK 17 与 Android SDK 35；模拟器执行 `adb reverse tcp:8787 tcp:8787` 后直连 `http://localhost:8787`）

详见 [`mobile/README.md`](mobile/README.md)。

## 目录结构

```text
src/
  shared/protocol.ts      全终端共享协议（事件、实体、资源池、定时任务 DTO）
  daemon/
    main.ts               守护进程入口
    config.ts             配置、预算档位、模型池与外部服务持久化
    store.ts              追加写事件日志 + 内存投影 + 快照压缩
    provider.ts           OpenAI / Anthropic 兼容流式与工具调用客户端
    engine.ts             会话、事务、资源池、动态调度与审批引擎
    tools.ts              主控调度工具与极简 bash / browser / mcp 工具实现
    browser.ts            零依赖系统 Chrome/Edge/Chromium 无头浏览器适配
    scheduler.ts          5 字段 Cron 后台定时任务调度器
    mcp-client.ts         Streamable HTTP 外部 MCP / 远程设备客户端
    memory.ts             分层记忆与反思进化
    server.ts             REST + WebSocket + SSE + 静态资源托管
  web/                    React 响应式 Web 终端（桌面 + 移动端）
  cli/                    极薄 CLI 终端
desktop/                  Electron 桌面壳（主进程、守护进程托管、预加载）
mobile/                   iOS 与 Android 原生外壳
tests/                    核心单元测试（Provider、资源调度、定时任务、浏览器、MCP、脚本）
```

## 安全与边界

- **安全凭证存储库**：所有模型 API Key、外部 MCP Bearer Token 与远程访问口令均使用 **AES-256-GCM** 加密落盘，不再明文存入 `settings.json`；主密钥在 macOS 上自动托管至系统钥匙串（Keychain），Windows 上使用 DPAPI，Linux / Docker 下支持 `TELOS_VAULT_KEY` 环境变量或 `0600` 权限本机主密钥文件。
- **多模态附件隔离**：上传的图片与文档（≤ 10 MB）统一落盘在工作区 `.telos-uploads/` 下并受口令保护；图片原生透传给 OpenAI / Anthropic 视觉模型，文档路径自动交给执行者分析。
- **局域网与远程访问保护**：默认仅监听本机回环；支持一键开启局域网访问并生成 5 分钟单次有效的手机配对二维码（签发 30 天 `HttpOnly` Cookie，不把长期口令放进二维码）。外网访问建议配合 Tailscale / Caddy 等 HTTPS 反向代理。
- `bash` 执行与超预算升级默认可设为人工审批模式（`ask`），审批卡片会实时同步到桌面、浏览器与手机端。

## 许可证

本项目采用 [Apache License 2.0](LICENSE)。
