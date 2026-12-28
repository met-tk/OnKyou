'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const fs = require('node:fs/promises');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { LibraryStore } = require('../desktop/library.cjs');
const { LanServer, getHosts, isVirtualInterfaceName, sanitizeLogText } = require('../desktop/lan-server.cjs');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');

async function request(status, pathname, { method = 'GET', token, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: status.host, port: status.port, path: pathname, method, rejectUnauthorized: false, headers: { ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) } }, res => {
      const chunks = [];
      const cert = res.socket.getPeerCertificate(true);
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), cert }));
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

test('LAN 服务的配对、只读目录、媒体 Range、撤销和身份持久化', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-lan-test-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('onkyou-lan-test-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const root = path.join(directory, '音声');
  await fs.mkdir(path.join(root, 'RJ123456', 'WAV'), { recursive: true });
  await fs.writeFile(path.join(root, 'RJ123456', 'WAV', '01.wav'), '0123456789');
  await fs.writeFile(path.join(root, 'RJ123456', 'WAV', '01.lrc'), '[00:01.00]局域网字幕');
  await fs.writeFile(path.join(root, 'RJ123456', 'clip.mp4'), 'abcdefghij');
  await fs.writeFile(path.join(root, 'RJ123456', 'cover.png'), PNG);
  await fs.writeFile(path.join(root, 'RJ123456', 'bonus.jfif'), PNG);
  await fs.writeFile(path.join(root, 'RJ123456', 'readme.txt'), 'private');
  const dataDir = path.join(directory, 'data');
  const thumbBytes = Buffer.from('gallery-jpeg-thumb');
  const library = new LibraryStore(dataDir, { createThumbnail: async () => thumbBytes });
  await library.init();
  const work = (await library.addRoot(root)).works[0];
  const server = new LanServer(library, dataDir);
  t.after(() => server.stop());
  const status = await server.start({ host: '127.0.0.1', port: 0 });
  assert.equal(status.active, true);
  assert.equal(status.deviceCount, 0);
  assert.match(status.fingerprint, /^[0-9a-f]{64}$/);
  const pairing = server.createPairing();
  assert.match(pairing.url, /^onkyou:\/\/pair\?host=127\.0\.0\.1&port=\d+&fingerprint=[0-9a-f]{64}&code=\d{8}$/);
  assert.equal((await request(status, '/v1/library')).status, 401);
  assert.equal((await request(status, '/v1/pair', { method: 'POST', body: { code: '00000000', deviceName: 'Phone' } })).status, 403);
  const paired = await request(status, '/v1/pair', { method: 'POST', body: { code: pairing.code, deviceName: 'Android' } });
  assert.equal(paired.status, 200);
  const { token, deviceId } = JSON.parse(paired.body);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(crypto.createHash('sha256').update(paired.cert.raw).digest('hex'), status.fingerprint);
  assert.equal(new crypto.X509Certificate(paired.cert.raw).checkIP('127.0.0.1'), '127.0.0.1');
  assert.equal((await request(status, '/v1/pair', { method: 'POST', body: { code: pairing.code, deviceName: 'Replay' } })).status, 403);
  const response = await request(status, '/v1/library', { token });
  assert.equal(response.status, 200);
  const catalogue = JSON.parse(response.body);
  assert.equal(catalogue.works[0].id, work.id);
  assert.equal(catalogue.works[0].coverUrl, `/v1/works/${work.id}/cover`);
  assert.equal(catalogue.works[0].videoCount, 1);
  assert.equal(catalogue.works[0].path, undefined);
  assert.equal(catalogue.works[0].rootId, work.rootId);
  assert.deepEqual(catalogue.roots, [{ id: work.rootId, name: '音声' }]);
  assert.equal(catalogue.roots[0].path, undefined);
  assert.equal(catalogue.settings, undefined);
  assert.ok(!response.body.toString().includes(directory));
  assert.equal((await request(status, '/v1/library', { token, headers: { 'If-None-Match': response.headers.etag } })).status, 304);
  const entries = JSON.parse((await request(status, `/v1/works/${work.id}/entries`, { token })).body).entries;
  const track = entries.find(item => item.type === 'audio');
  const video = entries.find(item => item.type === 'video');
  const jfif = entries.find(item => item.path === 'bonus.jfif');
  const subtitle = entries.find(item => item.path === 'WAV/01.lrc');
  const readme = entries.find(item => item.path === 'readme.txt');
  assert.equal(track.path, 'WAV/01.wav');
  assert.equal(track.url, `/v1/works/${work.id}/tracks/${track.id}`);
  assert.equal(jfif.type, 'image');
  assert.equal(jfif.url, `/v1/works/${work.id}/images/${jfif.id}`);
  assert.equal((await request(status, `${jfif.url}/thumb`)).status, 401);
  const jfifOrig = await request(status, jfif.url, { token });
  assert.equal(jfifOrig.status, 200);
  assert.equal(jfifOrig.headers['content-type'], 'image/jpeg');
  assert.deepEqual(jfifOrig.body, PNG);
  const jfifThumb = await request(status, `${jfif.url}/thumb`, { token });
  assert.equal(jfifThumb.status, 200);
  assert.equal(jfifThumb.headers['content-type'], 'image/jpeg');
  assert.deepEqual(jfifThumb.body, thumbBytes);
  assert.equal((await request(status, `/v1/works/${work.id}/images/${readme.id}/thumb`, { token })).status, 404);
  assert.equal(subtitle.url, `/v1/works/${work.id}/subtitles/${subtitle.id}`);
  assert.equal(readme.url, null);
  assert.equal((await request(status, `/v1/works/${work.id}/tracks/${track.id}/subtitles`)).status, 401);
  const trackSubs = JSON.parse((await request(status, `/v1/works/${work.id}/tracks/${track.id}/subtitles`, { token })).body);
  assert.equal(trackSubs.subtitles.length, 1);
  assert.equal(trackSubs.subtitles[0].id, subtitle.id);
  assert.equal(trackSubs.subtitles[0].matched, true);
  assert.equal((await request(status, subtitle.url)).status, 401);
  const subBody = JSON.parse((await request(status, subtitle.url, { token })).body);
  assert.equal(subBody.timed, true);
  assert.deepEqual(subBody.cues, [{ startMs: 1000, endMs: null, text: '局域网字幕' }]);
  assert.equal((await request(status, `/v1/works/${work.id}/subtitles/${readme.id}`, { token })).status, 404);
  assert.equal((await request(status, `/v1/works/${work.id}/subtitles/000000000000000000000000`, { token })).status, 404);
  const audio = await request(status, track.url, { token, headers: { Range: 'bytes=2-5' } });
  assert.equal(audio.status, 206);
  assert.equal(audio.headers['content-range'], 'bytes 2-5/10');
  assert.equal(audio.body.toString(), '2345');
  assert.equal((await request(status, track.url, { method: 'HEAD', token })).headers['content-length'], '10');
  assert.equal(video.url, `/v1/works/${work.id}/videos/${video.id}`);
  assert.equal((await request(status, video.url)).status, 401);
  const clip = await request(status, video.url, { token, headers: { Range: 'bytes=2-5' } });
  assert.equal(clip.status, 206);
  assert.equal(clip.headers['content-type'], 'video/mp4');
  assert.equal(clip.body.toString(), 'cdef');
  assert.equal((await request(status, video.url, { method: 'HEAD', token })).headers['content-length'], '10');
  assert.deepEqual((await request(status, catalogue.works[0].coverUrl, { token })).body, thumbBytes);
  assert.equal((await request(status, `/v1/works/${work.id}/tracks/000000000000000000000000`, { token })).status, 404);
  assert.equal((await request(status, `/v1/works/${work.id}/readme.txt`, { token })).status, 404);
  assert.equal((await request(status, '/v1/library', { method: 'POST', token })).status, 405);
  assert.equal((await request(status, '/v1/library', { token, headers: { Host: 'evil.example' } })).status, 421);
  await server.stop();
  const restarted = new LanServer(library, dataDir);
  t.after(() => restarted.stop());
  const next = await restarted.start({ host: '127.0.0.1', port: 0 });
  assert.equal(next.fingerprint, status.fingerprint);
  assert.equal(next.deviceCount, 1);
  assert.equal((await request(next, '/v1/library', { token })).status, 200);
  await restarted.revokeDevice(deviceId);
  assert.equal((await request(next, '/v1/library', { token })).status, 401);
  assert.ok(getHosts().every(item => typeof item.name === 'string' && typeof item.address === 'string'));
  await restarted.stop();
  assert.equal(restarted.getStatus().active, false);
  await assert.rejects(request(next, '/v1/library', { token }), /ECONNREFUSED|ECONNRESET/);
});

