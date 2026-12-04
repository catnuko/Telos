# Telos Windows 桌面端设计

> 日期：2026-12-04
> 状态：已确认方向，进入实现

## 1. 目标与边界

为现有 Telos 增加 Windows 桌面端，满足：

- 在本机生成 NSIS `setup.exe`，不使用 GitHub Actions。
- 桌面开发时支持 React 前端 HMR。
- daemon 代码变更后自动重启，Electron 窗口自动重连。
- 安装后的应用不要求用户安装 Node.js 或 pnpm。
- 不内置 opencode，保留设置页安装执行内核的能力。

本阶段不做 macOS/Linux 安装包，不做自动更新，不做代码签名。

## 2. 技术选型

采用 Electron 45.6.1 + electron-builder。

理由：

- 现有前端是 React/Vite，后端是 Node/Fastify，Electron 可同时提供 Chromium 窗口和 Node 运行时。
- daemon 可继续作为独立本机服务运行，不重写为 Electron 内部模块。
- electron-builder 原生支持 Windows NSIS。
- 相比 Tauri + Node sidecar，无需额外处理 WebView2 与 Rust/Node 双进程边界。

## 3. 进程结构

```text
Telos.exe（Electron 主进程）
  ├─ BrowserWindow（contextIsolation + sandbox）
  ├─ telos-daemon 子进程
  │    └─ Fastify 127.0.0.1:8787
  └─ opencode 子进程（由 daemon 按需启动）
```

- 主进程负责创建窗口、启动和守护 daemon、处理受控 IPC、退出时清理进程树。
- renderer 不直接访问文件系统或 child_process。
- 生产环境窗口加载 daemon 提供的 `dist/web`。
- 开发环境窗口加载 Vite dev server，保留前端 HMR。
- 默认关闭窗口时退出整个应用并停止 daemon。
- daemon 非正常退出时可有限次自动重启；端口占用等确定性错误直接展示。

## 4. 目录与路径

程序目录：

```text
resources/app/
  dist/
    desktop/main.cjs
    desktop/preload.cjs
    daemon.js
    mcp-server.js
    web/
  node_modules/
  package.json
```

用户数据目录：

```text
%APPDATA%/Telos/
  .env
  data/
  bin/opencode.exe
```

默认工作区：

```text
~/Documents/Telos/
```

约束：

- 版本号、静态资源、MCP 桥路径从应用根目录解析，不依赖 `process.cwd()`。
- `.env`、事件日志、记忆、ACP 会话落在用户数据目录。
- 首版设置 `asar: false`，避免 Electron 子进程无法执行 ASAR 归档内的 daemon/MCP 文件。
- 用户数据目录与程序目录分离，避免安装到 `Program Files` 后无权限写入。

## 5. 开发与热更新

新增 `pnpm dev:desktop`，统一启动：

1. `tsx watch src/daemon/main.ts`。
2. `vite`。
3. Electron 主进程/preload 的 esbuild watch。
4. daemon 健康检查与 Electron 启动。

行为：

- React 修改通过 Vite HMR 生效。
- daemon 修改后自动重启，renderer 的 WebSocket 重连并重新获取全量状态。
- Electron 主进程或 preload 修改后自动重启 Electron。
- 开发日志集中展示，便于排查进程问题。

## 6. 构建与打包

新增脚本：

```bash
pnpm build:desktop
pnpm package:win
```

- `build:desktop`：构建 web、daemon、MCP 桥和 Electron 主进程/preload。
- `package:win`：调用 electron-builder，生成本地 Windows x64 NSIS 安装包。
- 产物默认输出到 `release/`。
- 构建不依赖 GitHub Actions。
- electron-builder 只打入生产依赖；opencode 仍是开发依赖，不进入安装包。

## 7. opencode 外置安装

打包版设置页保留“安装执行内核”，并提供“选择已有 opencode.exe”。

- 自动安装由 Electron 主进程完成，下载官方 Windows 可执行文件到 `%APPDATA%/Telos/bin/opencode.exe`。
- 安装过程显示进度和错误，失败不污染已有可用文件。
- 手动选择通过受控文件对话框完成。
- 开发版继续优先使用项目 `node_modules/opencode-ai/bin/`。
- daemon 优先使用 `TELOS_OPENCODE_BIN`，其次是用户数据目录下的 opencode。

## 8. 安全模型

- `contextIsolation: true`。
- `nodeIntegration: false`。
- `sandbox: true`。
- preload 仅暴露安装/选择 opencode 等最小 IPC。
- 禁止 renderer 导航到远程页面和新窗口。
- daemon 继续只监听 `127.0.0.1`，内部 MCP 接口继续使用一次性 token。
- 安装下载校验来源和文件类型，不执行 shell 拼接命令。

## 9. 错误处理

- daemon 启动超时、端口占用、意外退出均在窗口内展示可读错误。
- 重启采用退避策略并设置上限，避免无限拉起。
- opencode 下载失败保留旧文件，并允许手动选择。
- 应用退出时终止 daemon 及其子进程树。

## 10. 测试与验收

自动检查：

- TypeScript typecheck。
- 现有单元测试。
- desktop 构建。
- daemon 静态资源路径测试。
- 开发脚本静态检查。

Windows 手工验收：

- `pnpm dev:desktop` 能打开窗口。
- 修改 React 文件无需刷新即可更新。
- 修改 daemon 文件后服务自动重启，窗口自动恢复。
- `pnpm package:win` 生成 NSIS 安装包。
- 安装到未安装 Node.js 的 Windows 环境后能启动。
- 设置页可下载或选择 opencode。
- 关闭窗口后 daemon 与 opencode 子进程退出。

## 11. 主要改动范围

- 新增 `desktop/`：Electron 主进程、preload、IPC、daemon 管理、opencode 安装。
- 新增 Electron 构建与打包配置。
- 调整 daemon 配置和静态资源路径，支持应用根目录与用户数据目录。
- 调整设置页安装 opcode 的桌面端行为。
- 更新 README 和依赖。
