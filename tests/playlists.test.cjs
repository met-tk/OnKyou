'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { LibraryStore } = require('../desktop/library.cjs');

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
