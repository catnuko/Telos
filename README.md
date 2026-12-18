# Telos

**一个本地优先的 agent harness：一个守护进程，多种终端。**

Telos 把「聊天入口 / 任务 / 资源」三件事收进一个可以被程序验证的核心里：守护进程持有全部状态与执行能力，web、CLI、未来的 IM 机器人都只是接进同一条事件流的终端。

> 名字取自希腊语 τέλος：目的、终点。任务有目的，执行有终点。
>
> 为什么是这样一个东西、为什么这样切，见 [docs/positioning.md](docs/positioning.md)。

```text
┌──────────┐  ┌──────────┐  ┌────────────┐
│ web 终端  │  │ CLI 终端  │  │ 未来：IM/手机 │
└────┬─────┘  └────┬─────┘  └─────┬──────┘
     └─────────────┼──────────────┘
              HTTP + WS/SSE（同一份协议）
                   │
        ┌──────────▼───────────┐
        │      Telos daemon     │
        │  事件日志（唯一真相）    │
        │  任务库 / 资源库 / 会话  │
        │  主控 dispatcher       │
        │  worker 执行器 + 工具   │
        └──────────┬───────────┘
                   │
             本地工作区 / 文件 / shell
```

## 为什么不是又一个聊天壳

大多数「agent 前端」把状态放在浏览器里，刷新即失忆；或者把执行塞进请求生命周期，断线即中断。Telos 的三条硬约束：

1. **事件日志是唯一真相。** 每次状态变更追加一条事件，重启后重放恢复；任务库、资源库、时间线都是投影，不存在「前端自己维护一份」。
2. **执行属于守护进程，不属于终端。** 关掉浏览器，任务照跑；换个终端接上，看到的是同一个世界。
3. **主控不干活。** 主控只有任务与派发两类工具；读写文件、跑命令、抓网页全部下放给拥有独立上下文的 worker。这是刻意的「无能」，避免上下文被噪声淹没。

## 快速开始

需要 Node.js ≥ 22 和 pnpm。

```bash
pnpm install
cp .env.example .env      # Windows: copy .env.example .env
pnpm dev                  # 守护进程 :8787 + 前端 :5173
```

打开 <http://127.0.0.1:5173>。

默认什么都不配也能起 daemon，但**发消息会被拒绝**——它需要一个能干活的执行内核。设置页只有三栏：执行内核（含模型下拉）、工作区与审批、关于。

只有一套模型：主控和执行者都跑在 opencode 上。主控拿不到读写文件的工具，它调的是 Telos 自己的六个调度工具（建任务 / 更新任务 / 列任务 / 列资源 / 派活 / 读技能），这些工具通过本地 MCP 暴露给 opencode。模型从执行内核自己报的清单里选（`opencode models`），不填 API Key。

这样比内置一个 mock 好：你看到的状态就是真实状态，不存在"看起来在干活，其实是假循环"。

### 执行内核：ACP / opencode

真正干活的那层整段交给本地 opencode：

```bash
pnpm add -D opencode-ai          # 装本地 opencode（自带免费模型）
TELOS_OPENCODE_MODEL=opencode/big-pickle
```

daemon 通过 **ACP（Agent Client Protocol）** 与 `opencode acp` 子进程通信，而不是 spawn 一行命令读 stdout。区别在于：工具调用、会话续接、取消、权限请求都是协议消息，因此界面上的工具卡片是内核真实执行的动作，同一个会话的第二个任务也能接上上一轮的执行上下文。

- 会话按 Telos 的 `sessionId` 复用，记录落在 `~/.telos/acp/sessions/`。
- 取消走 ACP `session/cancel`，不杀进程。
- 权限默认 `approve-reads`：读文件不问，写文件/执行命令会弹 Telos 的审批卡片；设置里可以改成全放行或全拒。
- 没装 opencode 时任务直接失败并提示去设置页安装，不会退回 npx 静默下载。

### 主控怎么拿到工具

主控那一轮由 opencode 会话执行，Telos 只提供工具，自己不再跑 LLM 循环：

```
opencode（主控会话 main-<sessionId>）
   │  stdio JSON-RPC（MCP）
   ▼
dist/mcp-server.js  ──HTTP + 一次性 token──▶  daemon /internal/mcp/call
                                                  │
                                            execTool（审批 / 事件 / 任务库）
```

- 模型是 `provider/model`，下拉框的选项来自 `opencode models`；换模型会重建 runtime，只影响之后的任务。

