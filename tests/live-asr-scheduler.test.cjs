'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
  probeHardware,
  resolveStorageDir,
  LiveAsrManager,
  PythonSidecarBackend,
  downloadFileWithResume,
} = require('../desktop/live-asr-manager.cjs');
const { LiveAsrService } = require('../desktop/live-asr-service.cjs');

async function makeTempDir(prefix) {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function makeFakeHeaders(map) {
  const lower = new Map(Object.entries(map).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return { get: key => lower.get(String(key).toLowerCase()) ?? null };
}

class MockSidecarBackend {
  constructor({
    onLoad,
    onTranscribe,
    chunkDelayMs = 20,
  } = {}) {
    this.onLoad = onLoad;
    this.onTranscribe = onTranscribe;
    this.chunkDelayMs = chunkDelayMs;
    this.running = false;
    this.loaded = null;
    this.loadCalls = [];
    this.transcribeCalls = [];
    this.cancelCalls = [];
    this.unloadCalls = 0;
    this.shutdownCalls = 0;
    this.activeTasks = new Map();
  }

  isRunning() {
    return this.running;
  }

  async start() {
    this.running = true;
    return { port: 19999, pid: 12345, device: 'cuda', computeType: 'float16', modelLoaded: false };
  }

  async loadModel(params) {
    this.loadCalls.push(params);
    if (this.onLoad) {
      const res = await this.onLoad(params, this);
      this.loaded = params;
      return res;
    }
    this.loaded = params;
    return { ok: true, device: params.device === 'auto' ? 'cuda' : params.device, computeType: params.computeType };
  }

  async transcribe(params) {
    this.transcribeCalls.push(params);
    if (this.onTranscribe) {
      return this.onTranscribe(params, this);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.activeTasks.delete(params.taskId);
        const startMs = Math.round(params.startSec * 1000);
        const endMs = Math.round((params.startSec + params.durationSec) * 1000);
        resolve({
          ok: true,
          taskId: params.taskId,
          cancelled: false,
          segments: [
            {
              startMs: startMs + 500,
              endMs: Math.min(endMs, startMs + 2500),
              text: `台词@${path.basename(params.audioPath)}:${startMs}`,
              channel: params.channelMode === 'dual-merge' ? 'left' : params.channelMode,
            },
          ],
          elapsedMs: this.chunkDelayMs,
        });
      }, this.chunkDelayMs);
      this.activeTasks.set(params.taskId, {
        cancel: () => {
          clearTimeout(timer);
          this.activeTasks.delete(params.taskId);
          resolve({ ok: true, taskId: params.taskId, cancelled: true, segments: [] });
        },
        fail: err => {
          clearTimeout(timer);
          this.activeTasks.delete(params.taskId);
          reject(err);
        },
      });
    });
  }

  async cancel(taskId) {
    this.cancelCalls.push(taskId);
    const active = this.activeTasks.get(taskId);
    if (active) active.cancel();
    return { ok: true, cancelled: Boolean(active) };
  }

  async unload() {
    this.unloadCalls += 1;
    this.loaded = null;
    return { ok: true };
  }

  async shutdown() {
    this.shutdownCalls += 1;
    this.running = false;
    this.loaded = null;
    for (const active of this.activeTasks.values()) active.cancel();
  }
}

test('硬件探测正确识别多卡最大显存并推荐模型，缺失 nvidia-smi 时安全降级 CPU', async () => {
  const withGpu = await probeHardware({
    execFileImpl: (_cmd, _args, _opts, cb) => {
      cb(null, 'NVIDIA GeForce GTX 1660, 6144 MiB, 551.86\nNVIDIA GeForce RTX 4070 Ti, 12288 MiB, 560.94\n');
    },
  });
  assert.equal(withGpu.hasNvidia, true);
  assert.equal(withGpu.gpuName, 'NVIDIA GeForce RTX 4070 Ti');
  assert.equal(withGpu.vramMb, 12288);
  assert.equal(withGpu.driverVersion, '560.94');
  assert.equal(withGpu.recommendedComputeType, 'float16');
  assert.equal(withGpu.recommendedModelId, 'anime-whisper-ct2-fp16');

  const midGpu = await probeHardware({
    execFileImpl: (_cmd, _args, _opts, cb) => {
      cb(null, 'NVIDIA GeForce RTX 4060, 8192 MiB, 560.94\n');
    },
  });
  assert.equal(midGpu.recommendedComputeType, 'int8');
  assert.equal(midGpu.recommendedModelId, 'anime-whisper-ct2-int8');

  const noGpu = await probeHardware({
    execFileImpl: (_cmd, _args, _opts, cb) => {
      const err = new Error('ENOENT');
      err.code = 'ENOENT';
      cb(err, '');
    },
  });
  assert.equal(noGpu.hasNvidia, false);
  assert.equal(noGpu.cudaSupported, false);
  assert.equal(noGpu.recommendedComputeType, 'int8');
  assert.match(noGpu.summary, /CPU/);
});

