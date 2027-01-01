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
const ALLOWED_SUBTITLE_DISPLAY_MODES = new Set(['bilingual', 'translated', 'original']);
const ALLOWED_TRANSLATE_PROVIDERS = new Set(['local', 'openai-compat']);
const SAFE_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SAFE_REVISION_RE = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;
const SAFE_FILE_NAME_RE = /^[A-Za-z0-9_.-]+$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

// 推理与翻译后端契约：内置 faster-whisper + llama.cpp，预留 whisper.cpp (Vulkan / GGML) 扩展位。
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
  'llama.cpp': Object.freeze({
    id: 'llama.cpp',
    name: 'llama.cpp (GGUF 本地翻译)',
    supported: true,
    planned: false,
    protocolVersion: 1,
    sidecarScript: null,
    modelFormat: 'gguf',
    computeTypes: Object.freeze(['q4_k_m', 'q6_k']),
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

// 字幕条目扩展字段说明（两段式翻译回填 translatedText）。
const CUE_EXTENSION_FIELDS = Object.freeze({
  translatedText: {
    type: 'string | null',
    description: '异步两段式翻译回填的简体中文译文，按 cue.id 原地更新并推进 seq。',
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

// 本地两段式翻译 GGUF 模型清单（支持 Hugging Face 与 hf-mirror 切换，文件名与 SHA-256 均经实盘核实）。
const LIVE_ASR_TRANSLATE_MODELS = Object.freeze([
  Object.freeze({
    id: 'sakura-7b-qwen2.5-q4km',
    name: 'Sakura 7B v1.0 (IQ4_XS)',
    description: '专为轻小说、Galgame 与同人音声微调的日译中旗舰模型，语气细腻自然，推荐 12GB 及以上显存共存。',
    backend: 'llama.cpp',
    promptStyle: 'sakura',
    repo: 'SakuraLLM/Sakura-7B-Qwen2.5-v1.0-GGUF',
    sourceModel: 'SakuraLLM/Sakura-7B-Qwen2.5-v1.0-GGUF',
    license: 'Apache-2.0',
    revision: 'main',
    fileName: 'sakura-7b-qwen2.5-v1.0-iq4xs.gguf',
    sizeBytes: 4250298208,
    recommendedVramMb: 5500,
    minVramMb: 4600,
    approxSizeMb: 4053,
    recommended: true,
    defaultTag: '12GB 显存首选',
    files: Object.freeze([
      Object.freeze({
        name: 'sakura-7b-qwen2.5-v1.0-iq4xs.gguf',
        required: true,
        sha256: '30e82ca13bc1e321f4f7b77459d533d483d46200522dc5c31eef9d2f2a6335d6',
        minBytes: 1,
      }),
    ]),
  }),
  Object.freeze({
    id: 'sakura-1.5b-qwen2.5-q6k',
    name: 'Sakura 1.5B v1.0 (Q5_K_S)',
    description: '轻量高速日译中轻小说模型（IMX 量化），低显存占用且响应敏捷，推荐 8GB 显存与语音模型同驻运行。',
    backend: 'llama.cpp',
    promptStyle: 'sakura',
    repo: 'shing3232/Sakura-1.5B-Qwen2.5-v1.0-GGUF-IMX',
    sourceModel: 'SakuraLLM/Sakura-1.5B-Qwen2.5-v1.0-GGUF',
    license: 'Apache-2.0',
    revision: 'main',
    fileName: 'sakura-1.5b-qwen2.5-v1.0-Q5KS.gguf',
    sizeBytes: 1259173504,
    recommendedVramMb: 1800,
    minVramMb: 1400,
    approxSizeMb: 1201,
    recommended: false,
    defaultTag: '8GB 显存推荐',
    files: Object.freeze([
      Object.freeze({
        name: 'sakura-1.5b-qwen2.5-v1.0-Q5KS.gguf',
        required: true,
        sha256: '6722487146c594984e4d222cae0b926c9715ffff712afb5f348b603417c01680',
        minBytes: 1,
      }),
    ]),
  }),
  Object.freeze({
    id: 'hy-mt-1.5-1.8b-q4km',
    name: 'HY-MT 1.5 1.8B (Q4_K_M)',
    description: '腾讯混元轻量多语种翻译模型，适合低显存/CPU 兼容环境与多语种音声译中。',
    backend: 'llama.cpp',
    promptStyle: 'hy-mt',
    repo: 'tencent/HY-MT1.5-1.8B-GGUF',
    sourceModel: 'tencent/HY-MT1.5-1.8B-GGUF',
    license: 'Tencent-Hunyuan',
    revision: 'main',
    fileName: 'HY-MT1.5-1.8B-Q4_K_M.gguf',
    sizeBytes: 1133080512,
    recommendedVramMb: 1600,
    minVramMb: 1200,
    approxSizeMb: 1081,
    recommended: false,
    defaultTag: '轻量/多语种',
    files: Object.freeze([
      Object.freeze({
        name: 'HY-MT1.5-1.8B-Q4_K_M.gguf',
        required: true,
        sha256: '4383ac0c3c8e476de98ff979c2a3f069f8c4fb385e7860cf2d28da896cc477c7',
        minBytes: 1,
      }),
    ]),
  }),
]);

const LIVE_ASR_TRANSLATE_MODELS_BY_ID = Object.freeze(
  Object.fromEntries(LIVE_ASR_TRANSLATE_MODELS.map(model => [model.id, model]))
);

// 选项 A：外置便携式语音识别运行时清单（支持官方下载、镜像回退与本地目录导入）。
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

// 外置便携式本地翻译运行时清单（llama.cpp Windows x64 CUDA 12）。
const LIVE_ASR_TRANSLATE_RUNTIME_MANIFEST = Object.freeze({
  id: 'onkyou-live-translate-runtime',
  name: '音境便携本地翻译运行时 (llama.cpp Windows x64 CUDA 12)',
  version: '1.0.0',
  platform: 'win32',
  arch: 'x64',
  backend: 'llama.cpp',
  archiveName: 'OnKyou-translate-runtime-win-x64-cu12.zip',
  sizeBytes: 792501815,
  approxSizeMb: 756,
  sha256: '5606966f2ecdff94763d851b3e032cff0b2deb3fe1aa6e59c981c9d01728f34c',
  urls: Object.freeze([
    'https://github.com/met-tk/OnKyou/releases/download/asr-translate-runtime-v1/OnKyou-translate-runtime-win-x64-cu12.zip',
  ]),
  mirrors: Object.freeze([
    'https://hk.gh-proxy.org',
    'https://ghproxy.icu',
    'https://fastfile.asfd.cn',
  ]),
  requiredManifestFile: 'manifest.json',
  entryCandidates: Object.freeze([
    'llama-server.exe',
  ]),
});

const DEFAULT_LIVE_ASR_SETTINGS = Object.freeze({
  enabled: true,
  autoStartNoSubtitle: true,
  saveBesideAudio: true,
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
  subtitleDisplayMode: 'bilingual',
  translateEnabled: false,
  translateProvider: 'local',
  translateModelId: 'sakura-7b-qwen2.5-q4km',
  translateApiBaseUrl: '',
  translateApiKey: '',
  translateApiModel: '',
});

function getLiveAsrModel(modelId) {
  if (typeof modelId !== 'string') return null;
  return LIVE_ASR_MODELS_BY_ID[modelId] || null;
}

function getLiveAsrTranslateModel(modelId) {
  if (typeof modelId !== 'string') return null;
  return LIVE_ASR_TRANSLATE_MODELS_BY_ID[modelId] || null;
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

function sanitizeApiBaseUrl(value, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length > 512 || /[\x00-\x1f\x7f]/.test(trimmed)) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      return fallback;
    }
    return parsed.href.replace(/\/+$/, '');
  } catch {
    return fallback;
  }
}

function sanitizeSecretOrToken(value, maxLen, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length > maxLen || /[\x00-\x1f\x7f]/.test(trimmed)) return fallback;
  return trimmed;
}

function sanitizeLiveAsrSettings(raw, fallback = DEFAULT_LIVE_ASR_SETTINGS) {
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_LIVE_ASR_SETTINGS;
  const safeBase = {
    enabled: typeof base.enabled === 'boolean' ? base.enabled : DEFAULT_LIVE_ASR_SETTINGS.enabled,
    autoStartNoSubtitle: typeof base.autoStartNoSubtitle === 'boolean' ? base.autoStartNoSubtitle : DEFAULT_LIVE_ASR_SETTINGS.autoStartNoSubtitle,
    saveBesideAudio: typeof base.saveBesideAudio === 'boolean' ? base.saveBesideAudio : DEFAULT_LIVE_ASR_SETTINGS.saveBesideAudio,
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
    subtitleDisplayMode: ALLOWED_SUBTITLE_DISPLAY_MODES.has(base.subtitleDisplayMode) ? base.subtitleDisplayMode : DEFAULT_LIVE_ASR_SETTINGS.subtitleDisplayMode,
    translateEnabled: typeof base.translateEnabled === 'boolean' ? base.translateEnabled : DEFAULT_LIVE_ASR_SETTINGS.translateEnabled,
    translateProvider: ALLOWED_TRANSLATE_PROVIDERS.has(base.translateProvider) ? base.translateProvider : DEFAULT_LIVE_ASR_SETTINGS.translateProvider,
    translateModelId: getLiveAsrTranslateModel(base.translateModelId) ? base.translateModelId : DEFAULT_LIVE_ASR_SETTINGS.translateModelId,
    translateApiBaseUrl: sanitizeApiBaseUrl(base.translateApiBaseUrl, DEFAULT_LIVE_ASR_SETTINGS.translateApiBaseUrl),
    translateApiKey: sanitizeSecretOrToken(base.translateApiKey, 512, DEFAULT_LIVE_ASR_SETTINGS.translateApiKey),
    translateApiModel: sanitizeSecretOrToken(base.translateApiModel, 128, DEFAULT_LIVE_ASR_SETTINGS.translateApiModel),
  };

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return safeBase;
  }

  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : safeBase.enabled,
    autoStartNoSubtitle: typeof raw.autoStartNoSubtitle === 'boolean' ? raw.autoStartNoSubtitle : safeBase.autoStartNoSubtitle,
    saveBesideAudio: typeof raw.saveBesideAudio === 'boolean' ? raw.saveBesideAudio : safeBase.saveBesideAudio,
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
    subtitleDisplayMode: ALLOWED_SUBTITLE_DISPLAY_MODES.has(raw.subtitleDisplayMode) ? raw.subtitleDisplayMode : safeBase.subtitleDisplayMode,
    translateEnabled: typeof raw.translateEnabled === 'boolean' ? raw.translateEnabled : safeBase.translateEnabled,
    translateProvider: ALLOWED_TRANSLATE_PROVIDERS.has(raw.translateProvider) ? raw.translateProvider : safeBase.translateProvider,
    translateModelId: getLiveAsrTranslateModel(raw.translateModelId) ? raw.translateModelId : safeBase.translateModelId,
    translateApiBaseUrl: raw.translateApiBaseUrl !== undefined ? sanitizeApiBaseUrl(raw.translateApiBaseUrl, safeBase.translateApiBaseUrl) : safeBase.translateApiBaseUrl,
    translateApiKey: raw.translateApiKey !== undefined ? sanitizeSecretOrToken(raw.translateApiKey, 512, safeBase.translateApiKey) : safeBase.translateApiKey,
    translateApiModel: raw.translateApiModel !== undefined ? sanitizeSecretOrToken(raw.translateApiModel, 128, safeBase.translateApiModel) : safeBase.translateApiModel,
  };
}

