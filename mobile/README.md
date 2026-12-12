# 音境 OnKyou（おんきょう）Android 版

支持独立读取手机本地音声库与局域网连接电脑端音声库。连接电脑时，在同一个可信局域网内可浏览电脑音声库、收藏和播放列表，实时收听音频，并播放已索引的 MP4 视频；切换至本机模式时，可通过 Android 系统目录授权导入手机本机文件夹，支持收藏、播放列表、多选整理、滚动字幕、封面与文本查看、以及按编号或标题主动匹配 DLsite 作品资料与封面。

当前提供的是 **debug 开发预览 APK**，尚未配置正式发布签名。二维码识别器直接打包在应用内，不依赖 Google Play 服务下载扫码模块；首次扫码时请允许相机权限。如果拒绝了权限，可在系统设置中重新开启，或使用粘贴配对内容的入口。以后更换为正式签名的 APK 不能直接覆盖安装该预览版；卸载重装会清除本机配对与播放状态。正式发布前需要固定安全保管的签名密钥，并逐版递增 `versionCode`。请勿把签名私钥提交到项目中。

## 应用更新

打开「设置」中的「应用更新」，点「检查更新」即可查看适用于手机的新版。点「立即更新」后，音境会下载并校验 APK，再打开系统安装界面。首次安装如需授权，请允许音境安装应用，返回后按系统提示确认。取消安装后，在本次会话中可点「继续安装」复用已校验的文件。

默认在启动时和前台使用期间每 6 小时检查一次。关闭「自动检查更新」后仍可手动检查。只发布 Windows 的版本不会触发 Android 更新提醒。

## 界面预览

以下界面截图均基于虚构示例数据演示，不包含真实本地音声文件或局域网连接信息。

| 音声库 | 正在播放（封面） | 正在播放（滚动字幕） | 主题与视图设置 |
| :---: | :---: | :---: | :---: |
| ![手机端音声库](../docs/screenshots/mobile-library.png) | ![手机端正在播放封面](../docs/screenshots/mobile-player.png) | ![手机端滚动字幕](../docs/screenshots/mobile-player-subtitle.png) | ![手机端设置](../docs/screenshots/mobile-settings.png) |

## 项目内构建

在项目根目录运行 `node scripts/setup-android-toolchain.cjs`，使用便携 ZIP 准备项目 `.tools/` 内的 JDK 和 Android 命令行工具。再用项目内 `sdkmanager.bat` 安装 `platforms;android-36`、`build-tools;36.0.0`、`platform-tools` 并接受 SDK 许可证。完成后在 `mobile/` 运行 `npm ci` 与 `npm run android:debug`。构建脚本只使用项目内的 JDK、SDK 与 Gradle 缓存，不修改系统 PATH、注册表或全局安装。

构建完成后，APK 和独立的 SHA-256 校验文件会写入 `../release/`。当前版本的文件名为 [OnKyou-1.0.0-android-debug.apk](https://github.com/met-tk/OnKyou/releases/download/v1.0.0/OnKyou-1.0.0-android-debug.apk)。Gradle wrapper 和缓存、Java 临时套接字都保存在项目 `.tools/` 内。
