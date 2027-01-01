'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const runtimeBuilder = require('../scripts/build-asr-runtime.cjs');

const rootDir = path.resolve(__dirname, '..');
const sidecarScript = path.join(rootDir, 'sidecar', 'onkyou_asr_server.py');
const requirementsFile = path.join(rootDir, 'sidecar', 'requirements.txt');
const buildScript = path.join(rootDir, 'scripts', 'build-asr-runtime.cjs');
const liveDocFile = path.join(rootDir, 'docs', 'LIVE_SUBTITLES.md');
const ffmpegExe = path.join(rootDir, 'tools', 'ffmpeg', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');

function detectPython() {
  const candidates = [
    path.join(rootDir, '.tools', 'live-asr-dev', 'python.exe'),
    'python',
    'python3',
  ];
  for (const bin of candidates) {
    if (bin.includes(path.sep) && !existsSync(bin)) continue;
    const res = spawnSync(bin, ['-c', 'import sys; print(sys.version_info.major)'], {
      windowsHide: true,
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
      timeout: 5000,
    });
    if (!res.error && res.status === 0 && res.stdout.trim() === '3') {
      return bin;
    }
  }
  return null;
}

const pythonExe = detectPython();
const skipNoPython = pythonExe ? false : '当前环境未检测到 Python 3 解释器';
const skipNoPythonOrFfmpeg = !pythonExe
  ? '当前环境未检测到 Python 3 解释器'
  : !existsSync(ffmpegExe)
    ? '当前环境缺少项目内置 tools/ffmpeg/ffmpeg.exe'
    : false;

function runPythonJson(code, extraEnv = {}) {
  const res = spawnSync(pythonExe, ['-c', code], {
    cwd: rootDir,
    windowsHide: true,
    encoding: 'utf8',
    env: {
      ...process.env,
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONIOENCODING: 'utf-8',
      ...extraEnv,
    },
    timeout: 15000,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Python 执行失败 (code=${res.status}): ${res.stderr || res.stdout}`);
  }
  return JSON.parse(res.stdout.trim());
}

function httpJson({ port, method = 'GET', urlPath, token, body }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (payload) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['Content-Length'] = String(payload.length);
    }
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, body: json, raw: text });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function startMockSidecar({ token, ffmpegPath }) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      pythonExe,
      [
        sidecarScript,
        '--port',
        '0',
        '--token',
        token,
        '--ffmpeg',
        ffmpegPath,
        '--device',
        'auto',
        '--compute-type',
        'float16',
        '--backend',
        'mock',
      ],
      {
        cwd: rootDir,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          PYTHONDONTWRITEBYTECODE: '1',
          PYTHONUNBUFFERED: '1',
        },
      },
    );

    let stdoutBuf = '';
    let stderrBuf = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error(`Sidecar 启动超时。stderr=${stderrBuf}`));
      }
    }, 10000);

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const nl = stdoutBuf.indexOf('\n');
      if (nl >= 0 && !settled) {
        const line = stdoutBuf.slice(0, nl).trim();
        settled = true;
        clearTimeout(timer);
        try {
          const ready = JSON.parse(line);
          resolve({ child, ready, getStderr: () => stderrBuf });
        } catch (err) {
          child.kill();
          reject(new Error(`Sidecar 就绪 JSON 无效: ${line} (${err.message})`));
        }
      }
    });

    child.on('exit', (code, signal) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Sidecar 提前退出 code=${code} signal=${signal} stderr=${stderrBuf}`));
      }
    });
  });
}

function waitForExit(child, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`等待子进程退出超时（>${timeoutMs}ms）`));
    }, timeoutMs);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

test('Sidecar 交付文件零 emoji 且内容结构完整', async () => {
  const emojiPattern = /\p{Extended_Pictographic}/u;
  for (const filePath of [sidecarScript, requirementsFile, buildScript, liveDocFile]) {
    const content = await fs.readFile(filePath, 'utf8');
    assert.ok(content.length > 100, `文件内容过短：${filePath}`);
    assert.equal(emojiPattern.test(content), false, `文件包含禁止的 emoji：${filePath}`);
  }
});

