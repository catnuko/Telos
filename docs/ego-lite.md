# Telos 浏览器设置

## 助手专用模式（Moli）

新安装的桌面版默认使用内置 Moli。已有配置保留原 Profile 或停用状态。结束当前浏览器任务后，在桌面端或已配对的 iOS 客户端打开「设置 → 浏览器」，选择模式并保存，再点「测试连接」。切换模式不会复制 Cookie，也不会清除原有登录状态。浏览器不可用时不会自动切换到个人账号。

Moli 在主机上运行，使用 Telos 数据目录下的 moli-profile。一个 Telos 数据目录共用一份网站登录状态，各任务各自管理标签页。网页内容可能发送给模型。请在「实时浏览器」接管登录，完成后交还助手。Moli 没有独立的主机窗口，默认禁止直接访问内网地址，自动弹出的新窗口会被关闭。遇到需要新窗口的登录流程时，可结束任务并切换到 Ego Lite。最后一个任务结束时释放进程。

## 源码运行和打包

源码运行前执行 `pnpm prepare:moli`。桌面打包命令 `pnpm package:mac` 和 `pnpm package:win` 会准备运行时，校验 SHA-256 并附带许可证。可以设置 HTTPS_PROXY，或用 MOLI_ARCHIVE 指定本地官方压缩包。版本、平台和校验值在 scripts/prepare-moli.mjs 中固定。更新时同步替换版本和校验值并重新验证。运行 `pnpm exec tsx scripts/test-moli.mjs` 可用临时数据目录和公开示例网页验证浏览、画面、接管、并发任务和模式切换。

## 个人协作模式（Ego Lite）

