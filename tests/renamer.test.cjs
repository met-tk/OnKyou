'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  DEFAULT_ORGANIZER,
  sanitizeOrganizerConfig,
  formatFilenameSegment,
  formatReleaseDate,
  compileWorkName,
  applyFolderOperation,
} = require('../desktop/renamer.cjs');
const { encodePngInIco, applyFolderIcon, inspectFolderIconState } = require('../desktop/folder-icon.cjs');
const { LibraryStore } = require('../desktop/library.cjs');

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function renamerFixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-renamer-test-'));
  const root = path.join(dir, 'library');
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(root, { recursive: true });
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const write = async (rel, content = 'audio') => {
    const target = path.join(root, rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
    return target;
  };
  const store = new LibraryStore(dataDir, {
    setWinAttributes: async () => {},
  });
  await store.init();
  return { dir, root, dataDir, write, store };
}

test('compileWorkName 支持全部占位符、括符剔除、非法字符处理、标签替换与多级路径', () => {
  const meta = {
    rjId: 'RJ298293',
    title: '【耳かき】蓄音/レヱル:紅*?',
    makerId: 'RG12345',
    circle: 'Ra/Ro',
    seriesName: '夜行/系列',
    releaseDate: '2025-11-04',
    ageCategory: 'GEN',
    cvs: ['声優A', '声優:B'],
    tags: ['バイノーラル', '癒し', '耳かき', '寝落ち', 'ASMR'],
  };
  const renamed = compileWorkName(meta, {
    ...DEFAULT_ORGANIZER,
    mode: 'RENAME',
    template: 'age_cat[maker_id][maker_name][rjcode] work_name (release_date) series_name cv_list_str [tags_list_str]',
    excludeSquareBrackets: true,
    illegalCharToFullWidth: true,
    seriesNameLeft: '《',
    seriesNameRight: '》',
    tagsMaxNumber: 3,
    tagsOrderedList: [['バイノーラル', '环绕音'], 'ASMR'],
  });
  assert.equal(
    renamed.folderName,
    '(全年龄)[RG12345][Ra／Ro][RJ298293] 蓄音／レヱル：紅＊？ (251104) 《夜行／系列》 (CV 声優A 声優：B) [环绕音 ASMR 癒し]'
  );

  const stripped = compileWorkName(
    { rjId: 'RJ111222', title: '文/件*名', circle: '社团', ageCategory: 'R18', cvs: [] },
    { ...DEFAULT_ORGANIZER, template: 'age_cat[maker_name][rjcode] work_name', illegalCharToFullWidth: false, ageCatIgnoreR18: true }
  );
  assert.equal(stripped.folderName, '[社团][RJ111222] 文件名');

  const moveWithoutSeries = compileWorkName(
    { rjId: 'RJ111222', title: 'A/B', circle: 'Circle', seriesName: '', ageCategory: 'R15', cvs: ['CV1'] },
    { ...DEFAULT_ORGANIZER, mode: 'MOVE', moveTemplate: 'maker_name/series_name/age_cat[rjcode] work_name cv_list_str' }
  );
  assert.deepEqual(moveWithoutSeries.segments, ['Circle', '(R15)[RJ111222] A／B (CV CV1)']);
  assert.equal(formatFilenameSegment('CON', false), '_CON');
  assert.equal(formatReleaseDate('2026-03-09', '%Y-%m-%d'), '2026-03-09');
});

test('sanitizeOrganizerConfig 拦截缺少 rjcode、非法路径与保留字符', () => {
  assert.throws(() => sanitizeOrganizerConfig({ template: '[maker_name] work_name' }), /rjcode/);
  assert.throws(() => sanitizeOrganizerConfig({ template: '../[rjcode]' }), /路径分隔符/);
  assert.throws(() => sanitizeOrganizerConfig({ moveTemplate: 'maker/../[rjcode]' }), /相对跳转/);
  assert.throws(() => sanitizeOrganizerConfig({ delimiter: '/' }), /保留字符/);
  assert.throws(() => sanitizeOrganizerConfig({ scraperLocale: 'fr_fr' }), /语言/);
  assert.throws(() => sanitizeOrganizerConfig({ moveRoot: 'relative/path' }), /绝对路径/);
  const ok = sanitizeOrganizerConfig({ scraperLocale: 'zh_cn', tagsMaxNumber: 8, tagsOrderedList: ['治愈', ['バイノーラル', '双耳']] });
  assert.equal(ok.scraperLocale, 'zh_cn');
  assert.equal(ok.tagsMaxNumber, 8);
});

