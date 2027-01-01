'use strict';

const { execFile, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { plainPath } = require('./storage.cjs');
const {
  LIVE_ASR_MODELS,
  LIVE_ASR_TRANSLATE_MODELS,
  LIVE_ASR_RUNTIME_MANIFEST,
  LIVE_ASR_TRANSLATE_RUNTIME_MANIFEST,
  getLiveAsrModel,
  getLiveAsrTranslateModel,
  computeHardwareRecommendation,
  validateRuntimeManifest,
  buildRuntimeDownloadUrls,
  buildTranslateRuntimeDownloadUrls,
  buildModelFileUrls,
  buildTranslateModelFileUrls,
} = require('./live-asr-manifest.cjs');
const { atomicReplaceFile } = require('./live-asr-cache.cjs');
const { InferenceLifecycle, waitForChildExit } = require('./live-asr-lifecycle.cjs');

const MAX_REDIRECTS = 8;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const PROGRESS_THROTTLE_MS = 100;
const SIDECAR_START_TIMEOUT_MS = 30_000;
const SIDECAR_HEALTH_TIMEOUT_MS = 5_000;
const SIDECAR_LOAD_TIMEOUT_MS = 120_000;
const SIDECAR_TRANSCRIBE_TIMEOUT_MS = 180_000;
const SIDECAR_CANCEL_TIMEOUT_MS = 5_000;
const SIDECAR_UNLOAD_TIMEOUT_MS = 10_000;
const SIDECAR_SHUTDOWN_TIMEOUT_MS = 3_000;
const MAX_CONSECUTIVE_CRASHES = 4;
const CRASH_WINDOW_MS = 2 * 60 * 1000;
const BACKOFF_BASE_MS = 1000;
const BACKOFF_MAX_MS = 16_000;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const TRUSTED_MODEL_HOSTS = new Set(['huggingface.co', 'hf-mirror.com']);

function defaultDownloadState() {
  return {
    active: false,
    kind: null,
    targetId: null,
    fileName: '',
    fileIndex: 0,
    fileCount: 0,
    receivedBytes: 0,
    totalBytes: 0,
    percent: null,
    phase: 'idle',
    error: '',
  };
}

function parseVramMb(raw) {
  const text = String(raw || '').trim();
  const match = /^(\d+(?:\.\d+)?)\s*(GiB|GB|MiB|MB|KiB|KB)?$/i.exec(text);
  if (!match) return 0;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return 0;
  const unit = (match[2] || 'MiB').toLowerCase();
  if (unit === 'gib' || unit === 'gb') return Math.round(value * 1024);
  if (unit === 'kib' || unit === 'kb') return Math.round(value / 1024);
  return Math.round(value);
}

function formatVramGb(vramMb) {
  if (!Number.isFinite(vramMb) || vramMb <= 0) return '未知显存';
  return `${(vramMb / 1024).toFixed(1)} GB 显存`;
}

function buildHardwareRecommendation(gpuName, vramMb, driverVersion, { totalRamMb = 0, cpuCores = 0 } = {}) {
  if (!gpuName) {
    const recommendation = computeHardwareRecommendation({
      hasNvidia: false,
      gpuName: '',
      vramMb: 0,
      driverVersion: '',
      cudaSupported: false,
      totalRamMb,
      cpuCores,
    });
    return {
      hasNvidia: false,
      gpuName: '',
      vramMb: 0,
      driverVersion: '',
      cudaSupported: false,
      totalRamMb,
      cpuCores,
      recommendedComputeType: 'int8',
      recommendedModelId: recommendation.recommendedPatch.modelId,
      recommendation,
      summary: '未检测到 NVIDIA 独立显卡，将使用 CPU 推理（速度较慢）',
      probedAt: new Date().toISOString(),
    };
  }
  const cudaSupported = vramMb >= 3072 || (vramMb === 0 && Boolean(driverVersion));
  let recommendedComputeType = 'int8';
  let recommendedModelId = 'kotoba-whisper-v2-faster';
  if (vramMb >= 10000) {
    recommendedComputeType = 'float16';
    recommendedModelId = 'anime-whisper-ct2-fp16';
  } else if (vramMb >= 5500) {
    recommendedComputeType = 'int8';
    recommendedModelId = 'anime-whisper-ct2-int8';
  }
  const recommendation = computeHardwareRecommendation({
    hasNvidia: true,
    gpuName,
    vramMb,
    driverVersion,
    cudaSupported,
    totalRamMb,
    cpuCores,
  });
  const driverText = driverVersion ? `，驱动 ${driverVersion}` : '';
  return {
    hasNvidia: true,
    gpuName,
    vramMb,
    driverVersion,
    cudaSupported,
    totalRamMb,
    cpuCores,
    recommendedComputeType,
    recommendedModelId,
    recommendation,
    summary: `${gpuName} (${formatVramGb(vramMb)}${driverText})`,
    probedAt: new Date().toISOString(),
  };
}

function probeHardware({ execFileImpl = execFile, totalmemImpl = () => os.totalmem(), cpusImpl = () => os.cpus(), timeoutMs = 4000 } = {}) {
  const totalRamMb = Math.max(0, Math.round(Number(totalmemImpl?.() || 0) / (1024 * 1024)));
  const cpuList = cpusImpl?.();
  const cpuCores = Array.isArray(cpuList) && cpuList.length > 0 ? cpuList.length : 1;
  const hostInfo = { totalRamMb, cpuCores };

  return new Promise(resolve => {
    try {
      execFileImpl(
        'nvidia-smi',
        ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader'],
        { windowsHide: true, timeout: timeoutMs, maxBuffer: 64 * 1024 },
        (error, stdout) => {
          if (error || typeof stdout !== 'string' || !stdout.trim()) {
            resolve(buildHardwareRecommendation('', 0, '', hostInfo));
            return;
          }
          let best = null;
          for (const rawLine of stdout.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line) continue;
            const parts = line.split(',').map(part => part.trim());
            if (parts.length < 2) continue;
            const gpuName = parts[0];
            if (!gpuName || /^\[?n\/a\]?$/i.test(gpuName)) continue;
            const vramMb = parseVramMb(parts[1]);
            const driverVersion = parts[2] && !/^\[?n\/a\]?$/i.test(parts[2]) ? parts[2] : '';
            if (!best || vramMb > best.vramMb) {
              best = { gpuName, vramMb, driverVersion };
            }
          }
          if (!best) {
            resolve(buildHardwareRecommendation('', 0, '', hostInfo));
            return;
          }
          resolve(buildHardwareRecommendation(best.gpuName, best.vramMb, best.driverVersion, hostInfo));
        }
      );
    } catch {
      resolve(buildHardwareRecommendation('', 0, '', hostInfo));
    }
  });
}

function resolveStorageDir(dataDir, customStorageDir = '') {
  if (typeof dataDir !== 'string' || !dataDir.trim() || !path.isAbsolute(dataDir)) {
    throw new Error('应用数据目录无效。');
  }
  const defaultBase = path.join(path.resolve(dataDir), 'live-asr');
  const trimmedCustom = typeof customStorageDir === 'string' ? customStorageDir.trim() : '';
  let baseDir = defaultBase;
  let isCustom = false;

  if (trimmedCustom) {
    if (trimmedCustom.length > 512 || /[\x00-\x1f\x7f]/.test(trimmedCustom) || !path.isAbsolute(trimmedCustom)) {
      throw new Error('自定义实时字幕存储目录必须是有效的绝对路径。');
    }
    baseDir = path.resolve(trimmedCustom);
    isCustom = baseDir.toLowerCase() !== defaultBase.toLowerCase();
  }

  plainPath(baseDir);
  const runtimeDir = path.join(baseDir, 'runtime');
  const modelsDir = path.join(baseDir, 'models');
  const cacheDir = path.join(baseDir, 'cache');
  const translateRuntimeDir = path.join(baseDir, 'translate-runtime');
  const translateModelsDir = path.join(baseDir, 'translate-models');
  plainPath(runtimeDir);
  plainPath(modelsDir);
  plainPath(cacheDir);
  plainPath(translateRuntimeDir);
  plainPath(translateModelsDir);

  return { baseDir, isCustom, runtimeDir, modelsDir, cacheDir, translateRuntimeDir, translateModelsDir };
}

