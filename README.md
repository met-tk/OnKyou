# 音境 OnKyou（おんきょう）

音境是一款本地音声播放器。你可以在 Windows 上按封面浏览作品，跟着字幕收听，也可以用 Android 手机播放本机音声或通过局域网收听电脑上的收藏。

## 下载

- [Windows 1.0.0 安装程序](https://github.com/met-tk/OnKyou/releases/download/v1.0.0/OnKyou-1.0.0-setup-win-x64.exe)
- [Windows 1.0.0 便携版 ZIP](https://github.com/met-tk/OnKyou/releases/download/v1.0.0/OnKyou-1.0.0-portable-win-x64.zip)
- [Android 1.0.0 开发预览 APK](https://github.com/met-tk/OnKyou/releases/download/v1.0.0/OnKyou-1.0.0-android-debug.apk)

已安装 0.18.2 或 0.18.3 的用户可直接在「应用更新」中点「检查更新」。Windows 0.18.0 和 0.18.1 用户请先看[手动升级说明](#应用更新)。

## Windows 播放器新功能

想重听刚才那句话，按 <kbd>A</kbd> 后退 5 秒。想从更早的地方听起，按 <kbd>←</kbd> 后退 15 秒。也可以点击底部播放器或专注播放页两侧带数字的圆形箭头，悬停时能看到对应的快捷键。

![音境 1.0.0 底部播放器，左侧是后退 15 秒和 5 秒，右侧是前进 5 秒和 15 秒，当前进度为 10:21](docs/screenshots/desktop-seek.png)

| 跳转距离 | 后退 | 前进 |
| :--- | :--- | :--- |
| 5 秒 | <kbd>A</kbd> | <kbd>D</kbd> |
| 15 秒 | <kbd>←</kbd> | <kbd>→</kbd> |

**暂停时也能跳转。** 上图暂停在 **10:21**，按 <kbd>A</kbd> 后会回到 **10:16**，[滚动字幕会高亮这一句](docs/screenshots/desktop-focus-subtitle.png)。再按 <kbd>D</kbd> 就能回到 **10:21**，音轨仍保持暂停。

在搜索框中打字或用方向键调节音量时，播放器不会跳转。按住 <kbd>Alt</kbd> 再按左右方向键，仍可在浏览历史中后退或前进。

## 界面预览

以下截图来自 Windows 1.0.0，使用虚构作品和示例字幕。点击图片可查看大图。

| 音声库 | 作品详情 |
| :---: | :---: |
| ![按封面浏览作品，顶部可继续收听](docs/screenshots/desktop-library.png) | ![作品详情中按目录选择音轨，当前音轨高亮](docs/screenshots/desktop-detail.png) |
| 从「继续收听」回到上次的位置。 | 按原始文件夹浏览音轨，单独选择本篇或环境音。 |
| **专注播放** | **偏好设置** |
| ![专注播放页回退 5 秒后，进度和字幕同步定位到 10:16](docs/screenshots/desktop-focus-subtitle.png) | ![偏好设置中的六套主题、播放速度和睡眠定时](docs/screenshots/desktop-settings.png) |
| 点击封面展开字幕，再点击带时间的台词跳到那一句。 | 从六套主题中选择配色，也能调整播放速度和睡眠定时。 |

## 使用便携版

将 `OnKyou-1.0.0-portable-win-x64.zip` **完整解压**到可写目录，双击其中的 `OnKyou.exe`。无需安装 Node.js 或其他运行时。请保留旁边的 DLL、`resources` 和许可文件，不要从压缩包中直接启动。

## 安装版、升级与卸载

运行 `OnKyou-1.0.0-setup-win-x64.exe`，按中文向导完成安装。支持 Windows 10 2004 及以上的 x64 系统。程序仅为当前用户安装，无需管理员权限。默认创建开始菜单快捷方式，可选桌面快捷方式，并登记到 Windows「已安装的应用」。

- 程序目录固定为 `%LOCALAPPDATA%\Programs\OnKyou`；应用数据固定为 `%LOCALAPPDATA%\OnKyou`。
- 升级时直接运行新版安装程序即可，安装程序会自动优雅关闭正在运行的音境主窗口与后台同步服务（并在升级后自动恢复原后台同步状态），收藏、进度、封面和设置完整保留。同版本可修复，旧版不能覆盖新版。
- 在 Windows 设置中卸载「音境 OnKyou」。卸载会删除本软件安装的文件、快捷方式、卸载注册项，以及带归属标记的专用数据目录（包含索引、收藏、进度、封面缓存、Chromium 缓存、日志）。原音声目录不参与清理。
- 卸载会永久清除上述记录；如需备份，先退出音境并复制整个数据目录。不要将原始音声存入程序目录或专用数据目录。用户手动放入程序目录的未知文件不会被强制删除。
- 检测到程序占用、目录联接或数据归属异常时会明确阻止操作，避免误删；正常卸载不主动保留应用配置。Windows 自身维护的执行历史、图标缓存等系统记录不在清理范围内。
- 从便携版迁移：退出两个版本，将便携 `data` 文件夹内的内容复制到 `%LOCALAPPDATA%\OnKyou`。先启动安装版一次并退出，再合并旧数据，保留安装版生成的 `.onkyou-owned` 归属标记。不同版本的便携目录保持独立。

两个 Windows 发行文件尚未数字签名，可下载 [SHA-256 校验清单](https://github.com/met-tk/OnKyou/releases/download/v1.0.0/OnKyou-1.0.0-SHA256SUMS.txt) 核对文件完整性。

## 应用更新

**Windows 0.18.0 或 0.18.1 下载更新后退出，未自动重启时**，请先重新打开音境核对版本。旧版需要手动升级一次，可从 [1.0.0 发布页](https://github.com/met-tk/OnKyou/releases/tag/v1.0.0) 下载修复包。安装版直接运行新版安装程序覆盖安装，请勿卸载。便携版请把 ZIP 解压到新目录，退出旧版后把备份的 `data` 复制到新目录。自 0.18.2 起，更新助手会在数据目录的 `logs/update.log` 记录安装和重启情况。

Windows 打开「偏好设置」，Android 打开「设置」，在「应用更新」中点击「检查更新」。音境会在 [GitHub Releases](https://github.com/met-tk/OnKyou/releases) 查找适用于当前平台的正式版，显示版本号、更新说明和下载大小。

- 选择「立即更新」后，音境会下载并校验对应的安装包。Windows 安装版和便携版会分别更新并重启。Android 会打开系统安装界面，请按提示确认安装。
- 选择「稍后」会收起提示，仍可在设置里查看新版。选择「忽略此版本」会停止该版本的自动提醒，手动检查仍可更新。
- 默认在启动时和前台使用期间每 6 小时检查一次。可关闭「自动检查更新」，退出应用后不会检查。

<details>
<summary>查看 Windows 0.18.3 检测到 1.0.0 时的更新提示</summary>

弹窗顶部显示当前版本、新版本、安装包类型和大小。看完更新说明后，点击右下角的「立即更新」。

![Windows 检测到音境 1.0.0 安装版，弹窗显示版本变化、更新说明和立即更新按钮](docs/screenshots/desktop-update.png)

</details>

**从 0.17.0 或更早的 Windows 便携版升级前**，请先将个人文件移出程序目录，保留原位的 `data` 文件夹。旧版更新器可能清除同目录下的其他文件。也可以将新 ZIP 解压到空目录，退出旧版后把备份的 `data` 复制到新版 `OnKyou.exe` 旁边。

## 开始收听

1. 点击「添加文件夹」，选择音声总目录或单部作品目录。
2. 在封面墙中点击作品，查看音轨、MP4 视频、原始文件目录、图片和文本。点击视频可在独立窗口播放。
3. 在底部播放器调整进度、音量和速度，选择循环或随机播放。点击左下角的作品封面进入专注播放页。
4. 通过爱心收藏作品，或新建播放列表来整理作品。在「最近收听」中继续上次的内容。

播放列表只保存作品索引；新建、重命名、删除列表或将作品加入、移出列表，均不会移动或删除原始文件。可把作品卡片拖入左侧播放列表，或在音声库与播放列表中多选作品进行批量整理。作品详情中的目录树会显示文件夹层级，可展开和折叠。作品卡片可显示已匹配的声优，点击详情中的ジャンル标签可筛选同标签作品。

在「偏好设置」可选暗粉、夜蓝、墨绿、亮粉、雾蓝和米白六种柔和主题；暗粉为新安装的默认主题。独立视频窗口会跟随桌面主题。Windows 与 Android 程序图标均使用同一枚耳机与声波图案。

### 字幕、歌词与定时

- **滚动字幕**　进入专注播放页后再点一次封面，就能查看当前音轨的字幕。支持 `.lrc`、`.vtt`、`.srt`、`.ass` 和 `.ssa`。点击带时间的台词可直接定位，按 <kbd>Esc</kbd> 返回封面。
- **桌面歌词**　点击播放器右侧的字幕图标，打开可拖拽和缩放的透明歌词窗口。可在滚动和精简双行之间切换，调整对齐、字号、配色和时间偏移，也可跳到上一句或下一句。锁定后鼠标可以穿透窗口，悬停在文字上约 0.8 秒可唤出解锁按钮。
- **睡眠定时**　点击底部播放器的月亮图标，选择「播完当前音轨后暂停」或设置 1 至 240 分钟的倒计时。倒计时结束前 3 秒，音量会逐渐降低。专注播放页也可以一键开启 30 分钟定时。

### Windows 快捷键

| 快捷键 | 操作 |
| --- | --- |
| `A` / `D` | 后退 / 前进 5 秒 |
| `←` / `→` | 后退 / 前进 15 秒 |
| `Space` | 播放或暂停 |
| `Ctrl K` | 搜索 |
| `Ctrl + 滚轮` / `Ctrl 0` | 缩放音声库布局 / 重置缩放 |
| `Ctrl + Shift + D` / `Ctrl + Shift + L` | 显隐 / 锁定桌面歌词 |
| `Esc` | 退出字幕或专注播放界面 |
| `Alt + ←` / `Alt + →` 或鼠标侧键 | 浏览历史后退 / 前进 |

<details>
<summary>在应用里查看快捷键</summary>

打开「偏好设置」，滚动到页面底部的「关于音境」，即可查看当前版本和快捷键。

![偏好设置底部的关于音境区域，显示 v1.0.0 和播放器快捷键](docs/screenshots/desktop-keys.png)

</details>

### 专注模式（仅 Windows）

点击播放器右下角的「专注模式」按钮，音境会将其他应用和 Windows 系统提示音临时静音，同时继续播放自己的声音。再次点击按钮或退出音境时，音境会恢复它改动过的静音状态。原先已静音的应用会保持静音，系统主音量和各应用的音量不变。

专注模式也会静音来电和提醒，需要听到这些声音时请先关闭。它通过 Windows 音量混合器控制共享音频会话。独占设备或绕过混合器的声音可能不受影响，新建音频会话也可能短暂发声。

设备断开时，音境会保留尚未恢复的记录。接回设备、重新打开原先发声的应用后，点击右下角的「重试恢复声音」。音境启动时也会检查上次中断的恢复任务，专注模式默认关闭。

### 作品目录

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

**收听手机里的音声**　授权音境访问作品文件夹后，可以直接在手机上导入、收藏、多选整理作品，创建播放列表或匹配 DLsite 资料。

**收听电脑里的音声**　让手机和电脑连接同一局域网，在电脑左侧点击「手机收听」开启服务，再用音境 Android 版扫描一次性配对二维码。手机会以只读方式连接电脑。更换网卡或内网 IP 后，手机会自动查找并验证已配对的电脑，通常无需重新扫码。扫码功能不依赖 Google Play 服务。

开启后，同步服务会随电脑启动。退出音境主窗口后，手机仍能继续收听，电脑休眠或断网时播放会暂停。要停止服务，请在电脑的「偏好设置」中找到「手机同步」，关闭「后台常驻同步服务」。在「手机收听」页可切换网卡或撤销已配对设备。服务仅面向局域网，使用 HTTPS、证书指纹钉扎与设备专属令牌，不会自动设置路由器端口转发或全局防火墙规则。

| 音声库 | 正在播放（封面） | 正在播放（滚动字幕） | 主题与视图设置 |
| :---: | :---: | :---: | :---: |
| ![手机端音声库](docs/screenshots/mobile-library.png) | ![手机端正在播放封面](docs/screenshots/mobile-player.png) | ![手机端滚动字幕](docs/screenshots/mobile-player-subtitle.png) | ![手机端设置](docs/screenshots/mobile-settings.png) |

- **查找作品**　顶部可搜索，右侧按钮打开导航和播放列表。点击社团或声优标签可筛选作品。进入作品详情可全屏缩放图片，或用独立播放器观看 MP4。
- **定位和播放**　点击正在播放页的封面展开滚动字幕，点台词跳到对应位置。可返回作品查看当前音轨，切换顺序播放、单曲循环、列表循环和随机播放，或设置倒计时及播完本曲后暂停。
- **跨应用看歌词**　点击底部的桌面歌词按钮，开启悬浮歌词。支持双源字幕同步、上下句跳转、字号与配色调节。锁定后触摸可穿透悬浮窗，从通知栏即可解锁。
- **调整显示**　在「设置」中选择六种主题和一至三栏的音声库布局，也可查看连接状态、管理悬浮歌词与后台运行权限。

Android 1.0.0 仍使用开发签名，以后更换正式签名时无法直接覆盖安装。可在[发布页](https://github.com/met-tk/OnKyou/releases/tag/v1.0.0)下载 APK 和 SHA-256 校验清单。局域网连接、扫码和后台播放仍需真机验收，构建步骤见 [Android 说明](mobile/README.md)。

## DLsite 资料与离线使用

进入作品详情可按 RJ / BJ / VJ 编号手动匹配 DLsite 资料与封面，也可从音声库发起批量自动匹配。批量匹配仅在编号或标题与社团足以确认作品时写入资料；同名、社团冲突或查找失败的作品会跳过，并在结果中列出。支持在桌面端偏好设置中配置抓取语言、本地文件夹整理命名模板及 Windows 文件夹封面缩略图。

资料匹配由你主动触发。软件不登录 DLsite 账户，不下载购买内容，不解除 DRM，也不会上传音频文件。DLsite 公开接口并非稳定服务，可能因网络、地区、站点变更、下架或访问限制而失败；本地封面与播放不依赖该接口。

扫描支持 MP3、WAV、FLAC、M4A、OGG、Opus、AAC、WMA 音频和 MP4 视频。**实际能否解码取决于文件编码与设备播放器**；不兼容的编码会显示播放错误。压缩包需要先解压，超大文本应在外部程序查看。

## 数据与备份

便携版将资料保存在 `OnKyou.exe` 旁边的 `data` 文件夹，包括索引 `library.json`、收藏、播放位置、设置、封面缓存与 Chromium 数据。安装版使用 `%LOCALAPPDATA%\OnKyou`；开发模式使用项目内的 `.data`。`ONKYOU_DATA_DIR` 覆盖仅在显式测试模式生效。

先退出程序，再复制整个 `data` 文件夹即可备份应用数据。升级时，将它放到新版 `OnKyou.exe` 旁边。原始音频不会复制进 `data`，仍需单独备份。作品位置使用绝对路径；更换电脑、盘符或移动作品后，需要重新添加目录。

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

`npm run desktop` 和 `npm run package` 会使用 Windows 自带的 .NET Framework 64 位 C# 编译器构建专注模式助手。单独执行 `npm run build:audio-focus` 可将助手编译到 `.cache/audio-focus/`。发行包已内置助手，无需用户手动编译。

开发热更新需要两个终端，均位于项目根目录：

```powershell
# 终端一
npm run dev

# 终端二
$env:ONKYOU_DEV_URL = 'http://127.0.0.1:5173'
npm run desktop
```

浏览器中的 Vite 页面只用于界面预览；真实本地文件夹访问需要桌面版。`ONKYOU_DATA_DIR` 可在当前进程中指定测试数据目录。不要把它指向实际作品目录。

## 检查与打包

```powershell
npm test
npm run build
npm run test:ui
node scripts/package.cjs --check
npm run package
```

Windows x64 的 `npm test` 会编译并运行专注模式的离线测试。要验证真实的 Windows 音频接口，可在当前 PowerShell 进程中设置 `$env:ONKYOU_TEST_AUDIO_SESSIONS = '1'` 后运行 `node --test tests/audio-focus-native.test.cjs`。测试只操作自己创建的两个无声会话，不更改现有应用或设备的音量。

`npm run package` 构建带版本号的便携目录和 ZIP。`node scripts/setup-packaging.cjs` 下载校验过的 Portapps Inno Setup 7.1.0 便携包，仅解压到 `.tools/innosetup`；不运行任何工具安装器，不改全局 PATH。`npm run package:installer` 使用该编译器生成安装包与 SHA-256 清单；`npm run package:all` 顺序生成两种发行包。resedit / pe-library 仅用于给 EXE 写入音境图标与版本资源。发布包仅包含运行所需的 node-forge 依赖，不包含测试或已有用户数据。

脚本先在 `release` 内暂存完整文件，再发布成品。所有清理操作限制在脚本明确创建的路径；如果现有便携目录含有 `data`，会停止覆盖，需先把整个旧便携目录移到 `release` 以外保存。`--check` 只检查脚本输出边界、入口、文档与许可证，不执行打包，也不代表应用已通过运行测试。

双端同版发布时，先统一两端版本号并递增 Android 的 `versionCode`，更新 `CHANGELOG.md`。运行 `npm run test:updates` 检查双端界面。分别执行 `npm run package:all` 和 `npm --prefix mobile run android:debug` 后，运行 `npm run release:prepare`。将命令列出的五个附件一起上传到同一个正式 Release，包括三个程序包、合并的 SHA-256 校验文件和 `OnKyou-updates.json`。最后一项供 GitHub API 限流或无法连接时使用，客户端仍按当前平台筛选并校验安装包。更换任何程序包后都需要重新生成清单。

发布手动下载的测试版本时，使用 `npm run release:prepare -- --prerelease`，同时将 GitHub Release 标记为预发布。正式版客户端会跳过预发布版本。

查看[版本验证记录](docs/VALIDATION.md)、[第三方声明与研究参考](THIRD_PARTY_NOTICES.md)和[设计参考图](docs/design-target.png)。