test('encodePngInIco 与 applyFolderIcon 生成规范 ICO 与 desktop.ini 且扫描器自动忽略', async t => {
  const { root, write, store } = await renamerFixture(t);
  await write('RJ333444/01.mp3', 'audio');
  await write('RJ333444/cover.png', PNG_1X1);
  const workDir = path.join(root, 'RJ333444');

  const ico = encodePngInIco(PNG_1X1);
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 1);
  assert.equal(ico.readUInt8(6), 1);
  assert.equal(ico.readUInt32LE(14), PNG_1X1.length);
  assert.equal(ico.readUInt32LE(18), 22);

  let attrCalls = 0;
  const iconRes = await applyFolderIcon({
    workDir,
    workno: 'rj333444',
    coverBytes: PNG_1X1,
    removeJpgFile: false,
    setWinAttributes: async () => { attrCalls++; },
  });
  assert.equal(attrCalls, 1);
  assert.equal(iconRes.iconName, '@folder-icon-RJ333444.ico');
  const ini = await fs.readFile(path.join(workDir, 'desktop.ini'), 'utf8');
  assert.match(ini, /\[\.ShellClassInfo\]\r\nIconResource="@folder-icon-RJ333444\.ico",0\r\n/);
  assert.ok(await fs.stat(path.join(workDir, 'cover.jpg')));

  await assert.rejects(() => applyFolderIcon({ workDir, workno: '../bad', coverBytes: PNG_1X1 }), /编号/);

  const lib = await store.addRoot(root);
  assert.equal(lib.works.length, 1);
  const entries = await store.getEntries(lib.works[0].id);
  assert.equal(entries.some(e => e.name.toLowerCase() === 'desktop.ini' || e.name.endsWith('.ico')), false);
});

test('LibraryStore 整理支持 RENAME / MOVE / LINK 无损迁移收藏、播放列表与进度，并保护冲突目录', async t => {
  const { dir, root, write, store } = await renamerFixture(t);
  await write('RJ123456/01.mp3', 'audio');
  await write('RJ123456/cover.png', PNG_1X1);
  await write('RJ999999/01.mp3', 'audio2');

  let lib = await store.addRoot(root);
  let work = lib.works.find(w => w.rjId === 'RJ123456');
  const other = lib.works.find(w => w.rjId === 'RJ999999');

  await store.updateWork(work.id, { favorite: true, title: '夜风音声' });
  await store.saveSettings({ playback: { workId: work.id, trackPath: '01.mp3', currentTime: 4.2 } });
  lib = await store.createPlaylist('测试列表');
  const playlistId = lib.playlists[0].id;
  await store.addWorkToPlaylist(playlistId, work.id);

  // RENAME 模式原地重命名并迁移 ID / 播放列表 / 播放进度
  await store.saveSettings({
    organizer: {
      mode: 'RENAME',
      template: '[rjcode] work_name',
      makeFolderIcon: true,
      removeJpgFile: true,
    },
  });
  const preview = await store.previewOrganize([work.id]);
  assert.equal(preview[0].status, 'ready');
  assert.equal(preview[0].willRename, true);
  assert.equal(preview[0].willWriteIcon, true);

  const renamed = await store.organizeWork(work.id);
  assert.equal(renamed.renamed, true);
  assert.equal(renamed.iconWritten, true);
  assert.notEqual(renamed.work.id, work.id);
  assert.equal(path.basename(renamed.work.path), '[RJ123456] 夜风音声');

  const afterRename = store.getLibrary();
  assert.equal(afterRename.works.find(w => w.id === renamed.work.id).favorite, true);
  assert.deepEqual(afterRename.playlists[0].workIds, [renamed.work.id]);
  assert.equal(afterRename.settings.playback.workId, renamed.work.id);
  assert.equal((await store.getEntries(renamed.work.id)).some(e => e.path === '01.mp3'), true);

  // MOVE 模式迁移至新的 moveRoot，自动纳管并拒绝覆盖已存在目录
  const moveRoot = path.join(dir, 'organized');
  await fs.mkdir(path.join(moveRoot, '[RJ999999] RJ999999'), { recursive: true });
  await store.saveSettings({
    organizer: {
      mode: 'MOVE',
      moveRoot,
      moveTemplate: '[rjcode] work_name',
    },
  });
  const conflictPreview = await store.previewOrganize([other.id]);
  assert.equal(conflictPreview[0].status, 'conflict');
  await assert.rejects(() => store.organizeWork(other.id), /已存在/);

  const moved = await store.organizeWork(renamed.work.id, { folderIcon: false });
  assert.equal(moved.renamed, true);
  assert.equal(moved.work.path, path.join(moveRoot, '[RJ123456] 夜风音声'));
  assert.ok(store.getLibrary().roots.some(r => path.resolve(r.path) === path.resolve(moveRoot)));

  // LINK 模式在另一目录创建联接，源目录保持不动
  const linkRoot = path.join(dir, 'links');
  await store.saveSettings({
    organizer: {
      mode: 'LINK',
      moveRoot: linkRoot,
      moveTemplate: '[rjcode]',
    },
  });
  const linked = await store.organizeWork(moved.work.id, { folderIcon: false });
  assert.equal(linked.linked, true);
  assert.equal(linked.work.path, moved.work.path);
  const linkEntry = path.join(linkRoot, '[RJ123456]', '[RJ123456] 夜风音声');
  assert.equal(linked.targetPath, linkEntry);
  const linkStat = await fs.lstat(linkEntry);
  assert.equal(linkStat.isSymbolicLink(), true);
  // 幂等重复 LINK 应返回无变更，不能被误拦
  const relinked = await store.organizeWork(moved.work.id, { folderIcon: false });
  assert.equal(relinked.linked, false);
  assert.equal(relinked.targetPath, linkEntry);
});