test('下载断点续传（.part + Range 206）、SHA-256 校验与运行时/模型本地导入导出校验', async t => {
  const root = await makeTempDir('onkyou-asr-dl-');
  t.after(() => fsp.rm(root, { recursive: true, force: true }));

  const dataDir = path.join(root, 'data');
  await fsp.mkdir(dataDir, { recursive: true });
  const paths = resolveStorageDir(dataDir);
  assert.equal(paths.isCustom, false);
  assert.equal(paths.baseDir, path.join(dataDir, 'live-asr'));
  assert.throws(() => resolveStorageDir(dataDir, 'relative/dir'), /绝对路径/);

  // 1. 测试 .part 断点续传与 SHA-256 原子替换
  const fullData = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ');
  const expectedHash = sha256Hex(fullData);
  const destFile = path.join(root, 'downloads', 'model.bin');
  await fsp.mkdir(path.dirname(destFile), { recursive: true });
  // 预先写入前 16 字节模拟中断后的 .part
  await fsp.writeFile(`${destFile}.part`, fullData.subarray(0, 16));

  let seenRange = '';
  const mockResumeFetch = async (_url, opts) => {
    seenRange = opts.headers.Range || '';
    assert.equal(seenRange, 'bytes=16-');
    const rest = fullData.subarray(16);
    return {
      status: 206,
      headers: makeFakeHeaders({
        'Content-Range': `bytes 16-${fullData.length - 1}/${fullData.length}`,
        'Content-Length': rest.length,
      }),
      body: (async function* () {
        yield rest.subarray(0, 10);
        yield rest.subarray(10);
      })(),
    };
  };

  const dlRes = await downloadFileWithResume({
    urls: ['https://huggingface.co/quantumcookie/anime-whisper-ct2-fp16/resolve/main/model.bin'],
    destPath: destFile,
    expectedSha256: expectedHash,
    kind: 'model',
    fetchImpl: mockResumeFetch,
    customFetch: true,
  });
  assert.equal(dlRes.sha256, expectedHash);
  assert.deepEqual(await fsp.readFile(destFile), fullData);
  assert.equal(fs.existsSync(`${destFile}.part`), false);

  // 2. SHA-256 不匹配必须删除 .part 且报错
  const badDest = path.join(root, 'downloads', 'corrupt.bin');
  await assert.rejects(() => downloadFileWithResume({
    urls: ['https://huggingface.co/quantumcookie/anime-whisper-ct2-fp16/resolve/main/model.bin'],
    destPath: badDest,
    expectedSha256: '0'.repeat(64),
    kind: 'model',
    fetchImpl: async () => ({
      status: 200,
      headers: makeFakeHeaders({ 'Content-Length': fullData.length }),
      arrayBuffer: async () => fullData,
    }),
    customFetch: true,
  }), /SHA-256/);
  assert.equal(fs.existsSync(`${badDest}.part`), false);
  assert.equal(fs.existsSync(badDest), false);

  // 3. 运行时与模型本地目录导入、校验及删除
  const manager = new LiveAsrManager({ dataDir });
  const badRuntimeSrc = path.join(root, 'bad-runtime');
  await fsp.mkdir(badRuntimeSrc, { recursive: true });
  await assert.rejects(() => manager.importRuntime(badRuntimeSrc), /便携运行时/);

  const goodRuntimeSrc = path.join(root, 'good-runtime');
  await fsp.mkdir(goodRuntimeSrc, { recursive: true });
  await fsp.writeFile(path.join(goodRuntimeSrc, 'manifest.json'), JSON.stringify({
    schemaVersion: 1,
    version: '1.0.0',
    variant: 'cuda12',
    entry: 'python.exe',
    backend: 'faster-whisper',
  }));
  await fsp.writeFile(path.join(goodRuntimeSrc, 'python.exe'), 'fake-python-binary');
  const rtInfo = await manager.importRuntime(goodRuntimeSrc);
  assert.equal(rtInfo.ready, true);
  assert.equal(rtInfo.cuda, true);

  const modelSrc = path.join(root, 'good-model');
  await fsp.mkdir(modelSrc, { recursive: true });
  for (const name of ['model.bin', 'config.json', 'preprocessor_config.json', 'tokenizer.json', 'vocabulary.json']) {
    await fsp.writeFile(path.join(modelSrc, name), `content:${name}`);
  }
  const importedModel = await manager.importModel('anime-whisper-ct2-fp16', modelSrc);
  assert.equal(importedModel.ready, true);
  assert.ok(importedModel.sizeBytes > 0);

  const deleted = await manager.deleteModel('anime-whisper-ct2-fp16');
  assert.equal(deleted.ready, false);
});