function isInsideDir(parentDir, targetPath) {
  const parent = path.resolve(parentDir);
  const target = path.resolve(targetPath);
  const rel = path.relative(parent, target);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function isRegularNonEmptyFile(filePath, minBytes = 1) {
  try {
    plainPath(filePath);
    const stat = await fsp.lstat(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) return { ok: false, size: 0 };
    return { ok: stat.size >= minBytes, size: stat.size };
  } catch {
    return { ok: false, size: 0 };
  }
}

async function inspectRuntime(runtimeDir) {
  const base = {
    ready: false,
    dir: runtimeDir,
    executablePath: null,
    manifest: null,
    version: null,
    variant: null,
    backend: 'faster-whisper',
    cuda: false,
    missingFiles: [],
    error: '',
  };

  try {
    plainPath(runtimeDir);
  } catch (error) {
    return { ...base, error: error.message };
  }

  const dirStat = await fsp.lstat(runtimeDir).catch(() => null);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return { ...base, missingFiles: ['manifest.json', 'python.exe'] };
  }

  const manifestPath = path.join(runtimeDir, LIVE_ASR_RUNTIME_MANIFEST.requiredManifestFile);
  const manifestCheck = await isRegularNonEmptyFile(manifestPath, 2);
  if (!manifestCheck.ok || manifestCheck.size > MAX_MANIFEST_BYTES) {
    return {
      ...base,
      missingFiles: ['manifest.json'],
      error: manifestCheck.size > MAX_MANIFEST_BYTES ? '运行时清单文件体积异常。' : '',
    };
  }

  let parsedManifest = null;
  try {
    const raw = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
    const validated = validateRuntimeManifest(raw);
    if (!validated.valid) {
      return { ...base, error: validated.error };
    }
    parsedManifest = validated.manifest;
  } catch {
    return { ...base, error: '运行时清单 manifest.json 无法解析。' };
  }

  const candidates = [];
  if (parsedManifest.entry) candidates.push(parsedManifest.entry);
  for (const fallbackEntry of LIVE_ASR_RUNTIME_MANIFEST.entryCandidates) {
    if (!candidates.includes(fallbackEntry)) candidates.push(fallbackEntry);
  }

  let executablePath = null;
  for (const relEntry of candidates) {
    const resolved = path.resolve(runtimeDir, relEntry);
    if (!isInsideDir(runtimeDir, resolved)) continue;
    const check = await isRegularNonEmptyFile(resolved, 1);
    if (check.ok) {
      executablePath = resolved;
      break;
    }
  }

  if (!executablePath) {
    return {
      ...base,
      manifest: parsedManifest,
      version: parsedManifest.version,
      variant: parsedManifest.variant,
      backend: parsedManifest.backend,
      cuda: parsedManifest.cuda,
      missingFiles: [parsedManifest.entry || 'python.exe'],
      error: '运行时目录缺少可执行入口文件（如 python.exe）。',
    };
  }

  return {
    ready: true,
    dir: runtimeDir,
    executablePath,
    manifest: parsedManifest,
    version: parsedManifest.version,
    variant: parsedManifest.variant,
    backend: parsedManifest.backend,
    cuda: parsedManifest.cuda,
    missingFiles: [],
    error: '',
  };
}

async function inspectModelDirectory(modelDir, model) {
  plainPath(modelDir);
  const missingFiles = [];
  let sizeBytes = 0;

  const dirStat = await fsp.lstat(modelDir).catch(() => null);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    for (const file of model.files) {
      if (file.required !== false) missingFiles.push(file.name);
    }
    return { ready: false, sizeBytes: 0, missingFiles };
  }

  const vocabJsonOk = (await isRegularNonEmptyFile(path.join(modelDir, 'vocabulary.json'), 1)).ok;
  const vocabTxtOk = (await isRegularNonEmptyFile(path.join(modelDir, 'vocabulary.txt'), 1)).ok;

  for (const file of model.files) {
    const filePath = path.join(modelDir, file.name);
    const check = await isRegularNonEmptyFile(filePath, file.minBytes || 1);
    if (check.ok) {
      continue;
    }
    if (file.required !== false) {
      // 兼容本地导入时 vocabulary.json 与 vocabulary.txt 互换的情况。
      if ((file.name === 'vocabulary.json' || file.name === 'vocabulary.txt') && (vocabJsonOk || vocabTxtOk)) {
        continue;
      }
      missingFiles.push(file.name);
    }
  }

  const entries = await fsp.readdir(modelDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile() || entry.name.endsWith('.part') || entry.name.endsWith('.tmp')) continue;
    const stat = await fsp.lstat(path.join(modelDir, entry.name)).catch(() => null);
    if (stat && !stat.isSymbolicLink() && stat.isFile()) {
      sizeBytes += stat.size;
    }
  }

  return {
    ready: missingFiles.length === 0,
    sizeBytes,
    missingFiles,
  };
}

async function inspectModel(modelsDir, modelId) {
  const model = getLiveAsrModel(modelId);
  if (!model) {
    throw new Error(`未知的实时字幕模型：${String(modelId || '')}`);
  }
  const dir = path.join(modelsDir, model.id);
  const check = await inspectModelDirectory(dir, model);
  return {
    id: model.id,
    name: model.name,
    description: model.description,
    backend: model.backend,
    repo: model.repo,
    license: model.license,
    computeType: model.computeType,
    forbidInitialPrompt: model.forbidInitialPrompt,
    recommendedVramMb: model.recommendedVramMb,
    minVramMb: model.minVramMb,
    approxSizeMb: model.approxSizeMb,
    recommended: model.recommended,
    defaultTag: model.defaultTag,
    ready: check.ready,
    dir,
    sizeBytes: check.sizeBytes,
    missingFiles: check.missingFiles,
  };
}

async function inspectAllModels(modelsDir) {
  const results = [];
  for (const model of LIVE_ASR_MODELS) {
    results.push(await inspectModel(modelsDir, model.id));
  }
  return results;
}

async function inspectTranslateRuntime(translateRuntimeDir) {
  const base = {
    ready: false,
    dir: translateRuntimeDir,
    executablePath: null,
    manifest: null,
    version: null,
    variant: null,
    backend: 'llama.cpp',
    cuda: false,
    missingFiles: [],
    error: '',
  };

  try {
    plainPath(translateRuntimeDir);
  } catch (error) {
    return { ...base, error: error.message };
  }

  const dirStat = await fsp.lstat(translateRuntimeDir).catch(() => null);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return { ...base, missingFiles: ['manifest.json', 'llama-server.exe'] };
  }

  const manifestPath = path.join(translateRuntimeDir, LIVE_ASR_TRANSLATE_RUNTIME_MANIFEST.requiredManifestFile);
  const manifestCheck = await isRegularNonEmptyFile(manifestPath, 2);
  if (!manifestCheck.ok || manifestCheck.size > MAX_MANIFEST_BYTES) {
    return {
      ...base,
      missingFiles: ['manifest.json'],
      error: manifestCheck.size > MAX_MANIFEST_BYTES ? '翻译运行时清单文件体积异常。' : '',
    };
  }

  let parsedManifest = null;
  try {
    const raw = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
    const validated = validateRuntimeManifest(raw, 'llama.cpp');
    if (!validated.valid) {
      return { ...base, error: validated.error };
    }
    parsedManifest = validated.manifest;
  } catch {
    return { ...base, error: '翻译运行时清单 manifest.json 无法解析。' };
  }

  const candidates = [];
  if (parsedManifest.entry) candidates.push(parsedManifest.entry);
  for (const fallbackEntry of LIVE_ASR_TRANSLATE_RUNTIME_MANIFEST.entryCandidates) {
    if (!candidates.includes(fallbackEntry)) candidates.push(fallbackEntry);
  }

  let executablePath = null;
  for (const relEntry of candidates) {
    const resolved = path.resolve(translateRuntimeDir, relEntry);
    if (!isInsideDir(translateRuntimeDir, resolved)) continue;
    const check = await isRegularNonEmptyFile(resolved, 1);
    if (check.ok) {
      executablePath = resolved;
      break;
    }
  }

  if (!executablePath) {
    return {
      ...base,
      manifest: parsedManifest,
      version: parsedManifest.version,
      variant: parsedManifest.variant,
      backend: parsedManifest.backend,
      cuda: parsedManifest.cuda,
      missingFiles: [parsedManifest.entry || 'llama-server.exe'],
      error: '翻译运行时目录缺少 llama-server.exe。',
    };
  }

  return {
    ready: true,
    dir: translateRuntimeDir,
    executablePath,
    manifest: parsedManifest,
    version: parsedManifest.version,
    variant: parsedManifest.variant,
    backend: parsedManifest.backend,
    cuda: parsedManifest.cuda,
    missingFiles: [],
    error: '',
  };
}

async function findGgufInDirectory(dir, preferredFileName = '') {
  plainPath(dir);
  const dirStat = await fsp.lstat(dir).catch(() => null);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return { modelFilePath: null, sizeBytes: 0 };
  }

  if (preferredFileName) {
    const preferredPath = path.join(dir, preferredFileName);
    const check = await isRegularNonEmptyFile(preferredPath, 1);
    if (check.ok) {
      return { modelFilePath: preferredPath, sizeBytes: check.size };
    }
  }

  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    if (!/\.gguf$/i.test(entry.name)) continue;
    const candidate = path.join(dir, entry.name);
    const check = await isRegularNonEmptyFile(candidate, 1);
    if (check.ok) {
      return { modelFilePath: candidate, sizeBytes: check.size };
    }
  }
  return { modelFilePath: null, sizeBytes: 0 };
}

async function inspectTranslateModel(translateModelsDir, modelId) {
  const model = getLiveAsrTranslateModel(modelId);
  if (!model) {
    throw new Error(`未知的实时字幕翻译模型：${String(modelId || '')}`);
  }
  const dir = path.join(translateModelsDir, model.id);
  const found = await findGgufInDirectory(dir, model.fileName);
  const ready = Boolean(found.modelFilePath);
  return {
    id: model.id,
    name: model.name,
    description: model.description,
    backend: model.backend,
    promptStyle: model.promptStyle,
    repo: model.repo,
    license: model.license,
    fileName: model.fileName,
    recommendedVramMb: model.recommendedVramMb,
    minVramMb: model.minVramMb,
    approxSizeMb: model.approxSizeMb,
    recommended: model.recommended,
    defaultTag: model.defaultTag,
    ready,
    dir,
    modelFilePath: found.modelFilePath,
    sizeBytes: found.sizeBytes,
    missingFiles: ready ? [] : [model.fileName],
  };
}

async function inspectAllTranslateModels(translateModelsDir) {
  const results = [];
  for (const model of LIVE_ASR_TRANSLATE_MODELS) {
    results.push(await inspectTranslateModel(translateModelsDir, model.id));
  }
  return results;
}