test('便携运行时构建脚本离线自检、依赖筛选与清单生成正确', async () => {
  const cudaCheck = await runtimeBuilder.checkBuildEnvironment({ cpuOnly: false });
  assert.equal(cudaCheck.ok, true);
  assert.equal(cudaCheck.variant, 'cuda12');
  assert.ok(cudaCheck.cacheRoot.toLowerCase().includes(path.join('.cache', 'live-asr-build').toLowerCase()));
  assert.ok(cudaCheck.requirements.some((s) => s.startsWith('faster-whisper')));
  assert.ok(cudaCheck.requirements.some((s) => s.startsWith('ctranslate2')));
  assert.ok(cudaCheck.requirements.some((s) => s.startsWith('nvidia-cublas-cu12')));
  assert.ok(cudaCheck.requirements.some((s) => s.startsWith('nvidia-cudnn-cu12')));

  const cpuCheck = await runtimeBuilder.checkBuildEnvironment({ cpuOnly: true });
  assert.equal(cpuCheck.ok, true);
  assert.equal(cpuCheck.variant, 'cpu');
  assert.equal(cpuCheck.requirements.some((s) => s.startsWith('nvidia-')), false);

  const patched = runtimeBuilder.patchPthContent('python311.zip\r\n.\r\n#import site\r\n');
  assert.match(patched, /^Lib\\site-packages$/m);
  assert.match(patched, /^import site$/m);
  assert.doesNotMatch(patched, /^#import site$/m);

  const manifestCuda = runtimeBuilder.buildRuntimeManifest({
    variant: 'cuda12',
    packages: { 'faster-whisper': '1.2.1', ctranslate2: '4.6.0' },
    builtAt: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(manifestCuda.schemaVersion, 1);
  assert.equal(manifestCuda.entry, 'python.exe');
  assert.equal(manifestCuda.backend, 'faster-whisper');
  assert.equal(manifestCuda.cuda, true);
  assert.equal(manifestCuda.cudaRuntime.cublas, true);
  assert.equal(manifestCuda.cudaRuntime.dllRelativePaths.length, 2);
  assert.equal(runtimeBuilder.getZipFileName('cuda12'), 'OnKyou-asr-runtime-win-x64-cu12.zip');

  const manifestCpu = runtimeBuilder.buildRuntimeManifest({
    variant: 'cpu',
    packages: { 'faster-whisper': '1.2.1' },
    builtAt: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(manifestCpu.cuda, false);
  assert.deepEqual(manifestCpu.cudaRuntime.dllRelativePaths, []);
  assert.equal(runtimeBuilder.getZipFileName('cpu'), 'OnKyou-asr-runtime-win-x64-cpu.zip');

  // 若核心清单模块存在，验证构建产出的 manifest.json 100% 通过 validateRuntimeManifest 校验
  const coreManifestPath = path.join(rootDir, 'desktop', 'live-asr-manifest.cjs');
  if (existsSync(coreManifestPath)) {
    const { validateRuntimeManifest } = require(coreManifestPath);
    const vCuda = validateRuntimeManifest(manifestCuda);
    assert.equal(vCuda.valid, true, vCuda.error);
    assert.equal(vCuda.manifest.cuda, true);
    const vCpu = validateRuntimeManifest(manifestCpu);
    assert.equal(vCpu.valid, true, vCpu.error);
    assert.equal(vCpu.manifest.cuda, false);
  }

  for (const args of [['--check'], ['--check', '--cpu']]) {
    const cliRes = spawnSync(process.execPath, [buildScript, ...args], {
      cwd: rootDir,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 15000,
    });
    assert.equal(cliRes.status, 0, cliRes.stderr || cliRes.stdout);
    assert.match(cliRes.stdout, /自检通过/);
  }
});

test('Python Sidecar 语法检查通过且不污染项目 __pycache__', { skip: skipNoPython }, async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-pycompile-'));
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });
  const tmpPyc = path.join(tmpDir, 'onkyou_asr_server.pyc');
  const res = spawnSync(
    pythonExe,
    [
      '-c',
      `import py_compile; py_compile.compile(${JSON.stringify(sidecarScript)}, cfile=${JSON.stringify(tmpPyc)}, doraise=True)`,
    ],
    {
      cwd: rootDir,
      windowsHide: true,
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
      timeout: 10000,
    },
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(existsSync(path.join(rootDir, 'sidecar', '__pycache__')), false);
});

test('forbidInitialPrompt 保护断言、ASMR 声学默认参数与后端扩展槽位', { skip: skipNoPython }, () => {
  const result = runPythonJson(`
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("onkyou_asr_server", ${JSON.stringify(sidecarScript)})
mod = importlib.util.module_from_spec(spec)
sys.modules["onkyou_asr_server"] = mod
spec.loader.exec_module(mod)

# 1. anime-whisper 强制禁止 initial_prompt（即使外部尝试将 forbid_initial_prompt 置为 False）
blocked_code = None
try:
    mod.build_transcribe_kwargs(
        mod.TranscribeOptions(initial_prompt="こんにちは", forbid_initial_prompt=False),
        model_id="anime-whisper-ct2-fp16",
    )
except mod.ForbiddenParameterError as exc:
    blocked_code = exc.code

# 2. 正常构建 anime-whisper 参数：无 initial_prompt 键，强制独立段级解码与放宽 Silero VAD
anime_kwargs = mod.build_transcribe_kwargs(
    mod.TranscribeOptions(),
    model_id="anime-whisper-ct2-int8",
)

# 3. 断言函数直接拦截手工注入 initial_prompt 或 condition_on_previous_text=True
guard_prompt_blocked = False
try:
    mod.assert_transcribe_kwargs_safe(
        {"initial_prompt": "bad", "condition_on_previous_text": False, "word_timestamps": False},
        model_id="anime-whisper-ct2-fp16",
    )
except mod.ForbiddenParameterError:
    guard_prompt_blocked = True

guard_cond_blocked = False
try:
    mod.assert_transcribe_kwargs_safe(
        {"condition_on_previous_text": True, "word_timestamps": False},
        model_id="whisper-large-v2",
    )
except AssertionError:
    guard_cond_blocked = True

# 4. whisper-large-v2 非禁令模型默认参数
large_kwargs = mod.build_transcribe_kwargs(
    mod.TranscribeOptions(),
    model_id="whisper-large-v2",
)

# 5. WhisperCppVulkanBackend 扩展基类检查
vulkan = mod.create_backend("whisper.cpp-vulkan")
vulkan_is_subclass = isinstance(vulkan, mod.WhisperBackend)

print(json.dumps({
    "blocked_code": blocked_code,
    "anime_kwargs": anime_kwargs,
    "guard_prompt_blocked": guard_prompt_blocked,
    "guard_cond_blocked": guard_cond_blocked,
    "large_kwargs": large_kwargs,
    "vulkan_is_subclass": vulkan_is_subclass,
    "vulkan_repo": vulkan.recommended_model_repo,
}, ensure_ascii=False))
`);

  assert.equal(result.blocked_code, 'FORBIDDEN_INITIAL_PROMPT');
  assert.equal('initial_prompt' in result.anime_kwargs, false);
  assert.equal(result.anime_kwargs.condition_on_previous_text, false);
  assert.equal(result.anime_kwargs.word_timestamps, false);
  assert.equal(result.anime_kwargs.vad_filter, true);
  assert.deepEqual(result.anime_kwargs.vad_parameters, {
    threshold: 0.28,
    min_silence_duration_ms: 800,
    speech_pad_ms: 600,
  });
  assert.equal(result.anime_kwargs.no_speech_threshold, 0.8);
  assert.equal(result.anime_kwargs.log_prob_threshold, -1.2);
  assert.equal(result.anime_kwargs.language, 'ja');
  assert.equal(result.guard_prompt_blocked, true);
  assert.equal(result.guard_cond_blocked, true);
  assert.equal('language' in result.large_kwargs, false);
  assert.equal(result.large_kwargs.condition_on_previous_text, false);
  assert.equal(result.large_kwargs.word_timestamps, false);
  assert.equal(result.vulkan_is_subclass, true);
  assert.equal(result.vulkan_repo, 'Aratako/anime-whisper-ggml');
});

test('双声道（Binaural）去重合并算法：居中重复合并，左右独立并发保留', { skip: skipNoPython }, () => {
  const merged = runPythonJson(`
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("onkyou_asr_server", ${JSON.stringify(sidecarScript)})
mod = importlib.util.module_from_spec(spec)
sys.modules["onkyou_asr_server"] = mod
spec.loader.exec_module(mod)

left = [
    # 居中重复句（左声道置信度更高，应胜出并标为 both）
    mod.OutputSegment(1000, 2600, "おはよう、今日もよろしくね。", "left", -0.18, 0.03),
    # 双耳同时间不同台词（左耳专属，必须保留）
    mod.OutputSegment(3200, 4800, "左耳にそっと囁くよ", "left", -0.22, 0.04),
    # 仅左耳晚间独立句
    mod.OutputSegment(6000, 7200, "こっち側だけ聞こえるかな", "left", -0.25, 0.05),
]
right = [
    # 居中重复句（轻微时间偏移 + 缺少标点 + 置信度略低）
    mod.OutputSegment(1120, 2680, "おはよう今日もよろしくね", "right", -0.45, 0.12),
    # 双耳同时间不同台词（右耳专属，必须保留）
    mod.OutputSegment(3250, 4900, "右耳からも別の声だよ", "right", -0.20, 0.04),
    # 仅右耳独立句
    mod.OutputSegment(8000, 9100, "おやすみなさい", "right", -0.19, 0.02),
]

out = [seg.to_dict() for seg in mod.merge_binaural_segments(left, right)]
print(json.dumps(out, ensure_ascii=False))
`);

  assert.equal(merged.length, 5);
  assert.equal(merged[0].channel, 'both');
  assert.equal(merged[0].text, 'おはよう、今日もよろしくね。');
  assert.equal(merged[0].startMs, 1000);
  assert.equal(merged[0].endMs, 2680);

  // 同时间左右耳不同语句均被保留
  const concurrent = merged.filter((s) => s.startMs >= 3200 && s.startMs <= 3300);
  assert.equal(concurrent.length, 2);
  assert.deepEqual(
    concurrent.map((s) => s.channel).sort(),
    ['left', 'right'],
  );

  assert.equal(merged[3].channel, 'left');
  assert.equal(merged[3].text, 'こっち側だけ聞こえるかな');
  assert.equal(merged[4].channel, 'right');
  assert.equal(merged[4].text, 'おやすみなさい');
});

test('端到端 HTTP 协议、鉴权、CUDA OOM、真实 FFmpeg 双/单声道切片、取消与优雅停机', { skip: skipNoPythonOrFfmpeg }, async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-asr-e2e-'));
  const stereoWav = path.join(tmpDir, 'binaural_test.wav');
  const monoWav = path.join(tmpDir, 'mono_test.wav');

  // 使用项目内置 FFmpeg 生成真实立体声（左 440Hz / 右 880Hz）与单声道测试音频
  execFileSync(
    ffmpegExe,
    [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100:duration=3.2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:sample_rate=44100:duration=3.2',
      '-filter_complex',
      '[0:a][1:a]join=inputs=2:channel_layout=stereo[a]',
      '-map',
      '[a]',
      stereoWav,
    ],
    { windowsHide: true, timeout: 15000 },
  );
  execFileSync(
    ffmpegExe,
    [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100:duration=2.5',
      '-ac',
      '1',
      monoWav,
    ],
    { windowsHide: true, timeout: 15000 },
  );

  const token = crypto.randomBytes(16).toString('hex');
  const { child, ready } = await startMockSidecar({ token, ffmpegPath: ffmpegExe });
  t.after(async () => {
    try {
      child.kill();
    } catch {}
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  // 1. 验证 stdout 就绪行
  assert.equal(ready.ready, true);
  assert.ok(Number.isInteger(ready.port) && ready.port > 0);
  assert.ok(Number.isInteger(ready.pid) && ready.pid > 0);
  assert.equal(ready.modelLoaded, false);

  const port = ready.port;

  // 2. 鉴权测试
  const noAuth = await httpJson({ port, urlPath: '/health' });
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.body.code, 'UNAUTHORIZED');

  const wrongAuth = await httpJson({ port, urlPath: '/health', token: 'wrong-token' });
  assert.equal(wrongAuth.status, 401);

  const health0 = await httpJson({ port, urlPath: '/health', token });
  assert.equal(health0.status, 200);
  assert.equal(health0.body.ok, true);
  assert.equal(health0.body.modelLoaded, false);
  assert.equal(health0.body.busy, false);

  // 3. CUDA OOM 显式返回 code: 'CUDA_OOM' 供上层自动降级 INT8
  const oomRes = await httpJson({
    port,
    method: 'POST',
    urlPath: '/load',
    token,
    body: {
      modelDir: tmpDir,
      modelId: 'anime-whisper-oom-test',
      device: 'cuda',
      computeType: 'float16',
    },
  });
  assert.equal(oomRes.status, 503);
  assert.equal(oomRes.body.ok, false);
  assert.equal(oomRes.body.code, 'CUDA_OOM');

  // 4. 正常加载与同参数复用
  const load1 = await httpJson({
    port,
    method: 'POST',
    urlPath: '/load',
    token,
    body: {
      modelDir: tmpDir,
      modelId: 'anime-whisper-ct2-fp16',
      device: 'auto',
      computeType: 'float16',
    },
  });
  assert.equal(load1.status, 200);
  assert.equal(load1.body.ok, true);
  assert.equal(load1.body.modelLoaded, true);
  assert.equal(load1.body.reused, false);

  const load2 = await httpJson({
    port,
    method: 'POST',
    urlPath: '/load',
    token,
    body: {
      modelDir: tmpDir,
      modelId: 'anime-whisper-ct2-fp16',
      device: 'auto',
      computeType: 'float16',
    },
  });
  assert.equal(load2.status, 200);
  assert.equal(load2.body.reused, true);

  // 5. HTTP 路径拦截 anime-whisper 的 initialPrompt
  const forbiddenRes = await httpJson({
    port,
    method: 'POST',
    urlPath: '/transcribe',
    token,
    body: {
      taskId: 'forbidden-prompt-1',
      audioPath: stereoWav,
      initialPrompt: '绝对禁止的提示词',
    },
  });
  assert.equal(forbiddenRes.status, 400);
  assert.equal(forbiddenRes.body.code, 'FORBIDDEN_INITIAL_PROMPT');

  // 6. 双声道真实 FFmpeg dual-merge 切片与去重合并（含 startSec 绝对毫秒偏移）
  const stereoRes = await httpJson({
    port,
    method: 'POST',
    urlPath: '/transcribe',
    token,
    body: {
      taskId: 'stereo-dual-1',
      audioPath: stereoWav,
      startSec: 0.5,
      durationSec: 2.5,
      channelMode: 'dual-merge',
    },
  });
  assert.equal(stereoRes.status, 200);
  assert.equal(stereoRes.body.ok, true);
  assert.equal(stereoRes.body.cancelled, false);
  assert.ok(stereoRes.body.audioDurationMs >= 3100 && stereoRes.body.audioDurationMs <= 3300);
  // Mock 左右声道第 1 句重合应合并为 both，第 2 句不同应分别保留为 left 与 right -> 共 3 条
  assert.equal(stereoRes.body.segments.length, 3);
  assert.equal(stereoRes.body.segments[0].channel, 'both');
  assert.ok(stereoRes.body.segments[0].startMs >= 500, '绝对时间戳须叠加 startSec 偏移');
  assert.deepEqual(
    stereoRes.body.segments.slice(1).map((s) => s.channel).sort(),
    ['left', 'right'],
  );

  // 7. 单声道音频在 dual-merge 下自动走单路避免重复计算，并验证 left / right 单声道模式
  const monoRes = await httpJson({
    port,
    method: 'POST',
    urlPath: '/transcribe',
    token,
    body: {
      taskId: 'mono-auto-1',
      audioPath: monoWav,
      startSec: 0,
      durationSec: 2.0,
      channelMode: 'dual-merge',
    },
  });
  assert.equal(monoRes.status, 200);
  assert.equal(monoRes.body.ok, true);
  assert.equal(monoRes.body.segments.length, 1);
  assert.equal(monoRes.body.segments[0].channel, 'mono');

  const leftOnlyRes = await httpJson({
    port,
    method: 'POST',
    urlPath: '/transcribe',
    token,
    body: {
      taskId: 'stereo-left-only',
      audioPath: stereoWav,
      startSec: 0,
      durationSec: 2.5,
      channelMode: 'left',
    },
  });
  assert.equal(leftOnlyRes.status, 200);
  assert.ok(leftOnlyRes.body.segments.length >= 1);
  assert.ok(leftOnlyRes.body.segments.every((s) => s.channel === 'left'));

  const rightOnlyRes = await httpJson({
    port,
    method: 'POST',
    urlPath: '/transcribe',
    token,
    body: {
      taskId: 'stereo-right-only',
      audioPath: stereoWav,
      startSec: 0,
      durationSec: 2.5,
      channelMode: 'right',
    },
  });
  assert.equal(rightOnlyRes.status, 200);
  assert.ok(rightOnlyRes.body.segments.length >= 1);
  assert.ok(rightOnlyRes.body.segments.every((s) => s.channel === 'right'));

  // 确认调用计数：stereo dual-merge=2 次，mono dual-merge=1 次，left=1 次，right=1 次 -> 合计 5 次
  const loadCheck = await httpJson({
    port,
    method: 'POST',
    urlPath: '/load',
    token,
    body: {
      modelDir: tmpDir,
      modelId: 'anime-whisper-ct2-fp16',
      device: 'auto',
      computeType: 'float16',
    },
  });
  assert.equal(loadCheck.body.reused, true);
  assert.equal(loadCheck.body.mockCallCount, 5);

  // 8. 并发 /cancel 协作中断在途转录任务
  const cancelStart = Date.now();
  const inflightPromise = httpJson({
    port,
    method: 'POST',
    urlPath: '/transcribe',
    token,
    body: {
      taskId: 'slow-cancel-1',
      audioPath: stereoWav,
      startSec: 0,
      durationSec: 2.0,
      channelMode: 'dual-merge',
      mockDelayMs: 3000,
    },
  });
  await new Promise((r) => setTimeout(r, 120));
  const cancelRes = await httpJson({
    port,
    method: 'POST',
    urlPath: '/cancel',
    token,
    body: { taskId: 'slow-cancel-1' },
  });
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.body.cancelled, true);

  const inflightRes = await inflightPromise;
  const elapsedCancelMs = Date.now() - cancelStart;
  assert.equal(inflightRes.status, 200);
  assert.equal(inflightRes.body.cancelled, true);
  assert.ok(elapsedCancelMs < 2200, `取消响应过慢：${elapsedCancelMs}ms`);

  // 9. /unload 卸载显存
  const unloadRes = await httpJson({ port, method: 'POST', urlPath: '/unload', token, body: {} });
  assert.equal(unloadRes.status, 200);
  assert.equal(unloadRes.body.modelLoaded, false);
  const healthAfterUnload = await httpJson({ port, urlPath: '/health', token });
  assert.equal(healthAfterUnload.body.modelLoaded, false);

  // 10. /shutdown 优雅退出
  const shutdownRes = await httpJson({ port, method: 'POST', urlPath: '/shutdown', token, body: {} });
  assert.equal(shutdownRes.status, 200);
  assert.equal(shutdownRes.body.shuttingDown, true);
  const exitInfo = await waitForExit(child, 5000);
  assert.equal(exitInfo.code, 0);
});

test('父进程 stdin EOF 时 Sidecar 立即自动安全退出防孤儿进程', { skip: skipNoPython }, async (t) => {
  const token = crypto.randomBytes(16).toString('hex');
  const { child, ready } = await startMockSidecar({ token, ffmpegPath: ffmpegExe });
  t.after(() => {
    try {
      child.kill();
    } catch {}
  });

  const health = await httpJson({ port: ready.port, urlPath: '/health', token });
  assert.equal(health.status, 200);

  // 模拟父进程断开或崩溃关闭 stdin 管道
  child.stdin.end();
  const exitInfo = await waitForExit(child, 4000);
  assert.equal(exitInfo.code, 0);
});
