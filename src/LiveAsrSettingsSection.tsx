import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Cpu,
  Download,
  FolderInput,
  FolderOpen,
  HardDrive,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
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
  LiveAsrPreloadMode,
  LiveAsrSettings,
  LiveAsrStatus,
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

const IDLE_UNLOAD_OPTIONS = [
  { value: '0', label: '不自动释放' },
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

const SIDECAR_LABELS: Record<string, string> = {
  stopped: '已停止',
  starting: '启动中',
  idle: '待命中',
  loading: '加载模型中',
  running: '识别中',
  busy: '识别中',
  error: '运行异常',
  'circuit-open': '已熔断保护',
};

function formatBytes(bytes?: number) {
  if (!Number.isFinite(bytes) || !bytes || bytes <= 0) return '';
  if (bytes >= 1024 ** 3) return `${(bytes / (1024 ** 3)).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / (1024 ** 2)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatVram(vramMb?: number) {
  if (!Number.isFinite(vramMb) || !vramMb || vramMb <= 0) return '';
  return `${(vramMb / 1024).toFixed(1)} GB`;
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
  onRefreshStatus: () => Promise<LiveAsrStatus | null>;
  onStatusChange: (next: LiveAsrStatus) => void;
  notify: (message: unknown) => void;
}

export default function LiveAsrSettingsSection({
  api,
  value,
  status,
  onSave,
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

  const hardware = probedHardware || status?.hardware || null;
  const download = status?.download?.active ? status.download : null;
  const runtimeReady = Boolean(status?.runtimeReady ?? status?.runtime?.ready ?? status?.runtime?.installed);
  const sidecarState = status?.sidecarState || 'stopped';
  const sidecarLabel = SIDECAR_LABELS[sidecarState] || sidecarState;
  const fallbackNotice = status?.fallbackNotice || status?.degradedNotice || '';
  const storageRoot = draft.customStorageDir || status?.storage?.baseDir || status?.storage?.rootDir || status?.storageDir || '默认应用数据目录/live-asr';
  const isCustomStorage = Boolean(draft.customStorageDir || status?.storage?.isCustom || status?.isCustomStorage);
  const cacheCount = status?.storage?.cacheCount ?? status?.storage?.cacheFiles;
  const canUnload = Boolean(
    api?.unloadLiveAsrModel && (status?.modelLoaded || status?.loadedModelId || ['idle', 'running', 'busy', 'loading'].includes(sidecarState)),
  );
  const idleUnloadOptions = useMemo(() => {
    const cur = String(draft.idleUnloadMinutes);
    if (IDLE_UNLOAD_OPTIONS.some(opt => opt.value === cur)) return IDLE_UNLOAD_OPTIONS;
    return [...IDLE_UNLOAD_OPTIONS, { value: cur, label: `空闲 ${draft.idleUnloadMinutes} 分钟` }]
      .sort((a, b) => Number(a.value) - Number(b.value));
  }, [draft.idleUnloadMinutes]);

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
      notify('已刷新本地显卡与推理运行时状态');
    } catch (error) {
      notify(formatIpcError(error));
    } finally {
      setProbing(false);
    }
  };

  const handleUnload = async () => {
    if (!api?.unloadLiveAsrModel || actionId) return;
    setActionId('unload');
    try {
      const res = await api.unloadLiveAsrModel();
      if (res && typeof res === 'object' && 'sidecarState' in res) onStatusChange(res as LiveAsrStatus);
      else await onRefreshStatus();
      notify('已卸载模型并释放显存');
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
      notify('便携推理运行时已就绪');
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
        notify('已从本地目录导入便携推理运行时');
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
      notify('模型下载并校验完成');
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
        notify('已从本地目录导入模型文件');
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
      notify('已删除本地模型文件');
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

  const handleOpenFolder = async (target: 'root' | 'runtime' | 'models' | 'cache') => {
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
      notify('已清空本地实时字幕缓存');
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

  return (
    <div id="live-asr-settings" className="live-asr-section">
      <h2>本地实时字幕</h2>

      <div className="live-asr-status-card">
        <div className="live-asr-status-head">
          <div className="live-asr-status-title">
            <Cpu size={18} aria-hidden="true" />
            <div>
              <strong>{hardware?.gpuName || status?.hardwareSummary || '本地推理环境'}</strong>
              <p>
                {hardware ? (
                  hardware.hasNvidia
                    ? [
                      formatVram(hardware.vramMb) ? `显存 ${formatVram(hardware.vramMb)}` : '',
                      hardware.driverVersion ? `驱动 ${hardware.driverVersion}` : '',
                      hardware.recommendedComputeType ? `建议 ${hardware.recommendedComputeType}` : '',
                    ].filter(Boolean).join(' · ')
                    : (hardware.summary || '未检测到 NVIDIA 显卡，将回退 CPU 推理')
                ) : (
                  '点击右侧刷新按钮检测本机显卡与显存信息'
                )}
              </p>
            </div>
          </div>
          <div className="live-asr-icon-actions">
            <span className={`live-asr-state-pill is-${sidecarState}`}>
              <i aria-hidden="true" />
              {sidecarLabel}
            </span>
            {api?.unloadLiveAsrModel && (
              <button
                type="button"
                className="icon-button"
                aria-label="释放显存（卸载常驻模型）"
                title="释放显存（卸载常驻模型）"
                disabled={!canUnload || Boolean(actionId)}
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

        {(status?.activeDevice || status?.loadedModelId || status?.hostMode) && (
          <div className="live-asr-status-meta">
            {status.loadedModelId && <span className="small-badge">已加载 {status.loadedModelId}</span>}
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
        {status?.error && (
          <p className="live-asr-notice is-error">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{status.error}</span>
          </p>
        )}
      </div>

      <div className="setting-row">
        <div>
          <h3>启用本地实时字幕</h3>
          <p>在无外挂字幕时使用本机显卡实时识别语音并同步桌面歌词；播放器底栏提供一键开关随时启停以节省显存。</p>
        </div>
        <button
          type="button"
          role="switch"
          className={`toggle-switch ${draft.enabled ? 'is-on' : ''}`}
          aria-checked={draft.enabled}
          aria-label="启用本地实时字幕"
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
          <p>已配对手机在局域网听歌且无外挂字幕时，可借用电脑端共享识别引擎同步实时字幕与悬浮歌词。</p>
        </div>
        <button
          type="button"
          role="switch"
          className={`toggle-switch ${draft.allowLanClients ? 'is-on' : ''}`}
          aria-checked={draft.allowLanClients}
          aria-label="允许已配对手机调用本机显卡"
          disabled={busy || !api || !draft.enabled}
          onClick={() => patchImmediate({ allowLanClients: !draft.allowLanClients })}
        >
          <span className="toggle-thumb" />
        </button>
      </div>

      <div className="setting-row live-asr-block-row">
        <div className="live-asr-block-head">
          <div>
            <h3>便携推理运行时（CUDA / CPU）</h3>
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
                aria-label="取消下载便携运行时"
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
                  aria-label={runtimeReady ? '重新下载或校验便携运行时' : '一键下载便携运行时'}
                  title={runtimeReady ? '重新下载或校验便携运行时' : '一键下载便携运行时'}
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
                aria-label="本地导入便携运行时目录"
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
                aria-label="打开运行时目录"
                title="打开运行时目录"
                onClick={() => void handleOpenFolder('runtime')}
              >
                <FolderOpen size={15} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        {downloadingRuntime && renderDownloadBar('正在下载便携推理运行时…')}
      </div>

      <div className="setting-row">
        <div>
          <h3>模型下载源</h3>
          <p>下载模型权重时优先使用所选源站；国内网络推荐切换至 hf-mirror 镜像。</p>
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
            <h3>识别模型管理</h3>
            <p>支持多模型按需下载、离线目录导入与切换；默认推荐 Anime Whisper FP16（8 GB 显存可选 INT8）。</p>
          </div>
          {api?.openLiveAsrFolder && (
            <button
              type="button"
              className="icon-button"
              aria-label="打开模型目录"
              title="打开模型目录"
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
                    aria-label={`选择模型 ${model.name}`}
                    title={`切换为 ${model.name}`}
                    className={`live-asr-model-pick ${selected ? 'is-selected' : ''}`}
                    disabled={busy || !api}
                    onClick={() => patchImmediate({ modelId: model.id })}
                  >
                    <span className="live-asr-radio-dot">{selected && <Check size={11} aria-hidden="true" />}</span>
                    <span className="live-asr-model-copy">
                      <strong>
                        {model.name}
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
          <p>整轨补全会在播放期间持续将整条音轨识别入缓存，支持像外挂字幕一样任意上下跳转；拖动进度条始终 P0 抢占优先算目标位置。</p>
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
          <p>停止收听或全部轨识别完毕并空闲超过设定时间后自动卸载常驻模型，归还显卡显存。</p>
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
          <h3>实时字幕缓存</h3>
          <p>
            识别结果按音频指纹与声道策略独立缓存，二次收听同音轨秒开，绝不写入原作品目录。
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
