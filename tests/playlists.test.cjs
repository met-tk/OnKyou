'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { LibraryStore, atomicReplaceFile } = require('../desktop/library.cjs');

test('自建播放列表只存作品索引，移除和重新加入音声源后仍可恢复', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-playlist-test-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('onkyou-playlist-test-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const source = path.join(directory, 'library');
  const workFolder = path.join(source, 'RJ123456');
  const audio = path.join(workFolder, '01.mp3');
  const data = path.join(directory, 'app-data');
  await fs.mkdir(workFolder, { recursive: true });
  await fs.writeFile(audio, 'unchanged audio');
  const store = new LibraryStore(data);
  await store.init();
  let library = await store.addRoot(source);
  const workId = library.works[0].id;
  library = await store.createPlaylist('夜间收藏');
  const listId = library.playlists[0].id;
  assert.deepEqual(library.playlists[0].workIds, []);
  library = await store.addWorkToPlaylist(listId, workId);
  assert.deepEqual(library.playlists[0].workIds, [workId]);
  library = await store.addWorkToPlaylist(listId, workId);
  assert.deepEqual(library.playlists[0].workIds, [workId]);
  await store.rescan();
  library = await store.removeRoot(library.roots[0].id);
  assert.equal(library.works.length, 0);
  assert.deepEqual(library.playlists[0].workIds, [workId]);
  const restored = new LibraryStore(data);
  library = await restored.init();
  assert.deepEqual(library.playlists[0].workIds, [workId]);
  library = await restored.addRoot(source);
  assert.equal(library.works[0].id, workId);
  assert.deepEqual(library.playlists[0].workIds, [workId]);
  library = await restored.renamePlaylist(listId, '雨天');
  assert.equal(library.playlists[0].name, '雨天');
  library = await restored.removeWorkFromPlaylist(listId, workId);
  assert.deepEqual(library.playlists[0].workIds, []);
  library = await restored.deletePlaylist(listId);
  assert.deepEqual(library.playlists, []);
  assert.equal(await fs.readFile(audio, 'utf8'), 'unchanged audio');
});

test('播放列表名称、唯一性、作品引用和未知列表的错误不会写入配置', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-playlist-test-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('onkyou-playlist-test-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const store = new LibraryStore(path.join(directory, 'data'));
  await store.init();
  await assert.rejects(store.createPlaylist('   '), /播放列表名称/);
  await assert.rejects(store.createPlaylist('A'.repeat(81)), /播放列表名称/);
  await assert.rejects(store.createPlaylist('恶意\n名称'), /播放列表名称/);
  const library = await store.createPlaylist(' 夜雨 ');
  const id = library.playlists[0].id;
  assert.equal(library.playlists[0].name, '夜雨');
  await assert.rejects(store.createPlaylist('夜雨'), /同名/);
  await assert.rejects(store.createPlaylist('夜雨 '), /同名/);
  await assert.rejects(store.addWorkToPlaylist(id, 'missing-work'), /不在音声库/);
  await assert.rejects(store.removeWorkFromPlaylist(id, '../not-id'), /作品索引无效/);
  await assert.rejects(store.renamePlaylist('missing-playlist', '别名'), /播放列表不存在/);
  assert.deepEqual(store.getLibrary().playlists, library.playlists);
  assert.deepEqual(JSON.parse(await fs.readFile(store.stateFile, 'utf8')).playlists, library.playlists);
});

