# Telos 跨公网（非同一局域网）手机与电脑双向互联技术研究与架构设计

> **研究基准**：基于 `catnuko/Telos`（`dev` 分支，2026-12-19 最新代码）源码级审计，涵盖 `src/daemon/network.ts`、`src/daemon/auth.ts`、`src/daemon/clients.ts`、`src/daemon/server.ts`、`src/daemon/engine.ts` 以及 `mobile/ios/Sources/TelosMobileApp.swift` 与 `mobile/android`。

---

## 一、现状源码诊断：为什么目前走出局域网就连不上？

通过对当前守护进程与移动端源码的逐行排查，手机与电脑在异地（如手机用 5G 蜂窝网络、电脑在家里宽带或公司内网）无法直连，主要由以下 **4 个具体技术约束** 决定：

### 1. 地址发现仅覆盖本地网卡与虚拟局域网（`src/daemon/network.ts`）
- `discoverLanEndpoints(port)` 当前仅扫描本机网卡的 RFC1918 私网段（`192.168.x.x`、`10.x.x.x`、`172.16-31.x.x`）与 Tailscale CGNAT 网段（`100.64.0.0/10`）。
- 家庭宽带与手机蜂窝网络普遍处于运营商级 NAT（CGNAT）与防火墙之后，外部网络无法直接向电脑的 `8787` 端口发起 TCP 入站连接。

### 2. 移动端安全策略强制非局域网必须走 HTTPS / WSS（`TelosMobileApp.swift`）
- 在 `mobile/ios/Sources/TelosMobileApp.swift` 的 `TelosURLPolicy.parse()` 中有明确的硬性校验：
  ```swift
  if scheme == "https" { return url }
  if scheme == "http", isLocalOrLANHost(host) { return url }
  return nil
  ```
- **直接推论**：如果仅用传统 `frp` 在云服务器上暴露一个裸明文端口（如 `http://<云服务器IP>:8787`），**iOS 原生端会直接拒绝解析**；同时 iOS Safari 全屏 PWA、剪贴板粘贴截图与 WebCrypto API 也强制要求 HTTPS 安全上下文（Secure Context）。因此，**跨网方案必须具备合法的 TLS（HTTPS + WSS）证书**。

### 3. 根路径（Origin Root）强假设：不能用 URL 子路径区分多台电脑
- `TelosMobileApp.swift` 的 `cleanOriginString(url)` 在扫码消费 `/pair?code=...` 后，会清空 URL 的 `path`（`comp.path = ""`），只保存根域名 Origin；
- `src/daemon/server.ts` 中 `/pair` 验证成功后执行 `reply.redirect('/')`，会话 Cookie `Path=/`，且前端 `src/web/api.ts`（`/api/...`）、实时事件流（`/ws`）、动态小白鲸视频（`/mascot/*.mp4`）均使用站点根相对路径。
- **架构铁律**：中继服务器必须采用 **独立子域名路由**（例如 `https://<tunnel-id>.relay.telos.example` 或专属子域名 `https://telos-home.yourdomain.com`），**绝不能采用 `https://relay.example.com/device/<id>/` 子路径转发**，否则扫码跳转、Cookie 作用域与静态资源加载会全部失效。

### 4. 蜂窝网络频繁切换公网 IP 会触发「设备分裂」与「踢出绕过」（`src/daemon/clients.ts` & `auth.ts`）
- **好消息**：`auth.ts` 的 `isSecureRequest()` 已原生支持识别反向代理注入的 `X-Forwarded-Proto: https` 自动附加 `Secure` Cookie 属性；`clients.ts` 的 `extractRawIp()` 也已原生读取 `X-Forwarded-For`。
- **隐患点**：
  1. `clientKeyFromRequest()` 目前用 `sha256("telos-dev-v1|" + ip + "|" + (hint || ua))` 计算设备 ID。手机在外面走动（电梯、地铁、Wi-Fi 切 5G、基站切换）时，公网 IP 每几分钟就会变化，会导致 **5-Tab 工作台「设备」列表里同一台 iPhone 分裂出十几个重复设备**；
  2. `auth.ts` 当前的 `telos_session` Cookie 值是全局固定的 `tokenDigest(accessToken)`，而踢出设备（`disconnectClient`）拉黑的是含 `ip` 的记录——一旦手机公网 IP 变动，已被踢出的旧 Cookie 又能重新通过鉴权。

---

## 二、方案全景对比：个人自用 vs. 产品级内置能力

针对 **「你自己日常使用最快最稳」** 与 **「把异地互联做成 Telos 开源产品的开箱即用特性」** 两个不同目标，共梳理出 4 种主流路径：

