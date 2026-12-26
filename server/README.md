# Telos 无桌面服务器

Linux x86_64 和 ARM64 共用同一个 npm 安装包，要求 glibc、Node.js 22 或更新版本、npm。包中包含预编译的后端、Web 管理页、运行依赖和两种架构的 Moli 及许可证。服务器无需安装 Electron、Chrome、桌面系统、Git 或 pnpm。

## 安装

下载 [v0.2.0 Linux 离线安装包](https://github.com/catnuko/Telos/releases/download/v0.2.0/catnuko-telos-0.2.0.tgz)，也可按本文末尾的「从仓库构建」自行生成。

在 Ubuntu 24.04 或 Debian 上先安装字体和字体库。用独立的普通用户运行助手，避免赋予它系统管理权限。

```bash
sudo apt-get install -y --no-install-recommends libfontconfig1 fonts-dejavu-core fonts-noto-cjk
npm install -g --offline --ignore-scripts --no-audit --prefix "$HOME/.local" ./catnuko-telos-0.2.0.tgz
export PATH="$HOME/.local/bin:$PATH"
telos init
telos start
telos doctor
```

首次安装可将 PATH 设置写入自己的 shell 配置。telos start 会启用当前用户的 systemd 服务。需要在退出 SSH 后或重启后自动运行时，由管理员执行 `sudo loginctl enable-linger 用户名`。没有 systemd 用户会话时可用 `telos run` 在前台运行，交由现有进程管理器托管。

## 访问与配置

默认只监听 127.0.0.1:8787。可从自己的电脑执行 `ssh -N -L 18787:127.0.0.1:8787 用户名@服务器地址`，在浏览器打开 http://127.0.0.1:18787 。在服务器的私密终端查看 `~/.telos/server.env` 中的 TELOS_ACCESS_TOKEN 并登录，在 Web 设置中添加模型及 API Key。初始口令随机生成，重复初始化会保留原值。对手机配对、新增模型和旧主机迁移分别确认，不会自动复制另一台主机的凭证或聊天记录。

已有支持 WebSocket 的 HTTPS 反向代理时，指向 127.0.0.1:8787 并转发原始 Host 和 X-Forwarded-Proto。执行下列命令告知手机如何访问主机，替换示例域名。设置 public-url 只会声明已有入口。

```bash
telos config --public-url https://assistant.example.org
telos restart
telos pair
```

也可在 Web 设置中启用自己的 Telos 中继，连接成功后执行 `telos pair`。iPhone 打开「设置 → 主机与连接」扫码，二维码只能使用一次，5 分钟过期。不要转发配对链接或长期口令。

只有在受信任私网且防火墙已限制访问时才使用 `telos config --lan`，这会监听所有网卡。用 `telos config --local` 恢复本机监听。修改后执行 `telos restart`。避免把 8787 直接暴露在互联网。服务器模式即使是本机访问也要求口令，口令和监听范围由服务器管理。

## 运维

- `telos status` 查看模型和浏览器状态。没有模型也能管理服务和测试浏览器。
- `telos doctor` 在运行中的服务上启动 Moli 测试空白页，字体库缺失时请安装上面列出的依赖。
- `telos logs` 查看最近的服务日志。`telos stop` 停止服务并取消自启。
- `telos update ./新版本.tgz` 从可信本地包离线更新全局安装，重启正在运行的服务。更新前先备份数据并保留旧包。
- 数据目录默认是 `~/.telos`，其中包含配置、密钥、历史、Moli 登录状态以及 workspace 工作区。可在首次初始化前指定绝对路径 TELOS_HOME。一名系统用户运行一个受管实例。备份时先停服务，保留隐藏文件并妥善保护备份。
- Moli 按需启动，手机可以在实时浏览器中查看页面、接管并交还。默认阻止浏览器直接请求内网地址。Mac 的个人浏览器登录状态不会迁移到 Linux。

## 从仓库构建

在仓库根目录安装锁定的开发依赖后执行 `npm run package:server`。产物位于 `release/server/`。构建器会使用单独的临时目录、server/package-lock.json 和校验过的 Moli 官方归档。可用 MOLI_ARCHIVE_DIR 指向含原始文件名的本地归档目录。不会发布到 npm。

在目标 Linux 主机上用 `node scripts/test-server.mjs ./安装包.tgz` 测试隔离安装、鉴权、扫码和浏览器，测试仅访问公开示例页。构建机上可通过 `npm run package:server -- --native` 生成当前平台测试包，位于 release/server/native/。