test('Sidecar 管理器：严禁 anime-whisper 传 initial_prompt、CUDA_OOM 自动降级 INT8、空闲自动卸载与熔断', async t => {
  const root = await makeTempDir('onkyou-asr-mgr-');
  t.after(() => fsp.rm(root, { recursive: true, force: true }));

  const dataDir = path.join(root, 'data');
  await fsp.mkdir(dataDir, { recursive: true });

  let loadAttempt = 0;
  const backend = new MockSidecarBackend({
    onLoad: async params => {
      loadAttempt += 1;
      if (loadAttempt === 1 && params.computeType === 'float16') {
        const err = new Error('CUDA out of memory');
        err.code = 'CUDA_OOM';
        throw err;
      }
      return { ok: true, device: 'cuda', computeType: params.computeType };
    },
  });

  const manager = new LiveAsrManager({
    dataDir,
    backend,
    idleUnloadUnitMs: 40, // 测试加速：1 分钟等价于 40ms
    maxConsecutiveCrashes: 2,
  });
  manager.setIdleUnloadMinutes(1);
  t.after(() => manager.shutdown());

  // 1. anime-whisper 禁止 initial_prompt 硬护栏
  await assert.rejects(() => manager.transcribe({
    taskId: 't-bad',
    audioPath: path.join(root, 'a.wav'),
    startSec: 0,
    durationSec: 5,
    modelId: 'anime-whisper-ct2-fp16',
    initialPrompt: 'forbidden prompt',
  }), /严禁传入 initial_prompt/);

  // 2. CUDA_OOM 自动降级 INT8 重试成功并记录中文提示
  const res = await manager.transcribe({
    taskId: 't-oom-ok',
    audioPath: path.join(root, 'a.wav'),
    startSec: 0,
    durationSec: 10,
    modelId: 'anime-whisper-ct2-fp16',
  });
  assert.equal(res.ok, true);
  assert.equal(backend.loadCalls.length, 2);
  assert.equal(backend.loadCalls[0].computeType, 'float16');
  assert.equal(backend.loadCalls[1].computeType, 'int8');
  assert.equal(manager.activeComputeType, 'int8');
  assert.match(manager.fallbackNotice, /INT8/);

  const sentPayload = backend.transcribeCalls[0];
  assert.equal('initialPrompt' in sentPayload, false);
  assert.equal('initial_prompt' in sentPayload, false);
  assert.equal(sentPayload.conditionOnPreviousText, false);
  assert.equal(sentPayload.wordTimestamps, false);

  // 3. 空闲自动释放显存
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(backend.unloadCalls >= 1);
  assert.equal(manager.loadedModelId, null);

  // 4. 连续崩溃熔断保护
  manager._handleUnexpectedCrash({ code: 1, stderr: 'segfault 1' });
  assert.equal(manager.circuitOpen, false);
  manager._handleUnexpectedCrash({ code: 1, stderr: 'segfault 2' });
  assert.equal(manager.circuitOpen, true);
  assert.equal(manager.sidecarState, 'circuit-open');
  await assert.rejects(() => manager.ensureReady({ modelId: 'anime-whisper-ct2-fp16' }), /熔断/);
  manager.resetCircuit();
  assert.equal(manager.circuitOpen, false);
});

