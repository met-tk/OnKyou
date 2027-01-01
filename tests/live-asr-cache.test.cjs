'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
  DEFAULT_LIVE_ASR_SETTINGS,
  LIVE_ASR_MODELS,
  LIVE_ASR_BACKENDS,
  LIVE_ASR_RUNTIME_MANIFEST,
  sanitizeLiveAsrSettings,
  buildModelFileUrls,
  validateRuntimeManifest,
} = require('../desktop/live-asr-manifest.cjs');
const {
  computeAudioFingerprint,
  buildCacheKey,
  mergeCoveredRanges,
  findMissingRanges,
  mergeSegmentCues,
  patchCueTranslations,
  formatSrtTimestamp,
  formatSrt,
  calculateCoverageStats,
  createEmptyCacheEntry,
  readCacheEntry,
  writeCacheEntry,
  getCacheDirStats,
  clearCacheDir,
} = require('../desktop/live-asr-cache.cjs');
const { parseSubtitle } = require('../desktop/subtitles.cjs');

async function makeTempDir(prefix) {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}

test('实时字幕设置清洗与模型 URL 清单生成（官方源与 hf-mirror 切换）', () => {
  const defaults = sanitizeLiveAsrSettings(null);
  assert.deepEqual(defaults, DEFAULT_LIVE_ASR_SETTINGS);
  assert.equal(defaults.enabled, true);
  assert.equal(defaults.autoStartNoSubtitle, true);
  assert.equal(defaults.saveBesideAudio, true);
  assert.equal(sanitizeLiveAsrSettings({ saveBesideAudio: false }).saveBesideAudio, false);
  assert.equal(defaults.allowLanClients, true);
  assert.equal(defaults.modelId, 'anime-whisper-ct2-fp16');
  assert.equal(defaults.channelMode, 'dual-merge');
  assert.equal(defaults.preloadMode, 'full-track');

  const customDir = path.resolve(os.tmpdir(), 'onkyou-asr-custom-test');
  const cleaned = sanitizeLiveAsrSettings({
    enabled: false,
    modelId: 'non-existent-model',
    modelSource: 'hf-mirror',
    device: 'cuda',
    channelMode: 'left',
    preloadMode: 'lookahead',
    vadThreshold: 0.01,
    vadSpeechPadMs: 9999,
    vadMinSilenceMs: 100,
    noSpeechThreshold: 1.5,
    idleUnloadMinutes: -5,
    customStorageDir: 'relative/path/bad',
  }, { ...DEFAULT_LIVE_ASR_SETTINGS, customStorageDir: customDir });

  assert.equal(cleaned.enabled, false);
  assert.equal(cleaned.modelId, 'anime-whisper-ct2-fp16');
  assert.equal(cleaned.modelSource, 'hf-mirror');
  assert.equal(cleaned.device, 'cuda');
  assert.equal(cleaned.channelMode, 'left');
  assert.equal(cleaned.preloadMode, 'lookahead');
  assert.equal(cleaned.vadThreshold, 0.1);
  assert.equal(cleaned.vadSpeechPadMs, 1500);
  assert.equal(cleaned.vadMinSilenceMs, 200);
  assert.equal(cleaned.noSpeechThreshold, 0.98);
  assert.equal(cleaned.idleUnloadMinutes, 0);
  assert.equal(cleaned.customStorageDir, customDir);

  assert.equal(LIVE_ASR_BACKENDS['faster-whisper'].supported, true);
  assert.equal(LIVE_ASR_BACKENDS['whisper.cpp'].planned, true);

  const fp16Model = LIVE_ASR_MODELS.find(m => m.id === 'anime-whisper-ct2-fp16');
  const int8Model = LIVE_ASR_MODELS.find(m => m.id === 'anime-whisper-ct2-int8');
  const v2Model = LIVE_ASR_MODELS.find(m => m.id === 'whisper-large-v2');
  assert.equal(fp16Model.forbidInitialPrompt, true);
  assert.equal(int8Model.forbidInitialPrompt, true);
  assert.equal(v2Model.forbidInitialPrompt, false);

  const hfUrls = buildModelFileUrls('anime-whisper-ct2-fp16', 'huggingface');
  assert.equal(hfUrls.find(f => f.name === 'model.bin').url, 'https://huggingface.co/quantumcookie/anime-whisper-ct2-fp16/resolve/main/model.bin');
  assert.equal(hfUrls.find(f => f.name === 'model.bin').fallbackUrl, 'https://hf-mirror.com/quantumcookie/anime-whisper-ct2-fp16/resolve/main/model.bin');

  const mirrorUrls = buildModelFileUrls('anime-whisper-ct2-int8', 'hf-mirror');
  const prep = mirrorUrls.find(f => f.name === 'preprocessor_config.json');
  assert.equal(prep.url, 'https://hf-mirror.com/quantumcookie/anime-whisper-ct2-int8/resolve/main/preprocessor_config.json');
  assert.ok(prep.urls.includes('https://hf-mirror.com/quantumcookie/anime-whisper-ct2-fp16/resolve/main/preprocessor_config.json'));

  const largeV2Urls = buildModelFileUrls('whisper-large-v2', 'huggingface');
  assert.ok(largeV2Urls.some(f => f.name === 'vocabulary.txt'));
  assert.ok(!largeV2Urls.some(f => f.name === 'preprocessor_config.json'));

  const badManifest = validateRuntimeManifest({ version: '1.0.0', entry: '../evil.exe' });
  assert.equal(badManifest.valid, false);
  const goodManifest = validateRuntimeManifest({ schemaVersion: 1, version: '1.0.0', variant: 'cuda12', entry: 'python.exe' });
  assert.equal(goodManifest.valid, true);
  assert.equal(goodManifest.manifest.cuda, true);

  assert.match(LIVE_ASR_RUNTIME_MANIFEST.sha256, /^[0-9a-f]{64}$/);
  assert.equal(LIVE_ASR_RUNTIME_MANIFEST.sizeBytes, 1429671139);
});