test('批量加入与移出播放列表仅单次落盘，并支持原子校验与 EPERM 重试覆盖兜底', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-playlist-batch-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const source = path.join(directory, 'library');
  await fs.mkdir(path.join(source, 'RJ111111'), { recursive: true });
  await fs.mkdir(path.join(source, 'RJ222222'), { recursive: true });
  await fs.mkdir(path.join(source, 'RJ333333'), { recursive: true });
  await fs.writeFile(path.join(source, 'RJ111111', '01.mp3'), 'a');
  await fs.writeFile(path.join(source, 'RJ222222', '01.mp3'), 'b');
  await fs.writeFile(path.join(source, 'RJ333333', '01.mp3'), 'c');

  const store = new LibraryStore(path.join(directory, 'data'));
  await store.init();
  let lib = await store.addRoot(source);
  const workIds = lib.works.map(w => w.id);
  lib = await store.createPlaylist('批量合集');
  const listId = lib.playlists[0].id;

  let persistCalls = 0;
  const origPersist = store.persist.bind(store);
  store.persist = async () => {
    persistCalls++;
    return origPersist();
  };

  lib = await store.addWorkToPlaylist(listId, [workIds[0], workIds[1], workIds[0], workIds[2]]);
  assert.equal(persistCalls, 1);
  assert.deepEqual(lib.playlists[0].workIds, workIds);

  await assert.rejects(store.addWorkToPlaylist(listId, [workIds[0], 'non-existent']), /不在音声库/);
  assert.equal(persistCalls, 1);

  lib = await store.removeWorkFromPlaylist(listId, [workIds[0], workIds[2]]);
  assert.equal(persistCalls, 2);
  assert.deepEqual(lib.playlists[0].workIds, [workIds[1]]);

  const tmp = path.join(directory, 'src.tmp');
  const dst = path.join(directory, 'target.json');
  await fs.writeFile(dst, 'old', 'utf8');
  await fs.writeFile(tmp, 'transient-new', 'utf8');
  let renameAttempts = 0;
  await atomicReplaceFile(tmp, dst, {
    rename: async (src, target) => {
      renameAttempts++;
      if (renameAttempts < 3) {
        const err = new Error('EPERM: operation not permitted');
        err.code = 'EPERM';
        throw err;
      }
      return fs.rename(src, target);
    },
    copyFile: fs.copyFile,
  });
  assert.equal(renameAttempts, 3);
  assert.equal(await fs.readFile(dst, 'utf8'), 'transient-new');

  const tmpFallback = path.join(directory, 'fallback.tmp');
  await fs.writeFile(tmpFallback, 'copyfile-fallback', 'utf8');
  let copyCalled = false;
  await atomicReplaceFile(tmpFallback, dst, {
    rename: async () => {
      const err = new Error('EPERM: locked');
      err.code = 'EPERM';
      throw err;
    },
    copyFile: async (src, target) => {
      copyCalled = true;
      return fs.copyFile(src, target);
    },
  });
  assert.equal(copyCalled, true);
  assert.equal(await fs.readFile(dst, 'utf8'), 'copyfile-fallback');
});

