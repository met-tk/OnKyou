'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { buildCacheKey, computeAudioFingerprint, createEmptyCacheEntry, patchCueTranslations } = require('../desktop/live-asr-cache.cjs');
const { writeTrackSubtitles, readTrackProgress } = require('../desktop/live-asr-export.cjs');
const { matchSubtitles, parseSubtitle } = require('../desktop/subtitles.cjs');

async function fixture(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'onkyou-live-export-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const audio = path.join(dir, '01_雨夜.wav');
  const progress = path.join(dir, '.01_雨夜.wav.onkyou.asr.json');
  await fsp.writeFile(audio, 'audio');
  const params = { fingerprint: await computeAudioFingerprint(audio), modelId: 'whisper-large-v2', channelMode: 'left' };
  const record = createEmptyCacheEntry({ ...params, cacheKey: buildCacheKey(params), durationMs: 10000 });
  record.coveredRanges = [[0, 2000], [5000, 10000]];
  record.seq = 2;
  record.cues = [
    { id: 'a', seq: 1, startMs: 123, endMs: 1200, text: 'おはよう' },
    { id: 'b', seq: 2, startMs: 5400, endMs: 7400, text: 'おやすみ' },
  ];
  const srt = mode => audio + '.onkyou.' + mode + '.srt';
  const parse = async mode => parseSubtitle(await fsp.readFile(srt(mode), 'utf8'), '.srt').cues;
  return { dir, audio, progress, record, srt, parse };
}

test('音轨目录可恢复分散的转录区间和异步译文，导出三种标准 SRT', async t => {
  const { audio, progress, record, srt, parse, dir } = await fixture(t);
  assert.equal(await readTrackProgress(audio, record.cacheKey), null);
  await writeTrackSubtitles(audio, { ...record, audioPath: audio, apiKey: 'PRIVATE' });
  assert.deepEqual(await readTrackProgress(audio, record.cacheKey), record);
  assert.doesNotMatch(await fsp.readFile(progress, 'utf8'), /audioPath|PRIVATE|apiKey/);
  const replay = await writeTrackSubtitles(audio, { ...record, updatedAt: '2030-01-01T00:00:00.000Z' });
  assert.deepEqual(replay.written, []);
  assert.equal((await parse('original')).length, 2);
  await assert.rejects(fsp.stat(srt('translated')), { code: 'ENOENT' });
  await assert.rejects(fsp.stat(srt('bilingual')), { code: 'ENOENT' });
  patchCueTranslations(record, [{ id: 'b', translatedText: '晚安' }]);
  const first = await writeTrackSubtitles(audio, record);
  assert.ok(!first.written.includes(path.basename(srt('original'))));
  assert.deepEqual(await parse('translated'), [{ startMs: 5400, endMs: 7400, text: '晚安' }]);
  assert.equal((await parse('bilingual'))[1].text, 'おやすみ\n晚安');
  patchCueTranslations(record, [{ id: 'a', translatedText: '早安' }]);
  record.coveredRanges = [[0, 10000]];
  record.complete = true;
  await writeTrackSubtitles(audio, record);
  assert.deepEqual((await parse('translated')).map(cue => cue.text), ['早安', '晚安']);
  assert.deepEqual((await parse('bilingual')).map(cue => cue.text), ['おはよう\n早安', 'おやすみ\n晚安']);
  assert.deepEqual(await readTrackProgress(audio, record.cacheKey), record);
  assert.equal(await readTrackProgress(audio, buildCacheKey({ ...record, channelMode: 'right' })), null);
  assert.equal((await fsp.readdir(dir)).some(name => name.endsWith('.tmp')), false);
});

test('静音区间也持久化，并且不创建空白字幕', async t => {
  const { dir, audio, record } = await fixture(t);
  record.cues = [];
  await writeTrackSubtitles(audio, record);
  assert.deepEqual((await readTrackProgress(audio, record.cacheKey)).coveredRanges, record.coveredRanges);
  assert.ok(!(await fsp.readdir(dir)).some(name => name.endsWith('.srt')));
});

test('原有字幕和后续人工修订保持原样，其他导出仍随进度更新', async t => {
  const { audio, record, srt, parse } = await fixture(t);
  const manual = path.join(path.dirname(audio), '01_雨夜.srt');
  await fsp.writeFile(manual, 'manual');
  await fsp.writeFile(srt('original'), 'already there');
  patchCueTranslations(record, [{ id: 'a', translatedText: '早安' }]);
  await writeTrackSubtitles(audio, record);
  await fsp.writeFile(srt('translated'), 'edited manually');
  patchCueTranslations(record, [{ id: 'b', translatedText: '晚安' }]);
  const result = await writeTrackSubtitles(audio, record);
  assert.deepEqual(result.skipped, [path.basename(srt('original')), path.basename(srt('translated'))]);
  assert.equal(await fsp.readFile(manual, 'utf8'), 'manual');
  assert.equal(await fsp.readFile(srt('original'), 'utf8'), 'already there');
  assert.equal(await fsp.readFile(srt('translated'), 'utf8'), 'edited manually');
  assert.equal((await parse('bilingual'))[1].text, 'おやすみ\n晚安');
  assert.deepEqual(await readTrackProgress(audio, record.cacheKey), record);
});

test('拒绝损坏和被修改的进度文件，不覆盖非音境文件', async t => {
  const { audio, progress, record } = await fixture(t);
  await writeTrackSubtitles(audio, record);
  const tampered = JSON.parse(await fsp.readFile(progress, 'utf8'));
  tampered.record.complete = true;
  for (const value of [JSON.stringify(tampered), '{broken', '{"notes":"custom"}']) {
    await fsp.writeFile(progress, value);
    assert.equal(await readTrackProgress(audio, record.cacheKey), null);
    const result = await writeTrackSubtitles(audio, record);
    assert.deepEqual(result.skipped, [path.basename(progress)]);
    assert.equal(await fsp.readFile(progress, 'utf8'), value);
  }
});

test('自动保存字幕可手动选择，不抢占已有字幕或阻止实时补录', () => {
  const entries = ['original', 'translated', 'bilingual'].map(mode => {
    const name = '01_雨夜.wav.onkyou.' + mode + '.srt';
    return { name, parent: 'CD', path: 'CD/' + name, extension: '.srt', type: 'text' };
  });
  const track = 'CD/01_雨夜.wav';
  const generated = matchSubtitles(entries, track);
  assert.equal(generated.length, 3);
  assert.deepEqual(matchSubtitles(entries, 'CD/02.wav'), []);
  assert.deepEqual(matchSubtitles(entries, 'CD/01_雨夜.mp3'), []);
  assert.deepEqual(matchSubtitles(entries, 'CD2/01_雨夜.wav'), []);
  assert.equal(generated.some(item => item.matched), false);
  const user = { name: '01_雨夜.zh.srt', parent: 'CD', path: 'CD/01_雨夜.zh.srt', extension: '.srt', type: 'text' };
  const withUser = matchSubtitles([...entries, user], track);
  assert.deepEqual(withUser.filter(item => item.matched).map(item => item.path), [user.path]);
});