async function hashFileSha256(filePath) {
  plainPath(filePath);
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function assertValidUrl(rawUrl, { kind, customFetch }) {
  const parsed = new URL(String(rawUrl));
  if (parsed.username || parsed.password) {
    throw new Error('下载地址不允许包含账号凭据。');
  }
  const host = parsed.hostname.toLowerCase();
  if (customFetch && parsed.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost')) {
    return parsed.href;
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('仅允许通过 HTTPS 安全连接下载实时字幕组件。');
  }
  if (!customFetch && (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.local') || host.endsWith('.internal'))) {
    throw new Error('不允许向本地或内网保留地址发起下载请求。');
  }
  if (kind === 'model') {
    if (!TRUSTED_MODEL_HOSTS.has(host)) {
      throw new Error('模型初始下载地址仅允许 Hugging Face 或 HF-Mirror。');
    }
  }
  return parsed.href;
}

async function cancelResponseBody(response) {
  try {
    if (response?.body && typeof response.body.cancel === 'function') {
      await response.body.cancel();
    }
  } catch { /* ignore */ }
}

async function fetchFollowingHttpsRedirects(fetchImpl, initialUrl, headers, signal, { kind, customFetch }) {
  let currentUrl = assertValidUrl(initialUrl, { kind, customFetch });
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetchImpl(currentUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal,
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers && typeof response.headers.get === 'function'
        ? response.headers.get('location')
        : null;
      await cancelResponseBody(response);
      if (!location) return response;
      const nextUrl = new URL(location, currentUrl).href;
      // 重定向目标仍强制校验 HTTPS 且不得带凭据。
      currentUrl = assertValidUrl(nextUrl, { kind: 'redirect', customFetch });
      continue;
    }
    return response;
  }
  throw new Error('下载重定向次数过多。');
}

function parseTotalBytesFromHeaders(response, existingBytes) {
  const getHeader = name => (response.headers && typeof response.headers.get === 'function' ? response.headers.get(name) : null);
  if (response.status === 206) {
    const contentRange = getHeader('content-range');
    const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(String(contentRange || '').trim());
    if (!match) return { validRange: false, totalBytes: 0 };
    const rangeStart = Number(match[1]);
    if (rangeStart !== existingBytes) return { validRange: false, totalBytes: 0 };
    const total = match[3] === '*' ? 0 : Number(match[3]);
    return { validRange: true, totalBytes: Number.isFinite(total) ? total : 0 };
  }
  const contentLength = Number(getHeader('content-length') || 0);
  return { validRange: false, totalBytes: Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0 };
}

async function downloadFileWithResume({
  urls,
  destPath,
  expectedSha256 = null,
  minBytes = 1,
  kind = 'model',
  fetchImpl = globalThis.fetch,
  customFetch = false,
  signal,
  onProgress,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('当前运行环境不支持网络下载。');
  }
  const dir = path.dirname(destPath);
  await fsp.mkdir(dir, { recursive: true });
  plainPath(dir);
  plainPath(destPath);

  const partPath = `${destPath}.part`;
  plainPath(partPath);

  let lastError = null;
  for (const candidateUrl of urls) {
    if (signal?.aborted) {
      const abortErr = new Error('下载已取消。');
      abortErr.code = 'ABORT_ERR';
      throw abortErr;
    }
    try {
      for (let rangeAttempt = 0; rangeAttempt < 2; rangeAttempt++) {
        let existingBytes = 0;
        const partStat = await fsp.lstat(partPath).catch(() => null);
        if (partStat) {
          if (partStat.isSymbolicLink() || !partStat.isFile()) {
            throw new Error('临时下载路径异常，已停止写入。');
          }
          existingBytes = partStat.size;
        }

        const headers = { 'User-Agent': 'OnKyou-LiveASR/1.0' };
        if (existingBytes > 0) {
          headers.Range = `bytes=${existingBytes}-`;
        }

        const response = await fetchFollowingHttpsRedirects(fetchImpl, candidateUrl, headers, signal, { kind, customFetch });

        if (response.status === 416 && existingBytes > 0 && rangeAttempt === 0) {
          await cancelResponseBody(response);
          await fsp.rm(partPath, { force: true }).catch(() => {});
          continue;
        }

        if (response.status === 404) {
          await cancelResponseBody(response);
          const notFound = new Error(`远程文件不存在（HTTP 404）：${path.basename(destPath)}`);
          notFound.status = 404;
          throw notFound;
        }

        if (response.status !== 200 && response.status !== 206) {
          await cancelResponseBody(response);
          const httpErr = new Error(`下载失败（HTTP ${response.status}）：${path.basename(destPath)}`);
          httpErr.status = response.status;
          throw httpErr;
        }

        const { validRange, totalBytes } = parseTotalBytesFromHeaders(response, existingBytes);
        const resuming = response.status === 206 && validRange && existingBytes > 0;
        let receivedBytes = resuming ? existingBytes : 0;

        if (onProgress) onProgress({ receivedBytes, totalBytes, phase: 'downloading' });

        const handle = await fsp.open(partPath, resuming ? 'a' : 'w');
        let lastProgressAt = 0;
        try {
          if (response.body && typeof response.body[Symbol.asyncIterator] === 'function') {
            for await (const chunk of response.body) {
              if (signal?.aborted) {
                const abortErr = new Error('下载已取消。');
                abortErr.code = 'ABORT_ERR';
                throw abortErr;
              }
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              if (!buf.length) continue;
              await handle.write(buf, 0, buf.length);
              receivedBytes += buf.length;
              const now = Date.now();
              if (onProgress && (now - lastProgressAt >= PROGRESS_THROTTLE_MS || (totalBytes > 0 && receivedBytes >= totalBytes))) {
                lastProgressAt = now;
                onProgress({ receivedBytes, totalBytes, phase: 'downloading' });
              }
            }
          } else if (typeof response.arrayBuffer === 'function') {
            const buf = Buffer.from(await response.arrayBuffer());
            if (buf.length) {
              await handle.write(buf, 0, buf.length);
              receivedBytes += buf.length;
            }
            if (onProgress) onProgress({ receivedBytes, totalBytes: totalBytes || receivedBytes, phase: 'downloading' });
          } else {
            throw new Error('下载响应缺少可读数据流。');
          }
        } finally {
          await handle.close().catch(() => {});
        }

        if (totalBytes > 0 && receivedBytes !== totalBytes) {
          throw new Error(`下载不完整：${path.basename(destPath)}（已接收 ${receivedBytes} / ${totalBytes} 字节）。`);
        }

        const finalStat = await fsp.lstat(partPath);
        if (finalStat.isSymbolicLink() || !finalStat.isFile() || finalStat.size < minBytes) {
          await fsp.rm(partPath, { force: true }).catch(() => {});
          throw new Error(`下载文件体积异常：${path.basename(destPath)}。`);
        }

        if (onProgress) onProgress({ receivedBytes: finalStat.size, totalBytes: totalBytes || finalStat.size, phase: 'verifying' });
        const actualSha256 = await hashFileSha256(partPath);
        if (expectedSha256 && SHA256_HEX_RE.test(expectedSha256) && actualSha256 !== expectedSha256.toLowerCase()) {
          await fsp.rm(partPath, { force: true }).catch(() => {});
          const hashErr = new Error(`文件 SHA-256 校验失败：${path.basename(destPath)}，已清理临时文件。`);
          hashErr.code = 'SHA256_MISMATCH';
          throw hashErr;
        }

        await atomicReplaceFile(partPath, destPath);
        return { path: destPath, size: finalStat.size, sha256: actualSha256 };
      }
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR') {
        const abortErr = new Error('下载已取消。');
        abortErr.code = 'ABORT_ERR';
        throw abortErr;
      }
      if (error?.code === 'SHA256_MISMATCH') {
        throw error;
      }
      lastError = error;
    }
  }

  throw lastError || new Error(`无法下载文件：${path.basename(destPath)}。`);
}

function defaultExtractZip(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    plainPath(zipPath);
    plainPath(destDir);
    if (process.platform !== 'win32') {
      reject(new Error('当前平台暂不支持内置 ZIP 解压。'));
      return;
    }
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -AssemblyName System.IO.Compression.FileSystem",
      "$src = $env:ONKYOU_ZIP_SRC",
      "$dest = [System.IO.Path]::GetFullPath($env:ONKYOU_ZIP_DEST)",
      "New-Item -ItemType Directory -Force -Path $dest | Out-Null",
      "$destWithSep = if ($dest.EndsWith([System.IO.Path]::DirectorySeparatorChar)) { $dest } else { $dest + [System.IO.Path]::DirectorySeparatorChar }",
      "$zip = [System.IO.Compression.ZipFile]::OpenRead($src)",
      "try {",
      "  foreach ($entry in $zip.Entries) {",
      "    $target = [System.IO.Path]::GetFullPath((Join-Path $dest $entry.FullName))",
      "    if (-not $target.StartsWith($destWithSep, [System.StringComparison]::OrdinalIgnoreCase)) {",
      "      throw ('Unsafe zip entry path: ' + $entry.FullName)",
      "    }",
      "    if ($entry.FullName.EndsWith('/') -or $entry.FullName.EndsWith('\\')) {",
      "      New-Item -ItemType Directory -Force -Path $target | Out-Null",
      "    } else {",
      "      $parent = [System.IO.Path]::GetDirectoryName($target)",
      "      if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }",
      "      [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)",
      "    }",
      "  }",
      "} finally {",
      "  $zip.Dispose()",
      "}",
    ].join('; ');

    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      {
        windowsHide: true,
        timeout: 180_000,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, ONKYOU_ZIP_SRC: path.resolve(zipPath), ONKYOU_ZIP_DEST: path.resolve(destDir) },
      },
      (error, _stdout, stderr) => {
        if (error) {
          reject(new Error(`解压运行时压缩包失败：${(stderr || error.message || '').trim()}`));
          return;
        }
        resolve();
      }
    );
  });
}

