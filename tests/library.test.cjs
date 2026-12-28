'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { LibraryStore, DEFAULT_SETTINGS, DEFAULT_DESKTOP_LYRICS, mediaUrl, dlsiteUrl, trustedUrl, within, parseFolderName, createElectronFetch, describeMetadataError } = require('../desktop/library.cjs');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');

async function fixture(t, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-test-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('onkyou-test-'));
    return fs.rm(directory, { recursive: true, force: true });
  });
  const root = path.join(directory, '音声');
  await fs.mkdir(root);
  const write = async (relative, content = 'audio-fixture') => { const target = path.join(root, relative); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, content); return target; };
  const store = new LibraryStore(path.join(directory, 'data'), options);
  await store.init();
  return { directory, root, write, store };
}

test('扫描编号作品与匿名作品：深层音轨自然排序、封面优先、嵌套根目录不重复', async t => {
  const { root, write, store } = await fixture(t);
  await write('[RJ123456] 雨之声/WAV/track10.wav');
  await write('[RJ123456] 雨之声/WAV/track2.wav');
  await write('[RJ123456] 雨之声/cover.png', PNG);
  await write('[RJ123456] 雨之声/artbook/page1.png', PNG);
  await write('[RJ123456] 雨之声/readme.txt', '雨の音');
  await write('没有编号/FLAC/01.flac');
  await write('没有编号/MP3/01.mp3');
  await write('.cache/RJ999999/ignored.mp3');
  await write('cache/ignored.wav');
  let library = await store.addRoot(root);
  assert.equal(library.works.length, 2);
  const work = library.works.find(item => item.rjId === 'RJ123456');
  assert.equal(work.title, '雨之声');
  assert.equal(work.audioCount, 2);
  assert.equal(work.coverUrl, `${mediaUrl(work.id, 'cover.png')}?thumb=1`);
  const entries = await store.getEntries(work.id);
  assert.deepEqual(entries.filter(item => item.type === 'audio').map(item => item.path), ['WAV/track2.wav', 'WAV/track10.wav']);
  assert.equal(await store.getText(work.id, 'readme.txt'), '雨の音');
  library = await store.addRoot(path.join(root, '[RJ123456] 雨之声'));
  assert.equal(library.works.length, 2);
  library = await store.addRoot(root);
  assert.equal(library.roots.length, 2);
  library = await store.rescan();
  assert.equal(library.works.length, 2);
});

test('规范目录名提取社团与 CV，保留作品名内的普通标签', async t => {
  assert.deepEqual(parseFolderName('(全年龄)[雨音社][RJ123456] 雨の夜 (CV. 雨声 / 星声)'), { title: '雨の夜', rjId: 'RJ123456', circle: '雨音社', cvs: ['雨声', '星声'] });
  assert.deepEqual(parseFolderName('[雨音社][RJ123456]【雨音】雨の夜（CV：雨声）'), { title: '【雨音】雨の夜', rjId: 'RJ123456', circle: '雨音社', cvs: ['雨声'] });
  assert.equal(parseFolderName('【雨声】森林的一天').title, '【雨声】森林的一天');
  assert.equal(parseFolderName('收藏版 [RJ123456] 雨之声').title, '收藏版  雨之声');
  assert.deepEqual(parseFolderName('RJ1050727'), { title: 'RJ01050727', rjId: 'RJ01050727', circle: '', cvs: [] });
  assert.deepEqual(parseFolderName('[RJ1050727] 七位补零作品'), { title: '七位补零作品', rjId: 'RJ01050727', circle: '', cvs: [] });
  assert.equal(parseFolderName('[bj1084753] 七位BJ').rjId, 'BJ01084753');
  assert.equal(parseFolderName('vj1174121').rjId, 'VJ01174121');
  const { root, write, store } = await fixture(t);
  await write('(全年龄)[雨音社][RJ123456] 雨の夜 (CV. 雨声)/01.mp3');
  const work = (await store.addRoot(root)).works[0];
  assert.equal(work.title, '雨の夜');
  assert.equal(work.circle, '雨音社');
  assert.deepEqual(work.cvs, ['雨声']);
  await store.updateWork(work.id, { title: '我的雨声' });
  assert.equal((await store.rescan()).works[0].title, '我的雨声');
});

