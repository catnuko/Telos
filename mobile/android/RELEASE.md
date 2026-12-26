# Android 正式版签名约定

从 v0.2.0 起使用固定的长期发行密钥；以后不要为新版本重新生成密钥，否则老用户无法覆盖升级。

- 签名文件（构建 Mac）：`~/.android/telos-release/telos-release-v2.p12`
- 口令：macOS 钥匙串，服务名 `ai.telos.android.release.v2`，账户为当前系统用户。口令不写入 Git、环境配置文件、日志或聊天。
- 密钥别名：`telos-android-release`
- 证书 SHA-256：`66fd82b96e176008a43dc5245c814533c5c04655df56688f76d1fe15dc18d750`

在构建 Mac 上用 Gradle 执行 `:app:assembleRelease`，然后从仓库根目录运行：

```sh
./mobile/android/sign-release.sh mobile/android/app/build/outputs/apk/release/app-release-unsigned.apk Telos-<version>-android.apk
```

脚本从钥匙串读取口令，仅在本地使用；签名后验证证书指纹和 ZIP 对齐。发布前确认 `versionName` 与版本号一致、`versionCode` 递增，并进行真机测试。旧 v0.1.0 使用不同签名，不能覆盖升级至 v0.2.0。

请妥善、独立备份长期密钥与口令（密钥库不能上传公共仓库）。如果密钥不可访问，先联系项目所有者恢复，不要自动换钥匙。
