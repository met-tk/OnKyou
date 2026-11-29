# 音羽 Android 开发预览版

手机与电脑在同一个可信局域网时，可浏览电脑音声库、收藏和播放列表，实时收听音频，并播放已索引的 MP4 视频。展开音频播放页可跳到所属作品，定位当前音轨。手机端为只读客户端，不会移动或修改电脑上的文件与索引。电脑端在「手机收听」开启服务后，用 Android 版扫码配对。关闭电脑主窗口时服务继续在托盘运行；电脑休眠、断网、停止服务或真正退出后，手机播放会中断。

当前提供的是 **debug 开发预览 APK**，尚未配置正式发布签名，也未在真实 Android 设备上完成端到端验收。二维码识别器直接打包在应用内，不依赖 Google Play 服务下载扫码模块；首次扫码时请允许相机权限。如果拒绝了权限，可在系统设置中重新开启，或使用粘贴配对内容的入口。以后更换为正式签名的 APK 不能直接覆盖安装该预览版；卸载重装会清除本机配对与播放状态。正式发布前需要固定安全保管的签名密钥，并逐版递增 `versionCode`。请勿把签名私钥提交到项目中。

## 界面预览

以下界面截图均基于虚构示例数据演示，不包含真实本地音声文件或局域网连接信息。

| 音声库 | 正在播放（封面） | 正在播放（滚动字幕） | 主题与视图设置 |
| :---: | :---: | :---: | :---: |
| ![手机端音声库](../docs/screenshots/mobile-library.png) | ![手机端正在播放封面](../docs/screenshots/mobile-player.png) | ![手机端滚动字幕](../docs/screenshots/mobile-player-subtitle.png) | ![手机端设置](../docs/screenshots/mobile-settings.png) |

## 项目内构建

在项目根目录运行 `node scripts/setup-android-toolchain.cjs`，使用便携 ZIP 准备项目 `.tools/` 内的 JDK 和 Android 命令行工具。再用项目内 `sdkmanager.bat` 安装 `platforms;android-36`、`build-tools;36.0.0`、`platform-tools` 并接受 SDK 许可证。完成后在 `mobile/` 运行 `npm ci` 与 `npm run android:debug`。构建脚本只使用项目内的 JDK、SDK 与 Gradle 缓存，不修改系统 PATH、注册表或全局安装。

输出位置：`../release/Otoha-0.10.0-android-debug.apk`，旁边有独立的 SHA-256 校验文件。Gradle wrapper 和缓存、Java 临时套接字都保存在项目 `.tools/` 内。
