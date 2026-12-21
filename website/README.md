# Telos Official Website (`website/`)

Telos 项目的纯静态官方宣传网站（支持 **晴空浅色 Mist Porcelain / 深海暗色 Ocean Slate** 双主题切换、**中/英双语** 实时切换、**5 种情绪陶瓷小白鲸动态伴侣** 与 **交互式 5-Tab 助手工作台预览舱**）。

## 本地预览

```bash
cd website
python3 -m http.server 8090
# 浏览器打开 本地 8090 端口预览页面
```

## 部署方式

本目录为纯静态零构建依赖产物（HTML + CSS + JS + 压缩后的 WebP/MP4 资源），可直接托管至任意静态平台：
- **GitHub Pages**：将发布目录指向 `website/`
- **Cloudflare Pages / Vercel / Netlify**：Framework 选 `None`，Build output directory 填 `website`
- **Caddy / Nginx**：直接将站点 `root` 指向 `website/`