test('收藏、手工信息、封面与播放位置跨重启保存；移出根目录不删除源文件', async t => {
  const { root, write, store, directory } = await fixture(t);
  const audio = await write('RJ123456/01.mp3');
  const cover = await write('chosen.png', PNG);
  let library = await store.addRoot(root);
  const work = library.works[0];
  await store.updateWork(work.id, { favorite: true, title: '我的雨夜', rjId: 'RJ654321', lastPlayedAt: '2026-11-28T00:00:00Z' });
  await store.setCover(work.id, cover);
  await store.saveSettings({ volume: 0.42, playbackRate: 1.25, playback: { workId: work.id, trackPath: '01.mp3', currentTime: 12.5 }, theme: 'light-pink' });
  const restored = new LibraryStore(path.join(directory, 'data'));
  library = await restored.init();
  assert.equal(library.works[0].favorite, true);
  assert.equal(library.works[0].title, '我的雨夜');
  assert.equal(library.works[0].rjId, 'RJ654321');
  assert.match(library.works[0].coverUrl, /^onkyou-media:\/\/cover\//);
  assert.equal(library.settings.playback.currentTime, 12.5);
  assert.equal(library.settings.volume, 0.42);
  assert.equal(library.settings.theme, 'light-pink');
  assert.ok(!Object.keys(library.works[0]).some(key => key.startsWith('_')));
  await restored.removeRoot(library.roots[0].id);
  assert.equal(restored.getLibrary().works.length, 0);
  assert.equal(restored.getLibrary().settings.playback, null);
  assert.equal(await fs.readFile(audio, 'utf8'), 'audio-fixture');
  await assert.rejects(restored.resolveMedia(mediaUrl(work.id, '01.mp3')), /不在音声库/);
});

test('新用户默认暗粉，旧外观设置保留对应配色，错误主题被拒绝', async t => {
  const { store, directory } = await fixture(t);
  assert.equal(store.getLibrary().settings.theme, 'dark-pink');
  await assert.rejects(store.saveSettings({ theme: 'neon' }), /主题无效/);
  const file = path.join(directory, 'data', 'library.json');
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  saved.settings.theme = 'dark';
  await fs.writeFile(file, JSON.stringify(saved));
  const formerDark = new LibraryStore(path.join(directory, 'data'));
  assert.equal((await formerDark.init()).settings.theme, 'dark-green');
  saved.settings.theme = 'light';
  await fs.writeFile(file, JSON.stringify(saved));
  const formerLight = new LibraryStore(path.join(directory, 'data'));
  assert.equal((await formerLight.init()).settings.theme, 'light-ivory');
});

test('先添加子目录再添加父目录，匿名作品详情不重复收录子目录音频', async t => {
  const { root, write, store } = await fixture(t);
  await write('RJ123456/01.mp3');
  await write('01.wav');
  await store.addRoot(path.join(root, 'RJ123456'));
  const library = await store.addRoot(root);
  assert.equal(library.works.length, 2);
  const anonymous = library.works.find(work => !work.rjId);
  const files = await store.getEntries(anonymous.id);
  assert.deepEqual(files.filter(entry => entry.type === 'audio').map(entry => entry.path), ['01.wav']);
});

test('单独导入没有编号的作品时，WAV 与 MP3 格式文件夹归为同一作品', async t => {
  const { root, write, store } = await fixture(t);
  await write('WAV/01.wav');
  await write('MP3/01.mp3');
  const library = await store.addRoot(root);
  assert.equal(library.works.length, 1);
  assert.equal(library.works[0].audioCount, 2);
  assert.deepEqual(library.works[0].formats, ['MP3', 'WAV']);
});

test('媒体请求只能访问登记的音频与图片，支持 Range 与 HEAD', async t => {
  const { root, write, store, directory } = await fixture(t);
  await write('RJ123456/01.mp3', '0123456789');
  await write('RJ123456/readme.txt', '私密文本');
  const library = await store.addRoot(root);
  const work = library.works[0];
  await fs.writeFile(path.join(directory, 'secret.txt'), 'outside');
  await assert.rejects(store.getText(work.id, '../../secret.txt'), /文件夹以外/);
  await assert.rejects(store.getText(work.id, '..\\secret.txt'), /路径无效/);
  await assert.rejects(store.getText(work.id, 'C:/Windows/win.ini'), /路径无效/);
  await assert.rejects(store.resolveMedia(mediaUrl(work.id, 'readme.txt')), /未登记/);
  await write('RJ123456/late.mp3');
  await assert.rejects(store.resolveMedia(mediaUrl(work.id, 'late.mp3')), /未登记/);
  await assert.rejects(store.resolveMedia(`onkyou-media://work/${work.id}/%2e%2e%2fsecret.txt`), /无效媒体路径/);
  const url = mediaUrl(work.id, '01.mp3');
  const response = await store.mediaResponse(new Request(url, { headers: { Range: 'bytes=2-5' } }));
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 2-5/10');
  assert.equal(await response.text(), '2345');
  const suffix = await store.mediaResponse(new Request(url, { headers: { Range: 'bytes=-3' } }));
  assert.equal(await suffix.text(), '789');
  const invalid = await store.mediaResponse(new Request(url, { headers: { Range: 'bytes=40-' } }));
  assert.equal(invalid.status, 416);
  const head = await store.mediaResponse(new Request(url, { method: 'HEAD' }));
  assert.equal(head.headers.get('content-length'), '10');
  assert.equal(await head.text(), '');
  assert.equal(within(root, root + '-sibling'), false);
  await fs.unlink(path.join(work.path, '01.mp3'));
  assert.equal((await store.mediaResponse(new Request(url))).status, 404);
});

test('纯 MP4 作品和混合媒体作品都会入库，视频只从已登记路径播放', async t => {
  const { root, write, store } = await fixture(t);
  await write('RJ234567/movie.mp4', '0123456789');
  await write('RJ345678/01.mp3', 'audio');
  await write('RJ345678/bonus.mp4', 'video');
  const library = await store.addRoot(root);
  assert.equal(library.works.length, 2);
  const videoOnly = library.works.find(work => work.rjId === 'RJ234567');
  assert.equal(videoOnly.audioCount, 0);
  assert.equal(videoOnly.videoCount, 1);
  assert.deepEqual(videoOnly.formats, ['MP4']);
  const mixed = library.works.find(work => work.rjId === 'RJ345678');
  assert.equal(mixed.audioCount, 1);
  assert.equal(mixed.videoCount, 1);
  const entry = (await store.getEntries(videoOnly.id)).find(item => item.type === 'video');
  assert.equal(entry.url, mediaUrl(videoOnly.id, 'movie.mp4'));
  const response = await store.mediaResponse(new Request(entry.url, { headers: { Range: 'bytes=3-6' } }));
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-type'), 'video/mp4');
  assert.equal(await response.text(), '3456');
  await assert.rejects(store.registeredPath(videoOnly.id, 'movie.mp4', ['audio']), /未登记/);
  await write('RJ234567/unindexed.mp4', 'private');
  await assert.rejects(store.resolveMedia(mediaUrl(videoOnly.id, 'unindexed.mp4')), /未登记/);
  assert.equal((await store.mediaResponse(new Request(mediaUrl(videoOnly.id, '../secret.mp4')))).status, 404);
});

test('常见视频容器（m4v / mkv / webm / mov）会被识别为视频并返回正确 MIME 与 Range', async t => {
  const { root, write, store } = await fixture(t);
  await write('RJ456789/a.m4v', '0123456789');
  await write('RJ456789/b.mkv', 'abcdefghij');
  await write('RJ456789/c.webm', 'klmnopqrst');
  await write('RJ456789/d.mov', 'uvwxyz0123');
  const library = await store.addRoot(root);
  const work = library.works.find(item => item.rjId === 'RJ456789');
  assert.equal(work.videoCount, 4);
  assert.deepEqual(work.formats, ['M4V', 'MKV', 'MOV', 'WEBM']);
  const entries = (await store.getEntries(work.id)).filter(item => item.type === 'video');
  assert.equal(entries.length, 4);
  const expected = {
    '.m4v': 'video/mp4',
    '.mkv': 'video/x-matroska',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
  };
  for (const entry of entries) {
    const res = await store.mediaResponse(new Request(entry.url, { headers: { Range: 'bytes=1-4' } }));
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('content-type'), expected[entry.extension]);
    assert.equal((await res.text()).length, 4);
  }
});