### 方案 A：Cloudflare Named Tunnel 反向隧道（个人自用首选 · 零服务器成本）
- **原理**：电脑本机运行 `cloudflared`，主动向最近的 Cloudflare 边缘节点建立出站 QUIC/HTTP2 隧道，绑定你自己的子域名（如 `https://telos-home.bookmark-sync.top` -> 本机 `localhost:8787`）。
- **优点**：
  - **永久免费、零运维、自动签发 HTTPS/WSS 证书**，不受试用期 VPS 到期影响；
  - **不占 iPhone 的 VPN 槽位**（对中国区 iOS 用户极其关键：Tailscale/WireGuard 会抢占系统唯一的 VPN 通道，与日常网络代理工具冲突；而 HTTPS 隧道让 Safari 全屏 PWA 和原生 `TelosMobile` 直接无感连接）；
  - 电脑端 Telos 甚至无需监听 `0.0.0.0`，保持仅监听本机回环即可对外安全提供服务。
- **局限**：国内移动网络直连 Cloudflare 偶有晚高峰延迟波动（通常 80ms–180ms，对聊天、审批与 10fps 浏览器接管完全够用）；且属于个人手动配置，普通非技术用户不会自己配域名。

### 方案 B：Tailscale / 自建 Headscale（WireGuard 虚拟局域网）
- **原理**：在云服务器部署开源 `Headscale` 控制面（或直接用官方 Tailscale）+ 自建国内低延迟 DERP 中继节点，给手机和电脑分配固定的 `100.64.x.x` 虚拟内网 IP。
- **优点**：点对点 UDP 打洞成功后延迟极低（同城可低至 5–15ms），且 Telos 的 `network.ts`（`isTailscaleIp`）与 `TelosMobileApp.swift` **现成已原生支持 `100.x` 地址**，零代码改动即可用。
- **局限**：手机必须后台常驻 VPN 客户端，在 iOS 上会与其它代理软件互斥抢占系统 VPN 开关。

### 方案 C：私有云服务器 + Caddy 泛域名自动 HTTPS + Rathole / FRP
- **原理**：在一台低成本轻量云服务器（如国内 200Mbps 峰值轻量应用服务器，约 ¥24/月）运行 Caddy（自动管理 Let's Encrypt 证书）+ `rathole`（Rust 编写的高性能低内存反向隧道）或 `frps`。
- **优点**：国内三网 5G 直连延迟极低（20–35ms），不占手机 VPN 槽位，带宽与隐私 100% 自主可控。
- **局限**：仍需用户在电脑端额外装一个隧道客户端进程（注意：你现有的 Oracle Cloud E5 试用机仅剩约 0.5–1 个月有效期，适合做短期联调测试，长期自用建议优先用方案 A 或稳定轻量机）。

### 方案 D（产品终极形态 · 强烈推荐演进方向）：内置超轻量 `Telos Relay` 中继服务
- **定位**：让不懂域名、不懂公网 IP、不想折腾内网穿透的普通用户，在电脑端 **「设置 → 移动端」打开一个开关**，就能生成一张全球任何网络都能扫的二维码，把 Telos 的易用性真正拉齐 Meta Muse。

---

## 三、落地方案详解

### 阶段 1：5 分钟让你自己的 iPhone 在外网 5G 连回家里 Mac（零改架构立即可用）

你家里的 Mac 上**已经配置并运行着 `cloudflared`**（位于 `~/.cloudflared/config.yml`，已关联 `bookmark-sync.top`）。无需购买任何新服务器，只需两步：

1. **在 `~/.cloudflared/config.yml` 的 `ingress:` 中新增一行子域名映射**：
   ```yaml
   ingress:
     - hostname: telos-home.bookmark-sync.top
       service: http://localhost:8787
     - hostname: mcp-4ba5d58f275bf5aa0533.bookmark-sync.top
       service: http://localhost:3006
     - service: http_status:404
   ```
2. **注册 DNS 路由并重载 `cloudflared`**：
   ```bash
   cloudflared tunnel route dns 8e1c9d7d-1e55-4ea1-ab3c-26204cc4fd64 telos-home.bookmark-sync.top
   ```
3. **在 Telos 设置中开启访问口令（`accessToken`）**：
   - 电脑端生成一次性配对码后，访问 `https://telos-home.bookmark-sync.top/pair?code=<配对码>` 即可自动在 iPhone 写入 30 天有效的 `HttpOnly; Secure; SameSite=Lax` 会话 Cookie；
   - 添加到 iPhone 主屏幕后，无论你在家里 Wi-Fi 还是外面 5G 蜂窝网络，点开图标都是同一个全屏原生感 Telos！

---

### 阶段 2：将跨网互联内化为 Telos 核心架构（`Telos Relay` 设计蓝图）

