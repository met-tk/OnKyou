# 音羽 Otoha

管理、浏览和播放本地同人音声的 Windows 桌面软件，附带局域网 Android 客户端。

## 下载

[v0.11.0 Release](https://github.com/met-tk/Otoha/releases/tag/v0.11.0) 提供 Windows 桌面端发行文件（Android 客户端无变动，继续使用 `v0.10.0` APK）：

- [Windows 安装程序](https://github.com/met-tk/Otoha/releases/download/v0.11.0/Otoha-0.11.0-setup-win-x64.exe)
- [Windows 便携版 ZIP](https://github.com/met-tk/Otoha/releases/download/v0.11.0/Otoha-0.11.0-portable-win-x64.zip)
- [Android APK (v0.10.0)](https://github.com/met-tk/Otoha/releases/download/v0.10.0/Otoha-0.10.0-android-debug.apk)

仓库是私有的，请使用有访问权限的 GitHub 账号登录后下载。源码仓库不收录构建产物；本地 `release/` 目录是打包输出。

## 界面预览

以下界面截图均基于虚构示例数据演示，不包含真实本地音声文件信息。

| 音声库主界面 | 作品详情与目录树 |
| :---: | :---: |
| ![音声库主界面](docs/screenshots/desktop-library.png) | ![作品详情与目录树](docs/screenshots/desktop-detail.png) |
| **专注聆听与滚动字幕** | **六套主题与偏好设置** |
| ![专注聆听与滚动字幕](docs/screenshots/desktop-focus-subtitle.png) | ![六套主题与偏好设置](docs/screenshots/desktop-settings.png) |

## 使用便携版

将 `release/Otoha-0.11.0-portable-win-x64.zip` **完整解压**到可写目录，双击其中的 `Otoha.exe`。无需安装 Node.js 或其他运行时。请保留旁边的 DLL、`resources` 和许可文件，不要从压缩包中直接启动。

## 安装版、升级与卸载

运行 `release/Otoha-0.11.0-setup-win-x64.exe`，按中文向导完成安装。支持 Windows 10 2004 及以上的 x64 系统。程序仅为当前用户安装，无需管理员权限；默认开始菜单快捷方式，可选桌面快捷方式，并登记到 Windows「已安装的应用」。

- 程序目录固定为 `%LOCALAPPDATA%\Programs\Otoha`；应用数据固定为 `%LOCALAPPDATA%\Otoha`。
- 升级时若已开启后台同步服务，请先在「偏好设置」中关闭同步服务，再退出音羽后直接运行新版安装程序；收藏、进度、封面和设置保留。同版本可修复，旧版不能覆盖新版。当前没有联网自动更新。
- 在 Windows 设置中卸载「音羽 Otoha」。卸载会删除本软件安装的文件、快捷方式、卸载注册项，以及带归属标记的专用数据目录（包含索引、收藏、进度、封面缓存、Chromium 缓存、日志）。原音声目录不参与清理。
- 卸载会永久清除上述记录；如需备份，先退出音羽并复制整个数据目录。不要将原始音声存入程序目录或专用数据目录。用户手动放入程序目录的未知文件不会被强制删除。
- 检测到程序占用、目录联接或数据归属异常时会明确阻止操作，避免误删；正常卸载不主动保留应用配置。Windows 自身维护的执行历史、图标缓存等系统记录不在清理范围内。
- 从便携版迁移：退出两个版本，将便携 `data` 文件夹内的内容复制到 `%LOCALAPPDATA%\Otoha`。0.1.0 的数据没有 `.otoha-owned` 标记时，先启动安装版一次并退出，再合并旧数据，保留安装版生成的归属标记。不同版本的便携目录保持独立。

两个发行文件尚未数字签名；SHA-256 校验值见 `release/Otoha-0.11.0-SHA256SUMS.txt`。

## 开始收听

1. 点击「添加文件夹」，选择音声总目录或单部作品目录。
2. 在封面墙中点击作品，查看音轨、MP4 视频、原始文件目录、图片和文本。点击视频可在独立窗口播放。
3. 使用底部播放器控制播放、进度、音量、速度、循环与随机；还可以打开专注播放、播放队列和睡眠定时（支持预设与自定义 `1~240` 分钟、播完当前音轨后暂停及结束前 3 秒音量渐弱）。在专注播放界面点击封面可原地切换 `.lrc`、`.vtt`、`.srt`、`.ass`、`.ssa` 滚动字幕，点击台词即可定点跳转。
4. 通过爱心收藏作品，或新建播放列表来整理作品。在「最近收听」中继续上次的内容。

播放列表只保存作品索引；新建、重命名、删除列表或将作品加入、移出列表，均不会移动或删除原始文件。可把作品卡片拖入左侧播放列表，或在音声库与播放列表中多选作品进行批量整理。作品详情中的目录树会显示文件夹层级，可展开和折叠。作品卡片可显示已匹配的声优，点击详情中的ジャンル标签可筛选同标签作品。

在「偏好设置」可选暗粉、夜蓝、墨绿、亮粉、雾蓝和米白六种柔和主题；暗粉为新安装的默认主题。独立视频窗口会跟随桌面主题。Windows 与 Android 程序图标均使用同一枚耳机与声波图案。

快捷键：`Space` 播放或暂停，`Ctrl K` 搜索，`Ctrl + 滚轮` 缩放音声库布局，`Ctrl 0` 重置缩放，`Esc` 退出字幕或专注模式；`Alt + ← / →` 或鼠标侧键后退、前进可切换浏览历史。

推荐每部作品保留一个独立文件夹，例如：

```text
我的音声/
  [RJ123456] 作品名称/
    cover.jpg
    MP3/
      01 开场.mp3
      02 本篇.mp3
    附属图片/
    说明.txt
  [RJ234567] 另一部作品/
    01.flac
```

程序优先根据文件夹中的 RJ/BJ/VJ 编号识别作品边界，再识别普通子目录和直接放置的音轨。没有编号也能使用本地音声库。封面优先选择 `cover`、`folder`、`front`、`main`、`封面` 等命名的图片，也可以在详情页手动指定。

添加目录只建立索引，不会移动、改名或删除源文件。新增或移除文件后，在「本地文件夹」页面点击「重新扫描」。从音声库移除目录也只移除索引。符号链接与目录联接不参与扫描。

## Android 手机收听

在电脑左侧点击「手机收听」开启服务（默认「自动适应局域网」），也可在「偏好设置 - 手机同步」开启「后台常驻同步服务」；用音羽 Android 版扫描一次性配对二维码。手机和电脑须在同一局域网。电脑端永久保留证书指纹与已配对设备清单，即使更换网卡或重分配内网 IP，Android 端也会自动探测并验证后无感重连，无需重复扫码。手机可以浏览封面、作品目录以及电脑上已有的收藏和播放列表，并直接收听电脑上的音轨；首版不会更改电脑中的作品、收藏或播放列表，也不会把整部音声复制到手机。

开启服务后，同步服务会作为独立后台进程持续运行并随系统自动启动；关闭或退出音羽软件后，手机仍可继续浏览与收听。仅在「偏好设置 - 手机同步」中关闭「后台常驻同步服务」开关后才会停止同步进程并断开连接（电脑休眠或断网时播放也会暂停）。在「手机收听」页可随时热切换监听网卡或撤销已配对设备。服务仅面向内网访问，使用 HTTPS、证书指纹钉扎与设备专属令牌；不会自动设置路由器端口转发或全局防火墙规则。

Android 开发预览包见 `release/Otoha-0.10.0-android-debug.apk`，校验值见同目录的 `Otoha-0.10.0-android-debug-SHA256.txt`。手机端支持查看作品内的图片网格与全屏缩放灯箱、浏览 MP4 视频并在独立播放器界面播放；正在播放与作品详情界面展示可点击的社团与声优（CV）标签以便按社团/声优筛选音声库；正在播放与迷你播放器等长标题支持自适应滚动展示完整名称；展开音频播放页后点击封面可原地切换滚动字幕并点击台词定点跳转，也可在原生后台睡眠定时面板设置预设/自定义分钟或播完本曲后暂停，或跳转到所属作品定位当前音轨、切换顺序播放、单曲循环和列表循环。音声库顶部的固定搜索栏可随时搜索，右侧按钮打开播放列表抽屉；底部「设置」可查看连接状态、选择六种主题并切换单栏、双栏或三栏音声库视图。扫码组件内置于应用，不依赖 Google Play 服务。它使用开发签名，后续正式签名版无法直接覆盖升级；正式发布前还需在真实 Android 设备上完成局域网、扫码与后台播放验收。构建说明见 `mobile/README.md`。

| 音声库 | 正在播放（封面） | 正在播放（滚动字幕） | 主题与视图设置 |
| :---: | :---: | :---: | :---: |
| ![手机端音声库](docs/screenshots/mobile-library.png) | ![手机端正在播放封面](docs/screenshots/mobile-player.png) | ![手机端滚动字幕](docs/screenshots/mobile-player-subtitle.png) | ![手机端设置](docs/screenshots/mobile-settings.png) |

## DLsite 资料与离线使用

进入作品详情可按 RJ 编号手动匹配 DLsite 资料与封面，也可从音声库发起批量自动匹配。批量匹配仅在编号或标题与社团足以确认作品时写入资料；同名、社团冲突或查找失败的作品会跳过，并在结果中列出。

资料匹配由你主动触发。软件不登录 DLsite 账户，不下载购买内容，不解除 DRM，也不会上传音频文件。DLsite 公开接口并非稳定服务，可能因网络、地区、站点变更、下架或访问限制而失败；本地封面与播放不依赖该接口。

扫描支持 MP3、WAV、FLAC、M4A、OGG、Opus、AAC、WMA 音频和 MP4 视频。**实际能否解码取决于文件编码与设备播放器**；不兼容的编码会显示播放错误。压缩包需要先解压，超大文本应在外部程序查看。

## 数据与备份

便携版将资料保存在 `Otoha.exe` 旁边的 `data` 文件夹，包括索引 `library.json`、收藏、播放位置、设置、封面缓存与 Chromium 数据。安装版使用 `%LOCALAPPDATA%\Otoha`；开发模式使用项目内的 `.data`。`OTOHA_DATA_DIR` 覆盖仅在显式测试模式生效。

先退出程序，再复制整个 `data` 文件夹即可备份应用数据。升级时，将它放到新版 `Otoha.exe` 旁边。原始音频不会复制进 `data`，仍需单独备份。作品位置使用绝对路径；更换电脑、盘符或移动作品后，需要重新添加目录。

这是未做 Windows 数字签名的便携版本，系统可能显示发布者未知或信誉提示。请核对来源。应用目录需要有写入权限，建议使用自己的普通文件夹。

## 本地开发

技术栈：Electron + React + TypeScript + Vite；桌面局域网服务使用项目依赖 node-forge 生成 TLS 身份。项目不会注册系统服务或修改全局 PATH。

如果没有可用的 Node.js，先从 [Node.js 官网](https://nodejs.org/en/download)取得 Windows x64 ZIP 便携版，解压至项目 `.tools/node`，使用 Node.js 22.12 或更高版本。以下 PATH 调整只作用于当前 PowerShell 进程：

```powershell
$env:PATH = "$PWD\.tools\node;$env:PATH"
$env:electron_config_cache = Join-Path (Get-Location) '.cache\electron'
npm ci
node node_modules/electron/install.js
npm run build
npm run desktop
```

项目 `.npmrc` 已把 npm 缓存限制在 `.cache/npm`。`npm ci` 将依赖写入项目 `node_modules`；部分 npm 配置会跳过依赖安装脚本，因此上面显式运行 Electron 的项目内安装脚本。`electron_config_cache` 将运行时下载缓存也限制在项目 `.cache/electron`，完成后 Electron 位于 `node_modules/electron/dist`，无需全局安装。若下载失败，可检查网络后重新执行同一条 `node node_modules/electron/install.js`，不要改用系统级安装器。

开发热更新需要两个终端，均位于项目根目录：

```powershell
# 终端一
npm run dev

# 终端二
$env:OTOHA_DEV_URL = 'http://127.0.0.1:5173'
npm run desktop
```

浏览器中的 Vite 页面只用于界面预览；真实本地文件夹访问需要桌面版。`OTOHA_DATA_DIR` 可在当前进程中指定测试数据目录。不要把它指向实际作品目录。

## 检查与打包

```powershell
npm test
npm run build
npm run test:ui
node scripts/package.cjs --check
npm run package
```

`npm run package` 构建带版本号的便携目录和 ZIP。`node scripts/setup-packaging.cjs` 下载校验过的 Portapps Inno Setup 7.1.0 便携包，仅解压到 `.tools/innosetup`；不运行任何工具安装器，不改全局 PATH。`npm run package:installer` 使用该编译器生成安装包与 SHA-256 清单；`npm run package:all` 顺序生成两种发行包。resedit / pe-library 仅用于给 EXE 写入音羽图标与版本资源。发布包仅包含运行所需的 node-forge 依赖，不包含测试或已有用户数据。

脚本先在 `release` 内暂存完整文件，再发布成品。所有清理操作限制在脚本明确创建的路径；如果现有便携目录含有 `data`，会停止覆盖，需先把整个旧便携目录移到 `release` 以外保存。`--check` 只检查脚本输出边界、入口、文档与许可证，不执行打包，也不代表应用已通过运行测试。

第三方声明与研究参考见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。设计参考位于 [docs/design-target.png](docs/design-target.png)。
