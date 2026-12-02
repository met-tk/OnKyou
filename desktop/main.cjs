'use strict';

const { app, BrowserWindow, dialog, ipcMain, nativeImage, protocol, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { LibraryStore, dlsiteUrl, mediaUrl } = require('./library.cjs');
const { prepareStorage } = require('./storage.cjs');
const { getHosts, readPersistedDevices, revokePersistedDevice } = require('./lan-server.cjs');
const { SyncDaemonClient } = require('./sync-client.cjs');
const { guiPipePath, acquireGuiLock } = require('./single-instance.cjs');

const testMode = process.argv.includes('--test-mode') || process.env.ONKYOU_TEST === '1';
const startHidden = !testMode && process.argv.includes('--background');
const CREATOR_URL = 'https://space.bilibili.com/24340298?spm_id_from=333.1007.0.0';
const { dataDir } = prepareStorage({
  packaged: app.isPackaged,
  executable: process.execPath,
  projectRoot: path.join(__dirname, '..'),
  localAppData: process.env.LOCALAPPDATA,
  testMode,
  override: process.env.ONKYOU_DATA_DIR,
});

// 所有应用数据集中存放，安装版卸载时可按归属标记完整清理。
fs.mkdirSync(path.join(dataDir, 'chromium'), { recursive: true });
app.setPath('userData', path.join(dataDir, 'chromium'));
app.setPath('sessionData', path.join(dataDir, 'chromium'));
app.setPath('crashDumps', path.join(dataDir, 'crashes'));
app.setAppLogsPath(path.join(dataDir, 'logs'));
app.setName('音境');
app.setAppUserModelId('com.onkyou.desktop');
protocol.registerSchemesAsPrivileged([{ scheme: 'onkyou-media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }]);

const pageUrl = pathToFileURL(path.join(__dirname, '..', 'dist', 'index.html')).href;
let developmentUrl = null;
if (process.env.ONKYOU_DEV_URL) {
  const parsed = new URL(process.env.ONKYOU_DEV_URL);
  if (!['http:', 'https:'].includes(parsed.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) || parsed.username || parsed.password) throw new Error('开发服务器必须是本机地址。');
  developmentUrl = parsed.href;
}

const syncClient = new SyncDaemonClient({
  dataDir,
  execPath: process.execPath,
  daemonScript: path.join(__dirname, 'sync-daemon.cjs'),
});

function resolveDesiredHost(preferredHost = 'auto') {
  if (preferredHost === 'auto' || preferredHost === '127.0.0.1') return preferredHost;
  return getHosts().some(item => item.address === preferredHost) ? preferredHost : 'auto';
}

function readBackgroundSettingsSync() {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'library.json'), 'utf8'));
    const settings = saved?.settings;
    if (!settings || settings.backgroundSync !== true) return { enabled: false, host: 'auto' };
    const preferred = typeof settings.lanHost === 'string' ? settings.lanHost : 'auto';
    return { enabled: true, host: resolveDesiredHost(preferred) };
  } catch {
    return { enabled: false, host: 'auto' };
  }
}

function applyLoginItem(enabled) {
  if (!app.isPackaged || testMode || process.platform !== 'win32') return false;
  app.setLoginItemSettings({ openAtLogin: Boolean(enabled), path: process.execPath, args: ['--background'] });
  return Boolean(enabled);
}

function getOpenAtLogin() {
  if (!app.isPackaged || testMode || process.platform !== 'win32') return false;
  return Boolean(app.getLoginItemSettings({ path: process.execPath, args: ['--background'] }).openAtLogin);
}