test('音频指纹不受目录改名影响且对头尾内容敏感', async t => {
  const dir = await makeTempDir('onkyou-asr-fp-');
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));

  const subA = path.join(dir, 'folder-a');
  const subB = path.join(dir, 'folder-b');
  await fsp.mkdir(subA, { recursive: true });
  await fsp.mkdir(subB, { recursive: true });

  // 构造大于 128KB 的模拟音频，验证头 64KB + 尾 64KB 指纹。
  const payload = Buffer.alloc(200 * 1024, 0x22);
  payload.write('RIFF-HEAD-AUDIO', 0, 'utf8');
  payload.write('TAIL-END-MARKER', payload.length - 32, 'utf8');

  const fileA = path.join(subA, 'track01.wav');
  const fileB = path.join(subB, 'renamed_track.wav');
  await fsp.writeFile(fileA, payload);
  await fsp.writeFile(fileB, payload);

  const fpA = await computeAudioFingerprint(fileA);
  const fpB = await computeAudioFingerprint(fileB);
  assert.equal(fpA, fpB);
  assert.match(fpA, /^[0-9a-f]{64}$/);

  // 修改尾部字节，指纹必须变化。
  const alteredTail = Buffer.from(payload);
  alteredTail[alteredTail.length - 1] = 0x99;
  const fileC = path.join(subB, 'altered_tail.wav');
  await fsp.writeFile(fileC, alteredTail);
  const fpC = await computeAudioFingerprint(fileC);
  assert.notEqual(fpC, fpA);

  const key1 = buildCacheKey({ fingerprint: fpA, modelId: 'anime-whisper-ct2-fp16', channelMode: 'dual-merge' });
  const key2 = buildCacheKey({ fingerprint: fpA, modelId: 'anime-whisper-ct2-fp16', channelMode: 'left' });
  assert.notEqual(key1, key2);
  assert.match(key1, /^[0-9a-f]{32}$/);
});

test('稀疏覆盖区间合并与缺失区间计算正确', () => {
  const merged = mergeCoveredRanges([
    [30000, 50000],
    [0, 15000],
    [12500, 30000],
    [60000, 75000],
    [75000, 80000],
    [5000, 5000],
    [-10, 5000],
  ]);
  assert.deepEqual(merged, [[0, 50000], [60000, 80000]]);

  const missingAll = findMissingRanges(merged, 0, 100000);
  assert.deepEqual(missingAll, [[50000, 60000], [80000, 100000]]);

  const missingMid = findMissingRanges(merged, 45000, 65000);
  assert.deepEqual(missingMid, [[50000, 60000]]);

  const missingCovered = findMissingRanges(merged, 1000, 49000);
  assert.deepEqual(missingCovered, []);

  const stats = calculateCoverageStats(merged, 100000, 10000);
  assert.equal(stats.coveredMs, 70000);
  assert.equal(stats.bufferedUntilMs, 50000);
  assert.equal(stats.progressPct, 70);
});

