<div align="center">
  <img src="public/icon-512.png" width="112" height="112" alt="Telos Mascot Logo" />
  <h1>Telos</h1>
  <p><strong>开源、可自托管的个人 AI 代理 · 把目标交给它，把数据留在你自己手里</strong></p>
  <p><em>An Open-Source, Self-Hosted Personal AI Agent — Inspired by Muse, Built for Sovereignty.</em></p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-5b9bd5?style=flat-square" alt="Apache 2.0" /></a>
    <img src="https://img.shields.io/badge/Node-%E2%89%A522-4ea88a?style=flat-square" alt="Node 22+" />
    <img src="https://img.shields.io/badge/Models-OpenAI%20%7C%20Anthropic%20%7C%20Ollama-6b8fd4?style=flat-square" alt="Multi-Model" />
    <img src="https://img.shields.io/badge/Clients-macOS%20%7C%20Windows%20%7C%20iOS%20SwiftUI%20%7C%20PWA%20%7C%20Docker-4a8fd0?style=flat-square" alt="Cross-Platform" />
  </p>

  <p>
    <a href="#为什么是-telos">为什么是 Telos</a> ·
    <a href="#界面预览">界面预览</a> ·
    <a href="#核心理念">核心理念</a> ·
    <a href="#30-秒快速启动">30 秒启动</a> ·
    <a href="#手机扫码直连--免自签-ios-pwa">手机直连</a> ·
    <a href="#docker-一键自托管">Docker 部署</a>
  </p>
</div>

---

## 为什么是 Telos？

新一代个人 AI 代理（如 Meta Muse）证明了一件事：**AI 不该只是等你提问的聊天框，而应该是能在后台持续替你把事办完的个人代理。**

但闭源云端代理有三个绕不开的遗憾：你的文件和习惯留在巨头云端、被锁死在单一模型和按月高价订阅里、且无法直接调度你自己的电脑、脚本与私有服务。

**Telos**（取自希腊语 *τέλος*：目的、终点）把这套「**面向目标、后台持续推进、敏感操作前主动确认**」的个人代理体验，做成了**开源、轻量（核心守护进程仅 ~300 KB）、100% 本地自托管**的产品：

| 维度 | 闭源云端个人代理（如 Muse） | **Telos（开源自托管）** |
| --- | --- | --- |
| **数据与记忆主权** | 留在厂商云端虚拟机 | **100% 留在你自己的电脑 / NAS / VPS** |
| **模型与成本控制** | 绑定单一闭源模型、按月高额订阅 | **原生兼容 OpenAI / Anthropic / 本地 Ollama**，支持 `省钱 / 均衡 / 全力` 动态配额 |
| **资源统一调度** | 仅限官方内置连接器 | **一切皆资源**：多档模型、极简 `bash`、本机无头浏览器、Cron 定时、任意外部 MCP 与远程设备 |
| **安全刹车与凭证** | 托管在厂商黑盒权限层 | **跨端人工审批卡 + 系统钥匙串（Keychain / DPAPI）AES-256-GCM 加密凭证库** |
| **全端无缝体验** | 依赖官方商店审核 | **macOS / Windows 桌面端 + 纯原生 SwiftUI iOS 客户端（Liquid Glass）+ 免自签 PWA + Docker + CLI** |

---

## 界面预览

> 遵循 **「对妈妈和工程师用同一块屏幕」** 的克制设计：低饱和冷调 **晴空雾蓝浅色（Mist Porcelain）** 与 **深海雾蓝暗色（Ocean Slate）** 双主题，搭配温柔轻盈的陶瓷质感小白鲸形象，用五大清晰空间（**对话 · 目标与事务 · 后台定时 · 能力与连接 · 记忆**）替代冰冷的开发者控制台。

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
      <img src="docs/images/telos-capabilities-space.png" alt="能力与连接统一资源池" />
      <br /><sub><b>能力与连接空间</b> · 模型、Bash、浏览器、定时与外部 MCP 一览可控</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/images/telos-mobile-light.png" alt="Telos iPhone PWA 移动端" width="320" />
  <br /><sub><b>移动端自适应体验（iPhone 免自签全屏 PWA）</b> · 原生质感底部导航栏 + 一键扫码配对</sub>
</p>

---

## 核心理念

### 1. 一切皆资源，由模型自主调度
Telos 将**多档位大模型（快 / 均衡 / 强）、极简单一 `bash` 执行者、本机无头浏览器（自动复用系统 Chrome/Edge）、已学工作流技能、后台定时任务、外部 MCP 服务与远程设备**全部收进同一张统一资源注册表。
你只管说清目标，主控模型根据难度与你选择的预算档位（**省钱 / 均衡 / 全力**），自主决定分配哪档模型、最多跑几步与多少 Token。

### 2. 关掉窗口，后台任务照跑
守护进程采用**事件溯源（Event-Sourced）单文件日志**作为唯一真相源：
- 所有会话、事务、定时任务与审批状态保存在本机 daemon 中，**关闭电脑窗口或切换手机，长任务与 Cron 定时追踪照常推进**；
- 桌面端、浏览器、iPhone 与 CLI 连的是同一条实时 WebSocket / SSE 事件流。

