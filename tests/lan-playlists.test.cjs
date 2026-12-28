'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { LibraryStore } = require('../desktop/library.cjs');
const { LanServer } = require('../desktop/lan-server.cjs');

async function request(status, pathname, { method = 'GET', token, body, rawBody, headers = {} } = {}) {
  const payload = rawBody !== undefined ? rawBody : (body !== undefined ? JSON.stringify(body) : undefined);
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: status.host,
      port: status.port,
      path: pathname,
      method,
      rejectUnauthorized: false,
      headers: {
        ...headers,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(payload !== undefined && !('Content-Type' in headers) ? { 'Content-Type': 'application/json' } : {}),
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

test('cleanCopyValue 去除标签井号、CV 前缀和社团前缀', async () => {
  const { cleanCopyValue } = await import(pathToFileURL(path.resolve(__dirname, '..', 'shared', 'copyText.ts')).href);

  assert.equal(cleanCopyValue('tag', '#耳语'), '耳语');
  assert.equal(cleanCopyValue('tag', '＃ 治愈'), '治愈');
  assert.equal(cleanCopyValue('tag', '  ##催眠  '), '催眠');
  assert.equal(cleanCopyValue('cv', 'CV 花咲'), '花咲');
  assert.equal(cleanCopyValue('cv', 'CV: 花咲'), '花咲');
  assert.equal(cleanCopyValue('cv', 'CV. 花咲'), '花咲');
  assert.equal(cleanCopyValue('cv', 'cv：花咲'), '花咲');
  assert.equal(cleanCopyValue('cv', 'ｃｖ・花咲'), '花咲');
  assert.equal(cleanCopyValue('cv', '#CV: 花咲'), '花咲');
  assert.equal(cleanCopyValue('circle', '社团 夜风'), '夜风');
  assert.equal(cleanCopyValue('circle', '社团：夜风'), '夜风');
  assert.equal(cleanCopyValue('circle', 'サークル: 夜风'), '夜风');
  assert.equal(cleanCopyValue('circle', '夜风工房'), '夜风工房');
  assert.equal(cleanCopyValue('tag', '   '), '');
});

test('readOnly LibraryStore.playlistMutate 仅修改 playlists 且保留 scanId 与其他字段', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-playlist-mutate-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const root = path.join(dir, 'media');
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(path.join(root, 'RJ123456'), { recursive: true });
  await fs.writeFile(path.join(root, 'RJ123456', '01.wav'), 'audio');

  const writer = new LibraryStore(dataDir);
  await writer.init();
  const lib = await writer.addRoot(root);
  const workId = lib.works[0].id;
  const beforeDisk = JSON.parse(await fs.readFile(writer.stateFile, 'utf8'));

  const reader = new LibraryStore(dataDir, { readOnly: true });
  await reader.init();
  await assert.rejects(reader.saveSettings({ volume: 0.2 }), /只读/);
  await assert.rejects(reader.createPlaylist('被拦截'), /只读/);

  const created = await reader.playlistMutate({ type: 'create', name: '助眠收藏' });
  assert.equal(created.playlists.length, 1);
  const playlistId = created.playlists[0].id;
  assert.equal(created.playlists[0].name, '助眠收藏');

  await assert.rejects(reader.playlistMutate({ type: 'create', name: '助眠收藏' }), err => err.status === 409);
  await assert.rejects(reader.playlistMutate({ type: 'create', name: '   ' }), err => err.status === 400);
  await assert.rejects(reader.playlistMutate({ type: 'rename', id: 'bad id!', name: 'x' }), err => err.status === 400);
  await assert.rejects(reader.playlistMutate({ type: 'rename', id: 'missing-id', name: 'x' }), err => err.status === 404);

  const renamed = await reader.playlistMutate({ type: 'rename', id: playlistId, name: '睡前精选' });
  assert.equal(renamed.playlists[0].name, '睡前精选');

  await assert.rejects(reader.playlistMutate({ type: 'addWorks', id: playlistId, workIds: [] }), err => err.status === 400);
  await assert.rejects(reader.playlistMutate({ type: 'addWorks', id: playlistId, workIds: ['000000000000000000000000'] }), err => err.status === 404);
  const added = await reader.playlistMutate({ type: 'addWorks', id: playlistId, workIds: [workId, workId] });
  assert.deepEqual(added.playlists[0].workIds, [workId]);

  await assert.rejects(reader.playlistMutate({ type: 'removeWork', id: playlistId, workId: 'not-hex' }), err => err.status === 400);
  const removed = await reader.playlistMutate({ type: 'removeWork', id: playlistId, workId });
  assert.deepEqual(removed.playlists[0].workIds, []);

  const afterDisk = JSON.parse(await fs.readFile(writer.stateFile, 'utf8'));
  assert.equal(afterDisk.scanId, beforeDisk.scanId);
  assert.deepEqual(afterDisk.roots, beforeDisk.roots);
  assert.deepEqual(afterDisk.works, beforeDisk.works);
  assert.deepEqual(afterDisk.settings, beforeDisk.settings);
  assert.equal(afterDisk.playlists.length, 1);

  const deleted = await reader.playlistMutate({ type: 'delete', id: playlistId });
  assert.equal(deleted.playlists.length, 0);
  await assert.rejects(reader.playlistMutate({ type: 'delete', id: playlistId }), err => err.status === 404);
});

test('LAN /v1/playlists 接口鉴权、来源拦截、CRUD 与只读边界', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-lan-playlist-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const root = path.join(dir, 'media');
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(path.join(root, 'RJ654321'), { recursive: true });
  await fs.writeFile(path.join(root, 'RJ654321', '01.wav'), 'audio');

  const writer = new LibraryStore(dataDir);
  await writer.init();
  const workId = (await writer.addRoot(root)).works[0].id;

  const daemonLibrary = new LibraryStore(dataDir, { readOnly: true });
  await daemonLibrary.init();
  const server = new LanServer(daemonLibrary, dataDir);
  t.after(() => server.stop());
  const status = await server.start({ host: '127.0.0.1', port: 0 });
  const pairing = server.createPairing();
  const paired = await request(status, '/v1/pair', { method: 'POST', body: { code: pairing.code, deviceName: 'Android' } });
  const { token } = JSON.parse(paired.body);

  // 未鉴权 / 携带 Origin / 非播放列表写请求
  assert.equal((await request(status, '/v1/playlists', { method: 'POST', body: { name: 'A' } })).status, 401);
  assert.equal((await request(status, '/v1/playlists', { method: 'POST', token, body: { name: 'A' }, headers: { Origin: 'https://evil.example' } })).status, 421);
  assert.equal((await request(status, '/v1/library', { method: 'POST', token, body: {} })).status, 405);
  assert.equal((await request(status, '/v1/playlists', { method: 'GET', token })).status, 405);

  // 创建
  const createRes = await request(status, '/v1/playlists', { method: 'POST', token, body: { name: '夜间' } });
  assert.equal(createRes.status, 200);
  const created = JSON.parse(createRes.body);
  assert.equal(created.playlists.length, 1);
  assert.match(created.revision, /^[0-9a-f]{24}$/);
  assert.equal(createRes.headers.etag, `"${created.revision}"`);
  const playlistId = created.playlists[0].id;

  // 同名冲突与非法 JSON
  assert.equal((await request(status, '/v1/playlists', { method: 'POST', token, body: { name: '夜间' } })).status, 409);
  assert.equal((await request(status, '/v1/playlists', { method: 'POST', token, rawBody: '{bad', headers: { 'Content-Type': 'application/json' } })).status, 400);

  // 重命名与不支持方法
  const renameRes = await request(status, `/v1/playlists/${playlistId}`, { method: 'PATCH', token, body: { name: '雨夜' } });
  assert.equal(renameRes.status, 200);
  assert.equal(JSON.parse(renameRes.body).playlists[0].name, '雨夜');
  assert.equal((await request(status, `/v1/playlists/${playlistId}`, { method: 'PUT', token, body: { name: 'x' } })).status, 405);
  assert.equal((await request(status, `/v1/playlists/${playlistId}/bad`, { method: 'POST', token, body: {} })).status, 405);

  // 加入与移出作品
  assert.equal((await request(status, `/v1/playlists/${playlistId}/works`, { method: 'POST', token, body: {} })).status, 400);
  assert.equal((await request(status, `/v1/playlists/${playlistId}/works`, { method: 'POST', token, body: { workIds: ['000000000000000000000000'] } })).status, 404);
  const addRes = await request(status, `/v1/playlists/${playlistId}/works`, { method: 'POST', token, body: { workIds: [workId, workId] } });
  assert.equal(addRes.status, 200);
  assert.deepEqual(JSON.parse(addRes.body).playlists[0].workIds, [workId]);

  const removeRes = await request(status, `/v1/playlists/${playlistId}/works/${workId}`, { method: 'DELETE', token });
  assert.equal(removeRes.status, 200);
  assert.deepEqual(JSON.parse(removeRes.body).playlists[0].workIds, []);

  // 单独 workId 形式兼容
  const addSingle = await request(status, `/v1/playlists/${playlistId}/works`, { method: 'POST', token, body: { workId } });
  assert.equal(addSingle.status, 200);
  assert.deepEqual(JSON.parse(addSingle.body).playlists[0].workIds, [workId]);

  // GET /v1/library 同步可见，并下发脱敏母文件夹列表（不含磁盘路径）与作品 rootId
  const libRes = await request(status, '/v1/library', { token });
  assert.equal(libRes.status, 200);
  const libPayload = JSON.parse(libRes.body);
  assert.deepEqual(libPayload.playlists[0].workIds, [workId]);
  assert.equal(Array.isArray(libPayload.roots), true);
  assert.equal(libPayload.roots.length, 1);
  assert.equal(libPayload.roots[0].name, path.basename(root));
  assert.equal('path' in libPayload.roots[0], false);
  assert.equal(libPayload.works[0].rootId, libPayload.roots[0].id);

  // 删除
  const delRes = await request(status, `/v1/playlists/${playlistId}`, { method: 'DELETE', token });
  assert.equal(delRes.status, 200);
  assert.equal(JSON.parse(delRes.body).playlists.length, 0);
  assert.equal((await request(status, `/v1/playlists/${playlistId}`, { method: 'DELETE', token })).status, 404);

  // 格式非法 workId 返回 400；大写 workId DELETE 正常兼容；超体量请求返回 413
  const p2 = JSON.parse((await request(status, '/v1/playlists', { method: 'POST', token, body: { name: '边界' } })).body).playlists[0].id;
  assert.equal((await request(status, `/v1/playlists/${p2}/works`, { method: 'POST', token, body: { workIds: ['not-hex'] } })).status, 400);
  assert.equal((await request(status, `/v1/playlists/${p2}/works`, { method: 'POST', token, body: { workIds: [workId.toUpperCase()] } })).status, 200);
  assert.equal((await request(status, `/v1/playlists/${p2}/works/${workId.toUpperCase()}`, { method: 'DELETE', token })).status, 200);
  const oversized = JSON.stringify({ workIds: Array.from({ length: 6500 }, () => workId) });
  assert.equal((await request(status, `/v1/playlists/${p2}/works`, { method: 'POST', token, rawBody: oversized, headers: { 'Content-Type': 'application/json' } })).status, 413);
});