test('overlap 重叠窗口字幕合并：去重、双耳不同台词共存、已定稿旧句绝不改写', () => {
  const initial = mergeSegmentCues([], [
    { startMs: 1000, endMs: 4200, text: 'お帰りなさい、今日も頑張ったね。', channel: 'left' },
    { startMs: 12000, endMs: 15200, text: 'もう少し近くにおいでよ', channel: 'left' },
  ], 1);

  assert.equal(initial.changed, true);
  assert.equal(initial.cues.length, 2);
  assert.equal(initial.nextSeq, 2);
  const finalizedSnapshot = structuredClone(initial.cues);

  // 下一个 2.5s overlap 窗口 [12500, 32500] 识别结果：
  // 1) 重复边界句（起止时间略有偏移、标点变化）-> 应去重
  // 2) 被窗口边缘截断的残片 -> 应去重
  // 3) 同时间右声道完全不同的低语（双耳 ASMR 场景）-> 应保留
  // 4) 后续新台词 -> 应追加
  const second = mergeSegmentCues(initial.cues, [
    { startMs: 12150, endMs: 15400, text: 'もう少し近くにおいでよ。', channel: 'left' },
    { startMs: 13800, endMs: 15100, text: '近くにおいで', channel: 'left' },
    { startMs: 12300, endMs: 14900, text: 'ふふっ、耳が赤いよ', channel: 'right' },
    { startMs: 16500, endMs: 19800, text: 'このままゆっくり休んでいいんだよ', channel: 'both', translatedText: '就这样慢慢休息也没关系哦' },
  ], initial.nextSeq);

  assert.equal(second.changed, true);
  assert.equal(second.added.length, 2);
  assert.equal(second.cues.length, 4);

  // 验证已定稿旧句完全未被改写（零闪烁）
  for (const oldCue of finalizedSnapshot) {
    const found = second.cues.find(c => c.id === oldCue.id);
    assert.deepEqual(found, oldCue);
  }

  assert.ok(second.cues.some(c => c.text === 'ふふっ、耳が赤いよ' && c.channel === 'right' && c.seq === 2));
  assert.ok(second.cues.some(c => c.text === 'このままゆっくり休んでいいんだよ' && c.translatedText === '就这样慢慢休息也没关系哦' && c.seq === 2));
  assert.ok(second.cues[0].startMs <= second.cues[1].startMs);
  assert.ok(second.cues[1].startMs <= second.cues[2].startMs);
  assert.ok(second.cues[2].startMs <= second.cues[3].startMs);
});

test('SRT 格式化可被现有 subtitles.cjs 精确往返解析，且缓存支持原子落盘与清理', async t => {
  const dir = await makeTempDir('onkyou-asr-cache-');
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));

  assert.equal(formatSrtTimestamp(3723456), '01:02:03,456');

  const cues = [
    { id: 'c1-0', seq: 1, startMs: 1200, endMs: 3800, text: 'おはよう' },
    { id: 'c2-0', seq: 2, startMs: 5000, endMs: 8500, text: 'おやすみ', translatedText: '晚安' },
  ];
  const srt = formatSrt(cues);
  const parsed = parseSubtitle(srt, '.srt');
  assert.equal(parsed.timed, true);
  assert.equal(parsed.cues.length, 2);
  assert.deepEqual(parsed.cues[0], { startMs: 1200, endMs: 3800, text: 'おはよう' });
  assert.deepEqual(parsed.cues[1], { startMs: 5000, endMs: 8500, text: 'おやすみ\n晚安' });

  const cacheKey = buildCacheKey({ fingerprint: 'a'.repeat(64), modelId: 'anime-whisper-ct2-fp16', channelMode: 'dual-merge' });
  const entry = createEmptyCacheEntry({
    cacheKey,
    fingerprint: 'a'.repeat(64),
    modelId: 'anime-whisper-ct2-fp16',
    channelMode: 'dual-merge',
    durationMs: 60000,
  });
  entry.seq = 2;
  entry.coveredRanges = [[0, 60000]];
  entry.complete = true;
  entry.cues = cues;

  await writeCacheEntry(dir, entry);
  const loaded = await readCacheEntry(dir, cacheKey);
  assert.equal(loaded.cacheKey, cacheKey);
  assert.equal(loaded.complete, true);
  assert.equal(loaded.seq, 2);
  assert.deepEqual(loaded.coveredRanges, [[0, 60000]]);
  assert.equal(loaded.cues.length, 2);

  const stats = await getCacheDirStats(dir);
  assert.equal(stats.count, 1);
  assert.ok(stats.totalBytes > 0);

  const cleared = await clearCacheDir(dir);
  assert.equal(cleared.removedFiles, 1);
  assert.equal(await readCacheEntry(dir, cacheKey), null);

  // 非法 cacheKey 防路径穿越
  await assert.rejects(() => readCacheEntry(dir, '../evil'), /缓存键格式无效/);
  assert.equal(fs.existsSync(path.join(dir, 'cache')), true);
});

