import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Cpu,
  Download,
  Eye,
  EyeOff,
  FolderInput,
  FolderOpen,
  HardDrive,
  Languages,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import type {
  LibraryAPI,
  LiveAsrChannelMode,
  LiveAsrDevice,
  LiveAsrHardwareInfo,
  LiveAsrModelSource,
  LiveAsrModelState,
  LiveAsrOpenFolderTarget,
  LiveAsrPreloadMode,
  LiveAsrRecommendation,
  LiveAsrSettings,
  LiveAsrStatus,
  LiveAsrTranslateModelState,
  LiveAsrTranslateProvider,
  LiveSubtitleDisplayMode,
} from './types';
import { defaultLiveAsr, formatIpcError } from './defaults';
import SelectMenu from './SelectMenu';

const MODEL_SOURCE_OPTIONS: { value: LiveAsrModelSource; label: string }[] = [
  { value: 'huggingface', label: 'Hugging Face 官方' },
  { value: 'hf-mirror', label: 'hf-mirror 镜像' },
];

const DEVICE_OPTIONS: { value: LiveAsrDevice; label: string }[] = [
  { value: 'auto', label: '自动优先 CUDA 显卡' },
  { value: 'cuda', label: '仅 NVIDIA CUDA' },
  { value: 'cpu', label: '仅 CPU（速度较慢）' },
];

const CHANNEL_MODE_OPTIONS: { value: LiveAsrChannelMode; label: string }[] = [
  { value: 'dual-merge', label: '双声道分别识别并合并（ASMR 推荐）' },
  { value: 'mono', label: '混合单声道' },
  { value: 'left', label: '仅左声道' },
  { value: 'right', label: '仅右声道' },
];

const PRELOAD_MODE_OPTIONS: { value: LiveAsrPreloadMode; label: string }[] = [
  { value: 'full-track', label: '整轨补全 + 拖动 P0 抢占（推荐）' },
  { value: 'lookahead', label: '仅领先当前播放 90 秒' },
];

const DISPLAY_MODE_OPTIONS: { value: LiveSubtitleDisplayMode; label: string }[] = [
  { value: 'bilingual', label: '双语对照（译文 + 原文）' },
  { value: 'translated', label: '仅显示译文（未译时回退原文）' },
  { value: 'original', label: '仅显示原文' },
];

const TRANSLATE_PROVIDER_OPTIONS: { value: LiveAsrTranslateProvider; label: string }[] = [
  { value: 'local', label: '本地 GGUF 模型（llama.cpp 离线推理）' },
  { value: 'openai-compat', label: '自定义 OpenAI 兼容 API' },
];

const IDLE_UNLOAD_OPTIONS = [
  { value: '0', label: '仅整轨完成时释放' },
  { value: '3', label: '空闲 3 分钟' },
  { value: '5', label: '空闲 5 分钟' },
  { value: '10', label: '空闲 10 分钟（推荐）' },
  { value: '15', label: '空闲 15 分钟' },
  { value: '30', label: '空闲 30 分钟' },
  { value: '60', label: '空闲 60 分钟' },
];

const FALLBACK_MODELS: LiveAsrModelState[] = [
  {
    id: 'anime-whisper-ct2-fp16',
    name: 'Anime Whisper FP16',
    description: '同人音声与轻声耳语主推精度，CTranslate2 FP16',
    recommendedVramGb: 10,
    sizeLabel: '约 1.51 GB',
    isDefault: true,
    installed: false,
  },
  {
    id: 'anime-whisper-ct2-int8',
    name: 'Anime Whisper INT8',
    description: '8 GB 显存显卡推荐，低显存占用且保持二次元语境表现',
    recommendedVramGb: 6,
    sizeLabel: '约 0.76 GB',
    installed: false,
  },
  {
    id: 'kotoba-whisper-v2-faster',
    name: 'Kotoba Whisper v2',
    description: '清晰日语对话与高速推理备选',
    recommendedVramGb: 6,
    sizeLabel: '约 1.51 GB',
    installed: false,
  },
  {
    id: 'whisper-large-v2',
    name: 'Whisper Large v2',
    description: '强背景噪声、多语种或口音场景兜底模型',
    recommendedVramGb: 10,
    sizeLabel: '约 3.09 GB',
    installed: false,
  },
];

const FALLBACK_TRANSLATE_MODELS: LiveAsrTranslateModelState[] = [
  {
    id: 'sakura-7b-qwen2.5-q4km',
    name: 'Sakura 7B Qwen2.5 (4-bit)',
    description: '轻小说 / Galgame / 同人音声日语译中主力精度，推荐 12 GB 以上显存与语音模型共存',
    family: 'sakura',
    recommendedVramGb: 12,
    sizeLabel: '约 3.96 GB',
    installed: false,
  },
  {
    id: 'sakura-1.5b-qwen2.5-q6k',
    name: 'Sakura 1.5B Qwen2.5 (紧凑量化)',
    description: '轻量高速二次元日语译中模型，适合 8 GB 显存与 INT8 语音共存',
    family: 'sakura',
    recommendedVramGb: 8,
    sizeLabel: '约 1.17 GB',
    installed: false,
  },
  {
    id: 'hy-mt-1.5-1.8b-q4km',
    name: 'HY-MT 1.5 1.8B (Q4_K_M)',
    description: '腾讯混元轻量多语种翻译模型，适合低显存或通用语境',
    family: 'hy-mt',
    recommendedVramGb: 6,
    sizeLabel: '约 1.06 GB',
    installed: false,
  },
];

const SIDECAR_LABELS: Record<string, string> = {
  stopped: '已停止',
  starting: '启动中',
  idle: '待命中',
  ready: '就绪',
  loading: '加载模型中',
  running: '识别中',
  busy: '处理中',
  error: '运行异常',
  'circuit-open': '已熔断保护',
};

const COEXISTENCE_LABELS: Record<string, string> = {
  coexist: '语音与翻译双模同驻显存',
  'asr-only': '仅语音驻留显存（按需翻译）',
  cpu: 'CPU 兼容运行',
};

const CHANNEL_SHORT_LABELS: Record<LiveAsrChannelMode, string> = {
  'dual-merge': '双声道分别识别',
  mono: '混合单声道',
  left: '仅左声道',
  right: '仅右声道',
};

const PRELOAD_SHORT_LABELS: Record<LiveAsrPreloadMode, string> = {
  'full-track': '整轨补全',
  lookahead: '领先 90 秒',
};

