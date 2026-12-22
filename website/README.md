# Telos Official Website (`website/`)

Telos 项目的纯静态官方宣传网站（支持 **晴空浅色 Mist Porcelain / 深海暗色 Ocean Slate** 双主题切换、**中/英双语** 实时切换、**五态情绪陶瓷小白鲸伴侣 + 连主机绿点/手机独立灰点状态胶囊**，以及内置 **聊天流 Generative UI 动态资源小卡片、CDP 实时浏览器接管与多端无感同步** 的交互式工作台模拟器）。

## 本地预览

```bash
cd website
python3 -m http.server 8090
# 浏览器打开本地 8090 端口预览页面
```

## 部署方式

本目录为纯静态零构建依赖产物（HTML + CSS + JS + 压缩后的 WebP/MP4 资源），仓库内置 `.github/workflows/pages.yml` 会在 `website/**` 推送至 `dev` 或 `main` 分支时自动发布至 GitHub Pages，也可直接托管至任意静态平台：
- **GitHub Pages**：自动通过 GitHub Actions 部署 `./website`（在线地址：`https://catnuko.github.io/Telos/`）
- **Cloudflare Pages / Vercel / Netlify**：Framework 选 `None`，Build output directory 填 `website`
- **Caddy / Nginx**：直接将站点 `root` 指向 `website/`
