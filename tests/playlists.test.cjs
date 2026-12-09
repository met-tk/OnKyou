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
