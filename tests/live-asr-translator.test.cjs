'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
  computeHardwareRecommendation,
  LIVE_ASR_TRANSLATE_MODELS,
  LIVE_ASR_TRANSLATE_RUNTIME_MANIFEST,
  buildTranslateModelFileUrls,
} = require('../desktop/live-asr-manifest.cjs');
const { probeHardware } = require('../desktop/live-asr-manager.cjs');
const {
  SAKURA_SYSTEM_PROMPT,
  buildTranslationMessages,
  parseNumberedTranslations,
  translateBatchWithFallback,
  LocalLlamaTranslator,
  OpenAiCompatTranslator,
} = require('../desktop/live-asr-translator.cjs');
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

test('硬件自动配置推荐 4 档策略与 GGUF 翻译模型 URL 切源', async () => {
  const high = computeHardwareRecommendation({
    hasNvidia: true, gpuName: 'RTX 4070', vramMb: 12288, driverVersion: '560.94', cudaSupported: true, totalRamMb: 32768, cpuCores: 16,
  });
  assert.equal(high.tier, 'high-vram');
  assert.equal(high.coexistenceMode, 'coexist');
  assert.equal(high.recommendedPatch.modelId, 'anime-whisper-ct2-fp16');
  assert.equal(high.recommendedPatch.translateModelId, 'sakura-7b-qwen2.5-q4km');
  assert.equal(high.recommendedPatch.channelMode, 'dual-merge');
  assert.equal(high.recommendedPatch.preloadMode, 'full-track');

  const mid = computeHardwareRecommendation({
    hasNvidia: true, gpuName: 'RTX 4060', vramMb: 8192, driverVersion: '560.94', cudaSupported: true, totalRamMb: 16384, cpuCores: 12,
  });
  assert.equal(mid.tier, 'mid-vram');
  assert.equal(mid.coexistenceMode, 'coexist');
  assert.equal(mid.recommendedPatch.modelId, 'anime-whisper-ct2-int8');
  assert.equal(mid.recommendedPatch.translateModelId, 'sakura-1.5b-qwen2.5-q6k');

  const low6 = computeHardwareRecommendation({
    hasNvidia: true, gpuName: 'RTX 3060 Laptop', vramMb: 6144, driverVersion: '551.86', cudaSupported: true, totalRamMb: 16384, cpuCores: 8,
  });
  assert.equal(low6.tier, 'low-vram');
  assert.equal(low6.recommendedPatch.translateModelId, 'hy-mt-1.5-1.8b-q4km');
  assert.equal(low6.recommendedPatch.preloadMode, 'lookahead');

  const cpu = computeHardwareRecommendation({
    hasNvidia: false, gpuName: '', vramMb: 0, driverVersion: '', cudaSupported: false, totalRamMb: 16384, cpuCores: 8,
  });
  assert.equal(cpu.tier, 'cpu');
  assert.equal(cpu.coexistenceMode, 'cpu');
  assert.equal(cpu.recommendedPatch.device, 'cpu');
  assert.equal(cpu.recommendedPatch.channelMode, 'mono');

  const probed = await probeHardware({
    execFileImpl: (_c, _a, _o, cb) => cb(null, 'NVIDIA GeForce RTX 4070, 12288 MiB, 566.14\n'),
    totalmemImpl: () => 32 * 1024 * 1024 * 1024,
    cpusImpl: () => new Array(16).fill({}),
  });
  assert.equal(probed.totalRamMb, 32768);
  assert.equal(probed.cpuCores, 16);
  assert.equal(probed.recommendation.tier, 'high-vram');

  assert.equal(LIVE_ASR_TRANSLATE_MODELS.length, 3);
  const mirrorUrls = buildTranslateModelFileUrls('sakura-7b-qwen2.5-q4km', 'hf-mirror');
  assert.equal(mirrorUrls[0].url, 'https://hf-mirror.com/SakuraLLM/Sakura-7B-Qwen2.5-v1.0-GGUF/resolve/main/sakura-7b-qwen2.5-v1.0-iq4xs.gguf');
  assert.equal(mirrorUrls[0].fallbackUrl, 'https://huggingface.co/SakuraLLM/Sakura-7B-Qwen2.5-v1.0-GGUF/resolve/main/sakura-7b-qwen2.5-v1.0-iq4xs.gguf');
  assert.match(mirrorUrls[0].sha256, /^[0-9a-f]{64}$/);
  assert.equal(LIVE_ASR_TRANSLATE_RUNTIME_MANIFEST.sha256, '5606966f2ecdff94763d851b3e032cff0b2deb3fe1aa6e59c981c9d01728f34c');
  assert.equal(LIVE_ASR_TRANSLATE_RUNTIME_MANIFEST.sizeBytes, 792501815);
  assert.equal(LIVE_ASR_TRANSLATE_RUNTIME_MANIFEST.approxSizeMb, 756);
});

