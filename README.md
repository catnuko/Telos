<div align="center">
  <img src="public/icon-512.png" width="112" height="112" alt="Telos Mascot Logo" />
  <h1>Telos</h1>
  <p><strong>开源、可自托管的全端个人 AI 代理 · 把目标交给它，把数据留在你自己手里</strong></p>
  <p><em>An Open-Source, Self-Hosted Personal AI Agent — Standalone on iPhone, Supercharged with Your Computers, Built for Sovereignty.</em></p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-5b9bd5?style=flat-square" alt="Apache 2.0" /></a>
    <img src="https://img.shields.io/badge/Node-%E2%89%A522-4ea88a?style=flat-square" alt="Node 22+" />
    <img src="https://img.shields.io/badge/Models-OpenAI%20%7C%20Anthropic%20%7C%20Ollama-6b8fd4?style=flat-square" alt="Multi-Model" />
    <img src="https://img.shields.io/badge/Clients-macOS%20%7C%20Windows%20%7C%20iOS%20SwiftUI%20%7C%20PWA%20%7C%20Docker-4a8fd0?style=flat-square" alt="Cross-Platform" />
  </p>

  <p>
    <a href="https://catnuko.github.io/Telos/"><strong>官方网站 Live Website</strong></a> ·
    <a href="#为什么是-telos">为什么是 Telos</a> ·
    <a href="#界面与交互体验">界面预览</a> ·
    <a href="#核心能力亮点">核心亮点</a> ·
    <a href="#30-秒快速启动">30 秒启动</a> ·
    <a href="#手机独立运行与跨端无感同步">双模移动端</a> ·
    <a href="#架构一览">架构一览</a>
  </p>
</div>

---

## 为什么是 Telos？

新一代个人 AI 代理（如 Meta Muse）证明了一件事：**AI 不该只是等你提问的聊天框，而应该是能感知上下文、沉淀专属资源并在后台持续替你把事办完的个人伴侣。**

但闭源云端代理始终绕不开三重束缚：私人文件与记忆被留在厂商黑盒容器里、被锁死在单一模型与高额月度订阅中、且既无法直接操作你自己的电脑与内网环境，也无法按你自己的工作流自由生长。

**Telos**（源自希腊语 *τέλος*：目的与终点）将这套「**面向目标、灵动伴侣交互、敏感操作主动确认**」的体验，做成了 **Apache 2.0 开源、极简内核（守护进程仅 ~300 KB）、100% 数据归己** 的全端个人 AI 代理——**在手机上无需安装电脑服务端即可独立运行，连上主力电脑瞬间满血进化，断连后记忆、网关与聊天记录无缝延续**：

| 核心维度 | 闭源云端个人代理（如 Muse） | 传统本地 Agent / CLI 工具 | **Telos（开源自托管 · 双模全端）** |
| --- | --- | --- | --- |
| **数据与长期记忆** | 托管在厂商云端黑盒容器 | 会话散落终端，缺乏长期沉淀 | **100% 本机纯文本 Markdown（`~/.telos/`）**，支持人物/群组隐私分舱与自演进记忆 |
| **手机与电脑协同** | 纯云端沙盒，碰不到本地设备 | 必须先折腾电脑服务端才能连手机 | **原生 SwiftUI + Liquid Glass 双模 iOS**：**免电脑独立运行** + 扫码连主机解锁终端编译/浏览器/Cron + **断连双向无感同步** |
| **开放式动态资源库** | 仅限官方预置固定连接器 | 手写繁琐 JSON / YAML 配置文件 | **初始干净为空，随对话感知确认沉淀**：涵盖单元模型、加密 API Key、远程电脑、技能 SOP，更支持动态创建**任意自定义类型资源** |
| **聊天流 Generative UI** | 纯文本回复或封闭内置卡片 | 纯命令行输出 | **原生生成式交互小卡片**：在对话流内实时渲染可点击、可开关、可编辑的资源卡、事务卡、定时卡与自定义交互卡片 |
| **本机执行与浏览器接管** | 无法直接访问本机代码与内网 | 遇到登录/扫码/验证码直接卡死 | **全能主脑直连极简 `bash` + Chrome CDP 实时浏览器视窗一键人工接管 / 交还** + 跨设备并行子代理 |
| **模型自由与密钥安全** | 绑定单一闭源模型与月费 | 明文环境变量或无算力上限保护 | **原生兼容 OpenAI / Anthropic / Ollama 网关一键探测**，`省钱 / 均衡 / 全力` 三档确定性配额 + **Keychain / DPAPI AES-256-GCM 零明文密钥库** |

