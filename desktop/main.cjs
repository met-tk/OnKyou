'use strict';

const { app, BrowserWindow, dialog, ipcMain, nativeImage, powerMonitor, protocol, shell, Menu, Tray } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { LibraryStore, dlsiteUrl, mediaUrl } = require('./library.cjs');
const { prepareStorage } = require('./storage.cjs');
const { LanServer } = require('./lan-server.cjs');

const testMode = process.argv.includes('--test-mode') || process.env.OTOHA_TEST === '1';
const startHidden = !testMode && process.argv.includes('--background');
const CREATOR_URL = 'https://space.bilibili.com/24340298?spm_id_from=333.1007.0.0';
const { dataDir } = prepareStorage({ packaged: app.isPackaged, executable: process.execPath, projectRoot: path.join(__dirname, '..'), localAppData: process.env.LOCALAPPDATA, testMode, override: process.env.OTOHA_DATA_DIR });
// 所有应用数据集中存放，安装版卸载时可按归属标记完整清理。
app.setPath('userData', path.join(dataDir, 'chromium'));
app.setPath('sessionData', path.join(dataDir, 'chromium'));
app.setPath('crashDumps', path.join(dataDir, 'crashes'));
app.setAppLogsPath(path.join(dataDir, 'logs'));
app.setName('音羽');
app.setAppUserModelId('com.otoha.desktop');
protocol.registerSchemesAsPrivileged([{ scheme: 'oto-media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }]);

const pageUrl = pathToFileURL(path.join(__dirname, '..', 'dist', 'index.html')).href;
let developmentUrl = null;
if (process.env.OTOHA_DEV_URL) {
  const parsed = new URL(process.env.OTOHA_DEV_URL);
  if (!['http:', 'https:'].includes(parsed.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) || parsed.username || parsed.password) throw new Error('开发服务器必须是本机地址。');
  developmentUrl = parsed.href;
}
let mainWindow;
let library;
let lanServer;
let tray;
let syncRetryTimer = null;
let syncLastError = '';
const videoWindows = new Set();
let readyToQuit = false;

function applyLoginItem(enabled) {
  if (!app.isPackaged || testMode || process.platform !== 'win32') return false;
  app.setLoginItemSettings({ openAtLogin: Boolean(enabled), path: process.execPath, args: ['--background'] });
  return Boolean(enabled);
}

function getOpenAtLogin() {
  if (!app.isPackaged || testMode || process.platform !== 'win32') return false;
  return Boolean(app.getLoginItemSettings({ path: process.execPath, args: ['--background'] }).openAtLogin);
}

function syncDesiredHost() {
  const preferred = library?.getLibrary().settings.lanHost || 'auto';
  if (preferred === 'auto' || preferred === '127.0.0.1') return preferred;
  return lanServer.getHosts().some(item => item.address === preferred) ? preferred : 'auto';
}

function updateTrayMenu() {
  if (!tray) return;
  const status = lanServer?.getStatus() || { active: false };
  const background = Boolean(library?.getLibrary().settings.backgroundSync);
  const label = status.active
    ? status.host ? `手机同步运行中 (${status.host}:${status.port})` : '等待局域网连接…'
    : background ? '开机常驻同步等待网络…' : '手机访问已开启';
  tray.setToolTip(`音羽 · ${label}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label, enabled: false },
    { type: 'separator' },
    { label: '打开音羽', click: () => void showMainWindow().catch(console.error) },
    { label: '停止手机访问', click: () => void (async () => { await showMainWindow(); await stopLan(); })().catch(console.error) },
    { type: 'separator' },
    { label: '退出音羽', click: () => app.quit() },
  ]));
}

async function startBackgroundSyncServer() {
  if (syncRetryTimer) { clearTimeout(syncRetryTimer); syncRetryTimer = null; }
  if (readyToQuit || !library?.getLibrary().settings.backgroundSync) return lanServer.getStatus();
  try {
    const status = await lanServer.start({ host: syncDesiredHost() });
    if (readyToQuit || !library?.getLibrary().settings.backgroundSync) {
      await lanServer.stop().catch(() => {});
      return lanServer.getStatus();
    }
    syncLastError = '';
    ensureTray();
    updateTrayMenu();
    return status;
  } catch (error) {
    if (readyToQuit || !library?.getLibrary().settings.backgroundSync) return lanServer.getStatus();
    syncLastError = error instanceof Error ? error.message : String(error);
    ensureTray();
    updateTrayMenu();
    syncRetryTimer = setTimeout(() => { void startBackgroundSyncServer().catch(() => {}); }, 15_000);
    return lanServer.getStatus();
  }
}

function getBackgroundSyncStatus() {
  const settings = library.getLibrary().settings;
  const lanStatus = lanServer.getStatus();
  return {
    enabled: Boolean(settings.backgroundSync),
    openAtLogin: app.isPackaged && !testMode ? getOpenAtLogin() : Boolean(settings.backgroundSync),
    preferredHost: settings.lanHost || 'auto',
    active: Boolean(lanStatus.active),
    lanStatus,
    lastError: syncLastError,
  };
}

async function showMainWindow() {
  if (!mainWindow) await createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function ensureTray() {
  if (!tray) {
    tray = new Tray(path.join(__dirname, '..', 'dist', 'icon.ico'));
    tray.on('double-click', () => void showMainWindow().catch(console.error));
  }
  updateTrayMenu();
}

async function stopLan() {
  if (syncRetryTimer) { clearTimeout(syncRetryTimer); syncRetryTimer = null; }
  syncLastError = '';
  if (library?.getLibrary().settings.backgroundSync) {
    await library.saveSettings({ backgroundSync: false }).catch(() => {});
    applyLoginItem(false);
  }
  if (!lanServer) return { active: false };
  await lanServer.stop();
  tray?.destroy();
  tray = null;
  return lanServer.getStatus();
}

function trustedSender(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('不允许此窗口访问音声库。');
  const senderUrl = new URL(event.senderFrame.url);
  if (developmentUrl ? senderUrl.origin !== new URL(developmentUrl).origin : senderUrl.href.split('#')[0] !== pageUrl) throw new Error('不允许此页面访问本地文件。');
}

function registerIpc(initialized) {
  const handle = (name, method) => ipcMain.handle(`otoha:${name}`, async (event, ...args) => {
    trustedSender(event);
    await initialized;
    trustedSender(event);
    return method(...args);
  });
  handle('getLibrary', () => library.getLibrary());
  handle('getLanHosts', () => lanServer.getHosts());
  handle('getLanStatus', () => lanServer.getStatus());
  handle('startLan', async host => {
    const targetHost = host || 'auto';
    const status = await lanServer.start({ host: targetHost });
    await library.saveSettings({ lanHost: targetHost }).catch(() => {});
    syncLastError = '';
    ensureTray();
    return status;
  });
  handle('stopLan', () => stopLan());
  handle('getBackgroundSyncStatus', () => getBackgroundSyncStatus());
  handle('setBackgroundSync', async (enabled, preferredHost) => {
    if (typeof enabled !== 'boolean') throw new Error('常驻同步参数无效。');
    const patch = { backgroundSync: enabled };
    if (preferredHost !== undefined) patch.lanHost = preferredHost;
    await library.saveSettings(patch);
    applyLoginItem(enabled);
    if (enabled) await startBackgroundSyncServer();
    else {
      if (syncRetryTimer) { clearTimeout(syncRetryTimer); syncRetryTimer = null; }
      syncLastError = '';
      await lanServer.stop();
      tray?.destroy();
      tray = null;
    }
    return getBackgroundSyncStatus();
  });
  handle('createLanPairing', () => lanServer.createPairing());
  handle('listLanDevices', () => lanServer.listDevices());
  handle('revokeLanDevice', id => lanServer.revokeDevice(id));
  handle('addRoot', async folder => {
    if (!folder) {
      const chosen = await dialog.showOpenDialog(mainWindow, { title: '添加音声文件夹', buttonLabel: '添加到音声库', properties: ['openDirectory'] });
      if (chosen.canceled || !chosen.filePaths[0]) return null;
      folder = chosen.filePaths[0];
    }
    return library.addRoot(folder);
  });
  handle('rescan', () => library.rescan());
  handle('removeRoot', id => library.removeRoot(id));
  handle('createPlaylist', name => library.createPlaylist(name));
  handle('renamePlaylist', (id, name) => library.renamePlaylist(id, name));
  handle('deletePlaylist', id => library.deletePlaylist(id));
  handle('addWorkToPlaylist', (id, workId) => library.addWorkToPlaylist(id, workId));
  handle('removeWorkFromPlaylist', (id, workId) => library.removeWorkFromPlaylist(id, workId));
  handle('getEntries', id => library.getEntries(id));
  handle('getText', (id, relative) => library.getText(id, relative));
  handle('getTrackSubtitles', (id, trackPath) => library.getTrackSubtitles(id, trackPath));
  handle('getSubtitle', (id, relative) => library.getSubtitle(id, relative));
  handle('updateWork', (id, patch) => library.updateWork(id, patch));
  handle('syncMetadata', id => library.syncMetadata(id));
  handle('batchSyncMetadata', () => library.batchSyncMetadata(progress => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('otoha:batchSyncProgress', progress);
  }));
  handle('openVideo', async (id, relative) => {
    await library.registeredPath(id, relative, ['video']);
    const entry = (await library.getEntries(id)).find(item => item.path === relative && item.type === 'video');
    if (!entry) throw new Error('视频文件已移动，请重新扫描音声库。');
    const theme = library.getLibrary().settings.theme;
    const chrome = {
      'dark-pink': ['#2b202ab8', '#f6ecf0'], 'dark-blue': ['#202939b8', '#edf1f7'], 'dark-green': ['#10201ab8', '#ecf0e8'],
      'light-pink': ['#f4eaf0db', '#3c2b36'], 'light-blue': ['#eaf0f6db', '#293747'], 'light-ivory': ['#f0ede3db', '#353a32'],
    }[theme] || ['#2b202ab8', '#f6ecf0'];
    const playerWindow = new BrowserWindow({
      width: 1100, height: 720, minWidth: 640, minHeight: 420, show: false,
      title: entry.name, backgroundColor: '#0b090d', autoHideMenuBar: true,
      titleBarStyle: 'hidden', titleBarOverlay: { color: chrome[0], symbolColor: chrome[1], height: 48 },
      icon: path.join(__dirname, '..', 'dist', 'icon.ico'),
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
    });
    videoWindows.add(playerWindow);
    playerWindow.on('closed', () => videoWindows.delete(playerWindow));
    playerWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    playerWindow.webContents.on('will-navigate', event => event.preventDefault());
    try { await playerWindow.loadFile(path.join(__dirname, 'video-player.html'), { query: { media: mediaUrl(id, relative), title: entry.name, theme } }); playerWindow.show(); }
    catch (error) { playerWindow.close(); throw error; }
  });
  handle('pickCover', async id => {
    library.work(id);
    const chosen = await dialog.showOpenDialog(mainWindow, { title: '选择作品封面', buttonLabel: '使用此封面', properties: ['openFile'], filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'jfif', 'png', 'webp', 'gif', 'bmp', 'avif'] }] });
    return chosen.canceled || !chosen.filePaths[0] ? null : library.setCover(id, chosen.filePaths[0]);
  });
  handle('saveSettings', patch => library.saveSettings(patch));
  handle('showInFolder', async (id, relative) => { const target = await library.pathToShow(id, relative); shell.showItemInFolder(target); });
  handle('openDLsite', async id => { await shell.openExternal(dlsiteUrl(id)); });
  handle('openCreatorProfile', async () => { await shell.openExternal(CREATOR_URL); });
  ipcMain.on('otoha:windowControl', (event, action) => {
    try { trustedSender(event); } catch { return; }
    if (action === 'minimize') mainWindow.minimize();
    if (action === 'maximize') mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
    if (action === 'close') mainWindow.close();
  });
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440, height: 960, minWidth: 980, minHeight: 700,
    title: '音羽 · 音声库', frame: false, show: false,
    backgroundColor: '#1c161d', autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'dist', 'icon.ico'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.setVisualZoomLevelLimits(1, 1);
  mainWindow.webContents.on('will-navigate', (event, target) => {
    const allowed = developmentUrl ? new URL(target).origin === new URL(developmentUrl).origin : target.split('#')[0] === pageUrl;
    if (!allowed) event.preventDefault();
  });
  mainWindow.webContents.on('will-attach-webview', event => event.preventDefault());
  mainWindow.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  mainWindow.webContents.session.setPermissionCheckHandler(() => false);
  mainWindow.on('app-command', (_event, command) => {
    if (command === 'browser-backward' || command === 'browser-forward')
      mainWindow?.webContents.send('otoha:navigate', command === 'browser-backward' ? 'back' : 'forward');
  });
  mainWindow.on('close', event => {
    if (!readyToQuit && (lanServer?.getStatus().active || library?.getLibrary().settings.backgroundSync)) {
      event.preventDefault();
      ensureTray();
      mainWindow.hide();
    }
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  await mainWindow.loadURL(developmentUrl || pageUrl);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => void showMainWindow().catch(console.error));
  app.whenReady().then(async () => {
    library = new LibraryStore(dataDir, { createThumbnail: async file => {
      // Windows Shell 在后台生成限宽缩略图，避免主进程同步解码大尺寸封面。
      const image = await nativeImage.createThumbnailFromPath(file, { width: 768, height: 768 });
      if (image.isEmpty()) throw new Error('封面缩略图无法生成。');
      const size = image.getSize();
      const bounded = Math.max(size.width, size.height) > 768 ? image.resize(size.width >= size.height ? { width: 768 } : { height: 768 }) : image;
      return bounded.toJPEG(82);
    } });
    lanServer = new LanServer(library, dataDir);
    const initialized = Promise.all([library.init(), lanServer.loadPersisted()]);
    protocol.handle('oto-media', async request => {
      try { await initialized; return library.mediaResponse(request); }
      catch { return new Response('音声库初始化失败。', { status: 503 }); }
    });
    registerIpc(initialized);
    await initialized;
    if (library.getLibrary().settings.backgroundSync) {
      applyLoginItem(true);
      await startBackgroundSyncServer().catch(() => {});
      ensureTray();
    }
    powerMonitor.on('resume', () => {
      if (library?.getLibrary().settings.backgroundSync && !lanServer?.getStatus().active) {
        void startBackgroundSyncServer().catch(() => {});
      }
    });
    if (!(startHidden && library.getLibrary().settings.backgroundSync)) {
      await createWindow();
    }
  }).catch(error => {
    console.error(error);
    if (!testMode) dialog.showErrorBox('音羽启动失败', `无法打开音声库：${error.message}\n请确认应用所在文件夹可写。`);
    app.exit(1);
  });
}

app.on('before-quit', event => {
  if (readyToQuit || !library) return;
  event.preventDefault();
  readyToQuit = true;
  if (syncRetryTimer) { clearTimeout(syncRetryTimer); syncRetryTimer = null; }
  tray?.destroy();
  tray = null;
  Promise.allSettled([library.writeQueue, lanServer?.stop()]).finally(() => app.quit());
});

app.on('window-all-closed', () => { if (!lanServer?.getStatus().active && !library?.getLibrary().settings.backgroundSync) app.quit(); });
app.on('activate', () => { if (!mainWindow && library) createWindow().catch(console.error); });