function computeHardwareRecommendation({
  hasNvidia = false,
  gpuName = '',
  vramMb = 0,
  driverVersion = '',
  cudaSupported = false,
  totalRamMb = 0,
  cpuCores = 0,
} = {}) {
  const safeVram = Number.isFinite(vramMb) && vramMb > 0 ? Math.round(vramMb) : 0;
  const safeRam = Number.isFinite(totalRamMb) && totalRamMb > 0 ? Math.round(totalRamMb) : 0;
  const safeCores = Number.isFinite(cpuCores) && cpuCores > 0 ? Math.round(cpuCores) : 0;

  if (hasNvidia && cudaSupported && safeVram >= 11500) {
    return {
      tier: 'high-vram',
      tierLabel: '高显存共存档',
      summary: `${gpuName || 'NVIDIA 显卡'} 显存充裕，推荐 Anime Whisper FP16 与 Sakura 7B 本地双语同驻运行，兼顾高识别精度与轻小说级译文质感。`,
      estimatedVramMb: 7800,
      coexistenceMode: 'coexist',
      recommendedPatch: {
        modelId: 'anime-whisper-ct2-fp16',
        device: 'cuda',
        channelMode: 'dual-merge',
        preloadMode: 'full-track',
        translateModelId: 'sakura-7b-qwen2.5-q4km',
        translateProvider: 'local',
      },
    };
  }

  if (hasNvidia && cudaSupported && safeVram >= 7500) {
    return {
      tier: 'mid-vram',
      tierLabel: '均衡 8GB 共存档',
      summary: `${gpuName || '8GB 级显卡'} 推荐 Anime Whisper INT8 与 Sakura 1.5B 同驻运行，完整保留双声道识别并稳定输出流畅双语字幕。`,
      estimatedVramMb: 4200,
      coexistenceMode: 'coexist',
      recommendedPatch: {
        modelId: 'anime-whisper-ct2-int8',
        device: 'cuda',
        channelMode: 'dual-merge',
        preloadMode: 'full-track',
        translateModelId: 'sakura-1.5b-qwen2.5-q6k',
        translateProvider: 'local',
      },
    };
  }

  if (hasNvidia && cudaSupported && safeVram >= 3800) {
    const canCoexist = safeVram >= 5500;
    return {
      tier: 'low-vram',
      tierLabel: '轻量 6GB 档',
      summary: canCoexist
        ? `${gpuName || '中等显存显卡'} 推荐 Anime Whisper INT8 配合 HY-MT 1.8B 轻量翻译，并采用 90 秒领先预读以控制显存占用。`
        : `${gpuName || '4GB 级显存显卡'} 显存较紧张，推荐轻量 Kotoba Whisper 保障流畅识别；如需翻译建议搭配 HY-MT 1.8B 或外接 API。`,
      estimatedVramMb: canCoexist ? 3400 : 1800,
      coexistenceMode: canCoexist ? 'coexist' : 'asr-only',
      recommendedPatch: {
        modelId: canCoexist ? 'anime-whisper-ct2-int8' : 'kotoba-whisper-v2-faster',
        device: 'cuda',
        channelMode: 'dual-merge',
        preloadMode: 'lookahead',
        translateModelId: 'hy-mt-1.5-1.8b-q4km',
        translateProvider: 'local',
      },
    };
  }

  const hostHint = safeRam > 0 && safeCores > 0
    ? `当前设备为 ${safeCores} 核 CPU / ${Math.round(safeRam / 1024)} GB 内存`
    : '未检测到满足 CUDA 条件的 NVIDIA 显卡';
  const driverHint = hasNvidia && !driverVersion ? '（未读取到驱动版本）' : '';
  return {
    tier: 'cpu',
    tierLabel: 'CPU 兼容档',
    summary: `${hostHint}${driverHint}，推荐 Kotoba Whisper 单声道 + 90 秒领先预读降低延迟；翻译可选轻量 HY-MT 1.8B 或外接 OpenAI 兼容 API。`,
    estimatedVramMb: 0,
    coexistenceMode: 'cpu',
    recommendedPatch: {
      modelId: 'kotoba-whisper-v2-faster',
      device: 'cpu',
      channelMode: 'mono',
      preloadMode: 'lookahead',
      translateModelId: 'hy-mt-1.5-1.8b-q4km',
      translateProvider: 'local',
    },
  };
}