async function copyDirectorySafely(srcDir, destDir, { maxDepth = 12 } = {}) {
  const resolvedSrc = path.resolve(srcDir);
  const resolvedDest = path.resolve(destDir);
  plainPath(resolvedSrc);
  plainPath(resolvedDest);
  await fsp.mkdir(resolvedDest, { recursive: true });

  const walk = async (currentSrc, currentDest, depth) => {
    if (depth > maxDepth) {
      throw new Error('导入目录层级过深，已中止复制。');
    }
    const entries = await fsp.readdir(currentSrc, { withFileTypes: true });
    for (const entry of entries) {
      const srcItem = path.join(currentSrc, entry.name);
      const destItem = path.join(currentDest, entry.name);
      if (!isInsideDir(resolvedSrc, srcItem) || !isInsideDir(resolvedDest, destItem)) {
        throw new Error('导入目录包含非法路径，已中止复制。');
      }
      const stat = await fsp.lstat(srcItem);
      if (stat.isSymbolicLink()) {
        throw new Error(`导入目录不允许包含符号链接：${entry.name}`);
      }
      if (stat.isDirectory()) {
        await fsp.mkdir(destItem, { recursive: true });
        await walk(srcItem, destItem, depth + 1);
      } else if (stat.isFile()) {
        await fsp.copyFile(srcItem, destItem);
      }
    }
  };

  await walk(resolvedSrc, resolvedDest, 0);
}

