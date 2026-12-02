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
const { encodePngInIco, applyFolderIcon } = require('../desktop/folder-icon.cjs');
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
