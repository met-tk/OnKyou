'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { prepareFFmpeg, copyFFmpeg } = require('./setup-ffmpeg.cjs');

const root = path.resolve(__dirname, '..');
const release = path.join(root, 'release');
const manifest = require(path.join(root, 'package.json'));
if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(manifest.version)) throw new Error('package.json 中的版本号无效。');
const folderName = `OnKyou-${manifest.version}-portable-win-x64`;
const zipName = `${folderName}.zip`;
const stamp = `${process.pid}-${Date.now()}`;
const ownedNames = new Set([folderName, zipName, `.OnKyou-build-${stamp}`, `.OnKyou-previous-${stamp}`, `.OnKyou-${stamp}.zip`]);
const target = name => {
  const resolved = path.resolve(release, name);
  if (!ownedNames.has(name) || path.dirname(resolved) !== release) throw new Error('拒绝操作 release 目录以外或未知的路径。');
  return resolved;
};
const output = target(folderName);
const zip = target(zipName);
const staging = target(`.OnKyou-build-${stamp}`);
const previous = target(`.OnKyou-previous-${stamp}`);
const temporaryZip = target(`.OnKyou-${stamp}.zip`);
const stagedApp = path.join(staging, folderName);
const runtime = path.join(root, 'node_modules', 'electron', 'dist');
const desktopFiles = [
  'main.cjs', 'preload.cjs', 'audio-focus.cjs', 'library.cjs', 'updater.cjs', 'apply-update.ps1',
  'subtitles.cjs', 'renamer.cjs', 'folder-icon.cjs', 'lan-server.cjs', 'power.cjs', 'storage.cjs',
  'sync-daemon.cjs', 'sync-client.cjs', 'single-instance.cjs', 'video-player.html', 'video-player.js', 'video-transcode.cjs',
  'live-asr-manifest.cjs', 'live-asr-cache.cjs', 'live-asr-export.cjs', 'live-asr-lifecycle.cjs',
  'live-asr-translator.cjs', 'live-asr-manager.cjs', 'live-asr-scheduler.cjs', 'live-asr-service.cjs',
];
const sidecarFiles = ['onkyou_asr_server.py'];

const licenseFiles = [
  ['electron/LICENSE', 'Electron-package.txt'],
  ['react/LICENSE', 'React.txt'],
  ['react-dom/LICENSE', 'React-DOM.txt'],
  ['scheduler/LICENSE', 'React-Scheduler.txt'],
  ['lucide-react/LICENSE', 'Lucide.txt'],
  ['node-forge/LICENSE', 'node-forge.txt'],
  ['qrcode/license', 'QRCode.txt'],
  ['vite/LICENSE.md', 'Vite.md'],
  ['@vitejs/plugin-react/LICENSE', 'Vite-plugin-react.txt'],
  ['typescript/LICENSE.txt', 'TypeScript.txt'],
  ['@types/react/LICENSE', 'React-types.txt'],
  ['@types/react-dom/LICENSE', 'React-DOM-types.txt'],
  ['playwright/LICENSE', 'Playwright.txt'],
  ['playwright/NOTICE', 'Playwright-NOTICE.txt'],
  ['resedit/LICENSE', 'resedit.txt'],
  ['pe-library/LICENSE', 'pe-library.txt'],
];