test('重启后索引 AVI 和高清传输流，排除 TypeScript 源码及播放列表', async t => {
  const { directory, root, write, store } = await fixture(t);
  await write('RJ456789/old.mp4', '0123456789');
  const [old] = (await store.addRoot(root)).works;
  await write('RJ456789/clip.AVI', '0123456789');
  for (const [ext, start, step] of [['TS', 0, 188], ['mts', 4, 192], ['m2ts', 4, 192], ['m2t', 0, 204]]) {
    const data = Buffer.alloc(step * 3);
    for (let i = 0; i < 3; i++) data[start + i * step] = 0x47;
    await write('RJ456789/clip.' + ext, data);
  }
  for (const ext of ['ts', 'mts', 'm3u8', 'mpd', 'url']) {
    await write('RJ456789/docs.' + ext, 'export const url = "https://example.test/";'.repeat(20));
  }
  const reloaded = new LibraryStore(path.join(directory, 'data'));
  const [work] = (await reloaded.init()).works;
  assert.equal(work.id, old.id);
  assert.equal(work.videoCount, 6);
  assert.deepEqual(work.formats, ['AVI', 'M2T', 'M2TS', 'MP4', 'MTS', 'TS']);
  for (const entry of await reloaded.getEntries(work.id)) {
    if (entry.name.startsWith('docs.')) {
      assert.equal(entry.url, null);
      await assert.rejects(reloaded.registeredPath(work.id, entry.path, ['video']), /未登记/);
    } else if (entry.name.startsWith('clip.')) {
      const response = await reloaded.mediaResponse(new Request(entry.url, { headers: { Range: 'bytes=1-4' } }));
      assert.equal(response.status, 206);
      assert.equal(response.headers.get('content-type'), entry.extension === '.avi' ? 'video/x-msvideo' : 'video/mp2t');
      assert.equal((await response.arrayBuffer()).byteLength, 4);
    }
  }
});

test('批量 DLsite 匹配只接受唯一且名称吻合的候选，已同步作品和模糊候选保持原状', async t => {
  const calls = [];
  const searchCard = (id, title, circle = '音声社') => `<li data-list_item_product_id="${id}"><dd class="work_name"><a>${title}</a></dd><dd class="maker_name"><a>${circle}</a></dd></li>`;
  const { root, write, store } = await fixture(t, { fetch: async url => {
    calls.push(url);
    if (url.includes('/fsr/ajax/')) {
      if (url.includes(encodeURIComponent('唯一的雨夜'))) return Response.json({ search_result: '<li data-list_item_product_id="RJ234567"><dt class="work_name"><a>唯一的雨夜</a></dt><ul><li>特典</li></ul><dd class="maker_name"><a>音声社</a></dd></li>' });
      if (url.includes(encodeURIComponent('相同的作品'))) return Response.json({ search_result: searchCard('RJ345678', '相同的作品') + searchCard('RJ456789', '相同的作品') });
      if (url.includes(encodeURIComponent('圈名冲突'))) return Response.json({ search_result: searchCard('RJ567890', '圈名冲突', '错误社团') });
      if (url.includes(encodeURIComponent('失败的候选'))) return Response.json({ search_result: searchCard('RJ789012', '失败的候选') });
      if (url.includes(encodeURIComponent('分页候选'))) return Response.json({ search_result: searchCard('RJ890123', '分页候选'), page_info: { count: 31, last_indice: 30 } });
      if (url.includes(encodeURIComponent('资料冲突'))) return Response.json({ search_result: searchCard('RJ901234', '资料冲突') });
      return Response.json({ search_result: '' });
    }
    const requestedId = new URL(url).searchParams.get('workno') || new URL(url).searchParams.get('product_id');
    if (requestedId === 'RJ123456') return Response.json([{ product_id: requestedId, work_name: '已有资料', maker_name: '社团' }]);
    if (requestedId === 'RJ234567') return Response.json([{ product_id: requestedId, work_name: '唯一的雨夜', maker_name: '音声社' }]);
    if (requestedId === 'RJ901234') return Response.json([{ product_id: requestedId, work_name: '另一部作品', maker_name: '音声社' }]);
    throw new Error('offline');
  } });
  for (const folder of ['RJ123456', '唯一的雨夜', '相同的作品', '圈名冲突', '失败的候选', '分页候选', '资料冲突', 'RJ678901']) await write(`${folder}/01.mp3`);
  const library = await store.addRoot(root);
  const byTitle = title => library.works.find(work => work.title === title);
  const synced = byTitle('RJ123456');
  await store.syncMetadata(synced.id);
  await store.updateWork(synced.id, { title: '自定义标题' });
  const conflict = byTitle('圈名冲突');
  store.work(conflict.id).circle = '正确社团';
  const failedCandidate = byTitle('失败的候选');
  await store.updateWork(failedCandidate.id, { favorite: true });
  const progress = [];
  const result = await store.batchSyncMetadata(value => progress.push(value));
  assert.deepEqual({ total: result.total, matched: result.matched, skipped: result.skipped, failed: result.failed }, { total: 8, matched: 1, skipped: 4, failed: 3 });
  assert.equal(progress.at(-1).processed, 8);
  assert.equal(store.work(synced.id).title, '自定义标题');
  assert.equal(store.work(byTitle('唯一的雨夜').id).rjId, 'RJ234567');
  assert.equal(store.work(byTitle('唯一的雨夜').id).metadataStatus, 'synced');
  assert.equal(store.work(byTitle('相同的作品').id).rjId, null);
  assert.equal(store.work(conflict.id).rjId, null);
  assert.equal(store.work(conflict.id).circle, '正确社团');
  assert.equal(store.work(byTitle('分页候选').id).rjId, null);
  assert.equal(store.work(byTitle('资料冲突').id).rjId, null);
  assert.equal(store.work(failedCandidate.id).rjId, null);
  assert.equal(store.work(failedCandidate.id).metadataStatus, 'local');
  assert.equal(store.work(failedCandidate.id).favorite, true);
  assert.equal(store.work(failedCandidate.id).title, '失败的候选');
  assert.equal(store.work(byTitle('RJ678901').id).title, 'RJ678901');
  assert.equal(result.failures.length, 3);
  assert.ok(calls.every(url => url.startsWith('https://www.dlsite.com/')));
  assert.equal(calls.some(url => url.includes('RJ123456') && calls.indexOf(url) > 0), false);
});

test('标题搜索期间手工关联 RJ 不会被批量匹配覆盖', async t => {
  let releaseSearch;
  let searchStarted;
  const started = new Promise(resolve => { searchStarted = resolve; });
  const { root, write, store } = await fixture(t, { fetch: async url => {
    if (url.includes('/fsr/ajax/')) {
      searchStarted();
      return new Promise(resolve => { releaseSearch = () => resolve(Response.json({ search_result: '<li data-list_item_product_id="RJ234567"><dd class="work_name"><a>唯一的雨夜</a></dd></li>' })); });
    }
    throw new Error('不应请求候选作品资料');
  } });
  await write('唯一的雨夜/01.mp3');
  const work = (await store.addRoot(root)).works[0];
  const batch = store.batchSyncMetadata();
  await started;
  await store.updateWork(work.id, { rjId: 'RJ345678' });
  releaseSearch();
  const result = await batch;
  assert.equal(result.skipped, 1);
  assert.equal(result.matched, 0);
  assert.equal(store.work(work.id).rjId, 'RJ345678');
});

