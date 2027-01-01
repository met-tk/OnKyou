'use strict';

const path = require('node:path');

const LIVE_ASR_PRESET_VERSION = 'v1';
const LIVE_ASR_SUBTITLE_PATH = '__onkyou_live_asr__';

const MODEL_SOURCE_HOSTS = Object.freeze({
  huggingface: 'https://huggingface.co',
  'hf-mirror': 'https://hf-mirror.com',
});

const ALLOWED_MODEL_SOURCES = new Set(Object.keys(MODEL_SOURCE_HOSTS));
const ALLOWED_DEVICES = new Set(['auto', 'cuda', 'cpu']);
const ALLOWED_CHANNEL_MODES = new Set(['dual-merge', 'mono', 'left', 'right']);
const ALLOWED_PRELOAD_MODES = new Set(['full-track', 'lookahead']);
const SAFE_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SAFE_REVISION_RE = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;
const SAFE_FILE_NAME_RE = /^[A-Za-z0-9_.-]+$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

// 推理后端扩展契约：当前内置 faster-whisper，预留 whisper.cpp (Vulkan / GGML) 扩展位。
const LIVE_ASR_BACKENDS = Object.freeze({
  'faster-whisper': Object.freeze({
    id: 'faster-whisper',
    name: 'faster-whisper (CTranslate2)',
    supported: true,
    planned: false,
    protocolVersion: 1,
    sidecarScript: 'sidecar/onkyou_asr_server.py',
    modelFormat: 'ctranslate2',
    computeTypes: Object.freeze(['float16', 'int8_float16', 'int8', 'float32']),
  }),
  'whisper.cpp': Object.freeze({
    id: 'whisper.cpp',
    name: 'whisper.cpp (Vulkan / GGML 预留)',
    supported: false,
    planned: true,
    protocolVersion: 1,
    sidecarScript: null,
    modelFormat: 'ggml',
    recommendedRepo: 'Aratako/anime-whisper-ggml',
    computeTypes: Object.freeze(['float16', 'q8_0', 'q5_0']),
  }),
});

// 字幕条目预留扩展字段说明（供后续双语翻译管线复用）。
const CUE_EXTENSION_FIELDS = Object.freeze({
  translatedText: {
    type: 'string | null',
    description: '预留的双语翻译文本字段，当前实时转写默认留空（undefined/null）。',
  },
});