const exists = async file => {
  try { await fs.lstat(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
};
const samePath = (a, b) => a.toLowerCase() === b.toLowerCase();

async function checkPlainPath(file) {
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink() || !samePath(await fs.realpath(file), file)) throw new Error(`拒绝通过符号链接或目录联接打包：${file}`);
}

async function removeOwned(file) {
  assert.equal(target(path.basename(file)), file);
  await checkPlainPath(release);
  if (!(await exists(file))) return;
  await checkPlainPath(file);
  await fs.rm(file, { recursive: true, force: true });
}

async function validateInputs() {
  assert.equal(target(folderName), path.join(release, folderName));
  assert.throws(() => target('../README.md'), /拒绝操作/);
  assert.throws(() => target(root), /拒绝操作/);
  assert.throws(() => target('other-project'), /拒绝操作/);
  await checkPlainPath(root);
  for (const file of [...desktopFiles, 'AudioFocus.cs']) await fs.access(path.join(root, 'desktop', file));
  for (const file of sidecarFiles) {
    const sidecarFile = path.join(root, 'sidecar', file);
    await fs.access(sidecarFile);
    await checkPlainPath(sidecarFile);
  }
  for (const file of ['scripts/build-audio-focus.cjs', 'docs/FFMPEG.md', 'README.md', 'THIRD_PARTY_NOTICES.md']) await fs.access(path.join(root, file));
  for (const [source] of licenseFiles) await fs.access(path.join(root, 'node_modules', source));
}

async function packageApp() {
  await validateInputs();
  if (process.argv.includes('--check')) {
    await prepareFFmpeg({ checkOnly: true });
    console.log('打包脚本自检通过，已检查输出边界、桌面入口、FFmpeg、专注模式源码、说明文档与依赖许可证。未创建发布包。');
    return;
  }
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('此脚本需要 Windows x64 Node.js。');
  for (const file of ['electron.exe', 'LICENSE', 'LICENSES.chromium.html']) await fs.access(path.join(runtime, file));
  await fs.access(path.join(root, 'dist', 'index.html'));
  await fs.mkdir(release, { recursive: true });
  await checkPlainPath(release);
  if (await exists(output)) {
    await checkPlainPath(output);
    if (await exists(path.join(output, 'data'))) throw new Error(`现有便携版含有用户 data 目录，已停止覆盖。请先把整个 ${folderName} 文件夹移到 release 以外保存。`);
  }
  if (await exists(zip)) await checkPlainPath(zip);
  await prepareFFmpeg();
  const audioFocusExe = require('./build-audio-focus.cjs')();
  await fs.mkdir(staging);
  let published = false;
  try {
    await fs.cp(runtime, stagedApp, { recursive: true, dereference: true });
    await fs.rename(path.join(stagedApp, 'electron.exe'), path.join(stagedApp, 'OnKyou.exe'));
    await require('./stamp-exe.cjs')(path.join(stagedApp, 'OnKyou.exe'), manifest.version);
    await fs.rm(path.join(stagedApp, 'resources', 'default_app.asar'), { force: true });
    const appDirectory = path.join(stagedApp, 'resources', 'app');
    await fs.mkdir(path.join(appDirectory, 'desktop'), { recursive: true });
    await fs.cp(path.join(root, 'dist'), path.join(appDirectory, 'dist'), { recursive: true });
    for (const file of desktopFiles) await fs.copyFile(path.join(root, 'desktop', file), path.join(appDirectory, 'desktop', file));
    await fs.copyFile(audioFocusExe, path.join(appDirectory, 'desktop', 'OnKyou.AudioFocus.exe'));
    await fs.mkdir(path.join(appDirectory, 'sidecar'), { recursive: true });
    for (const file of sidecarFiles) await fs.copyFile(path.join(root, 'sidecar', file), path.join(appDirectory, 'sidecar', file));
    await fs.mkdir(path.join(appDirectory, 'node_modules'));
    await fs.cp(path.join(root, 'node_modules', 'node-forge'), path.join(appDirectory, 'node_modules', 'node-forge'), { recursive: true, dereference: true });
    await fs.writeFile(path.join(appDirectory, 'package.json'), JSON.stringify({ name: manifest.name, version: manifest.version, description: manifest.description, private: true, main: 'desktop/main.cjs' }, null, 2) + '\n');
    await fs.copyFile(path.join(root, 'THIRD_PARTY_NOTICES.md'), path.join(stagedApp, 'THIRD_PARTY_NOTICES.md'));
    const licenses = path.join(stagedApp, 'licenses');
    await fs.mkdir(licenses);
    await copyFFmpeg(appDirectory, licenses);
    for (const [source, destination] of licenseFiles) await fs.copyFile(path.join(root, 'node_modules', source), path.join(licenses, destination));
    await fs.copyFile(path.join(runtime, 'LICENSE'), path.join(licenses, 'Electron-runtime.txt'));
    await fs.copyFile(path.join(runtime, 'LICENSES.chromium.html'), path.join(licenses, 'Chromium.html'));
    const readme = `音境 OnKyou（おんきょう）${manifest.version} · Windows x64 便携版

启动
完整解压 ZIP 到一个可写文件夹，双击 OnKyou.exe。请勿直接在压缩包内运行。
无需安装 Node.js、浏览器或其他运行时；不要只复制 OnKyou.exe，旁边的 DLL 与 resources 也需要保留。

添加作品
点击「添加文件夹」，选择音声总目录或单部作品目录。建议每部作品各放一个文件夹，名称保留 RJ 编号。
本地封面会自动识别；进入作品详情可更换封面、查看目录、收听音频或在独立窗口播放 MP4 视频。
导入只建立索引。文件增减后，请在「本地文件夹」中重新扫描。使用文件夹整理或自动整理功能前，请先确认改名、移动和图标写入规则。

播放与字幕
点击播放器左下角的封面或音轨名称，打开正在播放的作品详情。可查看全部音轨、作品信息，或点「字幕」查看当前台词并跳转。
按 A 或 D 后退或前进 5 秒，按左右方向键后退或前进 15 秒。按 Ctrl + Shift + D 可显示或隐藏桌面歌词。

专注模式
点击播放器右下角的「专注模式」，临时静音其他应用和系统提示音。再次点击或退出音境即可恢复，原来静音的应用仍保持静音。
如果播放设备断开，接回设备并重新打开原应用后，点击「重试恢复声音」。
需要听到来电或提醒时请先关闭。独占音频设备的应用可能不受控制，新启动的声音也可能短暂传出。

手机收听
在「手机收听」中开启局域网服务，并用音境 Android 版扫描二维码配对。手机与电脑需处于同一局域网。
开启后同步服务会在后台独立运行，退出音境软件后手机仍可正常连接收听；仅在「偏好设置 - 手机同步」中关闭后才会停止服务。手机端支持独立本地音声库以及局域网只读浏览电脑端。
电脑休眠、断网或在偏好设置中停止同步服务会中断实时播放。

数据与备份
收藏、播放列表、设置、播放进度、封面缓存和 Chromium 缓存都保存在 OnKyou.exe 旁边的 data 文件夹。
备份时先退出程序，再复制整个 data 文件夹。请将个人文件放在程序目录之外。
在「偏好设置」的「应用更新」中点击「检查更新」，选择「立即更新」后会自动下载、校验并重启。
如需手动升级，将新版完整解压到新目录，退出旧版后把备份的 data 文件夹复制到新版 OnKyou.exe 旁边。
音频仍保留在原文件夹，data 不含原始音频。移动作品目录后需要重新添加。

在线资料与播放限制
可离线浏览和播放本地文件。DLsite 资料匹配由用户主动触发，可按编号手动匹配，或批量查找并跳过无法可靠确认的作品。
公开接口可能受地区、网络、站点变更、下架或访问限制影响；失败时可继续使用本地封面与音频。
软件不登录账户，不下载购买作品，也不解除 DRM。扫描到的扩展名不代表所有编码都能播放；兼容性取决于设备播放器。

发布说明
本便携包尚未做 Windows 数字签名，系统可能显示发布者未知或信誉提示；请核对文件来源。
完整第三方许可见 licenses 文件夹及 THIRD_PARTY_NOTICES.md；Electron 自带 LICENSE 与 LICENSES.chromium.html 原样保留。
`;
    await fs.writeFile(path.join(stagedApp, 'README.txt'), '\uFEFF' + readme.replace(/\n/g, '\r\n'), 'utf8');
    assert.deepEqual(await fs.readdir(path.join(appDirectory, 'node_modules')), ['node-forge']);
    assert.deepEqual(await fs.readdir(path.join(appDirectory, 'sidecar')), sidecarFiles);
    assert.equal(await exists(path.join(stagedApp, 'data')), false);
    // 显式使用 Windows PowerShell 自带模块，避免继承 PowerShell 7 的模块搜索路径。
    const command = "$ErrorActionPreference = 'Stop'\n[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\nImport-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Archive/Microsoft.PowerShell.Archive.psd1') -ErrorAction Stop\nCompress-Archive -LiteralPath $env:ONKYOU_PACKAGE_SOURCE -DestinationPath $env:ONKYOU_PACKAGE_ZIP -CompressionLevel Optimal";
    const archive = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
      env: { ...process.env, ONKYOU_PACKAGE_SOURCE: stagedApp, ONKYOU_PACKAGE_ZIP: temporaryZip },
      encoding: 'utf8', windowsHide: true, timeout: 600000,
    });
    if (archive.error || archive.status !== 0) throw new Error(`ZIP 压缩失败：${archive.error?.message || archive.stderr || archive.stdout}`);
    assert.ok((await fs.stat(temporaryZip)).size > 0, 'ZIP 文件为空。');
    if (await exists(output)) {
      await checkPlainPath(output);
      if (await exists(path.join(output, 'data'))) throw new Error('压缩期间旧便携版产生了 data，已停止覆盖；请先保存旧版目录。');
      await fs.rename(output, previous);
    }
    try { await fs.rename(stagedApp, output); }
    catch (error) { if (await exists(previous)) await fs.rename(previous, output); throw error; }
    published = true;
    await fs.rename(temporaryZip, zip);
    await removeOwned(previous);
    console.log(`便携目录：${output}\nZIP 发布包：${zip}`);
  } finally {
    await removeOwned(staging);
    await removeOwned(temporaryZip);
    if (published && await exists(previous)) console.warn(`上一版保留在 ${previous}，请核对本次输出后再手动清理。`);
  }
}

packageApp().catch(error => { console.error(`打包未完成：${error.message}`); process.exitCode = 1; });