test('整理与图标引擎拦截符号链接穿透、非法局部配置并同步更新单作品根目录', async t => {
  const { dir, root, write, store } = await renamerFixture(t);
  const escapeTarget = path.join(dir, 'escape-target');
  await fs.mkdir(escapeTarget, { recursive: true });
  await fs.writeFile(path.join(escapeTarget, 'secret.txt'), 'keep');
  await write('RJ444555/01.mp3', 'audio');
  await write('RJ444555/cover.png', PNG_1X1);

  const symContainer = path.join(dir, 'sym-dest');
  await fs.symlink(escapeTarget, symContainer, process.platform === 'win32' ? 'junction' : 'dir');

  // 1. applyFolderOperation 拒绝写入穿越符号链接的目标路径
  await assert.rejects(() => applyFolderOperation({
    srcPath: path.join(root, 'RJ444555'),
    destPath: path.join(symContainer, 'moved'),
    mode: 'MOVE',
  }), /符号链接|目录联接/);

  // 2. applyFolderIcon 拒绝覆盖目录内的符号链接 desktop.ini
  const iconWorkDir = path.join(root, 'RJ444555');
  await fs.symlink(path.join(escapeTarget, 'secret.txt'), path.join(iconWorkDir, 'desktop.ini'), 'file').catch(async () => {
    await fs.symlink(escapeTarget, path.join(iconWorkDir, 'desktop.ini'), 'junction');
  });
  await assert.rejects(() => applyFolderIcon({
    workDir: iconWorkDir,
    workno: 'RJ444555',
    coverBytes: PNG_1X1,
    setWinAttributes: async () => {},
  }), /符号链接/);
  await fs.rm(path.join(iconWorkDir, 'desktop.ini'), { force: true, recursive: true });
  assert.equal(await fs.readFile(path.join(escapeTarget, 'secret.txt'), 'utf8'), 'keep');

  // 3. 单作品目录直接作为 root 添加后，RENAME 会同步更新 root.path 并在 rescan 后保留作品
  const singleWorkRoot = path.join(dir, 'RJ777888');
  await fs.mkdir(singleWorkRoot, { recursive: true });
  await fs.writeFile(path.join(singleWorkRoot, '01.mp3'), 'audio');
  await store.addRoot(singleWorkRoot);
  const singleWork = store.getLibrary().works.find(w => w.rjId === 'RJ777888');
  assert.ok(singleWork);

  await store.saveSettings({ organizer: { mode: 'RENAME', template: '[rjcode] renamed' } });
  await assert.rejects(() => store.previewOrganize([singleWork.id], { config: { tagsOrderedList: 'invalid' } }), /优先标签列表无效/);

  const res = await store.organizeWork(singleWork.id, { folderIcon: false });
  assert.equal(res.renamed, true);
  assert.equal(path.basename(res.work.path), '[RJ777888] renamed');
  const rescanned = await store.rescan();
  assert.ok(rescanned.works.some(w => w.id === res.work.id));
  assert.ok(rescanned.roots.some(r => path.basename(r.path) === '[RJ777888] renamed'));

  // 4. 目录已改名成功后若写入图标抛错，library.json 已持久化新路径与新 ID（无状态撕裂）
  const { dataDir: dataDir2, root: root2, write: write2 } = await renamerFixture(t);
  await write2('RJ666111/01.mp3', 'audio');
  await write2('RJ666111/cover.avif', 'not-a-valid-png');
  const store2 = new LibraryStore(dataDir2, {
    setWinAttributes: async () => {},
    createSquareIconPng: async () => { throw new Error('无法解码封面图片。'); },
  });
  await store2.init();
  await store2.addRoot(root2);
  const w2 = store2.getLibrary().works.find(w => w.rjId === 'RJ666111');
  await store2.updateWork(w2.id, { favorite: true });
  await store2.saveSettings({ organizer: { mode: 'RENAME', template: '[rjcode] persisted' } });
  await assert.rejects(() => store2.organizeWork(w2.id, { folderIcon: true }), /无法解码封面图片/);

  const reloadedStore = new LibraryStore(dataDir2, { setWinAttributes: async () => {} });
  await reloadedStore.init();
  const persistedWork = reloadedStore.getLibrary().works.find(w => w.rjId === 'RJ666111');
  assert.ok(persistedWork);
  assert.equal(path.basename(persistedWork.path), '[RJ666111] persisted');
  assert.equal(persistedWork.favorite, true);
});

