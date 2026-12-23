'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');
const { LibraryStore, atomicReplaceFile } = require('./library.cjs');
const { LanServer } = require('./lan-server.cjs');
const { plainPath, APP_ID } = require('./storage.cjs');
const { pipePathForDataDir, daemonMetaPath } = require('./sync-client.cjs');

delete process.env.ONKYOU_DAEMON_EXE;
delete process.env.ONKYOU_DAEMON_ARG_LINE;

function parseArgs(argv) {
  let dataDir = '';
  let port;
  let discoveryPort;
  for (const arg of argv) {
    if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    } else if (arg.startsWith('--port=')) {
      const value = Number(arg.slice('--port='.length));
      if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error('端口参数无效。');
      port = value;
    } else if (arg.startsWith('--discovery-port=')) {
      const value = Number(arg.slice('--discovery-port='.length));
      if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error('发现端口参数无效。');
      discoveryPort = value;
    }
  }
  if (!dataDir || !path.isAbsolute(dataDir)) throw new Error('缺少有效的数据目录参数。');
  return { dataDir: path.resolve(dataDir), port, discoveryPort };
}

async function writeDaemonMeta(file, value) {
  const dir = path.dirname(file);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  plainPath(file);
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fsp.writeFile(temp, JSON.stringify(value), { mode: 0o600 });
    await atomicReplaceFile(temp, file);
  } finally {
    await fsp.rm(temp, { force: true }).catch(() => {});
  }
}

function verifyToken(provided, expectedHex) {
  if (typeof provided !== 'string' || !/^[0-9a-f]{64}$/.test(provided)) return false;
  return crypto.timingSafeEqual(Buffer.from(provided, 'hex'), Buffer.from(expectedHex, 'hex'));
}