const LIVE_ASR_MODELS = Object.freeze([
  Object.freeze({
    id: 'anime-whisper-ct2-fp16',
    name: 'Anime Whisper (FP16)',
    description: '专为日语音声、Galgame 与 ASMR 气声微语优化，精度最高，推荐 10GB 以上显存。',
    backend: 'faster-whisper',
    repo: 'quantumcookie/anime-whisper-ct2-fp16',
    sourceModel: 'litagin/anime-whisper',
    license: 'MIT',
    revision: 'main',
    computeType: 'float16',
    fallbackComputeType: 'int8',
    language: 'ja',
    forbidInitialPrompt: true,
    requiresPreprocessorConfig: true,
    recommendedVramMb: 10240,
    minVramMb: 6144,
    approxSizeMb: 1550,
    recommended: true,
    defaultTag: '默认主推',
    files: Object.freeze([
      Object.freeze({ name: 'model.bin', required: true, sha256: null, minBytes: 1 }),
      Object.freeze({ name: 'config.json', required: true, sha256: null, minBytes: 1 }),
      Object.freeze({ name: 'preprocessor_config.json', required: true, sha256: null, minBytes: 1 }),
      Object.freeze({ name: 'tokenizer.json', required: true, sha256: null, minBytes: 1 }),
      Object.freeze({ name: 'vocabulary.json', required: true, sha256: null, minBytes: 1 }),
    ]),
  }),
  Object.freeze({
    id: 'anime-whisper-ct2-int8',
    name: 'Anime Whisper (INT8)',
    description: '低显存量化版 Anime Whisper，保留轻声吐息识别能力，推荐 6GB 至 8GB 显存。',
    backend: 'faster-whisper',
    repo: 'quantumcookie/anime-whisper-ct2-int8',
    sourceModel: 'litagin/anime-whisper',
    license: 'MIT',
    revision: 'main',
    computeType: 'int8',
    fallbackComputeType: 'int8',
    language: 'ja',
    forbidInitialPrompt: true,
    requiresPreprocessorConfig: true,
    recommendedVramMb: 6144,
    minVramMb: 4096,
    approxSizeMb: 780,
    recommended: false,
    defaultTag: '8GB 显存推荐',
    files: Object.freeze([
      Object.freeze({ name: 'model.bin', required: true, sha256: null, minBytes: 1 }),
      Object.freeze({ name: 'config.json', required: true, sha256: null, minBytes: 1 }),
      Object.freeze({
        name: 'preprocessor_config.json',
        required: true,
        sha256: null,
        minBytes: 1,
        fallbackRepo: 'quantumcookie/anime-whisper-ct2-fp16',
      }),
      Object.freeze({ name: 'tokenizer.json', required: true, sha256: null, minBytes: 1 }),
      Object.freeze({ name: 'vocabulary.json', required: true, sha256: null, minBytes: 1 }),
    ]),
  }),
  Object.freeze({
    id: 'kotoba-whisper-v2-faster',
    name: 'Kotoba Whisper v2.0',
    description: '轻量高速日语蒸馏模型，适合吐字清晰的对白与低延迟场景。',
    backend: 'faster-whisper',
    repo: 'kotoba-tech/kotoba-whisper-v2.0-faster',
    sourceModel: 'kotoba-tech/kotoba-whisper-v2.0',
    license: 'Apache-2.0',
    revision: 'main',
    computeType: 'float16',
    fallbackComputeType: 'int8',
    language: 'ja',
    forbidInitialPrompt: false,
    requiresPreprocessorConfig: true,
    recommendedVramMb: 4096,
    minVramMb: 3072,
    approxSizeMb: 1550,
    recommended: false,
    defaultTag: '清晰日语备选',
    files: Object.freeze([
      Object.freeze({ name: 'model.bin', required: true, sha256: null, minBytes: 1 }),
      Object.freeze({ name: 'config.json', required: true, sha256: null, minBytes: 1 }),
      Object.freeze({ name: 'preprocessor_config.json', required: true, sha256: null, minBytes: 1 }),
      Object.freeze({ name: 'tokenizer.json', required: true, sha256: null, minBytes: 1 }),
      Object.freeze({ name: 'vocabulary.json', required: true, sha256: null, minBytes: 1 }),
    ]),
  }),
  Object.freeze({
    id: 'whisper-large-v2',
    name: 'Whisper Large v2',
    description: '通用大模型兜底方案，适合强背景噪声或多语种混合音声。',
    backend: 'faster-whisper',
    repo: 'Systran/faster-whisper-large-v2',
    sourceModel: 'openai/whisper-large-v2',
    license: 'MIT',
    revision: 'main',
    computeType: 'float16',
    fallbackComputeType: 'int8',
    language: null,
    forbidInitialPrompt: false,
    requiresPreprocessorConfig: false,
    recommendedVramMb: 10240,
    minVramMb: 6144,
    approxSizeMb: 3164,
    recommended: false,
    defaultTag: '强噪声/多语种',
    files: Object.freeze([
      Object.freeze({ name: 'model.bin', required: true, sha256: null, minBytes: 1 }),
      Object.freeze({ name: 'config.json', required: true, sha256: null, minBytes: 1 }),
      Object.freeze({ name: 'tokenizer.json', required: true, sha256: null, minBytes: 1 }),
      Object.freeze({ name: 'vocabulary.txt', required: true, sha256: null, minBytes: 1 }),
    ]),
  }),
]);

const LIVE_ASR_MODELS_BY_ID = Object.freeze(
  Object.fromEntries(LIVE_ASR_MODELS.map(model => [model.id, model]))
);

