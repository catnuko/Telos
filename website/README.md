# Telos 官网

[在线页面](https://catnuko.github.io/Telos/)使用静态 HTML、CSS 和 JavaScript，无构建步骤。请从仓库根目录运行以下命令，然后打开 [本地预览](http://127.0.0.1:8090/)。

```sh
python3 -m http.server 8090 --directory website --bind 127.0.0.1
```

## 内容与素材

- `index.html` 包含中英文文案、各平台入口和分享信息。`app.js` 负责语言、主题、截图切换、放大和小海豚表情。语言与主题偏好保存到浏览器本地。
- `assets/chat-*.webp`、`goals-*.webp` 和 `spaces-*.webp` 是 iPhone 17 模拟器中的主聊、事务和空间。每个界面有浅色和深色两张图，使用示例数据。更新时请复核对话、日期、账号与通知，避免放入私人内容。
- `assets/dawn.webp` 与 `night.webp` 是参照 Telos 小海豚生成的背景。手机边框由 CSS 绘制，界面使用 SwiftUI 原始截图。
- `assets/telos-ios.jpg` 和 `telos-night.jpg` 是 GitHub 首页的 1600 × 840 双主题封面。前者同时用于官网分享卡片。
- 变更下载方式时，请同步检查仓库根目录的两份 README 和官网链接。iOS 构建说明跟随 `dev` 分支。

## 发布与验收

[Pages 工作流](../.github/workflows/pages.yml)在 `main` 或 `dev` 收到涉及 `website/**` 的推送后部署此目录。两个分支共用线上地址。

发布前检查桌面与手机视口，切换语言和主题，确认三张图可以放大、左右切换及关闭。发布后检查线上封面、下载链接和 GitHub 首页的浅色与深色图片。