test('P0 Seek 抢占 P1、整轨补齐后自动保存并释放，不预热其他音轨', async t => {
  const root = await makeTempDir('onkyou-asr-sched-');
  t.after(() => fsp.rm(root, { recursive: true, force: true }));

  const dataDir = path.join(root, 'data');
  const workDir = path.join(root, 'work-rj123456');
  await fsp.mkdir(dataDir, { recursive: true });
  await fsp.mkdir(workDir, { recursive: true });

  const track1 = path.join(workDir, '01_intro.wav');
  const track2 = path.join(workDir, '02_whisper.wav');
  await fsp.writeFile(track1, Buffer.from('FAKE-AUDIO-TRACK-1-CONTENT'));
  await fsp.writeFile(track2, Buffer.from('FAKE-AUDIO-TRACK-2-CONTENT'));

  let activeTranscribeStarted;
  let startedCount = 0;
  const startedHook = () => {
    startedCount += 1;
    if (activeTranscribeStarted) activeTranscribeStarted(startedCount);
  };

  const backend = new MockSidecarBackend({
    chunkDelayMs: 35,
    onTranscribe: (params, self) => {
      startedHook();
      return new Promise(resolve => {
        const timer = setTimeout(() => {
          self.activeTasks.delete(params.taskId);
          const startMs = Math.round(params.startSec * 1000);
          const endMs = Math.round((params.startSec + params.durationSec) * 1000);
          resolve({
            ok: true,
            taskId: params.taskId,
            cancelled: false,
            segments: [
              {
                startMs: startMs + 500,
                endMs: Math.min(endMs, startMs + 3000),
                text: `${path.basename(params.audioPath)}@${startMs}`,
                channel: 'left',
              },
            ],
          });
        }, 35);
        self.activeTasks.set(params.taskId, {
          cancel: () => {
            clearTimeout(timer);
            self.activeTasks.delete(params.taskId);
            resolve({ ok: true, taskId: params.taskId, cancelled: true, segments: [] });
          },
        });
      });
    },
  });

  const updates = [];
  const service = new LiveAsrService({
    dataDir,
    backend,
    getAudioDurationMs: async file => (file === track1 ? 90_000 : 30_000),
    onUpdate: ev => updates.push(ev),
    schedulerOptions: {
      p0WindowMs: 15_000,
      p1WindowMs: 20_000,
      overlapMs: 2_500,
    },
  });
  t.after(() => service.dispose());

  // 启动 track1 在 0s，并传入 siblingTracks = [track2]
  const focus1 = await service.focusTrack({
    clientId: 'desktop',
    workId: 'w1',
    trackPath: '01_intro.wav',
    audioPath: track1,
    positionMs: 0,
    playing: true,
    seek: true,
    siblingTracks: [{ workId: 'w1', trackPath: '02_whisper.wav', audioPath: track2 }],
  });
  assert.equal(focus1.sessionActive, true);

  // 等第一段 P0 [0, 15000] 完成并进入 P1 [15000, 35000] 后，立刻 Seek 到 60000ms！
  await new Promise(resolve => {
    const check = count => {
      if (count >= 2) {
        activeTranscribeStarted = null;
        resolve();
      }
    };
    activeTranscribeStarted = check;
    check(startedCount);
  });

  const seekRes = await service.focusTrack({
    clientId: 'desktop',
    workId: 'w1',
    trackPath: '01_intro.wav',
    audioPath: track1,
    positionMs: 60_000,
    playing: true,
    seek: true,
  });
  assert.equal(seekRes.sessionActive, true);

  // 等待当前音轨完成
  await service.scheduler.waitUntilIdle();

  // 1. 验证 P1 曾被 Seek 触发 cancel 中断，且随后立即调度了 60s 的 P0！
  assert.ok(backend.cancelCalls.length >= 1, 'Seek 必须向 Sidecar 发送 cancel 中断旧 P1');
  const p0SeekIndex = backend.transcribeCalls.findIndex(c => c.taskId.startsWith('p0-') && Math.round(c.startSec * 1000) === 60_000);
  assert.ok(p0SeekIndex >= 0, 'Seek 后必须优先调度 60s 的 P0 切片');

  // 2. 验证 full-track 模式最终覆盖 track1 全轨 [0, 90000] 并完成回补 [15000, 60000]
  const delta1 = await service.getTrackDelta({ audioPath: track1, afterSeq: 0 });
  assert.equal(delta1.complete, true);
  assert.equal(delta1.progressPct, 100);
  assert.deepEqual(delta1.coveredRanges, [[0, 90_000]]);
  assert.ok(delta1.cues.length >= 4);

  // 增量 afterSeq 拉取：传最新 seq 返回空增量；传超界 seq 返回 reset: true 全量
  const deltaEmpty = await service.getTrackDelta({ audioPath: track1, afterSeq: delta1.seq });
  assert.equal(deltaEmpty.reset, false);
  assert.equal(deltaEmpty.cues.length, 0);
  const deltaReset = await service.getTrackDelta({ audioPath: track1, afterSeq: delta1.seq + 5 });
  assert.equal(deltaReset.reset, true);
  assert.equal(deltaReset.cues.length, delta1.cues.length);

  // 3. 即使旧客户端传入其他音轨也不会预热，整轨完成后退出进程。
  const delta2 = await service.getTrackDelta({ audioPath: track2, afterSeq: 0 });
  assert.equal(delta2.complete, false);
  assert.deepEqual(delta2.coveredRanges, []);
  assert.ok(backend.transcribeCalls.every(call => call.audioPath === track1));
  assert.equal(backend.running, false);
  assert.equal(backend.shutdownCalls, 1);

  // 4. 未启用翻译时只保存进度及原文，不自动生成空白的译文。
  const workDirFiles = await fsp.readdir(workDir);
  assert.deepEqual(workDirFiles.sort(), [
    '.01_intro.wav.onkyou.asr.json', '01_intro.wav', '01_intro.wav.onkyou.original.srt', '02_whisper.wav',
  ]);

  // 5. 验证导出 SRT 正常落盘且可解析
  const exported = await service.exportSrt({
    audioPath: track1,
    workDir,
    trackName: '01_intro.wav',
  });
  assert.equal(exported.exported, true);
  assert.equal(exported.fileName, '01_intro.srt');
  assert.ok(fs.existsSync(exported.path));
  assert.ok((await fsp.readFile(exported.path, 'utf8')).includes('-->'));

  // 6. 验证局域网脱敏状态绝不包含任何本地路径
  const lanStatus = await service.getLanStatus();
  assert.equal('storage' in lanStatus, false);
  assert.equal(JSON.stringify(lanStatus).includes(dataDir), false);
  assert.ok(updates.some(u => u.type === 'track'));
});

