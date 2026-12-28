# 第三方组件与研究参考

以下版本来自本项目当前安装的 `node_modules/*/package.json`，许可类型已与对应 LICENSE 文件核对。发布脚本从依赖目录复制完整许可文本到便携包的 `licenses/`，并保留 Electron 运行时根目录自带的 `LICENSE`、`LICENSES.chromium.html`。如更新依赖，应重新核对版本与许可证。

## 分发组件

| 组件 | 当前版本 | 许可证 | 用途与完整许可位置 |
| --- | --- | --- | --- |
| [Electron](https://github.com/electron/electron) | 45.5.0 | MIT；所含 Chromium 等组件各有许可 | Windows 桌面运行时；`licenses/Electron-runtime.txt`、`licenses/Electron-package.txt`、`licenses/Chromium.html` |
| [React](https://github.com/facebook/react) | 19.3.1 | MIT | 界面运行时；`licenses/React.txt` |
| [React DOM](https://github.com/facebook/react) | 19.3.1 | MIT | 界面渲染；`licenses/React-DOM.txt` |
| [Scheduler](https://github.com/facebook/react) | 0.28.0 | MIT | React 调度器；`licenses/React-Scheduler.txt` |
| [Lucide React](https://github.com/lucide-icons/lucide) | 0.468.0 | ISC | 界面图标；`licenses/Lucide.txt` |
| [node-forge](https://github.com/digitalbazaar/forge) | 1.3.2 | BSD-3-Clause（本项目采用该选项） | 电脑端局域网 TLS 证书生成；`licenses/node-forge.txt` |
| [QRCode](https://github.com/soldair/node-qrcode) | 1.5.4 | MIT | 本地生成手机配对二维码；`licenses/QRCode.txt` |
| [FFmpeg 与 ffprobe](https://ffmpeg.org/) | [Gyan 9.1 Essentials x64](https://github.com/GyanD/codexffmpeg/releases/tag/9.1) | GPL-3.0 | Windows 局域网视频探测与转码，许可原文见 `licenses/FFmpeg-GPL-3.0.txt`，构建配置与依赖版本见 `licenses/FFmpeg-build.txt`。 |

Lucide 的许可原文注明：部分内容源于 Cole Bemis 的 Feather（MIT），其他版权归 Lucide Contributors。打包时保留该声明及完整 ISC 文本。

## 构建和测试工具

| 工具 | 当前版本 | 许可证 | 说明 |
| --- | --- | --- | --- |
| [Vite](https://github.com/vitejs/vite) | 7.3.8 | MIT；分发包另含第三方许可 | 构建工具；完整 `LICENSE.md` 随包保存为 `licenses/Vite.md` |
| [Vite React plugin](https://github.com/vitejs/vite-plugin-react) | 5.2.0 | MIT | React 构建插件；`licenses/Vite-plugin-react.txt` |
| [TypeScript](https://github.com/microsoft/TypeScript) | 5.9.3 | Apache-2.0 | 类型检查工具；`licenses/TypeScript.txt` |
| [Playwright](https://github.com/microsoft/playwright) | 1.65.1 | Apache-2.0 | 界面测试工具；`licenses/Playwright.txt` 和 `licenses/Playwright-NOTICE.txt` |
| [React 类型定义](https://github.com/DefinitelyTyped/DefinitelyTyped) | 以锁文件为准 | MIT | `licenses/React-types.txt`、`licenses/React-DOM-types.txt` |
| [resedit](https://github.com/jet2jet/resedit-js) / [pe-library](https://github.com/jet2jet/pe-library-js) | 3.1.1 / 以锁文件为准 | MIT | EXE 图标和版本资源；`licenses/resedit.txt`、`licenses/pe-library.txt` |
| [Inno Setup](https://jrsoftware.org/) | 7.1.0 | Inno Setup License | 中文安装与卸载向导；安装版附 `licenses/Inno-Setup.txt`。Copyright (C) 1997–2026 Jordan Russell；Portions Copyright (C) 2000–2026 Martijn Laan。 |

Inno Setup 编译器使用 [Portapps 的便携压缩包](https://github.com/portapps/innosetup-portable/releases/tag/7.1.0-6)，构建时只解压到项目目录。压缩包 SHA-256 为 `179cb8d1610430e1b339915cc9ba0082d1493b88f20bd3503918ba666d64ac7e`，与发布方 checksums.txt 一致；ISCC.exe 的 Authenticode 签名验证为有效，签名主体 Pyrsys B.V.。音境自身的发行文件未签名。

这些构建工具与测试工具本体不复制进便携程序；上述许可文件作为项目使用记录一并保留。Electron 中的 Chromium、Node.js 及其依赖按运行时随附的许可集合声明。

## Windows 版 FFmpeg

Copyright (c) 2000–2026 the FFmpeg developers. FFmpeg is a trademark of Fabrice Bellard, originator of the FFmpeg project.

This software is based in part on the work of the Independent JPEG Group.

Windows 包内的 `ffmpeg.exe` 与 `ffprobe.exe` 均以独立进程运行，保留发布方原始文件，未修改。可下载 [FFmpeg 对应源码](https://github.com/FFmpeg/FFmpeg/archive/74e4393595cf2b5857f0da925c4e0dd74ea306e5.tar.gz)，查看 [Gyan 构建信息与外部库清单](https://www.gyan.dev/ffmpeg/builds/#libraries) 和 [x264 源码](https://code.videolan.org/videolan/x264)。获取和校验方法见源码仓库中的 `docs/FFMPEG.md` 或发行包中的 `licenses/FFmpeg.md`。再分发时须保留相应许可并按 GPLv3 提供完整对应源码。

## 开源项目研究

Android 预览版内置 [ZXing Android Embedded 4.3.0](https://github.com/journeyapps/zxing-android-embedded) 和其 [ZXing Core](https://github.com/zxing/zxing)，均采用 Apache-2.0 许可，用于设备本地解析配对二维码。扫码不需要 Google Play 服务动态下载模块。

Android 预览版同时集成了 [NextLib Media3 Extensions (`io.github.anilbeesetti:nextlib-media3ext:1.11.1-0.19.0`)](https://github.com/anilbeesetti/nextlib)，项目许可为 **GPL-3.0**（内部打包 FFmpeg、`libdav1d`、`libass` 等原生解码与解复用组件，相应原生依赖许可文本随 AAR 内置在 `assets/native-dependencies/`），用于在设备硬件 `MediaCodec` 不支持或初始化失败时提供 H.264/HEVC/AV1/VP8/VP9 及多类音频编码的软件解码与容器容错回退。公开发布包含该组件的 Android 安装包时，需同步遵守 GPL-3.0 的分发与源码提供义务。

- [Kikoeru / kikoeru-express](https://github.com/kikoeru-project/kikoeru-express)：GPL-3.0。研究其多音声根目录扫描与资料缓存的产品理念；音境的扫描、索引和缓存代码独立实现，没有复制或分发该项目源码。
- [DLVoiceLibrary](https://github.com/dekotan24/DLVoiceLibrary)：项目本体为 MIT。研究其保留真实作品文件结构的使用方式；音境没有直接复用其代码或未明确标注许可证的依赖。
- [Kikoto](https://github.com/yexca/kikoto)：AGPL-3.0。研究其常驻播放器与收藏的交互流程；音境的界面与播放器独立实现，没有复制或分发该项目源码。
- [dlsite-async](https://github.com/bhrevol/dlsite-async)：MIT，Copyright © 2022 byeonhyeok。用于研究 DLsite 公开作品接口、请求参数与返回字段的契约；本项目用 Node.js 标准库独立实现资料获取，没有分发或复制其 Python 源码。项目的 [许可原文](https://dlsite-async.readthedocs.io/en/latest/license.html)与 [文档](https://dlsite-async.readthedocs.io/en/latest/)可供核对。

对开源项目的研究不表示这些作者参与、认可或担保本项目。音境不是 DLsite 官方软件；DLsite 名称、作品资料、封面及用户导入内容的权利属于各自权利人。