test('外部移动作品文件夹后重扫：通过指纹缓存自动认领并迁移播放列表、资料、收藏与播放进度', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-relocate-test-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const rootA = path.join(dir, 'rootA');
  const rootB = path.join(dir, 'rootB');
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(path.join(rootA, '无编号原创作品', 'WAV'), { recursive: true });
  await fs.mkdir(path.join(rootA, 'RJ556677 原作名'), { recursive: true });
  await fs.mkdir(rootB, { recursive: true });
  await fs.writeFile(path.join(rootA, '无编号原创作品', 'WAV', '01_track.wav'), 'unique-wav-bytes-alpha');
  await fs.writeFile(path.join(rootA, '无编号原创作品', 'WAV', '02_track.wav'), 'unique-wav-bytes-beta-123');
  await fs.writeFile(path.join(rootA, 'RJ556677 原作名', '01.mp3'), 'mp3-content-556677');

  const store = new LibraryStore(dataDir);
  await store.init();
  await store.addRoot(rootA);
  await store.addRoot(rootB);

  const initialWorks = store.getLibrary().works;
  const noCodeWork = initialWorks.find(w => w.title === '无编号原创作品');
  const rjWork = initialWorks.find(w => w.rjId === 'RJ556677');
  assert.ok(noCodeWork && rjWork);

  // 标记收藏、自定义标题、断点播放进度、加入播放列表，并写入自定义封面
  await store.updateWork(noCodeWork.id, { favorite: true, title: '手写自定义标题' });
  await store.saveSettings({ playback: { workId: noCodeWork.id, trackPath: 'WAV/01_track.wav', currentTime: 42 } });
  const coverSrc = path.join(dir, 'custom.jpg');
  await fs.writeFile(coverSrc, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00]));
  await store.setCover(noCodeWork.id, coverSrc);
  await store.updateWork(rjWork.id, { favorite: true });

  let lib = await store.createPlaylist('常听合集');
  const plId = lib.playlists[0].id;
  await store.addWorkToPlaylist(plId, [noCodeWork.id, rjWork.id]);

  // 确认独立指纹缓存文件已写入
  await fs.access(store.fingerprintCacheFile);

  // 模拟关闭软件后：
  // 1) 无编号作品跨母文件夹移动到 rootB 并彻底改名
  const movedNoCodePath = path.join(rootB, '搬家后的新目录名');
  await fs.rename(path.join(rootA, '无编号原创作品'), movedNoCodePath);
  // 2) 有 RJ 号的作品移动到 rootB，并新增一个音频文件（使内容指纹变化，走唯一 RJ 号兜底）
  const movedRjPath = path.join(rootB, '[社团] RJ556677 新名字');
  await fs.rename(path.join(rootA, 'RJ556677 原作名'), movedRjPath);
  await fs.writeFile(path.join(movedRjPath, '02_bonus.mp3'), 'bonus-track');

  // 新实例冷启动（内存 entries 为空，依赖 work-fingerprint-cache.json）
  const restarted = new LibraryStore(dataDir);
  lib = await restarted.init();
  assert.equal(lib.works.length, 2);

  const foundNoCode = lib.works.find(w => w.path === movedNoCodePath);
  const foundRj = lib.works.find(w => w.path === movedRjPath);
  assert.ok(foundNoCode && foundRj);
  assert.notEqual(foundNoCode.id, noCodeWork.id);
  assert.notEqual(foundRj.id, rjWork.id);

  // 资料、收藏、自定义封面、断点续播与播放列表全部自动迁移且保持顺序
  assert.equal(foundNoCode.title, '手写自定义标题');
  assert.equal(foundNoCode.favorite, true);
  assert.ok(foundNoCode.coverUrl && foundNoCode.coverUrl.includes('onkyou-media://cover/'));
  assert.equal(lib.settings.playback?.workId, foundNoCode.id);
  assert.equal(lib.settings.playback?.currentTime, 42);
  assert.equal(foundRj.favorite, true);
  assert.deepEqual(lib.playlists[0].workIds, [foundNoCode.id, foundRj.id]);

  // 场景 2：两步跨步移动（先移出库并重扫进入 vanished 缓存 -> 再移回另一个根目录重扫）
  const outsidePath = path.join(dir, 'outside_tmp');
  await fs.rename(movedNoCodePath, outsidePath);
  lib = await restarted.rescan();
  assert.equal(lib.works.length, 1);
  // 播放列表旧引用应保留等待认领
  assert.deepEqual(lib.playlists[0].workIds, [foundNoCode.id, foundRj.id]);

  const returnedPath = path.join(rootA, '再次搬回来的目录');
  await fs.rename(outsidePath, returnedPath);
  lib = await restarted.rescan();
  const reFound = lib.works.find(w => w.path === returnedPath);
  assert.ok(reFound);
  assert.equal(reFound.title, '手写自定义标题');
  assert.equal(reFound.favorite, true);
  assert.deepEqual(lib.playlists[0].workIds, [reFound.id, foundRj.id]);

  // 场景 3：手动清理指纹缓存应删除缓存文件且不影响现有作品、收藏与播放列表
  const cleared = await restarted.clearFingerprintCache();
  assert.equal(cleared.cleared, true);
  await assert.rejects(fs.access(restarted.fingerprintCacheFile), { code: 'ENOENT' });
  const afterClear = restarted.getLibrary();
  assert.equal(afterClear.works.length, 2);
  assert.deepEqual(afterClear.playlists[0].workIds, [reFound.id, foundRj.id]);
});