test('lookahead 模式仅领先 90s 停止，且多客户端 P0 优先响应最近 Seek + 关闭局域网共享立即停用手机会话', async t => {
  const root = await makeTempDir('onkyou-asr-multi-');
  t.after(() => fsp.rm(root, { recursive: true, force: true }));

  const dataDir = path.join(root, 'data');
  const workDir = path.join(root, 'work');
  await fsp.mkdir(dataDir, { recursive: true });
  await fsp.mkdir(workDir, { recursive: true });

  const longTrack = path.join(workDir, 'long.wav');
  const phoneTrack = path.join(workDir, 'phone.wav');
  await fsp.writeFile(longTrack, Buffer.from('LONG-TRACK-AUDIO'));
  await fsp.writeFile(phoneTrack, Buffer.from('PHONE-TRACK-AUDIO'));

  const backend = new MockSidecarBackend({ chunkDelayMs: 10 });
  const service = new LiveAsrService({
    dataDir,
    backend,
    getAudioDurationMs: async () => 300_000, // 5 分钟长轨
    schedulerOptions: {
      p0WindowMs: 15_000,
      p1WindowMs: 20_000,
      lookaheadMs: 90_000,
      overlapMs: 2_500,
    },
  });
  t.after(() => service.dispose());

  await service.updateSettings({ preloadMode: 'lookahead' });
  await service.focusTrack({
    clientId: 'desktop',
    audioPath: longTrack,
    positionMs: 0,
    playing: true,
    seek: true,
  });
  await service.scheduler.waitUntilIdle();

  // lookahead 模式下应只缓冲到 ~90s 附近停止，绝不把 300s 整轨全部跑完
  const snap = await service.getTrackDelta({ audioPath: longTrack, afterSeq: 0 });
  assert.equal(snap.complete, false);
  assert.ok(snap.bufferedUntilMs >= 90_000 && snap.bufferedUntilMs <= 115_000, `实际缓冲至 ${snap.bufferedUntilMs}ms`);

  // 多客户端并发：手机端晚于桌面端 Seek 到 phoneTrack，应立即优先响应手机端 P0
  await service.focusTrack({
    clientId: 'desktop',
    audioPath: longTrack,
    positionMs: 180_000,
    playing: true,
    seek: true,
  });
  await service.focusTrack({
    clientId: 'lan:pixel8',
    audioPath: phoneTrack,
    positionMs: 40_000,
    playing: true,
    seek: true,
  });
  await service.scheduler.waitUntilIdle();

  const phoneDelta = await service.getTrackDelta({ audioPath: phoneTrack, afterSeq: 0 });
  assert.ok(phoneDelta.cues.length > 0);
  const firstPhoneCallIdx = backend.transcribeCalls.findIndex(c => c.audioPath === phoneTrack && Math.round(c.startSec * 1000) === 40_000);
  assert.ok(firstPhoneCallIdx >= 0);

  // 关闭 allowLanClients 后立即清理 lan:* 焦点并拒绝后续手机端 focus
  await service.updateSettings({ allowLanClients: false });
  assert.equal(service.scheduler.getClientFocus('lan:pixel8'), null);
  assert.ok(service.scheduler.getClientFocus('desktop') !== null);

  const denied = await service.focusTrack({
    clientId: 'lan:pixel8',
    audioPath: phoneTrack,
    positionMs: 50_000,
    playing: true,
    seek: true,
  });
  assert.equal(denied.sessionActive, false);
  assert.equal(denied.status, 'forbidden');

  const cleared = await service.clearCache();
  assert.equal(cleared.cleared, true);
  assert.ok(cleared.removedFiles >= 2);
});

