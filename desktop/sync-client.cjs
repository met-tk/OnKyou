'use strict';

const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');
const { plainPath } = require('./storage.cjs');

function quoteWinArg(arg) {
  const str = String(arg);
  if (!str.length || /[\s"]/.test(str)) {
    return `"${str.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
  }
  return str;
}

const WIN_SPAWN_SCRIPT = Buffer.from(
  "$ErrorActionPreference = 'Stop'\nStart-Process -FilePath $env:ONKYOU_DAEMON_EXE -ArgumentList $env:ONKYOU_DAEMON_ARG_LINE -WindowStyle Hidden",
  'utf16le'
).toString('base64');

function spawnDetachedWindows(execPath, args, childEnv) {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const systemPs = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const powershell = fs.existsSync(systemPs) ? systemPs : 'powershell.exe';
  const env = {
    ...childEnv,
    ONKYOU_DAEMON_EXE: execPath,
    ONKYOU_DAEMON_ARG_LINE: args.map(quoteWinArg).join(' '),
  };
  return new Promise((resolve, reject) => {
    const launcher = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', WIN_SPAWN_SCRIPT], {
      env,
      stdio: 'ignore',
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      try { launcher.kill(); } catch { /* ignore */ }
      reject(new Error('拉起后台同步服务超时。'));
    }, 15000);
    launcher.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    launcher.once('exit', code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`后台同步服务启动器异常退出 (${code})。`));
    });
  });
}

const DEFAULT_LAN_STATUS = {
  active: false,
  host: null,
  mode: 'auto',
  port: null,
  fingerprint: null,
  deviceCount: 0,
  waitingForNetwork: false,
};

function pipePathForDataDir(dataDir) {
  const normalized = path.resolve(dataDir);
  const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  const hash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 24);
  if (process.platform === 'win32') return `\\\\.\\pipe\\onkyou-sync-${hash}`;
  return path.join(normalized, 'lan', 'sync.sock');
}

function daemonMetaPath(dataDir) {
  return path.join(path.resolve(dataDir), 'lan', 'daemon.json');
}

function offlineError(message = '后台同步服务未运行。') {
  const error = new Error(message);
  error.code = 'DAEMON_OFFLINE';
  return error;
}

class SyncDaemonClient {
  constructor({ dataDir, execPath = process.execPath, daemonScript = path.join(__dirname, 'sync-daemon.cjs'), port, discoveryPort } = {}) {
    if (!dataDir) throw new Error('同步客户端缺少数据目录。');
    this.dataDir = path.resolve(dataDir);
    this.execPath = execPath;
    this.daemonScript = daemonScript;
    this.port = Number.isInteger(port) ? port : undefined;
    this.discoveryPort = Number.isInteger(discoveryPort) ? discoveryPort : undefined;
    this.lifecycleQueue = Promise.resolve();
    this.stopGeneration = 0;
    this.lastSpawnedAt = 0;
  }

  async readMeta() {
    const metaFile = daemonMetaPath(this.dataDir);
    try {
      plainPath(this.dataDir);
      plainPath(metaFile);
    } catch {
      return null;
    }
    try {
      const raw = await fsp.readFile(metaFile, 'utf8');
      const meta = JSON.parse(raw);
      if (!meta || typeof meta !== 'object') return null;
      if (!Number.isInteger(meta.pid) || meta.pid <= 0) return null;
      if (meta.pipe !== pipePathForDataDir(this.dataDir)) return null;
      if (typeof meta.token !== 'string' || !/^[0-9a-f]{64}$/.test(meta.token)) return null;
      return meta;
    } catch {
      return null;
    }
  }

  async request(method, params = {}, timeoutMs = 8000) {
    const meta = await this.readMeta();
    if (!meta) throw offlineError();
    return this._send(meta, method, params, timeoutMs);
  }

  _send(meta, method, params, timeoutMs) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const chunks = [];
      let totalSize = 0;
      const socket = net.createConnection(meta.pipe);
      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        socket.destroy();
        if (err) reject(err);
        else resolve(value);
      };
      const timer = timeoutMs > 0
        ? setTimeout(() => finish(new Error('与后台同步服务通信超时。')), timeoutMs)
        : null;
      socket.once('connect', () => {
        const payload = JSON.stringify({ token: meta.token, method, params }) + '\n';
        socket.write(payload);
      });
      socket.on('data', chunk => {
        totalSize += chunk.length;
        if (totalSize > 8 * 1024 * 1024) {
          finish(new Error('后台同步服务响应过大。'));
          return;
        }
        chunks.push(chunk);
        const text = Buffer.concat(chunks).toString('utf8');
        const newline = text.indexOf('\n');
        if (newline === -1) return;
        const line = text.slice(0, newline).trim();
        try {
          const response = JSON.parse(line);
          if (response && response.ok === true) finish(null, response.data);
          else finish(new Error(response?.error || '后台同步服务请求失败。'));
        } catch {
          finish(new Error('后台同步服务响应格式无效。'));
        }
      });
      socket.once('error', error => {
        if (error && ['ENOENT', 'ECONNREFUSED', 'EPIPE', 'ECONNRESET'].includes(error.code)) {
          finish(offlineError());
        } else {
          finish(error);
        }
      });
      socket.once('close', () => finish(offlineError()));
    });
  }

  async isRunning() {
    try {
      await this.request('ping', {}, 1500);
      return true;
    } catch {
      return false;
    }
  }

  _enqueueLifecycle(task) {
    const job = this.lifecycleQueue.catch(() => {}).then(task);
    this.lifecycleQueue = job;
    return job;
  }

  async _reuseCurrentDaemon(cancelled) {
    const meta = await this.readMeta();
    if (!meta) return false;
    const ping = await this._send(meta, 'ping', {}, 1500).catch(() => null);
    if (!ping) return false;
    if (cancelled() || (ping.videoProfiles === true && ping.liveAsr === true && ping.liveAsrTranslate === true)) return true;
    // Older portable builds can outlive the UI. Only replace the exact legacy
    // daemon authenticated by this data directory, never a process by PID.
    if (ping.pid !== meta.pid || !meta.startedAt || ping.startedAt !== meta.startedAt) return true;
    const status = await this._send(meta, 'getStatus', {}, 5000);
    if (!status.running || status.pid !== meta.pid || status.powerStatus?.pending || cancelled()) return true;
    const stopping = await this._send(meta, 'stop', {}, 4000);
    if (!stopping?.stopping) throw new Error('旧版后台同步服务无法正常退出。');
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const current = await this.readMeta();
      if (!current) return false;
      if (current.token !== meta.token) return this.isRunning();
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('旧版后台同步服务退出超时，请稍后重试。');
  }

  ensureRunning({ host } = {}) {
    const targetStopGen = this.stopGeneration;
    return this._enqueueLifecycle(async () => {
      const cancelled = () => targetStopGen !== this.stopGeneration;
      if (cancelled()) {
        return { running: false, lanStatus: { ...DEFAULT_LAN_STATUS }, lastError: '' };
      }
      if (await this._reuseCurrentDaemon(cancelled)) {
        if (cancelled()) return { running: false, lanStatus: { ...DEFAULT_LAN_STATUS }, lastError: '' };
        if (host !== undefined) return this.request('start', { host }, 10000);
        return this.request('getStatus', {}, 5000);
      }
      if (cancelled()) {
        return { running: false, lanStatus: { ...DEFAULT_LAN_STATUS }, lastError: '' };
      }
      plainPath(this.dataDir);
      const args = [this.daemonScript, `--data-dir=${this.dataDir}`];
      if (this.port !== undefined) args.push(`--port=${this.port}`);
      if (this.discoveryPort !== undefined) args.push(`--discovery-port=${this.discoveryPort}`);
      const childEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
      delete childEnv.ONKYOU_DEV_URL;
      let spawnError = null;
      this.lastSpawnedAt = Date.now();
      if (process.platform === 'win32') {
        await spawnDetachedWindows(this.execPath, args, childEnv);
      } else {
        const child = spawn(this.execPath, args, {
          env: childEnv,
          detached: true,
          windowsHide: true,
          stdio: 'ignore',
        });
        child.once('error', error => { spawnError = error; });
        child.unref();
      }
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        if (cancelled()) {
          return { running: false, lanStatus: { ...DEFAULT_LAN_STATUS }, lastError: '' };
        }
        if (spawnError) throw spawnError;
        if (await this.isRunning()) {
          if (cancelled()) return { running: false, lanStatus: { ...DEFAULT_LAN_STATUS }, lastError: '' };
          if (host !== undefined) return this.request('start', { host }, 10000);
          return this.request('getStatus', {}, 5000);
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error('后台同步服务启动超时，请检查端口或安全软件设置。');
    });
  }

  stop() {
    this.stopGeneration += 1;
    return this._enqueueLifecycle(async () => {
      let meta = await this.readMeta();
      // 若刚刚发起了外部拉起，短暂等待守护进程写完控制元数据，避免漏停。
      if (!meta && Date.now() - this.lastSpawnedAt < 2500) {
        const waitUntil = this.lastSpawnedAt + 2500;
        while (!meta && Date.now() < waitUntil) {
          await new Promise(resolve => setTimeout(resolve, 100));
          meta = await this.readMeta();
        }
      }
      if (meta) {
        await this.request('stop', {}, 4000).catch(error => {
          if (error?.code !== 'DAEMON_OFFLINE') throw error;
        });
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline) {
          if (!(await this.isRunning())) break;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (!(await this.isRunning())) {
          const current = await this.readMeta();
          if (current && current.token === meta.token) {
            await fsp.rm(daemonMetaPath(this.dataDir), { force: true }).catch(() => {});
          }
        }
      }
      return {
        running: false,
        lanStatus: { ...DEFAULT_LAN_STATUS },
        lastError: '',
      };
    });
  }

  notifyLibraryChanged() {
    return this.request('reload', {}, 5000).catch(() => {});
  }

  getStatus() {
    return this.request('getStatus', {}, 5000);
  }

  createPairing() {
    return this.request('createPairing', {}, 5000);
  }

  listDevices() {
    return this.request('listDevices', {}, 5000);
  }

  revokeDevice(id) {
    return this.request('revokeDevice', { id }, 5000);
  }

  cancelRemoteShutdown() {
    return this.request('cancelShutdown', {}, 5000);
  }

  setHost(host) {
    return this.request('start', { host }, 10000);
  }

  liveAsrStatus() {
    return this.request('liveAsrStatus', {}, 15000);
  }

  liveAsrProbe() {
    return this.request('liveAsrProbe', {}, 15000);
  }

  liveAsrFocus(params = {}) {
    return this.request('liveAsrFocus', params, 30000);
  }

  liveAsrDelta(params = {}) {
    return this.request('liveAsrDelta', params, 10000);
  }

  liveAsrStop(params = {}) {
    return this.request('liveAsrStop', params, 10000);
  }

  liveAsrUnload() {
    return this.request('liveAsrUnload', {}, 15000);
  }

  liveAsrExportSrt(params = {}) {
    return this.request('liveAsrExportSrt', params, 30000);
  }

  liveAsrClearCache() {
    return this.request('liveAsrClearCache', {}, 20000);
  }

  liveAsrDownloadRuntime(params = {}) {
    return this.request('liveAsrDownloadRuntime', params, 0);
  }

  liveAsrCancelDownload() {
    return this.request('liveAsrCancelDownload', {}, 10000);
  }

  liveAsrImportRuntime(params = {}) {
    return this.request('liveAsrImportRuntime', params, 0);
  }

  liveAsrDownloadModel(params = {}) {
    return this.request('liveAsrDownloadModel', params, 0);
  }

  liveAsrImportModel(params = {}) {
    return this.request('liveAsrImportModel', params, 0);
  }

  liveAsrDeleteModel(params = {}) {
    return this.request('liveAsrDeleteModel', params, 30000);
  }

  liveAsrDownloadTranslateRuntime(params = {}) {
    return this.request('liveAsrDownloadTranslateRuntime', params, 0);
  }

  liveAsrImportTranslateRuntime(params = {}) {
    return this.request('liveAsrImportTranslateRuntime', params, 0);
  }

  liveAsrDownloadTranslateModel(params = {}) {
    return this.request('liveAsrDownloadTranslateModel', params, 0);
  }

  liveAsrImportTranslateModel(params = {}) {
    return this.request('liveAsrImportTranslateModel', params, 0);
  }

  liveAsrDeleteTranslateModel(params = {}) {
    return this.request('liveAsrDeleteTranslateModel', params, 30000);
  }

  liveAsrUnloadTranslateModel() {
    return this.request('liveAsrUnloadTranslateModel', {}, 15000);
  }

  liveAsrApplyRecommendation(params = {}) {
    return this.request('liveAsrApplyRecommendation', params, 20000);
  }

  liveAsrNotifySettings(settings) {
    return this.request('liveAsrNotifySettings', { settings }, 10000);
  }

  liveAsrStoragePaths() {
    return this.request('liveAsrStoragePaths', {}, 5000);
  }
}

module.exports = { SyncDaemonClient, pipePathForDataDir, daemonMetaPath, DEFAULT_LAN_STATUS };
