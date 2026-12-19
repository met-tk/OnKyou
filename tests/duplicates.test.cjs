'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { LibraryStore } = require('../desktop/library.cjs');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');

async function fixture(t, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-dup-test-'));
  const rootA = path.join(directory, 'rootA');
  const rootB = path.join(directory, 'rootB');
  const dataDir = path.join(directory, 'data');
  await fs.mkdir(rootA, { recursive: true });
  await fs.mkdir(rootB, { recursive: true });
  const trashed = [];
  const store = new LibraryStore(dataDir, {
    trashItem: async target => {
      if (options.trashError) throw options.trashError;
      trashed.push(target);
      await fs.rm(target, { recursive: true, force: true });
    },
    ...options,
  });
  await store.init();
  const write = async (base, relative, content = 'audio-bytes') => {
    const file = path.join(base, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
    return file;
  };
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { directory, rootA, rootB, dataDir, store, trashed, write };
}

test('同 RJ 匹配复用已有元数据与封面，且不触发自动改名撞名告警', async t => {
  let fetchCount = 0;
  let coverFetchCount = 0;
  const { rootA, rootB, store, write } = await fixture(t, {
    fetch: async url => {
      if (url.includes('product.json')) {
        fetchCount++;
        return Response.json([{
          product_id: 'RJ01754241',
          work_name: '测试作品',
          maker_name: '测试社团',
          image_main: { url: '//img.dlsite.jp/cover.png' },
        }]);
      }
      coverFetchCount++;
      return new Response(PNG);
    },
  });
  await write(rootA, 'RJ01754241/01.mp3', 'same-content-1');
  await store.saveSettings({
    organizer: { autoRenameOnMatch: true, autoFolderIconOnMatch: false, mode: 'RENAME', template: '[rjcode] work_name' },
  });
  await store.addRoot(rootA);
  const first = store.getLibrary().works[0];
  const syncedFirst = await store.syncMetadata(first.id);
  assert.equal(fetchCount, 1);
  assert.equal(coverFetchCount, 1);
  assert.ok(syncedFirst.path.includes('[RJ01754241] 测试作品'));

  // 第二个同 RJ 文件夹进入另一根目录后匹配：复用元数据与封面且不触发撞名警告。
  await write(rootB, 'RJ01754241/01.mp3', 'same-content-1');
  await store.addRoot(rootB);
  const second = store.getLibrary().works.find(item => item.path.startsWith(rootB));
  assert.ok(second);
  const syncedSecond = await store.syncMetadata(second.id);
  assert.equal(fetchCount, 1);
  assert.equal(coverFetchCount, 1);
  assert.equal(syncedSecond.title, '测试作品');
  assert.equal(syncedSecond.metadataStatus, 'synced');
  assert.equal(syncedSecond.path, second.path);
  assert.equal(store.getLibrary().warnings.length, 0);

  // 排除根目录自动写入的 cover.jpg 后仍判定为 exact。
  await write(syncedFirst.path, 'cover.jpg', 'auto-generated-cover');
  await store.rescan();
  const report = store.getDuplicates();
  assert.equal(report.groups.length, 1);
  assert.equal(report.groups[0].rjId, 'RJ01754241');
  assert.equal(report.groups[0].kind, 'exact');
});

test('previewOrganize 检测同批次目标路径互撞', async t => {
  const { rootA, store, write } = await fixture(t);
  await write(rootA, 'dir1/RJ123456/01.mp3', 'abc');
  await write(rootA, 'dir2/RJ123456/01.mp3', 'abc');
  await store.saveSettings({
    organizer: {
      mode: 'MOVE',
      moveRoot: path.join(path.dirname(rootA), 'out'),
      moveTemplate: '[rjcode] work_name',
      makeFolderIcon: false,
    },
  });
  await store.addRoot(rootA);
  const works = store.getLibrary().works;
  assert.equal(works.length, 2);
  const preview = await store.previewOrganize(null, { rename: true, folderIcon: false });
  assert.equal(preview.filter(item => item.status === 'ready').length, 1);
  assert.equal(preview.filter(item => item.status === 'conflict').length, 1);
  assert.match(preview.find(item => item.status === 'conflict').reason, /目标路径冲突/);
});

test('exact 去重支持迁移收藏、播放列表与进度并移入回收站', async t => {
  const { rootA, rootB, store, trashed, write } = await fixture(t);
  await write(rootA, 'RJ222333/01.mp3', 'exact-1');
  await write(rootB, 'RJ222333/01.mp3', 'exact-1');
  await store.addRoot(rootA);
  await store.addRoot(rootB);
  const [workA, workB] = store.getLibrary().works;
  await store.updateWork(workB.id, { favorite: true });
  const withPl = await store.createPlaylist('睡前');
  await store.addWorkToPlaylist(withPl.playlists[0].id, workB.id);
  await store.saveSettings({ playback: { workId: workB.id, trackPath: '01.mp3', currentTime: 42 } });

  const oldScanId = store.state.scanId;
  const res = await store.resolveDuplicate({ action: 'trash', keepId: workA.id, sourceId: workB.id, migrateRefs: true });
  assert.equal(res.action, 'trash');
  assert.deepEqual(trashed, [workB.path]);
  assert.notEqual(store.state.scanId, oldScanId);
  assert.equal(res.library.works.length, 1);
  assert.equal(res.library.works[0].id, workA.id);
  assert.equal(res.library.works[0].favorite, true);
  assert.deepEqual(res.library.playlists[0].workIds, [workA.id]);
  assert.equal(res.library.settings.playback.workId, workA.id);
  assert.equal(res.library.settings.playback.currentTime, 42);
  assert.equal(res.duplicates.groups.length, 0);
});

test('mergeable 增量合并仅补齐新增文件并保护目标已有文件，完成后移走副本', async t => {
  const { rootA, rootB, store, trashed, write } = await fixture(t);
  await write(rootA, 'RJ333444/01.mp3', 'track-01');
  await write(rootB, 'RJ333444/01.mp3', 'track-01');
  await write(rootB, 'RJ333444/01.lrc', '[00:01.00]台词');
  await write(rootB, 'RJ333444/bonus/extra.mp3', 'bonus-track');
  await store.addRoot(rootA);
  await store.addRoot(rootB);
  const workA = store.getLibrary().works.find(item => item.path.startsWith(rootA));
  const workB = store.getLibrary().works.find(item => item.path.startsWith(rootB));

  const preview = store.previewDuplicateResolution(workA.id, workB.id);
  assert.equal(preview.kind, 'mergeable');
  assert.deepEqual(preview.addFiles, ['01.lrc', 'bonus/extra.mp3']);

  const res = await store.resolveDuplicate({ action: 'merge', keepId: workA.id, sourceId: workB.id });
  assert.equal(res.mergedCount, 2);
  assert.deepEqual(trashed, [workB.path]);
  assert.equal(await fs.readFile(path.join(workA.path, '01.lrc'), 'utf8'), '[00:01.00]台词');
  assert.equal(await fs.readFile(path.join(workA.path, 'bonus/extra.mp3'), 'utf8'), 'bonus-track');
  const entries = await store.getEntries(workA.id);
  assert.ok(entries.some(e => e.path === 'bonus/extra.mp3'));
  assert.ok(entries.some(e => e.path === '01.lrc'));
});

test('conflict 拒绝自动增量合并：同名不同大小、格式不同、目录结构不同', async t => {
  // 1. 同名不同大小
  const f1 = await fixture(t);
  await f1.write(f1.rootA, 'RJ444555/01.mp3', 'short');
  await f1.write(f1.rootB, 'RJ444555/01.mp3', 'much-longer-bytes');
  await f1.store.addRoot(f1.rootA);
  await f1.store.addRoot(f1.rootB);
  const [a1, b1] = f1.store.getLibrary().works;
  assert.equal(f1.store.previewDuplicateResolution(a1.id, b1.id).kind, 'conflict');
  await assert.rejects(f1.store.resolveDuplicate({ action: 'merge', keepId: a1.id, sourceId: b1.id }), /不能自动增量合并/);
  assert.equal(f1.trashed.length, 0);

  // 2. 格式不同
  const f2 = await fixture(t);
  await f2.write(f2.rootA, 'RJ555666/01.mp3', 'mp3');
  await f2.write(f2.rootB, 'RJ555666/01.flac', 'flac');
  await f2.store.addRoot(f2.rootA);
  await f2.store.addRoot(f2.rootB);
  const [a2, b2] = f2.store.getLibrary().works;
  assert.equal(f2.store.previewDuplicateResolution(a2.id, b2.id).kind, 'conflict');

  // 3. 目录层级不同（无重合文件）
  const f3 = await fixture(t);
  await f3.write(f3.rootA, 'RJ666777/01.wav', 'wav');
  await f3.write(f3.rootB, 'RJ666777/WAV/01.wav', 'wav');
  await f3.store.addRoot(f3.rootA);
  await f3.store.addRoot(f3.rootB);
  const [a3, b3] = f3.store.getLibrary().works;
  assert.equal(f3.store.previewDuplicateResolution(a3.id, b3.id).kind, 'conflict');
});

test('忽略重复组持久化且可恢复，且拒绝删除音声库根目录', async t => {
  const { directory, rootA, dataDir, store, trashed, write } = await fixture(t);
  const singleWorkRoot = path.join(directory, 'RJ777888');
  await fs.mkdir(singleWorkRoot, { recursive: true });
  await write(rootA, 'RJ777888/01.mp3', 'same');
  await write(singleWorkRoot, '01.mp3', 'same'); // singleWorkRoot 本身作为单作品根目录
  await store.addRoot(rootA);
  await store.addRoot(singleWorkRoot);
  const workInA = store.getLibrary().works.find(item => item.path.startsWith(rootA));
  const workIsRootB = store.getLibrary().works.find(item => item.path === singleWorkRoot);
  assert.equal(workIsRootB.path, singleWorkRoot);

  await assert.rejects(
    store.resolveDuplicate({ action: 'trash', keepId: workInA.id, sourceId: workIsRootB.id }),
    /根目录/,
  );
  assert.equal(trashed.length, 0);

  const ignored = await store.resolveDuplicate({ action: 'ignore', rjId: 'RJ777888', ignored: true });
  assert.equal(ignored.duplicates.groups.length, 0);
  assert.equal(ignored.duplicates.ignoredGroups.length, 1);

  const reloaded = new LibraryStore(dataDir);
  await reloaded.init();
  assert.deepEqual(reloaded.getLibrary().settings.ignoredDuplicateRjIds, ['RJ777888']);
  assert.equal(reloaded.getDuplicates().groups.length, 0);
  assert.equal(reloaded.getDuplicates().ignoredGroups.length, 1);

  const restored = await reloaded.resolveDuplicate({ action: 'ignore', rjId: 'RJ777888', ignored: false });
  assert.equal(restored.duplicates.groups.length, 1);
  assert.equal(restored.duplicates.ignoredGroups.length, 0);
});

test('trash 与 merge 拒绝包含关系目录及嵌套其他根目录/作品目录', async t => {
  const { directory, store, trashed, write } = await fixture(t);
  const outer = path.join(directory, 'outer');
  const inner = path.join(outer, 'RJ888999', 'sub');
  await write(outer, 'RJ888999/01.mp3', 'outer-audio');
  await write(inner, 'RJ888999/01.mp3', 'inner-audio');
  await store.addRoot(inner);
  await store.addRoot(outer);
  const outerWork = store.getLibrary().works.find(w => w.path === path.join(outer, 'RJ888999'));
  const innerWork = store.getLibrary().works.find(w => w.path === path.join(inner, 'RJ888999'));
  assert.ok(outerWork && innerWork);

  // 双向包含都必须被拒绝，无论 action 为 trash 还是 merge。
  await assert.rejects(store.resolveDuplicate({ action: 'trash', keepId: innerWork.id, sourceId: outerWork.id }), /包含关系/);
  await assert.rejects(store.resolveDuplicate({ action: 'trash', keepId: outerWork.id, sourceId: innerWork.id }), /包含关系/);
  await assert.rejects(store.resolveDuplicate({ action: 'merge', keepId: innerWork.id, sourceId: outerWork.id }), /包含关系/);
  assert.equal(trashed.length, 0);
  assert.equal(store.getLibrary().works.length, 2);
});

test('trashItem 失败时 trash 保留全部状态，merge 回滚已移动文件和新建子目录', async t => {
  const f1 = await fixture(t, { trashError: new Error('模拟回收站拒绝') });
  await f1.write(f1.rootA, 'RJ111000/01.mp3', 'a');
  await f1.write(f1.rootB, 'RJ111000/01.mp3', 'a');
  await f1.store.addRoot(f1.rootA);
  await f1.store.addRoot(f1.rootB);
  const [wa1, wb1] = f1.store.getLibrary().works;
  await f1.store.updateWork(wb1.id, { favorite: true });
  await assert.rejects(f1.store.resolveDuplicate({ action: 'trash', keepId: wa1.id, sourceId: wb1.id }), /模拟回收站拒绝/);
  assert.equal(f1.store.getLibrary().works.length, 2);
  assert.equal(f1.store.getLibrary().works.find(w => w.id === wb1.id).favorite, true);

  const f2 = await fixture(t, { trashError: new Error('模拟占用') });
  await f2.write(f2.rootA, 'RJ222000/01.mp3', 'same');
  await f2.write(f2.rootB, 'RJ222000/01.mp3', 'same');
  await f2.write(f2.rootB, 'RJ222000/bonus/extra.mp3', 'extra');
  await f2.store.addRoot(f2.rootA);
  await f2.store.addRoot(f2.rootB);
  const wa2 = f2.store.getLibrary().works.find(w => w.path.startsWith(f2.rootA));
  const wb2 = f2.store.getLibrary().works.find(w => w.path.startsWith(f2.rootB));
  await assert.rejects(f2.store.resolveDuplicate({ action: 'merge', keepId: wa2.id, sourceId: wb2.id }), /模拟占用/);
  // 新增文件应已回滚回源目录，目标新建空子目录已清除，且索引未被删除。
  assert.equal(await fs.readFile(path.join(wb2.path, 'bonus/extra.mp3'), 'utf8'), 'extra');
  await assert.rejects(fs.access(path.join(wa2.path, 'bonus')), /ENOENT/);
  assert.equal(f2.store.getLibrary().works.length, 2);
});

test('merge 迁移播放进度（含刚合并入的新音轨），并校验 expectedKind 与 EXDEV 回滚', async t => {
  const f = await fixture(t);
  await f.write(f.rootA, 'RJ333000/01.mp3', 'same');
  await f.write(f.rootB, 'RJ333000/01.mp3', 'same');
  await f.write(f.rootB, 'RJ333000/02.mp3', 'second-track');
  await f.store.addRoot(f.rootA);
  await f.store.addRoot(f.rootB);
  const wa = f.store.getLibrary().works.find(w => w.path.startsWith(f.rootA));
  const wb = f.store.getLibrary().works.find(w => w.path.startsWith(f.rootB));
  await f.store.saveSettings({ playback: { workId: wb.id, trackPath: '02.mp3', currentTime: 88 } });

  // expectedKind 不匹配必须拦截。
  await assert.rejects(
    f.store.resolveDuplicate({ action: 'trash', keepId: wa.id, sourceId: wb.id, expectedKind: 'exact' }),
    /状态已变化/,
  );

  // merge 后 _performRescan 不得冲掉 playback，迁移后应指向 keepId 与 02.mp3。
  const merged = await f.store.resolveDuplicate({ action: 'merge', keepId: wa.id, sourceId: wb.id, migrateRefs: true });
  assert.equal(merged.mergedCount, 1);
  assert.equal(merged.library.settings.playback.workId, wa.id);
  assert.equal(merged.library.settings.playback.trackPath, '02.mp3');
  assert.equal(merged.library.settings.playback.currentTime, 88);

  // 模拟跨盘 EXDEV 复制后 trashItem 失败：目标副本清理，源文件保留。
  const fExdev = await fixture(t, { trashError: new Error('跨盘回收站失败') });
  await fExdev.write(fExdev.rootA, 'RJ444000/01.mp3', 'same');
  await fExdev.write(fExdev.rootB, 'RJ444000/01.mp3', 'same');
  await fExdev.write(fExdev.rootB, 'RJ444000/sub/02.mp3', 'cross-vol');
  await fExdev.store.addRoot(fExdev.rootA);
  await fExdev.store.addRoot(fExdev.rootB);
  const ka = fExdev.store.getLibrary().works.find(w => w.path.startsWith(fExdev.rootA));
  const kb = fExdev.store.getLibrary().works.find(w => w.path.startsWith(fExdev.rootB));
  const origRename = fs.rename;
  fs.rename = async () => { const e = new Error('EXDEV'); e.code = 'EXDEV'; throw e; };
  try {
    await assert.rejects(fExdev.store.resolveDuplicate({ action: 'merge', keepId: ka.id, sourceId: kb.id }), /跨盘回收站失败/);
  } finally {
    fs.rename = origRename;
  }
  assert.equal(await fs.readFile(path.join(kb.path, 'sub/02.mp3'), 'utf8'), 'cross-vol');
  await assert.rejects(fs.access(path.join(ka.path, 'sub')), /ENOENT/);
});

test('batchSyncMetadata 返回 duplicateGroups 且忽略组放行自动整理', async t => {
  const { rootA, rootB, store, write } = await fixture(t, {
    fetch: async url => {
      if (url.includes('product.json')) {
        return Response.json([{ product_id: 'RJ555000', work_name: '重复测试' }]);
      }
      return new Response(PNG);
    },
  });
  await write(rootA, 'RJ555000/01.mp3', 'a');
  await write(rootB, 'RJ555000/01.mp3', 'a');
  await store.saveSettings({
    organizer: { autoRenameOnMatch: true, autoFolderIconOnMatch: false, mode: 'RENAME', template: '[rjcode] work_name' },
  });
  await store.addRoot(rootA);
  await store.addRoot(rootB);
  const batch = await store.batchSyncMetadata();
  assert.equal(batch.matched, 2);
  assert.equal(batch.duplicateGroups, 1);
  // 未忽略重复组时，自动整理被跳过，原文件夹名未变动且无撞名 warning。
  assert.ok(store.getLibrary().works.every(w => path.basename(w.path) === 'RJ555000'));
  assert.equal(store.getLibrary().warnings.length, 0);

  // 忽略后强制刷新其中一部：允许正常自动改名。
  await store.resolveDuplicate({ action: 'ignore', rjId: 'RJ555000', ignored: true });
  const target = store.getLibrary().works.find(w => w.path.startsWith(rootA));
  const synced = await store.syncMetadata(target.id, null, { forceRefresh: true });
  assert.ok(path.basename(synced.path).includes('[RJ555000] 重复测试'));
});
