'use strict';

const crypto = require('node:crypto');
const dgram = require('node:dgram');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const forge = require('node-forge');
const { mediaUrl, atomicReplaceFile } = require('./library.cjs');
const { isSubtitleExtension } = require('./subtitles.cjs');
const { createPowerController } = require('./power.cjs');
const { VideoTranscoder } = require('./video-transcode.cjs');

const HOSTS_CACHE_TTL_MS = 3_000;
const LAN_STREAM_HIGH_WATER_MARK = 256 * 1024;

const WORK_ID = /^[0-9a-f]{24}$/;
const WORK_ID_ANY = /^[0-9a-f]{24}$/i;
const PLAYLIST_ID = /^[A-Za-z0-9_-]{1,64}$/;
const LIVE_ASR_CHANNEL_MODES = new Set(['dual-merge', 'mono', 'left', 'right']);
const DEVICE_LIMIT = 16;
const PAIR_LIFETIME_MS = 5 * 60 * 1000;
const DEFAULT_PORT = 38271;
const DISCOVERY_PORT = 38272;
const CERT_RENEW_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const PUBLIC_WORK_FIELDS = ['id', 'rootId', 'title', 'rjId', 'circle', 'makerId', 'seriesId', 'seriesName', 'releaseDate', 'ageCategory', 'cvs', 'tags', 'trackNames', 'description', 'audioCount', 'videoCount', 'formats', 'addedAt', 'modifiedAt', 'favorite', 'lastPlayedAt', 'metadataStatus'];

function privateIPv4(host) {
  if (net.isIP(host) !== 4) return false;
  const [a, b] = host.split('.').map(Number);
  return a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168;
}

function normalizeRemoteIp(address = '') {
  if (address === '::1') return '127.0.0.1';
  if (address.startsWith('::ffff:')) return address.slice(7);
  return address;
}

function isVirtualInterfaceName(name = '') {
  return /vpn|tun|tap|wintun|wireguard|tailscale|zodaccess|karing|clash|mihomo|sing-?box|v2ray|nekobox|shadowsocks|zerotier|hamachi|radmin|hyper-v|virtual|vmware|vbox|docker|wsl|vethernet/i.test(String(name || ''));
}

function getHostEntries() {
  const priority = item => (item.virtual ? 10 : 0) + (item.address.startsWith('192.168.') ? 0 : item.address.startsWith('10.') ? 1 : 2);
  return Object.entries(os.networkInterfaces())
    .flatMap(([name, addresses]) => (addresses || [])
      .filter(item => item.family === 'IPv4' && !item.internal && privateIPv4(item.address))
      .map(item => ({ name, address: item.address, virtual: isVirtualInterfaceName(name) })))
    .sort((a, b) => priority(a) - priority(b) || a.address.localeCompare(b.address));
}

function getHosts() {
  return getHostEntries().map(({ name, address }) => ({ name, address }));
}

function sanitizeLogText(value, maxLen = 180) {
  const cleaned = String(value ?? '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/Bearer\s+[A-Za-z0-9_.-]+/gi, 'Bearer ***')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-***')
    .replace(/(api[_-]?key\s*[:=]\s*)\S+/gi, '$1***')
    .replace(/(['"])(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|var|tmp|opt|etc|mnt|Volumes)\/)[^'"]*\1/g, '<path>')
    .replace(/(?:[A-Za-z]:[\\/]|\\\\[^\s"'<>|:*?]+[\\/])[^\r\n"'<>|:*?]+/g, '<path>')
    .replace(/\/(?:Users|home|var|tmp|opt|etc|mnt|Volumes)\/[^\s"'<>]+/g, '<path>')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, Math.max(0, maxLen - 1))}…`;
}

function entryId(workId, relative) {
  return crypto.createHash('sha256').update(`${workId}\0${relative}`).digest('hex').slice(0, 24);
}

function certificate(hosts = []) {
  const list = Array.isArray(hosts) ? hosts : [hosts];
  const ips = [...new Set(['127.0.0.1', ...getHosts().map(item => item.address), ...list.filter(item => net.isIP(item) === 4)])];
  const keys = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = crypto.randomBytes(16).toString('hex');
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 3 * 365 * 24 * 60 * 60 * 1000);
  cert.setSubject([{ name: 'commonName', value: 'OnKyou LAN' }]);
  cert.setIssuer(cert.subject.attributes);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames: ips.map(ip => ({ type: 7, ip })) },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return { host: ips[1] || ips[0] || '127.0.0.1', key: forge.pki.privateKeyToPem(keys.privateKey), cert: forge.pki.certificateToPem(cert) };
}

function validSavedDevices(saved) {
  if (!Array.isArray(saved)) return null;
  return saved.filter(item => item && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.pairedAt === 'string' && /^[0-9a-f]{64}$/.test(item.tokenHash)).slice(0, DEVICE_LIMIT);
}

async function writeJson(file, value) {
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await atomicReplaceFile(temporary, file, fs);
  } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
}

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function json(res, status, value, extra = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(body);
}

async function bodyJson(req, maxBytes = 4096) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw new Error('请求内容必须是 JSON。');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      const err = new Error('请求内容过大。');
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请求内容无效。');
  return value;
}

async function optionalBodyJson(req, maxBytes = 4096) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      const err = new Error('请求内容过大。');
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  if (!size) return {};
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw new Error('请求内容必须是 JSON。');
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请求内容无效。');
  return value;
}

function sanitizeCoveredRanges(raw) {
  if (!Array.isArray(raw)) return [];
  const ranges = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const start = Number(item[0]);
    const end = Number(item[1]);
    if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end >= start) {
      ranges.push([Math.round(start), Math.round(end)]);
    }
  }
  return ranges;
}

function sanitizeLiveCues(raw) {
  if (!Array.isArray(raw)) return [];
  const cues = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const startMs = Number(item.startMs);
    if (!Number.isFinite(startMs) || startMs < 0) continue;
    const rawEnd = item.endMs === null || item.endMs === undefined ? null : Number(item.endMs);
    const endMs = rawEnd !== null && Number.isFinite(rawEnd) && rawEnd >= startMs ? Math.round(rawEnd) : null;
    const text = typeof item.text === 'string' ? item.text : '';
    if (!text) continue;
    const cue = {
      id: typeof item.id === 'string' && item.id ? item.id : `${Math.round(startMs)}-${cues.length}`,
      seq: Number.isInteger(item.seq) && item.seq >= 0 ? item.seq : 0,
      startMs: Math.round(startMs),
      endMs,
      text,
    };
    if (typeof item.channel === 'string' && item.channel) cue.channel = item.channel;
    if (typeof item.translatedText === 'string' && item.translatedText) cue.translatedText = item.translatedText;
    cues.push(cue);
  }
  return cues;
}

class LanServer {
  constructor(library, dataDir, options = {}) {
    if (!library || !dataDir) throw new Error('局域网服务缺少音声库或数据目录。');
    this.library = library;
    this.directory = path.join(dataDir, 'lan');
    this.power = options.powerController || createPowerController();
    this.videoTranscoder = new VideoTranscoder(options.videoTools);
    this.liveAsr = options.liveAsr || null;
    this.onLog = typeof options.onLog === 'function' ? options.onLog : null;
    this.server = null;
    this.discoverySocket = null;
    this.discoveryBoundPort = null;
    this.listenMode = 'fixed';
    this.fixedHost = null;
    this.host = null;
    this.port = null;
    this.fingerprint = null;
    this.devices = [];
    this.pairing = null;
    this.pairAttempts = new Map();
    this.discoveryAttempts = new Map();
    this.powerAttempts = new Map();
    this.writeQueue = Promise.resolve();
    this.starting = null;
    this.sockets = new Set();
    this.hostsCache = { at: 0, ips: new Set() };
    this.entryIndexCache = new WeakMap();
    this.libraryPayloadCache = null;
  }

