<p align="center">
  <a href="https://catnuko.github.io/Telos/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="website/assets/telos-night.jpg">
      <img src="website/assets/telos-ios.jpg" width="100%" alt="Telos 在 iPhone 上的事务、主聊和空间界面">
    </picture>
  </a>
</p>

<div align="center">

# Telos

**开源、可自托管的个人 AI 助手**

[官网](https://catnuko.github.io/Telos/) · [下载](https://github.com/catnuko/Telos/releases/latest) · [快速开始](#快速开始) · [English](README.en.md)

</div>

周六想去海边拍日出？和 Telos 聊聊，它会把出发时间和路线排成一张卡片。连上常开的电脑，还可以让它每周五查一次天气。拍到喜欢的风景，就把机位加进自己的地图。

| 在 iPhone 上 | 可以这样说 | 接下来 |
| --- | --- | --- |
| [主聊](website/assets/chat-light.webp) | 周六想去海边看日出，帮我安排一下。 | 在对话里看行程卡片，接着调整时间或路线。 |
| [事务](website/assets/goals-light.webp) | 每周五帮我看看周末的天气。 | 查看任务进度、下次运行时间，按需暂停或修改计划。 |
| [空间](website/assets/spaces-light.webp) | 把喜欢的拍摄地点做成地图。 | 生成一个可以反复打开、继续添加地点的小应用。 |

图片来自 iPhone 模拟器中的 iOS 开发版，使用示例数据。[放大查看浅色和深色界面](https://catnuko.github.io/Telos/#showcase)。

## 快速开始

当前 [v0.2.0](https://github.com/catnuko/Telos/releases/tag/v0.2.0) 提供 macOS（Apple 芯片）、Windows x64 和 Linux 服务器安装包，iOS 请自行签名构建。Android 的正式签名安装包目前仍为 [v0.1.0](https://github.com/catnuko/Telos/releases/tag/v0.1.0)，界面和功能可能与新版源码不同。

| 平台 | 安装方式 |
| --- | --- |
| Android | [下载 v0.1.0 APK](https://github.com/catnuko/Telos/releases/download/v0.1.0/Telos-0.1.0-android.apk) |
| macOS · Apple silicon | [下载 v0.2.0 DMG](https://github.com/catnuko/Telos/releases/download/v0.2.0/Telos-0.2.0-arm64.dmg) |
| iPhone | [用 Xcode 构建](#ios) |
| Windows x64 | [安装程序](https://github.com/catnuko/Telos/releases/download/v0.2.0/Telos-0.2.0-setup.exe) · [便携 ZIP](https://github.com/catnuko/Telos/releases/download/v0.2.0/Telos-0.2.0-win64.zip) |
| Linux x64 / ARM64 | [离线 npm 安装包](https://github.com/catnuko/Telos/releases/download/v0.2.0/catnuko-telos-0.2.0.tgz) · [服务器部署指南](server/README.md) |
| Web · Docker | [运行源码或自托管](#自托管) |

第一次使用时，在设置里添加模型接口并选择默认模型。可以使用 OpenAI、Anthropic 或兼容的本地服务。独立使用 iPhone 时，无需电脑运行 Telos。模型请求仍会发往所配置的服务，费用取决于服务提供方。

### iOS

在 Mac 上安装 Xcode 和 XcodeGen，打开一个 iOS 17 或更高版本的模拟器，再运行以下命令。

```sh
brew install xcodegen
git clone --branch v0.2.0 https://github.com/catnuko/Telos.git
cd Telos
./mobile/ios/build-install.sh
```

真机安装时，在本地文件 `mobile/ios/.env.local` 中设置 `DEVELOPMENT_TEAM` 和唯一的 `PRODUCT_BUNDLE_IDENTIFIER`。连接并解锁 iPhone，从仓库根目录运行 `./mobile/ios/install-device.sh`。

### 自托管

从源码启动 Web 和主机服务需要 Node.js 22 或更新版本以及 pnpm。已有仓库的用户可以直接在根目录运行安装和构建命令。

```sh
git clone --branch v0.2.0 https://github.com/catnuko/Telos.git
cd Telos
pnpm install
pnpm build
pnpm start
```

打开 [本机 Web 界面](http://127.0.0.1:8787)。也可以在手机浏览器访问已配对的主机，将 Web 应用添加到主屏幕。

**Docker Compose**

在仓库根目录的本地 `.env` 文件中设置 `TELOS_ACCESS_TOKEN` 为长随机口令，再运行以下命令。

```sh
docker compose up -d --build
docker compose ps
```

默认端口为 `8787`。命名卷 `telos_home` 和 `telos_workspace` 分别保存运行状态和工作区文件。远程访问请使用 HTTPS 或受信任的私有网络。

## 手机与电脑如何配合

- **在手机上** — 主聊保存日常对话，旁聊用于临时话题。模型、技能和自定义资料可以保存为资源，供以后使用。
- **连接电脑** — 在电脑端设置中生成配对码，在手机「设置 → 主机与连接」中扫码。配对后可同步会话和事务，并使用主机上的文件、终端和浏览器。定时执行依赖主机保持在线。
- **控制权限** — 可在审批界面确认或拒绝需要授权的操作。主机工具以运行 Telos 的系统用户权限执行。只连接信任的设备和服务。

<details>
<summary>架构、开发与打包</summary>

SwiftUI 和 Jetpack Compose 客户端有各自的本机执行引擎。连接主机后，Fastify 服务负责协调模型调用、工具、审批和调度。Web、Electron 和 CLI 共享主机状态，服务通过事件日志恢复进度。

| 用途 | 在仓库根目录运行 |
| --- | --- |
| Web 开发 | `pnpm dev` |
| 桌面开发 | `pnpm dev:desktop` |
| 检查与测试 | `pnpm typecheck` · `pnpm test` |
| 桌面打包，在对应平台执行 | `pnpm package:mac` · `pnpm package:win` |
| Android · JDK 17 + SDK 35 | `./mobile/android/build.sh` |
| 主机运行时查看状态与任务 | `pnpm cli status` · `pnpm cli tasks` |

</details>

[反馈问题](https://github.com/catnuko/Telos/issues) · [贡献代码](https://github.com/catnuko/Telos/pulls) · [Apache License 2.0](LICENSE)