test('未完成 TLS 握手的 TCP 连接不会阻止停止服务', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-lan-stop-test-'));
  const server = new LanServer({}, directory);
  t.after(async () => {
    await server.stop();
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const status = await server.start({ host: '127.0.0.1', port: 0 });
  const socket = net.connect(status.port, status.host);
  t.after(() => socket.destroy());
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  let timeout;
  await Promise.race([
    server.stop(),
    new Promise((_resolve, reject) => { timeout = setTimeout(() => reject(new Error('停止服务被未完成的 TLS 握手阻塞')), 2000); }),
  ]).finally(() => clearTimeout(timeout));
  assert.equal(server.getStatus().active, false);
});

test('撤销设备写盘失败时仍保持原授权，重启后不会发生权限反转', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-lan-revoke-test-'));
  const server = new LanServer({}, directory);
  t.after(async () => {
    await server.stop();
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const status = await server.start({ host: '127.0.0.1', port: 0 });
  const pairing = server.createPairing();
  const paired = await request(status, '/v1/pair', { method: 'POST', body: { code: pairing.code, deviceName: 'Android' } });
  const { token, deviceId } = JSON.parse(paired.body);
  const mutate = server.mutateDevices.bind(server);
  server.mutateDevices = async () => { throw new Error('disk full'); };
  await assert.rejects(server.revokeDevice(deviceId), /disk full/);
  assert.equal(server.getStatus().deviceCount, 1);
  assert.equal(server.authenticated({ headers: { authorization: `Bearer ${token}` } }), true);
  server.mutateDevices = mutate;
  await server.stop();
  const restarted = new LanServer({}, directory);
  t.after(() => restarted.stop());
  const next = await restarted.start({ host: '127.0.0.1', port: 0 });
  assert.equal(next.deviceCount, 1);
  assert.equal(restarted.authenticated({ headers: { authorization: `Bearer ${token}` } }), true);
});

test('切换监听模式保留证书指纹与已配对设备；auto 模式拦截恶意 Host 与未授权 UDP 探测', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-lan-persist-test-'));
  const dataDir = path.join(directory, 'data');
  const library = new LibraryStore(dataDir);
  await library.init();
  const server = new LanServer(library, dataDir);
  t.after(async () => {
    await server.stop();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const first = await server.start({ host: '127.0.0.1', port: 0, discoveryPort: 0 });
  const pairing = server.createPairing();
  const paired = await request(first, '/v1/pair', { method: 'POST', body: { code: pairing.code, deviceName: 'Android' } });
  const { token } = JSON.parse(paired.body);
  await server.stop();

  const switched = new LanServer(library, dataDir);
  t.after(() => switched.stop());
  const next = await switched.start({ host: 'auto', port: 0, discoveryPort: 0 });
  assert.equal(next.fingerprint, first.fingerprint);
  assert.equal(next.deviceCount, 1);
  assert.equal(next.mode, 'auto');
  assert.equal((await request({ host: '127.0.0.1', port: next.port }, '/v1/library', { token })).status, 200);
  assert.equal((await request({ host: '127.0.0.1', port: next.port }, '/v1/library', { token, headers: { Host: 'evil.example' } })).status, 421);

  const discoveryPort = switched.discoveryPort();
  assert.ok(Number.isInteger(discoveryPort) && discoveryPort > 0);
  const udp = dgram.createSocket('udp4');
  t.after(() => new Promise(resolve => { try { udp.close(resolve); } catch { resolve(); } }));
  await new Promise(resolve => udp.bind(0, '127.0.0.1', resolve));

  const badProbe = Buffer.from(JSON.stringify({ type: 'onkyou-discover', fingerprint: '0'.repeat(64) }));
  const gotBadReply = await new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), 200);
    udp.once('message', () => { clearTimeout(timer); resolve(true); });
    udp.send(badProbe, discoveryPort, '127.0.0.1');
  });
  assert.equal(gotBadReply, false);

  const goodProbe = Buffer.from(JSON.stringify({ type: 'onkyou-discover', fingerprint: next.fingerprint }));
  const reply = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('UDP 发现超时')), 1500);
    udp.once('message', message => {
      clearTimeout(timer);
      resolve(JSON.parse(message.toString('utf8')));
    });
    udp.send(goodProbe, discoveryPort, '127.0.0.1');
  });
  assert.equal(reply.type, 'onkyou-here');
  assert.equal(reply.port, next.port);
  assert.equal(reply.fingerprint, next.fingerprint);
});