test('扫描忽略 junction；扫描后替换路径也不能穿过目录联接', async t => {
  const { root, write, store, directory } = await fixture(t);
  await write('RJ123456/tracks/01.mp3');
  const outside = path.join(directory, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, '01.mp3'), 'private');
  try { await fs.symlink(outside, path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (error.code === 'EPERM') { t.skip('当前运行账户没有创建链接权限'); return; } throw error; }
  const library = await store.addRoot(root);
  assert.equal(library.works.length, 1);
  const work = library.works[0];
  await fs.rename(path.join(work.path, 'tracks'), path.join(work.path, 'old-tracks'));
  await fs.symlink(outside, path.join(work.path, 'tracks'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(store.resolveMedia(mediaUrl(work.id, 'tracks/01.mp3')), /符号链接|目录联接/);
});

test('DLsite JSON 数组资料、可信封面和手工标题共存', async t => {
  const calls = [];
  const { root, write, store } = await fixture(t, { fetch: async url => {
    calls.push(url);
    if (url.includes('product.json')) return Response.json([{ product_id: 'RJ123456', work_name: '雨の夜', maker_name: '音の庭', creaters: { voice_by: [{ name: '雨音' }] }, genres_replaced: [{ name: '癒し' }], intro_s: '雨音<br>深呼吸', image_main: { url: '//img.dlsite.jp/a.jpg' } }]);
    return new Response(PNG);
  } });
  await write('RJ123456/01.wav');
  const work = (await store.addRoot(root)).works[0];
  let updated = await store.syncMetadata(work.id);
  assert.equal(updated.title, '雨の夜');
  assert.equal(updated.circle, '音の庭');
  assert.deepEqual(updated.cvs, ['雨音']);
  assert.deepEqual(updated.tags, ['癒し']);
  assert.equal(updated.description, '雨音\n深呼吸');
  assert.equal(updated.metadataStatus, 'synced');
  assert.match(updated.coverUrl, /^onkyou-media:\/\/cover/);
  assert.equal(calls.length, 2);
  const media = await store.mediaResponse(new Request(updated.coverUrl));
  assert.equal(media.status, 200);
  assert.equal(media.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await media.arrayBuffer()), PNG);
  await store.updateWork(work.id, { title: '我的标题' });
  updated = await store.syncMetadata(work.id);
  assert.equal(updated.title, '我的标题');
});

test('DLsite 接口回退、错误图片域名被拒绝、失败不会阻断本地作品', async t => {
  let failure = false;
  const calls = [];
  const { root, write, store } = await fixture(t, { fetch: async url => {
    calls.push(url);
    if (failure) throw new Error('offline');
    if (url.includes('product.json')) return new Response('unavailable', { status: 503 });
    return Response.json({ RJ123456: { work_name: '回退资料', image_main: 'https://evil.example/cover.png' } });
  } });
  await write('RJ123456/01.mp3');
  const work = (await store.addRoot(root)).works[0];
  assert.equal((await store.syncMetadata(work.id)).title, '回退资料');
  assert.equal(calls.length, 2);
  assert.equal(store.getLibrary().warnings.length, 1);
  failure = true;
  await assert.rejects(store.syncMetadata(work.id), /暂时无法获取/);
  assert.equal(store.getLibrary().works[0].metadataStatus, 'error');
  assert.equal((await store.getEntries(work.id)).length, 1);
  assert.equal(dlsiteUrl('rj123456'), 'https://www.dlsite.com/maniax/work/=/product_id/RJ123456.html');
  assert.throws(() => dlsiteUrl('https://example.com'), /编号无效/);
  assert.throws(() => trustedUrl('https://dlsite.com.evil.example/a.jpg'), /官方资料/);
  assert.throws(() => trustedUrl('http://img.dlsite.jp/a.jpg'), /官方资料/);
});

test('文本大小、字幕读写、缩放与设置边界均校验', async t => {
  const { root, write, store, directory } = await fixture(t);
  await write('RJ123456/01.mp3');
  await write('RJ123456/01.lrc', '[00:01.00]第一句\n[00:03.50]第二句');
  await write('RJ123456/readme.txt', '说明文本');
  await write('RJ123456/large.txt', Buffer.alloc(1024 * 1024 + 1));
  const work = (await store.addRoot(root)).works[0];
  const matched = await store.getTrackSubtitles(work.id, '01.mp3');
  assert.equal(matched.length, 1);
  assert.equal(matched[0].path, '01.lrc');
  assert.equal(matched[0].matched, true);
  const subtitle = await store.getSubtitle(work.id, '01.lrc');
  assert.equal(subtitle.timed, true);
  assert.deepEqual(subtitle.cues, [{ startMs: 1000, endMs: null, text: '第一句' }, { startMs: 3500, endMs: null, text: '第二句' }]);
  await assert.rejects(store.getSubtitle(work.id, 'readme.txt'), /受支持的字幕格式/);
  await assert.rejects(store.getText(work.id, 'large.txt'), /超过 1 MB/);
  await assert.rejects(store.saveSettings({ volume: 2 }), /超出范围/);
  await assert.rejects(store.saveSettings({ libraryZoom: 0.4 }), /超出范围/);
  await assert.rejects(store.saveSettings({ libraryZoom: 2.0 }), /超出范围/);
  await store.saveSettings({ libraryZoom: 1.2 });
  const reloaded = new LibraryStore(path.join(directory, 'data'));
  assert.equal((await reloaded.init()).settings.libraryZoom, 1.2);
  await assert.rejects(store.saveSettings({ playback: { workId: work.id, trackPath: '../secret.mp3', currentTime: 10 } }), /文件夹以外/);
  await assert.rejects(store.updateWork(work.id, { rjId: 'bad' }), /有效作品编号/);
  await assert.rejects(store.updateWork(work.id, { favorite: true, rjId: 'bad' }), /有效作品编号/);
  assert.equal(store.getLibrary().works[0].favorite, false);
});

test('离线文件夹保留收藏，重连后恢复索引；并发写入始终留下完整 JSON', async t => {
  const { root, write, store, directory } = await fixture(t);
  await write('RJ123456/01.mp3');
  const work = (await store.addRoot(root)).works[0];
  await store.updateWork(work.id, { favorite: true });
  const moved = path.join(directory, 'offline');
  await fs.rename(root, moved);
  let library = await store.rescan();
  assert.equal(library.works[0].favorite, true);
  assert.ok(library.roots[0].error);
  await assert.rejects(store.getEntries(work.id), /已移动或无法访问/);
  await fs.rename(moved, root);
  library = await store.rescan();
  assert.equal(library.roots[0].error, undefined);
  assert.equal((await store.getEntries(work.id)).length, 1);
  await Promise.all(Array.from({ length: 15 }, (_, index) => store.saveSettings({ volume: index / 20 })));
  const saved = JSON.parse(await fs.readFile(store.stateFile, 'utf8'));
  assert.equal(saved.settings.volume, 0.7);
  assert.equal(saved.works[0].favorite, true);
  assert.ok(!(await fs.readdir(store.dataDir)).some(name => name.endsWith('.tmp')));
});

test('元数据拒绝错误作品、超大响应和跨域重定向', async t => {
  let mode = 'wrong-id';
  const calls = [];
  const { root, write, store } = await fixture(t, { fetch: async url => {
    calls.push(url);
    if (mode === 'wrong-id') return Response.json([{ product_id: 'RJ999999', work_name: '不相干作品' }]);
    if (mode === 'oversized') return new Response('[]', { headers: { 'Content-Length': String(3 * 1024 * 1024) } });
    return new Response(null, { status: 302, headers: { Location: 'https://evil.example/metadata' } });
  } });
  await write('RJ123456/01.mp3');
  const work = (await store.addRoot(root)).works[0];
  for (const scenario of ['wrong-id', 'oversized', 'redirect']) {
    mode = scenario;
    await assert.rejects(store.syncMetadata(work.id), /暂时无法获取/);
    assert.equal(store.getLibrary().works[0].title, 'RJ123456');
  }
  assert.ok(calls.every(url => url.startsWith('https://www.dlsite.com/')));
});

test('下载封面期间更改 RJ 关联不会写入旧作品资料', async t => {
  let finishImage;
  let imageStarted;
  const started = new Promise(resolve => { imageStarted = resolve; });
  const { root, write, store } = await fixture(t, { fetch: async url => {
    if (url.includes('product.json')) return Response.json([{ product_id: 'RJ123456', work_name: '旧作品标题', image_main: { url: '//img.dlsite.jp/a.jpg' } }]);
    imageStarted();
    return new Promise(resolve => { finishImage = () => resolve(new Response(PNG)); });
  } });
  await write('RJ123456/01.mp3');
  const work = (await store.addRoot(root)).works[0];
  const synchronizing = store.syncMetadata(work.id);
  await started;
  await store.updateWork(work.id, { rjId: 'RJ654321' });
  finishImage();
  await assert.rejects(synchronizing, /请求期间已更改/);
  assert.equal(store.getLibrary().works[0].rjId, 'RJ654321');
  assert.equal(store.getLibrary().works[0].title, 'RJ123456');
  assert.equal(store.getLibrary().works[0].coverUrl, null);
});

test('支持 .jfif 图片格式并作为作品图片索引与本地封面', async t => {
  const { root, write, store } = await fixture(t);
  await write('RJ777888/01.mp3', 'audio');
  await write('RJ777888/cover.jfif', PNG);
  await write('RJ777888/extra.JFIF', PNG);
  const work = (await store.addRoot(root)).works[0];
  assert.equal(work.coverUrl, `${mediaUrl(work.id, 'cover.jfif')}?thumb=1`);
  const entries = await store.getEntries(work.id);
  const images = entries.filter(item => item.type === 'image');
  assert.equal(images.length, 2);
  assert.ok(images.every(item => item.extension.toLowerCase() === '.jfif'));
  const res = await store.mediaResponse(new Request(mediaUrl(work.id, 'extra.JFIF')));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/jpeg');
});

test('常驻同步与局域网监听设置校验并跨重启保存', async t => {
  const { store, directory } = await fixture(t);
  await assert.rejects(store.saveSettings({ backgroundSync: 'yes' }), /常驻同步/);
  await assert.rejects(store.saveSettings({ lanHost: '8.8.8.8' }), /监听地址/);
  await store.saveSettings({ backgroundSync: true, lanHost: '192.168.1.25' });
  const reloaded = new LibraryStore(path.join(directory, 'data'));
  const state = await reloaded.init();
  assert.equal(state.settings.backgroundSync, true);
  assert.equal(state.settings.lanHost, '192.168.1.25');
});

test('DLsite 匹配支持 BJ/VJ、多语言、翻译版原版回溯与本地元数据缓存', async t => {
  const calls = [];
  const { root, write, store } = await fixture(t, {
    fetch: async url => {
      calls.push(url);
      if (url.includes('workno=BJ445566')) {
        return Response.json([{
          product_id: 'BJ445566',
          work_name: '翻译作品',
          maker_id: 'RG_TR',
          maker_name: '翻译社团',
          regist_date: '2026-05-01 00:00:00',
          age_category: 2,
          translation_info: { original_workno: 'RJ112233' },
          genres: [{ name: '音声' }],
        }]);
      }
      if (url.includes('workno=RJ112233')) {
        return Response.json([{
          product_id: 'RJ112233',
          work_name: '原版作品',
          maker_id: 'RG99887',
          maker_name: '原版社团',
          series_id: 'SRI0000000123',
          series_name: '深夜系列',
          creaters: { voice_by: [{ name: '原版声优' }] },
        }]);
      }
      if (url.includes('workno=VJ778899')) {
        return Response.json([{
          product_id: 'VJ778899',
          work_name: '影像作品',
          maker_id: 'RG55555',
          maker_name: '影像社团',
          regist_date: '2025-02-03',
          age_category: 3,
        }]);
      }
      throw new Error(`unexpected url ${url}`);
    },
  });
  await write('BJ445566/01.mp3');
  await write('VJ778899/01.mp3');
  await store.saveSettings({ organizer: { scraperLocale: 'zh_cn' } });
  const lib = await store.addRoot(root);
  const bjWork = lib.works.find(w => w.rjId === 'BJ445566');
  const vjWork = lib.works.find(w => w.rjId === 'VJ778899');

  const syncedBj = await store.syncMetadata(bjWork.id);
  assert.equal(syncedBj.circle, '原版社团');
  assert.equal(syncedBj.makerId, 'RG99887');
  assert.equal(syncedBj.seriesName, '深夜系列');
  assert.equal(syncedBj.releaseDate, '2026-05-01');
  assert.equal(syncedBj.ageCategory, 'R15');
  assert.deepEqual(syncedBj.cvs, ['原版声优']);
  assert.ok(calls.some(u => u.includes('locale=zh_cn')));

  const callCountAfterBj = calls.length;
  // 命中缓存时不再发起网络请求
  const cachedBj = await store.syncMetadata(bjWork.id, null, { useCache: true });
  assert.equal(cachedBj.seriesName, '深夜系列');
  assert.equal(calls.length, callCountAfterBj);

  const syncedVj = await store.syncMetadata(vjWork.id);
  assert.equal(syncedVj.ageCategory, 'R18');
  assert.equal(dlsiteUrl('vj778899'), 'https://www.dlsite.com/maniax/work/=/product_id/VJ778899.html');

  await store.clearMetadataCache();
});

test('桌面歌词设置默认值、合并更新、越界钳制与异常参数校验', async t => {
  const { store, directory } = await fixture(t);
  assert.deepEqual(store.getLibrary().settings.desktopLyrics, DEFAULT_DESKTOP_LYRICS);
  assert.deepEqual(DEFAULT_SETTINGS.desktopLyrics, DEFAULT_DESKTOP_LYRICS);

  await assert.rejects(store.saveSettings({ desktopLyrics: null }), /桌面歌词/);
  await assert.rejects(store.saveSettings({ desktopLyrics: [] }), /桌面歌词/);

  await store.saveSettings({
    desktopLyrics: {
      enabled: true,
      locked: true,
      mode: 'compact',
      align: 'stagger',
      compactContext: 'prev',
      fontSize: 99,
      palette: 'cyan',
      offsetMs: -45000,
      bounds: { x: 120.4, y: 88.6, width: 200, height: 60 },
    },
  });

  const saved = store.getLibrary().settings.desktopLyrics;
  assert.equal(saved.enabled, true);
  assert.equal(saved.locked, true);
  assert.equal(saved.mode, 'compact');
  assert.equal(saved.align, 'stagger');
  assert.equal(saved.compactContext, 'prev');
  assert.equal(saved.fontSize, 56);
  assert.equal(saved.palette, 'cyan');
  assert.equal(saved.offsetMs, -30000);
  assert.deepEqual(saved.bounds, { x: 120, y: 89, width: 360, height: 96 });

  await store.saveSettings({ desktopLyrics: { fontSize: 10, offsetMs: 500, mode: 'unknown', compactContext: 'invalid' } });
  const merged = store.getLibrary().settings.desktopLyrics;
  assert.equal(merged.enabled, true);
  assert.equal(merged.mode, 'compact');
  assert.equal(merged.compactContext, 'prev');
  assert.equal(merged.fontSize, 16);
  assert.equal(merged.offsetMs, 500);

  const reloaded = new LibraryStore(path.join(directory, 'data'));
  const restored = await reloaded.init();
  assert.deepEqual(restored.settings.desktopLyrics, merged);
});

test('移出单个或批量作品仅移除索引、绝不删除源文件，且重扫不复活、支持恢复', async t => {
  const { directory, root, write, store } = await fixture(t);
  await write('RJ100001/01.mp3', 'audio-a');
  await write('RJ100002/01.mp3', 'audio-b');
  await store.addRoot(root);
  const initial = store.getLibrary();
  assert.equal(initial.works.length, 2);

  const target = initial.works.find(w => w.rjId === 'RJ100001');
  const keep = initial.works.find(w => w.rjId === 'RJ100002');
  const withList = await store.createPlaylist('收藏合集');
  await store.addWorkToPlaylist(withList.playlists[0].id, [target.id, keep.id]);
  await store.saveSettings({ playback: { workId: target.id, trackPath: '01.mp3', currentTime: 12 } });

  await assert.rejects(() => Promise.resolve().then(() => store.removeWorks('../invalid')), /作品索引无效/);

  const afterRemove = await store.removeWorks(target.id);
  assert.deepEqual(afterRemove.works.map(w => w.rjId), ['RJ100002']);
  assert.equal(afterRemove.ignoredWorks.length, 1);
  assert.equal(afterRemove.ignoredWorks[0].rjId, 'RJ100001');
  assert.equal(afterRemove.ignoredWorks[0].audioCount, 1);
  assert.deepEqual(afterRemove.ignoredWorks[0].formats, ['MP3']);
  assert.equal(afterRemove.settings.playback, null);
  assert.deepEqual(afterRemove.playlists[0].workIds, [keep.id]);

  // 确认已隐藏作品只开放封面媒体读取，拒绝音频文件访问
  await assert.rejects(store.resolveMedia(mediaUrl(target.id, '01.mp3')), /不在音声库/);

  // 确认磁盘源文件完全保留未被删除
  const diskContent = await fs.readFile(path.join(root, 'RJ100001/01.mp3'), 'utf8');
  assert.equal(diskContent, 'audio-a');

  // 重新扫描与重启后仍保持移出状态
  const rescanned = await store.rescan();
  assert.deepEqual(rescanned.works.map(w => w.rjId), ['RJ100002']);
  const reloaded = new LibraryStore(path.join(directory, 'data'));
  const restoredLib = await reloaded.init();
  assert.deepEqual(restoredLib.works.map(w => w.rjId), ['RJ100002']);
  assert.equal(restoredLib.ignoredWorks.length, 1);

  // 恢复后重新出现在索引中
  const restoredAfter = await reloaded.restoreIgnoredWorks(target.id);
  assert.equal(restoredAfter.ignoredWorks.length, 0);
  assert.deepEqual(restoredAfter.works.map(w => w.rjId).sort(), ['RJ100001', 'RJ100002']);
});

test('deleteWorks 支持回收站与永久删除，严格拦截非法模式、根目录、嵌套父目录及符号链接', async t => {
  const trashed = [];
  const { root, write, store } = await fixture(t, {
    trashItem: async target => {
      trashed.push(target);
      await fs.rm(target, { recursive: true, force: true });
    },
  });
  await write('RJ200001/01.mp3', 'audio-trash');
  await write('RJ200002/01.mp3', 'audio-perm');
  await write('Parent/RJ200003/01.mp3', 'nested');
  await write('Parent/direct.mp3', 'parent-direct');
  await store.addRoot(root);
  const lib = store.getLibrary();
  const wTrash = lib.works.find(w => w.rjId === 'RJ200001');
  const wPerm = lib.works.find(w => w.rjId === 'RJ200002');
  const wParent = lib.works.find(w => path.basename(w.path) === 'Parent');

  // 非法删除模式拒绝
  await assert.rejects(() => Promise.resolve().then(() => store.deleteWorks(wTrash.id, {})), /删除模式无效/);
  await assert.rejects(() => Promise.resolve().then(() => store.deleteWorks(wTrash.id, { mode: 'invalid' })), /删除模式无效/);

  // 禁止删除包含子作品的父目录
  await assert.rejects(store.deleteWorks(wParent.id, { mode: 'permanent' }), /包含其他根目录、作品或已隐藏作品/);

  // 回收站模式删除
  const withList = await store.createPlaylist('待删除');
  await store.addWorkToPlaylist(withList.playlists[0].id, [wTrash.id, wPerm.id]);
  await store.saveSettings({ playback: { workId: wTrash.id, trackPath: '01.mp3', currentTime: 5 } });
  const trashRes = await store.deleteWorks(wTrash.id, { mode: 'trash' });
  assert.deepEqual(trashRes.deletedIds, [wTrash.id]);
  assert.deepEqual(trashRes.failures, []);
  assert.equal(trashed.length, 1);
  assert.equal(trashRes.library.settings.playback, null);
  assert.deepEqual(trashRes.library.playlists[0].workIds, [wPerm.id]);
  await assert.rejects(fs.access(wTrash.path));

  // 永久删除模式直接移除磁盘文件夹
  const permRes = await store.deleteWorks(wPerm.id, { mode: 'permanent' });
  assert.deepEqual(permRes.deletedIds, [wPerm.id]);
  assert.deepEqual(permRes.failures, []);
  await assert.rejects(fs.access(wPerm.path));

  // 单作品根目录禁止删除
  const singleRoot = path.join(root, 'SingleRoot');
  await fs.mkdir(singleRoot, { recursive: true });
  await fs.writeFile(path.join(singleRoot, '01.mp3'), 'solo');
  const soloFixture = await fixture(t, { trashItem: async target => { await fs.rm(target, { recursive: true, force: true }); } });
  await soloFixture.write('01.mp3', 'solo');
  const soloLib = await soloFixture.store.addRoot(soloFixture.root);
  await assert.rejects(soloFixture.store.deleteWorks(soloLib.works[0].id, { mode: 'trash' }), /直接位于音声库根目录/);
  await assert.rejects(soloFixture.store.deleteWorks(soloLib.works[0].id, { mode: 'permanent' }), /直接位于音声库根目录/);

  // 隐藏作品定位仅允许已登记目录内合法作品，且包含已隐藏子作品的父目录禁止删除
  const wNested = store.getLibrary().works.find(w => w.rjId === 'RJ200003');
  await store.removeWorks(wNested.id);
  await assert.rejects(store.deleteWorks(wParent.id, { mode: 'permanent' }), /已隐藏作品/);
  const shown = await store.ignoredPathToShow(wNested.id);
  assert.equal(path.resolve(shown), path.resolve(wNested.path));
  await assert.rejects(store.ignoredPathToShow('../bad'), /作品索引无效/);
});

test('DLsite 同步失败保留真实超时与接口错误详情并写入诊断日志', async t => {
  const { directory, root, write, store } = await fixture(t, {
    fetch: async () => {
      const cause = Object.assign(new Error('connect timeout'), { code: 'UND_ERR_CONNECT_TIMEOUT' });
      throw new TypeError('fetch failed', { cause });
    },
  });
  await write('RJ298293/01.mp3');
  const work = (await store.addRoot(root)).works[0];

  await assert.rejects(
    store.syncMetadata(work.id),
    error => {
      assert.match(error.message, /暂时无法获取/);
      assert.match(error.message, /请求已超时/);
      assert.match(error.message, /UND_ERR_CONNECT_TIMEOUT/);
      assert.match(error.message, /logs\/metadata-sync\.log/);
      return true;
    },
  );

  const logPath = path.join(directory, 'data', 'logs', 'metadata-sync.log');
  const logLines = (await fs.readFile(logPath, 'utf8')).trim().split('\n');
  assert.equal(logLines.length, 1);
  const parsedLog = JSON.parse(logLines[0]);
  assert.equal(parsedLog.rjId, 'RJ298293');
  assert.equal(parsedLog.error.code, 'UND_ERR_CONNECT_TIMEOUT');
  assert.ok(parsedLog.attempts.some(item => item.url.includes('product.json')));

  const multiFixture = await fixture(t, {
    fetch: async url => {
      if (url.includes('product.json')) return new Response('unavailable', { status: 503 });
      return Response.json([]);
    },
  });
  await multiFixture.write('RJ654321/01.mp3');
  const secondWork = (await multiFixture.store.addRoot(multiFixture.root)).works[0];
  await assert.rejects(
    multiFixture.store.syncMetadata(secondWork.id),
    error => {
      assert.match(error.message, /product\.json:.*503/);
      assert.match(error.message, /info\/ajax:.*未返回该作品资料/);
      return true;
    },
  );
});

test('createElectronFetch 兼容空体状态码、伪头清洗、重定向与流中断', async () => {
  const { EventEmitter } = require('node:events');
  const makeMockNet = handler => ({
    request(opts) {
      const req = new EventEmitter();
      req.headers = {};
      req.aborted = false;
      req.setHeader = (k, v) => { req.headers[k] = v; };
      req.abort = () => { req.aborted = true; };
      req.followRedirect = () => { req.followed = true; };
      req.end = () => handler(req, opts);
      return req;
    },
  });

  const electronFetch = createElectronFetch(makeMockNet((req, opts) => {
    if (opts.url.includes('/empty')) {
      const res = new EventEmitter();
      res.statusCode = 204;
      res.headers = { ':status': '204', 'x-bad\r\n': 'ignored', 'x-ok': 'yes' };
      queueMicrotask(() => req.emit('response', res));
      return;
    }
    if (opts.url.includes('/redirect')) {
      queueMicrotask(() => req.emit('redirect', 302, 'GET', 'https://www.dlsite.com/next', { ':status': '302', location: 'https://www.dlsite.com/next' }));
      return;
    }
    if (opts.url.includes('/drop')) {
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = {};
      queueMicrotask(() => {
        req.emit('response', res);
        res.emit('aborted');
      });
      return;
    }
    if (opts.url.includes('/end-throws')) {
      throw new Error('sync end error');
    }
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = { 'content-type': 'application/json' };
    queueMicrotask(() => {
      req.emit('response', res);
      res.emit('data', Buffer.from('{"ok":true}'));
      res.emit('end');
    });
  }));

  await assert.rejects(electronFetch('file:///C:/secret.txt'), /HTTP\/HTTPS/);

  const okRes = await electronFetch('https://www.dlsite.com/ok');
  assert.equal(okRes.status, 200);
  assert.equal(await okRes.text(), '{"ok":true}');

  const emptyRes = await electronFetch('https://www.dlsite.com/empty');
  assert.equal(emptyRes.status, 204);
  assert.equal(emptyRes.body, null);
  assert.equal(emptyRes.headers.get('x-ok'), 'yes');

  const redirRes = await electronFetch('https://www.dlsite.com/redirect', { redirect: 'manual' });
  assert.equal(redirRes.status, 302);
  assert.equal(redirRes.headers.get('location'), 'https://www.dlsite.com/next');

  await assert.rejects(electronFetch('https://www.dlsite.com/redirect', { redirect: 'error' }), /不允许|重定向/);

  const dropRes = await electronFetch('https://www.dlsite.com/drop');
  await assert.rejects(dropRes.text(), err => {
    assert.equal(err.code, 'ECONNRESET');
    assert.match(describeMetadataError(err), /网络连接失败.*ECONNRESET/);
    return true;
  });

  await assert.rejects(electronFetch('https://www.dlsite.com/end-throws'), /sync end error/);
});

test('诊断日志支持 1MB 轮转、只读跳过落盘与不可写目录兜底', async t => {
  const { directory, root, write, store } = await fixture(t, {
    fetch: async () => new Response('fail', { status: 500 }),
  });
  await write('RJ111222/01.mp3');
  const work = (await store.addRoot(root)).works[0];
  const logDir = path.join(directory, 'data', 'logs');
  const logFile = path.join(logDir, 'metadata-sync.log');
  await fs.mkdir(logDir, { recursive: true });
  await fs.writeFile(logFile, 'x'.repeat(1024 * 1024 + 10));

  await assert.rejects(store.syncMetadata(work.id), /HTTP 500/);
  const rotated = await fs.stat(`${logFile}.1`);
  assert.ok(rotated.size > 1024 * 1024);
  const freshLog = JSON.parse((await fs.readFile(logFile, 'utf8')).trim());
  assert.equal(freshLog.rjId, 'RJ111222');

  const roStore = new LibraryStore(path.join(directory, 'ro-data'), { readOnly: true });
  await roStore.init();
  await roStore._logMetadataError({ action: 'test', rjId: 'RJ111222', error: new Error('ignored') });
  await assert.rejects(fs.access(path.join(directory, 'ro-data', 'logs', 'metadata-sync.log')));

  // 将 logs 占用为普通文件模拟日志目录不可写，不能掩盖主业务错误
  const blocked = await fixture(t, { fetch: async () => new Response('denied', { status: 403 }) });
  await blocked.write('RJ333444/01.mp3');
  const blockedWork = (await blocked.store.addRoot(blocked.root)).works[0];
  await fs.writeFile(path.join(blocked.directory, 'data', 'logs'), 'not-a-dir');
  await assert.rejects(blocked.store.syncMetadata(blockedWork.id), /HTTP 403/);
});

test('reloadFromDisk 仅在扫描代次、根目录或新增未知作品变化时重扫磁盘', async t => {
  const { directory, root, write, store } = await fixture(t);
  await write('RJ123456/01.mp3', 'audio-1');
  const initial = await store.addRoot(root);
  const work = initial.works[0];
  assert.ok(store.state.scanId);

  const daemon = new LibraryStore(path.join(directory, 'data'), { readOnly: true });
  await daemon.init();
  let rescanCalls = 0;
  const originalRescan = daemon._performRescan.bind(daemon);
  daemon._performRescan = async () => {
    rescanCalls += 1;
    return originalRescan();
  };

  // 收藏、播放列表、播放进度和音量变更不应触发全盘重扫，但数据需实时同步且条目仍可读取。
  await store.updateWork(work.id, { favorite: true, title: '新标题' });
  const withPlaylist = await store.createPlaylist('常听');
  await store.addWorkToPlaylist(withPlaylist.playlists[0].id, work.id);
  await store.saveSettings({ volume: 0.42, playback: { workId: work.id, trackPath: '01.mp3', currentTime: 12 } });
  const afterMeta = await daemon.reloadFromDisk();
  assert.equal(rescanCalls, 0);
  assert.equal(afterMeta.works[0].favorite, true);
  assert.equal(afterMeta.works[0].title, '新标题');
  assert.equal(afterMeta.playlists.length, 1);
  assert.equal(afterMeta.settings.volume, 0.42);
  assert.equal(afterMeta.settings.playback.currentTime, 12);
  assert.equal((await daemon.getEntries(work.id)).length, 1);

  // 新增作品并 rescan() 后 scanId 变化，守护进程必须重扫以获取新作品条目。
  await write('RJ654321/02.mp3', 'audio-2');
  const rescanned = await store.rescan();
  const afterRescan = await daemon.reloadFromDisk();
  assert.equal(rescanCalls, 1);
  assert.equal(afterRescan.works.length, 2);
  const newWork = rescanned.works.find(item => item.rjId === 'RJ654321');
  assert.equal((await daemon.getEntries(newWork.id)).length, 1);

  // 整理重命名会改变 work.id 与目录路径，scanId 变化后守护进程应重扫并可读取新 id 的条目。
  const renamed = await store.organizeWork(work.id, { rename: true, folderIcon: false });
  assert.equal(renamed.renamed, true);
  assert.notEqual(renamed.work.id, work.id);
  const afterOrganize = await daemon.reloadFromDisk();
  assert.equal(rescanCalls, 2);
  assert.ok(afterOrganize.works.some(item => item.id === renamed.work.id));
  assert.equal((await daemon.getEntries(renamed.work.id)).length, 1);

  // 移除根目录会触发重扫并清空作品。
  await store.removeRoot(initial.roots[0].id);
  const afterRemove = await daemon.reloadFromDisk();
  assert.equal(rescanCalls, 3);
  assert.equal(afterRemove.works.length, 0);

  // 旧版无 scanId 的 library.json 在仅改收藏时也不应重复扫盘。
  await write('RJ999888/01.mp3', 'audio-3');
  const legacyRoot = await store.addRoot(root);
  const legacySaved = JSON.parse(await fs.readFile(store.stateFile, 'utf8'));
  delete legacySaved.scanId;
  await fs.writeFile(store.stateFile, JSON.stringify(legacySaved, null, 2));
  const legacyDaemon = new LibraryStore(path.join(directory, 'data'), { readOnly: true });
  await legacyDaemon.init();
  let legacyRescanCalls = 0;
  const legacyOriginalRescan = legacyDaemon._performRescan.bind(legacyDaemon);
  legacyDaemon._performRescan = async () => {
    legacyRescanCalls += 1;
    return legacyOriginalRescan();
  };
  legacySaved.works[0].favorite = true;
  await fs.writeFile(store.stateFile, JSON.stringify(legacySaved, null, 2));
  const legacyAfter = await legacyDaemon.reloadFromDisk();
  assert.equal(legacyRescanCalls, 0);
  assert.equal(legacyAfter.works.length, legacyRoot.works.length);
  assert.equal(legacyAfter.works[0].favorite, true);
});

test('recentSearches 校验去重、长度与 50 条上限并跨重启保存', async t => {
  const { directory, store } = await fixture(t);
  await assert.rejects(store.saveSettings({ recentSearches: 'not-array' }), /最近搜索/);

  const longTerm = 'a'.repeat(160);
  const raw = ['  RJ123456  ', 'rj123456', '', '   ', 42, longTerm, ...Array.from({ length: 60 }, (_, i) => `关键词-${i}`)];
  const saved = await store.saveSettings({ recentSearches: raw });
  assert.equal(saved.recentSearches.length, 50);
  assert.equal(saved.recentSearches[0], 'RJ123456');
  assert.equal(saved.recentSearches[1].length, 120);
  assert.equal(saved.recentSearches[2], '关键词-0');

  const reloaded = new LibraryStore(path.join(directory, 'data'));
  const state = await reloaded.init();
  assert.deepEqual(state.settings.recentSearches, saved.recentSearches);
});