test('跨实例写盘互斥：桌面 persist 保留手机端并发新建的播放列表并回调通知', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-concurrent-playlist-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const root = path.join(dir, 'media');
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(path.join(root, 'RJ999999'), { recursive: true });
  await fs.writeFile(path.join(root, 'RJ999999', '01.wav'), 'audio');

  let externalNotified = 0;
  let daemonWritten = 0;
  const desktop = new LibraryStore(dataDir, { onExternalPlaylists: () => { externalNotified += 1; } });
  await desktop.init();
  await desktop.addRoot(root);

  const daemon = new LibraryStore(dataDir, { readOnly: true, onStateWritten: () => { daemonWritten += 1; } });
  await daemon.init();

  // 并发执行：daemon 写播放列表 + desktop 写 settings
  await Promise.all([
    daemon.playlistMutate({ type: 'create', name: '并发列表' }),
    desktop.saveSettings({ volume: 0.42 }),
  ]);

  // 即使 desktop 尚未 reloadFromDisk，再次 persist 也应保留并同步 daemon 的播放列表
  await desktop.saveSettings({ volume: 0.55 });
  const disk = JSON.parse(await fs.readFile(desktop.stateFile, 'utf8'));
  assert.equal(disk.settings.volume, 0.55);
  assert.equal(disk.playlists.length, 1);
  assert.equal(disk.playlists[0].name, '并发列表');
  assert.equal(desktop.getLibrary().playlists.length, 1);
  assert.ok(daemonWritten >= 1);
  assert.ok(externalNotified >= 1);
  // 锁文件应在完成后清理干净
  await assert.rejects(fs.access(desktop.lockFile), { code: 'ENOENT' });

  // 验证陈旧 reloadFromDisk 不会回退较新的 stateVersion
  const prevReadFile = fs.readFile;
  const origPlaylists = daemon.getLibrary().playlists;
  assert.equal(origPlaylists.length, 1);
  const fspMod = require('node:fs/promises');
  const realReadFile = fspMod.readFile;
  let intercepted = false;
  fspMod.readFile = async (...args) => {
    const res = await realReadFile(...args);
    if (!intercepted && String(args[0]) === daemon.stateFile) {
      intercepted = true;
      await daemon.playlistMutate({ type: 'create', name: '新列表' });
    }
    return res;
  };
  try {
    await daemon.reloadFromDisk();
  } finally {
    fspMod.readFile = realReadFile;
  }
  assert.equal(daemon.getLibrary().playlists.length, 2);
  void prevReadFile;
});

