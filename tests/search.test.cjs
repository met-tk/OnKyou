'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { LibraryStore } = require('../desktop/library.cjs');

test('多关键词跨字段 AND 搜索与 tag > 作品名 > 音轨名 > 兜底字段权重排序', async () => {
  const mod = await import(pathToFileURL(path.resolve(__dirname, '..', 'shared', 'search.ts')).href);
  const { tokenizeSearchQuery, scoreWorkSearch } = mod;

  assert.deepEqual(tokenizeSearchQuery('  耳语\u3000催眠  耳语\t '), ['耳语', '催眠']);
  assert.deepEqual(tokenizeSearchQuery('   '), []);

  const byTagExact = { id: 'tag-exact', title: '普通标题', tags: ['耳语'], trackNames: ['track1'], circle: '其他社团' };
  const byTagPartial = { id: 'tag-partial', title: '普通标题', tags: ['轻柔耳语'], trackNames: ['track1'], circle: '其他社团' };
  const byTitleExact = { id: 'title-exact', title: '耳语', tags: ['治愈'], trackNames: ['track1'], circle: '其他社团' };
  const byTitlePartial = { id: 'title-partial', title: '深夜耳语故事', tags: ['治愈'], trackNames: ['track1'], circle: '其他社团' };
  const byTrackExact = { id: 'track-exact', title: '普通标题', tags: ['治愈'], trackNames: ['耳语'], circle: '其他社团' };
  const byTrackPartial = { id: 'track-partial', title: '普通标题', tags: ['治愈'], trackNames: ['01 贴耳耳语'], circle: '其他社团' };
  const byCircleFallback = { id: 'circle', title: '普通标题', tags: ['治愈'], trackNames: ['track1'], circle: '耳语工坊' };
  const noMatch = { id: 'none', title: '无关', tags: ['治愈'], trackNames: ['track1'], circle: '其他社团' };

  const tokens = tokenizeSearchQuery('耳语');
  const ranked = [noMatch, byCircleFallback, byTrackPartial, byTrackExact, byTitlePartial, byTitleExact, byTagPartial, byTagExact]
    .map(work => ({ id: work.id, score: scoreWorkSearch(work, tokens) }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(item => item.id);

  assert.deepEqual(ranked, [
    'tag-exact',
    'tag-partial',
    'title-exact',
    'title-partial',
    'track-exact',
    'track-partial',
    'circle',
  ]);

  // 多关键词跨字段 AND 匹配：一个词命中 tag，另一个词命中音轨名
  const crossWork = { id: 'cross', title: '夜晚的约定', tags: ['催眠'], trackNames: ['02 秘密耳语'] };
  const partialOnly = { id: 'partial-only', title: '夜晚的约定', tags: ['催眠'], trackNames: ['01 散步'] };
  const multiTokens = tokenizeSearchQuery('催眠 耳语');
  assert.ok(scoreWorkSearch(crossWork, multiTokens) > 0);
  assert.equal(scoreWorkSearch(partialOnly, multiTokens), 0);

  // 多关键词命中权重叠加：tag + title 得分高于 tag + track
  const tagPlusTitle = { title: '雨夜故事', tags: ['耳语'], trackNames: ['01 开场'] };
  const tagPlusTrack = { title: '普通故事', tags: ['耳语'], trackNames: ['01 雨夜'] };
  const twoTokens = tokenizeSearchQuery('耳语 雨夜');
  assert.ok(scoreWorkSearch(tagPlusTitle, twoTokens) > scoreWorkSearch(tagPlusTrack, twoTokens));
});

test('publicWork 动态派生去重、去扩展名的音轨名 trackNames', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-tracknames-'));
  const root = path.join(dir, 'media');
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(path.join(root, 'RJ123456', 'MP3'), { recursive: true });
  await fs.mkdir(path.join(root, 'RJ123456', 'WAV'), { recursive: true });
  await fs.writeFile(path.join(root, 'RJ123456', 'MP3', '01 深夜耳语.mp3'), 'a');
  await fs.writeFile(path.join(root, 'RJ123456', 'WAV', '01 深夜耳语.wav'), 'b');
  await fs.writeFile(path.join(root, 'RJ123456', 'MP3', '02 雨声哄睡.mp3'), 'c');
  await fs.writeFile(path.join(root, 'RJ123456', 'readme.txt'), 'not audio');
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    await fs.rm(dir, { recursive: true, force: true });
  });

  const store = new LibraryStore(dataDir);
  await store.init();
  const lib = await store.addRoot(root);
  assert.deepEqual(lib.works[0].trackNames, ['01 深夜耳语', '02 雨声哄睡']);
  // 不应将 trackNames 冗余写入 library.json
  const saved = JSON.parse(await fs.readFile(store.stateFile, 'utf8'));
  assert.equal('trackNames' in saved.works[0], false);
});