function validateRuntimeManifest(raw, defaultBackend = 'faster-whisper') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, error: '运行时清单 manifest.json 格式无效。', manifest: null };
  }
  const version = typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim().slice(0, 64) : null;
  if (!version) {
    return { valid: false, error: '运行时清单缺少有效的 version 字段。', manifest: null };
  }
  const backend = typeof raw.backend === 'string' && LIVE_ASR_BACKENDS[raw.backend]
    ? raw.backend
    : defaultBackend;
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

function buildManifestDownloadUrls(manifest, envOverrideKey, overrides = {}) {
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
  if (envOverrideKey && typeof process.env[envOverrideKey] === 'string' && process.env[envOverrideKey].trim()) {
    pushUrl(process.env[envOverrideKey]);
  }
  for (const primary of manifest.urls) {
    pushUrl(primary);
    for (const mirror of manifest.mirrors || []) {
      pushUrl(`${mirror.replace(/\/+$/, '')}/${primary}`);
    }
  }
  return result;
}

function buildRuntimeDownloadUrls(overrides = {}) {
  return buildManifestDownloadUrls(LIVE_ASR_RUNTIME_MANIFEST, 'ONKYOU_ASR_RUNTIME_URL', overrides);
}

function buildTranslateRuntimeDownloadUrls(overrides = {}) {
  return buildManifestDownloadUrls(LIVE_ASR_TRANSLATE_RUNTIME_MANIFEST, 'ONKYOU_TRANSLATE_RUNTIME_URL', overrides);
}