test('滑动上下文批量翻译编号解析与错配自动降级单句翻译', async () => {
  const req = buildTranslationMessages({
    items: [
      { id: 'c1', text: 'お帰りなさい' },
      { id: 'c2', text: '今日も頑張ったね' },
    ],
    context: [{ text: 'ただいま', translatedText: '我回来了' }],
    promptStyle: 'sakura',
  });
  assert.equal(req.messages[0].content, SAKURA_SYSTEM_PROMPT);
  assert.equal(req.sampling.temperature, 0.1);
  assert.equal(req.sampling.top_p, 0.3);
  assert.equal(req.sampling.frequency_penalty, 0.15);
  assert.match(req.messages[1].content, /\[1\] お帰りなさい/);
  assert.match(req.messages[1].content, /参考上文/);

  const okParsed = parseNumberedTranslations('<think>reasoning</think>\n[1] 欢迎回来\n[2] 今天也辛苦啦', 2);
  assert.equal(okParsed.ok, true);
  assert.deepEqual(okParsed.lines, ['欢迎回来', '今天也辛苦啦']);

  const badParsed = parseNumberedTranslations('[1] 只有一行输出', 3);
  assert.equal(badParsed.ok, false);

  // 批量响应行数错配时自动降级为单句逐条翻译，确保绝不串句
  let callIndex = 0;
  const fallbackResult = await translateBatchWithFallback({
    items: [
      { id: 'a', text: 'おはよう' },
      { id: 'b', text: 'ありがとう' },
      { id: 'c', text: 'おやすみ' },
    ],
    context: [],
    promptStyle: 'sakura',
    completeChat: async ({ messages }) => {
      callIndex += 1;
      if (callIndex === 1) {
        return '[1] 错配漏行只返回了一句';
      }
      const lastLine = messages[1].content.split('\n').at(-1) || '';
      if (lastLine.includes('おはよう')) return '早安';
      if (lastLine.includes('ありがとう')) return '谢谢你';
      if (lastLine.includes('おやすみ')) return '晚安';
      return '';
    },
  });
  assert.equal(callIndex, 4);
  assert.deepEqual(fallbackResult, [
    { id: 'a', translatedText: '早安' },
    { id: 'b', translatedText: '谢谢你' },
    { id: 'c', translatedText: '晚安' },
  ]);
});

test('OpenAiCompatTranslator URL 解析、鉴权与 API Key 报错脱敏', async () => {
  const secretKey = 'sk-super-secret-live-key-987654321';
  let capturedUrl = '';
  let capturedAuth = '';
  const okClient = new OpenAiCompatTranslator({
    fetchImpl: async (url, opts) => {
      capturedUrl = url;
      capturedAuth = opts.headers.Authorization;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ choices: [{ message: { content: '你好世界' } }] }),
      };
    },
  });
  const reply = await okClient.completeChat({
    baseUrl: 'https://api.example.com/v1/',
    apiKey: secretKey,
    model: 'gpt-4o-mini',
    messages: [{ role: 'user', content: 'こんにちは' }],
  });
  assert.equal(capturedUrl, 'https://api.example.com/v1/chat/completions');
  assert.equal(capturedAuth, `Bearer ${secretKey}`);
  assert.equal(reply, '你好世界');

  // 服务端返回包含 API Key 的报错时，抛出异常严禁泄露 Key
  const failClient = new OpenAiCompatTranslator({
    fetchImpl: async () => ({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ error: { message: `Invalid key ${secretKey} with Bearer ${secretKey}` } }),
    }),
  });
  await assert.rejects(
    () => failClient.completeChat({
      baseUrl: 'https://api.example.com/v1/chat/completions',
      apiKey: secretKey,
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'test' }],
    }),
    err => {
      assert.equal(err.message.includes(secretKey), false, '报错信息不得泄露 API Key');
      assert.match(err.message, /HTTP 401/);
      return true;
    }
  );
});