// 选项 A：外置便携式推理运行时清单（支持官方下载、镜像回退与本地目录导入）。
const LIVE_ASR_RUNTIME_MANIFEST = Object.freeze({
  id: 'onkyou-live-asr-runtime',
  name: '音境便携语音识别运行时 (Windows x64 CUDA 12)',
  version: '1.0.0',
  platform: 'win32',
  arch: 'x64',
  backend: 'faster-whisper',
  archiveName: 'OnKyou-asr-runtime-win-x64-cu12.zip',
  sizeBytes: 1429671139,
  approxSizeMb: 1364,
  sha256: '7b7fa00ae06c3b1e0d682177fb3bc28d012289be94df85bb7c2d676f4c5733d7',
  urls: Object.freeze([
    'https://github.com/met-tk/OnKyou/releases/download/asr-runtime-v1/OnKyou-asr-runtime-win-x64-cu12.zip',
  ]),
  mirrors: Object.freeze([
    'https://hk.gh-proxy.org',
    'https://ghproxy.icu',
    'https://fastfile.asfd.cn',
  ]),
  requiredManifestFile: 'manifest.json',
  entryCandidates: Object.freeze([
    'python.exe',
    path.join('python', 'python.exe'),
    'onkyou-asr-runtime.exe',
  ]),
});

const DEFAULT_LIVE_ASR_SETTINGS = Object.freeze({
  enabled: true,
  autoStartNoSubtitle: true,
  allowLanClients: true,
  modelId: 'anime-whisper-ct2-fp16',
  modelSource: 'huggingface',
  device: 'auto',
  channelMode: 'dual-merge',
  preloadMode: 'full-track',
  vadThreshold: 0.28,
  vadSpeechPadMs: 600,
  vadMinSilenceMs: 800,
  noSpeechThreshold: 0.80,
  idleUnloadMinutes: 10,
  customStorageDir: '',
});

function getLiveAsrModel(modelId) {
  if (typeof modelId !== 'string') return null;
  return LIVE_ASR_MODELS_BY_ID[modelId] || null;
}

function clampFloat(value, min, max, decimals, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.min(max, Math.max(min, num));
  const factor = 10 ** decimals;
  return Math.round(clamped * factor) / factor;
}

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function sanitizeCustomStorageDir(value, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length > 512 || /[\x00-\x1f\x7f]/.test(trimmed)) return fallback;
  if (!path.isAbsolute(trimmed)) return fallback;
  return path.resolve(trimmed);
}