function buildModelFileUrlsFromSpec(model, source = 'huggingface') {
  if (!model || typeof model !== 'object') {
    throw new Error('未知的模型标识。');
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

function buildModelFileUrls(modelOrId, source = 'huggingface') {
  const model = typeof modelOrId === 'string' ? getLiveAsrModel(modelOrId) : modelOrId;
  if (!model) {
    throw new Error('未知的实时字幕模型标识。');
  }
  return buildModelFileUrlsFromSpec(model, source);
}

function buildTranslateModelFileUrls(modelOrId, source = 'huggingface') {
  const model = typeof modelOrId === 'string' ? getLiveAsrTranslateModel(modelOrId) : modelOrId;
  if (!model) {
    throw new Error('未知的实时字幕翻译模型标识。');
  }
  return buildModelFileUrlsFromSpec(model, source);
}

module.exports = {
  LIVE_ASR_PRESET_VERSION,
  LIVE_ASR_SUBTITLE_PATH,
  MODEL_SOURCE_HOSTS,
  ALLOWED_MODEL_SOURCES,
  ALLOWED_DEVICES,
  ALLOWED_CHANNEL_MODES,
  ALLOWED_PRELOAD_MODES,
  ALLOWED_SUBTITLE_DISPLAY_MODES,
  ALLOWED_TRANSLATE_PROVIDERS,
  LIVE_ASR_BACKENDS,
  CUE_EXTENSION_FIELDS,
  LIVE_ASR_MODELS,
  LIVE_ASR_MODELS_BY_ID,
  LIVE_ASR_TRANSLATE_MODELS,
  LIVE_ASR_TRANSLATE_MODELS_BY_ID,
  LIVE_ASR_RUNTIME_MANIFEST,
  LIVE_ASR_TRANSLATE_RUNTIME_MANIFEST,
  DEFAULT_LIVE_ASR_SETTINGS,
  getLiveAsrModel,
  getLiveAsrTranslateModel,
  sanitizeLiveAsrSettings,
  computeHardwareRecommendation,
  validateRuntimeManifest,
  buildRuntimeDownloadUrls,
  buildTranslateRuntimeDownloadUrls,
  buildModelFileUrls,
  buildTranslateModelFileUrls,
};