1. 在运行 Telos 的 Mac 登录会话中安装 [Ego Lite](https://www.egolite.ai/)，完成浏览器初始设置。使用浏览器自带的 ego-browser，运行 `ego-browser --version` 核对版本。日常账号由本人在浏览器中登录。
2. 在「设置 → 浏览器」选择「个人协作 · Ego Lite 默认 Profile」并保存。远程使用仍需设置 Telos 访问口令并通过认证。
3. 要固定使用其他 Profile，结束当前任务后到「设置 → 浏览器」，点「测试连接并列出 Profile」，选择并保存。选择「跟随 Ego Lite 默认设置」可恢复自动选择。已保存的手动选择继续有效。
4. 在聊天里要求助手查阅网页。打开实时浏览器可旁观，点击「接管操作」取得输入权。完成后点击「交还给助手」。切换任务时在 iOS 左上角菜单或桌面实时视图选择对应任务。
5. 按需启动默认开启。禁用后先自行打开 Ego Lite。只想停用接入时，关闭当前任务，将 Profile 设为「停用浏览器」并保存。

## Ego Lite 权限与控制

- 设置保存在 Telos 数据目录的 ego-browser.json，仅包含 Profile ID 和运行选项。新任务根据 Ego Lite 的默认标记选择配置，断线重连仍使用原任务的 Profile。Telos 不复制 Profile，不从 iPhone 导入网站凭据。
- 任务通过官方 `createTaskSpace` 创建。在读取页面、生成画面和发送输入时检查 Space 身份、Profile、控制权和 agent 创建的标签。不会认领现有用户 Space，也不关闭浏览器进程。
- 助手可以直接浏览各个 HTTP/HTTPS 网站、打开搜索结果网址、新开或切换任务标签页。助手可读取该 Profile 登录后的网页，内容可能发送给模型。含用户名或密码的地址和非网页协议仍被拒绝。登录、扫码和验证请本人接管。
- 点击按钮、填写或提交表单、上传下载、截图等仍需审批。请核对具体操作，尤其是下单、付款、删除、发送和发布。
- 手机接管期间由 Telos 独占输入。Mac 原生接管时，Ego Lite 暂停程序操作。请在 Mac 中交还控制。如果用户结束 Space，重新发起任务。连接失效时不会自动重放操作。
- 使用 Page 范围的 CDP 画面流，静止时复用缓存。需要补帧时按实际视口截图。停止观看后几秒钟内结束取帧。锁屏和系统睡眠不同，主机休眠时无法继续运行本地任务。
- 默认为空闲 3 分钟后回收，检查周期 4 秒。活动运行、接管、持续观看期间保留。退出 Telos 时只结束由助手控制的任务，用户接管中的 Space 保留给用户。
- 交还后，前台任务刷新快照并通知原会话继续。后台独立运行的任务不会把页面交给另一个会话。后台任务已结束时需重新下达任务。页面渲染、验证识别和模型判断都可能出错，请核对付款、删除、发布和发送等操作。

## Ego Lite 部署范围

当前实现适用于同一 macOS 用户会话中的 Telos 和 Ego Lite，使用私有 Unix 套接字与官方 CLI 通信。iOS、Android、Web 和 Electron 作为客户端连接 Mac。独立手机模式、Windows、Linux 和 Docker 后端不提供这个适配器。Docker 镜像不安装 Chromium，也不挂载主机个人资料。其他 API 和静态网页抓取仍可独立运行。

## 验证

在 Apple Silicon Mac 上，从仓库根目录运行以下指令。使用专用 iOS 模拟器，先启动它并将其标识写入环境变量 SIM。运行带授权选项的检查前需本人确认允许使用默认 Profile 访问本机临时测试站点。测试只使用自己新建的临时任务，模拟账号标记 60 秒后失效。

```sh
D=$(mktemp -d)
bash scripts/ego-check/build-simulator.sh "$D"
xcrun simctl install "$SIM" "$D/TelosEgoProbe.app"
swift scripts/ego-check/fixture.swift "$D"
node scripts/ego-check/check.mjs "$SIM" --fixture "$D"
node scripts/ego-check/check.mjs "$SIM" --authorized-profile default
node --import tsx scripts/ego-check/telos.mjs "$SIM" --authorized-default
```

最后一条测试在单 Profile 环境运行独立 Telos 后端、临时工作区和 iOS 协议测试应用。Swift 测试应用通过 HTTP 发送预设动作，无法代替真机触控、动态键盘、扫码和 Mac 原生交接验收。

官方参考包括 [Space](https://www.egolite.ai/document/zh/docs/space)、[Profile](https://www.egolite.ai/document/zh/docs/multiple-profiles)、[SDK](https://github.com/citrolabs/ego-lite/tree/main/package/ego-browser) 和本机版本的 `ego-browser skill`。

## 2026-12-23 本机验收记录

环境为 Mac 的 macOS 27.2.1、Ego Lite 和 CLI 0.6.5.39。取帧时系统会话报告锁屏。只访问本机临时网页，未检查日常标签。两次验收分别覆盖同一授权 Profile 的两个任务空间共享模拟登录标记，以及 iPhone 模拟器测试应用通过 Telos 后端接收真实 JPEG、点击、中文输入、回车、滚动、交还和刷新引用。

| 测量对象 | 本机结果 |
| --- | --- |
| 已运行 Ego Lite，新任务至返回快照 | 单次 259 ms |
| 静止测试页 | 6.23 s 中 1 张 JPEG，共 7577 字节，另有 10 次空响应 |
| 动态页观看 | 15.01 s 中 78 帧，655008 字节，本地 HTTP 请求时长中位数 10 ms、P95 为 14 ms |
| 接管模式 | 8.14 s 中 47 帧，292140 字节，本地 HTTP 请求时长中位数 15 ms、P95 为 97 ms |
| 模拟模型接入真实定时任务调用和默认回收 | 成功打开测试页，任务结束约 183.7 s 后释放 |
| 断开专用 CLI 后按原 Space 重新连接 | 已有输入保留，新引用可读 |

流量为 Mac 回环地址测得的 JPEG 载荷，不包含协议开销。时延不包含真实手机网络和显示。另一次 24 秒原生画面流测试，Ego Lite 进程 RSS 合计在新任务前后分别约 1169 和 1276 MiB，期间浏览器进程 CPU 抽样为 7.9% 至 35.1%。其他任务和共享内存影响统计，不能当作独占开销。

通过 TypeScript、81 项自动化测试、Web、后端、Electron、Android Debug、iOS 模拟器及未签名设备编译。真机安装单独处理。尚未验证用户日常登录网站、亮屏时的焦点与 Mac 人工交接、浏览器冷启动和崩溃、系统睡眠、长时间稳定性。未重新启动旧引擎做对照。