function sanitizeLiveAsrSettings(raw, fallback = DEFAULT_LIVE_ASR_SETTINGS) {
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_LIVE_ASR_SETTINGS;
  const safeBase = {
    enabled: typeof base.enabled === 'boolean' ? base.enabled : DEFAULT_LIVE_ASR_SETTINGS.enabled,
    autoStartNoSubtitle: typeof base.autoStartNoSubtitle === 'boolean' ? base.autoStartNoSubtitle : DEFAULT_LIVE_ASR_SETTINGS.autoStartNoSubtitle,
    allowLanClients: typeof base.allowLanClients === 'boolean' ? base.allowLanClients : DEFAULT_LIVE_ASR_SETTINGS.allowLanClients,
    modelId: getLiveAsrModel(base.modelId) ? base.modelId : DEFAULT_LIVE_ASR_SETTINGS.modelId,
    modelSource: ALLOWED_MODEL_SOURCES.has(base.modelSource) ? base.modelSource : DEFAULT_LIVE_ASR_SETTINGS.modelSource,
    device: ALLOWED_DEVICES.has(base.device) ? base.device : DEFAULT_LIVE_ASR_SETTINGS.device,
    channelMode: ALLOWED_CHANNEL_MODES.has(base.channelMode) ? base.channelMode : DEFAULT_LIVE_ASR_SETTINGS.channelMode,
    preloadMode: ALLOWED_PRELOAD_MODES.has(base.preloadMode) ? base.preloadMode : DEFAULT_LIVE_ASR_SETTINGS.preloadMode,
    vadThreshold: clampFloat(base.vadThreshold, 0.1, 0.8, 2, DEFAULT_LIVE_ASR_SETTINGS.vadThreshold),
    vadSpeechPadMs: clampInt(base.vadSpeechPadMs, 100, 1500, DEFAULT_LIVE_ASR_SETTINGS.vadSpeechPadMs),
    vadMinSilenceMs: clampInt(base.vadMinSilenceMs, 200, 3000, DEFAULT_LIVE_ASR_SETTINGS.vadMinSilenceMs),
    noSpeechThreshold: clampFloat(base.noSpeechThreshold, 0.3, 0.98, 2, DEFAULT_LIVE_ASR_SETTINGS.noSpeechThreshold),
    idleUnloadMinutes: clampInt(base.idleUnloadMinutes, 0, 120, DEFAULT_LIVE_ASR_SETTINGS.idleUnloadMinutes),
    customStorageDir: sanitizeCustomStorageDir(base.customStorageDir, DEFAULT_LIVE_ASR_SETTINGS.customStorageDir),
  };

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return safeBase;
  }

  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : safeBase.enabled,
    autoStartNoSubtitle: typeof raw.autoStartNoSubtitle === 'boolean' ? raw.autoStartNoSubtitle : safeBase.autoStartNoSubtitle,
    allowLanClients: typeof raw.allowLanClients === 'boolean' ? raw.allowLanClients : safeBase.allowLanClients,
    modelId: getLiveAsrModel(raw.modelId) ? raw.modelId : safeBase.modelId,
    modelSource: ALLOWED_MODEL_SOURCES.has(raw.modelSource) ? raw.modelSource : safeBase.modelSource,
    device: ALLOWED_DEVICES.has(raw.device) ? raw.device : safeBase.device,
    channelMode: ALLOWED_CHANNEL_MODES.has(raw.channelMode) ? raw.channelMode : safeBase.channelMode,
    preloadMode: ALLOWED_PRELOAD_MODES.has(raw.preloadMode) ? raw.preloadMode : safeBase.preloadMode,
    vadThreshold: raw.vadThreshold !== undefined ? clampFloat(raw.vadThreshold, 0.1, 0.8, 2, safeBase.vadThreshold) : safeBase.vadThreshold,
    vadSpeechPadMs: raw.vadSpeechPadMs !== undefined ? clampInt(raw.vadSpeechPadMs, 100, 1500, safeBase.vadSpeechPadMs) : safeBase.vadSpeechPadMs,
    vadMinSilenceMs: raw.vadMinSilenceMs !== undefined ? clampInt(raw.vadMinSilenceMs, 200, 3000, safeBase.vadMinSilenceMs) : safeBase.vadMinSilenceMs,
    noSpeechThreshold: raw.noSpeechThreshold !== undefined ? clampFloat(raw.noSpeechThreshold, 0.3, 0.98, 2, safeBase.noSpeechThreshold) : safeBase.noSpeechThreshold,
    idleUnloadMinutes: raw.idleUnloadMinutes !== undefined ? clampInt(raw.idleUnloadMinutes, 0, 120, safeBase.idleUnloadMinutes) : safeBase.idleUnloadMinutes,
    customStorageDir: raw.customStorageDir !== undefined ? sanitizeCustomStorageDir(raw.customStorageDir, safeBase.customStorageDir) : safeBase.customStorageDir,
  };
}

function validateRuntimeManifest(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, error: '运行时清单 manifest.json 格式无效。', manifest: null };
  }
  const version = typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim().slice(0, 64) : null;
  if (!version) {
    return { valid: false, error: '运行时清单缺少有效的 version 字段。', manifest: null };
  }
  const backend = typeof raw.backend === 'string' && LIVE_ASR_BACKENDS[raw.backend]
    ? raw.backend
    : 'faster-whisper';
  let entry = null;
  if (typeof raw.entry === 'string' && raw.entry.trim()) {
    const normalized = raw.entry.trim().replace(/\\/g, '/');
    if (normalized.startsWith('/') || normalized.includes('..') || /[\x00-\x1f\x7f:]/.test(normalized)) {
      return { valid: false, error: '运行时清单中的 entry 路径不安全。', manifest: null };
    }
    entry = normalized;
  }
  const variant = typeof raw.variant === 'string' && raw.variant.trim()
    ? raw.variant.trim().slice(0, 32)
    : (raw.cuda ? 'cuda12' : 'cpu');
  const cuda = typeof raw.cuda === 'boolean'
    ? raw.cuda
    : /^cuda/i.test(variant);
  return {
    valid: true,
    error: '',
    manifest: {
      schemaVersion: Number.isSafeInteger(raw.schemaVersion) ? raw.schemaVersion : 1,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 64) : LIVE_ASR_RUNTIME_MANIFEST.id,
      version,
      variant,
      backend,
      cuda,
      entry,
      pythonVersion: typeof raw.pythonVersion === 'string' ? raw.pythonVersion.trim().slice(0, 32) : '',
      builtAt: typeof raw.builtAt === 'string' ? raw.builtAt.trim().slice(0, 64) : '',
    },
  };
}