test('图标指纹与存在性校验支持增量跳过、变更重绘、强制重建、LINK 预览修复与批量合并写盘', async t => {
  const { dir, root, dataDir, write } = await renamerFixture(t);
  await write('RJ100001/01.mp3', 'a1');
  await write('RJ100001/cover.png', PNG_1X1);
  await write('RJ100002/01.mp3', 'a2');
  await write('RJ100002/cover.png', PNG_1X1);

  let iconBuildCalls = 0;
  let attrCalls = 0;
  const countedStore = new LibraryStore(dataDir, {
    setWinAttributes: async () => { attrCalls++; },
    createSquareIconPng: async () => { iconBuildCalls++; return PNG_1X1; },
  });
  await countedStore.init();
  await countedStore.addRoot(root);
  await countedStore.saveSettings({
    organizer: {
      mode: 'RENAME',
      template: '[rjcode]',
      makeFolderIcon: true,
      removeJpgFile: true,
    },
  });

  let persistCalls = 0;
  const origPersist = countedStore.persist.bind(countedStore);
  countedStore.persist = async (...args) => {
    persistCalls++;
    return origPersist(...args);
  };

  // 1. 首次批量整理：2 部作品均需改名（即时落盘 2 次防状态撕裂）并生成图标（合并落盘 1 次）
  const firstPreview = await countedStore.previewOrganize();
  assert.equal(firstPreview.every(item => item.status === 'ready' && item.willRename && item.willWriteIcon), true);
  const firstRes = await countedStore.batchOrganize();
  assert.equal(firstRes.renamed, 2);
  assert.equal(firstRes.iconWritten, 2);
  assert.equal(firstRes.skipped, 0);
  assert.equal(iconBuildCalls, 2);
  assert.equal(attrCalls, 2);
  assert.equal(persistCalls, 3);

  // 2. 二次预览与批量整理：指纹匹配且文件存在，全部跳过且零写盘、零重绘、零 attrib
  const secondPreview = await countedStore.previewOrganize();
  assert.equal(secondPreview.every(item => item.status === 'unchanged' && !item.willWriteIcon && !item.willRename), true);
  const secondRes = await countedStore.batchOrganize();
  assert.equal(secondRes.iconWritten, 0);
  assert.equal(secondRes.skipped, 2);
  assert.equal(iconBuildCalls, 2);
  assert.equal(attrCalls, 2);
  assert.equal(persistCalls, 3);

  // 3. 重新扫描与重启后仍保留指纹，依然跳过
  await countedStore.rescan();
  const afterRescanPreview = await countedStore.previewOrganize();
  assert.equal(afterRescanPreview.every(item => item.status === 'unchanged'), true);
  assert.equal(await inspectFolderIconState({ workDir: path.join(root, '[RJ100001]'), workno: 'RJ100001', removeJpgFile: true }).then(s => s.exists), true);

  // 4. 删除 desktop.ini 后仅重建缺失的那 1 部
  await fs.rm(path.join(root, '[RJ100001]', 'desktop.ini'), { force: true });
  const missingIniPreview = await countedStore.previewOrganize();
  assert.equal(missingIniPreview.find(i => i.rjId === 'RJ100001').status, 'ready');
  assert.equal(missingIniPreview.find(i => i.rjId === 'RJ100002').status, 'unchanged');
  persistCalls = 0;
  const repairRes = await countedStore.batchOrganize();
  assert.equal(repairRes.iconWritten, 1);
  assert.equal(repairRes.skipped, 1);
  assert.equal(iconBuildCalls, 3);
  assert.equal(persistCalls, 1);

  // 5. 切换 removeJpgFile 为 false（需保留 cover.jpg）会触发重绘并补写 cover.jpg，且 2 部合并为 1 次 persist
  await countedStore.saveSettings({ organizer: { removeJpgFile: false } });
  const jpgPreview = await countedStore.previewOrganize();
  assert.equal(jpgPreview.every(item => item.status === 'ready' && item.willWriteIcon), true);
  persistCalls = 0;
  const jpgRes = await countedStore.batchOrganize();
  assert.equal(jpgRes.iconWritten, 2);
  assert.equal(persistCalls, 1);
  assert.ok(await fs.stat(path.join(root, '[RJ100001]', 'cover.jpg')));

  // 5b. 若 cover.jpg 损坏为 0 字节，重绘应自动修复而非永久卡在 ready
  await fs.writeFile(path.join(root, '[RJ100001]', 'cover.jpg'), Buffer.alloc(0));
  const brokenJpgPreview = await countedStore.previewOrganize([countedStore.state.works.find(w => w.rjId === 'RJ100001').id]);
  assert.equal(brokenJpgPreview[0].status, 'ready');
  await countedStore.organizeWork(brokenJpgPreview[0].workId);
  assert.ok((await fs.stat(path.join(root, '[RJ100001]', 'cover.jpg'))).size > 0);
  const healedPreview = await countedStore.previewOrganize([brokenJpgPreview[0].workId]);
  assert.equal(healedPreview[0].status, 'unchanged');

  // 6. forceIcon 会忽略指纹强制重绘
  const forcedPreview = await countedStore.previewOrganize(null, { forceIcon: true });
  assert.equal(forcedPreview.every(item => item.status === 'ready' && item.willWriteIcon), true);
  const forcedRes = await countedStore.batchOrganize(null, { forceIcon: true });
  assert.equal(forcedRes.iconWritten, 2);

  // 7. 显式更换封面（setCover）后即使磁盘旧图标仍在，也会失效签名并触发重绘
  const coverSource = path.join(dir, 'manual-cover.png');
  await fs.writeFile(coverSource, PNG_1X1);
  const targetWork = countedStore.getLibrary().works.find(w => w.rjId === 'RJ100002');
  await countedStore.setCover(targetWork.id, coverSource);
  const changedCoverPreview = await countedStore.previewOrganize([targetWork.id]);
  assert.equal(changedCoverPreview[0].status, 'ready');
  assert.equal(changedCoverPreview[0].willWriteIcon, true);
  const changedCoverRes = await countedStore.organizeWork(targetWork.id);
  assert.equal(changedCoverRes.iconWritten, true);

  // 8. 存量老库（已有有效图标但无 _folderIconSig 字段）首次预览直接跳过，执行时静默补记签名
  const legacyWork = countedStore.state.works.find(w => w.rjId === 'RJ100001');
  delete legacyWork._folderIconSig;
  const legacyPreview = await countedStore.previewOrganize([legacyWork.id]);
  assert.equal(legacyPreview[0].status, 'unchanged');
  const prevBuildCalls = iconBuildCalls;
  persistCalls = 0;
  const legacyRes = await countedStore.batchOrganize([legacyWork.id]);
  assert.equal(legacyRes.iconWritten, 0);
  assert.equal(legacyRes.skipped, 1);
  assert.equal(iconBuildCalls, prevBuildCalls);
  assert.equal(persistCalls, 1);
  assert.ok(typeof legacyWork._folderIconSig === 'string' && legacyWork._folderIconSig.startsWith('v1|RJ100001|'));

  // 9. LINK 模式已创建联接且图标最新时，预览应判定为 unchanged
  const linkRoot = path.join(dir, 'link-out');
  await countedStore.saveSettings({
    organizer: {
      mode: 'LINK',
      moveRoot: linkRoot,
      moveTemplate: '[rjcode]',
      removeJpgFile: false,
    },
  });
  await countedStore.organizeWork(legacyWork.id);
  const relinkPreview = await countedStore.previewOrganize([legacyWork.id]);
  assert.equal(relinkPreview[0].status, 'unchanged');
  assert.equal(relinkPreview[0].willRename, false);
  assert.equal(relinkPreview[0].willWriteIcon, false);

  // 10. LINK 目标位置若为同名普通目录（非符号链接），预览应判定为 conflict
  const plainLinkConflictRoot = path.join(dir, 'plain-link-conflict');
  await fs.mkdir(path.join(plainLinkConflictRoot, '[RJ100001]', '[RJ100001]'), { recursive: true });
  await countedStore.saveSettings({
    organizer: {
      mode: 'LINK',
      moveRoot: plainLinkConflictRoot,
      moveTemplate: '[rjcode]',
      removeJpgFile: false,
    },
  });
  const plainConflictPreview = await countedStore.previewOrganize([legacyWork.id]);
  assert.equal(plainConflictPreview[0].status, 'conflict');
});