### 3. 像朋友一样对话，像保险箱一样守边界
- **多模态直接上手**：支持点击附件、直接拖拽文件、或 `⌘V / Ctrl+V` 粘贴截图；图片原生透传给 OpenAI / Anthropic 视觉模型，文档自动落盘工作区交给执行者分析。
- **把「确认按钮」放在最醒目的地方**：涉及修改文件、运行高影响命令或超出预算档位升级强力模型时，自动挂起并同步推送审批卡到桌面与手机。
- **零明文密钥落盘**：所有 API Key、外部 MCP Token 与远程访问口令统一使用 **AES-256-GCM** 加密存储，主密钥在 macOS 自动托管于系统钥匙串（Keychain）、Windows 使用 DPAPI。

---

## 30 秒快速启动

### 方式 A：下载 / 本地构建桌面端（macOS & Windows）

需要 Node.js ≥ 22 与 `pnpm`：

```bash
git clone https://github.com/catnuko/Telos.git
cd Telos
pnpm install

# 直接体验（守护进程 :8787 + 前端 :5173）
pnpm dev

# 或直接打包原生桌面安装包
pnpm package:mac    # -> release/Telos-0.1.0-arm64.dmg（内置晴空小白鲸原生图标）
pnpm package:win    # -> release/Telos-0.1.0-setup.exe & 便携版 ZIP
```

> macOS 未签名本地构建安装包首次打开若遇 Gatekeeper 提示，可执行：`xattr -dr com.apple.quarantine /Applications/Telos.app`。

### 方式 B：Docker 一键自托管（NAS / VPS）

```bash
TELOS_ACCESS_TOKEN=你的访问口令 docker compose up -d
```

打开 `http://<服务器IP>:8787` 输入口令即可开始使用，数据自动持久化在 `telos_home` 与 `telos_workspace` 两个 Docker Volume 中（内置 `/api/health` 健康检查）。

### 方式 C：手机扫码直连（免自签 iOS PWA）

无需配置 Apple 开发者证书，也不用担心 7 天掉签：
1. 在电脑端进入 **设置 → 移动端**；
2. 点击 **「自动生成口令并开启局域网」**，再点 **「生成手机配对二维码」**（自动识别局域网 Wi-Fi 与 Tailscale 地址）；
3. 用 iPhone 相机扫码（5 分钟单次有效配对码，自动签发 30 天 `HttpOnly` 会话 Cookie，不暴露长期口令）；
4. 在 Safari 点底部 **「分享 → 添加到主屏幕」**，即可获得无地址栏的全屏独立应用体验。

> 如需满血原生体验，仓库同时内置 **100% 纯 SwiftUI + Liquid Glass 原生 iOS 客户端**（支持 0 秒冷启动与多通道无感热切）及 Android 工程，见 [`mobile/README.md`](mobile/README.md)。

### 方式 D：CLI 终端

```bash
pnpm cli send "统计工作区里最近一周改过的文件并生成摘要"
pnpm cli tasks
pnpm cli status
```

---

## 架构一览

```text
┌──────────────┐  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐
│ macOS / Win  │  │  iPhone PWA  │  │ iOS/Android  │  │   CLI 终端   │
│  Electron 端 │  │  扫码直连端  │  │   原生外壳   │  │              │
└──────┬───────┘  └──────┬───────┘  └──────┬───────┘  └──────┬───────┘
       └─────────────────┴────────┬────────┴─────────────────┘
                       HTTP + WebSocket + SSE
                     （可选口令 + 一次性扫码配对）
                                  │
                    ┌─────────────▼─────────────┐
                    │     Telos Daemon (~300KB) │
                    │  事件溯源日志 · 分层记忆   │
                    │  AES-256-GCM 凭证加密库    │
                    │  Cron 后台定时调度引擎     │
                    │  主控 Dispatcher（动态配额）│
                    └─────────────┬─────────────┘
                                  │ 统一资源池（Resource Pool）
          ┌────────────┬──────────┼──────────┬────────────┐
          ▼            ▼          ▼          ▼            ▼
     OpenAI /      极简单 bash  本机无头     已学流程     外部 MCP /
    Anthropic       执行者      浏览器      Skills      远程设备
    多档视觉模型   (res-bash)  (Chrome)                (Streamable HTTP)
```

---

## 参与贡献与路线图

Telos 坚持 **「极简内核 + 极致体验 + 数据归己」** 的工程哲学：不引入臃肿黑盒框架，全部核心代码可读、可审计、可由个人完全掌控。

- **已完成**：双协议多模型池、统一资源调度与预算护栏、极简 `bash` 执行者、无头浏览器、Cron 后台定时、Streamable HTTP 外部 MCP / 远程设备、多模态附件与视觉、加密凭证库、一键局域网与手机扫码配对、iOS PWA、Docker 一键部署、Muse 风格五空间界面与晴空/深海雾蓝双主题。
- **下一步欢迎一起共建**：今日/本月 Token 与花费账单面板、高危命令二次风控提示、Telegram / 飞书 / 企微等主动推送通道、语音交互与 Artifact 富结果预览。

欢迎提 Issue、PR 或 Star 支持！

## 许可证

本项目采用 [Apache License 2.0](LICENSE) 开源许可协议。