---

## 界面与交互体验

> 遵循 **「对家人同样亲切，对工程师同样锋利」** 的克制美学：低饱和冷调 **晴空雾蓝浅色（Mist Porcelain）** 与 **深海雾蓝暗色（Ocean Slate）** 双主题，以温柔灵动的陶瓷小白鲸伴侣与极简四大空间（**对话 · 事务 · 资源 · 设置**）替代杂乱的开发者仪表盘。

- **五态灵动伴侣 + 状态胶囊**：顶栏居中展示五种情绪状态（待命 / 思考 / 回应 / 欢跃 / 小憩）的伴侣形象，下方独立胶囊显示 `● 昵称`（连接主电脑时亮起绿点，手机独立运行时呈柔和灰点，视觉清爽不遮挡形象）；轻点头像即可呼出恒定高度的 **5-Tab 助手主页**（处理的事情 · 审批的记录 · 浏览器界面 · 定时任务 · 助手的记忆）。
- **平推式主聊 + 独立旁聊**：边缘右滑或轻点左上角即可平滑展开并排工作区菜单，支持不打断主线上下文的临时旁聊（Side Threads）。

<p align="center">
  <img src="docs/images/telos-desktop-light.png" alt="Telos 桌面端（晴空雾蓝浅色主题）" width="100%" />
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/telos-desktop-dark.png" alt="深海雾蓝暗色主题" />
      <br /><sub><b>深海雾蓝暗色主题（Ocean Slate）</b> · 夜间专注不刺眼</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/telos-capabilities-space.png" alt="开放式动态资源与连接空间" />
      <br /><sub><b>开放式动态资源空间</b> · 初始清爽为空，随对话沉淀模型、密钥、远程电脑、技能与任意资源</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/images/telos-mobile-light.png" alt="Telos iOS 移动端" width="320" />
  <br /><sub><b>100% 纯 SwiftUI + Liquid Glass 原生 iOS 客户端 & 免签全屏 PWA</b> · 支持免电脑本机独立运行与扫码连主机双向同步</sub>
</p>

---

## 核心能力亮点

### 1. 手机免电脑独立起步，连上电脑瞬间满血（Dual-Mode Continuity）
- **零门槛独立运行**：iPhone 原生客户端内置纯 Swift 轻量推理与工具引擎（`LocalStandaloneEngine`），**无需先在电脑上安装守护进程**——配好任意 OpenAI / Anthropic / 局域网模型网关即可流式对话、沉淀本地 Markdown 记忆、追踪事务、创建动态资源、抓取网页并调用云端 Streamable HTTP MCP 连接器。
- **连上电脑即获超能力**：随时扫码接入 macOS / Windows / Linux / NAS 上的 Telos 守护进程，立即解锁宿主电脑终端编译、文件系统读写、**Chrome CDP 实时浏览器可视化接管**与 **24×7 后台 Cron 定时调度**。
- **断连不失忆，多端双向无感同步**：连接电脑期间自动将模型网关（含本机回环地址智能适配为局域网 IP）安全同步至 iOS Keychain，并实时镜像会话、记忆、事务、资源与定时任务；切回手机独立模式后**全部历史与配置完整保留**（仅对依赖宿主电脑的资源优雅标记离线提示），手机端新增的对话、记忆与资源在重连电脑时自动增量合并回主机。

