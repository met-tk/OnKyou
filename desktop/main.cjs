'use strict';

const { app, BrowserWindow, dialog, globalShortcut, ipcMain, nativeImage, net, protocol, screen, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { LibraryStore, DEFAULT_DESKTOP_LYRICS, sanitizeDesktopLyrics, dlsiteUrl, mediaUrl, within, createElectronFetch } = require('./library.cjs');
const { prepareStorage, plainPath } = require('./storage.cjs');
const { LiveAsrService } = require('./live-asr-service.cjs');
const { createUpdater, activeUpdateWorker, cleanupStaleUpdates, trustedReleasePageUrl } = require('./updater.cjs');
const { version: APP_VERSION } = require('../package.json');
const { getHosts, readPersistedDevices, revokePersistedDevice, sanitizeLogText } = require('./lan-server.cjs');
const { createPowerController } = require('./power.cjs');
const { SyncDaemonClient } = require('./sync-client.cjs');
const { guiPipePath, acquireGuiLock } = require('./single-instance.cjs');
const { createAudioFocus } = require('./audio-focus.cjs');

const testMode = process.argv.includes('--test-mode') || process.env.ONKYOU_TEST === '1';
const startHidden = !testMode && process.argv.includes('--background');
const CREATOR_URL = 'https://space.bilibili.com/24340298?spm_id_from=333.1007.0.0';
const { dataDir, installed } = prepareStorage({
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
const videoPage = path.join(__dirname, 'video-player.html');
const videoPageUrl = pathToFileURL(videoPage).href;
let developmentUrl = null;
if (process.env.ONKYOU_DEV_URL) {
  const parsed = new URL(process.env.ONKYOU_DEV_URL);
  if (!['http:', 'https:'].includes(parsed.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) || parsed.username || parsed.password) throw new Error('开发服务器必须是本机地址。');
  developmentUrl = parsed.href;
}

const testLanPort = testMode && process.env.ONKYOU_TEST_PORT !== undefined ? Number(process.env.ONKYOU_TEST_PORT) : undefined;
const syncClient = new SyncDaemonClient({
  dataDir,
  execPath: process.execPath,
  daemonScript: path.join(__dirname, 'sync-daemon.cjs'),
  port: Number.isInteger(testLanPort) && testLanPort >= 0 && testLanPort <= 65535 ? testLanPort : undefined,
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

const DRAG_MODES = new Set(['move', 'n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);
const ALLOWED_LYRICS_COMMANDS = new Set(['toggle-play', 'prev-track', 'next-track', 'seek', 'select-subtitle']);
const ALLOWED_LIVE_ASR_CHANNELS = new Set(['dual-merge', 'mono', 'left', 'right']);
const ALLOWED_LIVE_ASR_DISPLAY_MODES = new Set(['bilingual', 'translated', 'original']);
const ALLOWED_LIVE_ASR_FOLDERS = new Set(['root', 'runtime', 'models', 'cache', 'translate-runtime', 'translate-models']);

// Electron 的工作区和窗口尺寸均使用 DIP。仅在首次显示前定窗，后续缩放交给用户。
function videoWindowBounds(area, ratio) {
  const minWidth = Math.min(320, area.width);
  const minHeight = Math.min(240, area.height);
  const maxWidth = Math.min(1280, Math.round(area.width * 0.9));
  const maxHeight = Math.min(900, Math.round(area.height * 0.9));
  const aspect = Number.isFinite(ratio) && ratio > 0 ? ratio : 16 / 9;
  const width = Math.max(minWidth, Math.min(maxWidth, Math.round(maxHeight * aspect)));
  const height = Math.max(minHeight, Math.min(maxHeight, Math.round(maxWidth / aspect)));
  return {
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round((area.height - height) / 2),
    width, height,
  };
}

function startMainProcess() {
  let mainWindow = null;
  let creatingWindow = null;
  let lyricsWindow = null;
  let creatingLyricsWindow = null;
  let closingLyricsWithMain = false;
  let lyricsCursorTimer = null;
  let lastOsCursor = { x: Number.NaN, y: Number.NaN };
  let lyricsDragSession = null;
  let library = null;
  let electronFetch = null;
  let updater = null;
  let guiLock = null;
  let localLiveAsr = null;
  let daemonAsrPollTimer = null;
  let daemonAsrPollInFlight = false;
  let lastDaemonAsrStatusJson = '';
  let daemonAsrFastUntil = 0;
  const authorizedLiveAsrStorageDirs = new Set();
  const canonicalStorageDirKey = dir => (process.platform === 'win32' ? path.resolve(dir).toLowerCase() : path.resolve(dir));
  const attachLiveAsrHostMode = (status, hostMode) => (
    status && typeof status === 'object' && !Array.isArray(status)
      ? { ...status, hostMode }
      : status
  );
  const formatLiveAsrLogError = (context, error) => {
    const parts = [];
    if (context !== undefined && context !== null && String(context).trim()) {
      parts.push(String(context).trim());
    }
    if (error !== undefined && error !== null) {
      parts.push(error instanceof Error ? error.message : String(error));
    }
    return sanitizeLogText(parts.join('：') || '实时字幕运行异常', 240);
  };
  const localPower = createPowerController();
  let readyToQuit = false;
  let markGuiReady;
  const guiReady = new Promise(resolve => { markGuiReady = resolve; });
  const videoWindows = new Set();
  let lastExternalSig = '';
  const readLibrarySig = () => {
    try {
      const stat = fs.statSync(path.join(dataDir, 'library.json'));
      return `${stat.mtimeMs}:${stat.size}:${stat.ino || 0}`;
    } catch {
      return '';
    }
  };
  const markLibraryWritten = () => {
    lastExternalSig = readLibrarySig();
  };
  const notifyExternalPlaylists = () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed() && !mainWindow.webContents.isCrashed()) {
      mainWindow.webContents.send('onkyou:libraryChanged');
    }
  };
  const emitLiveAsrUpdate = event => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed() && !mainWindow.webContents.isCrashed()) {
      mainWindow.webContents.send('onkyou:liveAsrUpdate', event);
    }
  };
  function getLocalLiveAsr() {
    if (!localLiveAsr) {
      localLiveAsr = new LiveAsrService({
        dataDir,
        getSettings: () => library.getLibrary().settings?.liveAsr,
        fetch: electronFetch || undefined,
        logError: (context, error) => console.error('[live-asr]', formatLiveAsrLogError(context, error)),
        onUpdate: event => {
          if (event && typeof event === 'object' && event.status && typeof event.status === 'object') {
            emitLiveAsrUpdate({ ...event, status: attachLiveAsrHostMode(event.status, 'local') });
          } else {
            emitLiveAsrUpdate(event);
          }
        },
      });
    }
    return localLiveAsr;
  }
  async function disposeLocalLiveAsr() {
    if (!localLiveAsr) return;
    const instance = localLiveAsr;
    localLiveAsr = null;
    await instance.dispose().catch(() => {});
  }
  function stopDaemonLiveAsrPolling() {
    if (daemonAsrPollTimer) {
      clearTimeout(daemonAsrPollTimer);
      daemonAsrPollTimer = null;
    }
    lastDaemonAsrStatusJson = '';
  }
  function scheduleDaemonLiveAsrPoll(delayMs = 500) {
    if (readyToQuit || !mainWindow || mainWindow.isDestroyed()) {
      stopDaemonLiveAsrPolling();
      return;
    }
    if (daemonAsrPollTimer) clearTimeout(daemonAsrPollTimer);
    daemonAsrPollTimer = setTimeout(() => {
      daemonAsrPollTimer = null;
      void pollDaemonLiveAsrStatus();
    }, delayMs);
  }
  function bumpDaemonLiveAsrPolling(durationMs = 15_000) {
    daemonAsrFastUntil = Math.max(daemonAsrFastUntil, Date.now() + durationMs);
    scheduleDaemonLiveAsrPoll(350);
  }
  async function pollDaemonLiveAsrStatus() {
    if (readyToQuit || daemonAsrPollInFlight || !mainWindow || mainWindow.isDestroyed()) return;
    daemonAsrPollInFlight = true;
    try {
      const status = attachLiveAsrHostMode(await syncClient.liveAsrStatus(), 'daemon');
      const serialized = JSON.stringify(status);
      const dlPhase = status?.download?.phase;
      const activeDownload = Boolean(
        status?.download?.active
        || dlPhase === 'downloading'
        || dlPhase === 'extracting'
        || dlPhase === 'verifying'
        || dlPhase === 'importing',
      );
      if (serialized !== lastDaemonAsrStatusJson) {
        lastDaemonAsrStatusJson = serialized;
        emitLiveAsrUpdate({
          type: activeDownload ? 'download' : 'status',
          status,
          download: status?.download,
        });
      }
      const sidecarState = status?.sidecarState || status?.sidecar?.state;
      const translatorState = status?.translatorState;
      const activeSidecar = ['starting', 'loading', 'running', 'busy', 'transcribing'].includes(sidecarState)
        || ['starting', 'loading', 'busy', 'translating'].includes(translatorState);
      const activeSession = activeSidecar
        || (Number(status?.activeClients) || 0) > 0
        || Boolean(status?.activeTask);
      const liveAsrCfg = library?.getLibrary().settings?.liveAsr;
      if (activeDownload) {
        scheduleDaemonLiveAsrPoll(350);
      } else if (activeSession || Date.now() < daemonAsrFastUntil) {
        scheduleDaemonLiveAsrPoll(1000);
      } else if (liveAsrCfg?.enabled || liveAsrCfg?.allowLanClients) {
        // 即使电脑端关闭自身实时字幕，只要允许已配对手机调用本机显卡，也保持轻量状态轮询以便主界面按钮实时反映手机调用状态。
        scheduleDaemonLiveAsrPoll(1500);
      }
    } catch (error) {
      if (error?.code === 'DAEMON_OFFLINE') {
        stopDaemonLiveAsrPolling();
      } else {
        scheduleDaemonLiveAsrPoll(4000);
      }
    } finally {
      daemonAsrPollInFlight = false;
    }
  }
  async function withLiveAsr(daemonCall, localCall, { fastPoll = false } = {}) {
    const daemonOnline = await syncClient.isRunning();
    if (daemonOnline) {
      await disposeLocalLiveAsr();
      if (fastPoll) bumpDaemonLiveAsrPolling(30_000);
      try {
        const result = await daemonCall();
        if (fastPoll) bumpDaemonLiveAsrPolling(15_000);
        else if (!daemonAsrPollTimer) scheduleDaemonLiveAsrPoll(1000);
        return result;
      } catch (error) {
        if (error?.code !== 'DAEMON_OFFLINE') throw error;
        stopDaemonLiveAsrPolling();
      }
    } else {
      stopDaemonLiveAsrPolling();
    }
    return localCall(getLocalLiveAsr());
  }
  async function resolveDesktopAudioTrack(workId, trackPath) {
    if (typeof workId !== 'string' || !workId || typeof trackPath !== 'string' || !trackPath) {
      throw new Error('音轨参数无效。');
    }
    const audioPath = await library.registeredPath(workId, trackPath, ['audio']);
    return { workId, trackPath, audioPath };
  }
  async function resolveDesktopSiblingAudioTracks(workId, currentTrackPath) {
    const entries = await library.getEntries(workId).catch(() => []);
    const siblings = [];
    for (const entry of entries) {
      if (!entry || entry.type !== 'audio' || entry.path === currentTrackPath) continue;
      try {
        const audioPath = await library.registeredPath(workId, entry.path, ['audio']);
        siblings.push({ workId, trackPath: entry.path, audioPath });
      } catch {
        // 跳过单个无法访问的音频文件。
      }
    }
    return siblings;
  }
  const audioFocus = createAudioFocus({
    dataDir, packaged: app.isPackaged, testMode,
    onChange: state => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed() && !mainWindow.webContents.isCrashed()) {
        mainWindow.webContents.send('onkyou:audioFocusChanged', state);
      }
    },
  });
  const latestLyricsPayload = {
    workId: null,
    workTitle: '',
    circle: '',
    trackPath: null,
    trackTitle: '',
    playing: false,
    positionMs: 0,
    durationMs: 0,
    playbackRate: 1,
    syncTimestamp: Date.now(),
    theme: 'dark-pink',
    subtitles: [],
    selectedSubtitlePath: null,
    content: null,
    loading: false,
    settings: structuredClone(DEFAULT_DESKTOP_LYRICS),
  };

  function resolveLyricsBounds(savedBounds) {
    const primary = screen.getPrimaryDisplay().workArea;
    if (!savedBounds || ![savedBounds.x, savedBounds.y, savedBounds.width, savedBounds.height].every(Number.isFinite)) {
      const width = Math.max(360, Math.min(860, primary.width - 80));
      const height = 184;
      return {
        width,
        height,
        x: Math.round(primary.x + (primary.width - width) / 2),
        y: Math.round(primary.y + primary.height - height - 96),
      };
    }
    const candidate = {
      x: Math.round(savedBounds.x),
      y: Math.round(savedBounds.y),
      width: Math.max(360, Math.min(3840, Math.round(savedBounds.width))),
      height: Math.max(96, Math.min(1600, Math.round(savedBounds.height))),
    };
    const area = screen.getDisplayMatching(candidate).workArea;
    const width = Math.min(candidate.width, Math.max(360, area.width));
    const height = Math.min(candidate.height, Math.max(96, area.height));
    const minX = area.x - width + 140;
    const maxX = area.x + area.width - 140;
    const minY = area.y - 24;
    const maxY = area.y + area.height - 56;
    return {
      x: Math.max(minX, Math.min(maxX, candidate.x)),
      y: Math.max(minY, Math.min(maxY, candidate.y)),
      width,
      height,
    };
  }

  function stopLyricsCursorPolling() {
    if (lyricsCursorTimer) {
      clearInterval(lyricsCursorTimer);
      lyricsCursorTimer = null;
    }
    lastOsCursor = { x: Number.NaN, y: Number.NaN };
  }

  function syncLyricsCursorPolling() {
    if (!lyricsWindow || lyricsWindow.isDestroyed() || !latestLyricsPayload.settings.locked) {
      stopLyricsCursorPolling();
      return;
    }
    if (lyricsCursorTimer) return;
    lyricsCursorTimer = setInterval(() => {
      if (!lyricsWindow || lyricsWindow.isDestroyed() || !latestLyricsPayload.settings.locked) {
        stopLyricsCursorPolling();
        return;
      }
      const pt = screen.getCursorScreenPoint();
      if (pt.x === lastOsCursor.x && pt.y === lastOsCursor.y) return;
      if (Number.isNaN(lastOsCursor.x)) {
        lastOsCursor = pt;
        return;
      }
      lastOsCursor = pt;
      const b = lyricsWindow.getBounds();
      lyricsWindow.webContents.send('onkyou:desktopLyricsCursor', {
        relX: pt.x - b.x,
        relY: pt.y - b.y,
        inside: pt.x >= b.x && pt.x < b.x + b.width && pt.y >= b.y && pt.y < b.y + b.height,
      });
    }, 80);
  }

  function applyLyricsLockState() {
    if (!lyricsWindow || lyricsWindow.isDestroyed()) {
      stopLyricsCursorPolling();
      return;
    }
    if (latestLyricsPayload.settings.locked) {
      lyricsDragSession = null;
      lyricsWindow.setIgnoreMouseEvents(true, { forward: true });
      syncLyricsCursorPolling();
    } else {
      lyricsWindow.setIgnoreMouseEvents(false);
      stopLyricsCursorPolling();
    }
  }

  function closeLyricsWindow(preserveEnabled = false) {
    stopLyricsCursorPolling();
    lyricsDragSession = null;
    if (!lyricsWindow || lyricsWindow.isDestroyed()) {
      lyricsWindow = null;
      return;
    }
    if (preserveEnabled) closingLyricsWithMain = true;
    try {
      lyricsWindow.close();
    } finally {
      if (preserveEnabled && (!lyricsWindow || lyricsWindow.isDestroyed())) {
        closingLyricsWithMain = false;
      }
    }
  }

  async function ensureLyricsWindow() {
    await app.whenReady();
    await guiReady;
    if (readyToQuit || !guiLock?.acquired) return null;
    if (lyricsWindow && !lyricsWindow.isDestroyed()) {
      if (!lyricsWindow.isVisible()) lyricsWindow.showInactive();
      return lyricsWindow;
    }
    if (creatingLyricsWindow) return creatingLyricsWindow;
    creatingLyricsWindow = (async () => {
      let win = null;
      try {
        const bounds = resolveLyricsBounds(latestLyricsPayload.settings.bounds);
        win = new BrowserWindow({
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          minWidth: 360,
          minHeight: 96,
          frame: false,
          transparent: true,
          backgroundColor: '#00000000',
          hasShadow: false,
          resizable: false,
          maximizable: false,
          minimizable: false,
          fullscreenable: false,
          skipTaskbar: true,
          alwaysOnTop: true,
          show: false,
          autoHideMenuBar: true,
          icon: path.join(__dirname, '..', 'dist', 'icon.ico'),
          webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            webSecurity: true,
            spellcheck: false,
            backgroundThrottling: false,
          },
        });
        lyricsWindow = win;
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        void win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
        win.webContents.on('will-navigate', (event, target) => {
          let allowed = false;
          try {
            allowed = developmentUrl
              ? new URL(target).origin === new URL(developmentUrl).origin
              : target.split('#')[0] === pageUrl;
          } catch { allowed = false; }
          if (!allowed) event.preventDefault();
        });
        win.webContents.on('will-attach-webview', event => event.preventDefault());
        win.once('ready-to-show', () => {
          if (win.isDestroyed()) return;
          win.setAlwaysOnTop(true, 'screen-saver');
          applyLyricsLockState();
          win.showInactive();
          win.webContents.send('onkyou:desktopLyricsState', {
            ...latestLyricsPayload,
            settings: structuredClone(latestLyricsPayload.settings),
          });
          win.webContents.send('onkyou:desktopLyricsSettings', structuredClone(latestLyricsPayload.settings));
        });
        win.on('closed', () => {
          const wasPreserved = closingLyricsWithMain;
          closingLyricsWithMain = false;
          stopLyricsCursorPolling();
          lyricsDragSession = null;
          if (lyricsWindow === win) lyricsWindow = null;
          if (!wasPreserved && !readyToQuit && library && latestLyricsPayload.settings.enabled) {
            void library.saveSettings({ desktopLyrics: { enabled: false } }).then(updated => {
              latestLyricsPayload.settings = updated.desktopLyrics;
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('onkyou:desktopLyricsSettings', structuredClone(updated.desktopLyrics));
              }
            }).catch(() => {});
          }
        });
        const baseTarget = developmentUrl || pageUrl;
        const targetUrl = `${baseTarget.split('#')[0]}#desktop-lyrics`;
        await win.loadURL(targetUrl);
        return win;
      } catch (error) {
        if (win && lyricsWindow === win) lyricsWindow = null;
        if (win && !win.isDestroyed()) win.destroy();
        throw error;
      } finally {
        creatingLyricsWindow = null;
      }
    })();
    return creatingLyricsWindow;
  }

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

  function getOfflinePowerStatus() {
    const settings = library.getLibrary().settings;
    return localPower.getStatus({
      enabled: Boolean(settings.remoteShutdownEnabled),
      delaySec: settings.remoteShutdownDelaySec,
    });
  }

  async function getBackgroundSyncStatus() {
    const settings = library.getLibrary().settings;
    let daemonRunning = false;
    let lastError = '';
    let lanStatus = null;
    let powerStatus = null;
    try {
      const status = await syncClient.getStatus();
      daemonRunning = Boolean(status.running);
      lastError = status.lastError || '';
      lanStatus = status.lanStatus;
      powerStatus = status.powerStatus || null;
    } catch (error) {
      if (error?.code !== 'DAEMON_OFFLINE') {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
    if (!lanStatus) lanStatus = await getOfflineLanStatus();
    if (!powerStatus) powerStatus = getOfflinePowerStatus();
    return {
      enabled: Boolean(settings.backgroundSync),
      openAtLogin: app.isPackaged && !testMode ? getOpenAtLogin() : Boolean(settings.backgroundSync),
      preferredHost: settings.lanHost || 'auto',
      daemonRunning,
      active: Boolean(lanStatus.active),
      lanStatus,
      powerStatus,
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
        for (const event of ['show', 'restore', 'focus']) {
          win.on(event, () => {
            if (event !== 'focus') updater.configureAutoCheck({ visible: true });
            const cfg = library?.getLibrary().settings;
            if (cfg?.backgroundSync && (cfg?.liveAsr?.enabled || cfg?.liveAsr?.allowLanClients)) {
              scheduleDaemonLiveAsrPoll(250);
            }
          });
        }
        for (const event of ['hide', 'minimize', 'closed']) {
          win.on(event, () => updater.configureAutoCheck({ visible: false }));
        }
        win.webContents.on('render-process-gone', () => {
          if (mainWindow === win) void audioFocus.set(false);
        });
        win.on('session-end', () => { void audioFocus.shutdown(); });
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        void win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
        win.webContents.on('will-navigate', (event, target) => {
          const allowed = developmentUrl ? new URL(target).origin === new URL(developmentUrl).origin : target.split('#')[0] === pageUrl;
          if (!allowed) event.preventDefault();
        });
        win.webContents.on('will-attach-webview', event => event.preventDefault());
        win.on('app-command', (_event, command) => {
          if (command === 'browser-backward' || command === 'browser-forward') {
            win.webContents.send('onkyou:navigate', command === 'browser-backward' ? 'back' : 'forward');
          }
        });
        win.once('ready-to-show', () => {
          if (!win.isDestroyed()) win.show();
        });
        win.on('closed', () => {
          stopDaemonLiveAsrPolling();
          if (mainWindow === win) {
            mainWindow = null;
            void audioFocus.set(false);
          }
          closeLyricsWindow(true);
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

  function isAllowedWindowUrl(frameUrl) {
    const senderUrl = new URL(frameUrl);
    if (developmentUrl ? senderUrl.origin !== new URL(developmentUrl).origin : senderUrl.href.split('#')[0] !== pageUrl) {
      throw new Error('不允许此页面访问本地文件。');
    }
  }

  function trustedSender(event) {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
      throw new Error('不允许此窗口访问音声库。');
    }
    isAllowedWindowUrl(event.senderFrame.url);
  }

  function trustedLyricsWindowSender(event) {
    if (!lyricsWindow || lyricsWindow.isDestroyed() || event.sender !== lyricsWindow.webContents || event.senderFrame !== lyricsWindow.webContents.mainFrame) {
      throw new Error('不允许此窗口控制桌面歌词。');
    }
    isAllowedWindowUrl(event.senderFrame.url);
  }

  function trustedAppSender(event) {
    const fromMain = mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents && event.senderFrame === mainWindow.webContents.mainFrame;
    const fromLyrics = lyricsWindow && !lyricsWindow.isDestroyed() && event.sender === lyricsWindow.webContents && event.senderFrame === lyricsWindow.webContents.mainFrame;
    if (!fromMain && !fromLyrics) {
      throw new Error('不允许此窗口访问桌面歌词。');
    }
    isAllowedWindowUrl(event.senderFrame.url);
  }

  let lyricsPatchQueue = Promise.resolve();
  function applyDesktopLyricsPatch(patch) {
    const run = lyricsPatchQueue.catch(() => {}).then(async () => {
      const updated = await library.saveSettings({ desktopLyrics: patch });
      latestLyricsPayload.settings = sanitizeDesktopLyrics(updated.desktopLyrics, DEFAULT_DESKTOP_LYRICS);
      const snapshot = structuredClone(latestLyricsPayload.settings);
      if (snapshot.enabled) {
        await ensureLyricsWindow();
        if (!latestLyricsPayload.settings.enabled) {
          closeLyricsWindow(false);
        } else {
          if (patch && 'bounds' in patch && snapshot.bounds && lyricsWindow && !lyricsWindow.isDestroyed() && !lyricsDragSession) {
            lyricsWindow.setBounds(resolveLyricsBounds(snapshot.bounds));
          }
          applyLyricsLockState();
        }
      } else {
        closeLyricsWindow(false);
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('onkyou:desktopLyricsSettings', snapshot);
      }
      if (lyricsWindow && !lyricsWindow.isDestroyed()) {
        lyricsWindow.webContents.send('onkyou:desktopLyricsSettings', snapshot);
      }
      return snapshot;
    });
    lyricsPatchQueue = run;
    return run;
  }

  function registerIpc(initialized) {
    const handle = (name, method) => ipcMain.handle(`onkyou:${name}`, async (event, ...args) => {
      trustedSender(event);
      await initialized;
      trustedSender(event);
      return method(...args);
    });
    const handleApp = (name, method) => ipcMain.handle(`onkyou:${name}`, async (event, ...args) => {
      trustedAppSender(event);
      await initialized;
      trustedAppSender(event);
      return method(...args);
    });
    const handleLyrics = (name, method) => ipcMain.handle(`onkyou:${name}`, async (event, ...args) => {
      trustedLyricsWindowSender(event);
      await initialized;
      trustedLyricsWindowSender(event);
      return method(...args);
    });
    let daemonNotifyTimer = null;
    let externalWatch = null;
    let externalWatchTimer = null;
    let watchReady = false;
    const scheduleDaemonNotify = () => {
      if (daemonNotifyTimer) clearTimeout(daemonNotifyTimer);
      daemonNotifyTimer = setTimeout(() => {
        daemonNotifyTimer = null;
        void syncClient.notifyLibraryChanged();
      }, 200);
    };
    const notifyDaemonAfter = fn => async (...args) => {
      const result = await fn(...args);
      markLibraryWritten();
      if (result !== null && result !== undefined) scheduleDaemonNotify();
      return result;
    };
    void initialized.then(() => {
      watchReady = true;
      markLibraryWritten();
    }).catch(() => {});
    try {
      externalWatch = fs.watch(dataDir, { persistent: false }, (_eventType, filename) => {
        if (!watchReady) return;
        if (filename && String(filename) !== 'library.json') return;
        if (externalWatchTimer) clearTimeout(externalWatchTimer);
        externalWatchTimer = setTimeout(() => {
          externalWatchTimer = null;
          const nextSig = readLibrarySig();
          if (!nextSig || nextSig === lastExternalSig) return;
          lastExternalSig = nextSig;
          const prevPlaylists = JSON.stringify(library.getLibrary().playlists);
          void library.reloadFromDisk().then(updated => {
            if (JSON.stringify(updated.playlists) !== prevPlaylists) {
              notifyExternalPlaylists();
            }
          }).catch(() => {});
        }, 300);
      });
      externalWatch.on('error', () => {});
    } catch { /* ignore watch unsupported */ }
    app.once('before-quit', () => {
      if (daemonNotifyTimer) {
        clearTimeout(daemonNotifyTimer);
        daemonNotifyTimer = null;
      }
      if (externalWatchTimer) {
        clearTimeout(externalWatchTimer);
        externalWatchTimer = null;
      }
      if (externalWatch) {
        try { externalWatch.close(); } catch { /* ignore */ }
        externalWatch = null;
      }
    });

    handle('getLibrary', () => library.getLibrary());
    handle('getAudioFocus', audioFocus.get);
    handle('setAudioFocus', audioFocus.set);
    handle('getLanHosts', () => getHosts());
    handle('getLanStatus', () => getLanStatusSafe());
    handle('startLan', async host => {
      const targetHost = host || 'auto';
      const wasEnabled = Boolean(library.getLibrary().settings.backgroundSync);
      await library.saveSettings({ lanHost: targetHost });
      await disposeLocalLiveAsr();
      try {
        const status = await syncClient.ensureRunning({ host: targetHost });
        await library.saveSettings({ backgroundSync: true, lanHost: targetHost });
        applyLoginItem(true);
        bumpDaemonLiveAsrPolling(5000);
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
        await disposeLocalLiveAsr();
        await syncClient.ensureRunning({ host: syncDesiredHost() });
        bumpDaemonLiveAsrPolling(5000);
      } else {
        // 若存在尚未执行的远程关机倒计时，关闭后台服务前先安全取消，避免页面失去取消入口。
        const current = await syncClient.getStatus().catch(() => null);
        if (current?.powerStatus?.pending) {
          await syncClient.cancelRemoteShutdown().catch(() => localPower.cancelShutdown().catch(() => {}));
        }
        stopDaemonLiveAsrPolling();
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
    handle('cancelRemoteShutdown', async () => {
      try {
        await syncClient.cancelRemoteShutdown();
      } catch (error) {
        if (error?.code === 'DAEMON_OFFLINE') {
          await localPower.cancelShutdown();
        } else {
          throw error;
        }
      }
      return getBackgroundSyncStatus();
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
    handle('removeWorks', notifyDaemonAfter(workIds => library.removeWorks(workIds)));
    handle('restoreIgnoredWorks', notifyDaemonAfter(workIds => library.restoreIgnoredWorks(workIds)));
    handle('deleteWorks', notifyDaemonAfter((workIds, options) => library.deleteWorks(workIds, options)));
    handle('createPlaylist', notifyDaemonAfter(name => library.createPlaylist(name)));
    handle('renamePlaylist', notifyDaemonAfter((id, name) => library.renamePlaylist(id, name)));
    handle('deletePlaylist', notifyDaemonAfter(id => library.deletePlaylist(id)));
    handle('addWorkToPlaylist', notifyDaemonAfter((id, workId) => library.addWorkToPlaylist(id, workId)));
    handle('removeWorkFromPlaylist', notifyDaemonAfter((id, workId) => library.removeWorkFromPlaylist(id, workId)));
    handle('getEntries', id => library.getEntries(id));
    handle('getText', (id, relative) => library.getText(id, relative));
    handle('getTrackSubtitles', (id, trackPath) => library.getTrackSubtitles(id, trackPath));
    handle('getSubtitle', (id, relative) => library.getSubtitle(id, relative));
    handle('getLiveAsrStatus', () => withLiveAsr(
      async () => attachLiveAsrHostMode(await syncClient.liveAsrStatus(), 'daemon'),
      async svc => attachLiveAsrHostMode(await svc.getStatus(), 'local'),
    ));
    handle('probeLiveAsrHardware', () => withLiveAsr(
      () => syncClient.liveAsrProbe(),
      svc => svc.probeHardware(),
      { fastPoll: true },
    ));
    handle('focusLiveAsrTrack', async req => {
      if (!req || typeof req !== 'object' || Array.isArray(req)) throw new Error('实时字幕焦点参数无效。');
      if (req.enabled === false) {
        await withLiveAsr(
          () => syncClient.liveAsrStop({ clientId: 'desktop' }),
          svc => svc.stopClient('desktop'),
        );
        return {
          sessionActive: false,
          status: 'stopped',
          seq: 0,
          durationMs: 0,
          bufferedUntilMs: 0,
          progressPct: 0,
          coveredRanges: [],
          error: '',
        };
      }
      const { workId, trackPath, audioPath } = await resolveDesktopAudioTrack(req.workId, req.trackPath);
      if (req.channelMode !== undefined && (typeof req.channelMode !== 'string' || !ALLOWED_LIVE_ASR_CHANNELS.has(req.channelMode))) {
        throw new Error('声道模式参数无效。');
      }
      if (req.displayMode !== undefined && (typeof req.displayMode !== 'string' || !ALLOWED_LIVE_ASR_DISPLAY_MODES.has(req.displayMode))) {
        throw new Error('字幕显示模式参数无效。');
      }
      const positionMs = Number.isFinite(req.positionMs) ? Math.max(0, Math.min(86_400_000, Math.round(req.positionMs))) : 0;
      const durationMs = Number.isFinite(req.durationMs) && req.durationMs > 0 ? Math.min(86_400_000, Math.round(req.durationMs)) : undefined;
      const siblingTracks = await resolveDesktopSiblingAudioTracks(workId, trackPath);
      const payload = {
        clientId: 'desktop',
        workId,
        trackPath,
        audioPath,
        positionMs,
        playing: Boolean(req.playing),
        seek: Boolean(req.seek),
        ...(req.channelMode ? { channelMode: req.channelMode } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        siblingTracks,
      };
      return withLiveAsr(
        () => syncClient.liveAsrFocus(payload),
        svc => svc.focusTrack(payload),
        { fastPoll: true },
      );
    });
    handle('getLiveAsrTrackDelta', async req => {
      if (!req || typeof req !== 'object' || Array.isArray(req)) throw new Error('实时字幕增量参数无效。');
      const { workId, trackPath, audioPath } = await resolveDesktopAudioTrack(req.workId, req.trackPath);
      if (req.channelMode !== undefined && (typeof req.channelMode !== 'string' || !ALLOWED_LIVE_ASR_CHANNELS.has(req.channelMode))) {
        throw new Error('声道模式参数无效。');
      }
      if (req.displayMode !== undefined && (typeof req.displayMode !== 'string' || !ALLOWED_LIVE_ASR_DISPLAY_MODES.has(req.displayMode))) {
        throw new Error('字幕显示模式参数无效。');
      }
      const afterSeq = Number.isInteger(req.afterSeq) && req.afterSeq >= 0 ? req.afterSeq : 0;
      const positionMs = Number.isFinite(req.positionMs) ? Math.max(0, Math.min(86_400_000, Math.round(req.positionMs))) : undefined;
      const lastTrackKey = typeof req.lastTrackKey === 'string' && req.lastTrackKey.length <= 128 ? req.lastTrackKey : undefined;
      const payload = {
        clientId: 'desktop',
        workId,
        trackPath,
        audioPath,
        afterSeq,
        ...(positionMs !== undefined ? { positionMs } : {}),
        ...(lastTrackKey ? { lastTrackKey } : {}),
        ...(req.channelMode ? { channelMode: req.channelMode } : {}),
      };
      return withLiveAsr(
        () => syncClient.liveAsrDelta(payload),
        svc => svc.getTrackDelta(payload),
      );
    });
    handle('stopLiveAsrTrack', async options => {
      const unload = Boolean(options && typeof options === 'object' && options.unload === true);
      return withLiveAsr(
        () => syncClient.liveAsrStop({ clientId: 'desktop', unload }),
        svc => svc.stopClient('desktop', { unload }),
        { fastPoll: true },
      );
    });
    handle('unloadLiveAsrModel', () => withLiveAsr(
      async () => attachLiveAsrHostMode(await syncClient.liveAsrUnload(), 'daemon'),
      async svc => attachLiveAsrHostMode(await svc.unloadModel(), 'local'),
      { fastPoll: true },
    ));
    handle('exportLiveAsrSrt', async req => {
      if (!req || typeof req !== 'object' || Array.isArray(req)) throw new Error('导出字幕参数无效。');
      const { workId, trackPath, audioPath } = await resolveDesktopAudioTrack(req.workId, req.trackPath);
      if (req.channelMode !== undefined && (typeof req.channelMode !== 'string' || !ALLOWED_LIVE_ASR_CHANNELS.has(req.channelMode))) {
        throw new Error('声道模式参数无效。');
      }
      if (req.displayMode !== undefined && (typeof req.displayMode !== 'string' || !ALLOWED_LIVE_ASR_DISPLAY_MODES.has(req.displayMode))) {
        throw new Error('字幕显示模式参数无效。');
      }
      const mode = req.mode === 'work-dir' ? 'work-dir' : 'save-dialog';
      const trackName = path.basename(trackPath, path.extname(trackPath)) || 'live-subtitles';
      const workDir = await library.pathToShow(workId);
      plainPath(workDir);
      let targetPath;
      if (mode === 'work-dir') {
        const audioDir = path.dirname(audioPath);
        if (!within(workDir, audioDir)) throw new Error('导出路径超出作品目录边界。');
        plainPath(audioDir);
        const preferredPath = path.join(audioDir, `${trackName}.srt`);
        targetPath = fs.existsSync(preferredPath) ? path.join(audioDir, `${trackName}.live.srt`) : preferredPath;
        if (!within(workDir, targetPath)) throw new Error('导出路径超出作品目录边界。');
        plainPath(targetPath);
      } else {
        const defaultPath = path.join(path.dirname(audioPath), `${trackName}.srt`);
        const chosen = await dialog.showSaveDialog(mainWindow, {
          title: '导出实时字幕 (.srt)',
          buttonLabel: '导出字幕',
          defaultPath,
          filters: [{ name: 'SRT 字幕文件', extensions: ['srt'] }],
        });
        if (chosen.canceled || !chosen.filePath) {
          return { exported: false, canceled: true };
        }
        targetPath = chosen.filePath.toLowerCase().endsWith('.srt') ? chosen.filePath : `${chosen.filePath}.srt`;
        plainPath(targetPath);
      }
      const exportPayload = {
        workId,
        trackPath,
        audioPath,
        workDir,
        trackName,
        targetPath,
        ...(req.displayMode ? { displayMode: req.displayMode } : {}),
        cacheParams: {
          ...(req.channelMode ? { channelMode: req.channelMode } : {}),
        },
      };
      const result = await withLiveAsr(
        () => syncClient.liveAsrExportSrt(exportPayload),
        svc => svc.exportSrt(exportPayload),
      );
      return {
        exported: Boolean(result?.exported ?? true),
        canceled: false,
        fileName: (typeof result?.fileName === 'string' && result.fileName)
          ? result.fileName
          : path.basename(result?.path || result?.targetPath || targetPath),
        cueCount: Number.isInteger(result?.cueCount) ? result.cueCount : 0,
      };
    });
    handle('clearLiveAsrCache', () => withLiveAsr(
      () => syncClient.liveAsrClearCache(),
      svc => svc.clearCache(),
      { fastPoll: true },
    ));
    handle('downloadLiveAsrRuntime', () => withLiveAsr(
      async () => attachLiveAsrHostMode(await syncClient.liveAsrDownloadRuntime({}), 'daemon'),
      async svc => attachLiveAsrHostMode(await svc.downloadRuntime(), 'local'),
      { fastPoll: true },
    ));
    handle('cancelLiveAsrDownload', () => withLiveAsr(
      async () => attachLiveAsrHostMode(await syncClient.liveAsrCancelDownload(), 'daemon'),
      async svc => attachLiveAsrHostMode(await svc.cancelDownload(), 'local'),
      { fastPoll: true },
    ));
    handle('importLiveAsrRuntime', async () => {
      const chosen = await dialog.showOpenDialog(mainWindow, {
        title: '选择本地便携运行时目录',
        buttonLabel: '导入运行时',
        properties: ['openDirectory'],
      });
      if (chosen.canceled || !chosen.filePaths[0]) return null;
      const dirPath = path.resolve(chosen.filePaths[0]);
      plainPath(dirPath);
      return withLiveAsr(
        async () => attachLiveAsrHostMode(await syncClient.liveAsrImportRuntime({ dirPath }), 'daemon'),
        async svc => attachLiveAsrHostMode(await svc.importRuntime(dirPath), 'local'),
        { fastPoll: true },
      );
    });
    handle('downloadLiveAsrModel', async arg => {
      const modelId = typeof arg === 'string' ? arg.trim() : (typeof arg?.modelId === 'string' ? arg.modelId.trim() : '');
      if (!modelId) throw new Error('模型标识无效。');
      const source = typeof arg?.source === 'string' && ['huggingface', 'hf-mirror'].includes(arg.source) ? arg.source : undefined;
      return withLiveAsr(
        async () => attachLiveAsrHostMode(await syncClient.liveAsrDownloadModel({ modelId, ...(source ? { source } : {}) }), 'daemon'),
        async svc => attachLiveAsrHostMode(await svc.downloadModel(modelId, source ? { source } : {}), 'local'),
        { fastPoll: true },
      );
    });
    handle('importLiveAsrModel', async modelId => {
      if (typeof modelId !== 'string' || !modelId.trim()) throw new Error('模型标识无效。');
      const id = modelId.trim();
      const chosen = await dialog.showOpenDialog(mainWindow, {
        title: '选择本地模型目录',
        buttonLabel: '导入模型',
        properties: ['openDirectory'],
      });
      if (chosen.canceled || !chosen.filePaths[0]) return null;
      const dirPath = path.resolve(chosen.filePaths[0]);
      plainPath(dirPath);
      return withLiveAsr(
        async () => attachLiveAsrHostMode(await syncClient.liveAsrImportModel({ modelId: id, dirPath }), 'daemon'),
        async svc => attachLiveAsrHostMode(await svc.importModel(id, dirPath), 'local'),
        { fastPoll: true },
      );
    });
    handle('deleteLiveAsrModel', async modelId => {
      if (typeof modelId !== 'string' || !modelId.trim()) throw new Error('模型标识无效。');
      const id = modelId.trim();
      return withLiveAsr(
        async () => attachLiveAsrHostMode(await syncClient.liveAsrDeleteModel({ modelId: id }), 'daemon'),
        async svc => attachLiveAsrHostMode(await svc.deleteModel(id), 'local'),
        { fastPoll: true },
      );
    });
    handle('downloadLiveAsrTranslateRuntime', () => withLiveAsr(
      async () => attachLiveAsrHostMode(await syncClient.liveAsrDownloadTranslateRuntime({}), 'daemon'),
      async svc => attachLiveAsrHostMode(await svc.downloadTranslateRuntime(), 'local'),
      { fastPoll: true },
    ));
    handle('importLiveAsrTranslateRuntime', async () => {
      const chosen = await dialog.showOpenDialog(mainWindow, {
        title: '选择本地翻译运行时目录',
        buttonLabel: '导入翻译运行时',
        properties: ['openDirectory'],
      });
      if (chosen.canceled || !chosen.filePaths[0]) return null;
      const dirPath = path.resolve(chosen.filePaths[0]);
      plainPath(dirPath);
      return withLiveAsr(
        async () => attachLiveAsrHostMode(await syncClient.liveAsrImportTranslateRuntime({ dirPath }), 'daemon'),
        async svc => attachLiveAsrHostMode(await svc.importTranslateRuntime(dirPath), 'local'),
        { fastPoll: true },
      );
    });
    handle('downloadLiveAsrTranslateModel', async arg => {
      const modelId = typeof arg === 'string' ? arg.trim() : (typeof arg?.modelId === 'string' ? arg.modelId.trim() : '');
      if (!modelId) throw new Error('翻译模型标识无效。');
      const source = typeof arg?.source === 'string' && ['huggingface', 'hf-mirror'].includes(arg.source) ? arg.source : undefined;
      return withLiveAsr(
        async () => attachLiveAsrHostMode(await syncClient.liveAsrDownloadTranslateModel({ modelId, ...(source ? { source } : {}) }), 'daemon'),
        async svc => attachLiveAsrHostMode(await svc.downloadTranslateModel(modelId, source ? { source } : {}), 'local'),
        { fastPoll: true },
      );
    });
    handle('importLiveAsrTranslateModel', async (modelId, options) => {
      const id = typeof modelId === 'string' ? modelId.trim() : (typeof modelId?.modelId === 'string' ? modelId.modelId.trim() : '');
      if (!id) throw new Error('翻译模型标识无效。');
      const opts = options && typeof options === 'object' ? options : (modelId && typeof modelId === 'object' ? modelId : {});
      const pickDirectory = opts.pickDirectory === true || opts.mode === 'directory';
      const chosen = await dialog.showOpenDialog(mainWindow, pickDirectory
        ? {
            title: '选择本地翻译模型目录',
            buttonLabel: '导入翻译模型',
            properties: ['openDirectory'],
          }
        : {
            title: '选择本地翻译模型文件 (.gguf)',
            buttonLabel: '导入翻译模型',
            properties: ['openFile'],
            filters: [{ name: 'GGUF 翻译模型', extensions: ['gguf'] }],
          });
      if (chosen.canceled || !chosen.filePaths[0]) return null;
      const sourcePath = path.resolve(chosen.filePaths[0]);
      plainPath(sourcePath);
      return withLiveAsr(
        async () => attachLiveAsrHostMode(await syncClient.liveAsrImportTranslateModel({ modelId: id, sourcePath }), 'daemon'),
        async svc => attachLiveAsrHostMode(await svc.importTranslateModel(id, sourcePath), 'local'),
        { fastPoll: true },
      );
    });
    handle('deleteLiveAsrTranslateModel', async modelId => {
      if (typeof modelId !== 'string' || !modelId.trim()) throw new Error('翻译模型标识无效。');
      const id = modelId.trim();
      return withLiveAsr(
        async () => attachLiveAsrHostMode(await syncClient.liveAsrDeleteTranslateModel({ modelId: id }), 'daemon'),
        async svc => attachLiveAsrHostMode(await svc.deleteTranslateModel(id), 'local'),
        { fastPoll: true },
      );
    });
    handle('unloadLiveAsrTranslateModel', () => withLiveAsr(
      async () => attachLiveAsrHostMode(await syncClient.liveAsrUnloadTranslateModel(), 'daemon'),
      async svc => attachLiveAsrHostMode(await svc.unloadTranslateModel(), 'local'),
      { fastPoll: true },
    ));
    handle('applyLiveAsrRecommendation', async options => {
      const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
      const daemonOnline = await syncClient.isRunning();
      let hardware;
      if (daemonOnline) {
        await disposeLocalLiveAsr();
        hardware = await syncClient.liveAsrProbe();
      } else {
        hardware = await getLocalLiveAsr().probeHardware();
      }
      const recommendation = hardware?.recommendation || null;
      const patch = recommendation?.recommendedPatch && typeof recommendation.recommendedPatch === 'object'
        ? { ...recommendation.recommendedPatch }
        : null;
      if (!patch) throw new Error('暂未获取到可用的硬件自动推荐配置。');
      if (typeof opts.enableTranslate === 'boolean') {
        patch.translateEnabled = opts.enableTranslate;
      }
      const updated = await library.saveSettings({ liveAsr: patch });
      let status;
      if (await syncClient.isRunning()) {
        await disposeLocalLiveAsr();
        await syncClient.notifyLibraryChanged();
        const raw = await syncClient.liveAsrNotifySettings(updated.liveAsr);
        bumpDaemonLiveAsrPolling(5000);
        status = attachLiveAsrHostMode(raw, 'daemon');
      } else {
        const raw = await getLocalLiveAsr().updateSettings(updated.liveAsr);
        status = attachLiveAsrHostMode(raw, 'local');
      }
      return {
        applied: true,
        patch,
        settings: updated.liveAsr,
        status,
        recommendation: status?.recommendation || recommendation,
      };
    });
    handle('pickLiveAsrStorageDir', async () => {
      const chosen = await dialog.showOpenDialog(mainWindow, {
        title: '选择实时字幕存储目录',
        buttonLabel: '选择此目录',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (chosen.canceled || !chosen.filePaths[0]) return null;
      const dirPath = path.resolve(chosen.filePaths[0]);
      plainPath(dirPath);
      if (authorizedLiveAsrStorageDirs.size >= 64) {
        const oldest = authorizedLiveAsrStorageDirs.values().next().value;
        if (oldest !== undefined) authorizedLiveAsrStorageDirs.delete(oldest);
      }
      authorizedLiveAsrStorageDirs.add(canonicalStorageDirKey(dirPath));
      return dirPath;
    });
    handle('openLiveAsrFolder', async (target = 'root') => {
      const kind = ALLOWED_LIVE_ASR_FOLDERS.has(target) ? target : 'root';
      const paths = await withLiveAsr(
        () => syncClient.liveAsrStoragePaths(),
        svc => svc.getStoragePaths(),
      );
      const targetDir = kind === 'root'
        ? (paths?.rootDir || paths?.storageDir || paths?.baseDir)
        : kind === 'runtime'
          ? paths?.runtimeDir
          : kind === 'models'
            ? paths?.modelsDir
            : kind === 'translate-runtime'
              ? paths?.translateRuntimeDir
              : kind === 'translate-models'
                ? paths?.translateModelsDir
                : paths?.cacheDir;
      if (typeof targetDir !== 'string' || !targetDir) throw new Error('无法定位实时字幕存储目录。');
      plainPath(targetDir);
      await fs.promises.mkdir(targetDir, { recursive: true });
      plainPath(targetDir);
      const openErr = await shell.openPath(targetDir);
      if (openErr) throw new Error(`无法打开目录：${openErr}`);
      return { opened: true };
    });
    handle('updateWork', notifyDaemonAfter((id, patch) => library.updateWork(id, patch)));
    handle('syncMetadata', notifyDaemonAfter((id, options) => library.syncMetadata(id, null, options)));
    handle('batchSyncMetadata', notifyDaemonAfter(workIds => library.batchSyncMetadata(progress => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('onkyou:batchSyncProgress', progress);
    }, workIds)));
    handle('previewOrganize', (workIds, options) => library.previewOrganize(workIds, options));
    handle('organizeWork', notifyDaemonAfter((id, options) => library.organizeWork(id, options)));
    handle('batchOrganize', notifyDaemonAfter((workIds, options) => library.batchOrganize(workIds, options, progress => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('onkyou:batchOrganizeProgress', progress);
    })));
    handle('getDuplicates', () => library.getDuplicates());
    handle('previewDuplicateResolution', (keepId, sourceId) => library.previewDuplicateResolution(keepId, sourceId));
    handle('resolveDuplicate', notifyDaemonAfter(payload => library.resolveDuplicate(payload)));
    handle('pickMoveRoot', async () => {
      const chosen = await dialog.showOpenDialog(mainWindow, { title: '选择整理目标根目录', buttonLabel: '选择此目录', properties: ['openDirectory'] });
      return chosen.canceled || !chosen.filePaths[0] ? null : chosen.filePaths[0];
    });
    handle('clearMetadataCache', () => library.clearMetadataCache());
    handle('clearFingerprintCache', () => library.clearFingerprintCache());
    handle('openVideo', async (id, relative) => {
      await library.registeredPath(id, relative, ['video']);
      const entry = (await library.getEntries(id)).find(item => item.path === relative && item.type === 'video');
      if (!entry) throw new Error('视频文件已移动，请重新扫描音声库。');
      const theme = library.getLibrary().settings.theme;
      const chrome = {
        'dark-pink': ['#2b202ab8', '#f6ecf0'], 'dark-blue': ['#202939b8', '#edf1f7'], 'dark-green': ['#10201ab8', '#ecf0e8'],
        'light-pink': ['#f4eaf0db', '#3c2b36'], 'light-blue': ['#eaf0f6db', '#293747'], 'light-ivory': ['#f0ede3db', '#353a32'],
      }[theme] || ['#2b202ab8', '#f6ecf0'];
      const { workArea } = screen.getDisplayMatching(mainWindow.getBounds());
      const playerWindow = new BrowserWindow({
        ...videoWindowBounds(workArea),
        minWidth: Math.min(320, workArea.width),
        minHeight: Math.min(240, workArea.height),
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
        await playerWindow.loadFile(videoPage, { query: { media: mediaUrl(id, relative), title: entry.name, theme } });
        const ratio = await playerWindow.webContents.executeJavaScript('initialVideoAspect()');
        playerWindow.setContentBounds(videoWindowBounds(workArea, ratio));
        playerWindow.show();
      } catch (error) {
        if (!playerWindow.isDestroyed()) playerWindow.close();
        throw error;
      }
    });
    handle('pickCover', notifyDaemonAfter(async id => {
      library.work(id);
      const chosen = await dialog.showOpenDialog(mainWindow, { title: '选择作品封面', buttonLabel: '使用此封面', properties: ['openFile'], filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'jfif', 'png', 'webp', 'gif', 'bmp', 'avif'] }] });
      return chosen.canceled || !chosen.filePaths[0] ? null : library.setCover(id, chosen.filePaths[0]);
    }));
    handle('saveSettings', async patch => {
      if (patch && typeof patch === 'object' && !Array.isArray(patch) && patch.liveAsr && typeof patch.liveAsr === 'object' && !Array.isArray(patch.liveAsr) && 'customStorageDir' in patch.liveAsr) {
        const rawDir = patch.liveAsr.customStorageDir;
        if (typeof rawDir !== 'string') throw new Error('实时字幕存储目录无效。');
        const trimmedDir = rawDir.trim();
        if (trimmedDir) {
          if (!path.isAbsolute(trimmedDir) || trimmedDir.length > 512 || /[\x00-\x1f\x7f]/.test(trimmedDir)) {
            throw new Error('实时字幕存储目录必须是有效的绝对路径。');
          }
          const resolvedDir = path.resolve(trimmedDir);
          plainPath(resolvedDir);
          const requestedKey = canonicalStorageDirKey(resolvedDir);
          const currentSaved = library.getLibrary().settings?.liveAsr?.customStorageDir || '';
          const savedKey = currentSaved ? canonicalStorageDirKey(currentSaved) : '';
          if (requestedKey !== savedKey && !authorizedLiveAsrStorageDirs.has(requestedKey)) {
            throw new Error('实时字幕存储目录必须通过系统目录选择框授权。');
          }
        }
      }
      const updated = await library.saveSettings(patch);
      if (patch && 'autoCheckUpdates' in patch) {
        updater.configureAutoCheck({ enabled: !testMode && updated.autoCheckUpdates });
      }
      if (patch && ('lanHost' in patch || 'remoteShutdownEnabled' in patch || 'remoteShutdownDelaySec' in patch || 'liveAsr' in patch)) {
        await syncClient.notifyLibraryChanged();
      }
      if (patch && 'liveAsr' in patch) {
        if (await syncClient.isRunning()) {
          await disposeLocalLiveAsr();
          await syncClient.liveAsrNotifySettings(updated.liveAsr).catch(() => {});
          bumpDaemonLiveAsrPolling(5000);
        } else if (localLiveAsr) {
          await Promise.resolve(localLiveAsr.updateSettings(updated.liveAsr)).catch(() => {});
        }
      }
      if (patch && 'theme' in patch) {
        latestLyricsPayload.theme = updated.theme;
        if (lyricsWindow && !lyricsWindow.isDestroyed()) {
          lyricsWindow.webContents.send('onkyou:desktopLyricsState', {
            ...latestLyricsPayload,
            settings: structuredClone(latestLyricsPayload.settings),
          });
        }
      }
      return updated;
    });
    handleApp('getDesktopLyricsState', () => ({
      ...latestLyricsPayload,
      settings: structuredClone(latestLyricsPayload.settings),
    }));
    handleApp('updateDesktopLyricsSettings', patch => applyDesktopLyricsPatch(patch));
    handleLyrics('desktopLyricsDragEnd', async () => {
      lyricsDragSession = null;
      if (!lyricsWindow || lyricsWindow.isDestroyed()) return structuredClone(latestLyricsPayload.settings);
      const bounds = lyricsWindow.getBounds();
      return applyDesktopLyricsPatch({ bounds });
    });
    ipcMain.on('onkyou:desktopLyricsSync', (event, snapshot) => {
      try { trustedSender(event); } catch { return; }
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return;
      if ('workId' in snapshot) latestLyricsPayload.workId = typeof snapshot.workId === 'string' ? snapshot.workId : null;
      if (typeof snapshot.workTitle === 'string') latestLyricsPayload.workTitle = snapshot.workTitle;
      if (typeof snapshot.circle === 'string') latestLyricsPayload.circle = snapshot.circle;
      if ('trackPath' in snapshot) latestLyricsPayload.trackPath = typeof snapshot.trackPath === 'string' ? snapshot.trackPath : null;
      if (typeof snapshot.trackTitle === 'string') latestLyricsPayload.trackTitle = snapshot.trackTitle;
      if (typeof snapshot.playing === 'boolean') latestLyricsPayload.playing = snapshot.playing;
      if (Number.isFinite(snapshot.positionMs)) latestLyricsPayload.positionMs = Math.max(0, snapshot.positionMs);
      if (Number.isFinite(snapshot.durationMs)) latestLyricsPayload.durationMs = Math.max(0, snapshot.durationMs);
      if (Number.isFinite(snapshot.playbackRate)) latestLyricsPayload.playbackRate = snapshot.playbackRate;
      if (Number.isFinite(snapshot.syncTimestamp)) latestLyricsPayload.syncTimestamp = snapshot.syncTimestamp;
      if (typeof snapshot.theme === 'string') latestLyricsPayload.theme = snapshot.theme;
      if (Array.isArray(snapshot.subtitles)) latestLyricsPayload.subtitles = snapshot.subtitles;
      if ('selectedSubtitlePath' in snapshot) {
        latestLyricsPayload.selectedSubtitlePath = typeof snapshot.selectedSubtitlePath === 'string' ? snapshot.selectedSubtitlePath : null;
      }
      if ('content' in snapshot) latestLyricsPayload.content = snapshot.content && typeof snapshot.content === 'object' ? snapshot.content : null;
      if (typeof snapshot.loading === 'boolean') latestLyricsPayload.loading = snapshot.loading;
      if (lyricsWindow && !lyricsWindow.isDestroyed()) {
        lyricsWindow.webContents.send('onkyou:desktopLyricsState', {
          ...latestLyricsPayload,
          settings: structuredClone(latestLyricsPayload.settings),
        });
      }
    });
    ipcMain.on('onkyou:desktopLyricsCommand', (event, command) => {
      try { trustedAppSender(event); } catch { return; }
      if (!command || typeof command !== 'object' || !ALLOWED_LYRICS_COMMANDS.has(command.type)) return;
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (command.type === 'seek') {
        if (!Number.isFinite(command.seconds) || command.seconds < 0) return;
        mainWindow.webContents.send('onkyou:desktopLyricsCommand', { type: 'seek', seconds: command.seconds });
        return;
      }
      if (command.type === 'select-subtitle') {
        if (typeof command.path !== 'string' || !command.path) return;
        mainWindow.webContents.send('onkyou:desktopLyricsCommand', { type: 'select-subtitle', path: command.path });
        return;
      }
      mainWindow.webContents.send('onkyou:desktopLyricsCommand', { type: command.type });
    });
    ipcMain.on('onkyou:setDesktopLyricsPassthrough', (event, passthrough) => {
      try { trustedLyricsWindowSender(event); } catch { return; }
      if (typeof passthrough !== 'boolean' || !lyricsWindow || lyricsWindow.isDestroyed()) return;
      if (!latestLyricsPayload.settings.locked) {
        lyricsWindow.setIgnoreMouseEvents(false);
        return;
      }
      lyricsWindow.setIgnoreMouseEvents(passthrough, passthrough ? { forward: true } : undefined);
    });
    ipcMain.on('onkyou:desktopLyricsDragStart', (event, mode) => {
      try { trustedLyricsWindowSender(event); } catch { return; }
      if (!lyricsWindow || lyricsWindow.isDestroyed() || latestLyricsPayload.settings.locked || !DRAG_MODES.has(mode)) return;
      lyricsDragSession = {
        mode,
        startCursor: screen.getCursorScreenPoint(),
        startBounds: lyricsWindow.getBounds(),
      };
    });
    ipcMain.on('onkyou:desktopLyricsDragMove', (event, fallbackDelta) => {
      try { trustedLyricsWindowSender(event); } catch { return; }
      if (!lyricsWindow || lyricsWindow.isDestroyed() || !lyricsDragSession || latestLyricsPayload.settings.locked) return;
      const cur = screen.getCursorScreenPoint();
      let dx = cur.x - lyricsDragSession.startCursor.x;
      let dy = cur.y - lyricsDragSession.startCursor.y;
      if (dx === 0 && dy === 0 && fallbackDelta && typeof fallbackDelta === 'object' && Number.isFinite(fallbackDelta.dx) && Number.isFinite(fallbackDelta.dy)) {
        dx = Math.max(-32768, Math.min(32768, Math.round(fallbackDelta.dx)));
        dy = Math.max(-32768, Math.min(32768, Math.round(fallbackDelta.dy)));
      }
      const { mode, startBounds } = lyricsDragSession;
      let x = startBounds.x;
      let y = startBounds.y;
      let width = startBounds.width;
      let height = startBounds.height;
      const minW = 360;
      const maxW = 3840;
      const minH = 96;
      const maxH = 1600;
      const right = startBounds.x + startBounds.width;
      const bottom = startBounds.y + startBounds.height;
      if (mode === 'move') {
        x = startBounds.x + dx;
        y = startBounds.y + dy;
      } else {
        if (mode.includes('e')) {
          width = Math.max(minW, Math.min(maxW, startBounds.width + dx));
        }
        if (mode.includes('s')) {
          height = Math.max(minH, Math.min(maxH, startBounds.height + dy));
        }
        if (mode.includes('w')) {
          width = Math.max(minW, Math.min(maxW, startBounds.width - dx));
          x = right - width;
        }
        if (mode.includes('n')) {
          height = Math.max(minH, Math.min(maxH, startBounds.height - dy));
          y = bottom - height;
        }
      }
      const area = screen.getDisplayMatching({ x, y, width, height }).workArea;
      const clampedX = Math.max(area.x - width + 120, Math.min(area.x + area.width - 120, Math.round(x)));
      const clampedY = Math.max(area.y - 24, Math.min(area.y + area.height - 56, Math.round(y)));
      lyricsWindow.setBounds({ x: clampedX, y: clampedY, width: Math.round(width), height: Math.round(height) });
    });
    handle('showInFolder', async (id, relative) => { const target = await library.pathToShow(id, relative); shell.showItemInFolder(target); });
    handle('showIgnoredInFolder', async id => { const target = await library.ignoredPathToShow(id); shell.showItemInFolder(target); });
    handle('openDLsite', async id => { await shell.openExternal(dlsiteUrl(id)); });
    handle('openCreatorProfile', async () => { await shell.openExternal(CREATOR_URL); });
    handle('getUpdateState', () => updater.getState());
    handle('checkForUpdates', options => updater.checkForUpdates(options));
    handle('startUpdate', () => updater.startUpdate());
    handle('cancelUpdate', () => updater.cancelUpdate());
    handle('openUpdateRelease', async () => {
      const releaseUrl = updater.getState().update?.releaseUrl;
      if (!releaseUrl) throw new Error('暂无可用的发布页地址。');
      await shell.openExternal(trustedReleasePageUrl(releaseUrl));
    });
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
    // A second launch during the handoff must not remove the live installation files.
    if (activeUpdateWorker(dataDir)) {
      readyToQuit = true;
      markGuiReady();
      app.exit(0);
      return;
    }
    const updateFailed = ['failed', 'running'].some(name => fs.existsSync(path.join(dataDir, 'updates', name)));
    await cleanupStaleUpdates(dataDir);
    void audioFocus.recover();

    electronFetch = createElectronFetch(net);
    updater = createUpdater({
      dataDir,
      currentVersion: APP_VERSION,
      packaged: app.isPackaged,
      installed,
      execPath: process.execPath,
      fetch: electronFetch,
      stopBackgroundSync: () => syncClient.stop(),
      quitApp: () => app.quit(),
      onStateChange: state => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('onkyou:updateState', state);
        }
      },
      logError: message => console.error(message),
    });

    library = new LibraryStore(dataDir, {
      fetch: electronFetch,
      logError: message => console.error(message),
      trashItem: target => shell.trashItem(target),
      onStateWritten: markLibraryWritten,
      onExternalPlaylists: notifyExternalPlaylists,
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
    // 所有窗口共用默认会话。只允许本机播放器主框架响应用户手势进入全屏。
    const allowPermission = (contents, permission, details) =>
      permission === 'fullscreen' && details.isMainFrame && Boolean(contents) &&
      videoWindows.has(BrowserWindow.fromWebContents(contents)) && contents.getURL().split('?')[0] === videoPageUrl;
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(allowPermission(contents, permission, details));
    });
    session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
      allowPermission(contents, permission, details));
    protocol.handle('onkyou-media', async request => {
      try { await initialized; return library.mediaResponse(request); }
      catch { return new Response('音声库初始化失败。', { status: 503 }); }
    });
    registerIpc(initialized);
    markGuiReady();
    await Promise.all([ensureMainWindow(), initialized]);
    if (updateFailed) {
      void dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: '音境更新',
        message: '上次更新未完成',
        detail: `当前版本为 ${APP_VERSION}。可在「偏好设置」中重试，或从发布页下载后覆盖安装。\n更新日志：${path.join(dataDir, 'logs', 'update.log')}`,
        buttons: ['知道了', '查看发布页'],
      }).then(({ response }) => {
        if (response === 1) return shell.openExternal('https://github.com/met-tk/OnKyou/releases');
      }).catch(console.error);
    }
    const initialSettings = library.getLibrary().settings;
    latestLyricsPayload.theme = initialSettings.theme;
    latestLyricsPayload.settings = sanitizeDesktopLyrics(initialSettings.desktopLyrics, DEFAULT_DESKTOP_LYRICS);
    if (!startHidden && latestLyricsPayload.settings.enabled) {
      void ensureLyricsWindow().catch(console.error);
    }
    if (!testMode) {
      try {
        globalShortcut.register('CommandOrControl+Shift+D', () => {
          void applyDesktopLyricsPatch({ enabled: !latestLyricsPayload.settings.enabled }).catch(console.error);
        });
        globalShortcut.register('CommandOrControl+Shift+L', () => {
          if (!latestLyricsPayload.settings.enabled) return;
          void applyDesktopLyricsPatch({ locked: !latestLyricsPayload.settings.locked }).catch(console.error);
        });
      } catch { /* 忽略热键冲突 */ }
    }

    if (library.getLibrary().settings.backgroundSync) {
      applyLoginItem(true);
      await disposeLocalLiveAsr();
      void syncClient.ensureRunning({ host: syncDesiredHost() }).then(() => {
        bumpDaemonLiveAsrPolling(5000);
      }).catch(console.error);
    }
    updater.configureAutoCheck({ enabled: !testMode && initialSettings.autoCheckUpdates !== false, defer: updateFailed });
  }).catch(error => {
    readyToQuit = true;
    markGuiReady();
    console.error(error);
    if (!testMode) dialog.showErrorBox('音境启动失败', `无法打开音声库：${error.message}\n请确认应用所在文件夹可写。`);
    app.exit(1);
  });

  app.on('before-quit', event => {
    updater?.dispose();
    stopDaemonLiveAsrPolling();
    closeLyricsWindow(true);
    if (readyToQuit) return;
    if (!library && !guiLock && !localLiveAsr) return;
    event.preventDefault();
    readyToQuit = true;
    // 退出桌面端绝不关闭后台同步守护进程；仅在偏好设置关闭后才停止同步服务。
    Promise.allSettled([library?.writeQueue, library?.cacheWriteQueue, library?.fpCacheWriteQueue, library?.logWriteQueue, disposeLocalLiveAsr(), audioFocus.shutdown()])
      .then(() => guiLock?.close()).catch(console.error).finally(() => app.quit());
  });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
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