async function main() {
  const { dataDir, port, discoveryPort } = parseArgs(process.argv.slice(2));
  plainPath(dataDir);
  const ownershipFile = path.join(dataDir, '.onkyou-owned');
  plainPath(ownershipFile);
  if (!fs.existsSync(ownershipFile) || fs.readFileSync(ownershipFile, 'utf8').trim() !== APP_ID) {
    throw new Error('数据目录未通过音境归属校验。');
  }

  const pipePath = pipePathForDataDir(dataDir);
  const metaFile = daemonMetaPath(dataDir);
  const token = crypto.randomBytes(32).toString('hex');
  const startedAt = new Date().toISOString();

  let lastFileSignature = '';
  const readFileSignatureSync = () => {
    try {
      const stat = fs.statSync(path.join(dataDir, 'library.json'));
      return `${stat.mtimeMs}:${stat.size}:${stat.ino || 0}`;
    } catch {
      return '';
    }
  };
  const library = new LibraryStore(dataDir, {
    readOnly: true,
    onStateWritten: () => { lastFileSignature = readFileSignatureSync(); },
  });
  const lanServer = new LanServer(library, dataDir);
  let preferredHost = 'auto';
  let lastError = '';
  let retryTimer = null;
  let watchDebounce = null;
  let pollTimer = null;
  let watcher = null;
  let shuttingDown = false;
  const controlSockets = new Set();

  const syncDesiredHost = () => {
    const preferred = library.getLibrary().settings.lanHost || 'auto';
    if (preferred === 'auto' || preferred === '127.0.0.1') return preferred;
    return lanServer.getHosts().some(item => item.address === preferred) ? preferred : 'auto';
  };

  const clearRetry = () => {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const startOptionsFor = host => {
    const options = { host };
    if (port !== undefined) options.port = port;
    if (discoveryPort !== undefined) options.discoveryPort = discoveryPort;
    return options;
  };

  const startLanNow = async host => {
    clearRetry();
    try {
      const status = await lanServer.start(startOptionsFor(host));
      lastError = '';
      return status;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  };

  const startLanWithRetry = async host => {
    if (shuttingDown) return lanServer.getStatus();
    try {
      return await startLanNow(host);
    } catch {
      if (!shuttingDown) {
        clearRetry();
        retryTimer = setTimeout(() => { void startLanWithRetry(preferredHost); }, 15_000);
      }
      return lanServer.getStatus();
    }
  };

  const readFileSignature = async () => {
    try {
      const stat = await fsp.stat(library.stateFile);
      return `${stat.mtimeMs}:${stat.size}:${stat.ino || 0}`;
    } catch {
      return '';
    }
  };

  const checkLibraryChanged = async () => {
    if (shuttingDown) return;
    const signature = await readFileSignature();
    if (signature && signature !== lastFileSignature) {
      lastFileSignature = signature;
      await library.reloadFromDisk().catch(() => {});
    }
  };

  const initPromise = Promise.all([library.init(), lanServer.loadPersisted()]).then(async () => {
    preferredHost = syncDesiredHost();
    lastFileSignature = await readFileSignature();
    await startLanWithRetry(preferredHost);
    try {
      watcher = fs.watch(dataDir, { persistent: false }, (_eventType, filename) => {
        if (filename && String(filename) !== 'library.json') return;
        if (watchDebounce) clearTimeout(watchDebounce);
        watchDebounce = setTimeout(() => { void checkLibraryChanged(); }, 500);
      });
      watcher.on('error', () => {});
    } catch {
      // ignore watch unsupported
    }
    pollTimer = setInterval(() => { void checkLibraryChanged(); }, 15_000);
  }).catch(error => {
    lastError = error instanceof Error ? error.message : String(error);
  });

  const handleCommand = async (method, params) => {
    if (method === 'ping') return { pid: process.pid, startedAt };
    await initPromise;
    if (method === 'getStatus') {
      return {
        running: true,
        pid: process.pid,
        preferredHost,
        lanStatus: lanServer.getStatus(),
        powerStatus: lanServer.getPowerStatus(),
        lastError,
      };
    }
    if (method === 'cancelShutdown') {
      return lanServer.cancelShutdown();
    }
    if (method === 'getHosts') return lanServer.getHosts();
    if (method === 'start') {
      const requested = typeof params?.host === 'string' && params.host ? params.host : syncDesiredHost();
      preferredHost = requested;
      const lanStatus = await startLanNow(requested);
      return {
        running: true,
        pid: process.pid,
        preferredHost,
        lanStatus,
        powerStatus: lanServer.getPowerStatus(),
        lastError,
      };
    }
    if (method === 'createPairing') return lanServer.createPairing();
    if (method === 'listDevices') return lanServer.listDevices();
    if (method === 'revokeDevice') return lanServer.revokeDevice(params?.id);
    if (method === 'reload') {
      const before = await readFileSignature();
      await library.reloadFromDisk();
      const after = await readFileSignature();
      if (after && after !== before) {
        await library.reloadFromDisk();
      }
      lastFileSignature = await readFileSignature();
      preferredHost = syncDesiredHost();
      return { reloaded: true };
    }
    throw new Error('不支持的控制命令。');
  };

  let controlServer;

  const shutdown = async (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearRetry();
    if (watchDebounce) { clearTimeout(watchDebounce); watchDebounce = null; }
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (watcher) { try { watcher.close(); } catch { /* ignore */ } watcher = null; }
    if (controlServer) {
      await new Promise(resolve => {
        controlServer.close(() => resolve());
        for (const sock of controlSockets) sock.destroy();
      });
    }
    await lanServer.stop().catch(() => {});
    try {
      plainPath(metaFile);
      const current = JSON.parse(await fsp.readFile(metaFile, 'utf8'));
      if (current?.token === token) {
        await fsp.rm(metaFile, { force: true }).catch(() => {});
      }
    } catch {
      // ignore missing meta or symlink check failure
    }
    process.exit(exitCode);
  };

  controlServer = net.createServer(socket => {
    controlSockets.add(socket);
    socket.once('close', () => controlSockets.delete(socket));
    socket.on('error', () => {});
    socket.setTimeout(10_000, () => socket.destroy());
    const chunks = [];
    let totalSize = 0;
    let handled = false;
    socket.on('data', chunk => {
      if (handled) return;
      totalSize += chunk.length;
      if (totalSize > 64 * 1024) {
        handled = true;
        socket.destroy();
        return;
      }
      chunks.push(chunk);
      const text = Buffer.concat(chunks).toString('utf8');
      const newline = text.indexOf('\n');
      if (newline === -1) return;
      handled = true;
      const reply = payload => {
        if (!socket.destroyed) socket.end(JSON.stringify(payload) + '\n');
      };
      let req;
      try {
        req = JSON.parse(text.slice(0, newline));
      } catch {
        reply({ ok: false, error: '控制请求格式无效。' });
        return;
      }
      if (!req || typeof req !== 'object' || !verifyToken(req.token, token)) {
        reply({ ok: false, error: '控制令牌无效。' });
        return;
      }
      if (req.method === 'stop') {
        if (!socket.destroyed) {
          socket.once('close', () => { void shutdown(0); });
          socket.end(JSON.stringify({ ok: true, data: { stopping: true } }) + '\n', () => {
            void shutdown(0);
          });
        } else {
          void shutdown(0);
        }
        return;
      }
      Promise.resolve()
        .then(() => handleCommand(req.method, req.params))
        .then(data => reply({ ok: true, data }))
        .catch(error => reply({ ok: false, error: error instanceof Error ? error.message : String(error) }));
    });
  });

  controlServer.on('error', error => {
    if (error && error.code === 'EADDRINUSE') {
      process.exit(0);
    }
    void shutdown(1);
  });

  if (process.platform !== 'win32') {
    await fsp.mkdir(path.dirname(pipePath), { recursive: true, mode: 0o700 });
    await fsp.rm(pipePath, { force: true }).catch(() => {});
  }

  await new Promise((resolve, reject) => {
    const onError = error => reject(error);
    controlServer.once('error', onError);
    controlServer.listen(pipePath, () => {
      controlServer.off('error', onError);
      resolve();
    });
  });

  await writeDaemonMeta(metaFile, { pid: process.pid, pipe: pipePath, token, startedAt });

  process.on('SIGTERM', () => void shutdown(0));
  process.on('SIGINT', () => void shutdown(0));
}

main().catch(error => {
  if (error && error.code === 'EADDRINUSE') process.exit(0);
  process.exit(1);
});
