'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { LibraryStore } = require('../desktop/library.cjs');
const { LanServer } = require('../desktop/lan-server.cjs');
const { createPowerController, validShutdownDelaySec, sanitizeShutdownDelaySec } = require('../desktop/power.cjs');
const { prepareStorage } = require('../desktop/storage.cjs');
const { SyncDaemonClient } = require('../desktop/sync-client.cjs');

async function request(status, pathname, { method = 'GET', token, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body));
    const req = https.request({
      hostname: status.host,
      port: status.port,
      path: pathname,
      method,
      rejectUnauthorized: false,
      headers: {
        ...headers,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(payload !== undefined && !headers['Content-Type'] ? { 'Content-Type': 'application/json' } : {}),
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

test('power.cjs：参数校验、延迟关机幂等、取消与 Windows 错误码处理', async () => {
  assert.equal(validShutdownDelaySec(15), true);
  assert.equal(validShutdownDelaySec(60), true);
  assert.equal(validShutdownDelaySec(600), true);
  assert.equal(validShutdownDelaySec(0), false);
  assert.equal(validShutdownDelaySec(14), false);
  assert.equal(validShutdownDelaySec(601), false);
  assert.equal(validShutdownDelaySec(60.5), false);
  assert.equal(sanitizeShutdownDelaySec(0), 60);
  assert.equal(sanitizeShutdownDelaySec(120), 120);

  let clock = 1_700_000_000_000;
  const calls = [];
  const power = createPowerController({
    platform: 'win32',
    now: () => clock,
    runShutdown: async args => {
      calls.push(args);
      return { stdout: '', stderr: '' };
    },
  });

  const first = await power.scheduleShutdown({ delaySec: 90, deviceName: 'Pixel 9\r\nTest' });
  assert.equal(first.pending, true);
  assert.equal(first.alreadyScheduled, false);
  assert.equal(first.delaySec, 90);
  assert.equal(first.remainingSec, 90);
  assert.equal(first.requestedBy, 'Pixel 9Test');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 4), ['/s', '/t', '90', '/c']);
  assert.ok(!calls[0].includes('/f'));
  assert.ok(!calls[0][4].includes('Pixel'));

  // 重复触发时幂等返回既有计划，不重复调用系统命令。
  clock += 10_000;
  const second = await power.scheduleShutdown({ delaySec: 30, deviceName: 'Other' });
  assert.equal(second.alreadyScheduled, true);
  assert.equal(second.remainingSec, 80);
  assert.equal(calls.length, 1);

  const cancelled = await power.cancelShutdown();
  assert.equal(cancelled.pending, false);
  assert.equal(cancelled.cancelled, true);
  assert.deepEqual(calls[1], ['/a']);

  // Windows 返回 1116（无进行中的关机计划）时应幂等清空而不报错。
  const noActivePower = createPowerController({
    platform: 'win32',
    runShutdown: async () => {
      const err = new Error('no shutdown in progress');
      err.code = 1116;
      throw err;
    },
  });
  const idleCancel = await noActivePower.cancelShutdown();
  assert.equal(idleCancel.pending, false);
  assert.equal(idleCancel.cancelled, false);

  // Windows 返回 1190（已有系统关机计划）时应返回 409 冲突。
  const conflictPower = createPowerController({
    platform: 'win32',
    runShutdown: async () => {
      const err = new Error('already scheduled');
      err.code = 1190;
      throw err;
    },
  });
  await assert.rejects(
    () => conflictPower.scheduleShutdown({ delaySec: 60 }),
    error => error && error.status === 409,
  );

  // 非 Windows 平台应返回 501。
  const linuxPower = createPowerController({ platform: 'linux' });
  assert.equal(linuxPower.supported, false);
  await assert.rejects(
    () => linuxPower.scheduleShutdown({ delaySec: 60 }),
    error => error && error.status === 501,
  );
});

test('LAN 远程关机路由：默认拒绝、授权关机强制电脑端延迟、取消、限流与设置校验', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-power-test-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    await fs.rm(dir, { recursive: true, force: true });
  });

  const dataDir = path.join(dir, 'data');
  const library = new LibraryStore(dataDir);
  await library.init();
  assert.equal(library.getLibrary().settings.remoteShutdownEnabled, false);
  assert.equal(library.getLibrary().settings.remoteShutdownDelaySec, 60);

  await assert.rejects(() => library.saveSettings({ remoteShutdownEnabled: 'yes' }));
  await assert.rejects(() => library.saveSettings({ remoteShutdownDelaySec: 0 }));
  await assert.rejects(() => library.saveSettings({ remoteShutdownDelaySec: 999 }));

  let clock = 1_700_000_000_000;
  const commands = [];
  const powerController = createPowerController({
    platform: 'win32',
    now: () => clock,
    runShutdown: async args => {
      commands.push(args);
      return { stdout: '', stderr: '' };
    },
  });

  const server = new LanServer(library, dataDir, { powerController });
  t.after(() => server.stop());
  const status = await server.start({ host: '127.0.0.1', port: 0, discovery: false });
  const pairing = server.createPairing();
  const pairedRes = await request(status, '/v1/pair', { method: 'POST', body: { code: pairing.code, deviceName: 'Mi Phone' } });
  assert.equal(pairedRes.status, 200);
  const { token } = JSON.parse(pairedRes.body);

  // 未授权访问返回 401。
  assert.equal((await request(status, '/v1/power/status')).status, 401);
  assert.equal((await request(status, '/v1/power/shutdown', { method: 'POST' })).status, 401);

  // 默认关闭时 status 报告 disabled，shutdown 与 cancel 均返回 403。
  const initPower = await request(status, '/v1/power/status', { token });
  assert.equal(initPower.status, 200);
  const initJson = JSON.parse(initPower.body);
  assert.equal(initJson.supported, true);
  assert.equal(initJson.enabled, false);
  assert.equal(initJson.delaySec, 60);
  assert.equal(initJson.pending, false);

  assert.equal((await request(status, '/v1/power/shutdown', { method: 'POST', token, body: {} })).status, 403);
  assert.equal((await request(status, '/v1/power/cancel', { method: 'POST', token, body: {} })).status, 403);
  assert.equal(commands.length, 0);

  // 开启远程关机权限并设置 120 秒延迟。
  await library.saveSettings({ remoteShutdownEnabled: true, remoteShutdownDelaySec: 120 });

  // 即使客户端故意传 delaySec: 0，服务端仍强制使用电脑端配置的 120 秒。
  const triggerRes = await request(status, '/v1/power/shutdown', { method: 'POST', token, body: { delaySec: 0 } });
  assert.equal(triggerRes.status, 200);
  const triggerJson = JSON.parse(triggerRes.body);
  assert.equal(triggerJson.pending, true);
  assert.equal(triggerJson.delaySec, 120);
  assert.equal(triggerJson.remainingSec, 120);
  assert.equal(triggerJson.alreadyScheduled, false);
  assert.equal(triggerJson.requestedBy, 'Mi Phone');
  assert.equal(commands.length, 1);
  assert.deepEqual(commands[0].slice(0, 3), ['/s', '/t', '120']);

  // 即使在电脑端立刻关闭总开关，在关机倒计时尚未结束前仍允许取消已安排的关机。
  await library.saveSettings({ remoteShutdownEnabled: false });
  const cancelRes = await request(status, '/v1/power/cancel', { method: 'POST', token, body: {} });
  assert.equal(cancelRes.status, 200);
  const cancelJson = JSON.parse(cancelRes.body);
  assert.equal(cancelJson.pending, false);
  assert.equal(cancelJson.cancelled, true);
  assert.deepEqual(commands[1], ['/a']);

  // 取消完毕后，总开关仍处于关闭状态，再次调用取消或关机应拒绝 403。
  assert.equal((await request(status, '/v1/power/cancel', { method: 'POST', token, body: {} })).status, 403);

  // 速率限制：连续超过 10 次 power 写请求应返回 429。
  let rateLimited = false;
  for (let i = 0; i < 12; i += 1) {
    const res = await request(status, '/v1/power/shutdown', { method: 'POST', token, body: {} });
    if (res.status === 429) {
      rateLimited = true;
      break;
    }
  }
  assert.equal(rateLimited, true);
});