### 2. 开放式动态资源库：初始为空，随对话感知生长
拒绝一上来塞满无法修改的僵死预设。Telos 的 **资源（Resources）** 初始完全干净为空，全部资源遵循统一且开放的抽象模型：
- **先询问、再创建**：当你在聊天中提到新的大模型端点、API 密钥、另一台远程电脑、可复用的工作流技能，或任何值得留存的资料时，助手会先在对话流中弹出确认卡片询问你是否沉淀；
- **全开放动态类型**：除内置精选分类——**单元模型**（`model`）、**API Key**（`api_key`）、**远程电脑设备**（`device`）、**技能与工作流处理方法**（`skill`）外，支持动态创建**任意自定义分类与结构化键值字段**（如 `database`、`webhook`、`dataset`、`bookmark`、`prompt_template` 等）；
- **密钥零明文暴露注入**：通过对话沉淀的 API Key 自动以 **AES-256-GCM / Keychain** 加密存入保险箱，并在执行命令时按环境变量名（如 `$OPENAI_API_KEY`）静默注入子进程，明文永不回流大模型上下文。

### 3. 聊天流原生 Generative UI 交互小卡片
告别干瘪的纯文本刷屏，Telos 在桌面端与原生 iOS 聊天流中直接渲染与底层状态实时绑定的生成式 UI 小卡片：
- **动态资源小卡片**：聊天内一键 **「确认创建 / 暂不创建」**，创建后就地化为可实时启停、点击编辑字段与更新加密密钥的资源卡片；
- **事务与定时任务小卡片**：实时展示目标状态并支持一键标记完成、一键启停 Cron 计划或立即触发运行；
- **通用动态交互卡片（`render_ui_card`）**：主脑可按需生成带指标面板、键值清单与快捷追问按钮的富交互卡片。

### 4. 全能主脑直连 + 跨设备并行子代理 + 四级无感漫游
- **全能主脑（Omni Main Agent）**：摒弃强制多跳路由损耗，主智能体直接持有极简 `bash`、文件读写、CDP 浏览器、动态资源、记忆与定时工具；遇到多路并发调研或需调度其他物理电脑时，通过 `spawn_subagents`（支持 `targetDeviceId`）并发派发并严格隔离本机 Shell。
- **四级多通道自动热切**：移动端扫码一次即可记忆全部可达路由，按 **局域网直连（LAN） → Tailscale 组网 → 公网 HTTPS 隧道 → Telos Relay 端到端中继** 自动优选与毫秒级无感故障切换。
- **三档确定性算力护栏**：代码级映射 **省钱档（8 步 / 60k） · 均衡档（16 步 / 160k） · 全力档（28 步 / 400k）**，配合敏感操作跨端人工审批卡，既跑得快又刹得住。

---

## 30 秒快速启动

### 方式 A：macOS & Windows 桌面端（开发体验或原生安装包）

需要 Node.js ≥ 22 与 `pnpm`：

```bash
git clone https://github.com/catnuko/Telos.git
cd Telos
pnpm install

# 启动守护进程 (:8787) + Web/桌面热重载界面 (:5173)
pnpm dev

# 或一键打包内置陶瓷小白鲸图标的原生桌面安装包
pnpm package:mac    # -> release/Telos-0.1.0-arm64.dmg
pnpm package:win    # -> release/Telos-0.1.0-setup.exe & 便携版 ZIP
```

> macOS 本地未公证构建包首次打开若遇系统提示，可执行：`xattr -dr com.apple.quarantine /Applications/Telos.app`。

### 方式 B：手机独立运行 & 扫码连电脑满血协同

1. **100% 纯原生 SwiftUI + Liquid Glass iOS 客户端（推荐）**：
   - 支持 **iPhone 本机免电脑独立运行**，也可随时在 **「设置 → 主机与连接」** 扫码绑定电脑守护进程并开启双向无感同步；
   - 本地模拟器一键运行：`cd mobile/ios && ./build-install.sh`；真机无线编译安装：`./mobile/ios/install-device.sh`（详见 [`mobile/README.md`](mobile/README.md)）。
2. **免开发者证书 · iPhone 相机扫码全屏 PWA**：
   - 在电脑端打开 **设置 → 移动端**，生成 **5 分钟单次有效配对二维码**；
   - 用 iPhone 相机扫码直连（自动签发 30 天 `HttpOnly` 会话 Cookie），在 Safari 点 **「分享 → 添加到主屏幕」** 即可获得零掉签烦恼的全屏独立体验。

### 方式 C：Docker 一键自托管（NAS / VPS 7×24 常驻）

