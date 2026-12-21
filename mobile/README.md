# Telos 移动端客户端（纯原生 SwiftUI iOS + Android 外壳）

移动端客户端直接连接你电脑或服务器上的 Telos 守护进程，不在手机本地重复塞入耗电的 Agent 运行时。所有会话、长期记忆、统一资源池、Cron 定时任务和审批状态均保存在你的守护进程中；桌面端、浏览器、CLI 与手机端实时共享同一条 WebSocket 事件流。

## 1. 启动电脑端 Telos 守护进程

在电脑上打开桌面端 `Telos.app`，或通过命令行启动守护进程（默认监听 `8787` 端口）：

```sh
pnpm build && pnpm start
```

- 在电脑端 **「设置 → 移动端连接」** 中可生成一次性「全通道智能配对二维码」。
- 扫码一次即可自动记忆全部可用通道，并按 **局域网直连 → Tailscale → 公网 HTTPS 隧道 → Telos Relay 远程中继** 顺序自动优选与无感故障切换。

## 2. iOS 客户端（100% 纯 Swift + SwiftUI + Liquid Glass）

`mobile/ios` 采用 **100% 纯苹果原生 SwiftUI（iOS 17.0+ `@Observable`，在 iOS 26+ 原生启用 Liquid Glass 液态玻璃折射材质）** 编写，零 `WKWebView` 依赖：

- **0 秒冷启动瞬开**：本地缓存会话与消息快照，启动无白屏，后台切网静默重连 `/ws`；
- **四大原生空间**：
  - **对话**：交互式下拉收键盘、三水滴融合式玻璃输入舱、代码块一键复制、工具调用折叠时间线、行内权限审批卡、相册/相机/文件直传、原生触控缩放远程浏览器视窗；
  - **目标**：目标任务进度追踪、状态管理与 Cron 定时任务开关/手动触发；
  - **能力**：模型、内置工具、外部 MCP 与远程设备开关，以及 `SOUL.md` / `MEMORY.md` 灵魂记忆原生编辑器；
  - **设置**：多通道优选、配对码生成/扫描、模型网关一键探测与连通性测试、预算与审批护栏配置。

### iOS 模拟器一键构建运行

前置依赖：Xcode 与 `xcodegen`（`brew install xcodegen`）。

```sh
cd mobile/ios
./build-install.sh
```

### iOS 真机签名安装

可在 `mobile/ios/.env.local`（已被 Git 忽略）中填入你的个人 Apple 开发者 Team ID：

```sh
DEVELOPMENT_TEAM=你的AppleTeamID
PRODUCT_BUNDLE_IDENTIFIER=ai.telos.mobile
```

连上并解锁 iPhone 后运行：

```sh
./mobile/ios/install-device.sh
```

## 3. Android 客户端构建与调试

前置依赖：JDK 17、Android SDK Platform 35、Android Build Tools 35.0.0。

```sh
cd mobile/android
./build.sh
```

构建产物位于 `mobile/android/app/build/outputs/apk/debug/app-debug.apk`。

> **网络说明**：Android 网络安全配置默认仅对本机回环（`localhost` / `10.0.2.2`）放行明文 HTTP；真机跨局域网或公网连接建议使用自托管 HTTPS 隧道（如 Cloudflare Tunnel / Caddy）或 Telos Relay。在 Android 模拟器上可通过 `adb reverse tcp:8787 tcp:8787` 直连宿主电脑。