async function renameDirWithRetry(src, dest) {
  const delays = [20, 50, 100, 200];
  let lastError = null;
  for (let i = 0; i <= delays.length; i++) {
    try {
      await fsp.rename(src, dest);
      return;
    } catch (error) {
      if (!error || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      lastError = error;
      if (i < delays.length) await new Promise(resolve => setTimeout(resolve, delays[i]));
    }
  }
  throw lastError;
}

async function swapDirectorySafely(stagingDir, targetDir) {
  plainPath(stagingDir);
  plainPath(targetDir);
  const backupDir = `${targetDir}.backup-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  let hadExisting = false;
  try {
    if (fs.existsSync(targetDir)) {
      await renameDirWithRetry(targetDir, backupDir);
      hadExisting = true;
    }
    await renameDirWithRetry(stagingDir, targetDir);
    if (hadExisting) {
      await fsp.rm(backupDir, { recursive: true, force: true }).catch(() => {});
    }
  } catch (error) {
    if (hadExisting && !fs.existsSync(targetDir) && fs.existsSync(backupDir)) {
      await renameDirWithRetry(backupDir, targetDir).catch(() => {});
    }
    throw error;
  }
}

function httpJsonRequest({ port, token, method, pathname, body = null, timeoutMs = 15_000 }) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const headers = {
      Authorization: `Bearer ${token}`,
      Connection: 'close',
    };
    if (payload) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['Content-Length'] = payload.length;
    }
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: pathname,
        method,
        headers,
      },
      res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed = null;
          try {
            parsed = text ? JSON.parse(text) : {};
          } catch {
            parsed = { ok: false, error: text || `HTTP ${res.statusCode}` };
          }
          resolve({ status: res.statusCode || 0, data: parsed });
        });
      }
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`实时字幕推理服务请求超时（${pathname}）。`));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

class PythonSidecarBackend {
  constructor({ sidecarScript, ffmpegPath, getRuntimeExecutable, onUnexpectedExit }) {
    this.sidecarScript = sidecarScript;
    this.ffmpegPath = ffmpegPath;
    this.getRuntimeExecutable = getRuntimeExecutable;
    this.onUnexpectedExit = onUnexpectedExit;
    this.child = null;
    this.port = 0;
    this.token = '';
    this.pid = null;
    this.device = null;
    this.computeType = null;
    this.modelLoaded = false;
    this.loadedModelId = null;
    this.stopping = false;
    this.stderrTail = '';
    this.startPromise = null;
  }

  isRunning() {
    return Boolean(this.child && !this.child.killed && this.child.exitCode === null && this.port > 0);
  }

  async start({ device = 'auto', computeType = 'float16' } = {}) {
    if (this.isRunning()) {
      return { port: this.port, pid: this.pid, device: this.device, computeType: this.computeType, modelLoaded: this.modelLoaded };
    }
    if (this.startPromise) return this.startPromise;

    this.startPromise = (async () => {
      const pythonExe = await this.getRuntimeExecutable();
      if (!pythonExe) {
        throw new Error('实时字幕运行环境尚未部署，请先下载或导入便携运行时。');
      }
      plainPath(pythonExe);
      plainPath(this.sidecarScript);
      if (!fs.existsSync(this.sidecarScript)) {
        throw new Error('缺少实时字幕推理脚本 sidecar/onkyou_asr_server.py。');
      }

      const token = crypto.randomBytes(32).toString('hex');
      const args = [
        this.sidecarScript,
        '--port', '0',
        '--token', token,
        '--ffmpeg', this.ffmpegPath,
        '--device', device,
        '--compute-type', computeType,
      ];

      this.stopping = false;
      this.stderrTail = '';

      const child = spawn(pythonExe, args, {
        cwd: path.dirname(pythonExe),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          PYTHONUTF8: '1',
          HF_HUB_OFFLINE: '1',
          TRANSFORMERS_OFFLINE: '1',
        },
      });
      this.child = child;
      this.token = token;
      this.pid = child.pid || null;

      child.stderr.on('data', chunk => {
        const text = chunk.toString('utf8');
        this.stderrTail = (this.stderrTail + text).slice(-4096);
      });

      const readyInfo = await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (err, info) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          rl.close();
          if (err) reject(err);
          else resolve(info);
        };

        const timer = setTimeout(() => {
          try { child.kill(); } catch { /* ignore */ }
          finish(new Error('实时字幕推理进程启动超时。'));
        }, SIDECAR_START_TIMEOUT_MS);
        if (typeof timer.unref === 'function') timer.unref();

        const rl = readline.createInterface({ input: child.stdout });
        rl.on('line', line => {
          const trimmed = line.trim();
          if (!trimmed.startsWith('{')) return;
          try {
            const parsed = JSON.parse(trimmed);
            if (parsed && parsed.ready === true && Number.isInteger(parsed.port) && parsed.port > 0) {
              finish(null, parsed);
            }
          } catch { /* 忽略非 JSON 日志行 */ }
        });

        child.once('error', err => {
          finish(new Error(`无法启动实时字幕推理进程：${err.message}`));
        });
        child.once('exit', (code, signal) => {
          finish(new Error(`实时字幕推理进程启动失败（退出码 ${code ?? signal ?? 'unknown'}）。${this.stderrTail ? ` ${this.stderrTail.trim().slice(-240)}` : ''}`));
        });
      });

      this.port = readyInfo.port;
      this.pid = readyInfo.pid || child.pid || null;
      this.device = readyInfo.device || device;
      this.computeType = readyInfo.computeType || computeType;
      this.modelLoaded = Boolean(readyInfo.modelLoaded);

      child.once('exit', (code, signal) => {
        if (this.child !== child) return;
        const wasStopping = this.stopping;
        this.child = null;
        this.port = 0;
        this.token = '';
        this.pid = null;
        this.modelLoaded = false;
        this.loadedModelId = null;
        if (!wasStopping && typeof this.onUnexpectedExit === 'function') {
          this.onUnexpectedExit({ code, signal, stderr: this.stderrTail });
        }
      });

      return readyInfo;
    })();

    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  async request(method, pathname, body, timeoutMs) {
    if (!this.isRunning()) {
      throw new Error('实时字幕推理进程尚未运行。');
    }
    return httpJsonRequest({
      port: this.port,
      token: this.token,
      method,
      pathname,
      body,
      timeoutMs,
    });
  }

  async health() {
    const res = await this.request('GET', '/health', null, SIDECAR_HEALTH_TIMEOUT_MS);
    if (res.status !== 200 || !res.data?.ok) {
      throw new Error(res.data?.error || '推理进程健康检查失败。');
    }
    return res.data;
  }

  async loadModel({ modelDir, modelId, device, computeType }) {
    const res = await this.request('POST', '/load', { modelDir, modelId, device, computeType }, SIDECAR_LOAD_TIMEOUT_MS);
    if (res.status !== 200 || !res.data?.ok) {
      const err = new Error(res.data?.error || '加载语音识别模型失败。');
      err.code = res.data?.code || (res.status === 503 ? 'CUDA_OOM' : 'LOAD_FAILED');
      err.status = res.status;
      throw err;
    }
    this.device = res.data.device || device;
    this.computeType = res.data.computeType || computeType;
    this.modelLoaded = true;
    this.loadedModelId = modelId;
    return res.data;
  }

  async transcribe(params) {
    const res = await this.request('POST', '/transcribe', params, SIDECAR_TRANSCRIBE_TIMEOUT_MS);
    if (res.status !== 200 || res.data?.ok === false) {
      const err = new Error(res.data?.error || '音频切片转写失败。');
      err.code = res.data?.code || 'TRANSCRIBE_FAILED';
      err.status = res.status;
      throw err;
    }
    return res.data;
  }

  async cancel(taskId) {
    if (!this.isRunning()) return { ok: true, cancelled: false };
    try {
      const res = await this.request('POST', '/cancel', { taskId }, SIDECAR_CANCEL_TIMEOUT_MS);
      return res.data || { ok: true };
    } catch {
      return { ok: false };
    }
  }

  async unload() {
    if (!this.isRunning()) {
      this.modelLoaded = false;
      this.loadedModelId = null;
      return { ok: true };
    }
    const res = await this.request('POST', '/unload', {}, SIDECAR_UNLOAD_TIMEOUT_MS);
    this.modelLoaded = false;
    this.loadedModelId = null;
    return res.data || { ok: true };
  }

  async shutdown() {
    this.stopping = true;
    const child = this.child;
    if (!child) return;
    if (this.isRunning()) {
      await this.request('POST', '/shutdown', {}, SIDECAR_SHUTDOWN_TIMEOUT_MS).catch(() => {});
    }
    try {
      if (child.stdin && !child.stdin.destroyed) child.stdin.end();
    } catch { /* ignore */ }

    await waitForChildExit(child);
    if (this.child !== child) return;
    this.child = null;
    this.port = 0;
    this.token = '';
    this.pid = null;
    this.modelLoaded = false;
    this.loadedModelId = null;
  }
}

class LiveAsrManager {
  constructor({
    dataDir,
    customStorageDir = '',
    sidecarScript = path.join(__dirname, '..', 'sidecar', 'onkyou_asr_server.py'),
    ffmpegPath = path.join(__dirname, '..', 'tools', 'ffmpeg', 'ffmpeg.exe'),
    fetch: fetchImpl,
    backend = null,
    execFileImpl = execFile,
    extractZip = defaultExtractZip,
    idleUnloadUnitMs = 60_000,
    maxConsecutiveCrashes = MAX_CONSECUTIVE_CRASHES,
    logError = () => {},
    onStateChange = () => {},
  } = {}) {
    this.dataDir = dataDir;
    this.customStorageDir = customStorageDir;
    this.sidecarScript = sidecarScript;
    this.ffmpegPath = ffmpegPath;
    this.customFetch = typeof fetchImpl === 'function';
    this.fetchImpl = this.customFetch ? fetchImpl : globalThis.fetch;
    this.execFileImpl = execFileImpl;
    this.extractZip = extractZip;
    this.idleUnloadUnitMs = idleUnloadUnitMs;
    this.maxConsecutiveCrashes = maxConsecutiveCrashes;
    this.logError = logError;
    this.onStateChange = onStateChange;

    this.hardware = null;
    this.downloadState = defaultDownloadState();
    this.downloadController = null;

    this.sidecarState = 'stopped';
    this.loadedModelId = null;
    this.loadedModelDir = null;
    this.requestedDevice = null;
    this.activeDevice = null;
    this.activeComputeType = null;
    this.fallbackNotice = '';
    this.lastError = '';
    this.busy = false;
    this.idleTimer = null;
    this.idleUnloadMinutes = 10;
    this.lifecycle = new InferenceLifecycle();

    this.consecutiveCrashes = 0;
    this.crashTimestamps = [];
    this.cooldownUntil = 0;
    this.circuitOpen = false;
    this._backendStarted = false;

    this.injectedBackend = Boolean(backend);
    this.backend = backend || new PythonSidecarBackend({
      sidecarScript: this.sidecarScript,
      ffmpegPath: this.ffmpegPath,
      getRuntimeExecutable: async () => {
        const paths = this.getStoragePaths();
        const info = await inspectRuntime(paths.runtimeDir);
        return info.ready ? info.executablePath : null;
      },
      onUnexpectedExit: info => this._handleUnexpectedCrash(info),
    });
  }

  getStoragePaths() {
    return resolveStorageDir(this.dataDir, this.customStorageDir);
  }

  setCustomStorageDir(customStorageDir) {
    const next = typeof customStorageDir === 'string' ? customStorageDir.trim() : '';
    resolveStorageDir(this.dataDir, next);
    this.customStorageDir = next;
    return this.getStoragePaths();
  }

  setIdleUnloadMinutes(minutes) {
    const safe = Number.isFinite(minutes) ? Math.max(0, Math.min(120, Math.round(minutes))) : 10;
    if (safe === this.idleUnloadMinutes) return;
    this.idleUnloadMinutes = safe;
    this._refreshIdleTimer();
  }

  async probeHardware() {
    this.hardware = await probeHardware({ execFileImpl: this.execFileImpl });
    return this.hardware;
  }

  async inspectRuntime() {
    const paths = this.getStoragePaths();
    return inspectRuntime(paths.runtimeDir);
  }

  async inspectModel(modelId) {
    const paths = this.getStoragePaths();
    return inspectModel(paths.modelsDir, modelId);
  }

  async inspectAllModels() {
    const paths = this.getStoragePaths();
    return inspectAllModels(paths.modelsDir);
  }

  async inspectTranslateRuntime() {
    const paths = this.getStoragePaths();
    return inspectTranslateRuntime(paths.translateRuntimeDir);
  }

  async inspectTranslateModel(modelId) {
    const paths = this.getStoragePaths();
    return inspectTranslateModel(paths.translateModelsDir, modelId);
  }

  async inspectAllTranslateModels() {
    const paths = this.getStoragePaths();
    return inspectAllTranslateModels(paths.translateModelsDir);
  }

  getDownloadState() {
    return { ...this.downloadState };
  }

  getSidecarSnapshot() {
    return {
      sidecarState: this.sidecarState,
      loadedModelId: this.loadedModelId,
      activeDevice: this.activeDevice,
      activeComputeType: this.activeComputeType,
      fallbackNotice: this.fallbackNotice,
      error: this.lastError,
      busy: this.busy,
      circuitOpen: this.circuitOpen,
      cooldownUntil: this.cooldownUntil,
    };
  }

  resetCircuit() {
    this.consecutiveCrashes = 0;
    this.crashTimestamps = [];
    this.cooldownUntil = 0;
    this.circuitOpen = false;
    if (this.sidecarState === 'circuit-open' || this.sidecarState === 'error') {
      this.sidecarState = 'stopped';
      this.lastError = '';
    }
  }

  _emitState(extra = {}) {
    try {
      this.onStateChange({ ...this.getSidecarSnapshot(), download: this.getDownloadState(), ...extra });
    } catch { /* ignore observer errors */ }
  }

  _clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  _refreshIdleTimer() {
    this._clearIdleTimer();
    if (this.idleUnloadMinutes <= 0 || this.busy || !this.loadedModelId) return;
    const delayMs = this.idleUnloadMinutes * this.idleUnloadUnitMs;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.busy || !this.loadedModelId) return;
      this.lifecycle.release(() => this._unload(), { onlyIfIdle: true })
        .catch(err => this.logError('live-asr idle unload', err));
    }, delayMs);
    if (typeof this.idleTimer.unref === 'function') this.idleTimer.unref();
  }

  _handleUnexpectedCrash({ code, signal, stderr } = {}) {
    const now = Date.now();
    this._clearIdleTimer();
    this.busy = false;
    this._backendStarted = false;
    this.loadedModelId = null;
    this.loadedModelDir = null;
    this.crashTimestamps = this.crashTimestamps.filter(ts => now - ts <= CRASH_WINDOW_MS);
    this.crashTimestamps.push(now);
    this.consecutiveCrashes += 1;

    if (this.consecutiveCrashes >= this.maxConsecutiveCrashes || this.crashTimestamps.length >= this.maxConsecutiveCrashes) {
      this.circuitOpen = true;
      this.sidecarState = 'circuit-open';
      this.lastError = '实时字幕推理引擎连续异常退出，已触发熔断保护。请检查显卡驱动或模型完整性后重试。';
    } else {
      const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * (2 ** (this.consecutiveCrashes - 1)));
      this.cooldownUntil = now + delay;
      this.sidecarState = 'error';
      const detail = stderr ? ` (${String(stderr).trim().slice(-120)})` : '';
      this.lastError = `实时字幕推理引擎异常退出（${code ?? signal ?? 'crash'}），将在 ${Math.ceil(delay / 1000)} 秒后允许重试。${detail}`;
    }
    this._emitState({ event: 'sidecar-crash' });
  }

  async _waitCrashBackoffIfNeeded() {
    if (this.circuitOpen) {
      const err = new Error(this.lastError || '实时字幕推理引擎处于熔断状态，请手动重试或更换模型。');
      err.code = 'CIRCUIT_OPEN';
      throw err;
    }
    const waitMs = this.cooldownUntil - Date.now();
    if (waitMs > 0) {
      await new Promise(resolve => setTimeout(resolve, waitMs));
    }
  }

  _beginDownload(kind, targetId, fileCount) {
    if (this.downloadController) {
      throw new Error('当前已有正在进行的下载任务，请等待完成或先取消。');
    }
    const controller = new AbortController();
    this.downloadController = controller;
    this.downloadState = {
      active: true,
      kind,
      targetId,
      fileName: '',
      fileIndex: 0,
      fileCount,
      receivedBytes: 0,
      totalBytes: 0,
      percent: 0,
      phase: 'downloading',
      error: '',
    };
    this._emitState({ event: 'download' });
    return controller;
  }

  _updateDownload(patch, onProgress) {
    this.downloadState = { ...this.downloadState, ...patch };
    if (this.downloadState.totalBytes > 0) {
      this.downloadState.percent = Math.min(100, Math.max(0, Math.round((this.downloadState.receivedBytes / this.downloadState.totalBytes) * 1000) / 10));
    }
    const snapshot = this.getDownloadState();
    if (typeof onProgress === 'function') {
      try { onProgress(snapshot); } catch { /* ignore */ }
    }
    this._emitState({ event: 'download' });
  }

  cancelDownload() {
    if (!this.downloadController) return this.getDownloadState();
    this.downloadController.abort();
    this.downloadState = {
      ...this.downloadState,
      active: false,
      phase: 'cancelled',
      error: '下载已取消。',
    };
    this._emitState({ event: 'download' });
    return this.getDownloadState();
  }

  async downloadRuntime({ urls, sha256, onProgress } = {}) {
    const paths = this.getStoragePaths();
    const candidateUrls = buildRuntimeDownloadUrls({ urls });
    if (!candidateUrls.length) {
      throw new Error('未配置便携运行时下载地址。');
    }
    const expectedSha256 = sha256
      || process.env.ONKYOU_ASR_RUNTIME_SHA256
      || LIVE_ASR_RUNTIME_MANIFEST.sha256
      || null;

    const controller = this._beginDownload('runtime', LIVE_ASR_RUNTIME_MANIFEST.id, 1);
    const downloadDir = path.join(paths.baseDir, '.downloads');
    const archivePath = path.join(downloadDir, LIVE_ASR_RUNTIME_MANIFEST.archiveName);
    const stagingDir = path.join(paths.baseDir, `.runtime-staging-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);

    try {
      await fsp.mkdir(downloadDir, { recursive: true });
      plainPath(downloadDir);

      await downloadFileWithResume({
        urls: candidateUrls,
        destPath: archivePath,
        expectedSha256,
        minBytes: 1,
        kind: 'runtime',
        fetchImpl: this.fetchImpl,
        customFetch: this.customFetch,
        signal: controller.signal,
        onProgress: ({ receivedBytes, totalBytes, phase }) => {
          this._updateDownload({
            fileName: LIVE_ASR_RUNTIME_MANIFEST.archiveName,
            fileIndex: 1,
            fileCount: 1,
            receivedBytes,
            totalBytes,
            phase,
          }, onProgress);
        },
      });

      this._updateDownload({ phase: 'extracting', percent: 100 }, onProgress);
      await this.shutdown();
      await this.extractZip(archivePath, stagingDir);

      // 支持压缩包根目录直接包含 manifest.json，或仅包一层子目录的情况。
      let rootToSwap = stagingDir;
      let inspection = await inspectRuntime(stagingDir);
      if (!inspection.ready) {
        const entries = await fsp.readdir(stagingDir, { withFileTypes: true }).catch(() => []);
        const subDirs = entries.filter(e => !e.isSymbolicLink() && e.isDirectory());
        if (subDirs.length === 1) {
          const nested = path.join(stagingDir, subDirs[0].name);
          const nestedCheck = await inspectRuntime(nested);
          if (nestedCheck.ready) {
            rootToSwap = nested;
            inspection = nestedCheck;
          }
        }
      }

      if (!inspection.ready) {
        throw new Error(inspection.error || '解压后的便携运行时目录校验失败，缺少必要文件。');
      }

      await swapDirectorySafely(rootToSwap, paths.runtimeDir);
      await fsp.rm(archivePath, { force: true }).catch(() => {});

      this.downloadState = defaultDownloadState();
      this._emitState({ event: 'download-complete' });
      return await inspectRuntime(paths.runtimeDir);
    } catch (error) {
      const cancelled = controller.signal.aborted || error?.code === 'ABORT_ERR';
      this.downloadState = {
        ...this.downloadState,
        active: false,
        phase: cancelled ? 'cancelled' : 'error',
        error: cancelled ? '下载已取消。' : error.message,
      };
      this._emitState({ event: 'download-error' });
      throw error;
    } finally {
      this.downloadController = null;
      await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async importRuntime(dirPath) {
    if (typeof dirPath !== 'string' || !dirPath.trim() || !path.isAbsolute(dirPath)) {
      throw new Error('请选择有效的便携运行时目录。');
    }
    const sourceDir = path.resolve(dirPath.trim());
    plainPath(sourceDir);
    const sourceCheck = await inspectRuntime(sourceDir);
    if (!sourceCheck.ready) {
      throw new Error(sourceCheck.error || `所选目录不是有效的便携运行时目录（缺少：${sourceCheck.missingFiles.join('、')}）。`);
    }

    const paths = this.getStoragePaths();
    if (sourceDir.toLowerCase() === paths.runtimeDir.toLowerCase()) {
      return sourceCheck;
    }
    if (isInsideDir(paths.runtimeDir, sourceDir) || isInsideDir(sourceDir, paths.runtimeDir)) {
      throw new Error('导入源目录与目标运行时目录存在嵌套冲突。');
    }

    await this.shutdown();
    await fsp.mkdir(paths.baseDir, { recursive: true });
    const stagingDir = path.join(paths.baseDir, `.runtime-import-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
    try {
      await copyDirectorySafely(sourceDir, stagingDir);
      const stagedCheck = await inspectRuntime(stagingDir);
      if (!stagedCheck.ready) {
        throw new Error(stagedCheck.error || '复制后的运行时目录校验失败。');
      }
      await swapDirectorySafely(stagingDir, paths.runtimeDir);
      this.resetCircuit();
      this._emitState({ event: 'runtime-imported' });
      return await inspectRuntime(paths.runtimeDir);
    } finally {
      await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async downloadModel(modelId, { source = 'huggingface', onProgress } = {}) {
    const model = getLiveAsrModel(modelId);
    if (!model) {
      throw new Error(`未知的实时字幕模型：${String(modelId || '')}`);
    }
    const paths = this.getStoragePaths();
    const fileSpecs = buildModelFileUrls(model, source);
    const modelDir = path.join(paths.modelsDir, model.id);
    await fsp.mkdir(modelDir, { recursive: true });
    plainPath(modelDir);

    const controller = this._beginDownload('model', model.id, fileSpecs.length);
    try {
      for (let i = 0; i < fileSpecs.length; i++) {
        const spec = fileSpecs[i];
        const destPath = path.join(modelDir, spec.name);
        const existing = await isRegularNonEmptyFile(destPath, spec.minBytes);
        let skipExisting = false;
        if (existing.ok) {
          if (!spec.sha256) {
            skipExisting = true;
          } else {
            const existingHash = await hashFileSha256(destPath).catch(() => '');
            if (existingHash === spec.sha256.toLowerCase()) skipExisting = true;
          }
        }
        if (skipExisting) {
          this._updateDownload({
            fileName: spec.name,
            fileIndex: i + 1,
            fileCount: fileSpecs.length,
            receivedBytes: existing.size,
            totalBytes: existing.size,
            percent: Math.round(((i + 1) / fileSpecs.length) * 100),
            phase: 'downloading',
          }, onProgress);
          continue;
        }

        try {
          await downloadFileWithResume({
            urls: spec.urls || [spec.url, spec.fallbackUrl].filter(Boolean),
            destPath,
            expectedSha256: spec.sha256,
            minBytes: spec.minBytes,
            kind: 'model',
            fetchImpl: this.fetchImpl,
            customFetch: this.customFetch,
            signal: controller.signal,
            onProgress: ({ receivedBytes, totalBytes, phase }) => {
              this._updateDownload({
                fileName: spec.name,
                fileIndex: i + 1,
                fileCount: fileSpecs.length,
                receivedBytes,
                totalBytes,
                phase,
              }, onProgress);
            },
          });
        } catch (error) {
          if (!spec.required && error?.status === 404) {
            continue;
          }
          throw error;
        }
      }

      const inspected = await inspectModel(paths.modelsDir, model.id);
      if (!inspected.ready) {
        throw new Error(`模型下载后校验不完整，缺少文件：${inspected.missingFiles.join('、')}`);
      }
      this.downloadState = defaultDownloadState();
      this._emitState({ event: 'download-complete' });
      return inspected;
    } catch (error) {
      const cancelled = controller.signal.aborted || error?.code === 'ABORT_ERR';
      this.downloadState = {
        ...this.downloadState,
        active: false,
        phase: cancelled ? 'cancelled' : 'error',
        error: cancelled ? '下载已取消。' : error.message,
      };
      this._emitState({ event: 'download-error' });
      throw error;
    } finally {
      this.downloadController = null;
    }
  }

  async importModel(modelId, dirPath) {
    const model = getLiveAsrModel(modelId);
    if (!model) {
      throw new Error(`未知的实时字幕模型：${String(modelId || '')}`);
    }
    if (typeof dirPath !== 'string' || !dirPath.trim() || !path.isAbsolute(dirPath)) {
      throw new Error('请选择有效的本地模型目录。');
    }
    const sourceDir = path.resolve(dirPath.trim());
    plainPath(sourceDir);
    const sourceCheck = await inspectModelDirectory(sourceDir, model);
    if (!sourceCheck.ready) {
      throw new Error(`所选目录缺少必需的模型文件：${sourceCheck.missingFiles.join('、')}`);
    }

    const paths = this.getStoragePaths();
    await fsp.mkdir(paths.modelsDir, { recursive: true });
    plainPath(paths.modelsDir);
    const targetDir = path.join(paths.modelsDir, model.id);
    if (sourceDir.toLowerCase() === targetDir.toLowerCase()) {
      return await inspectModel(paths.modelsDir, model.id);
    }
    if (isInsideDir(targetDir, sourceDir) || isInsideDir(sourceDir, targetDir)) {
      throw new Error('导入源目录与目标模型目录存在嵌套冲突。');
    }

    if (this.loadedModelId === model.id) {
      await this.unload();
    }

    const stagingDir = path.join(paths.modelsDir, `.${model.id}.import-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
    try {
      await copyDirectorySafely(sourceDir, stagingDir, { maxDepth: 4 });
      const stagedCheck = await inspectModelDirectory(stagingDir, model);
      if (!stagedCheck.ready) {
        throw new Error(`模型复制后校验失败，缺少文件：${stagedCheck.missingFiles.join('、')}`);
      }
      await swapDirectorySafely(stagingDir, targetDir);
      this._emitState({ event: 'model-imported' });
      return await inspectModel(paths.modelsDir, model.id);
    } finally {
      await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async deleteModel(modelId) {
    const model = getLiveAsrModel(modelId);
    if (!model) {
      throw new Error(`未知的实时字幕模型：${String(modelId || '')}`);
    }
    const paths = this.getStoragePaths();
    const targetDir = path.join(paths.modelsDir, model.id);
    if (!isInsideDir(paths.modelsDir, targetDir)) {
      throw new Error('拒绝删除模型目录以外的路径。');
    }
    plainPath(targetDir);

    if (this.loadedModelId === model.id) {
      await this.unload();
    }
    await fsp.rm(targetDir, { recursive: true, force: true });
    this._emitState({ event: 'model-deleted' });
    return await inspectModel(paths.modelsDir, model.id);
  }

  async downloadTranslateRuntime({ urls, sha256, onProgress, beforeSwap } = {}) {
    const paths = this.getStoragePaths();
    const candidateUrls = buildTranslateRuntimeDownloadUrls({ urls });
    if (!candidateUrls.length) {
      throw new Error('未配置便携翻译运行时下载地址。');
    }
    const expectedSha256 = sha256
      || process.env.ONKYOU_TRANSLATE_RUNTIME_SHA256
      || LIVE_ASR_TRANSLATE_RUNTIME_MANIFEST.sha256
      || null;

    const controller = this._beginDownload('translate-runtime', LIVE_ASR_TRANSLATE_RUNTIME_MANIFEST.id, 1);
    const downloadDir = path.join(paths.baseDir, '.downloads');
    const archivePath = path.join(downloadDir, LIVE_ASR_TRANSLATE_RUNTIME_MANIFEST.archiveName);
    const stagingDir = path.join(paths.baseDir, `.translate-runtime-staging-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);

    try {
      await fsp.mkdir(downloadDir, { recursive: true });
      plainPath(downloadDir);

      await downloadFileWithResume({
        urls: candidateUrls,
        destPath: archivePath,
        expectedSha256,
        minBytes: 1,
        kind: 'runtime',
        fetchImpl: this.fetchImpl,
        customFetch: this.customFetch,
        signal: controller.signal,
        onProgress: ({ receivedBytes, totalBytes, phase }) => {
          this._updateDownload({
            fileName: LIVE_ASR_TRANSLATE_RUNTIME_MANIFEST.archiveName,
            fileIndex: 1,
            fileCount: 1,
            receivedBytes,
            totalBytes,
            phase,
          }, onProgress);
        },
      });

      this._updateDownload({ phase: 'extracting', percent: 100 }, onProgress);
      if (typeof beforeSwap === 'function') await beforeSwap();
      await this.extractZip(archivePath, stagingDir);

      let rootToSwap = stagingDir;
      let inspection = await inspectTranslateRuntime(stagingDir);
      if (!inspection.ready) {
        const entries = await fsp.readdir(stagingDir, { withFileTypes: true }).catch(() => []);
        const subDirs = entries.filter(e => !e.isSymbolicLink() && e.isDirectory());
        if (subDirs.length === 1) {
          const nested = path.join(stagingDir, subDirs[0].name);
          const nestedCheck = await inspectTranslateRuntime(nested);
          if (nestedCheck.ready) {
            rootToSwap = nested;
            inspection = nestedCheck;
          }
        }
      }

      if (!inspection.ready) {
        throw new Error(inspection.error || '解压后的便携翻译运行时目录校验失败，缺少必要文件。');
      }

      await swapDirectorySafely(rootToSwap, paths.translateRuntimeDir);
      await fsp.rm(archivePath, { force: true }).catch(() => {});

      this.downloadState = defaultDownloadState();
      this._emitState({ event: 'download-complete' });
      return await inspectTranslateRuntime(paths.translateRuntimeDir);
    } catch (error) {
      const cancelled = controller.signal.aborted || error?.code === 'ABORT_ERR';
      this.downloadState = {
        ...this.downloadState,
        active: false,
        phase: cancelled ? 'cancelled' : 'error',
        error: cancelled ? '下载已取消。' : error.message,
      };
      this._emitState({ event: 'download-error' });
      throw error;
    } finally {
      this.downloadController = null;
      await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async importTranslateRuntime(dirPath, { beforeSwap } = {}) {
    if (typeof dirPath !== 'string' || !dirPath.trim() || !path.isAbsolute(dirPath)) {
      throw new Error('请选择有效的便携翻译运行时目录。');
    }
    const sourceDir = path.resolve(dirPath.trim());
    plainPath(sourceDir);
    const sourceCheck = await inspectTranslateRuntime(sourceDir);
    if (!sourceCheck.ready) {
      throw new Error(sourceCheck.error || `所选目录不是有效的便携翻译运行时目录（缺少：${sourceCheck.missingFiles.join('、')}）。`);
    }

    const paths = this.getStoragePaths();
    if (sourceDir.toLowerCase() === paths.translateRuntimeDir.toLowerCase()) {
      return sourceCheck;
    }
    if (isInsideDir(paths.translateRuntimeDir, sourceDir) || isInsideDir(sourceDir, paths.translateRuntimeDir)) {
      throw new Error('导入源目录与目标翻译运行时目录存在嵌套冲突。');
    }

    if (typeof beforeSwap === 'function') await beforeSwap();
    await fsp.mkdir(paths.baseDir, { recursive: true });
    const stagingDir = path.join(paths.baseDir, `.translate-runtime-import-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
    try {
      await copyDirectorySafely(sourceDir, stagingDir);
      const stagedCheck = await inspectTranslateRuntime(stagingDir);
      if (!stagedCheck.ready) {
        throw new Error(stagedCheck.error || '复制后的翻译运行时目录校验失败。');
      }
      await swapDirectorySafely(stagingDir, paths.translateRuntimeDir);
      this._emitState({ event: 'translate-runtime-imported' });
      return await inspectTranslateRuntime(paths.translateRuntimeDir);
    } finally {
      await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async downloadTranslateModel(modelId, { source = 'huggingface', onProgress, expectedSha256 } = {}) {
    const model = getLiveAsrTranslateModel(modelId);
    if (!model) {
      throw new Error(`未知的实时字幕翻译模型：${String(modelId || '')}`);
    }
    const paths = this.getStoragePaths();
    const fileSpecs = buildTranslateModelFileUrls(model, source);
    const modelDir = path.join(paths.translateModelsDir, model.id);
    await fsp.mkdir(modelDir, { recursive: true });
    plainPath(modelDir);

    const controller = this._beginDownload('translate-model', model.id, fileSpecs.length);
    try {
      for (let i = 0; i < fileSpecs.length; i++) {
        const spec = fileSpecs[i];
        const destPath = path.join(modelDir, spec.name);
        const sha = expectedSha256 !== undefined ? expectedSha256 : spec.sha256;
        const existing = await isRegularNonEmptyFile(destPath, spec.minBytes);
        let skipExisting = false;
        if (existing.ok) {
          if (!sha) {
            skipExisting = true;
          } else {
            const existingHash = await hashFileSha256(destPath).catch(() => '');
            if (existingHash === sha.toLowerCase()) skipExisting = true;
          }
        }
        if (skipExisting) {
          this._updateDownload({
            fileName: spec.name,
            fileIndex: i + 1,
            fileCount: fileSpecs.length,
            receivedBytes: existing.size,
            totalBytes: existing.size,
            percent: Math.round(((i + 1) / fileSpecs.length) * 100),
            phase: 'downloading',
          }, onProgress);
          continue;
        }

        await downloadFileWithResume({
          urls: spec.urls || [spec.url, spec.fallbackUrl].filter(Boolean),
          destPath,
          expectedSha256: sha,
          minBytes: spec.minBytes,
          kind: 'model',
          fetchImpl: this.fetchImpl,
          customFetch: this.customFetch,
          signal: controller.signal,
          onProgress: ({ receivedBytes, totalBytes, phase }) => {
            this._updateDownload({
              fileName: spec.name,
              fileIndex: i + 1,
              fileCount: fileSpecs.length,
              receivedBytes,
              totalBytes,
              phase,
            }, onProgress);
          },
        });
      }

      const inspected = await inspectTranslateModel(paths.translateModelsDir, model.id);
      if (!inspected.ready) {
        throw new Error(`翻译模型下载后校验不完整，缺少文件：${inspected.missingFiles.join('、')}`);
      }
      this.downloadState = defaultDownloadState();
      this._emitState({ event: 'download-complete' });
      return inspected;
    } catch (error) {
      const cancelled = controller.signal.aborted || error?.code === 'ABORT_ERR';
      this.downloadState = {
        ...this.downloadState,
        active: false,
        phase: cancelled ? 'cancelled' : 'error',
        error: cancelled ? '下载已取消。' : error.message,
      };
      this._emitState({ event: 'download-error' });
      throw error;
    } finally {
      this.downloadController = null;
    }
  }

  async importTranslateModel(modelId, sourcePath, { beforeSwap } = {}) {
    const model = getLiveAsrTranslateModel(modelId);
    if (!model) {
      throw new Error(`未知的实时字幕翻译模型：${String(modelId || '')}`);
    }
    if (typeof sourcePath !== 'string' || !sourcePath.trim() || !path.isAbsolute(sourcePath)) {
      throw new Error('请选择有效的本地 GGUF 模型文件或目录。');
    }
    const resolvedSource = path.resolve(sourcePath.trim());
    plainPath(resolvedSource);
    const stat = await fsp.lstat(resolvedSource).catch(() => null);
    if (!stat || stat.isSymbolicLink()) {
      throw new Error('所选本地翻译模型路径不存在或为符号链接。');
    }

    const paths = this.getStoragePaths();
    await fsp.mkdir(paths.translateModelsDir, { recursive: true });
    plainPath(paths.translateModelsDir);
    const targetDir = path.join(paths.translateModelsDir, model.id);

    let srcFile = null;
    if (stat.isFile()) {
      if (!/\.gguf$/i.test(resolvedSource) || stat.size <= 0) {
        throw new Error('请选择非空的 .gguf 格式模型文件。');
      }
      srcFile = resolvedSource;
    } else if (stat.isDirectory()) {
      const found = await findGgufInDirectory(resolvedSource, model.fileName);
      if (!found.modelFilePath) {
        throw new Error('所选目录中未找到有效的 .gguf 翻译模型文件。');
      }
      srcFile = found.modelFilePath;
    } else {
      throw new Error('不支持的本地翻译模型路径类型。');
    }

    if (isInsideDir(targetDir, srcFile)) {
      return await inspectTranslateModel(paths.translateModelsDir, model.id);
    }

    if (typeof beforeSwap === 'function') await beforeSwap();
    const stagingDir = path.join(paths.translateModelsDir, `.${model.id}.import-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
    try {
      await fsp.mkdir(stagingDir, { recursive: true });
      const destFile = path.join(stagingDir, model.fileName);
      await fsp.copyFile(srcFile, destFile);
      await swapDirectorySafely(stagingDir, targetDir);
      this._emitState({ event: 'translate-model-imported' });
      return await inspectTranslateModel(paths.translateModelsDir, model.id);
    } finally {
      await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async deleteTranslateModel(modelId, { beforeDelete } = {}) {
    const model = getLiveAsrTranslateModel(modelId);
    if (!model) {
      throw new Error(`未知的实时字幕翻译模型：${String(modelId || '')}`);
    }
    const paths = this.getStoragePaths();
    const targetDir = path.join(paths.translateModelsDir, model.id);
    if (!isInsideDir(paths.translateModelsDir, targetDir)) {
      throw new Error('拒绝删除翻译模型目录以外的路径。');
    }
    plainPath(targetDir);

    if (typeof beforeDelete === 'function') await beforeDelete();
    await fsp.rm(targetDir, { recursive: true, force: true });
    this._emitState({ event: 'translate-model-deleted' });
    return await inspectTranslateModel(paths.translateModelsDir, model.id);
  }

  _resolveTargetComputeType(model, device) {
    if (device === 'cpu') return 'int8';
    return model.computeType || 'float16';
  }

  ensureReady(options) {
    return this.lifecycle.run(() => this._ensureReady(options));
  }

  async _ensureReady({ modelId, device = 'auto' }) {
    await this._waitCrashBackoffIfNeeded();
    const model = getLiveAsrModel(modelId);
    if (!model) {
      throw new Error(`未知的实时字幕模型：${String(modelId || '')}`);
    }

    const paths = this.getStoragePaths();
    const modelDir = path.join(paths.modelsDir, model.id);
    if (!this.injectedBackend) {
      const runtime = await inspectRuntime(paths.runtimeDir);
      if (!runtime.ready) {
        throw new Error(runtime.error || '实时字幕运行环境尚未部署。');
      }
      const modelCheck = await inspectModelDirectory(modelDir, model);
      if (!modelCheck.ready) {
        throw new Error(`所选模型尚未下载完整（缺少：${modelCheck.missingFiles.join('、')}）。`);
      }
    }

    const desiredComputeType = this._resolveTargetComputeType(model, device);

    const isRunning = typeof this.backend.isRunning === 'function'
      ? this.backend.isRunning()
      : this._backendStarted;
    if (!isRunning) {
      this.sidecarState = 'starting';
      this._emitState();
      try {
        if (typeof this.backend.start === 'function') {
          await this.backend.start({ device, computeType: desiredComputeType });
        }
        this._backendStarted = true;
      } catch (error) {
        this._handleUnexpectedCrash({ code: 'START_FAIL', stderr: error.message });
        throw error;
      }
    }

    const alreadyLoaded = this.loadedModelId === model.id
      && this.loadedModelDir === modelDir
      && this.requestedDevice === device;
    if (alreadyLoaded) {
      return {
        modelId: this.loadedModelId,
        device: this.activeDevice,
        computeType: this.activeComputeType,
      };
    }

    this.sidecarState = 'loading';
    this.fallbackNotice = '';
    this.lastError = '';
    this._emitState();

    const tryLoad = async computeType => this.backend.loadModel({
      modelDir,
      modelId: model.id,
      device,
      computeType,
    });

    try {
      const result = await tryLoad(desiredComputeType);
      this.loadedModelId = model.id;
      this.loadedModelDir = modelDir;
      this.requestedDevice = device;
      this.activeDevice = result?.device || device;
      this.activeComputeType = result?.computeType || desiredComputeType;
      this.consecutiveCrashes = 0;
      this.crashTimestamps = [];
      this.cooldownUntil = 0;
      this.circuitOpen = false;
      this.sidecarState = 'idle';
      this._refreshIdleTimer();
      this._emitState();
      return result;
    } catch (error) {
      const isOom = error?.code === 'CUDA_OOM' || /cuda\s*out\s*of\s*memory|cuda_oom/i.test(String(error?.message || ''));
      if (isOom && desiredComputeType !== 'int8') {
        const notice = '检测到显存不足（CUDA OOM），已自动切换至 INT8 精度重试加载模型。';
        this.fallbackNotice = notice;
        this._emitState({ event: 'cuda-oom-fallback' });
        try {
          const retryResult = await tryLoad('int8');
          this.loadedModelId = model.id;
          this.loadedModelDir = modelDir;
          this.requestedDevice = device;
          this.activeDevice = retryResult?.device || device;
          this.activeComputeType = retryResult?.computeType || 'int8';
          this.consecutiveCrashes = 0;
          this.crashTimestamps = [];
          this.cooldownUntil = 0;
          this.circuitOpen = false;
          this.sidecarState = 'idle';
          this._refreshIdleTimer();
          this._emitState();
          return { ...retryResult, fallbackNotice: notice };
        } catch (retryError) {
          this.sidecarState = 'error';
          this.lastError = `显存不足，自动降级 INT8 后仍无法加载模型：${retryError.message}`;
          this._emitState();
          throw retryError;
        }
      }
      this.sidecarState = 'error';
      this.lastError = error.message;
      this._emitState();
      throw error;
    }
  }

  transcribe(options) {
    return this.lifecycle.run(() => this._transcribe(options));
  }

  async _transcribe({
    taskId,
    audioPath,
    startSec,
    durationSec,
    modelId,
    device = 'auto',
    channelMode = 'dual-merge',
    vadThreshold = 0.28,
    vadSpeechPadMs = 600,
    vadMinSilenceMs = 800,
    noSpeechThreshold = 0.80,
    logProbThreshold = -1.2,
    initialPrompt,
    initial_prompt: initialPromptSnake,
  }) {
    const model = getLiveAsrModel(modelId);
    if (!model) {
      throw new Error(`未知的实时字幕模型：${String(modelId || '')}`);
    }
    if (model.forbidInitialPrompt && (initialPrompt !== undefined || initialPromptSnake !== undefined)) {
      throw new Error('anime-whisper 模型严禁传入 initial_prompt 参数。');
    }

    await this._ensureReady({ modelId: model.id, device });
    this._clearIdleTimer();
    this.busy = true;
    this.sidecarState = 'running';
    this.lastError = '';
    this._emitState();

    // 显式构造白名单载荷，确保 anime-whisper 绝不携带 initial_prompt，且强制段级非上下文串联。
    const payload = {
      taskId,
      audioPath,
      startSec: Math.max(0, Number(startSec) || 0),
      durationSec: Math.max(0.1, Number(durationSec) || 0.1),
      channelMode,
      vadThreshold,
      vadSpeechPadMs,
      vadMinSilenceMs,
      noSpeechThreshold,
      logProbThreshold,
      language: model.language,
      forbidInitialPrompt: Boolean(model.forbidInitialPrompt),
      conditionOnPreviousText: false,
      wordTimestamps: false,
    };

    try {
      const result = await this.backend.transcribe(payload);
      this.consecutiveCrashes = 0;
      this.crashTimestamps = [];
      this.cooldownUntil = 0;
      this.circuitOpen = false;
      return result;
    } catch (error) {
      this.lastError = error.message;
      if (this.backend.isRunning && !this.backend.isRunning()) {
        this._handleUnexpectedCrash({ code: 'EXITED', stderr: error.message });
      }
      throw error;
    } finally {
      this.busy = false;
      if (this.sidecarState === 'running') {
        this.sidecarState = this.loadedModelId ? 'idle' : 'stopped';
      }
      this._refreshIdleTimer();
      this._emitState();
    }
  }

  async cancel(taskId) {
    if (!this.backend || typeof this.backend.cancel !== 'function') return { ok: true };
    return this.backend.cancel(taskId);
  }

  unload() {
    return this.lifecycle.release(() => this._unload());
  }

  releaseIfIdle() {
    return this.lifecycle.release(async () => {
      if (this.busy || !(this._backendStarted || this.loadedModelId || this.backend.isRunning?.())) return false;
      // 直接关闭 Python 进程以释放 CUDA 上下文，不影响同时进行的模型下载。
      return Boolean(await this._unload({ stopProcess: true }));
    }, { onlyIfIdle: true });
  }

  async _unload({ stopProcess = false, event = 'unloaded' } = {}) {
    this._clearIdleTimer();
    try {
      if (stopProcess && typeof this.backend.shutdown === 'function') {
        await this.backend.shutdown();
      } else if (typeof this.backend.unload === 'function') {
        await this.backend.unload();
      }
    } catch (error) {
      this.logError('live-asr unload', error);
      this._refreshIdleTimer();
      return false;
    }
    if (stopProcess) {
      this._backendStarted = false;
      this.busy = false;
    }
    this.loadedModelId = null;
    this.loadedModelDir = null;
    this.requestedDevice = null;
    this.activeDevice = null;
    this.activeComputeType = null;
    this.fallbackNotice = '';
    if (this.sidecarState !== 'circuit-open') {
      this.sidecarState = this.backend?.isRunning?.() ? 'idle' : 'stopped';
    }
    this._emitState({ event });
    return this.getSidecarSnapshot();
  }

  shutdown() {
    this.cancelDownload();
    return this.lifecycle.release(() => this._unload({ stopProcess: true, event: 'shutdown' }));
  }
}

module.exports = {
  probeHardware,
  resolveStorageDir,
  inspectRuntime,
  inspectModel,
  inspectAllModels,
  inspectTranslateRuntime,
  inspectTranslateModel,
  inspectAllTranslateModels,
  hashFileSha256,
  downloadFileWithResume,
  PythonSidecarBackend,
  LiveAsrManager,
};