test('桌面重扫发生作品迁移认领时，persist 保留手机端并发新建/编辑的播放列表并同步重映射搬迁 ID', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-relocate-merge-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const rootA = path.join(dir, 'rootA');
  const rootB = path.join(dir, 'rootB');
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(path.join(rootA, '搬迁作品'), { recursive: true });
  await fs.mkdir(rootB, { recursive: true });
  await fs.writeFile(path.join(rootA, '搬迁作品', '01.wav'), 'unique-relocate-merge-audio');

  let notified = 0;
  const desktop = new LibraryStore(dataDir, { onExternalPlaylists: () => { notified += 1; } });
  await desktop.init();
  await desktop.addRoot(rootA);
  await desktop.addRoot(rootB);
  const oldWorkId = desktop.getLibrary().works[0].id;

  // 模拟手机端在桌面扫描期间通过只读 daemon 新建播放列表并加入旧作品 ID
  const daemon = new LibraryStore(dataDir, { readOnly: true });
  await daemon.init();
  const created = await daemon.playlistMutate({ type: 'create', name: '手机端新建' });
  const mobilePlId = created.playlists[0].id;
  await daemon.playlistMutate({ type: 'addWorks', id: mobilePlId, workIds: [oldWorkId] });

  // 桌面此时内存里还没有 mobilePlId；外部移动文件夹后触发 rescan
  await fs.rename(path.join(rootA, '搬迁作品'), path.join(rootB, '搬迁后的目录'));
  const lib = await desktop.rescan();
  const newWorkId = lib.works[0].id;
  assert.notEqual(newWorkId, oldWorkId);
  assert.equal(lib.playlists.length, 1);
  assert.equal(lib.playlists[0].name, '手机端新建');
  assert.deepEqual(lib.playlists[0].workIds, [newWorkId]);
  assert.ok(notified >= 1);
});