function buildRuntimeDownloadUrls(overrides = {}) {
  const result = [];
  const seen = new Set();
  const pushUrl = candidate => {
    if (typeof candidate !== 'string') return;
    const trimmed = candidate.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    result.push(trimmed);
  };

  if (Array.isArray(overrides.urls) && overrides.urls.length) {
    for (const url of overrides.urls) pushUrl(url);
  }
  if (typeof process.env.ONKYOU_ASR_RUNTIME_URL === 'string' && process.env.ONKYOU_ASR_RUNTIME_URL.trim()) {
    pushUrl(process.env.ONKYOU_ASR_RUNTIME_URL);
  }
  for (const primary of LIVE_ASR_RUNTIME_MANIFEST.urls) {
    pushUrl(primary);
    for (const mirror of LIVE_ASR_RUNTIME_MANIFEST.mirrors) {
      pushUrl(`${mirror.replace(/\/+$/, '')}/${primary}`);
    }
  }
  return result;
}

function buildModelFileUrls(modelOrId, source = 'huggingface') {
  const model = typeof modelOrId === 'string' ? getLiveAsrModel(modelOrId) : modelOrId;
  if (!model || typeof model !== 'object') {
    throw new Error('未知的实时字幕模型标识。');
  }
  if (!SAFE_REPO_RE.test(model.repo || '')) {
    throw new Error('模型仓库标识格式无效。');
  }
  const revision = model.revision || 'main';
  if (!SAFE_REVISION_RE.test(revision)) {
    throw new Error('模型分支标识格式无效。');
  }

  const primarySource = ALLOWED_MODEL_SOURCES.has(source) ? source : 'huggingface';
  const fallbackSource = primarySource === 'huggingface' ? 'hf-mirror' : 'huggingface';
  const primaryBase = MODEL_SOURCE_HOSTS[primarySource];
  const fallbackBase = MODEL_SOURCE_HOSTS[fallbackSource];

  return (Array.isArray(model.files) ? model.files : []).map(file => {
    if (!file || !SAFE_FILE_NAME_RE.test(file.name || '')) {
      throw new Error(`模型清单包含非法文件名：${String(file?.name || '')}`);
    }
    const encodedName = encodeURIComponent(file.name);
    const suffix = `/${model.repo}/resolve/${revision}/${encodedName}`;
    const sha256 = typeof file.sha256 === 'string' && SHA256_HEX_RE.test(file.sha256)
      ? file.sha256.toLowerCase()
      : null;
    const urls = [`${primaryBase}${suffix}`, `${fallbackBase}${suffix}`];
    if (typeof file.fallbackRepo === 'string' && SAFE_REPO_RE.test(file.fallbackRepo)) {
      const fbSuffix = `/${file.fallbackRepo}/resolve/${revision}/${encodedName}`;
      urls.push(`${primaryBase}${fbSuffix}`, `${fallbackBase}${fbSuffix}`);
    }
    return {
      name: file.name,
      required: file.required !== false,
      sha256,
      minBytes: Number.isSafeInteger(file.minBytes) && file.minBytes > 0 ? file.minBytes : 1,
      url: urls[0],
      fallbackUrl: urls[1],
      urls,
    };
  });
}

module.exports = {
  LIVE_ASR_PRESET_VERSION,
  LIVE_ASR_SUBTITLE_PATH,
  MODEL_SOURCE_HOSTS,
  ALLOWED_MODEL_SOURCES,
  ALLOWED_DEVICES,
  ALLOWED_CHANNEL_MODES,
  ALLOWED_PRELOAD_MODES,
  LIVE_ASR_BACKENDS,
  CUE_EXTENSION_FIELDS,
  LIVE_ASR_MODELS,
  LIVE_ASR_MODELS_BY_ID,
  LIVE_ASR_RUNTIME_MANIFEST,
  DEFAULT_LIVE_ASR_SETTINGS,
  getLiveAsrModel,
  sanitizeLiveAsrSettings,
  validateRuntimeManifest,
  buildRuntimeDownloadUrls,
  buildModelFileUrls,
};