test('downloadRuntime 嵌套解压、downloadModel 镜像回退与 cancelDownload 取消下载', async t => {
  const root = await makeTempDir('onkyou-asr-rt-dl-');
  t.after(() => fsp.rm(root, { recursive: true, force: true }));

  const dataDir = path.join(root, 'data');
  await fsp.mkdir(dataDir, { recursive: true });

  const runtimeArchive = Buffer.from('FAKE-ZIP-ARCHIVE-BYTES');
  const runtimeSha256 = sha256Hex(runtimeArchive);
  const requestedUrls = [];

  const mockFetch = async (url, opts) => {
    requestedUrls.push(url);
    if (url.includes('runtime.zip')) {
      return {
        status: 200,
        headers: makeFakeHeaders({ 'Content-Length': runtimeArchive.length }),
        arrayBuffer: async () => runtimeArchive,
      };
    }
    if (url.includes('slow-cancel')) {
      return new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      });
    }
    // 模拟 anime-whisper-ct2-int8 仓库缺少 preprocessor_config.json，回退到 fp16 仓库成功。
    if (url.includes('anime-whisper-ct2-int8') && url.endsWith('/preprocessor_config.json')) {
      return { status: 404, headers: makeFakeHeaders({}) };
    }
    const body = Buffer.from(`mock-file:${url}`);
    return {
      status: 200,
      headers: makeFakeHeaders({ 'Content-Length': body.length }),
      arrayBuffer: async () => body,
    };
  };

  const service = new LiveAsrService({
    dataDir,
    fetch: mockFetch,
    extractZip: async (_zipPath, destDir) => {
      // 模拟压缩包内包了一层子目录
      const nested = path.join(destDir, 'onkyou-runtime-v1');
      await fsp.mkdir(nested, { recursive: true });
      await fsp.writeFile(path.join(nested, 'manifest.json'), JSON.stringify({
        schemaVersion: 1,
        version: '1.0.0',
        variant: 'cuda12',
        entry: 'python.exe',
      }));
      await fsp.writeFile(path.join(nested, 'python.exe'), 'fake-python');
    },
  });
  t.after(() => service.dispose());

  const stAfterRt = await service.downloadRuntime({
    urls: ['https://github.com/met-tk/OnKyou/releases/download/asr-runtime-v1/runtime.zip'],
    sha256: runtimeSha256,
  });
  assert.equal(stAfterRt.runtimeReady, true);
  assert.equal(stAfterRt.runtime.cuda, true);

  await service.updateSettings({ modelId: 'anime-whisper-ct2-int8', modelSource: 'hf-mirror' });
  const stAfterModel = await service.downloadModel('anime-whisper-ct2-int8');
  assert.equal(stAfterModel.modelReady, true);
  assert.ok(requestedUrls.some(u => u.startsWith('https://hf-mirror.com/quantumcookie/anime-whisper-ct2-fp16/resolve/main/preprocessor_config.json')));

  // 测试下载中取消
  const pending = service.downloadRuntime({
    urls: ['https://github.com/met-tk/OnKyou/releases/download/asr-runtime-v1/slow-cancel.zip'],
  });
  const pendingReject = assert.rejects(pending, /取消/);
  await new Promise(resolve => setTimeout(resolve, 20));
  const cancelStatus = await service.cancelDownload();
  assert.equal(cancelStatus.download.active, false);
  await pendingReject;
});