- MCP 只挂在主控会话上；worker 会话（`worker-<sessionId>`）不挂，否则执行者能自己建任务、自己派活，递归失控。
- `acpx` 的 `mcpServers` 支持按 `sessionKey` 解析，所以不需要为 worker 另起一个 runtime。
- 工具卡片由 daemon 在处理 MCP 请求时落库（带真实入参与结果）；opencode 侧上报的同名 ACP 事件会被过滤掉，不会出现两张卡片。



生产模式：

```bash
pnpm build     # 前端 -> dist/web，守护进程 -> dist/daemon.js
pnpm start     # http://127.0.0.1:8787
```

## macOS 桌面端（未签名 DMG）

需要 macOS、Node.js ≥ 22 和 pnpm：

```bash
pnpm install
pnpm package:mac
```

默认构建当前 Mac 架构的 DMG（Apple Silicon 为 arm64，Intel 为 x64）。Intel 版本需在 Intel Mac 上执行同一条命令。

产物位于 `release/Telos-0.1.0-arm64.dmg` 或 `release/Telos-0.1.0-x64.dmg`。
未签名，也不做公证，不需要 Apple Developer 证书。由于系统 Gatekeeper 会拦截未签名应用，安装后若提示“已损坏/无法验证开发者”，请在终端执行：

```bash
xattr -dr com.apple.quarantine /Applications/Telos.app
```

然后再打开应用。也可以先在「系统设置 → 隐私与安全性」中选择「仍要打开」。仅对从可信来源取得的安装包这样做。

应用把数据放在 `~/Library/Application Support/Telos/`，默认工作区是 `~/Documents/Telos/`。
opencode 不内置；首次在设置页点击「安装」，桌面端会下载对应架构的 macOS 版本并校验 SHA256。

## Windows 桌面端

需要 Node.js ≥ 22 和 pnpm。桌面端使用 Electron，本地打包，不依赖 GitHub Actions。

```bash
pnpm install
pnpm dev:desktop   # daemon watch + Vite HMR + Electron 主进程热重启
pnpm build:desktop # 构建 web、daemon、MCP 桥和 Electron 主进程
pnpm package:win   # 生成 Windows x64 NSIS 安装包和便携版 ZIP
```

- NSIS 安装包：`release/Telos-0.1.0-setup.exe`
- 便携版 ZIP：`release/Telos-0.1.0-win64.zip`（解压后运行 `Telos.exe`）
- 当前安装包未做代码签名，部分 Huorong HIPS 环境会拦截 NSIS 临时解压；遇到此问题可先用便携版 ZIP。
- 用户数据：`%APPDATA%/Telos/`
- 默认工作区：`~/Documents/Telos/`
- 打包版不要求用户安装 Node.js 或 pnpm。
- opencode 不内置；在桌面端设置页可下载 Windows 版，或选择已有的 `opencode.exe`。

## Freehand 上游与插件

`freehand/` 是独立的 Microsoft FreeHand 上游快照，不与 Telos 的 TypeScript daemon 共用运行时。Freehand 核心默认只向模型提供上游的 `bash` 工具；额外工具通过本地显式启用的 Python 插件扩展，不自动下载。

- 上游提交和归档校验值固定在 `freehand-upstream.lock.json`。
- Telos 对 Freehand 的插件适配作为 `patches/freehand/` 中可审阅的补丁系列维护，不再散落修改上游快照。
- `python3 scripts/freehand_sync.py --check` 验证锁定基线、补丁重放及工作区一致性。
- `python3 scripts/freehand_sync.py --prepare <commit-sha>` 在临时目录预演上游更新，不覆盖当前工作区。
- 插件只在 `~/.freehand/plugins/enabled.json` 明确列出时加载；插件与 Freehand 运行在同一权限边界，不是沙箱。详见 [`freehand/docs/plugins.md`](freehand/docs/plugins.md)。

## 移动端模拟器

`mobile/` 提供复用 Freehand 原生 Web 界面的 iOS / Android 外壳，不复制 agent 执行内核。先在本机运行 `uv run freehand web --port 8765 --no-open`，再把输出的完整本机 URL（含访问 token）填入 app。当前只支持连接回环地址，面向 iOS / Android 模拟器，不开放 Freehand 服务到局域网。

- iOS：`cd mobile/ios && ./build-install.sh`，生成模拟器 app 并安装启动到已启动的模拟器。
- Android：需 JDK 17、Android SDK Platform 35 和 Build Tools 35.0.0；配置 `JAVA_HOME` / `ANDROID_HOME` 后执行 `cd mobile/android && ./build.sh`。
- Android emulator 需运行 `adb reverse tcp:8765 tcp:8765` 将本机端口转发到宿主服务。详见 [`mobile/README.md`](mobile/README.md)。
- 界面适配手机：安全区（刘海/home 条）、软键盘不遮挡输入框、触控热区 ≥ 40px、触屏字号 ≥ 16px，均由 `patches/freehand/0002-mobile-ui-adaptation.patch` 与两端外壳共同保证，并有浏览器回归测试 `freehand/tests/test_web_mobile.py`。