test('patchCueTranslations 原地更新译文推进 seq，formatSrt 支持三态导出，翻译设置清洗生效', () => {
  const settings = sanitizeLiveAsrSettings({
    subtitleDisplayMode: 'translated',
    translateEnabled: true,
    translateProvider: 'openai-compat',
    translateModelId: 'invalid-model',
    translateApiBaseUrl: 'https://api.example.com/v1///',
    translateApiKey: 'sk-valid-key',
    translateApiModel: 'gpt-4o-mini',
  });
  assert.equal(settings.subtitleDisplayMode, 'translated');
  assert.equal(settings.translateEnabled, true);
  assert.equal(settings.translateProvider, 'openai-compat');
  assert.equal(settings.translateModelId, 'sakura-7b-qwen2.5-q4km');
  assert.equal(settings.translateApiBaseUrl, 'https://api.example.com/v1');
  assert.equal(settings.translateApiKey, 'sk-valid-key');
  assert.equal(settings.translateApiModel, 'gpt-4o-mini');

  const badSettings = sanitizeLiveAsrSettings({
    subtitleDisplayMode: 'unknown',
    translateApiBaseUrl: 'ftp://evil.example.com',
    translateApiKey: 'bad\nkey',
  });
  assert.equal(badSettings.subtitleDisplayMode, 'bilingual');
  assert.equal(badSettings.translateApiBaseUrl, '');
  assert.equal(badSettings.translateApiKey, '');

  const record = {
    seq: 2,
    cues: [
      { id: 'c1-0', seq: 1, startMs: 1000, endMs: 3000, text: 'おはよう' },
      { id: 'c2-0', seq: 2, startMs: 4000, endMs: 6000, text: 'おやすみ' },
    ],
  };
  const patched = patchCueTranslations(record, [{ id: 'c1-0', translatedText: '早上好' }]);
  assert.equal(patched.changed, true);
  assert.equal(patched.seq, 3);
  assert.equal(record.seq, 3);
  assert.equal(record.cues[0].translatedText, '早上好');
  assert.equal(record.cues[0].seq, 3);
  assert.equal(record.cues[1].seq, 2);

  // 相同译文重复写入应为空操作不递增 seq
  const noop = patchCueTranslations(record, [{ id: 'c1-0', translatedText: '早上好' }]);
  assert.equal(noop.changed, false);
  assert.equal(record.seq, 3);

  // formatSrt 三态验证（translated 模式对未译句平滑回退原文）
  const origSrt = formatSrt(record.cues, { displayMode: 'original' });
  assert.ok(origSrt.includes('おはよう'));
  assert.equal(origSrt.includes('早上好'), false);

  const trSrt = formatSrt(record.cues, { displayMode: 'translated' });
  assert.ok(trSrt.includes('早上好'));
  assert.equal(trSrt.includes('おはよう'), false);
  assert.ok(trSrt.includes('おやすみ'));

  const biSrt = formatSrt(record.cues, { displayMode: 'bilingual' });
  assert.ok(biSrt.includes('おはよう\n早上好'));
});