test('LocalLlamaTranslator 真实子进程拉起、OOM 自动降 -ngl 兜底与优雅卸载', async t => {
  const root = await makeTempDir('onkyou-llama-proc-');
  t.after(() => fsp.rm(root, { recursive: true, force: true }));

  const fakeModel = path.join(root, 'fake.gguf');
  await fsp.writeFile(fakeModel, 'GGUF-FAKE-WEIGHTS');

  // 构造一个模拟 llama-server.exe 的 .cmd + .cjs 脚本，测试真实子进程与 OOM 降 ngl 重试
  const scriptPath = path.join(root, 'mock_llama.cjs');
  await fsp.writeFile(scriptPath, `'use strict';
const http = require('node:http');
const args = process.argv.slice(2);
const getArg = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ''; };
const port = Number(getArg('--port'));
const token = getArg('--api-key');
const ngl = Number(getArg('-ngl'));
if (ngl === 99) {
  process.stderr.write('CUDA error: out of memory in cudaMalloc\\n');
  process.exit(1);
}
const server = http.createServer((req, res) => {
  if (req.headers.authorization !== 'Bearer ' + token) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'unauthorized' }));
    return;
  }
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '[1] 译文一\\n[2] 译文二' } }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
});
server.listen(port, '127.0.0.1');
`, 'utf8');

  const wrapperExe = path.join(root, 'llama-server.cmd');
  await fsp.writeFile(wrapperExe, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, 'utf8');

  // 使用直接启动 process.execPath 包装不可行（.cmd 无 shell），改用可注入子类的 spawn 或自定义 node 启动：
  // 直接验证 LocalLlamaTranslator 在自定义可执行路径为 process.execPath 时需传入 script；这里通过小包装覆盖 spawn args 不可改业务代码，
  // 改写 wrapper 为临时 mock：跳过 Windows .cmd 限制，直接测试 LocalLlamaTranslator._spawnAndWait 需真 exe；
  // 更好的方式：测真实 HTTP 协议，通过子进程运行 node 代理并测试完整 LocalLlamaTranslator 降级逻辑！
  const translator = new LocalLlamaTranslator({
    getExecutablePath: async () => process.execPath,
    startTimeoutMs: 5000,
  });
  const origSpawn = translator._spawnAndWait.bind(translator);
  const triedNgls = [];
  translator._spawnAndWait = async ({ modelPath, modelId, ngl }) => {
    triedNgls.push(ngl);
    const { spawn } = require('node:child_process');
    const net = require('node:net');
    const port = await new Promise((resolve, reject) => {
      const s = net.createServer();
      s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
      s.on('error', reject);
    });
    const token = 'test-llama-token';
    const child = spawn(process.execPath, [scriptPath, '--host', '127.0.0.1', '--port', String(port), '--api-key', token, '-m', modelPath, '-ngl', String(ngl)], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    const exited = new Promise(r => child.once('exit', code => r(code)));
    if (ngl === 99) {
      await exited;
      const err = new Error('CUDA out of memory: ' + stderr);
      err.code = 'CUDA_OOM';
      throw err;
    }
    translator.child = child;
    translator.port = port;
    translator.token = token;
    translator.loadedModelId = modelId;
    translator.loadedModelPath = modelPath;
    translator.activeNgl = ngl;
    // 等待监听就绪
    for (let i = 0; i < 30; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`, { headers: { Authorization: `Bearer ${token}` } });
        if (res.status === 200) break;
      } catch { /* retry */ }
      await new Promise(r => setTimeout(r, 30));
    }
    return { port, pid: child.pid, ngl, modelId };
  };
  assert.equal(typeof origSpawn, 'function');
  t.after(() => translator.shutdown());

  const loaded = await translator.ensureLoaded({
    modelId: 'sakura-7b-qwen2.5-q4km',
    modelPath: fakeModel,
    device: 'cuda',
  });
  assert.deepEqual(triedNgls, [99, 24]);
  assert.equal(loaded.ngl, 24);
  assert.match(loaded.fallbackNotice, /-ngl 24/);

  const out = await translator.completeChat({
    messages: [{ role: 'user', content: 'test' }],
    sampling: { temperature: 0.1 },
  });
  assert.equal(out, '[1] 译文一\n[2] 译文二');

  await translator.unload();
  assert.equal(translator.isRunning(), false);
});

test('LiveAsrService 两段式异步翻译、增量推送、三态 SRT 导出、LAN 脱敏与一键应用推荐配置', async t => {
  const root = await makeTempDir('onkyou-asr-tr-svc-');
  t.after(() => fsp.rm(root, { recursive: true, force: true }));

  const dataDir = path.join(root, 'data');
  const workDir = path.join(root, 'work');
  await fsp.mkdir(dataDir, { recursive: true });
  await fsp.mkdir(workDir, { recursive: true });

  const audioFile = path.join(workDir, 'track01.wav');
  await fsp.writeFile(audioFile, Buffer.from('FAKE-AUDIO-FOR-TRANSLATION'));

  const mockAsrBackend = {
    isRunning: () => true,
    start: async () => ({}),
    loadModel: async () => ({ ok: true, device: 'cuda', computeType: 'float16' }),
    transcribe: async params => {
      const startMs = Math.round(params.startSec * 1000);
      if (startMs === 0) {
        return {
          ok: true,
          taskId: params.taskId,
          cancelled: false,
          segments: [
            { startMs: 1000, endMs: 3000, text: 'おはよう', channel: 'left' },
            { startMs: 4000, endMs: 6500, text: '今日もよろしくね', channel: 'right' },
          ],
        };
      }
      return { ok: true, taskId: params.taskId, cancelled: false, segments: [] };
    },
    cancel: async () => ({ ok: true }),
    unload: async () => ({ ok: true }),
    shutdown: async () => ({ ok: true }),
  };

  let translatedCalls = 0;
  const mockTranslatorBackend = {
    running: false,
    isRunning() { return this.running; },
    async ensureLoaded({ modelId }) {
      this.running = true;
      return { port: 23333, ngl: 99, modelId, fallbackNotice: '' };
    },
    async completeChat({ messages }) {
      translatedCalls += 1;
      const content = messages[1].content;
      if (content.includes('[1]') && content.includes('[2]')) {
        return '[1] 早上好\n[2] 今天也请多关照哦';
      }
      return '默认译文';
    },
    async unload() { this.running = false; return { ok: true }; },
    async shutdown() { this.running = false; return { ok: true }; },
  };

  const events = [];
  const service = new LiveAsrService({
    dataDir,
    backend: mockAsrBackend,
    translatorBackend: mockTranslatorBackend,
    getAudioDurationMs: async () => 15_000,
    execFileImpl: (_c, _a, _o, cb) => cb(null, 'NVIDIA GeForce RTX 4070, 12288 MiB, 566.14\n'),
    onUpdate: ev => events.push(ev),
    schedulerOptions: { p0WindowMs: 15_000 },
  });
  t.after(() => service.dispose());

  // 1. 一键应用硬件推荐配置
  const recRes = await service.applyRecommendedSettings();
  assert.equal(recRes.applied, true);
  assert.equal(recRes.recommendation.tier, 'high-vram');
  assert.equal(recRes.settings.modelId, 'anime-whisper-ct2-fp16');
  assert.equal(recRes.settings.translateModelId, 'sakura-7b-qwen2.5-q4km');

  // 2. 先在 translateEnabled=false 下转写，确认仅有原文
  await service.focusTrack({
    clientId: 'desktop',
    workId: 'w1',
    trackPath: 'track01.wav',
    audioPath: audioFile,
    positionMs: 0,
    playing: true,
    seek: true,
  });
  await service.scheduler.waitUntilIdle();

  const beforeTr = await service.getTrackDelta({ audioPath: audioFile, afterSeq: 0 });
  assert.equal(beforeTr.cues.length, 2);
  assert.equal(beforeTr.cues[0].translatedText, undefined);
  const seqBeforeTr = beforeTr.seq;

  // 3. 中途开启 translateEnabled=true，自动补翻已缓存未译句并推进 seq！
  await service.updateSettings({
    translateEnabled: true,
    translateApiKey: 'sk-never-leak-to-lan-123456',
    translateApiBaseUrl: 'https://secret.internal.example/v1',
  });
  await service.scheduler.waitUntilIdle();
  assert.ok(translatedCalls >= 1);

  // 通过 afterSeq 增量拉取，只拿到原地补齐了 translatedText 的最新 cues！
  const afterTrDelta = await service.getTrackDelta({ audioPath: audioFile, afterSeq: seqBeforeTr });
  assert.equal(afterTrDelta.reset, false);
  assert.equal(afterTrDelta.cues.length, 2);
  assert.equal(afterTrDelta.cues[0].id, beforeTr.cues[0].id);
  assert.equal(afterTrDelta.cues[0].translatedText, '早上好');
  assert.equal(afterTrDelta.cues[1].id, beforeTr.cues[1].id);
  assert.equal(afterTrDelta.cues[1].translatedText, '今天也请多关照哦');
  assert.ok(events.some(e => e.type === 'track' && e.delta?.cues?.some(c => c.translatedText === '早上好')));

  // 4. 三态 SRT 导出：bilingual / translated / original
  const srtBilingual = await service.exportSrt({ audioPath: audioFile, targetPath: path.join(root, 'bi.srt'), displayMode: 'bilingual' });
  const biText = await fsp.readFile(srtBilingual.path, 'utf8');
  assert.ok(biText.includes('おはよう\n早上好'));

  const srtTranslated = await service.exportSrt({ audioPath: audioFile, targetPath: path.join(root, 'tr.srt'), displayMode: 'translated' });
  const trText = await fsp.readFile(srtTranslated.path, 'utf8');
  assert.ok(trText.includes('早上好'));
  assert.equal(trText.includes('おはよう'), false);

  const srtOriginal = await service.exportSrt({ audioPath: audioFile, targetPath: path.join(root, 'orig.srt'), displayMode: 'original' });
  const origText = await fsp.readFile(srtOriginal.path, 'utf8');
  assert.ok(origText.includes('おはよう'));
  assert.equal(origText.includes('早上好'), false);

  // 5. LAN 脱敏状态绝不泄露 API Key、API URL 或本地路径
  const lanStatus = await service.getLanStatus();
  const serializedLan = JSON.stringify(lanStatus);
  assert.equal(lanStatus.translateEnabled, true);
  assert.equal(lanStatus.translateAvailable, true);
  assert.equal(serializedLan.includes('sk-never-leak-to-lan-123456'), false);
  assert.equal(serializedLan.includes('secret.internal.example'), false);
  assert.equal(serializedLan.includes(dataDir), false);

  // 6. 翻译运行时与模型本地导入（支持单 .gguf 文件与目录）及删除
  const rtSrc = path.join(root, 'llama-rt-src');
  await fsp.mkdir(rtSrc, { recursive: true });
  await fsp.writeFile(path.join(rtSrc, 'manifest.json'), JSON.stringify({
    schemaVersion: 1, version: '1.0.0', variant: 'cuda12', backend: 'llama.cpp', entry: 'llama-server.exe',
  }));
  await fsp.writeFile(path.join(rtSrc, 'llama-server.exe'), 'fake-llama-server');
  const stRt = await service.importTranslateRuntime(rtSrc);
  assert.equal(stRt.translateRuntimeReady, true);

  const singleGguf = path.join(root, 'custom-sakura.gguf');
  await fsp.writeFile(singleGguf, 'GGUF-SINGLE-FILE-CONTENT');
  const stModelFile = await service.importTranslateModel('sakura-7b-qwen2.5-q4km', singleGguf);
  assert.equal(stModelFile.translateModels.find(m => m.id === 'sakura-7b-qwen2.5-q4km').ready, true);

  const ggufDir = path.join(root, 'hymt-dir');
  await fsp.mkdir(ggufDir, { recursive: true });
  await fsp.writeFile(path.join(ggufDir, 'HY-MT1.5-1.8B-Q4_K_M.gguf'), 'GGUF-DIR-CONTENT');
  const stModelDir = await service.importTranslateModel('hy-mt-1.5-1.8b-q4km', ggufDir);
  assert.equal(stModelDir.translateModels.find(m => m.id === 'hy-mt-1.5-1.8b-q4km').ready, true);

  const stAfterDel = await service.deleteTranslateModel('hy-mt-1.5-1.8b-q4km');
  assert.equal(stAfterDel.translateModels.find(m => m.id === 'hy-mt-1.5-1.8b-q4km').ready, false);

  // 下载便携翻译运行时（SHA-256 校验 + 解压）
  const rtZip = Buffer.from('FAKE-LLAMA-RUNTIME-ZIP');
  const dlService = new LiveAsrService({
    dataDir: path.join(root, 'data2'),
    fetch: async () => ({
      status: 200,
      headers: makeFakeHeaders({ 'Content-Length': rtZip.length }),
      arrayBuffer: async () => rtZip,
    }),
    extractZip: async (_zip, dest) => {
      await fsp.mkdir(dest, { recursive: true });
      await fsp.writeFile(path.join(dest, 'manifest.json'), JSON.stringify({
        schemaVersion: 1, version: '1.0.0', variant: 'cuda12', backend: 'llama.cpp', entry: 'llama-server.exe',
      }));
      await fsp.writeFile(path.join(dest, 'llama-server.exe'), 'fake-llama');
    },
  });
  t.after(() => dlService.dispose());
  const stDlRt = await dlService.downloadTranslateRuntime({
    urls: ['https://github.com/met-tk/OnKyou/releases/download/asr-translate-runtime-v1/OnKyou-translate-runtime-win-x64-cu12.zip'],
    sha256: sha256Hex(rtZip),
  });
  assert.equal(stDlRt.translateRuntimeReady, true);
  assert.equal(stDlRt.translateRuntime.backend, 'llama.cpp');
});
