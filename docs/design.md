# Telos 设计说明

> 版本 v0.1 · 2026-12-03
> 读者：实现者、未来的自己。这份文档解释「为什么这样切」，而不是「代码长什么样」。

## 1. 目标与边界

Telos 要解决的不是「让模型更聪明」，而是**让 agent 的工作可以被观察、被接管、被复用**。

三条边界，决定了后面所有取舍：

1. **本机优先。** 不依赖 Docker、Kubernetes、外部数据库；`pnpm start` 就能跑。分布式、多租户是别人的问题。
2. **状态在守护进程。** 终端是可以随时关闭的显示器，不是状态持有者。
3. **主控不执行。** 调度与执行分离，主控的「无能」是特性。

不做的事：不做通用工作流引擎、不做多 agent 群聊、不做插件市场。MVP 只回答一个问题——**这条链路能不能闭环**。

## 2. 参考 OpenBot，参考什么

[OpenBot](https://github.com/CopilotKit/OpenBot) 的架构里有三件事值得抄，两件事必须放弃。

**值得抄的三件：**

| OpenBot 的做法 | Telos 的对应 |
| --- | --- |
| 前端与 agent 解耦，靠 AG-UI 协议通信，多家 agent 可接入同一工作区 | `src/shared/protocol.ts`：一份事件协议，web / CLI / 未来 IM 都是等价终端 |
| 分 lane 组织能力：agents / computers / tools / vaults，每条 lane 都有「内置 or 自带」两个实现 | 资源库按 `kind` 分 lane（agent / skill / mcp / device），执行者按 `profile` 决定工具子集 |
| 一个 API 服务所有前端；审批、权限在 API 层强制 | 审批在 `Engine.requestApproval` 强制，不信任终端；REST 与 WS 共用同一份状态 |

**必须放弃的两件：**

- **Kubernetes + Postgres + Docker 的部署形态。** 个人 harness 的启动成本必须是零；容器化会把「改一行代码看效果」变成「重建镜像」。
- **CopilotKit Intelligence 这类带许可的闭源内核。** 记忆、学习、治理如果不可见，就没法调试。Telos 的记忆先留空，也不假装有。

一句话：抄它的**分层与协议思维**，不抄它的**部署与商业内核**。

## 3. 技术栈与理由

| 选择 | 理由 | 被否掉的方案 |
| --- | --- | --- |
| Node.js 22 + TypeScript（strict） | 与 agent 生态同语言；类型是终端协议的唯一保障 | Python（前后端两套类型） |
| Fastify 5 | 原生 JSON schema、插件体系、ws 集成稳定 | Express（无类型、生态老化）、Hono（ws 与静态资源要自己拼） |
| 单一 HTTP 端口（REST + WS + SSE + 静态） | 本机使用，不需要反向代理与 CORS | 前后端分端口部署（dev 下用 Vite proxy 已够） |
| **NDJSON 事件日志**，而非 SQLite | 追加写即事务；崩溃只会丢最后半行；重放天然等于恢复；零原生依赖 | better-sqlite3（Windows 编译链风险）、Postgres（过重） |
| React 19 + Vite + Zustand | 时间线是高频增量更新，Zustand 的细粒度订阅比 Context 稳 | Next.js（本机应用不需要 SSR/RSC） |
| esbuild 打守护进程 | 单文件产物，避免运行时解析 TS 与路径 | tsc 输出（ESM 扩展名地狱） |

依赖总数控制在 20 个以内。**每加一个依赖都要能说出它替掉了哪段自己写的代码。**

## 4. 状态模型

### 4.1 事件日志是唯一真相

```
用户消息 ──► append('message.upsert') ──► 投影更新 ──► 广播
                                              │
                                         追加到 events.ndjson
```

- `EventStore.append` 是唯一的写入口：分配 `seq` → 应用到内存投影 → 追加文件 → 广播。
- 启动时逐行重放；最后一行被强杀截断时跳过即可，前面的事件依然有效。
- 超过 5000 行折叠成一条 `state.snapshot` 事件，语义与重放一致。

### 4.2 事件携带完整后置状态

`task.upsert` 带的是**更新后的整个 Task**，不是 diff。这样重放与实时推送走同一段 `applyEvent`，不会出现「实时对、重放错」的经典 bug。

### 4.3 流式增量不落盘

`message.delta` 只广播。每轮结束写一条完整 `message.upsert`。

代价：中途接入的终端看不到半截文本（会在轮末补齐）。
收益：日志大小与 token 数解耦，10 万 token 的对话不会产生 10 万条事件。

### 4.4 崩溃恢复

进程被强杀时，`run` 永远等不到 `run.finished`。启动时 `reconcileCrashedRuns()` 把所有 `running` 的 run 标成 failed、把 `running` 的任务标成 blocked（`blockerCode=error`）。**不假装还在跑。**

## 5. 主控 / 执行者

```
用户 ──► dispatcher（工具：task_* / resource_list / delegate_task）
              │
              └─ delegate_task ──► worker（工具：fs_* / shell_exec / web_fetch）
                                    独立上下文、独立 run、可嵌套展示
```

- 主控工具 6 个，worker 工具 5 个，**没有交集**。主控拿不到 `fs_read`，就不可能顺手读文件。
- `delegate_task` 的 `objective` 必须自包含：worker 的上下文只有 system prompt + 这一段输入。
- worker 完成后由主控 `task_update` 收尾；worker 自己不改任务状态——任务状态的写权限只在主控手里。

### 主控跑在谁的循环里

只有一套模型：主控那一轮由 opencode 会话（`main-<sessionId>`）执行，Telos 不再自己调 `/chat/completions`。工具通过本地 MCP 暴露给 opencode：

```
opencode 主控会话 ──stdio JSON-RPC──▶ dist/mcp-server.js ──HTTP+token──▶ daemon
                                                                            │
                                                                        execTool
```

工具实现只有一份（`tools.ts`）。不管调用方是 MCP 还是将来的别的入口，都落到 `execTool`，所以审批卡片、`tool.started/finished` 事件、任务库写入的行为完全一致。

只有主控会话挂 MCP。worker 会话（`worker-<sessionId>`）不挂——否则执行者能自己建任务、自己派活，`delegate_task` 会递归失控。


### 执行者画像

资源不是标签，是**工具子集**：

| profile | 工具 |
| --- | --- |
| `general` | fs 读写 + shell + web |
| `coder` | fs 读写 + shell（无网，避免被网页噪声带偏） |
| `researcher` | fs 读 + web（不能写、不能跑） |

这样「路由」才有实际后果：选错执行者，任务真的做不成。

## 6. 任务与资源

任务状态机沿用 DSH 版的语义，因为它已经验证过：

```
pending ──► running ──► completed
              │  └───► blocked ──(解除)──► running
              └───► cancelled
```

- `blocked` 必须带 `blockerCode`（`needs_human` / `resource_offline` / `budget_exhausted` / `error`）。
- 每次写入 `revision += 1`，UI 显示 rev，便于判断「我看到的是不是最新」。
- 任务支持 `parentId`，为「一个大任务拆子任务」预留；MVP 的 UI 先平铺，不假装有树。

## 7. 界面设计

### 7.1 信息架构

一屏三栏，对应三个问题：

| 区域 | 回答的问题 | 决策 |
| --- | --- | --- |
| 左：会话列表 | 我在跟谁说话 | 窄（244px）、无头像、标题 + 相对时间；激活项用 2px 琥珀竖条，不用背景块 |
| 中：会话流 | 现在发生了什么 | 消息与工具调用**合并成一条按 seq 排序的时间线**，而不是「消息区 + 日志区」两个割裂的视图 |
| 右：任务库 / 资源库 | 活干到哪了、手里有什么牌 | 用 tab 切换而不是并排，因为两者查看时机不同、同时看会都看不清 |
| 底：状态栏 | 系统是否健康 | 连接、模型、批准策略、运行数、工作区 |

### 7.2 为什么工具调用要进消息流

传统做法是「聊天区只显示文本，工具日志放侧栏」。问题是：用户看到的结论与产生结论的动作脱节，出问题时不知道是哪一步偏了。

Telos 把工具调用压成一行（`建任务 task_create "调研…" 120ms`），点开才是入参/结果。**默认不打扰，需要时可追责。**

worker 的消息缩进 + 左侧竖线，视觉上从属但不隐藏——多 agent 的透明度是这类产品最容易糊弄的地方。

### 7.3 视觉语言

- 底色 `#0b0e13`，面板 `#121821`，发丝线 `#212a36`：低对比，长时间看不累。
- 只有一个强调色（琥珀 `#e0a458`），只用于品牌与「需要你」的时刻；状态色（蓝/绿/红）只表达运行态。
- 所有 id、计数、耗时用等宽字体：**数字要对齐，才像仪表盘**。
- 动画只有两处：运行中的脉冲点、卡片展开。没有渐变、没有发光、没有「AI 感」的紫。

### 7.4 交互约定

- `Enter` 发送，`Shift+Enter` 换行。
- 执行中禁止再次发送（同一会话单运行），但可以「停止」。
- 审批卡出现在时间线里，而不是弹模态框——它属于这次运行的历史。
- 空状态给三条可点击的示例，覆盖「任务 / 改写 / 闲聊」三种分类，让用户第一次就理解「不是所有话都会变成任务」。

## 8. 安全模型

| 面 | 措施 |
| --- | --- |
| 路径 | 所有文件工具 `resolve` 后校验必须在 workspace 内 |
| 写操作 | `fs_write` / `shell_exec` 默认走审批，180s 超时拒绝 |
| 网络 | 守护进程默认只监听 `127.0.0.1` |
| 状态 | 终端不能直接改状态，只能走 REST；审批结果由守护进程裁决 |

明确不做：这不是 OS 沙箱。worker 拿到的 shell 就是你的 shell。

## 9. 路线图

**v0.1（本仓库）** — 事件日志 + 任务库 + 资源库 + web/CLI 双终端 + 审批。验收：断网、无 Key 也能看完整链路跑通。

**v0.2 — 真正的终端**
- PTY 后端（node-pty），支持交互式命令；`TerminalBackend` 已留 seam。
- 会话级上下文压缩：主控只保留任务索引，历史按需检索。
- 任务树 UI（`parentId` 已有数据）。
- 断线重连的 `since` 增量回放（协议已留 `seq`）。

**v0.3 — 资源接出去**
- MCP 客户端：把外部 MCP server 注册成 `kind: mcp` 的资源。
- 远程设备 provider（SSH）：`kind: device`，与本地 worker 同一套契约。
- 记忆：任务完成后沉淀 SOP，写入 `memory/`，派发时按标签召回。

**不做**：云端多租户、插件市场、可视化工作流编辑器。

## 10. 与 DSH 版的关系

旧版把任务型智能体做成 DSH 的 preset + 插件，受限于 DSH 的插件模型：任务状态存在 JSON 文件里、路由靠人格提示、UI 只能挂现成的会话面板。

Telos 把这三处换成代码：

| DSH 版 | Telos |
| --- | --- |
| `task-store` 插件 + `tasks.json` | `EventStore` + `events.ndjson`（可重放、可审计） |
| agent preset 决定工具面 | `PROFILE_TOOLS` 决定 worker 工具子集 |
| 人格提示「不要自己干」 | 主控根本没有执行类工具 |
| UI 挂在 DSH 会话面板 | 独立 React 终端，协议自持 |

迁移时可以直接复用旧版的领域词汇（任务、卡点、资源、路由），因为它们已经被使用验证过；不用复用的是它的存储与运行形态。
