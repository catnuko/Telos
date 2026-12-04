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

需要 Node.js ≥ 22。

```bash
npm install
cp .env.example .env      # Windows: copy .env.example .env
npm run dev               # 守护进程 :8787 + 前端 :5173
```

打开 <http://127.0.0.1:5173>。

默认 `TELOS_PROVIDER=mock`，**不需要任何 API Key**：内置一个确定性循环，会真实走完「建任务 → 选资源 → 派发 worker → worker 调工具 → 回填任务状态」的整条链路，用于验证架构而不是冒充智能。

接真实模型：在 `.env` 里填 `LLM_API_KEY`，并把 `TELOS_PROVIDER` 设为 `openai`。任何 OpenAI 兼容端点都行（DeepSeek、OpenAI、本地 vLLM / Ollama）。

### 执行内核：ACP / opencode

主控仍是一个轻量 planner，真正干活的那层（worker）可以整段交给本地 opencode：

```bash
pnpm add -D opencode-ai          # 装本地 opencode（自带免费模型）
# .env
TELOS_ENGINE=opencode
TELOS_OPENCODE_MODEL=opencode/big-pickle
```

daemon 通过 **ACP（Agent Client Protocol）** 与 `opencode acp` 子进程通信，而不是 spawn 一行命令读 stdout。区别在于：工具调用、会话续接、取消、权限请求都是协议消息，因此界面上的工具卡片是内核真实执行的动作，同一个会话的第二个任务也能接上上一轮的执行上下文。

- 会话按 Telos 的 `sessionId` 复用，记录落在 `~/.telos/acp/sessions/`。
- 取消走 ACP `session/cancel`，不杀进程。
- 当前 `permissionMode: approve-all`，与旧的 `--dangerously-skip-permissions` 等价；下一步接到审批卡片后切成 `approve-reads`。
- 没装本地 opencode 时会退回 `npx -y --package=opencode-ai`，但首次下载很大，慢网容易超时，推荐先装。


生产模式：

```bash
npm run build     # 前端 -> dist/web，守护进程 -> dist/daemon.js
npm start         # http://127.0.0.1:8787
```

第二个终端（证明「一个 daemon，多种终端」）：

```bash
npm run cli -- send "看一下工作区里有什么"
npm run cli -- tasks
npm run cli -- status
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
    provider.ts          OpenAI 兼容流式 + mock provider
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