为了让所有 Telos 用户（以及你未来的多设备：家里 Mac + 公司 Windows + 随身 iPhone）原生具备跨公网双向互联能力，建议按以下 **4 个模块** 演进（核心中继服务端仅需 **~350 行零外部数据库依赖的 TypeScript/Node 22 代码**，与 Daemon 哲学完全一致）：

#### 1. 拓扑与单连接多路复用协议（Outbound WebSocket Tunnel）

```text
[iPhone 5G / Safari PWA / 原生壳]                 [家里 Mac / 公司 Win · Telos Daemon]
              │                                                    │
              │ 1. HTTPS / WSS                                     │ 0. 主动出站长连接 (穿透一切 NAT)
              │ https://k9x4m2p8.relay.example.com                 │ wss://relay.example.com/_tunnel/connect
              ▼                                                    ▼
        ┌────────────────────────────────────────────────────────────────┐
        │                 Telos Relay Server (~350 LoC)                  │
        │  • Caddy / ACME 泛域名证书 (*.relay.example.com)                │
        │  • Ed25519 设备公钥指纹校验 -> 固定分配子域名 <nodeId>.relay...  │
        │  • 内存态流多路复用转发（零磁盘落盘、不存任何用户历史数据）        │
        └────────────────────────────────────────────────────────────────┘
```

- **为什么用「电脑端主动连出」的反向 WebSocket 多路复用？**
  - 电脑端完全不需要公网 IP、不需要 UPnP、不需要改路由器，哪怕在公司防火墙或校园网内，只要能上网访问 443 端口就能连上 Relay。
- **为什么用 Ed25519 公钥指纹生成固定 `<nodeId>` 子域名？**
  - 电脑首次开启远程连接时，在 `~/.telos/device_key.json`（经 `vault.ts` Keychain 加密保护私钥）生成一对 Ed25519 密钥，取公钥前 80 bit Base32 编码作为 `<nodeId>`（如 `k9x4m2p8a1b7c3d5`）。
  - 每次电脑睡眠唤醒或重启重连 Relay 时，通过签名 Challenge 证明自己持有私钥，即可**永远绑回同一个子域名**——用户添加到手机桌面的 PWA 图标永不失效，也不需要账号密码注册体系！
- **多路复用帧设计（Mux Frames over Binary WebSocket）**：
  - 在同一条 `wss://` 隧道内用 `1 byte FrameType + 4 bytes StreamID` 复用：
    - `0x01 HTTP_REQ_HEAD` / `0x02 HTTP_BODY_CHUNK` / `0x03 HTTP_RES_HEAD`（流式转发 API 与最大 16MB 附件上传，避免整包缓存在 Relay 内存）；
    - `0x10 WS_OPEN` / `0x11 WS_DATA` / `0x12 WS_CLOSE`（透明桥接手机 `/ws` 事件流）；
    - **弱网 CDP 画面自适应丢帧**：对 `/api/live/browser/frame` 实时浏览器画面请求，当手机处于弱网（上一帧尚未发完）时直接丢弃旧帧只发最新帧，保证远程接管浏览器永不粘滞卡死。

#### 2. 鉴权与客户端管理升级（修复蜂窝网换 IP 问题 · 必做 P0）

对现有 `src/daemon/auth.ts`、`src/daemon/clients.ts` 与 `src/daemon/network.ts` 做最小化精准升级：

1. **按设备签发独立会话凭证（Device-Bound Session Token）**：
   - 不再把 `tokenDigest(accessToken)` 直接作为所有设备共用的 Cookie；
   - 手机每次通过 `/pair?code=...` 或 `/api/auth/login` 登录成功时，Daemon 生成一条独立的 `{ sessionId, deviceId, createdAt, lastIp, ua, revokedAt }` 存入 `~/.telos/paired-devices.json`，并将 HMAC 签名后的 `sessionId.secret` 写入 `telos_session` Cookie。
   - **收益**：
     - 手机从家里 Wi-Fi 走到户外 5G 连续换 10 次 IP，Daemon 依然精准识别它是同一台 `ZhenYu的iPhone`，只更新 `lastIp` 而不分裂新设备；
     - 在电脑端点「移除设备」时直接标记该 `sessionId` 失效，**即时跨网强制下线，换 IP 也无法绕过**。
2. **二维码多端点自适应（`network.ts` 扩展 `remoteEndpoints`）**：
   - `createPairCode()` 同时返回：
     - **外出随身码（推荐默认展示）**：`https://<nodeId>.relay.../pair?code=...`（或你配置的 `TELOS_PUBLIC_URL`，在局域网和 5G 下都能通）；
     - **局域网极速直连码**：`http://192.168.x.x:8787/pair?code=...`（无外网环境兜底）。