test('PythonSidecarBackend 真实子进程 HTTP 协议、Bearer 鉴权、CUDA_OOM 降级与优雅停机', async t => {
  const root = await makeTempDir('onkyou-asr-proc-');
  t.after(() => fsp.rm(root, { recursive: true, force: true }));

  const dataDir = path.join(root, 'data');
  await fsp.mkdir(dataDir, { recursive: true });
  const mockScript = path.join(root, 'mock_sidecar.cjs');
  await fsp.writeFile(mockScript, `'use strict';
const http = require('node:http');
const args = process.argv.slice(2);
const getArg = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ''; };
const token = getArg('--token');
let loadCount = 0;
let loadedModel = null;
const server = http.createServer((req, res) => {
  if (req.headers.authorization !== 'Bearer ' + token) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, code: 'UNAUTHORIZED', error: 'unauthorized' }));
    return;
  }
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, pid: process.pid, modelLoaded: Boolean(loadedModel) }));
      return;
    }
    if (req.method === 'POST' && req.url === '/load') {
      loadCount += 1;
      if (loadCount === 1 && body.computeType === 'float16') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, code: 'CUDA_OOM', error: 'CUDA out of memory' }));
        return;
      }
      loadedModel = body;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, device: 'cuda', computeType: body.computeType }));
      return;
    }
    if (req.method === 'POST' && req.url === '/transcribe') {
      if ('initialPrompt' in body || 'initial_prompt' in body) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'initial_prompt forbidden' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        taskId: body.taskId,
        cancelled: false,
        segments: [{ startMs: 1000, endMs: 3000, text: '子进程实时字幕测试', channel: 'left' }],
      }));
      return;
    }
    if (req.method === 'POST' && req.url === '/unload') {
      loadedModel = null;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === 'POST' && req.url === '/shutdown') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      setTimeout(() => { server.close(() => process.exit(0)); }, 10);
      return;
    }
    res.writeHead(404);
    res.end();
  });
});
process.stdin.resume();
process.stdin.on('end', () => { server.close(() => process.exit(0)); });
server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  process.stdout.write(JSON.stringify({ ready: true, port: addr.port, pid: process.pid, device: 'cuda', computeType: 'float16', modelLoaded: false }) + '\\n');
});
`, 'utf8');

  // 写入占位模型文件使 manager 认为模型已就绪，但使用真实 PythonSidecarBackend 对接 node 模拟子进程。
  const backend = new PythonSidecarBackend({
    sidecarScript: mockScript,
    ffmpegPath: path.join(root, 'ffmpeg.exe'),
    getRuntimeExecutable: async () => process.execPath,
  });
  const manager = new LiveAsrManager({ dataDir, backend });
  t.after(() => manager.shutdown());

  const res = await manager.transcribe({
    taskId: 'sub-1',
    audioPath: path.join(root, 'sample.wav'),
    startSec: 0,
    durationSec: 5,
    modelId: 'anime-whisper-ct2-fp16',
  });
  assert.equal(res.ok, true);
  assert.equal(res.segments[0].text, '子进程实时字幕测试');
  assert.equal(manager.activeComputeType, 'int8');
  assert.match(manager.fallbackNotice, /INT8/);

  const health = await backend.health();
  assert.equal(health.ok, true);
  assert.equal(health.modelLoaded, true);

  await manager.unload();
  const healthAfterUnload = await backend.health();
  assert.equal(healthAfterUnload.modelLoaded, false);

  await manager.shutdown();
  assert.equal(backend.isRunning(), false);
});