  getCachedHostIps(forceRefresh = false) {
    const now = Date.now();
    if (forceRefresh || now < this.hostsCache.at || now - this.hostsCache.at >= HOSTS_CACHE_TTL_MS) {
      this.hostsCache = { at: now, ips: new Set(getHosts().map(item => item.address)) };
    }
    return this.hostsCache.ips;
  }

  getWorkEntryIndex(workId) {
    const rawEntries = this.library.entries?.get(workId);
    if (!rawEntries) return null;
    let indexed = this.entryIndexCache.get(rawEntries);
    if (!indexed) {
      const byId = new Map();
      const publicEntries = rawEntries.map(entry => {
        const id = entryId(workId, entry.path);
        byId.set(id, entry);
        const url = entry.type === 'audio' ? `/v1/works/${workId}/tracks/${id}` : entry.type === 'video' ? `/v1/works/${workId}/videos/${id}` : entry.type === 'image' ? `/v1/works/${workId}/images/${id}` : entry.type === 'text' && isSubtitleExtension(entry.extension) ? `/v1/works/${workId}/subtitles/${id}` : null;
        return { id, path: entry.path, name: entry.name, parent: entry.parent, type: entry.type, size: entry.size, extension: entry.extension, url };
      });
      indexed = { byId, publicEntries };
      this.entryIndexCache.set(rawEntries, indexed);
    }
    return indexed;
  }

  getHosts() { return getHosts(); }

  currentHost() {
    if (!this.server?.listening) return null;
    if (this.listenMode === 'fixed') return this.fixedHost;
    return getHosts()[0]?.address || null;
  }

  emitLog(event, fields = {}) {
    if (!this.onLog) return;
    try {
      this.onLog({ time: new Date().toISOString(), event, ...fields });
    } catch { /* ignore logger failures */ }
  }

  bestHostForPeer(peerIp) {
    if (this.listenMode === 'fixed') return this.fixedHost;
    const entries = getHostEntries();
    const physical = entries.filter(item => !item.virtual).map(item => item.address);
    const hosts = physical.length ? physical : entries.map(item => item.address);
    if (peerIp === '127.0.0.1') return hosts[0] || '127.0.0.1';
    const prefix24 = peerIp.split('.').slice(0, 3).join('.') + '.';
    const prefix16 = peerIp.split('.').slice(0, 2).join('.') + '.';
    return hosts.find(ip => ip.startsWith(prefix24)) || hosts.find(ip => ip.startsWith(prefix16)) || hosts[0] || null;
  }

  discoveryPort() { return this.discoveryBoundPort; }

  getStatus() {
    const active = Boolean(this.server?.listening);
    const host = this.currentHost();
    return {
      active,
      host,
      mode: this.listenMode,
      port: active ? this.port : null,
      fingerprint: active ? this.fingerprint : null,
      deviceCount: this.devices.length,
      waitingForNetwork: active && !host,
    };
  }

  listDevices() { return this.devices.map(({ id, name, pairedAt }) => ({ id, name, pairedAt })); }

  async loadPersisted() {
    if (this.server?.listening) return;
    const deviceFile = path.join(this.directory, 'devices.json');
    const saved = await readJson(deviceFile).catch(() => null);
    const valid = validSavedDevices(saved);
    if (valid) this.devices = valid;
  }

  start(options = {}) {
    if (this.starting) return this.starting;
    const job = this._start(options);
    this.starting = job;
    job.finally(() => { if (this.starting === job) this.starting = null; }).catch(() => {});
    return job;
  }