#### 3. 零信任进阶：不信任中继服务器的端到端加密（Optional E2EE Blind Relay）

如果未来你为 Telos 社区提供一个公共免费 Relay（或者用户借用别人的中继服务器），如何确保 **「哪怕中继服务器被黑客入侵或管理员抓包，也看不到任何聊天文字、本地文件与审批指令」**？

- **URL Fragment 密钥锚点技巧**：
  - 电脑端生成配对二维码：`https://<nodeId>.relay.../pair?code=<otp>#ek=<Daemon_X25519_PubKey>`。
  - 根据浏览器 RFC 规范，**`#` 号后面的 Fragment 永远不会通过 HTTP 请求发送给服务器**！
  - 手机扫码后在本地 WebCrypto 读取 `#ek` 并与 Daemon 完成 X25519 密钥协商，派生出端到端会话密钥 `K_e2e`（存入手机 `localStorage` / Keychain），随后将 `/api/*` 与 `/ws` 业务载荷统一包裹在 `{ e2ee: 1, iv, ciphertext }` 信封内传输。
  - **效果**：Relay 服务器退化为纯粹的「盲管道（Blind Pipe）」，只负责转发密文字节，实现真正的端到端主权加密。

#### 4. 真正的「双向互联」：电脑主动唤醒外网手机 + 异地多机协同

用户走出家门后，「互相连接」包含两个方向的体验闭环：

1. **电脑 → 手机（锁屏主动推送：审批提醒与长任务完成通知）**
   - 当手机锁屏揣在兜里时，iOS Safari WebSocket 会在后台约 30 秒后被系统冻结休眠。
   - **解法（Web Push VAPID 标准）**：iOS 16.4+ 全屏主屏幕 PWA 与 Android 均原生支持免 App Store 上架的 **Web Push API**！
   - 手机配对成功后调用 `PushManager.subscribe()` 将加密 Push Subscription 注册给本机 Daemon；当电脑后台长任务遇到 `blocked(approval)` 需要你拍板，或定时任务发现异常时，Daemon 通过 Relay 的轻量推送转发口触发系统级锁屏通知，你抬手点开通知即可一键批准！
2. **手机 → 电脑 & 家里电脑 ↔ 公司电脑（跨网 `spawn_subagents` 设备池）**
   - **手机端轻量能力回传**：在现有 `/ws` 协议中增加可选客户端能力声明（如写入手机剪贴板、接收电脑推过来的文件触发系统分享面板、上报粗略快捷指令），让电脑主脑处理完任务后可直接把结果推送至手机。
   - **异地多电脑跨公网协同**：家里 Mac 与公司 Windows 电脑各自连入 Relay 获得稳定 HTTPS 地址后，只需在 Telos「能力与连接」中把对方填为外部远程设备（携带 Bearer Token），主脑调用 `spawn_subagents({ targetDeviceId: "dev-company-win" })` 即可直接跨城市、跨内网并行派活，完全复用现有 `src/daemon/mcp-client.ts` 的 Streamable HTTP 通道！

---

## 四、推荐分步落地路线图

1. **Step 0（立即可用 · 0 代码侵入）**：按上文「阶段 1」在你家里 Mac 的 `~/.cloudflared/config.yml` 加 2 行 `telos-home.bookmark-sync.top` 映射，今晚/明早即可零成本实现 iPhone 在 5G 网络下丝滑连接家里 Mac。
2. **Step 1（Daemon 基础跨网适配 · 约半天工作量）**：
   - 在 `settings.ts` / 设置「移动端」页增加 **「公网 / 隧道访问地址（Public URL）」** 配置项，打通 `createPairCode()` 生成外网 HTTPS 配对二维码；
   - 将 `auth.ts` + `clients.ts` 升级为 **按设备签发独立 `SessionGrant`**，彻底解决手机 5G 切换基站换 IP 导致设备列表分裂与踢出失效的问题。
3. **Step 2（内置一键 `Telos Relay` 服务与客户端 · 约 1–1.5 天工作量）**：
   - 新增 `src/relay/server.ts`（含 `Dockerfile.relay` 与 Caddy 一键泛域名配置，可部署在任意轻量云服务器）与 `src/daemon/tunnel-client.ts`（Ed25519 固定子域名 + 单 WS 多路复用 + 自动指数退避重连 + CDP 画面弱网丢帧）；
   - 在「设置 → 移动端」提供一键开启远程中继开关与实时连接延迟指示。
4. **Step 3（锁屏推送与端到端盲中继加密 · 进阶增强）**：
   - 接入 PWA Web Push VAPID 锁屏审批通知；
   - 为公共中继模式开启 `#ek=` X25519 + AES-256-GCM 端到端加密信封。