test('虚拟网卡识别、脱敏诊断日志与无返回克隆的只读重载', async t => {
  assert.equal(isVirtualInterfaceName('Karing TUN Network Adapter'), true);
  assert.equal(isVirtualInterfaceName('Clash Meta'), true);
  assert.equal(isVirtualInterfaceName('WireGuard Tunnel'), true);
  assert.equal(isVirtualInterfaceName('vEthernet (WSL)'), true);
  assert.equal(isVirtualInterfaceName('以太网'), false);
  assert.equal(isVirtualInterfaceName('WLAN'), false);
  assert.ok(!sanitizeLogText("ENOENT: open 'D:\\My Voice Library\\RJ123456\\track 01.wav'").includes('Voice Library'));
  assert.ok(!sanitizeLogText('EACCES \\\\server\\share\\secret folder\\a.wav').includes('secret folder'));
  assert.ok(!sanitizeLogText('Bearer abcdef1234567890').includes('abcdef1234567890'));

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-lan-log-test-'));
  const dataDir = path.join(directory, 'data');
  const library = new LibraryStore(dataDir);
  await library.init();
  assert.equal(await library.reloadFromDisk({ returnLibrary: false }), null);

  const logs = [];
  const server = new LanServer(library, dataDir, { onLog: entry => logs.push(entry) });
  t.after(async () => {
    await server.stop();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const status = await server.start({ host: '127.0.0.1', port: 0, discovery: false });
  const pairing = server.createPairing();
  const paired = await request(status, '/v1/pair', { method: 'POST', body: { code: pairing.code, deviceName: 'LogPhone' } });
  const { token } = JSON.parse(paired.body);
  assert.equal((await request(status, '/v1/works/000000000000000000000000/entries', { token })).status, 404);
  await server.stop();

  const serialized = JSON.stringify(logs);
  assert.ok(logs.some(item => item.event === 'lan.start'));
  assert.ok(logs.some(item => item.event === 'http.error' && item.status === 404));
  assert.ok(logs.some(item => item.event === 'lan.stop'));
  assert.ok(!serialized.includes(token), '诊断日志不得包含原始 Bearer 令牌');
  assert.ok(!serialized.includes(pairing.code), '诊断日志不得包含配对码');
});