test('桌面端与手机端实时字幕开关解耦：电脑开关关闭时手机仍可识别与翻译，关闭不误杀且空闲卸载显存', async t => {
  const root = await makeTempDir('onkyou-asr-decouple-');
  t.after(() => fsp.rm(root, { recursive: true, force: true }));

  const dataDir = path.join(root, 'data');
  await fsp.mkdir(dataDir, { recursive: true });
  const trackA = path.join(root, 'phone-track.wav');
  await fsp.writeFile(trackA, Buffer.alloc(4096, 5));

  let unloadAsrCount = 0;
  let unloadTransCount = 0;
  const asrBackend = new MockSidecarBackend({
    chunkDelayMs: 5,
    onTranscribe: async params => ({
      ok: true,
      taskId: params.taskId,
      cancelled: false,
      audioDurationMs: 12_000,
      segments: [{ startMs: 1000, endMs: 4000, text: 'おはよう', channel: 'left' }],
    }),
  });
  const origUnload = asrBackend.unload.bind(asrBackend);
  asrBackend.unload = async () => { unloadAsrCount += 1; return origUnload(); };

  const mockTranslatorBackend = {
    running: false,
    isRunning() { return this.running; },
    async ensureLoaded({ modelId }) {
      this.running = true;
      return { port: 23334, ngl: 99, modelId, fallbackNotice: '' };
    },
    async completeChat() {
      return '译:おはよう';
    },
    async unload() { this.running = false; unloadTransCount += 1; return { ok: true }; },
    async shutdown() { this.running = false; return { ok: true }; },
  };

  let currentSettings = {
    enabled: false,
    allowLanClients: true,
    translateEnabled: true,
    translateProvider: 'local',
    translateModelId: 'sakura-7b-qwen2.5-q4km',
    modelId: 'anime-whisper-ct2-fp16',
    channelMode: 'dual-merge',
    preloadMode: 'full-track',
  };

  const service = new LiveAsrService({
    dataDir,
    getSettings: () => currentSettings,
    getAudioDurationMs: async () => 12_000,
    backend: asrBackend,
    translatorBackend: mockTranslatorBackend,
  });
  t.after(() => service.dispose());

  // 1. 桌面开关关闭但 allowLanClients=true：桌面端被拦，LAN 状态可用且手机可转写+翻译。
  const lanStatus = await service.getLanStatus();
  assert.equal(lanStatus.available, true);
  assert.equal(lanStatus.enabled, true);
  assert.equal(lanStatus.desktopEnabled, false);
  assert.equal(lanStatus.allowLanClients, true);
  assert.equal(lanStatus.translateAvailable, true);

  const desktopFocus = await service.focusTrack({
    clientId: 'desktop',
    workId: 'w1',
    trackPath: 'phone-track.wav',
    audioPath: trackA,
    durationMs: 12_000,
    positionMs: 0,
    playing: true,
  });
  assert.equal(desktopFocus.sessionActive, false);
  assert.equal(desktopFocus.status, 'disabled');

  const phoneFocus = await service.focusTrack({
    clientId: 'lan:phone-1',
    workId: 'w1',
    trackId: 't1',
    trackPath: 'phone-track.wav',
    audioPath: trackA,
    durationMs: 12_000,
    positionMs: 0,
    playing: true,
    seek: true,
  });
  assert.equal(phoneFocus.sessionActive, true);

  // 等待转写与异步翻译完成。
  const deadline = Date.now() + 3000;
  let delta = null;
  while (Date.now() < deadline) {
    delta = await service.getTrackDelta({ clientId: 'lan:phone-1', audioPath: trackA, afterSeq: 0 });
    if (delta.cues.some(c => c.translatedText === '译:おはよう')) break;
    await new Promise(r => setTimeout(r, 25));
  }
  assert.ok(delta && delta.cues.some(c => c.translatedText === '译:おはよう'), '桌面关闭时手机仍应完成识别与翻译');

  await service.scheduler.waitUntilIdle();
  assert.equal(asrBackend.running, false);
  assert.equal(mockTranslatorBackend.running, false);
  assert.equal(unloadTransCount, 1);
  // 2. 桌面临时打开再关闭开关，不得误杀手机的缓存会话。
  currentSettings = { ...currentSettings, enabled: true };
  await service.updateSettings(currentSettings);
  currentSettings = { ...currentSettings, enabled: false };
  await service.updateSettings(currentSettings);
  await service.stopClient('desktop', { unload: true });
  assert.equal(service.scheduler.getActiveClientCount(), 1);
  assert.equal((await service.getStatus()).lanActiveClients, 1);
  assert.equal(unloadAsrCount, 0);

  // 3. 手机关闭开关并带 unload=true，此时无其他活跃客户端，立刻释放 ASR 与翻译显存。
  const phoneOff = await service.focusTrack({
    clientId: 'lan:phone-1',
    workId: 'w1',
    trackId: 't1',
    enabled: false,
    unload: true,
  });
  assert.equal(phoneOff.sessionActive, false);
  assert.equal(phoneOff.status, 'stopped');
  assert.equal(service.scheduler.getActiveClientCount(), 0);
  assert.equal((await service.getStatus()).lanActiveClients, 0);
  assert.ok(unloadAsrCount >= 1);
  assert.ok(unloadTransCount >= 1);
});