  async _start({ host = 'auto', port = DEFAULT_PORT, discovery, discoveryPort } = {}) {
    const requestedMode = host === 'auto' ? 'auto' : 'fixed';
    const requestedHost = requestedMode === 'fixed' ? host : null;
    if (this.server?.listening) {
      if (this.listenMode === requestedMode && (requestedMode === 'auto' || this.fixedHost === requestedHost)) return this.getStatus();
      await this._stopServerOnly();
    }
    if (requestedMode === 'fixed' && requestedHost !== '127.0.0.1' && !getHosts().some(item => item.address === requestedHost)) {
      throw new Error('请选择当前电脑的内网 IPv4 地址。');
    }
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口无效。');
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const identityFile = path.join(this.directory, 'identity.json');
    const deviceFile = path.join(this.directory, 'devices.json');
    let identity = null;
    let replaced = false;
    try {
      identity = await readJson(identityFile);
      const parsedCert = identity && typeof identity.cert === 'string' && typeof identity.key === 'string' ? new crypto.X509Certificate(identity.cert) : null;
      if (!parsedCert || new Date(parsedCert.validTo).getTime() < Date.now() + CERT_RENEW_WINDOW_MS) replaced = true;
      else crypto.createPrivateKey(identity.key);
    } catch (error) {
      if (error && ['EACCES', 'EPERM', 'EBUSY', 'EMFILE', 'ENFILE'].includes(error.code)) throw error;
      replaced = true;
    }
    if (replaced) {
      identity = certificate(requestedHost ? [requestedHost] : []);
      await writeJson(identityFile, identity);
      await writeJson(deviceFile, []);
    }
    const saved = replaced ? [] : await readJson(deviceFile);
    if (saved !== null && !Array.isArray(saved)) throw new Error('配对设备记录已损坏。');
    this.devices = validSavedDevices(saved || []) || [];
    const bindAddress = requestedMode === 'auto' ? '0.0.0.0' : requestedHost;
    const server = https.createServer({ key: identity.key, cert: identity.cert, maxHeaderSize: 8192 }, (req, res) => { this.handle(req, res).catch(() => { if (!res.headersSent) json(res, 500, { error: '服务暂时不可用。' }); else res.destroy(); }); });
    server.headersTimeout = 65_000;
    server.requestTimeout = 30_000;
    server.keepAliveTimeout = 60_000;
    server.maxConnections = 64;
    server.on('connection', socket => {
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 10_000);
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
      if (!this.server) socket.destroy();
    });
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, bindAddress, () => { server.off('error', reject); resolve(); });
      });
    } catch (error) { server.close(); throw error; }
    this.server = server;
    this.listenMode = requestedMode;
    this.fixedHost = requestedHost;
    this.host = this.currentHost();
    this.port = server.address().port;
    this.fingerprint = new crypto.X509Certificate(identity.cert).fingerprint256.replaceAll(':', '').toLowerCase();
    this.pairing = null;

    const enableDiscovery = discovery !== false && !(requestedMode === 'fixed' && requestedHost === '127.0.0.1' && discoveryPort === undefined);
    if (enableDiscovery) {
      const bindUdpHost = requestedMode === 'fixed' && requestedHost === '127.0.0.1' ? '127.0.0.1' : '0.0.0.0';
      const targetDiscoveryPort = Number.isInteger(discoveryPort) && discoveryPort >= 0 && discoveryPort <= 65535 ? discoveryPort : DISCOVERY_PORT;
      await this.startDiscovery(bindUdpHost, targetDiscoveryPort);
    }
    this.emitLog('lan.start', {
      mode: this.listenMode,
      host: this.host,
      port: this.port,
      discoveryPort: this.discoveryBoundPort,
      deviceCount: this.devices.length,
    });
    return this.getStatus();
  }

  discoveryAllowed(address) {
    const now = Date.now();
    if (this.discoveryAttempts.size > 256) {
      for (const [key, entry] of this.discoveryAttempts) {
        if (entry.until < now) this.discoveryAttempts.delete(key);
      }
    }
    const attempt = this.discoveryAttempts.get(address);
    if (!attempt || attempt.until < now) { this.discoveryAttempts.set(address, { count: 1, until: now + 10_000 }); return true; }
    attempt.count += 1;
    return attempt.count <= 20;
  }

  async startDiscovery(bindAddress, port) {
    const socket = dgram.createSocket('udp4');
    socket.on('error', () => {
      if (this.discoverySocket === socket) {
        this.discoverySocket = null;
        this.discoveryBoundPort = null;
      }
      try { socket.close(); } catch { /* ignore */ }
    });
    socket.on('message', (message, rinfo) => {
      try {
        if (!this.server?.listening || !this.fingerprint || message.length > 512) return;
        const senderIp = normalizeRemoteIp(rinfo.address);
        if (senderIp !== '127.0.0.1' && !privateIPv4(senderIp)) return;
        if (!this.discoveryAllowed(senderIp)) return;
        const packet = JSON.parse(message.toString('utf8'));
        if (!packet || typeof packet !== 'object' || packet.type !== 'onkyou-discover' || typeof packet.fingerprint !== 'string' || !/^[0-9a-f]{64}$/i.test(packet.fingerprint)) return;
        const expected = Buffer.from(this.fingerprint, 'hex');
        const provided = Buffer.from(packet.fingerprint.toLowerCase(), 'hex');
        if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) return;
        const replyHost = this.bestHostForPeer(senderIp);
        if (!replyHost) return;
        const response = Buffer.from(JSON.stringify({
          type: 'onkyou-here',
          host: replyHost,
          port: this.port,
          fingerprint: this.fingerprint,
        }), 'utf8');
        socket.send(response, rinfo.port, rinfo.address, () => {});
      } catch { /* ignore invalid discovery datagrams */ }
    });
    try {
      await new Promise((resolve, reject) => {
        const onListenError = error => reject(error);
        socket.once('error', onListenError);
        socket.bind(port, bindAddress, () => {
          socket.off('error', onListenError);
          resolve();
        });
      });
      this.discoverySocket = socket;
      this.discoveryBoundPort = socket.address().port;
    } catch {
      try { socket.close(); } catch { /* ignore */ }
      this.discoverySocket = null;
      this.discoveryBoundPort = null;
    }
  }

  async _stopServerOnly() {
    const discovery = this.discoverySocket;
    this.discoverySocket = null;
    this.discoveryBoundPort = null;
    if (discovery) {
      await new Promise(resolve => {
        try { discovery.close(resolve); }
        catch { resolve(); }
      });
    }
    const server = this.server;
    if (!server) return;
    this.server = null;
    this.pairing = null;
    this.listenMode = 'fixed';
    this.fixedHost = null;
    this.host = null;
    this.port = null;
    this.fingerprint = null;
    await new Promise(resolve => {
      server.close(resolve);
      for (const socket of this.sockets) socket.destroy();
    });
    await this.videoTranscoder.stop();
    this.emitLog('lan.stop');
  }

  async stop() {
    if (this.starting) await this.starting.catch(() => {});
    await this._stopServerOnly();
    await this.writeQueue.catch(() => {});
  }

  createPairing() {
    if (!this.server?.listening) throw new Error('请先开启手机访问。');
    const host = this.currentHost();
    if (!host) throw new Error('当前未检测到可用的局域网地址，请确认电脑已连接 Wi-Fi 或以太网。');
    if (this.devices.length >= DEVICE_LIMIT) throw new Error('已达到配对设备上限，请先撤销旧设备。');
    const code = crypto.randomInt(0, 100_000_000).toString().padStart(8, '0');
    const expiresAt = new Date(Date.now() + PAIR_LIFETIME_MS).toISOString();
    this.pairing = { code, expiresAt: Date.parse(expiresAt) };
    const url = `onkyou://pair?host=${encodeURIComponent(host)}&port=${this.port}&fingerprint=${this.fingerprint}&code=${code}`;
    return { url, code, expiresAt };
  }

  async revokeDevice(id) {
    await this.mutateDevices(devices => {
      const next = devices.filter(item => item.id !== id);
      if (next.length === devices.length) throw new Error('配对设备不存在。');
      return next;
    });
    if (this.liveAsr && typeof this.liveAsr.stopClient === 'function') {
      await this.liveAsr.stopClient(`lan:${id}`).catch(() => {});
    }
    return this.listDevices();
  }

  mutateDevices(change) {
    const job = this.writeQueue.catch(() => {}).then(async () => {
      const next = change(this.devices.map(item => ({ ...item })));
      await writeJson(path.join(this.directory, 'devices.json'), next);
      this.devices = next;
    });
    this.writeQueue = job;
    return job;
  }

  authenticatedDevice(req) {
    const match = /^Bearer ([A-Za-z0-9_-]{40,100})$/.exec(req.headers.authorization || '');
    if (!match) return null;
    const hash = crypto.createHash('sha256').update(match[1]).digest();
    let matched = null;
    for (const item of this.devices) {
      if (crypto.timingSafeEqual(hash, Buffer.from(item.tokenHash, 'hex'))) {
        matched = item;
      }
    }
    return matched;
  }

  authenticated(req) {
    return Boolean(this.authenticatedDevice(req));
  }

  powerAllowed(key) {
    const now = Date.now();
    if (this.powerAttempts.size > 256) {
      for (const [entryKey, entry] of this.powerAttempts) {
        if (entry.until < now) this.powerAttempts.delete(entryKey);
      }
    }
    const attempt = this.powerAttempts.get(key);
    if (!attempt || attempt.until < now) { this.powerAttempts.set(key, { count: 1, until: now + 60_000 }); return true; }
    attempt.count += 1;
    return attempt.count <= 10;
  }

  getPowerStatus() {
    const settings = this.library.getLibrary().settings || {};
    return this.power.getStatus({
      enabled: Boolean(settings.remoteShutdownEnabled),
      delaySec: settings.remoteShutdownDelaySec,
    });
  }

  async cancelShutdown() {
    const result = await this.power.cancelShutdown();
    return {
      ...this.getPowerStatus(),
      cancelled: result.cancelled,
    };
  }

  async handlePowerRoute(req, res, parts, device) {
    if (parts.length === 3 && parts[2] === 'status') {
      if (req.method !== 'GET') { json(res, 405, { error: '请求方法无效。' }); return; }
      json(res, 200, this.getPowerStatus());
      return;
    }
    if (parts.length === 3 && (parts[2] === 'shutdown' || parts[2] === 'cancel')) {
      if (req.method !== 'POST') { json(res, 405, { error: '请求方法无效。' }); return; }
      const remoteIp = normalizeRemoteIp(req.socket.remoteAddress || 'unknown');
      const deviceAllowed = this.powerAllowed(`device:${device?.id || 'unknown'}`);
      const ipAllowed = this.powerAllowed(`ip:${remoteIp}`);
      if (!deviceAllowed || !ipAllowed) { json(res, 429, { error: '远程电源控制请求过于频繁，请稍后再试。' }); return; }
      try { await optionalBodyJson(req); } catch (e) {
        const status = Number.isInteger(e?.status) ? e.status : 400;
        const extra = status === 413 ? { Connection: 'close' } : {};
        json(res, status, { error: e?.message || '请求无效。' }, extra);
        return;
      }
      // 读取请求体后复核设备是否仍处于有效配对列表中，防止慢速请求体窗口内的撤销 TOCTOU。
      if (!device || !this.devices.some(item => item.id === device.id)) {
        json(res, 401, { error: '设备未配对或授权已撤销。' });
        return;
      }
      const settings = this.library.getLibrary().settings || {};
      const enabled = Boolean(settings.remoteShutdownEnabled);
      if (parts[2] === 'shutdown') {
        if (!enabled) {
          this.emitLog('power.shutdown', { remoteIp, device: sanitizeLogText(device?.name || '', 64), status: 403, reason: 'disabled' });
          json(res, 403, { error: '电脑端未开启允许手机远程关机。' });
          return;
        }
        try {
          // 强制使用电脑端配置的安全延迟，不信任客户端参数跳过缓冲倒计时。
          const scheduled = await this.power.scheduleShutdown({
            delaySec: settings.remoteShutdownDelaySec,
            deviceName: device?.name || '',
          });
          const payload = {
            ...this.getPowerStatus(),
            alreadyScheduled: Boolean(scheduled.alreadyScheduled),
          };
          this.emitLog('power.shutdown', {
            remoteIp,
            device: sanitizeLogText(device?.name || '', 64),
            status: 200,
            delaySec: payload.delaySec,
            remainingSec: payload.remainingSec,
            alreadyScheduled: payload.alreadyScheduled,
          });
          json(res, 200, payload);
        } catch (error) {
          const status = Number.isInteger(error?.status) ? error.status : 500;
          this.emitLog('power.shutdown', {
            remoteIp,
            device: sanitizeLogText(device?.name || '', 64),
            status,
            error: sanitizeLogText(error?.message || '无法执行电脑关机计划。'),
          });
          json(res, status, { error: error?.message || '无法执行电脑关机计划。' });
        }
        return;
      }
      if (!enabled && !this.power.getPending()) {
        this.emitLog('power.cancel', { remoteIp, device: sanitizeLogText(device?.name || '', 64), status: 403, reason: 'disabled' });
        json(res, 403, { error: '电脑端未开启允许手机远程关机。' });
        return;
      }
      try {
        const result = await this.cancelShutdown();
        this.emitLog('power.cancel', {
          remoteIp,
          device: sanitizeLogText(device?.name || '', 64),
          status: 200,
          cancelled: Boolean(result.cancelled),
        });
        json(res, 200, result);
      } catch (error) {
        const status = Number.isInteger(error?.status) ? error.status : 500;
        this.emitLog('power.cancel', {
          remoteIp,
          device: sanitizeLogText(device?.name || '', 64),
          status,
          error: sanitizeLogText(error?.message || '无法取消电脑关机计划。'),
        });
        json(res, status, { error: error?.message || '无法取消电脑关机计划。' });
      }
      return;
    }
    json(res, 404, { error: '电源控制接口不存在。' });
  }

  getLiveAsrHostSettings() {
    const raw = typeof this.library.getLibrary === 'function' ? this.library.getLibrary()?.settings?.liveAsr : null;
    return {
      enabled: raw ? raw.enabled !== false : false,
      allowLanClients: raw ? raw.allowLanClients !== false : false,
      modelId: typeof raw?.modelId === 'string' ? raw.modelId : '',
      channelMode: typeof raw?.channelMode === 'string' && LIVE_ASR_CHANNEL_MODES.has(raw.channelMode) ? raw.channelMode : 'dual-merge',
      translateEnabled: Boolean(raw?.translateEnabled),
      translateProvider: raw?.translateProvider === 'openai-compat' ? 'openai-compat' : 'local',
      translateModelId: typeof raw?.translateModelId === 'string' ? raw.translateModelId : '',
    };
  }

  async resolveWorkSiblingAudioTracks(workId, currentTrackPath) {
    const indexed = this.getWorkEntryIndex(workId);
    if (!indexed) return [];
    const siblings = [];
    for (const entry of indexed.publicEntries) {
      if (entry.type !== 'audio' || entry.path === currentTrackPath) continue;
      try {
        const audioPath = await this.library.registeredPath(workId, entry.path, ['audio']);
        siblings.push({
          workId,
          trackId: entry.id,
          trackPath: entry.path,
          audioPath,
        });
      } catch {
        // 跳过单个无法访问或已被替换的音轨，不影响当前主音轨。
      }
    }
    return siblings;
  }

  async handleLiveSubtitlesStatusRoute(req, res, parts) {
    if (parts.length !== 3 || parts[2] !== 'status') {
      json(res, 404, { error: '实时字幕接口不存在。' });
      return;
    }
    if (req.method !== 'GET') {
      json(res, 405, { error: '请求方法无效。' });
      return;
    }
    const hostSettings = this.getLiveAsrHostSettings();
    const desktopEnabled = Boolean(hostSettings.enabled);
    const allowLanClients = Boolean(hostSettings.allowLanClients);
    let runtimeReady = false;
    let modelReady = false;
    let modelId = hostSettings.modelId || '';
    let sidecarState = 'stopped';
    let hardwareSummary = '';
    let errorText = '';
    let translateEnabled = Boolean(hostSettings.translateEnabled);
    let translateAvailable = false;
    let translateModelId = hostSettings.translateModelId || '';
    let translatorState = 'stopped';
    if (this.liveAsr && (typeof this.liveAsr.getLanStatus === 'function' || typeof this.liveAsr.getStatus === 'function')) {
      try {
        const raw = typeof this.liveAsr.getLanStatus === 'function'
          ? await this.liveAsr.getLanStatus()
          : await this.liveAsr.getStatus();
        runtimeReady = Boolean(raw?.runtimeReady ?? raw?.runtime?.ready);
        modelId = typeof raw?.modelId === 'string' && raw.modelId ? raw.modelId : modelId;
        const matchedModel = Array.isArray(raw?.models) ? raw.models.find(item => item && item.id === modelId) : null;
        modelReady = Boolean(raw?.modelReady ?? raw?.currentModelReady ?? matchedModel?.ready);
        sidecarState = typeof raw?.sidecarState === 'string'
          ? raw.sidecarState
          : (typeof raw?.sidecar?.state === 'string' ? raw.sidecar.state : 'stopped');
        const rawHw = typeof raw?.hardwareSummary === 'string'
          ? raw.hardwareSummary
          : (typeof raw?.hardware?.summary === 'string' ? raw.hardware.summary : '');
        hardwareSummary = rawHw ? sanitizeLogText(rawHw, 160) : '';
        errorText = typeof raw?.error === 'string' && raw.error ? sanitizeLogText(raw.error, 180) : '';
        if (typeof raw?.translateEnabled === 'boolean') translateEnabled = raw.translateEnabled;
        if (typeof raw?.translateModelId === 'string' && raw.translateModelId) translateModelId = raw.translateModelId;
        if (typeof raw?.translatorState === 'string' && raw.translatorState) translatorState = raw.translatorState;
        const rawTranslateReady = Boolean(
          raw?.lanTranslateAvailable
          ?? raw?.translateAvailable
          ?? (translateEnabled && (
            hostSettings.translateProvider === 'openai-compat'
              ? Boolean(raw?.translateModelReady ?? raw?.translateAvailable)
              : Boolean(raw?.translateRuntimeReady && raw?.translateModelReady)
          )),
        );
        translateAvailable = Boolean(this.liveAsr && allowLanClients && translateEnabled && rawTranslateReady);
      } catch (err) {
        errorText = sanitizeLogText(err?.message || '无法读取实时字幕状态。', 180);
      }
    }
    const available = Boolean(this.liveAsr && allowLanClients && runtimeReady && modelReady);
    let reason;
    if (!allowLanClients) reason = 'disabled-by-host';
    else if (!this.liveAsr) reason = 'service-unavailable';
    else if (!runtimeReady) reason = 'runtime-missing';
    else if (!modelReady) reason = 'model-missing';
    json(res, 200, {
      available,
      // 局域网端开关独立于电脑端自身开关，enabled 返回 allowLanClients 以兼容旧版移动端。
      enabled: allowLanClients,
      desktopEnabled,
      allowLanClients,
      runtimeReady,
      modelReady,
      modelId,
      sidecarState,
      hardwareSummary,
      translateAvailable,
      translateEnabled,
      translateModelId,
      translatorState,
      error: errorText,
      ...(reason ? { reason } : {}),
    });
  }

  async handleTrackLiveSubtitlesRoute(req, res, url, parts, device) {
    const workId = parts[2];
    const trackId = parts[4];
    const isFocus = parts.length === 7 && parts[6] === 'focus';
    const isDelta = parts.length === 6;
    if (!isFocus && !isDelta) {
      json(res, 404, { error: '实时字幕接口不存在。' });
      return;
    }

    if (isFocus) {
      if (req.method !== 'POST') {
        json(res, 405, { error: '请求方法无效。' });
        return;
      }
      let body;
      try {
        body = await optionalBodyJson(req, 4096);
      } catch (e) {
        const status = Number.isInteger(e?.status) ? e.status : 400;
        const extra = status === 413 ? { Connection: 'close' } : {};
        json(res, status, { error: e?.message || '请求无效。' }, extra);
        return;
      }
      if (!device || !this.devices.some(item => item.id === device.id)) {
        json(res, 401, { error: '设备未配对或授权已撤销。' });
        return;
      }
      const hostSettings = this.getLiveAsrHostSettings();
      const clientId = `lan:${device.id}`;
      if (!hostSettings.allowLanClients) {
        if (body.enabled === false && this.liveAsr && typeof this.liveAsr.stopClient === 'function') {
          await this.liveAsr.stopClient(clientId, { unload: Boolean(body.unload) }).catch(() => {});
        }
        json(res, 403, {
          available: false,
          reason: 'disabled-by-host',
          sessionActive: false,
          status: 'disabled',
          seq: 0,
          durationMs: 0,
          bufferedUntilMs: 0,
          progressPct: 0,
          coveredRanges: [],
          error: '电脑端未开启允许手机实时字幕。',
        });
        return;
      }
      const indexed = this.getWorkEntryIndex(workId);
      const track = indexed?.byId.get(trackId);
      if (!track || (track.type !== 'audio' && track.type !== 'video')) {
        json(res, 404, { error: '音轨不存在。' });
        return;
      }
      let audioPath;
      try {
        audioPath = await this.library.registeredPath(workId, track.path, ['audio', 'video']);
      } catch {
        json(res, 404, { error: '音轨不可用。' });
        return;
      }
      if (!this.liveAsr || typeof this.liveAsr.focusTrack !== 'function') {
        json(res, 200, {
          available: false,
          reason: 'service-unavailable',
          sessionActive: false,
          status: 'unavailable',
          seq: 0,
          durationMs: 0,
          bufferedUntilMs: 0,
          progressPct: 0,
          coveredRanges: [],
          error: '电脑端实时字幕服务未就绪。',
        });
        return;
      }
      if (body.enabled === false) {
        if (typeof this.liveAsr.stopClient === 'function') {
          await this.liveAsr.stopClient(clientId, { unload: Boolean(body.unload) }).catch(() => {});
        }
        json(res, 200, {
          sessionActive: false,
          status: 'stopped',
          seq: 0,
          durationMs: 0,
          bufferedUntilMs: 0,
          progressPct: 0,
          coveredRanges: [],
          error: '',
        });
        return;
      }
      if (body.channelMode !== undefined && (typeof body.channelMode !== 'string' || !LIVE_ASR_CHANNEL_MODES.has(body.channelMode))) {
        json(res, 400, { error: '声道模式参数无效。' });
        return;
      }
      const positionMs = Number.isFinite(body.positionMs) ? Math.max(0, Math.min(86_400_000, Math.round(body.positionMs))) : 0;
      const durationMs = Number.isFinite(body.durationMs) && body.durationMs > 0 ? Math.min(86_400_000, Math.round(body.durationMs)) : undefined;
      const siblingTracks = await this.resolveWorkSiblingAudioTracks(workId, track.path);
      try {
        const result = await this.liveAsr.focusTrack({
          clientId,
          workId,
          trackId,
          trackPath: track.path,
          audioPath,
          positionMs,
          playing: Boolean(body.playing),
          seek: Boolean(body.seek),
          ...(body.channelMode ? { channelMode: body.channelMode } : {}),
          ...(durationMs !== undefined ? { durationMs } : {}),
          siblingTracks,
        });
        json(res, 200, {
          sessionActive: Boolean(result?.sessionActive),
          status: typeof result?.status === 'string' ? result.status : 'idle',
          seq: Number.isInteger(result?.seq) && result.seq >= 0 ? result.seq : 0,
          durationMs: Number.isFinite(result?.durationMs) && result.durationMs >= 0 ? Math.round(result.durationMs) : 0,
          bufferedUntilMs: Number.isFinite(result?.bufferedUntilMs) && result.bufferedUntilMs >= 0 ? Math.round(result.bufferedUntilMs) : 0,
          progressPct: Number.isFinite(result?.progressPct) ? Math.max(0, Math.min(100, result.progressPct)) : 0,
          coveredRanges: sanitizeCoveredRanges(result?.coveredRanges),
          error: typeof result?.error === 'string' && result.error ? sanitizeLogText(result.error, 180) : '',
        });
      } catch (err) {
        json(res, 200, {
          available: false,
          sessionActive: false,
          status: 'error',
          seq: 0,
          durationMs: 0,
          bufferedUntilMs: 0,
          progressPct: 0,
          coveredRanges: [],
          error: sanitizeLogText(err?.message || '电脑端实时字幕暂不可用。', 180),
        });
      }
      return;
    }

    if (req.method !== 'GET') {
      json(res, 405, { error: '请求方法无效。' });
      return;
    }
    let afterSeq = 0;
    let channelMode;
    for (const [key, value] of url.searchParams.entries()) {
      if (key === 'afterSeq') {
        if (!/^\d{1,12}$/.test(value)) {
          json(res, 400, { error: '字幕序号参数无效。' });
          return;
        }
        afterSeq = Number(value);
      } else if (key === 'channelMode') {
        if (!LIVE_ASR_CHANNEL_MODES.has(value)) {
          json(res, 400, { error: '声道模式参数无效。' });
          return;
        }
        channelMode = value;
      } else {
        json(res, 400, { error: '查询参数无效。' });
        return;
      }
    }
    const hostSettings = this.getLiveAsrHostSettings();
    if (!hostSettings.allowLanClients) {
      json(res, 403, {
        available: false,
        reason: 'disabled-by-host',
        status: 'disabled',
        seq: 0,
        reset: false,
        cues: [],
        coveredRanges: [],
        durationMs: 0,
        bufferedUntilMs: 0,
        progressPct: 0,
        error: '电脑端未开启允许手机实时字幕。',
      });
      return;
    }
    const indexed = this.getWorkEntryIndex(workId);
    const track = indexed?.byId.get(trackId);
    if (!track || (track.type !== 'audio' && track.type !== 'video')) {
      json(res, 404, { error: '音轨不存在。' });
      return;
    }
    let audioPath;
    try {
      audioPath = await this.library.registeredPath(workId, track.path, ['audio', 'video']);
    } catch {
      json(res, 404, { error: '音轨不可用。' });
      return;
    }
    if (!this.liveAsr || typeof this.liveAsr.getTrackDelta !== 'function') {
      json(res, 200, {
        available: false,
        reason: 'service-unavailable',
        status: 'unavailable',
        seq: 0,
        reset: false,
        cues: [],
        coveredRanges: [],
        durationMs: 0,
        bufferedUntilMs: 0,
        progressPct: 0,
        error: '电脑端实时字幕服务未就绪。',
      });
      return;
    }
    try {
      const delta = await this.liveAsr.getTrackDelta({
        clientId: `lan:${device.id}`,
        workId,
        trackId,
        trackPath: track.path,
        audioPath,
        afterSeq,
        ...(channelMode ? { channelMode } : {}),
      });
      json(res, 200, {
        status: typeof delta?.status === 'string' ? delta.status : 'idle',
        seq: Number.isInteger(delta?.seq) && delta.seq >= 0 ? delta.seq : 0,
        reset: Boolean(delta?.reset),
        cues: sanitizeLiveCues(delta?.cues),
        coveredRanges: sanitizeCoveredRanges(delta?.coveredRanges),
        durationMs: Number.isFinite(delta?.durationMs) && delta.durationMs >= 0 ? Math.round(delta.durationMs) : 0,
        bufferedUntilMs: Number.isFinite(delta?.bufferedUntilMs) && delta.bufferedUntilMs >= 0 ? Math.round(delta.bufferedUntilMs) : 0,
        progressPct: Number.isFinite(delta?.progressPct) ? Math.max(0, Math.min(100, delta.progressPct)) : 0,
        error: typeof delta?.error === 'string' && delta.error ? sanitizeLogText(delta.error, 180) : '',
      });
    } catch (err) {
      json(res, 200, {
        available: false,
        status: 'error',
        seq: 0,
        reset: false,
        cues: [],
        coveredRanges: [],
        durationMs: 0,
        bufferedUntilMs: 0,
        progressPct: 0,
        error: sanitizeLogText(err?.message || '无法读取实时字幕。', 180),
      });
    }
  }

  pairAllowed(address) {
    const now = Date.now();
    const attempt = this.pairAttempts.get(address);
    if (!attempt || attempt.until < now) { this.pairAttempts.set(address, { count: 1, until: now + 60_000 }); return true; }
    attempt.count += 1;
    return attempt.count <= 5;
  }

  validRequestHost(hostHeader, remoteAddress) {
    if (typeof hostHeader !== 'string') return false;
    const remoteIp = normalizeRemoteIp(remoteAddress || '');
    if (remoteIp !== '127.0.0.1' && !privateIPv4(remoteIp)) return false;
    if (this.listenMode === 'fixed') return hostHeader === `${this.fixedHost}:${this.port}`;
    const match = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(hostHeader);
    if (!match || Number(match[2]) !== this.port) return false;
    const hostIp = match[1];
    if (hostIp === '127.0.0.1') return true;
    if (this.getCachedHostIps(false).has(hostIp)) return true;
    return this.getCachedHostIps(true).has(hostIp);
  }

  buildLibraryPayload() {
    const version = this.library.libraryVersion;
    const entriesRef = this.library.entries;
    if (
      this.libraryPayloadCache
      && Number.isInteger(version)
      && this.libraryPayloadCache.version === version
      && this.libraryPayloadCache.entriesRef === entriesRef
    ) {
      return this.libraryPayloadCache.payload;
    }
    const state = this.library.getLibrary();
    const works = state.works.map(work => ({ ...Object.fromEntries(PUBLIC_WORK_FIELDS.filter(key => key in work).map(key => [key, work[key]])), coverUrl: work.coverUrl ? `/v1/works/${work.id}/cover` : null }));
    const playlists = state.playlists.map(({ id, name, workIds, createdAt, updatedAt }) => ({ id, name, workIds, createdAt, updatedAt }));
    // 仅下发脱敏后的母文件夹标识与显示名，绝不暴露电脑端本地磁盘路径。
    const roots = (state.roots || []).map(({ id, name }) => ({ id, name }));
    const revisionHash = crypto.createHash('sha256').update(JSON.stringify({ works, playlists, roots }));
    for (const [id, entries] of this.library.entries) {
      revisionHash.update(id);
      for (const entry of entries) revisionHash.update(`${entry.path}\0${entry.type}\0${entry.size}\n`);
    }
    const revision = revisionHash.digest('hex').slice(0, 24);
    const payload = { revision, works, playlists, roots };
    if (Number.isInteger(version)) {
      this.libraryPayloadCache = { version, entriesRef, payload };
    }
    return payload;
  }

  async handlePlaylistRoute(req, res, parts) {
    const run = async operation => {
      try {
        await this.library.playlistMutate(operation);
        const payload = this.buildLibraryPayload();
        json(res, 200, payload, { ETag: `"${payload.revision}"`, 'Cache-Control': 'private, no-cache' });
      } catch (error) {
        const status = Number.isInteger(error?.status) ? error.status : 500;
        json(res, status, { error: status >= 500 ? '无法保存播放列表。' : (error?.message || '播放列表操作失败。') });
      }
    };
    const replyBodyError = e => {
      const status = Number.isInteger(e?.status) ? e.status : 400;
      const extra = status === 413 ? { Connection: 'close' } : {};
      json(res, status, { error: e?.message || '请求无效。' }, extra);
    };
    if (parts.length === 2 && req.method === 'POST') {
      let body;
      try { body = await bodyJson(req); } catch (e) { replyBodyError(e); return; }
      await run({ type: 'create', name: body.name });
      return;
    }
    if (parts.length === 3 && PLAYLIST_ID.test(parts[2])) {
      if (req.method === 'PATCH') {
        let body;
        try { body = await bodyJson(req); } catch (e) { replyBodyError(e); return; }
        await run({ type: 'rename', id: parts[2], name: body.name });
        return;
      }
      if (req.method === 'DELETE') {
        await run({ type: 'delete', id: parts[2] });
        return;
      }
    }
    if (parts.length === 4 && PLAYLIST_ID.test(parts[2]) && parts[3] === 'works' && req.method === 'POST') {
      let body;
      try { body = await bodyJson(req, 160 * 1024); } catch (e) { replyBodyError(e); return; }
      const workIds = Array.isArray(body.workIds) ? body.workIds : (typeof body.workId === 'string' ? [body.workId] : []);
      await run({ type: 'addWorks', id: parts[2], workIds });
      return;
    }
    if (parts.length === 5 && PLAYLIST_ID.test(parts[2]) && parts[3] === 'works' && WORK_ID_ANY.test(parts[4]) && req.method === 'DELETE') {
      await run({ type: 'removeWork', id: parts[2], workId: parts[4].toLowerCase() });
      return;
    }
    json(res, 405, { error: '不支持的播放列表请求。' });
  }

  async handleSmoothVideo(req, res, workId, videoId, resource, preset) {
    if (req.method !== 'GET') { json(res, 405, { error: '请求方法无效。' }); return; }
    const entry = this.getWorkEntryIndex(workId)?.byId.get(videoId);
    if (entry?.type !== 'video' || typeof this.library.prepareMediaStream !== 'function') {
      json(res, 404, { error: '视频不存在。' });
      return;
    }
    // Revalidate every segment, including cache hits, against the current library.
    // A Range applies to the encoded TS, never to the source file.
    const plan = await this.library.prepareMediaStream(mediaUrl(workId, entry.path), { method: 'GET' });
    if (res.destroyed) return;
    if (plan.status !== 200 || !plan.file) { json(res, 404, { error: '视频不可用。' }); return; }
    const controller = new AbortController();
    const cancel = () => controller.abort();
    res.once('close', cancel);
    try {
      const { type, body } = await this.videoTranscoder.render(plan.file, resource, controller.signal, preset);
      if (res.destroyed) return;
      const headers = { 'Content-Type': type, 'Cache-Control': 'private, no-store',
        'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff' };
      let start = 0, end = body.length - 1;
      const range = req.headers.range && !req.headers['if-range'] ? req.headers.range : null;
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (match) {
          start = match[1] ? Number(match[1]) : Math.max(0, body.length - Number(match[2]));
          if (match[1] && match[2]) end = Math.min(end, Number(match[2]));
        }
        if (!match || start > end) {
          res.writeHead(416, { 'Content-Range': 'bytes */' + body.length });
          res.end();
          return;
        }
        headers['Content-Range'] = `bytes ${start}-${end}/${body.length}`;
      }
      headers['Content-Length'] = String(end - start + 1);
      res.writeHead(range ? 206 : 200, headers);
      res.end(body.subarray(start, end + 1));
    } catch (error) {
      if (res.destroyed || res.headersSent) return;
      const status = [404, 422, 503, 504].includes(error.status) ? error.status : 422;
      json(res, status, { error: '视频暂时无法转换。' }, status === 503 ? { 'Retry-After': '1' } : {});
    } finally {
      res.off('close', cancel);
    }
  }

  async handle(req, res) {
    const startedAt = Date.now();
    const remoteIp = normalizeRemoteIp(req.socket?.remoteAddress || '');
    let parsedPathname = '';
    let isMediaStream = false;
    if (this.onLog) {
      res.once('finish', () => {
        if (isMediaStream) return;
        const durationMs = Date.now() - startedAt;
        if (res.statusCode >= 400 || durationMs >= 500) {
          this.emitLog(res.statusCode >= 400 ? 'http.error' : 'http.slow', {
            method: req.method,
            path: sanitizeLogText(parsedPathname || String(req.url || '').split('?')[0], 120),
            remoteIp,
            status: res.statusCode,
            durationMs,
          });
        }
      });
    }
    if (!this.validRequestHost(req.headers.host, req.socket.remoteAddress) || 'origin' in req.headers) { json(res, 421, { error: '请求来源无效。' }); return; }
    let url;
    try { url = new URL(req.url, `https://${req.headers.host}`); }
    catch { json(res, 400, { error: '地址无效。' }); return; }
    const pathname = url.pathname;
    parsedPathname = pathname;
    if (pathname === '/v1/pair') {
      if (req.method !== 'POST') { json(res, 405, { error: '请求方法无效。' }); return; }
      if (!this.pairAllowed(req.socket.remoteAddress || 'unknown')) { json(res, 429, { error: '配对尝试过于频繁。' }); return; }
      if (this.devices.length >= DEVICE_LIMIT) { json(res, 403, { error: '已达到配对设备上限。' }); return; }
      let body;
      try { body = await bodyJson(req); } catch { json(res, 400, { error: '配对请求无效。' }); return; }
      const code = typeof body.code === 'string' ? body.code : '';
      const name = typeof body.deviceName === 'string' ? body.deviceName.trim() : '';
      if (!this.pairing || Date.now() > this.pairing.expiresAt || !/^\d{8}$/.test(code) || !crypto.timingSafeEqual(Buffer.from(code), Buffer.from(this.pairing.code)) || !name || name.length > 80 || /[\x00-\x1f\x7f-\x9f]/.test(name)) {
        json(res, 403, { error: '配对码无效或已过期。' }); return;
      }
      this.pairing = null;
      const token = crypto.randomBytes(32).toString('base64url');
      const deviceId = crypto.randomUUID();
      const device = { id: deviceId, name, pairedAt: new Date().toISOString(), tokenHash: crypto.createHash('sha256').update(token).digest('hex') };
      try { await this.mutateDevices(devices => {
        if (devices.length >= DEVICE_LIMIT) throw new Error('已达到配对设备上限。');
        return [...devices, device];
      }); }
      catch { json(res, 500, { error: '配对信息无法保存。' }); return; }
      json(res, 200, { deviceId, token });
      return;
    }
    const device = this.authenticatedDevice(req);
    if (!device) { json(res, 401, { error: '设备未配对或授权已撤销。' }); return; }
    const parts = pathname.split('/').filter(Boolean);
    if (parts[0] === 'v1' && parts[1] === 'playlists') {
      await this.handlePlaylistRoute(req, res, parts);
      return;
    }
    if (parts[0] === 'v1' && parts[1] === 'power') {
      await this.handlePowerRoute(req, res, parts, device);
      return;
    }
    if (parts[0] === 'v1' && parts[1] === 'live-subtitles') {
      await this.handleLiveSubtitlesStatusRoute(req, res, parts);
      return;
    }
    if (parts[0] === 'v1' && parts[1] === 'works' && WORK_ID.test(parts[2]) && parts[3] === 'tracks' && WORK_ID.test(parts[4]) && parts[5] === 'live-subtitles') {
      await this.handleTrackLiveSubtitlesRoute(req, res, url, parts, device);
      return;
    }
    if (!['GET', 'HEAD'].includes(req.method)) { json(res, 405, { error: '首版仅支持浏览和收听。' }); return; }
    if (pathname === '/v1/video-capabilities' && !url.search) {
      if (req.method !== 'GET') { json(res, 405, { error: '请求方法无效。' }); return; }
      json(res, 200, await this.videoTranscoder.capabilities(), { 'Cache-Control': 'private, no-store' });
      return;
    }
    if (pathname === '/v1/library') {
      if (req.method !== 'GET') { json(res, 405, { error: '请求方法无效。' }); return; }
      const payload = this.buildLibraryPayload();
      const etag = `"${payload.revision}"`;
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag, 'Cache-Control': 'private, no-cache' }); res.end(); return; }
      json(res, 200, payload, { ETag: etag, 'Cache-Control': 'private, no-cache' });
      return;
    }
    if (parts.length < 4 || parts[0] !== 'v1' || parts[1] !== 'works' || !WORK_ID.test(parts[2])) { json(res, 404, { error: '内容不存在。' }); return; }
    const workId = parts[2];
    if ((parts.length === 7 || parts.length === 8) && parts[3] === 'videos' && WORK_ID.test(parts[4])
        && parts[5] === 'smooth' && !url.search && pathname === '/' + parts.join('/')) {
      await this.handleSmoothVideo(req, res, workId, parts[4], parts.at(-1), parts.length === 8 ? parts[6] : '720p');
      return;
    }
    if (parts.length === 4 && parts[3] === 'entries') {
      if (req.method !== 'GET') { json(res, 405, { error: '请求方法无效。' }); return; }
      try {
        await this.library.pathToShow(workId);
      } catch { json(res, 404, { error: '作品目录不可用。' }); return; }
      const indexed = this.getWorkEntryIndex(workId);
      if (!indexed) { json(res, 404, { error: '作品目录不可用。' }); return; }
      json(res, 200, { entries: indexed.publicEntries });
      return;
    }
    if (parts.length === 6 && parts[3] === 'tracks' && WORK_ID.test(parts[4]) && parts[5] === 'subtitles') {
      if (req.method !== 'GET') { json(res, 405, { error: '请求方法无效。' }); return; }
      try {
        const indexed = this.getWorkEntryIndex(workId);
        const track = indexed?.byId.get(parts[4]);
        if (!track || (track.type !== 'audio' && track.type !== 'video')) { json(res, 404, { error: '音轨不存在。' }); return; }
        const matched = await this.library.getTrackSubtitles(workId, track.path);
        const subtitles = matched.map(item => {
          const id = entryId(workId, item.path);
          return { ...item, id, url: `/v1/works/${workId}/subtitles/${id}` };
        });
        json(res, 200, { trackId: parts[4], subtitles });
      } catch { json(res, 404, { error: '字幕列表不可用。' }); }
      return;
    }
    if (parts.length === 5 && parts[3] === 'subtitles' && WORK_ID.test(parts[4])) {
      if (req.method !== 'GET') { json(res, 405, { error: '请求方法无效。' }); return; }
      const indexed = this.getWorkEntryIndex(workId);
      const entry = indexed?.byId.get(parts[4]);
      if (!entry || entry.type !== 'text' || !isSubtitleExtension(entry.extension)) { json(res, 404, { error: '字幕不存在。' }); return; }
      try {
        const parsed = await this.library.getSubtitle(workId, entry.path);
        json(res, 200, { id: parts[4], ...parsed });
      } catch (error) {
        if (error && typeof error.message === 'string' && error.message.includes('超过 1 MB')) json(res, 413, { error: error.message });
        else json(res, 404, { error: '字幕暂时无法读取。' });
      }
      return;
    }
    let media;
    if (parts.length === 4 && parts[3] === 'cover') {
      try { media = this.library.publicWork(this.library.work(workId)).coverUrl; }
      catch { /* missing work */ }
    } else if (parts.length === 5 && ['tracks', 'videos', 'images'].includes(parts[3]) && WORK_ID.test(parts[4])) {
      const expected = parts[3] === 'tracks' ? 'audio' : parts[3] === 'videos' ? 'video' : 'image';
      const entry = this.getWorkEntryIndex(workId)?.byId.get(parts[4]);
      if (entry && entry.type === expected) media = mediaUrl(workId, entry.path);
    } else if (parts.length === 6 && parts[3] === 'images' && WORK_ID.test(parts[4]) && parts[5] === 'thumb') {
      const entry = this.getWorkEntryIndex(workId)?.byId.get(parts[4]);
      if (entry && entry.type === 'image') media = `${mediaUrl(workId, entry.path)}?thumb=gallery`;
    }
    if (!media) { json(res, 404, { error: '媒体不存在。' }); return; }
    const range = req.headers.range && !req.headers['if-range'] ? req.headers.range : null;
    const ifNoneMatch = req.headers['if-none-match'] || null;
    if (typeof this.library.prepareMediaStream === 'function') {
      const prepareStart = Date.now();
      const plan = await this.library.prepareMediaStream(media, { method: req.method, range, ifNoneMatch });
      const prepareMs = Date.now() - prepareStart;
      const responseHeaders = { ...plan.headers, 'Cache-Control': 'private, no-cache' };
      if (!plan.file) {
        if (plan.text !== undefined) responseHeaders['Content-Length'] = String(Buffer.byteLength(plan.text));
        res.writeHead(plan.status, responseHeaders);
        res.end(plan.text ?? undefined);
        return;
      }
      isMediaStream = true;
      if (prepareMs >= 300) {
        this.emitLog('media.slow_open', { path: pathname, remoteIp, status: plan.status, prepareMs });
      }
      const expectedBytes = Math.max(0, plan.end - plan.start + 1);
      res.writeHead(plan.status, responseHeaders);
      const stream = fsSync.createReadStream(plan.file, { start: plan.start, end: plan.end, highWaterMark: LAN_STREAM_HIGH_WATER_MARK });
      let streamError = null;
      if (this.onLog) {
        res.once('close', () => {
          if (!res.writableEnded && !streamError) {
            const durationMs = Date.now() - startedAt;
            const bytesRead = stream.bytesRead || 0;
            if (durationMs >= 5000 && bytesRead < expectedBytes) {
              this.emitLog('media.stream_closed_early', { path: pathname, remoteIp, bytesRead, expectedBytes, durationMs });
            }
          }
        });
      }
      stream.on('error', err => {
        streamError = err;
        this.emitLog('media.stream_error', { path: pathname, remoteIp, bytesRead: stream.bytesRead || 0, expectedBytes, error: sanitizeLogText(err?.code || 'READ_ERROR', 48) });
        res.destroy();
      });
      res.on('close', () => { if (!stream.destroyed) stream.destroy(); });
      stream.pipe(res);
      return;
    }
    const headers = new Headers();
    if (range) headers.set('range', range);
    if (ifNoneMatch) headers.set('if-none-match', ifNoneMatch);
    const response = await this.library.mediaResponse(new Request(media, { method: req.method, headers }));
    const responseHeaders = Object.fromEntries(response.headers);
    responseHeaders['Cache-Control'] = 'private, no-cache';
    res.writeHead(response.status, responseHeaders);
    if (!response.body) { res.end(); return; }
    const stream = Readable.fromWeb(response.body);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }
}

async function readPersistedDevices(dataDir) {
  const deviceFile = path.join(path.resolve(dataDir), 'lan', 'devices.json');
  const saved = await readJson(deviceFile).catch(() => null);
  const valid = validSavedDevices(saved) || [];
  return valid.map(({ id, name, pairedAt }) => ({ id, name, pairedAt }));
}

async function revokePersistedDevice(dataDir, id) {
  const deviceFile = path.join(path.resolve(dataDir), 'lan', 'devices.json');
  const saved = await readJson(deviceFile);
  if (saved !== null && !Array.isArray(saved)) throw new Error('配对设备记录已损坏。');
  const devices = validSavedDevices(saved || []) || [];
  const next = devices.filter(item => item.id !== id);
  if (next.length === devices.length) throw new Error('配对设备不存在。');
  await writeJson(deviceFile, next);
  return next.map(({ id: deviceId, name, pairedAt }) => ({ id: deviceId, name, pairedAt }));
}

module.exports = { LanServer, getHosts, isVirtualInterfaceName, sanitizeLogText, entryId, readPersistedDevices, revokePersistedDevice };
