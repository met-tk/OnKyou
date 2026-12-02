'use strict';

const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

function currentUsername() {
  try {
    return os.userInfo().username || process.env.USERNAME || 'default';
  } catch {
    return process.env.USERNAME || 'default';
  }
}

function guiPipePath({ testMode = false, dataDir = '', username } = {}) {
  if (testMode) {
    const normalized = path.resolve(dataDir || '.');
    const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    const hash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 20);
    if (process.platform === 'win32') return `\\\\.\\pipe\\com.onkyou.desktop.test-gui.${hash}`;
    return path.join(normalized, 'gui.sock');
  }
  const userKey = String(username || currentUsername()).toLowerCase();
  const hash = crypto.createHash('sha256').update(userKey).digest('hex').slice(0, 16);
  if (process.platform === 'win32') return `\\\\.\\pipe\\com.onkyou.desktop.gui.${hash}`;
  return path.join(path.resolve(dataDir || '.'), 'gui.sock');
}

function sendWake(pipePath, background) {
  return new Promise(resolve => {
    let settled = false;
    const socket = net.createConnection(pipePath);
    const done = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(true), 1500);
    socket.once('connect', () => {
      socket.write(JSON.stringify({ type: 'onkyou-wake', background: Boolean(background) }) + '\n');
    });
    socket.on('data', () => done(true));
    socket.once('end', () => done(true));
    socket.once('error', () => done(false));
  });
}

function listenServer(pipePath, onWake) {
  return new Promise((resolve, reject) => {
    const sockets = new Set();
    const server = net.createServer(socket => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      socket.on('error', () => {});
      socket.setTimeout(2000, () => socket.destroy());
      const chunks = [];
      let totalSize = 0;
      let handled = false;
      socket.on('data', chunk => {
        if (handled) return;
        totalSize += chunk.length;
        if (totalSize > 4096) {
          handled = true;
          socket.destroy();
          return;
        }
        chunks.push(chunk);
        const text = Buffer.concat(chunks).toString('utf8');
        const newline = text.indexOf('\n');
        if (newline === -1) return;
        handled = true;
        try {
          const message = JSON.parse(text.slice(0, newline));
          if (message && message.type === 'onkyou-wake' && typeof onWake === 'function') {
            onWake({ background: Boolean(message.background) });
          }
        } catch {
          // ignore malformed wake payload
        }
        if (!socket.destroyed) socket.end('ok\n');
      });
    });

    const onError = error => {
      for (const sock of sockets) sock.destroy();
      try { server.close(); } catch { /* ignore */ }
      reject(error);
    };
    server.once('error', onError);
    server.listen(pipePath, () => {
      server.off('error', onError);
      server.on('error', () => {});
      resolve({
        acquired: true,
        close: async () => {
          for (const sock of sockets) sock.destroy();
          await new Promise(done => server.close(() => done()));
          if (process.platform !== 'win32') {
            await fsp.rm(pipePath, { force: true }).catch(() => {});
          }
        },
      });
    });
  });
}

async function acquireGuiLock({ pipePath, background = false, onWake } = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await listenServer(pipePath, onWake);
    } catch (error) {
      if (!error || error.code !== 'EADDRINUSE') throw error;
      const woke = await sendWake(pipePath, background);
      if (woke) {
        return { acquired: false, close: async () => {} };
      }
      if (process.platform !== 'win32') {
        await fsp.rm(pipePath, { force: true }).catch(() => {});
      }
    }
  }
  return { acquired: false, close: async () => {} };
}

module.exports = { guiPipePath, acquireGuiLock };