```bash
TELOS_ACCESS_TOKEN=你的访问口令 docker compose up -d
```

浏览器打开 `http://<服务器IP>:8787` 输入口令即可使用，记忆库与工作区自动持久化在 `telos_home` 与 `telos_workspace` 数据卷中（内置 `/api/health` 健康检查）。

### 方式 D：CLI 终端直连

```bash
pnpm cli -- send "统计工作区最近一周改动并生成摘要"
pnpm cli -- tasks
pnpm cli -- status
```

---

## 架构一览

```text
┌─────────────────────────┐  ┌─────────────────────────┐  ┌──────────────┐  ┌──────────────┐
│  iOS 原生 SwiftUI 客户端  │  │   macOS / Win 桌面端    │  │  iPhone PWA  │  │   CLI 终端   │
│ (本机独立引擎 + 双向同步) │  │    (Electron + Web)     │  │ (免签扫码端) │  │              │
└────────────┬────────────┘  └────────────┬────────────┘  └──────┬───────┘  └──────┬───────┘
             └────────────────────────────┴──────────┬───────────┴─────────────────┘
                                     HTTP + WebSocket + SSE 实时事件流
                          （LAN 直连 → Tailscale → 公网 HTTPS 隧道 → Telos Relay）
                                                     │
                                   ┌─────────────────▼─────────────────┐
                                   │        Telos Daemon (~300KB)      │
                                   │  · NDJSON 事件溯源账本与增量恢复   │
                                   │  · 全能主脑 + 三档确定性算力路由   │
                                   │  · 聊天流 Generative UI 卡片协议   │
                                   │  · ~/.telos/ 分舱记忆与自演进人格  │
                                   │  · Keychain/DPAPI AES-256 凭证库  │
                                   │  · Cron 后台定时 + 移动端增量合并  │
                                   └─────────────────┬─────────────────┘
                                                     │ 开放式动态资源库（初始为空 · 随对话确认生长）
      ┌──────────────────┬──────────────────┬────────┴─────────┬──────────────────┬──────────────────┐
      ▼                  ▼                  ▼                  ▼                  ▼                  ▼
  单元模型资源      加密 API Key       本机 Bash 与       技能与工作流       远程电脑设备       任意自定义资源
 (OpenAI/Claude/   ($ENV_NAME 注入     Chrome CDP 实时    SOP 沉淀复用     (targetDeviceId    & 预设/自建 MCP
  Ollama/网关)      零明文入上下文)     浏览器一键接管)    (Markdown/脚本)   跨机器并行子代理)  (Streamable HTTP)
```

---

## 参与贡献与路线图

Telos 坚持 **「极简内核 + 极致体验 + 数据归己」** 的工程哲学：不引入臃肿黑盒编排框架，全部协议、路由、生成式卡片与安全边界清晰可读、可审计。

- **已完成**：
  - 全能主脑直连架构 + 跨设备并发子代理（`spawn_subagents`）+ 三档确定性算力路由；
  - 开放式动态资源库（初始为空、对话感知确认沉淀、任意自定义类型、AES-256-GCM 密钥保险箱与 `$ENV_NAME` 自动注入）；
  - 聊天流原生 Generative UI 交互小卡片（动态资源卡、事务卡、定时卡、`render_ui_card` 通用交互卡）；
  - 100% 纯原生 SwiftUI + Liquid Glass 双模 iOS 客户端（免电脑本机独立引擎 + 连主机满血升级 + 网关/会话/记忆/资源双向无感同步）；
  - Chrome CDP 实时浏览器视窗与人机一键接管/交还、四级网络自动优选热切（LAN / Tailscale / 公网 HTTPS / Telos Relay）、免自签 iOS PWA、macOS/Windows 安装包与 Docker 部署。
- **下一步欢迎一起共建**：
  - 今日/本月 Token 与细粒度花费统计看板、更多开箱即用连接器生态模板、Telegram / 飞书 / 企微主动通知桥接、实时双向自然语音对话。

欢迎提 Issue、PR 或点亮 Star 支持！

## 许可证

本项目采用 [Apache License 2.0](LICENSE) 开源许可协议。
