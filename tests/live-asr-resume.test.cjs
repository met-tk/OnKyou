'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { LiveAsrScheduler } = require('../desktop/live-asr-scheduler.cjs');
const { LiveAsrService } = require('../desktop/live-asr-service.cjs');
const { readCacheEntry, writeCacheEntry, patchCueTranslations } = require('../desktop/live-asr-cache.cjs');
const { readTrackProgress } = require('../desktop/live-asr-export.cjs');
const { DEFAULT_LIVE_ASR_SETTINGS } = require('../desktop/live-asr-manifest.cjs');

async function setup(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'onkyou-resume-'));
  const audioPath = path.join(root, '01.wav');
  await fsp.writeFile(audioPath, 'track one');
  const schedulers = [];
  t.after(async () => {
    for (const scheduler of schedulers) await scheduler.dispose();
    await fsp.rm(root, { recursive: true, force: true });
  });
  function session(folder, options = {}) {
    const dir = path.join(root, folder);
    const settings = { ...DEFAULT_LIVE_ASR_SETTINGS, ...options };
    const jobs = [];
    const translated = [];
    const errors = [];
    const scheduler = new LiveAsrScheduler({
      getSettings: () => settings,
      getStorageDir: () => dir,
      getAudioDurationMs: async () => 100000,
      lookaheadMs: 40000,
      overlapMs: 0, // 仅检查任务区间，实际识别仍保留接缝上下文。
      logError: (message, error) => errors.push([message, error]),
      manager: {
        async transcribe({ startSec, durationSec }) {
          jobs.push([startSec, startSec + durationSec]);
          const startMs = startSec * 1000;
          return { segments: startMs === 15000 ? [] : [{ startMs, endMs: startMs + 2000, text: '原句' + startMs }] };
        },
        async cancel() {},
      },
      canTranslate: async () => true,
      translator: {
        async translateBatch({ items }) {
          translated.push(...items.map(item => item.text));
          return items.map(item => ({ id: item.id, translatedText: '译' + item.text }));
        },
      },
    });
    schedulers.push(scheduler);
    async function focus(positionMs, clientId = 'desktop') {
      const focus = await scheduler.focusTrack({ audioPath, positionMs, clientId, seek: true });
      await scheduler.waitUntilIdle();
      return scheduler.getTrackSnapshot(focus.trackKey);
    }
    return { dir, settings, scheduler, jobs, translated, errors, focus };
  }
  return { root, audioPath, session };
}

test('跳播保存 0–40、70–100 秒，换数据目录仅补中间 30 秒，全轨重开无需运行时', async t => {
  const { audioPath, root, session } = await setup(t);
  const first = session('first', { preloadMode: 'lookahead', translateEnabled: true });
  await first.focus(0);
  const partial = await first.focus(70000);
  assert.deepEqual(partial.coveredRanges, [[0, 40000], [70000, 100000]]);
  assert.equal(partial.progressPct, 70);
  assert.ok(partial.cues.length && partial.cues.every(cue => cue.translatedText));
  assert.deepEqual(first.errors, []);
  await first.scheduler.dispose();

  const next = session('next', { translateEnabled: true });
  const complete = await next.focus(0, 'lan:phone');
  assert.deepEqual(next.jobs, [[40, 60], [60, 70]]);
  assert.deepEqual(next.translated, ['原句40000', '原句60000']);
  assert.equal(complete.complete, true);
  assert.deepEqual(complete.coveredRanges, [[0, 100000]]);
  assert.ok(complete.cues.every(cue => cue.translatedText));
  const cache = await readCacheEntry(next.dir, complete.trackKey);
  const progress = await readTrackProgress(audioPath, complete.trackKey);
  assert.deepEqual(cache.cues, complete.cues);
  assert.deepEqual(progress.cues, complete.cues);
  assert.deepEqual(progress.coveredRanges, complete.coveredRanges);
  await next.scheduler.dispose();

  const replay = new LiveAsrService({ dataDir: path.join(root, 'new-computer') });
  try {
    await replay.updateSettings({ translateEnabled: true });
    let probes = 0;
    replay.scheduler.canTranslate = () => { probes++; return false; };
    const active = await replay.focusTrack({ audioPath, positionMs: 34000 });
    assert.equal(active.sessionActive, true);
    assert.equal(active.complete, true);
    await replay.scheduler.waitUntilIdle();
    assert.equal(probes, 0);
    assert.equal(replay.manager.backend.isRunning(), false);
    assert.equal(replay.translator.localBackend.isRunning(), false);
    const restored = await replay.getTrackDelta({ audioPath });
    assert.deepEqual(restored.cues, complete.cues);
    assert.equal(restored.progressPct, 100);
  } finally {
    await replay.dispose();
  }
});

test('旧缓存只补未译句，关闭作品写入后仅用应用缓存，再开启时自动补存', async t => {
  const { audioPath, root, session } = await setup(t);
  const first = session('app', { saveBesideAudio: false });
  const original = await first.focus(0);
  assert.deepEqual((await fsp.readdir(root)).sort(), ['01.wav', 'app']);
  const cache = await readCacheEntry(first.dir, original.trackKey);
  patchCueTranslations(cache, [{ id: cache.cues[0].id, translatedText: '已译' }]);
  await writeCacheEntry(first.dir, cache);
  await first.scheduler.dispose();
  const second = session('app', { translateEnabled: true });
  const result = await second.focus(0);
  assert.deepEqual(second.jobs, []);
  assert.deepEqual(second.translated, cache.cues.slice(1).map(cue => cue.text));
  assert.equal(result.cues[0].translatedText, '已译');
  assert.deepEqual((await readTrackProgress(audioPath, result.trackKey)).cues, result.cues);
  for (const mode of ['original', 'translated', 'bilingual']) {
    assert.match(await fsp.readFile(audioPath + '.onkyou.' + mode + '.srt', 'utf8'), /-->/);
  }
});

test('桌面和手机并发聚焦不重复识别，同路径替换音频不会复用旧结果', async t => {
  const { audioPath, session } = await setup(t);
  const run = session('app', { translateEnabled: true });
  const [desktop, phone] = await Promise.all([run.focus(0), run.focus(0, 'lan:phone')]);
  assert.equal(desktop.trackKey, phone.trackKey);
  assert.equal(run.jobs.reduce((sum, [a, b]) => sum + b - a, 0), 100);
  assert.equal(new Set(run.translated).size, run.translated.length);
  await fsp.writeFile(audioPath, 'replacement audio');
  const replaced = await run.focus(0);
  assert.notEqual(replaced.trackKey, desktop.trackKey);
  assert.equal(run.jobs.reduce((sum, [a, b]) => sum + b - a, 0), 200);
  assert.deepEqual(run.errors, []);
});

test('作品副本无法写入时，应用缓存仍可续跑并正确识别小于 250ms 的空洞', async t => {
  const { root, session } = await setup(t);
  await fsp.mkdir(path.join(root, '.01.wav.onkyou.asr.json'));
  const first = session('app');
  const snap = await first.focus(0);
  const cached = await readCacheEntry(first.dir, snap.trackKey);
  cached.coveredRanges = [[0, 20000], [20200, 100000]];
  cached.complete = true;
  await writeCacheEntry(first.dir, cached);
  await first.scheduler.dispose();
  const second = session('app');
  const complete = await second.focus(0);
  assert.deepEqual(second.jobs, [[20, 20.2]]);
  assert.deepEqual(complete.coveredRanges, [[0, 100000]]);
  assert.equal(complete.complete, true);
});
