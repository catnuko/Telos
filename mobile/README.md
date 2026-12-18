# Telos 移动端外壳（iOS / Android）

这两个轻量原生外壳直接承载 Telos 守护进程的 Web 终端，不在手机端重复塞入一套本地 Agent 运行时。会话、记忆、资源池、定时任务和审批状态全部保存在你的 Telos 守护进程里；桌面、浏览器与手机共用同一条实时事件流。

## 1. 先启动 Telos 守护进程

在电脑上运行桌面端 `Telos.app`，或通过命令行启动守护进程（默认监听 `8787` 端口）：

```sh
pnpm build && pnpm start
```

> 若需要真机通过局域网或外网访问，建议配合 Tailscale / Caddy / Cloudflare Tunnel 暴露为自托管 HTTPS 域名，或在可信局域网内通过 `TELOS_HOST=0.0.0.0` 启动（iOS 外壳支持本机、局域网 HTTP 与任意 HTTPS 域名；Android 默认仅对回环地址开放明文 HTTP，远程建议走 HTTPS）。

## 2. iOS 模拟器构建

前置依赖：Xcode 命令行工具与 `xcodegen`。

```sh
cd mobile/ios
./build-install.sh
```

脚本会生成 `TelosMobile.xcodeproj`、编译未签名模拟器 `TelosMobile.app`，并在检测到已启动的模拟器时自动安装并拉起。iOS 模拟器的 `http://localhost:8787` 会直接访问宿主 Mac 上的 Telos 守护进程。

自动化启动时可通过环境变量跳过表单直接连接：

```sh
SIMCTL_CHILD_TELOS_MOBILE_URL="http://localhost:8787" xcrun simctl launch booted ai.telos.mobile
```

## 3. Android 构建与调试

前置依赖：JDK 17、Android SDK Platform 35、Android Build Tools 35.0.0。`build.sh` 会自动探测 macOS 默认的 `~/Library/Android/sdk` 与 Homebrew `openjdk@17`，并下载校验 SHA-256 后的 Gradle 8.11.1：

```sh
cd mobile/android
./build.sh
```

构建产物位于 `mobile/android/app/build/outputs/apk/debug/app-debug.apk`。在运行中的 Android 模拟器上执行端口转发即可直接连接默认地址 `http://localhost:8787`：

```sh
adb reverse tcp:8787 tcp:8787
```

## 4. 移动端界面适配

- **Web 响应式层**：`index.html` 启用了 `viewport-fit=cover` 与 `interactive-widget=resizes-content`；在窄屏（手机 / 分屏）下，顶部栏提供「对话」与「事务 / 能力」抽屉入口，设置弹窗自动切换为顶部横向标签页；触控设备输入框字号 ≥ 16px、主要按钮触控高度 ≥ 40px。
- **原生外壳层**：iOS 通过 `KeyboardCover` 跟随系统软键盘高度抬升 WebView；Android 通过 `WindowInsets` 同时处理系统状态栏、导航栏与 Android 15+ 的 IME 软键盘避让；两端均将外部链接交由系统浏览器打开，并保留用户的深浅色主题与视图模式偏好。
