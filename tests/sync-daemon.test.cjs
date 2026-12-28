'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { LibraryStore } = require('../desktop/library.cjs');
const { readPersistedDevices, revokePersistedDevice } = require('../desktop/lan-server.cjs');
const { prepareStorage } = require('../desktop/storage.cjs');
const { SyncDaemonClient, daemonMetaPath, pipePathForDataDir } = require('../desktop/sync-client.cjs');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');

async function request(status, pathname, { method = 'GET', token, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: status.host,
      port: status.port,
      path: pathname,
      method,
      rejectUnauthorized: false,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

test('独立同步守护进程：启动、只读热刷新、缩略图缓存命中、防双开、令牌校验与离线设备管理', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-daemon-test-'));
  const dataDir = path.join(dir, 'data');
  const root = path.join(dir, 'media');
  await fs.mkdir(path.join(root, 'RJ123456'), { recursive: true });
  await fs.writeFile(path.join(root, 'RJ123456', '01.wav'), '0123456789');
  await fs.writeFile(path.join(root, 'RJ123456', 'cover.png'), PNG);

  prepareStorage({
    packaged: false,
    executable: process.execPath,
    projectRoot: dir,
    testMode: true,
    override: dataDir,
  });

  const thumbBytes = Buffer.from('cached-jpeg-thumb-bytes');
  const library = new LibraryStore(dataDir, { createThumbnail: async () => thumbBytes });
  await library.init();
  const initialLib = await library.addRoot(root);
  const work = initialLib.works[0];
  await library.saveSettings({ backgroundSync: true, lanHost: '127.0.0.1' });

  // 触发一次缩略图缓存写入，验证纯 Node 守护进程可直接命中磁盘缩略图。
  const thumbResponse = await library.mediaResponse(new Request(work.coverUrl));
  assert.equal(thumbResponse.status, 200);
  assert.deepEqual(Buffer.from(await thumbResponse.arrayBuffer()), thumbBytes);

  const client = new SyncDaemonClient({
    dataDir,
    execPath: process.execPath,
    daemonScript: path.resolve(__dirname, '..', 'desktop', 'sync-daemon.cjs'),
    port: 0,
    discoveryPort: 0,
  });

  t.after(async () => {
    await client.stop().catch(() => {});
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    await fs.rm(dir, { recursive: true, force: true });
  });

  const status = await client.ensureRunning({ host: '127.0.0.1' });
  assert.equal(status.running, true);
  assert.equal(status.lanStatus.active, true);
  assert.equal(status.lanStatus.host, '127.0.0.1');
  assert.ok(status.lanStatus.port > 0);
  assert.ok(Number.isInteger(status.pid) && status.pid !== process.pid);

  // 二次启动守护进程（相同 dataDir）应自动识别管道冲突并立即退出，原守护进程 PID 不变。
  const duplicate = spawn(process.execPath, [
    path.resolve(__dirname, '..', 'desktop', 'sync-daemon.cjs'),
    `--data-dir=${dataDir}`,
    '--port=0',
    '--discovery-port=0',
  ], { stdio: 'ignore', windowsHide: true });
  const dupExit = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('重复守护进程未退出')), 5000);
    duplicate.once('exit', code => { clearTimeout(timer); resolve(code); });
  });
  assert.equal(dupExit, 0);
  assert.equal((await client.getStatus()).pid, status.pid);

  // 控制通道必须校验随机令牌。
  const badTokenResponse = await new Promise((resolve, reject) => {
    const sock = net.createConnection(pipePathForDataDir(dataDir));
    const chunks = [];
    sock.once('connect', () => {
      sock.write(JSON.stringify({ token: '0'.repeat(64), method: 'stop', params: {} }) + '\n');
    });
    sock.on('data', chunk => chunks.push(chunk));
    sock.once('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString('utf8').trim())));
    sock.once('error', reject);
  });
  assert.equal(badTokenResponse.ok, false);
  assert.match(badTokenResponse.error, /令牌/);

  // 通过守护进程配对手机并验证只读媒体与缩略图缓存。
  const pairing = await client.createPairing();
  const paired = await request(status.lanStatus, '/v1/pair', {
    method: 'POST',
    body: { code: pairing.code, deviceName: 'TestPhone' },
  });
  assert.equal(paired.status, 200);
  const { token, deviceId } = JSON.parse(paired.body.toString('utf8'));

  const coverRes = await request(status.lanStatus, `/v1/works/${work.id}/cover`, { token });
  assert.equal(coverRes.status, 200);
  assert.deepEqual(coverRes.body, thumbBytes);

  // 桌面端新增第二部作品并修改收藏后通知守护进程热刷新。
  await fs.mkdir(path.join(root, 'RJ654321'), { recursive: true });
  await fs.writeFile(path.join(root, 'RJ654321', '02.wav'), 'abcdef');
  const updatedLib = await library.rescan();
  assert.equal(updatedLib.works.length, 2);
  await library.updateWork(work.id, { favorite: true });
  await client.notifyLibraryChanged();

  const catalogueRes = await request(status.lanStatus, '/v1/library', { token });
  assert.equal(catalogueRes.status, 200);
  const catalogue = JSON.parse(catalogueRes.body.toString('utf8'));
  assert.equal(catalogue.works.length, 2);
  assert.equal(catalogue.works.find(item => item.id === work.id).favorite, true);

  // 停止守护进程后，HTTPS 端口立即停止且 daemon.json 被清理，同时生成脱敏运行日志。
  const stopped = await client.stop();
  assert.equal(stopped.running, false);
  assert.equal(stopped.lanStatus.active, false);
  assert.equal(await client.isRunning(), false);
  await assert.rejects(request(status.lanStatus, '/v1/library', { token }), /ECONNREFUSED|ECONNRESET/);
  await assert.rejects(fs.access(daemonMetaPath(dataDir)), /ENOENT/);

  const daemonLog = await fs.readFile(path.join(dataDir, 'logs', 'lan-daemon.log'), 'utf8');
  assert.match(daemonLog, /"event":"daemon\.boot"/);
  assert.match(daemonLog, /"event":"lan\.start"/);
  assert.match(daemonLog, /"event":"library\.reloaded"/);
  assert.match(daemonLog, /"event":"daemon\.shutdown"/);
  assert.ok(!daemonLog.includes(token), '守护进程日志不得泄露设备令牌');

  // 并发 ensureRunning 与紧随其后的 stop() 不得出现先退后拉起的 TOCTOU 竞态。
  const raceClient = new SyncDaemonClient({
    dataDir,
    execPath: process.execPath,
    daemonScript: path.resolve(__dirname, '..', 'desktop', 'sync-daemon.cjs'),
    port: 0,
    discoveryPort: 0,
  });
  await Promise.all([
    raceClient.ensureRunning({ host: '127.0.0.1' }).catch(() => {}),
    raceClient.stop(),
  ]);
  assert.equal(await raceClient.isRunning(), false);
  await assert.rejects(fs.access(daemonMetaPath(dataDir)), /ENOENT/);

  // 守护进程离线时桌面端仍可读取和撤销已配对设备。
  const persisted = await readPersistedDevices(dataDir);
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].id, deviceId);
  const afterRevoke = await revokePersistedDevice(dataDir, deviceId);
  assert.equal(afterRevoke.length, 0);
  assert.deepEqual(await readPersistedDevices(dataDir), []);
});