function formatBytes(bytes?: number) {
  if (!Number.isFinite(bytes) || !bytes || bytes <= 0) return '';
  if (bytes >= 1024 ** 3) return `${(bytes / (1024 ** 3)).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / (1024 ** 2)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatMemoryMb(mb?: number) {
  if (!Number.isFinite(mb) || !mb || mb <= 0) return '';
  const gb = mb / 1024;
  return gb >= 16 ? `${Math.round(gb)} GB` : `${gb.toFixed(1)} GB`;
}

function clamp(value: number, min: number, max: number, fallback: number) {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function isHardwareInfo(value: unknown): value is LiveAsrHardwareInfo {
  return Boolean(value && typeof value === 'object' && 'hasNvidia' in value);
}

interface LiveAsrSettingsSectionProps {
  api: LibraryAPI | null;
  value?: LiveAsrSettings;
  status: LiveAsrStatus | null;
  onSave: (next: LiveAsrSettings) => Promise<void>;
  onSettingsSynced?: (next: LiveAsrSettings) => void;
  onRefreshStatus: () => Promise<LiveAsrStatus | null>;
  onStatusChange: (next: LiveAsrStatus) => void;
  notify: (message: unknown) => void;
}

export default function LiveAsrSettingsSection({
  api,
  value,
  status,
  onSave,
  onSettingsSynced,
  onRefreshStatus,
  onStatusChange,
  notify,
}: LiveAsrSettingsSectionProps) {
  const merged = useMemo(() => ({ ...defaultLiveAsr, ...(value || {}) }), [value]);
  const [draft, setDraft] = useState<LiveAsrSettings>(merged);
  const [busy, setBusy] = useState(false);
  const [probing, setProbing] = useState(false);
  const [actionId, setActionId] = useState('');
  const [confirmDeleteModel, setConfirmDeleteModel] = useState<string | null>(null);
  const [confirmDeleteTranslateModel, setConfirmDeleteTranslateModel] = useState<string | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [probedHardware, setProbedHardware] = useState<LiveAsrHardwareInfo | null>(null);

  useEffect(() => {
    setDraft(merged);
  }, [merged]);

  useEffect(() => {
    if (status?.hardware) setProbedHardware(status.hardware);
  }, [status?.hardware]);

  const commit = async (next: LiveAsrSettings) => {
    const sanitized: LiveAsrSettings = {
      ...next,
      vadThreshold: Math.round(clamp(next.vadThreshold, 0.1, 0.8, defaultLiveAsr.vadThreshold) * 100) / 100,
      vadSpeechPadMs: Math.round(clamp(next.vadSpeechPadMs, 100, 1500, defaultLiveAsr.vadSpeechPadMs)),
      vadMinSilenceMs: Math.round(clamp(next.vadMinSilenceMs, 200, 3000, defaultLiveAsr.vadMinSilenceMs)),
      noSpeechThreshold: Math.round(clamp(next.noSpeechThreshold, 0.3, 0.98, defaultLiveAsr.noSpeechThreshold) * 100) / 100,
      idleUnloadMinutes: Math.round(clamp(next.idleUnloadMinutes, 0, 120, defaultLiveAsr.idleUnloadMinutes)),
      translateApiBaseUrl: (next.translateApiBaseUrl || '').trim(),
      translateApiKey: (next.translateApiKey || '').trim(),
      translateApiModel: (next.translateApiModel || '').trim(),
    };
    setBusy(true);
    try {
      await onSave(sanitized);
      void onRefreshStatus();
    } catch (error) {
      notify(formatIpcError(error));
      setDraft(merged);
    } finally {
      setBusy(false);
    }
  };

  const patchImmediate = (patch: Partial<LiveAsrSettings>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    void commit(next);
  };

  const models = useMemo<LiveAsrModelState[]>(() => {
    const remote = status?.models ?? [];
    if (!remote.length) return FALLBACK_MODELS;
    const byId = new Map(remote.map(item => [item.id, item]));
    const combined: LiveAsrModelState[] = FALLBACK_MODELS.map(fallback => {
      const hit = byId.get(fallback.id);
      if (!hit) return fallback;
      return {
        ...fallback,
        ...hit,
        installed: Boolean(hit.installed ?? hit.ready),
      };
    });
    for (const item of remote) {
      if (!combined.some(existing => existing.id === item.id)) {
        combined.push({ ...item, installed: Boolean(item.installed ?? item.ready) });
      }
    }
    return combined;
  }, [status?.models]);

  const translateModels = useMemo<LiveAsrTranslateModelState[]>(() => {
    const remote = status?.translateModels ?? [];
    if (!remote.length) return FALLBACK_TRANSLATE_MODELS;
    const byId = new Map(remote.map(item => [item.id, item]));
    const combined: LiveAsrTranslateModelState[] = FALLBACK_TRANSLATE_MODELS.map(fallback => {
      const hit = byId.get(fallback.id);
      if (!hit) return fallback;
      return {
        ...fallback,
        ...hit,
        installed: Boolean(hit.installed ?? hit.ready),
      };
    });
    for (const item of remote) {
      if (!combined.some(existing => existing.id === item.id)) {
        combined.push({ ...item, installed: Boolean(item.installed ?? item.ready) });
      }
    }
    return combined;
  }, [status?.translateModels]);

  const hardware = probedHardware || status?.hardware || null;
  const recommendation: LiveAsrRecommendation | null = status?.recommendation ?? hardware?.recommendation ?? null;
  const recommendedAsrModelId = recommendation?.recommendedPatch?.modelId || hardware?.recommendedModelId || '';
  const recommendedTranslateModelId = recommendation?.recommendedPatch?.translateModelId || '';

  const isRecommendationApplied = useMemo(() => {
    const patch = recommendation?.recommendedPatch;
    if (!patch) return false;
    return (
      draft.modelId === patch.modelId
      && draft.device === patch.device
      && draft.channelMode === patch.channelMode
      && draft.preloadMode === patch.preloadMode
      && draft.translateModelId === patch.translateModelId
      && draft.translateProvider === patch.translateProvider
    );
  }, [recommendation, draft]);

  const download = status?.download?.active ? status.download : null;
  const runtimeReady = Boolean(status?.runtimeReady ?? status?.runtime?.ready ?? status?.runtime?.installed);
  const translateRuntimeReady = Boolean(
    status?.translateRuntimeReady ?? status?.translateRuntime?.ready ?? status?.translateRuntime?.installed,
  );
  const sidecarState = status?.sidecarState || 'stopped';
  const sidecarLabel = SIDECAR_LABELS[sidecarState] || sidecarState;
  const translatorState = status?.translatorState || 'stopped';
  const translatorLabel = SIDECAR_LABELS[translatorState] || translatorState;
  const fallbackNotice = [status?.fallbackNotice || status?.degradedNotice || '', status?.translatorFallbackNotice || '']
    .filter(Boolean)
    .join('；');
  const statusError = [status?.error || '', status?.translatorError || '']
    .filter((item, idx, arr) => Boolean(item) && arr.indexOf(item) === idx)
    .join('；');
  const storageRoot = draft.customStorageDir || status?.storage?.baseDir || status?.storage?.rootDir || status?.storageDir || '默认应用数据目录/live-asr';
  const isCustomStorage = Boolean(draft.customStorageDir || status?.storage?.isCustom || status?.isCustomStorage);
  const cacheCount = status?.storage?.cacheCount ?? status?.storage?.cacheFiles;
  const canUnloadAsr = Boolean(
    api?.unloadLiveAsrModel && (status?.modelLoaded || status?.loadedModelId || ['idle', 'running', 'busy', 'loading'].includes(sidecarState)),
  );
  const canUnloadTranslator = Boolean(
    api?.unloadLiveAsrTranslateModel && (status?.loadedTranslateModelId || ['ready', 'busy', 'loading', 'starting'].includes(translatorState)),
  );
  const canUnloadAny = canUnloadAsr || canUnloadTranslator;

  const idleUnloadOptions = useMemo(() => {
    const cur = String(draft.idleUnloadMinutes);
    if (IDLE_UNLOAD_OPTIONS.some(opt => opt.value === cur)) return IDLE_UNLOAD_OPTIONS;
    return [...IDLE_UNLOAD_OPTIONS, { value: cur, label: `空闲 ${draft.idleUnloadMinutes} 分钟` }]
      .sort((a, b) => Number(a.value) - Number(b.value));
  }, [draft.idleUnloadMinutes]);

  const findModelName = (id: string) => models.find(m => m.id === id)?.name || id;
  const findTranslateModelName = (id: string) => translateModels.find(m => m.id === id)?.name || id;

  const handleProbe = async () => {
    if (!api?.probeLiveAsrHardware || probing) return;
    setProbing(true);
    try {
      const result = await api.probeLiveAsrHardware();
      if (isHardwareInfo(result)) {
        setProbedHardware(result);
      } else if (result && typeof result === 'object') {
        onStatusChange(result);
        if (result.hardware) setProbedHardware(result.hardware);
      }
      await onRefreshStatus();
      notify('已刷新本地显卡、内存与推理引擎状态');
    } catch (error) {
      notify(formatIpcError(error));
    } finally {
      setProbing(false);
    }
  };

  const handleUnload = async () => {
    if (!canUnloadAny || actionId) return;
    setActionId('unload');
    try {
      let latestStatus: LiveAsrStatus | null = null;
      if (canUnloadAsr && api?.unloadLiveAsrModel) {
        const res = await api.unloadLiveAsrModel();
        if (res && typeof res === 'object' && 'sidecarState' in res) latestStatus = res as LiveAsrStatus;
      }
      if (canUnloadTranslator && api?.unloadLiveAsrTranslateModel) {
        const res = await api.unloadLiveAsrTranslateModel();
        if (res && typeof res === 'object' && 'sidecarState' in res) latestStatus = res as LiveAsrStatus;
      }
      if (latestStatus) onStatusChange(latestStatus);
      else await onRefreshStatus();
      notify('已卸载常驻模型并释放显存');
    } catch (error) {
      notify(formatIpcError(error));
    } finally {
      setActionId('');
    }
  };

  const handleApplyRecommendation = async () => {
    if (!recommendation || actionId || busy) return;
    setActionId('apply-rec');
    try {
      const patch = recommendation.recommendedPatch;
      if (api?.applyLiveAsrRecommendation) {
        const res = await api.applyLiveAsrRecommendation();
        if (res && typeof res === 'object') {
          if ('status' in res && res.status) onStatusChange(res.status);
          else if ('sidecarState' in res) onStatusChange(res as LiveAsrStatus);
          if ('settings' in res && res.settings) {
            const nextSettings = { ...defaultLiveAsr, ...draft, ...res.settings };
            setDraft(nextSettings);
            onSettingsSynced?.(nextSettings);
          } else {
            const nextSettings = { ...draft, ...patch };
            setDraft(nextSettings);
            onSettingsSynced?.(nextSettings);
          }
        }
        await onRefreshStatus();
      } else {
        const nextSettings = { ...draft, ...patch };
        setDraft(nextSettings);
        await onSave(nextSettings);
        await onRefreshStatus();
      }
      const needDeploy: string[] = [];
      if (!runtimeReady) needDeploy.push('语音运行时');
      const recAsrReady = Boolean(models.find(m => m.id === patch.modelId)?.installed);
      if (!recAsrReady) needDeploy.push(findModelName(patch.modelId));
      if (patch.translateProvider === 'local' && recommendation.coexistenceMode === 'coexist') {
        if (!translateRuntimeReady) needDeploy.push('翻译运行时');
        const recTrReady = Boolean(translateModels.find(m => m.id === patch.translateModelId)?.installed);
        if (!recTrReady) needDeploy.push(findTranslateModelName(patch.translateModelId));
      }
      notify(
        needDeploy.length
          ? `已应用「${recommendation.tierLabel}」推荐配置，可在下方按需下载：${needDeploy.join('、')}`
          : `已应用「${recommendation.tierLabel}」推荐配置`,
      );
    } catch (error) {
      notify(formatIpcError(error));
    } finally {
      setActionId('');
    }
  };

  const handleDownloadRuntime = async () => {
    if (!api?.downloadLiveAsrRuntime || actionId) return;
    setActionId('runtime-download');
    try {
      const res = await api.downloadLiveAsrRuntime();
      if (res) onStatusChange(res);
      notify('便携语音运行时已就绪');
    } catch (error) {
      notify(formatIpcError(error));
    } finally {
      setActionId('');
      void onRefreshStatus();
    }
  };

  const handleCancelDownload = async () => {
    if (!api?.cancelLiveAsrDownload) return;
    try {
      const res = await api.cancelLiveAsrDownload();
      if (res && typeof res === 'object' && 'sidecarState' in res) onStatusChange(res as LiveAsrStatus);
      else await onRefreshStatus();
      notify('已取消下载任务');
    } catch (error) {
      notify(formatIpcError(error));
    }
  };

  const handleImportRuntime = async () => {
    if (!api?.importLiveAsrRuntime || actionId) return;
    setActionId('runtime-import');
    try {
      const res = await api.importLiveAsrRuntime();
      if (res) {
        onStatusChange(res);
        notify('已从本地目录导入便携语音运行时');
      }
    } catch (error) {
      notify(formatIpcError(error));
    } finally {
      setActionId('');
    }
  };

  const handleDownloadModel = async (modelId: string) => {
    if (!api?.downloadLiveAsrModel || actionId) return;
    setActionId(`model-dl:${modelId}`);
    try {
      const res = await api.downloadLiveAsrModel(modelId);
      if (res) onStatusChange(res);
      notify('语音识别模型下载并校验完成');
    } catch (error) {
      notify(formatIpcError(error));
    } finally {
      setActionId('');
      void onRefreshStatus();
    }
  };

  const handleImportModel = async (modelId: string) => {
    if (!api?.importLiveAsrModel || actionId) return;
    setActionId(`model-import:${modelId}`);
    try {
      const res = await api.importLiveAsrModel(modelId);
      if (res) {
        onStatusChange(res);
        notify('已从本地目录导入语音识别模型');
      }
    } catch (error) {
      notify(formatIpcError(error));
    } finally {
      setActionId('');
    }
  };

  const handleDeleteModel = async (modelId: string) => {
    if (!api?.deleteLiveAsrModel || actionId) return;
    setActionId(`model-del:${modelId}`);
    try {
      const res = await api.deleteLiveAsrModel(modelId);
      if (res) onStatusChange(res);
      setConfirmDeleteModel(null);
      notify('已删除本地语音模型文件');
    } catch (error) {
      notify(formatIpcError(error));
    } finally {
      setActionId('');
    }
  };

  const handleDownloadTranslateRuntime = async () => {
    if (!api?.downloadLiveAsrTranslateRuntime || actionId) return;
    setActionId('tr-runtime-download');
    try {
      const res = await api.downloadLiveAsrTranslateRuntime();
      if (res) onStatusChange(res);
      notify('便携翻译运行时（llama.cpp）已就绪');
    } catch (error) {
      notify(formatIpcError(error));
    } finally {
      setActionId('');
      void onRefreshStatus();
    }
  };

  const handleImportTranslateRuntime = async () => {
    if (!api?.importLiveAsrTranslateRuntime || actionId) return;
    setActionId('tr-runtime-import');
    try {
      const res = await api.importLiveAsrTranslateRuntime();
      if (res) {
        onStatusChange(res);
        notify('已从本地目录导入便携翻译运行时');
      }
    } catch (error) {
      notify(formatIpcError(error));
    } finally {
      setActionId('');
    }
  };

  const handleDownloadTranslateModel = async (modelId: string) => {
    if (!api?.downloadLiveAsrTranslateModel || actionId) return;
    setActionId(`tr-model-dl:${modelId}`);
    try {
      const res = await api.downloadLiveAsrTranslateModel(modelId);
      if (res) onStatusChange(res);
      notify('翻译模型下载并校验完成');
    } catch (error) {
      notify(formatIpcError(error));
    } finally {
      setActionId('');
      void onRefreshStatus();
    }
  };

  const handleImportTranslateModel = async (modelId: string, pickDirectory = false) => {
    if (!api?.importLiveAsrTranslateModel || actionId) return;
    setActionId(`tr-model-import:${modelId}`);
    try {
      const res = await api.importLiveAsrTranslateModel(
        modelId,
        pickDirectory ? { pickDirectory: true, mode: 'directory' } : undefined,
      );
      if (res) {
        onStatusChange(res);
        notify('已导入本地翻译模型');
      }
    } catch (error) {
      notify(formatIpcError(error));
    } finally {
      setActionId('');
    }
  };

  const handleDeleteTranslateModel = async (modelId: string) => {
    if (!api?.deleteLiveAsrTranslateModel || actionId) return;
    setActionId(`tr-model-del:${modelId}`);
    try {
      const res = await api.deleteLiveAsrTranslateModel(modelId);
      if (res) onStatusChange(res);
      setConfirmDeleteTranslateModel(null);
      notify('已删除本地翻译模型文件');
    } catch (error) {
      notify(formatIpcError(error));
    } finally {
      setActionId('');
    }
  };

  const handlePickStorageDir = async () => {
    if (!api?.pickLiveAsrStorageDir || busy) return;
    try {
      const picked = await api.pickLiveAsrStorageDir();
      if (picked !== null && picked !== undefined) {
        patchImmediate({ customStorageDir: picked });
      }
    } catch (error) {
      notify(formatIpcError(error));
    }
  };

  const handleOpenFolder = async (target: LiveAsrOpenFolderTarget) => {
    if (!api?.openLiveAsrFolder) return;
    try {
      await api.openLiveAsrFolder(target);
    } catch (error) {
      notify(formatIpcError(error));
    }
  };

  const handleClearCache = async () => {
    if (!api?.clearLiveAsrCache || actionId) return;
    setActionId('clear-cache');
    try {
      const res = await api.clearLiveAsrCache();
      if (res && typeof res === 'object' && 'sidecarState' in res) onStatusChange(res as LiveAsrStatus);
      else await onRefreshStatus();
      notify('已清空应用缓存，作品目录中的字幕与进度已保留');
    } catch (error) {
      notify(formatIpcError(error));
    } finally {
      setActionId('');
    }
  };

  const renderDownloadBar = (label: string) => {
    if (!download) return null;
    const pct = typeof download.percent === 'number' && Number.isFinite(download.percent)
      ? Math.max(0, Math.min(100, download.percent))
      : null;
    const received = formatBytes(download.receivedBytes);
    const total = formatBytes(download.totalBytes);
    const fileStep = download.fileCount && download.fileCount > 1 && download.fileIndex
      ? ` (${download.fileIndex}/${download.fileCount})`
      : '';
    return (
      <div className="live-asr-progress-box">
        <div className="live-asr-progress-meta">
          <span>{(download.fileName || download.message || label) + fileStep}</span>
          <span>
            {pct !== null ? `${Math.round(pct)}%` : ''}
            {received ? ` · ${received}${total ? ` / ${total}` : ''}` : ''}
          </span>
        </div>
        <div className="update-progress-track">
          <span
            className={`update-progress-fill ${pct === null ? 'is-indeterminate' : ''}`}
            style={{ width: pct !== null ? `${pct}%` : '45%' }}
          />
        </div>
      </div>
    );
  };

  const downloadingRuntime = Boolean(download?.kind === 'runtime' || actionId === 'runtime-download');
  const downloadingTranslateRuntime = Boolean(download?.kind === 'translate-runtime' || actionId === 'tr-runtime-download');

  const hardwareSpecLine = useMemo(() => {
    if (!hardware) return '点击右侧刷新按钮检测本机显卡、显存、内存与 CPU 规格';
    const parts: string[] = [];
    if (hardware.hasNvidia) {
      if (formatMemoryMb(hardware.vramMb)) parts.push(`显存 ${formatMemoryMb(hardware.vramMb)}`);
      if (hardware.driverVersion) parts.push(`驱动 ${hardware.driverVersion}`);
    } else if (hardware.summary) {
      parts.push(hardware.summary);
    } else {
      parts.push('未检测到 NVIDIA 显卡，将回退 CPU 推理');
    }
    if (formatMemoryMb(hardware.totalRamMb)) parts.push(`内存 ${formatMemoryMb(hardware.totalRamMb)}`);
    if (hardware.cpuCores && hardware.cpuCores > 0) parts.push(`${hardware.cpuCores} 核 CPU`);
    return parts.join(' · ');
  }, [hardware]);

  return (
    <div id="live-asr-settings" className="live-asr-section">
      <h2>本地实时字幕</h2>

      <div className="live-asr-status-card">
        <div className="live-asr-status-head">
          <div className="live-asr-status-title">
            <Cpu size={18} aria-hidden="true" />
            <div>
              <strong>{hardware?.gpuName || status?.hardwareSummary || '本地推理环境'}</strong>
              <p>{hardwareSpecLine}</p>
            </div>
          </div>
          <div className="live-asr-icon-actions">
            <span className={`live-asr-state-pill is-${sidecarState}`} title="语音识别引擎状态">
              <i aria-hidden="true" />
              {sidecarLabel}
            </span>
            {(draft.translateEnabled || status?.loadedTranslateModelId || (translatorState && translatorState !== 'stopped')) && (
              <span className={`live-asr-state-pill is-${translatorState}`} title="实时翻译引擎状态">
                <i aria-hidden="true" />
                翻译 {translatorLabel}
              </span>
            )}
            {(api?.unloadLiveAsrModel || api?.unloadLiveAsrTranslateModel) && (
              <button
                type="button"
                className="icon-button"
                aria-label="释放显存（卸载常驻模型）"
                title="释放显存（卸载语音与翻译常驻模型）"
                disabled={!canUnloadAny || Boolean(actionId)}
                onClick={() => void handleUnload()}
              >
                {actionId === 'unload' ? (
                  <LoaderCircle size={15} className="spinning" aria-hidden="true" />
                ) : (
                  <Unplug size={15} aria-hidden="true" />
                )}
              </button>
            )}
            {api?.probeLiveAsrHardware && (
              <button
                type="button"
                className="icon-button"
                aria-label="刷新硬件与状态检测"
                title="刷新硬件与状态检测"
                disabled={probing}
                onClick={() => void handleProbe()}
              >
                <RefreshCw size={15} className={probing ? 'spinning' : ''} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {status && (status.activeDevice || status.loadedModelId || status.loadedTranslateModelId || status.hostMode || (status.lanActiveClients ?? 0) > 0) && (
          <div className="live-asr-status-meta">
            {(status.lanActiveClients ?? 0) > 0 && (
              <span className="small-badge">手机端已连接</span>
            )}
            {status.loadedModelId && <span className="small-badge">语音 {status.loadedModelId}</span>}
            {status.loadedTranslateModelId && <span className="small-badge">翻译 {status.loadedTranslateModelId}</span>}
            {status.activeDevice && (
              <span className="small-badge">
                {status.activeDevice.toUpperCase()}
                {status.activeComputeType ? ` · ${status.activeComputeType}` : ''}
              </span>
            )}
            {status.hostMode && (
              <span className="small-badge">
                {status.hostMode === 'daemon' ? '后台共享引擎' : '本窗口独立引擎'}
              </span>
            )}
          </div>
        )}

        {fallbackNotice && (
          <p className="live-asr-notice">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{fallbackNotice}</span>
          </p>
        )}
        {statusError && (
          <p className="live-asr-notice is-error">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{statusError}</span>
          </p>
        )}
      </div>

      {recommendation && (
        <div className={`live-asr-rec-card ${isRecommendationApplied ? 'is-applied' : ''}`}>
          <div className="live-asr-rec-head">
            <div className="live-asr-rec-title">
              <Sparkles size={16} aria-hidden="true" />
              <div>
                <div className="live-asr-rec-badges">
                  <strong>硬件自动配置推荐</strong>
                  <span className="small-badge live-asr-badge-rec">{recommendation.tierLabel}</span>
                  {recommendation.estimatedVramMb > 0 && (
                    <span className="small-badge">估算显存 {formatMemoryMb(recommendation.estimatedVramMb)}</span>
                  )}
                  <span className="small-badge">
                    {COEXISTENCE_LABELS[recommendation.coexistenceMode] || recommendation.coexistenceMode}
                  </span>
                </div>
                <p>{recommendation.summary}</p>
              </div>
            </div>
            <button
              type="button"
              className={`button live-asr-rec-btn ${isRecommendationApplied ? 'is-applied' : 'button-primary'}`}
              disabled={busy || Boolean(actionId) || isRecommendationApplied}
              aria-label={isRecommendationApplied ? '当前设置已匹配硬件推荐配置' : '应用硬件推荐配置'}
              title={isRecommendationApplied ? '当前设置已匹配本机推荐配置' : '一键应用本机硬件推荐组合'}
              onClick={() => void handleApplyRecommendation()}
            >
              {actionId === 'apply-rec' ? (
                <LoaderCircle size={14} className="spinning" aria-hidden="true" />
              ) : isRecommendationApplied ? (
                <Check size={14} aria-hidden="true" />
              ) : (
                <Sparkles size={14} aria-hidden="true" />
              )}
              <span>{isRecommendationApplied ? '已应用推荐' : '应用推荐配置'}</span>
            </button>
          </div>
          <div className="live-asr-rec-specs">
            <span>语音：{findModelName(recommendation.recommendedPatch.modelId)}</span>
            <span>
              翻译：
              {recommendation.recommendedPatch.translateProvider === 'openai-compat'
                ? 'OpenAI 兼容 API'
                : findTranslateModelName(recommendation.recommendedPatch.translateModelId)}
            </span>
            <span>声道：{CHANNEL_SHORT_LABELS[recommendation.recommendedPatch.channelMode] || recommendation.recommendedPatch.channelMode}</span>
            <span>预读：{PRELOAD_SHORT_LABELS[recommendation.recommendedPatch.preloadMode] || recommendation.recommendedPatch.preloadMode}</span>
          </div>
        </div>
      )}

      <div className="setting-row">
        <div>
          <h3>启用电脑端实时字幕</h3>
          <p>仅控制电脑本机播放无外挂字幕音轨时是否启用实时识别与桌面歌词；关闭后不影响已配对手机在局域网调用本机显卡。</p>
        </div>
        <button
          type="button"
          role="switch"
          className={`toggle-switch ${draft.enabled ? 'is-on' : ''}`}
          aria-checked={draft.enabled}
          aria-label="启用电脑端实时字幕"
          disabled={busy || !api}
          onClick={() => patchImmediate({ enabled: !draft.enabled })}
        >
          <span className="toggle-thumb" />
        </button>
      </div>

      <div className="setting-row">
        <div>
          <h3>无外挂字幕时自动启动</h3>
          <p>播放带有 .lrc / .srt / .vtt / .ass 外挂字幕的音轨时优先使用原字幕；无外挂字幕时自动开启本地实时识别。</p>
        </div>
        <button
          type="button"
          role="switch"
          className={`toggle-switch ${draft.autoStartNoSubtitle ? 'is-on' : ''}`}
          aria-checked={draft.autoStartNoSubtitle}
          aria-label="无外挂字幕时自动启动"
          disabled={busy || !api || !draft.enabled}
          onClick={() => patchImmediate({ autoStartNoSubtitle: !draft.autoStartNoSubtitle })}
        >
          <span className="toggle-thumb" />
        </button>
      </div>

      <div className="setting-row">
        <div>
          <h3>允许已配对手机调用本机显卡</h3>
          <p>独立授权开关。即使电脑端实时字幕已关闭，已配对手机在局域网听歌开启实时字幕时仍可自动唤醒本机显卡识别与翻译。</p>
        </div>
        <button
          type="button"
          role="switch"
          className={`toggle-switch ${draft.allowLanClients ? 'is-on' : ''}`}
          aria-checked={draft.allowLanClients}
          aria-label="允许已配对手机调用本机显卡"
          disabled={busy || !api}
          onClick={() => patchImmediate({ allowLanClients: !draft.allowLanClients })}
        >
          <span className="toggle-thumb" />
        </button>
      </div>

      <div className="setting-row live-asr-block-row">
        <div className="live-asr-block-head">
          <div>
            <h3>便携语音运行时（CUDA / CPU）</h3>
            <p>
              {runtimeReady
                ? `已就绪${status?.runtime?.version ? ` · v${status.runtime.version}` : ''}${status?.runtime?.variant ? ` (${status.runtime.variant.toUpperCase()})` : ''}，独立存放于沙盒目录，不修改系统环境。`
                : '按需下载或导入独立便携运行时（Python + faster-whisper + CUDA 库），软件本体保持轻量。'}
            </p>
          </div>
          <div className="live-asr-icon-actions">
            <span className={`small-badge ${runtimeReady ? 'live-asr-badge-ok' : 'live-asr-badge-warn'}`}>
              {runtimeReady ? '已就绪' : '未安装'}
            </span>
            {downloadingRuntime ? (
              <button
                type="button"
                className="icon-button"
                aria-label="取消下载便携语音运行时"
                title="取消下载"
                onClick={() => void handleCancelDownload()}
              >
                <X size={15} aria-hidden="true" />
              </button>
            ) : (
              api?.downloadLiveAsrRuntime && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={runtimeReady ? '重新下载或校验便携语音运行时' : '一键下载便携语音运行时'}
                  title={runtimeReady ? '重新下载或校验便携语音运行时' : '一键下载便携语音运行时'}
                  disabled={Boolean(download) || Boolean(actionId)}
                  onClick={() => void handleDownloadRuntime()}
                >
                  <Download size={15} aria-hidden="true" />
                </button>
              )
            )}
            {api?.importLiveAsrRuntime && (
              <button
                type="button"
                className="icon-button"
                aria-label="本地导入便携语音运行时目录"
                title="本地导入运行时目录"
                disabled={Boolean(download) || Boolean(actionId)}
                onClick={() => void handleImportRuntime()}
              >
                {actionId === 'runtime-import' ? (
                  <LoaderCircle size={15} className="spinning" aria-hidden="true" />
                ) : (
                  <FolderInput size={15} aria-hidden="true" />
                )}
              </button>
            )}
            {api?.openLiveAsrFolder && (
              <button
                type="button"
                className="icon-button"
                aria-label="打开语音运行时目录"
                title="打开语音运行时目录"
                onClick={() => void handleOpenFolder('runtime')}
              >
                <FolderOpen size={15} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        {downloadingRuntime && renderDownloadBar('正在下载便携语音运行时…')}
      </div>

      <div className="setting-row">
        <div>
          <h3>模型下载源</h3>
          <p>下载语音模型与翻译 GGUF 模型权重时共用所选源站；国内网络推荐切换至 hf-mirror 镜像。</p>
        </div>
        <SelectMenu
          label="模型下载源"
          value={draft.modelSource}
          options={MODEL_SOURCE_OPTIONS}
          onChange={source => patchImmediate({ modelSource: source as LiveAsrModelSource })}
          disabled={busy || !api}
        />
      </div>

      <div className="setting-row live-asr-block-row">
        <div className="live-asr-block-head">
          <div>
            <h3>语音识别模型</h3>
            <p>支持多模型按需下载、离线目录导入与切换；默认推荐 Anime Whisper FP16（8 GB 显存可选 INT8）。</p>
          </div>
          {api?.openLiveAsrFolder && (
            <button
              type="button"
              className="icon-button"
              aria-label="打开语音模型目录"
              title="打开语音模型目录"
              onClick={() => void handleOpenFolder('models')}
            >
              <FolderOpen size={15} aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="live-asr-model-list" role="radiogroup" aria-label="语音识别模型列表">
          {models.map(model => {
            const installed = Boolean(model.installed ?? model.ready);
            const selected = draft.modelId === model.id;
            const isRecommended = Boolean(recommendedAsrModelId && recommendedAsrModelId === model.id);
            const isDownloadingThis = Boolean(
              (download?.kind === 'model' && download.targetId === model.id) || actionId === `model-dl:${model.id}`,
            );
            const vramGb = model.recommendedVramGb
              ?? (model.recommendedVramMb ? Math.round(model.recommendedVramMb / 1024) : undefined);
            const sizeText = formatBytes(model.sizeBytes)
              || (model.approxSizeMb ? `约 ${(model.approxSizeMb / 1024).toFixed(2)} GB` : '')
              || model.sizeLabel
              || formatBytes(model.estimatedSizeBytes);
            const confirmingDelete = confirmDeleteModel === model.id;

            return (
              <div key={model.id} className={`live-asr-model-row ${selected ? 'is-selected' : ''}`}>
                <div className="live-asr-model-top">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={`选择语音模型 ${model.name}`}
                    title={`切换为 ${model.name}`}
                    className={`live-asr-model-pick ${selected ? 'is-selected' : ''}`}
                    disabled={busy || !api}
                    onClick={() => patchImmediate({ modelId: model.id })}
                  >
                    <span className="live-asr-radio-dot">{selected && <Check size={11} aria-hidden="true" />}</span>
                    <span className="live-asr-model-copy">
                      <strong>
                        {model.name}
                        {isRecommended && <span className="small-badge live-asr-badge-rec">推荐</span>}
                        {vramGb ? <span className="small-badge">显存 &gt;= {vramGb} GB</span> : null}
                        <span className={`small-badge ${installed ? 'live-asr-badge-ok' : ''}`}>
                          {installed ? '已就绪' : '未下载'}
                        </span>
                        {sizeText && <span className="small-badge">{sizeText}</span>}
                      </strong>
                      {model.description && <small>{model.description}</small>}
                    </span>
                  </button>

                  <div className="live-asr-icon-actions">
                    {confirmingDelete ? (
                      <>
                        <button
                          type="button"
                          className="icon-button live-asr-danger-btn"
                          aria-label={`确认删除 ${model.name}`}
                          title="确认删除模型文件"
                          disabled={Boolean(actionId)}
                          onClick={() => void handleDeleteModel(model.id)}
                        >
                          {actionId === `model-del:${model.id}` ? (
                            <LoaderCircle size={14} className="spinning" aria-hidden="true" />
                          ) : (
                            <Check size={15} aria-hidden="true" />
                          )}
                        </button>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label="取消删除"
                          title="取消删除"
                          onClick={() => setConfirmDeleteModel(null)}
                        >
                          <X size={15} aria-hidden="true" />
                        </button>
                      </>
                    ) : (
                      <>
                        {isDownloadingThis ? (
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={`取消下载 ${model.name}`}
                            title="取消下载"
                            onClick={() => void handleCancelDownload()}
                          >
                            <X size={15} aria-hidden="true" />
                          </button>
                        ) : (
                          api?.downloadLiveAsrModel && (
                            <button
                              type="button"
                              className="icon-button"
                              aria-label={installed ? `重新校验或下载 ${model.name}` : `下载 ${model.name}`}
                              title={installed ? '校验或重新下载模型' : '下载模型'}
                              disabled={Boolean(download) || Boolean(actionId)}
                              onClick={() => void handleDownloadModel(model.id)}
                            >
                              <Download size={15} aria-hidden="true" />
                            </button>
                          )
                        )}
                        {api?.importLiveAsrModel && (
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={`从本地目录导入 ${model.name}`}
                            title="从本地目录导入模型"
                            disabled={Boolean(download) || Boolean(actionId)}
                            onClick={() => void handleImportModel(model.id)}
                          >
                            {actionId === `model-import:${model.id}` ? (
                              <LoaderCircle size={15} className="spinning" aria-hidden="true" />
                            ) : (
                              <FolderInput size={15} aria-hidden="true" />
                            )}
                          </button>
                        )}
                        {installed && api?.deleteLiveAsrModel && (
                          <button
                            type="button"
                            className="icon-button live-asr-danger-btn"
                            aria-label={`删除 ${model.name}`}
                            title="删除已下载模型"
                            disabled={Boolean(download) || Boolean(actionId)}
                            onClick={() => setConfirmDeleteModel(model.id)}
                          >
                            <Trash2 size={15} aria-hidden="true" />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
                {isDownloadingThis && renderDownloadBar(`正在下载 ${model.name}…`)}
              </div>
            );
          })}
        </div>
      </div>

      <div className="live-asr-subhead">
        <Languages size={16} aria-hidden="true" />
        <h3>实时字幕翻译</h3>
      </div>

      <div className="setting-row">
        <div>
          <h3>启用实时字幕翻译</h3>
          <p>两段式异步翻译：先低延迟显示识别原文，后台翻译完成后原地补全中文译文，支持双语、仅译文与仅原文三态秒切。</p>
        </div>
        <button
          type="button"
          role="switch"
          className={`toggle-switch ${draft.translateEnabled ? 'is-on' : ''}`}
          aria-checked={draft.translateEnabled}
          aria-label="启用实时字幕翻译"
          disabled={busy || !api}
          onClick={() => patchImmediate({ translateEnabled: !draft.translateEnabled })}
        >
          <span className="toggle-thumb" />
        </button>
      </div>

      <div className="setting-row">
        <div>
          <h3>默认字幕显示模式</h3>
          <p>控制字幕面板、桌面歌词及导出 SRT 的默认展示形式，播放过程中可在字幕栏顶部图标一键循环切换。</p>
        </div>
        <SelectMenu
          label="默认字幕显示模式"
          value={draft.subtitleDisplayMode}
          options={DISPLAY_MODE_OPTIONS}
          onChange={mode => patchImmediate({ subtitleDisplayMode: mode as LiveSubtitleDisplayMode })}
          disabled={busy || !api}
        />
      </div>

      <div className="setting-row">
        <div>
          <h3>翻译引擎</h3>
          <p>推荐使用本地 GGUF 模型完全离线翻译；低显存或无独显设备也可接入任意 OpenAI 兼容接口。</p>
        </div>
        <SelectMenu
          label="翻译引擎"
          value={draft.translateProvider}
          options={TRANSLATE_PROVIDER_OPTIONS}
          onChange={provider => patchImmediate({ translateProvider: provider as LiveAsrTranslateProvider })}
          disabled={busy || !api}
        />
      </div>

      {draft.translateProvider === 'local' ? (
        <>
          <div className="setting-row live-asr-block-row">
            <div className="live-asr-block-head">
              <div>
                <h3>便携翻译运行时（llama.cpp CUDA / CPU）</h3>
                <p>
                  {translateRuntimeReady
                    ? `已就绪${status?.translateRuntime?.version ? ` · v${status.translateRuntime.version}` : ''}${status?.translateRuntime?.variant ? ` (${status.translateRuntime.variant.toUpperCase()})` : ''}，本地运行 llama-server 推理 GGUF 模型。`
                    : '按需下载或导入独立 llama.cpp 运行时，与语音识别运行时隔离存放，不修改系统环境。'}
                </p>
              </div>
              <div className="live-asr-icon-actions">
                <span className={`small-badge ${translateRuntimeReady ? 'live-asr-badge-ok' : 'live-asr-badge-warn'}`}>
                  {translateRuntimeReady ? '已就绪' : '未安装'}
                </span>
                {downloadingTranslateRuntime ? (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="取消下载便携翻译运行时"
                    title="取消下载"
                    onClick={() => void handleCancelDownload()}
                  >
                    <X size={15} aria-hidden="true" />
                  </button>
                ) : (
                  api?.downloadLiveAsrTranslateRuntime && (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={translateRuntimeReady ? '重新下载或校验便携翻译运行时' : '一键下载便携翻译运行时'}
                      title={translateRuntimeReady ? '重新下载或校验便携翻译运行时' : '一键下载便携翻译运行时'}
                      disabled={Boolean(download) || Boolean(actionId)}
                      onClick={() => void handleDownloadTranslateRuntime()}
                    >
                      <Download size={15} aria-hidden="true" />
                    </button>
                  )
                )}
                {api?.importLiveAsrTranslateRuntime && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="本地导入便携翻译运行时目录"
                    title="本地导入翻译运行时目录"
                    disabled={Boolean(download) || Boolean(actionId)}
                    onClick={() => void handleImportTranslateRuntime()}
                  >
                    {actionId === 'tr-runtime-import' ? (
                      <LoaderCircle size={15} className="spinning" aria-hidden="true" />
                    ) : (
                      <FolderInput size={15} aria-hidden="true" />
                    )}
                  </button>
                )}
                {api?.openLiveAsrFolder && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="打开翻译运行时目录"
                    title="打开翻译运行时目录"
                    onClick={() => void handleOpenFolder('translate-runtime')}
                  >
                    <FolderOpen size={15} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
            {downloadingTranslateRuntime && renderDownloadBar('正在下载便携翻译运行时…')}
          </div>

          <div className="setting-row live-asr-block-row">
            <div className="live-asr-block-head">
              <div>
                <h3>本地翻译模型（GGUF）</h3>
                <p>沿用上方 Hugging Face / hf-mirror 下载源；本地导入默认选择单个 .gguf 文件（右键导入按钮可选整个文件夹）。</p>
              </div>
              {api?.openLiveAsrFolder && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="打开翻译模型目录"
                  title="打开翻译模型目录"
                  onClick={() => void handleOpenFolder('translate-models')}
                >
                  <FolderOpen size={15} aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="live-asr-model-list" role="radiogroup" aria-label="本地翻译模型列表">
              {translateModels.map(model => {
                const installed = Boolean(model.installed ?? model.ready);
                const selected = draft.translateModelId === model.id;
                const isRecommended = Boolean(recommendedTranslateModelId && recommendedTranslateModelId === model.id);
                const isDownloadingThis = Boolean(
                  (download?.kind === 'translate-model' && download.targetId === model.id) || actionId === `tr-model-dl:${model.id}`,
                );
                const vramGb = model.recommendedVramGb
                  ?? (model.recommendedVramMb ? Math.round(model.recommendedVramMb / 1024) : undefined);
                const sizeText = formatBytes(model.sizeBytes)
                  || (model.approxSizeMb ? `约 ${(model.approxSizeMb / 1024).toFixed(2)} GB` : '')
                  || model.sizeLabel
                  || formatBytes(model.estimatedSizeBytes);
                const confirmingDelete = confirmDeleteTranslateModel === model.id;

                return (
                  <div key={model.id} className={`live-asr-model-row ${selected ? 'is-selected' : ''}`}>
                    <div className="live-asr-model-top">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        aria-label={`选择翻译模型 ${model.name}`}
                        title={`切换翻译模型为 ${model.name}`}
                        className={`live-asr-model-pick ${selected ? 'is-selected' : ''}`}
                        disabled={busy || !api}
                        onClick={() => patchImmediate({ translateModelId: model.id })}
                      >
                        <span className="live-asr-radio-dot">{selected && <Check size={11} aria-hidden="true" />}</span>
                        <span className="live-asr-model-copy">
                          <strong>
                            {model.name}
                            {isRecommended && <span className="small-badge live-asr-badge-rec">推荐</span>}
                            {vramGb ? <span className="small-badge">显存 &gt;= {vramGb} GB</span> : null}
                            <span className={`small-badge ${installed ? 'live-asr-badge-ok' : ''}`}>
                              {installed ? '已就绪' : '未下载'}
                            </span>
                            {sizeText && <span className="small-badge">{sizeText}</span>}
                          </strong>
                          {model.description && <small>{model.description}</small>}
                        </span>
                      </button>

                      <div className="live-asr-icon-actions">
                        {confirmingDelete ? (
                          <>
                            <button
                              type="button"
                              className="icon-button live-asr-danger-btn"
                              aria-label={`确认删除 ${model.name}`}
                              title="确认删除翻译模型文件"
                              disabled={Boolean(actionId)}
                              onClick={() => void handleDeleteTranslateModel(model.id)}
                            >
                              {actionId === `tr-model-del:${model.id}` ? (
                                <LoaderCircle size={14} className="spinning" aria-hidden="true" />
                              ) : (
                                <Check size={15} aria-hidden="true" />
                              )}
                            </button>
                            <button
                              type="button"
                              className="icon-button"
                              aria-label="取消删除"
                              title="取消删除"
                              onClick={() => setConfirmDeleteTranslateModel(null)}
                            >
                              <X size={15} aria-hidden="true" />
                            </button>
                          </>
                        ) : (
                          <>
                            {isDownloadingThis ? (
                              <button
                                type="button"
                                className="icon-button"
                                aria-label={`取消下载 ${model.name}`}
                                title="取消下载"
                                onClick={() => void handleCancelDownload()}
                              >
                                <X size={15} aria-hidden="true" />
                              </button>
                            ) : (
                              api?.downloadLiveAsrTranslateModel && (
                                <button
                                  type="button"
                                  className="icon-button"
                                  aria-label={installed ? `重新校验或下载 ${model.name}` : `下载 ${model.name}`}
                                  title={installed ? '校验或重新下载模型' : '下载 GGUF 模型'}
                                  disabled={Boolean(download) || Boolean(actionId)}
                                  onClick={() => void handleDownloadTranslateModel(model.id)}
                                >
                                  <Download size={15} aria-hidden="true" />
                                </button>
                              )
                            )}
                            {api?.importLiveAsrTranslateModel && (
                              <button
                                type="button"
                                className="icon-button"
                                aria-label={`本地导入 ${model.name}（点击选 .gguf 文件，右键选目录）`}
                                title="导入本地 .gguf 文件（右键选择目录）"
                                disabled={Boolean(download) || Boolean(actionId)}
                                onClick={() => void handleImportTranslateModel(model.id, false)}
                                onContextMenu={event => {
                                  event.preventDefault();
                                  void handleImportTranslateModel(model.id, true);
                                }}
                              >
                                {actionId === `tr-model-import:${model.id}` ? (
                                  <LoaderCircle size={15} className="spinning" aria-hidden="true" />
                                ) : (
                                  <FolderInput size={15} aria-hidden="true" />
                                )}
                              </button>
                            )}
                            {installed && api?.deleteLiveAsrTranslateModel && (
                              <button
                                type="button"
                                className="icon-button live-asr-danger-btn"
                                aria-label={`删除 ${model.name}`}
                                title="删除已下载模型"
                                disabled={Boolean(download) || Boolean(actionId)}
                                onClick={() => setConfirmDeleteTranslateModel(model.id)}
                              >
                                <Trash2 size={15} aria-hidden="true" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                    {isDownloadingThis && renderDownloadBar(`正在下载 ${model.name}…`)}
                  </div>
                );
              })}
            </div>
          </div>
        </>
      ) : (
        <div className="setting-row live-asr-block-row">
          <div className="live-asr-api-form">
            <label>
              <span>API Base URL</span>
              <input
                type="url"
                className="organizer-input"
                aria-label="OpenAI 兼容 API Base URL"
                placeholder="https://api.openai.com/v1 或 http://127.0.0.1:11434/v1"
                value={draft.translateApiBaseUrl}
                onChange={e => setDraft(prev => ({ ...prev, translateApiBaseUrl: e.target.value }))}
                onBlur={() => void commit(draft)}
                disabled={busy || !api}
              />
            </label>
            <label>
              <span>API Key（仅存本机配置，绝不暴露给局域网或日志）</span>
              <div className="live-asr-secret-wrap">
                <input
                  type={showApiKey ? 'text' : 'password'}
                  className="organizer-input"
                  aria-label="OpenAI 兼容 API Key"
                  autoComplete="off"
                  placeholder="sk-..."
                  value={draft.translateApiKey}
                  onChange={e => setDraft(prev => ({ ...prev, translateApiKey: e.target.value }))}
                  onBlur={() => void commit(draft)}
                  disabled={busy || !api}
                />
                <button
                  type="button"
                  className="icon-button"
                  aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                  title={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                  onClick={() => setShowApiKey(prev => !prev)}
                >
                  {showApiKey ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
                </button>
              </div>
            </label>
            <label>
              <span>模型名称</span>
              <input
                type="text"
                className="organizer-input"
                aria-label="OpenAI 兼容模型名称"
                placeholder="gpt-4o-mini / deepseek-chat / qwen2.5:7b"
                value={draft.translateApiModel}
                onChange={e => setDraft(prev => ({ ...prev, translateApiModel: e.target.value }))}
                onBlur={() => void commit(draft)}
                disabled={busy || !api}
              />
            </label>
          </div>
        </div>
      )}

      <div className="setting-row">
        <div>
          <h3>推理设备</h3>
          <p>默认自动优先使用 NVIDIA CUDA；遇到显存不足时会自动降级精度重试。</p>
        </div>
        <SelectMenu
          label="推理设备"
          value={draft.device}
          options={DEVICE_OPTIONS}
          onChange={device => patchImmediate({ device: device as LiveAsrDevice })}
          disabled={busy || !api}
        />
      </div>

      <div className="setting-row">
        <div>
          <h3>双声道识别策略</h3>
          <p>针对双耳 ASMR 左右耳分别低语场景，默认拆分为左右声道各自识别后再按时间轴去重合并。</p>
        </div>
        <SelectMenu
          label="双声道识别策略"
          value={draft.channelMode}
          options={CHANNEL_MODE_OPTIONS}
          onChange={mode => patchImmediate({ channelMode: mode as LiveAsrChannelMode })}
          disabled={busy || !api}
        />
      </div>

      <div className="setting-row">
        <div>
          <h3>预读调度模式</h3>
          <p>跳播时优先处理播放位置，整轨模式会继续补齐当前音轨的空白区间。</p>
        </div>
        <SelectMenu
          label="预读调度模式"
          value={draft.preloadMode}
          options={PRELOAD_MODE_OPTIONS}
          onChange={mode => patchImmediate({ preloadMode: mode as LiveAsrPreloadMode })}
          disabled={busy || !api}
        />
      </div>

      <div className="setting-row">
        <div>
          <h3>空闲自动释放显存</h3>
          <p>整轨完成且没有其他任务时立即释放。停止收听或预读暂歇时按下方时间释放。</p>
        </div>
        <SelectMenu
          label="空闲自动释放显存"
          value={String(draft.idleUnloadMinutes)}
          options={idleUnloadOptions}
          onChange={minutesStr => patchImmediate({ idleUnloadMinutes: Number(minutesStr) })}
          disabled={busy || !api}
        />
      </div>

      <details className="organizer-advanced">
        <summary>ASMR 轻声与 VAD 声学参数</summary>
        <div className="live-asr-advanced-bar">
          <span className="muted">默认已针对轻声、气声与长停顿放宽 VAD 过滤阈值；仅在漏词或误识别呼吸声时微调。</span>
          <button
            type="button"
            className="icon-button"
            aria-label="恢复 ASMR 默认声学参数"
            title="恢复默认声学参数"
            disabled={busy || !api}
            onClick={() => patchImmediate({
              vadThreshold: defaultLiveAsr.vadThreshold,
              vadSpeechPadMs: defaultLiveAsr.vadSpeechPadMs,
              vadMinSilenceMs: defaultLiveAsr.vadMinSilenceMs,
              noSpeechThreshold: defaultLiveAsr.noSpeechThreshold,
            })}
          >
            <RotateCcw size={14} aria-hidden="true" />
          </button>
        </div>
        <div className="organizer-grid">
          <label>
            <span>VAD 灵敏度阈值 (0.10 - 0.80)</span>
            <input
              type="number"
              min={0.1}
              max={0.8}
              step={0.02}
              value={draft.vadThreshold}
              onChange={e => setDraft(prev => ({ ...prev, vadThreshold: Number(e.target.value) }))}
              onBlur={() => void commit(draft)}
              disabled={busy || !api}
            />
          </label>
          <label>
            <span>无语音过滤阈值 (0.30 - 0.98)</span>
            <input
              type="number"
              min={0.3}
              max={0.98}
              step={0.02}
              value={draft.noSpeechThreshold}
              onChange={e => setDraft(prev => ({ ...prev, noSpeechThreshold: Number(e.target.value) }))}
              onBlur={() => void commit(draft)}
              disabled={busy || !api}
            />
          </label>
          <label>
            <span>语音前后缓冲 (ms, 100 - 1500)</span>
            <input
              type="number"
              min={100}
              max={1500}
              step={50}
              value={draft.vadSpeechPadMs}
              onChange={e => setDraft(prev => ({ ...prev, vadSpeechPadMs: Number(e.target.value) }))}
              onBlur={() => void commit(draft)}
              disabled={busy || !api}
            />
          </label>
          <label>
            <span>最短静音切分 (ms, 200 - 3000)</span>
            <input
              type="number"
              min={200}
              max={3000}
              step={100}
              value={draft.vadMinSilenceMs}
              onChange={e => setDraft(prev => ({ ...prev, vadMinSilenceMs: Number(e.target.value) }))}
              onBlur={() => void commit(draft)}
              disabled={busy || !api}
            />
          </label>
        </div>
      </details>

      <div className="setting-row">
        <div className="organizer-grow">
          <h3>运行时、模型与缓存存储目录</h3>
          <p className="live-asr-path-line">
            <HardDrive size={13} aria-hidden="true" />
            <span>{storageRoot}</span>
          </p>
          <p>
            {isCustomStorage
              ? '当前为自定义外部目录：卸载音境时不会自动删除该目录中的模型与运行时文件，请按需手动清理。'
              : '默认存放在应用数据目录内，卸载音境时会随软件一并清理；如需转移至其他磁盘可指定自定义外部目录。'}
          </p>
        </div>
        <div className="live-asr-icon-actions">
          {api?.pickLiveAsrStorageDir && (
            <button
              type="button"
              className="icon-button"
              aria-label="选择自定义外部存储目录"
              title="选择自定义外部存储目录"
              disabled={busy}
              onClick={() => void handlePickStorageDir()}
            >
              <FolderInput size={15} aria-hidden="true" />
            </button>
          )}
          {draft.customStorageDir && (
            <button
              type="button"
              className="icon-button"
              aria-label="恢复默认存储目录"
              title="恢复默认应用数据目录"
              disabled={busy}
              onClick={() => patchImmediate({ customStorageDir: '' })}
            >
              <RotateCcw size={15} aria-hidden="true" />
            </button>
          )}
          {api?.openLiveAsrFolder && (
            <button
              type="button"
              className="icon-button"
              aria-label="打开存储目录"
              title="在资源管理器中打开目录"
              onClick={() => void handleOpenFolder('root')}
            >
              <FolderOpen size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="setting-row">
        <div>
          <h3>自动保存到音轨旁</h3>
          <p>分段保存进度与原文 SRT，有译文后另存译文和双语 SRT。只读目录仍使用应用缓存。</p>
        </div>
        <button
          type="button"
          role="switch"
          className={`toggle-switch ${draft.saveBesideAudio ? 'is-on' : ''}`}
          aria-checked={draft.saveBesideAudio}
          aria-label="自动保存到音轨旁"
          disabled={busy || !api}
          onClick={() => patchImmediate({ saveBesideAudio: !draft.saveBesideAudio })}
        >
          <span className="toggle-thumb" />
        </button>
      </div>

      <div className="setting-row">
        <div>
          <h3>实时字幕缓存</h3>
          <p>
            重听时只补缺失的片段和译文。清空应用缓存会保留作品目录中的字幕与进度。
            {typeof cacheCount === 'number'
              ? ` 当前已缓存 ${cacheCount} 份${formatBytes(status?.storage?.cacheBytes) ? `（${formatBytes(status?.storage?.cacheBytes)}）` : ''}。`
              : ''}
          </p>
        </div>
        <div className="live-asr-icon-actions">
          {api?.openLiveAsrFolder && (
            <button
              type="button"
              className="icon-button"
              aria-label="打开字幕缓存目录"
              title="打开字幕缓存目录"
              onClick={() => void handleOpenFolder('cache')}
            >
              <FolderOpen size={15} aria-hidden="true" />
            </button>
          )}
          {api?.clearLiveAsrCache && (
            <button
              type="button"
              className="icon-button live-asr-danger-btn"
              aria-label="清空实时字幕缓存"
              title="清空实时字幕缓存"
              disabled={Boolean(actionId)}
              onClick={() => void handleClearCache()}
            >
              {actionId === 'clear-cache' ? (
                <LoaderCircle size={15} className="spinning" aria-hidden="true" />
              ) : (
                <Trash2 size={15} aria-hidden="true" />
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