第二个终端（证明「一个 daemon，多种终端」）：

```bash
pnpm cli -- send "看一下工作区里有什么"
pnpm cli -- tasks
pnpm cli -- status
```

## 界面

三栏，一屏之内回答三个问题：**我在跟谁说话、活干到哪了、手里有什么牌。**

- **左：会话**。每个会话是一个连续上下文；标题取首条消息，按更新时间倒序。
- **中：会话框**。消息、工具调用、审批请求按事件序号排成一条时间线。工具调用折叠成一行（名称 + 摘要 + 耗时），点开看入参和结果；worker 的消息缩进显示，不污染主控的叙述。
- **右：任务库 / 资源库**。任务按状态分组，阻塞的任务显示卡点原因；资源按类型分组，显示在线状态、工具画像、是否需要批准。
- **底：状态栏**。守护进程连接、模型、批准策略、运行中的任务数、工作区路径。

设计取向是「仪表盘」而不是「聊天 App」：低饱和深色底、单一琥珀色强调、等宽字体承担所有 id 与数值、细发丝分隔线。颜色只用来表达状态（执行中/阻塞/完成），不用来装饰。

## 目录

```text
src/
  shared/protocol.ts     终端与守护进程之间唯一的契约（事件、实体、DTO）
  daemon/
    main.ts              启动入口
    config.ts            .env 与路径
    store.ts             追加写事件日志 + 投影 + 快照压缩
    engine.ts            会话、任务、资源、运行器、派发、审批
    provider.ts          planner（OpenAI 兼容流式）+ 执行内核路由
mcp.ts               主控 MCP 的 daemon 侧（token / 按会话挂载 / 工具清单）
../mcp/main.ts       MCP stdio 桥：opencode 的工具调用转发回 daemon
    prompts.ts           主控 / 执行者人格
    tools.ts             主控工具（5 个）与 worker 工具（5 个）
    server.ts            REST + WebSocket + SSE + 静态资源
  web/                   React 终端
  cli/                   极薄 CLI 终端（只用 HTTP + SSE）
docs/positioning.md       定位与设计思路（先读这份）
docs/design.md            实现层设计决策与路线图
docs/evolution.md         分层记忆与自我进化
```

## 协议一览

所有终端共用：

| 方向 | 消息 |
| --- | --- |
| 终端 → 守护进程 | `{t:'ping'}` |
| 守护进程 → 终端 | `{t:'ready', state, meta}` 全量快照 |
| 守护进程 → 终端 | `{t:'event', event}` 增量事件 |

事件类型：`session.upsert`、`message.upsert`、`message.delta`、`tool.started`、`tool.finished`、`task.upsert`、`resource.upsert`、`resource.removed`、`run.started`、`run.finished`、`approval.requested`、`approval.resolved`、`notice`、`state.snapshot`。

`message.delta` 只广播不落盘；落盘的是每轮结束后的完整消息。这样 token 级流式不会把日志写爆，而重放依然得到一致的状态。

## 授权与边界

- 文件工具被限制在 `TELOS_WORKSPACE` 内，越界直接拒绝。
- `fs_write` 与 `shell_exec` 默认要求人工批准（`TELOS_APPROVAL=ask`），审批卡出现在会话流里，180 秒无响应自动拒绝。
- 守护进程默认只监听 `127.0.0.1`。

## 已知边界（MVP）

- 没有多用户与鉴权：本机单用户。
- 审批等待是内存态，守护进程重启会丢弃未决审批（运行会被标记为中断）。
- 没有真正的 PTY：`shell_exec` 用管道收集输出，交互式 TUI 程序不可用。
- 资源是「执行者画像」的注册表，还没有接外部 MCP / 远程设备。

这些都在 `docs/design.md` 的路线图里，按优先级排列。

## 许可证

Telos 自身的代码采用 [Apache License 2.0](LICENSE)。

`freehand/` 目录是 [Microsoft FreeHand](https://github.com/microsoft/FreeHand) 的上游快照，**不适用**上述 Apache 许可证，而是沿用它自己的 MIT 许可证（见 [`freehand/LICENSE`](freehand/LICENSE)）。Telos 对该快照的改动以可审阅的补丁序列维护在 `patches/freehand/`，这些改动属于 Telos，适用 Apache 2.0。完整说明见 [NOTICE](NOTICE)。