test('batchSyncMetadata 记住未匹配无编号作品并复用已有远端封面避免重复请求', async t => {
  const { root, dataDir, write } = await renamerFixture(t);
  await write('不存在的冷门本地作品/01.mp3', 'a1');
  await write('RJ200002/01.mp3', 'a2');

  let searchCalls = 0;
  let coverFetchCalls = 0;
  const store = new LibraryStore(dataDir, {
    setWinAttributes: async () => {},
    fetch: async (url) => {
      const href = String(url);
      if (href.includes('/fsr/ajax/')) {
        searchCalls++;
        return new Response(JSON.stringify({ search_result: '', page_info: { count: 0, last_indice: 30 } }), { status: 200 });
      }
      if (href.includes('product.json')) {
        return new Response(JSON.stringify([{
          workno: 'RJ200002',
          work_name: '缓存封面测试',
          maker_name: '社团',
          image_main: { url: 'https://www.dlsite.com/images/RJ200002_main.png' },
        }]), { status: 200 });
      }
      if (href.endsWith('.png')) {
        coverFetchCalls++;
        return new Response(PNG_1X1, { status: 200, headers: { 'Content-Type': 'image/png' } });
      }
      return new Response('', { status: 404 });
    },
  });
  await store.init();
  await store.addRoot(root);
  await store.saveSettings({ organizer: { scraperSleepIntervalMs: 0, scraperLocale: 'ja_jp' } });

  const first = await store.batchSyncMetadata();
  assert.equal(first.matched, 1);
  assert.equal(first.skipped, 1);
  assert.equal(searchCalls, 1);
  assert.equal(coverFetchCalls, 1);

  // 第二次批量：未匹配作品在相同语言和目录名下不再发搜索请求
  const second = await store.batchSyncMetadata();
  assert.equal(second.matched, 0);
  assert.equal(second.skipped, 2);
  assert.equal(searchCalls, 1);

  // 对已匹配作品再执行一次 syncMetadata（非 forceRefresh）应复用已下载封面，不重复拉图
  const matchedWork = store.getLibrary().works.find(w => w.rjId === 'RJ200002');
  await store.syncMetadata(matchedWork.id, null, { useCache: true });
  assert.equal(coverFetchCalls, 1);

  // 切换抓取语言后，此前未匹配的无编号作品会重新尝试搜索
  await store.saveSettings({ organizer: { scraperLocale: 'zh_cn' } });
  await store.batchSyncMetadata();
  assert.equal(searchCalls, 2);

  // 清空元数据缓存也会重置未匹配记忆，允许重新搜索
  await store.clearMetadataCache();
  await store.batchSyncMetadata();
  assert.equal(searchCalls, 3);
});