test('升级时以原令牌优雅替换旧版同步后台，保留配对和配置，不重复重启新版', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-daemon-upgrade-'));
  const dataDir = path.join(dir, 'data');
  prepareStorage({ packaged: false, executable: process.execPath, projectRoot: dir, testMode: true, override: dataDir });
  const library = new LibraryStore(dataDir);
  await library.init();
  await library.saveSettings({ backgroundSync: true, lanHost: '127.0.0.1' });
  const client = new SyncDaemonClient({ dataDir, port: 0, discoveryPort: 0 });
  t.after(async () => {
    await client.stop();
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('onkyou-daemon-upgrade-'));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const original = await client.ensureRunning();
  const pairing = await client.createPairing();
  const paired = await request(original.lanStatus, '/v1/pair', {
    method: 'POST', body: { code: pairing.code, deviceName: 'TestPhone' },
  });
  const { token } = JSON.parse(paired.body);
  // Model the response shape of v1.0.28 while retaining real IPC and HTTPS.
  const send = client._send.bind(client);
  client._send = async (meta, method, params, timeout) => {
    const data = await send(meta, method, params, timeout);
    if (method === 'ping' && data.pid === original.pid) return { pid: data.pid, startedAt: data.startedAt };
    return data;
  };
  const updated = await client.ensureRunning();
  assert.notEqual(updated.pid, original.pid);
  assert.equal(updated.preferredHost, '127.0.0.1');
  assert.equal(updated.lanStatus.fingerprint, original.lanStatus.fingerprint);
  assert.equal((await request(updated.lanStatus, '/v1/video-capabilities', { token })).status, 200);
  assert.equal((await client.ensureRunning()).pid, updated.pid);
});

test('不同实例或仍有关机倒计时的后台不因画质协商而停止', async () => {
  const client = new SyncDaemonClient({ dataDir: os.tmpdir() });
  const meta = { pid: 123, startedAt: '2026-01-01T00:00:00.000Z', token: 'a'.repeat(64) };
  client.readMeta = async () => meta;
  for (const ping of [{ pid: 124, startedAt: meta.startedAt }, { pid: 123, startedAt: 'other' }, meta]) {
    const calls = [];
    client._send = async (bound, method) => {
      assert.equal(bound, meta);
      calls.push(method);
      if (method === 'ping') return ping;
      return { pid: 123, running: true, powerStatus: { pending: true } };
    };
    assert.equal((await client.ensureRunning()).pid, 123);
    assert.ok(!calls.includes('stop'));
  }
});

test('Electron 打包产物或运行时的 ELECTRON_RUN_AS_NODE 能力验证（存在 Electron 时）', async t => {
  const electronPath = require('electron');
  const childEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  const output = await new Promise((resolve, reject) => {
    const child = spawn(electronPath, ['-e', 'console.log("ELECTRON_NODE_OK")'], {
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.once('error', reject);
    child.once('exit', code => {
      if (code === 0) resolve(out.trim());
      else reject(new Error(`exit ${code}`));
    });
  });
  assert.equal(output, 'ELECTRON_NODE_OK');
});