test('历史悬空播放列表 ID 可借由 covers 遗留缓存反查唯一 RJ 编号自动修复', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-legacy-orphan-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const root = path.join(dir, 'media');
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(path.join(root, 'RJ889900 移动后作品'), { recursive: true });
  await fs.writeFile(path.join(root, 'RJ889900 移动后作品', '01.mp3'), 'audio');
  await fs.mkdir(path.join(dataDir, 'covers'), { recursive: true });

  const oldOrphanId = 'abcdef0123456789abcdef01';
  await fs.writeFile(path.join(dataDir, 'covers', `${oldOrphanId}-RJ889900-dlsite.jpg`), 'fake-jpg');

  const store = new LibraryStore(dataDir);
  await store.init();
  let lib = await store.addRoot(root);
  const currentWorkId = lib.works[0].id;
  assert.notEqual(currentWorkId, oldOrphanId);

  // 模拟升级前遗留的悬空播放列表记录（不在 fingerprint cache 中）
  const rawState = JSON.parse(await fs.readFile(store.stateFile, 'utf8'));
  rawState.playlists = [{
    id: '11111111-1111-4111-8111-111111111111',
    name: '历史列表',
    workIds: [oldOrphanId],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }];
  await fs.writeFile(store.stateFile, JSON.stringify(rawState, null, 2), 'utf8');
  await fs.rm(store.fingerprintCacheFile, { force: true });

  const healedStore = new LibraryStore(dataDir);
  lib = await healedStore.init();
  assert.deepEqual(lib.playlists[0].workIds, [currentWorkId]);
});

test('batchSyncMetadata 支持按母文件夹 workIds 范围精准批量匹配并校验非法参数', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-scoped-batch-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const rootA = path.join(dir, 'rootA');
  const rootB = path.join(dir, 'rootB');
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(path.join(rootA, 'RJ101010'), { recursive: true });
  await fs.mkdir(path.join(rootB, 'RJ202020'), { recursive: true });
  await fs.writeFile(path.join(rootA, 'RJ101010', '01.mp3'), 'a');
  await fs.writeFile(path.join(rootB, 'RJ202020', '01.mp3'), 'b');

  const requestedCodes = [];
  const fakeFetch = async url => {
    const u = new URL(url);
    const code = u.searchParams.get('workno') || u.searchParams.get('product_id') || '';
    requestedCodes.push(code);
    return new Response(JSON.stringify([{
      workno: code,
      work_name: `作品 ${code}`,
      maker_name: `社团 ${code}`,
    }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const store = new LibraryStore(dataDir, { fetch: fakeFetch });
  await store.init();
  await store.saveSettings({ organizer: { scraperSleepIntervalMs: 0 } });
  await store.addRoot(rootA);
  await store.addRoot(rootB);

  const works = store.getLibrary().works;
  const workA = works.find(w => w.rjId === 'RJ101010');
  const workB = works.find(w => w.rjId === 'RJ202020');
  assert.ok(workA && workB);

  // 空数组直接返回 0 不发请求
  const emptyRes = await store.batchSyncMetadata(() => {}, []);
  assert.equal(emptyRes.total, 0);
  assert.equal(requestedCodes.length, 0);

  // 非法参数拦截
  await assert.rejects(store.batchSyncMetadata(() => {}, 'invalid'), /作品索引无效/);
  await assert.rejects(store.batchSyncMetadata(() => {}, ['not-hex']), /作品索引无效/);

  // 仅匹配 rootA 的作品，不触碰 rootB
  const scopedRes = await store.batchSyncMetadata(() => {}, [workA.id]);
  assert.equal(scopedRes.total, 1);
  assert.equal(scopedRes.matched, 1);
  assert.deepEqual(requestedCodes, ['RJ101010']);

  const afterWorks = store.getLibrary().works;
  assert.equal(afterWorks.find(w => w.id === workA.id).metadataStatus, 'synced');
  assert.equal(afterWorks.find(w => w.id === workB.id).metadataStatus, 'local');
});