test('同步守护进程：远程关机配置热刷新与状态透出', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-daemon-power-'));
  const dataDir = path.join(dir, 'data');
  prepareStorage({
    packaged: false,
    executable: process.execPath,
    projectRoot: dir,
    testMode: true,
    override: dataDir,
  });

  const library = new LibraryStore(dataDir);
  await library.init();
  await library.saveSettings({ backgroundSync: true, lanHost: '127.0.0.1' });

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

  const status1 = await client.ensureRunning({ host: '127.0.0.1' });
  assert.equal(status1.powerStatus.enabled, false);
  assert.equal(status1.powerStatus.delaySec, 60);

  const pairing = await client.createPairing();
  const paired = await request(status1.lanStatus, '/v1/pair', {
    method: 'POST',
    body: { code: pairing.code, deviceName: 'DaemonPhone' },
  });
  assert.equal(paired.status, 200);
  const { token } = JSON.parse(paired.body);

  await library.saveSettings({ remoteShutdownEnabled: true, remoteShutdownDelaySec: 300 });
  await client.notifyLibraryChanged();

  const status2 = await client.getStatus();
  assert.equal(status2.powerStatus.enabled, true);
  assert.equal(status2.powerStatus.delaySec, 300);

  const lanPower = await request(status2.lanStatus, '/v1/power/status', { token });
  assert.equal(lanPower.status, 200);
  const body = JSON.parse(lanPower.body);
  assert.equal(body.enabled, true);
  assert.equal(body.delaySec, 300);

  // 回归验证：桌面端关闭远程关机权限后，即使移动端先触发了播放列表写入，守护进程仍立即同步关闭权限。
  await library.saveSettings({ remoteShutdownEnabled: false });
  const plRes = await request(status2.lanStatus, '/v1/playlists', {
    method: 'POST',
    token,
    body: { name: '并发权限同步验证' },
  });
  assert.equal(plRes.status, 200);

  const afterDisable = await request(status2.lanStatus, '/v1/power/status', { token });
  assert.equal(afterDisable.status, 200);
  assert.equal(JSON.parse(afterDisable.body).enabled, false);
  const blockedShutdown = await request(status2.lanStatus, '/v1/power/shutdown', {
    method: 'POST',
    token,
    body: {},
  });
  assert.equal(blockedShutdown.status, 403);
});