function startMainProcess() {
  let mainWindow = null;
  let creatingWindow = null;
  let library = null;
  let guiLock = null;
  let readyToQuit = false;
  let markGuiReady;
  const guiReady = new Promise(resolve => { markGuiReady = resolve; });
  const videoWindows = new Set();

  function syncDesiredHost() {
    const preferred = library?.getLibrary().settings.lanHost || 'auto';
    return resolveDesiredHost(preferred);
  }

  async function getOfflineLanStatus() {
    const settings = library.getLibrary().settings;
    const devices = await readPersistedDevices(dataDir).catch(() => []);
    const mode = (settings.lanHost || 'auto') === 'auto' ? 'auto' : 'fixed';
    return {
      active: false,
      host: null,
      mode,
      port: null,
      fingerprint: null,
      deviceCount: devices.length,
      waitingForNetwork: false,
    };
  }

  async function getLanStatusSafe() {
    try {
      const status = await syncClient.getStatus();
      return status.lanStatus;
    } catch (error) {
      if (error?.code === 'DAEMON_OFFLINE') return getOfflineLanStatus();
      throw error;
    }
  }

  async function getBackgroundSyncStatus() {
    const settings = library.getLibrary().settings;
    let daemonRunning = false;
    let lastError = '';
    let lanStatus = null;
    try {
      const status = await syncClient.getStatus();
      daemonRunning = Boolean(status.running);
      lastError = status.lastError || '';
      lanStatus = status.lanStatus;
    } catch (error) {
      if (error?.code !== 'DAEMON_OFFLINE') {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
    if (!lanStatus) lanStatus = await getOfflineLanStatus();
    return {
      enabled: Boolean(settings.backgroundSync),
      openAtLogin: app.isPackaged && !testMode ? getOpenAtLogin() : Boolean(settings.backgroundSync),
      preferredHost: settings.lanHost || 'auto',
      daemonRunning,
      active: Boolean(lanStatus.active),
      lanStatus,
      lastError,
    };
  }

  async function ensureMainWindow() {
    await app.whenReady();
    await guiReady;
    if (readyToQuit || !guiLock?.acquired) return null;
    if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
    if (creatingWindow) return creatingWindow;
    creatingWindow = (async () => {
      try {
        const win = new BrowserWindow({
          width: 1440,
          height: 960,
          minWidth: 980,
          minHeight: 700,
          title: '音境 · 音声库',
          frame: false,
          show: false,
          backgroundColor: '#1c161d',
          autoHideMenuBar: true,
          icon: path.join(__dirname, '..', 'dist', 'icon.ico'),
          webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            webSecurity: true,
            spellcheck: false,
          },
        });
        mainWindow = win;
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        void win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
        win.webContents.on('will-navigate', (event, target) => {
          const allowed = developmentUrl ? new URL(target).origin === new URL(developmentUrl).origin : target.split('#')[0] === pageUrl;
          if (!allowed) event.preventDefault();
        });
        win.webContents.on('will-attach-webview', event => event.preventDefault());
        win.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
        win.webContents.session.setPermissionCheckHandler(() => false);
        win.on('app-command', (_event, command) => {
          if (command === 'browser-backward' || command === 'browser-forward') {
            win.webContents.send('onkyou:navigate', command === 'browser-backward' ? 'back' : 'forward');
          }
        });
        win.once('ready-to-show', () => {
          if (!win.isDestroyed()) win.show();
        });
        win.on('closed', () => {
          if (mainWindow === win) mainWindow = null;
        });
        await win.loadURL(developmentUrl || pageUrl);
        return win;
      } finally {
        creatingWindow = null;
      }
    })();
    return creatingWindow;
  }

  async function showMainWindow() {
    const win = await ensureMainWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  }

  function trustedSender(event) {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
      throw new Error('不允许此窗口访问音声库。');
    }
    const senderUrl = new URL(event.senderFrame.url);
    if (developmentUrl ? senderUrl.origin !== new URL(developmentUrl).origin : senderUrl.href.split('#')[0] !== pageUrl) {
      throw new Error('不允许此页面访问本地文件。');
    }
  }

  function registerIpc(initialized) {
    const handle = (name, method) => ipcMain.handle(`onkyou:${name}`, async (event, ...args) => {
      trustedSender(event);
      await initialized;
      trustedSender(event);
      return method(...args);
    });
    const notifyDaemonAfter = fn => async (...args) => {
      const result = await fn(...args);
      if (result !== null && result !== undefined) void syncClient.notifyLibraryChanged();
      return result;
    };

    handle('getLibrary', () => library.getLibrary());
    handle('getLanHosts', () => getHosts());
    handle('getLanStatus', () => getLanStatusSafe());
    handle('startLan', async host => {
      const targetHost = host || 'auto';
      const wasEnabled = Boolean(library.getLibrary().settings.backgroundSync);
      await library.saveSettings({ lanHost: targetHost });
      try {
        const status = await syncClient.ensureRunning({ host: targetHost });
        await library.saveSettings({ backgroundSync: true, lanHost: targetHost });
        applyLoginItem(true);
        return status.lanStatus;
      } catch (error) {
        if (!wasEnabled) await syncClient.stop().catch(() => {});
        throw error;
      }
    });
    handle('getBackgroundSyncStatus', () => getBackgroundSyncStatus());
    handle('setBackgroundSync', async (enabled, preferredHost) => {
      if (typeof enabled !== 'boolean') throw new Error('常驻同步参数无效。');
      const patch = { backgroundSync: enabled };
      if (preferredHost !== undefined) patch.lanHost = preferredHost;
      await library.saveSettings(patch);
      applyLoginItem(enabled);
      if (enabled) {
        await syncClient.ensureRunning({ host: syncDesiredHost() });
      } else {
        await syncClient.stop();
      }
      return getBackgroundSyncStatus();
    });
    handle('createLanPairing', async () => {
      try {
        return await syncClient.createPairing();
      } catch (error) {
        if (error?.code === 'DAEMON_OFFLINE') throw new Error('请先开启手机同步。');
        throw error;
      }
    });
    handle('listLanDevices', async () => {
      try {
        return await syncClient.listDevices();
      } catch (error) {
        if (error?.code === 'DAEMON_OFFLINE') return readPersistedDevices(dataDir);
        throw error;
      }
    });
    handle('revokeLanDevice', async id => {
      try {
        return await syncClient.revokeDevice(id);
      } catch (error) {
        if (error?.code === 'DAEMON_OFFLINE') return revokePersistedDevice(dataDir, id);
        throw error;
      }
    });
    handle('addRoot', notifyDaemonAfter(async folder => {
      if (!folder) {
        const chosen = await dialog.showOpenDialog(mainWindow, { title: '添加音声文件夹', buttonLabel: '添加到音声库', properties: ['openDirectory'] });
        if (chosen.canceled || !chosen.filePaths[0]) return null;
        folder = chosen.filePaths[0];
      }
      return library.addRoot(folder);
    }));
    handle('rescan', notifyDaemonAfter(() => library.rescan()));
    handle('removeRoot', notifyDaemonAfter(id => library.removeRoot(id)));
    handle('createPlaylist', notifyDaemonAfter(name => library.createPlaylist(name)));
    handle('renamePlaylist', notifyDaemonAfter((id, name) => library.renamePlaylist(id, name)));
    handle('deletePlaylist', notifyDaemonAfter(id => library.deletePlaylist(id)));
    handle('addWorkToPlaylist', notifyDaemonAfter((id, workId) => library.addWorkToPlaylist(id, workId)));
    handle('removeWorkFromPlaylist', notifyDaemonAfter((id, workId) => library.removeWorkFromPlaylist(id, workId)));
    handle('getEntries', id => library.getEntries(id));
    handle('getText', (id, relative) => library.getText(id, relative));
    handle('getTrackSubtitles', (id, trackPath) => library.getTrackSubtitles(id, trackPath));
    handle('getSubtitle', (id, relative) => library.getSubtitle(id, relative));
    handle('updateWork', notifyDaemonAfter((id, patch) => library.updateWork(id, patch)));
    handle('syncMetadata', notifyDaemonAfter((id, options) => library.syncMetadata(id, null, options)));
    handle('batchSyncMetadata', notifyDaemonAfter(() => library.batchSyncMetadata(progress => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('onkyou:batchSyncProgress', progress);
    })));
    handle('previewOrganize', (workIds, options) => library.previewOrganize(workIds, options));
    handle('organizeWork', notifyDaemonAfter((id, options) => library.organizeWork(id, options)));
    handle('batchOrganize', notifyDaemonAfter((workIds, options) => library.batchOrganize(workIds, options, progress => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('onkyou:batchOrganizeProgress', progress);
    })));
    handle('pickMoveRoot', async () => {
      const chosen = await dialog.showOpenDialog(mainWindow, { title: '选择整理目标根目录', buttonLabel: '选择此目录', properties: ['openDirectory'] });
      return chosen.canceled || !chosen.filePaths[0] ? null : chosen.filePaths[0];
    });
    handle('clearMetadataCache', () => library.clearMetadataCache());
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
        width: 1100,
        height: 720,
        minWidth: 640,
        minHeight: 420,
        show: false,
        title: entry.name,
        backgroundColor: '#0b090d',
        autoHideMenuBar: true,
        titleBarStyle: 'hidden',
        titleBarOverlay: { color: chrome[0], symbolColor: chrome[1], height: 48 },
        icon: path.join(__dirname, '..', 'dist', 'icon.ico'),
        webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
      });
      videoWindows.add(playerWindow);
      playerWindow.on('closed', () => videoWindows.delete(playerWindow));
      playerWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      playerWindow.webContents.on('will-navigate', event => event.preventDefault());
      try {
        await playerWindow.loadFile(path.join(__dirname, 'video-player.html'), { query: { media: mediaUrl(id, relative), title: entry.name, theme } });
        playerWindow.show();
      } catch (error) {
        playerWindow.close();
        throw error;
      }
    });
    handle('pickCover', notifyDaemonAfter(async id => {
      library.work(id);
      const chosen = await dialog.showOpenDialog(mainWindow, { title: '选择作品封面', buttonLabel: '使用此封面', properties: ['openFile'], filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'jfif', 'png', 'webp', 'gif', 'bmp', 'avif'] }] });
      return chosen.canceled || !chosen.filePaths[0] ? null : library.setCover(id, chosen.filePaths[0]);
    }));
    handle('saveSettings', async patch => {
      const updated = await library.saveSettings(patch);
      if (patch && 'lanHost' in patch) void syncClient.notifyLibraryChanged();
      return updated;
    });
    handle('showInFolder', async (id, relative) => { const target = await library.pathToShow(id, relative); shell.showItemInFolder(target); });
    handle('openDLsite', async id => { await shell.openExternal(dlsiteUrl(id)); });
    handle('openCreatorProfile', async () => { await shell.openExternal(CREATOR_URL); });
    ipcMain.on('onkyou:windowControl', (event, action) => {
      try { trustedSender(event); } catch { return; }
      if (action === 'minimize') mainWindow.minimize();
      if (action === 'maximize') mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
      if (action === 'close') mainWindow.close();
    });
  }

  app.on('second-instance', (_event, commandLine) => {
    if (Array.isArray(commandLine) && commandLine.includes('--background')) return;
    void showMainWindow().catch(console.error);
  });

  app.whenReady().then(async () => {
    guiLock = await acquireGuiLock({
      pipePath: guiPipePath({ testMode, dataDir }),
      background: startHidden,
      onWake: ({ background }) => {
        if (!background) void showMainWindow().catch(console.error);
      },
    });
    if (!guiLock.acquired) {
      readyToQuit = true;
      markGuiReady();
      app.exit(0);
      return;
    }

    library = new LibraryStore(dataDir, {
      createThumbnail: async file => {
        // Windows Shell 在后台生成限宽缩略图，避免主进程同步解码大尺寸封面。
        const image = await nativeImage.createThumbnailFromPath(file, { width: 768, height: 768 });
        if (image.isEmpty()) throw new Error('封面缩略图无法生成。');
        const size = image.getSize();
        const bounded = Math.max(size.width, size.height) > 768 ? image.resize(size.width >= size.height ? { width: 768 } : { height: 768 }) : image;
        return bounded.toJPEG(82);
      },
      createSquareIconPng: async bytes => {
        const image = nativeImage.createFromBuffer(bytes);
        if (image.isEmpty()) throw new Error('无法解码封面图片。');
        const size = image.getSize();
        const width = Math.max(1, size.width);
        const height = Math.max(1, size.height);
        const scale = Math.min(256 / width, 256 / height);
        const targetW = Math.max(1, Math.min(256, Math.round(width * scale)));
        const targetH = Math.max(1, Math.min(256, Math.round(height * scale)));
        const resized = image.resize({ width: targetW, height: targetH, quality: 'better' });
        const actual = resized.getSize();
        const srcBitmap = resized.toBitmap();
        const canvas = Buffer.alloc(256 * 256 * 4, 0);
        const ox = Math.floor((256 - actual.width) / 2);
        const oy = Math.floor((256 - actual.height) / 2);
        const rowBytes = actual.width * 4;
        for (let row = 0; row < actual.height; row++) {
          const srcOffset = row * rowBytes;
          const dstOffset = ((oy + row) * 256 + ox) * 4;
          if (srcOffset + rowBytes <= srcBitmap.length && dstOffset + rowBytes <= canvas.length) {
            srcBitmap.copy(canvas, dstOffset, srcOffset, srcOffset + rowBytes);
          }
        }
        return nativeImage.createFromBitmap(canvas, { width: 256, height: 256 }).toPNG();
      },
    });
    const initialized = library.init();
    protocol.handle('onkyou-media', async request => {
      try { await initialized; return library.mediaResponse(request); }
      catch { return new Response('音声库初始化失败。', { status: 503 }); }
    });
    registerIpc(initialized);
    markGuiReady();
    await Promise.all([ensureMainWindow(), initialized]);

    if (library.getLibrary().settings.backgroundSync) {
      applyLoginItem(true);
      void syncClient.ensureRunning({ host: syncDesiredHost() }).catch(console.error);
    }
  }).catch(error => {
    readyToQuit = true;
    markGuiReady();
    console.error(error);
    if (!testMode) dialog.showErrorBox('音境启动失败', `无法打开音声库：${error.message}\n请确认应用所在文件夹可写。`);
    app.exit(1);
  });

  app.on('before-quit', event => {
    if (readyToQuit) return;
    if (!library && !guiLock) return;
    event.preventDefault();
    readyToQuit = true;
    // 退出桌面端绝不关闭后台同步守护进程；仅在偏好设置关闭后才停止同步服务。
    Promise.allSettled([library?.writeQueue, guiLock?.close()]).finally(() => app.quit());
  });

  app.on('window-all-closed', () => app.quit());
  app.on('activate', () => {
    if (!readyToQuit && library && (!mainWindow || mainWindow.isDestroyed())) {
      void ensureMainWindow().catch(console.error);
    }
  });
}

if (startHidden) {
  const { enabled, host } = readBackgroundSettingsSync();
  if (enabled) {
    syncClient.ensureRunning({ host }).catch(() => {}).finally(() => app.exit(0));
  } else {
    app.exit(0);
  }
} else if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  startMainProcess();
}
