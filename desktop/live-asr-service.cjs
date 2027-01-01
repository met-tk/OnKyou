'use strict';

const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { plainPath } = require('./storage.cjs');
const {
  DEFAULT_LIVE_ASR_SETTINGS,
  sanitizeLiveAsrSettings,
  getLiveAsrModel,
} = require('./live-asr-manifest.cjs');
const {
  atomicReplaceFile,
  computeAudioFingerprint,
  buildCacheKey,
  formatSrt,
  readCacheEntry,
  getCacheDirStats,
  clearCacheDir,
} = require('./live-asr-cache.cjs');
const { LiveAsrManager } = require('./live-asr-manager.cjs');
const { LiveAsrTranslatorManager } = require('./live-asr-translator.cjs');
const { LiveAsrScheduler } = require('./live-asr-scheduler.cjs');

const ILLEGAL_FILENAME_RE = /[<>:"/\\|?*\x00-\x1f]/g;

function sanitizeSrtFileName(trackName) {
  const base = path.basename(String(trackName || 'subtitle')).replace(/\.[^.]+$/, '');
  const cleaned = base.replace(ILLEGAL_FILENAME_RE, '_').replace(/[. ]+$/, '').trim();
  return `${cleaned || 'subtitle'}.srt`;
}

function isInsideDir(parentDir, targetPath) {
  const parent = path.resolve(parentDir);
  const target = path.resolve(targetPath);
  const rel = path.relative(parent, target);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function createFfprobeDurationResolver(ffprobePath, execFileImpl = execFile) {
  const cache = new Map();
  return async audioPath => {
    const resolved = path.resolve(audioPath);
    const stat = await fsp.stat(resolved).catch(() => null);
    if (!stat || !stat.isFile()) return 0;
    const cacheKey = `${resolved}\0${stat.size}\0${stat.mtimeMs}`;
    if (cache.has(cacheKey)) return cache.get(cacheKey);
    if (!ffprobePath || !fs.existsSync(ffprobePath)) return 0;

    const durationMs = await new Promise(resolve => {
      try {
        execFileImpl(
          ffprobePath,
          ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', resolved],
          { windowsHide: true, timeout: 8000, maxBuffer: 16 * 1024 },
          (error, stdout) => {
            if (error || typeof stdout !== 'string') {
              resolve(0);
              return;
            }
            const sec = Number(stdout.trim());
            resolve(Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : 0);
          }
        );
      } catch {
        resolve(0);
      }
    });

    if (durationMs > 0) {
      if (cache.size >= 512) {
        const oldest = cache.keys().next().value;
        if (oldest) cache.delete(oldest);
      }
      cache.set(cacheKey, durationMs);
    }
    return durationMs;
  };
}

class LiveAsrService {
  constructor({
    dataDir,
    getSettings,
    getAudioDurationMs,
    sidecarScript = path.join(__dirname, '..', 'sidecar', 'onkyou_asr_server.py'),
    ffmpegPath = path.join(__dirname, '..', 'tools', 'ffmpeg', 'ffmpeg.exe'),
    ffprobePath = path.join(__dirname, '..', 'tools', 'ffmpeg', 'ffprobe.exe'),
    fetch,
    logError = () => {},
    onUpdate = () => {},
    backend = null,
    translatorBackend = null,
    translateFetch,
    execFileImpl = execFile,
    extractZip,
    idleUnloadUnitMs,
    schedulerOptions = {},
  } = {}) {
    if (typeof dataDir !== 'string' || !dataDir.trim() || !path.isAbsolute(dataDir)) {
      throw new Error('LiveAsrService 需要有效的绝对路径 dataDir。');
    }

    this.dataDir = path.resolve(dataDir);
    this._externalGetSettings = typeof getSettings === 'function' ? getSettings : null;
    this._settings = sanitizeLiveAsrSettings(this._externalGetSettings ? this._externalGetSettings() : null, DEFAULT_LIVE_ASR_SETTINGS);
    this.logError = logError;
    this.onUpdate = onUpdate;
    this.disposed = false;

    const durationResolver = typeof getAudioDurationMs === 'function'
      ? getAudioDurationMs
      : createFfprobeDurationResolver(ffprobePath, execFileImpl);

    this.manager = new LiveAsrManager({
      dataDir: this.dataDir,
      customStorageDir: this._settings.customStorageDir,
      sidecarScript,
      ffmpegPath,
      fetch,
      backend,
      execFileImpl,
      extractZip,
      idleUnloadUnitMs,
      logError,
      onStateChange: info => {
        if (info.event === 'download' || info.event === 'download-error') {
          this._emitUpdate({
            type: 'download',
            download: info.download,
            error: info.error || info.download?.error || '',
          });
          return;
        }
        if (info.event === 'sidecar-crash' || info.event === 'cuda-oom-fallback' || info.event === 'unloaded') {
          this.getStatus()
            .then(status => this._emitUpdate({ type: 'status', status, error: info.error || '' }))
            .catch(() => {});
        }
      },
    });
    this.manager.setIdleUnloadMinutes(this._settings.idleUnloadMinutes);

    this.translator = new LiveAsrTranslatorManager({
      getExecutablePath: async () => {
        const info = await this.manager.inspectTranslateRuntime();
        return info.ready ? info.executablePath : null;
      },
      backend: translatorBackend,
      fetchImpl: typeof translateFetch === 'function' ? translateFetch : (typeof fetch === 'function' ? fetch : globalThis.fetch),
      idleUnloadUnitMs,
      logError,
      onStateChange: info => {
        if (info.event === 'translator-crash' || info.event === 'translator-error' || info.event === 'translator-unloaded') {
          this.getStatus()
            .then(status => this._emitUpdate({ type: 'status', status, error: info.error || '' }))
            .catch(() => {});
        }
      },
    });
    this.translator.setIdleUnloadMinutes(this._settings.idleUnloadMinutes);

    this.scheduler = new LiveAsrScheduler({
      manager: this.manager,
      translator: this.translator,
      canTranslate: async settings => this._isTranslateEngineReady(settings),
      getTranslateModelPath: async modelId => {
        const inspected = await this.manager.inspectTranslateModel(modelId);
        return inspected.modelFilePath || '';
      },
      getSettings: () => this.getCurrentSettings(),
      getStorageDir: () => this.getStoragePaths().baseDir,
      getAudioDurationMs: durationResolver,
      logError,
      onTrackUpdate: payload => {
        this._emitUpdate(payload);
      },
      ...schedulerOptions,
    });
  }

  async _isTranslateEngineReady(settings) {
    if (!settings?.translateEnabled) return false;
    if (settings.translateProvider === 'openai-compat') {
      return Boolean(settings.translateApiBaseUrl && settings.translateApiModel);
    }
    if (this.translator.injectedBackend) {
      return !this.translator.circuitOpen;
    }
    if (this.translator.circuitOpen) return false;
    const [rt, model] = await Promise.all([
      this.manager.inspectTranslateRuntime(),
      this.manager.inspectTranslateModel(settings.translateModelId),
    ]);
    return Boolean(rt.ready && model.ready);
  }

  getCurrentSettings() {
    if (this._externalGetSettings) {
      try {
        const latest = this._externalGetSettings();
        if (latest && typeof latest === 'object') {
          this._settings = sanitizeLiveAsrSettings(latest, this._settings);
          this.manager.setIdleUnloadMinutes(this._settings.idleUnloadMinutes);
          this.translator.setIdleUnloadMinutes(this._settings.idleUnloadMinutes);
          if (this._settings.customStorageDir !== this.manager.customStorageDir) {
            try { this.manager.setCustomStorageDir(this._settings.customStorageDir); } catch { /* ignore invalid external value */ }
          }
        }
      } catch { /* ignore */ }
    }
    return { ...this._settings };
  }

  _emitUpdate(event) {
    if (this.disposed) return;
    try {
      this.onUpdate(event);
    } catch { /* ignore listener errors */ }
  }

  getStoragePaths() {
    return this.manager.getStoragePaths();
  }

  async getStatus() {
    const settings = this.getCurrentSettings();
    const paths = this.getStoragePaths();
    const [runtime, models, translateRuntime, translateModels, cacheStats] = await Promise.all([
      this.manager.inspectRuntime(),
      this.manager.inspectAllModels(),
      this.manager.inspectTranslateRuntime(),
      this.manager.inspectAllTranslateModels(),
      getCacheDirStats(paths.baseDir).catch(() => ({ count: 0, totalBytes: 0 })),
    ]);

    const sidecar = this.manager.getSidecarSnapshot();
    const translatorStateObj = this.translator.getState();
    const activeModel = models.find(item => item.id === settings.modelId) || null;
    const activeTranslateModel = translateModels.find(item => item.id === settings.translateModelId) || null;

    const runtimeReady = Boolean(runtime.ready || this.manager.injectedBackend);
    const modelReady = Boolean(activeModel?.ready || this.manager.injectedBackend);
    const asrEngineReady = Boolean(runtimeReady && modelReady && sidecar.sidecarState !== 'circuit-open');
    const available = Boolean(settings.enabled && asrEngineReady);
    const lanAvailable = Boolean(settings.allowLanClients && asrEngineReady);

    const translateRuntimeReady = Boolean(translateRuntime.ready || this.translator.injectedBackend);
    const translateModelReady = Boolean(activeTranslateModel?.ready || this.translator.injectedBackend);
    const translateEngineReady = Boolean(
      settings.translateEnabled
      && (settings.translateProvider === 'openai-compat'
        ? Boolean(settings.translateApiBaseUrl && settings.translateApiModel)
        : (translateRuntimeReady && translateModelReady && translatorStateObj.translatorState !== 'circuit-open'))
    );
    const translateAvailable = Boolean(settings.enabled && translateEngineReady);
    const lanTranslateAvailable = Boolean(settings.allowLanClients && translateEngineReady);

    const hardware = this.manager.hardware;
    const recommendation = hardware?.recommendation || null;

    return {
      available,
      lanAvailable,
      enabled: settings.enabled,
      autoStartNoSubtitle: settings.autoStartNoSubtitle,
      allowLanClients: settings.allowLanClients,
      modelId: settings.modelId,
      modelSource: settings.modelSource,
      device: settings.device,
      channelMode: settings.channelMode,
      preloadMode: settings.preloadMode,
      runtimeReady,
      modelReady,
      runtime: {
        ready: runtimeReady,
        version: runtime.version,
        variant: runtime.variant,
        backend: runtime.backend,
        cuda: runtime.cuda,
        missingFiles: runtime.missingFiles,
        error: runtime.error,
      },
      models: models.map(model => ({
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
        ready: model.ready,
        sizeBytes: model.sizeBytes,
        missingFiles: model.missingFiles,
        active: model.id === settings.modelId,
      })),
      translateRuntimeReady,
      translateModelReady,
      translateAvailable,
      lanTranslateAvailable,
      translateRuntime: {
        ready: translateRuntimeReady,
        version: translateRuntime.version,
        variant: translateRuntime.variant,
        backend: translateRuntime.backend,
        cuda: translateRuntime.cuda,
        missingFiles: translateRuntime.missingFiles,
        error: translateRuntime.error,
      },
      translateModels: translateModels.map(model => ({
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
        ready: model.ready,
        sizeBytes: model.sizeBytes,
        missingFiles: model.missingFiles,
        active: model.id === settings.translateModelId,
      })),
      translatorState: translatorStateObj.translatorState,
      loadedTranslateModelId: translatorStateObj.loadedTranslateModelId,
      translatorFallbackNotice: translatorStateObj.fallbackNotice,
      translatorError: translatorStateObj.error,
      sidecarState: sidecar.sidecarState,
      loadedModelId: sidecar.loadedModelId,
      activeDevice: sidecar.activeDevice,
      activeComputeType: sidecar.activeComputeType,
      fallbackNotice: sidecar.fallbackNotice,
      hardware,
      hardwareSummary: hardware ? hardware.summary : '',
      recommendation,
      download: this.manager.getDownloadState(),
      storage: {
        baseDir: paths.baseDir,
        isCustom: paths.isCustom,
        customStorageDir: settings.customStorageDir,
        cacheCount: cacheStats.count,
        cacheBytes: cacheStats.totalBytes,
      },
      activeClients: this.scheduler.getActiveClientCount(),
      lanActiveClients: this.scheduler.getLanActiveClientCount(),
      activeTask: this.scheduler.getActiveTaskSummary(),
      error: sidecar.error || runtime.error || '',
      settings,
    };
  }

  // 供局域网接口直接返回的脱敏状态（严禁包含任何本机路径、API Key 或 API URL）。
  // 局域网可用性仅取决于 allowLanClients 独立授权与运行时/模型就绪，不受电脑端自身实时字幕开关阻断。
  async getLanStatus() {
    const status = await this.getStatus();
    return {
      available: Boolean(status.lanAvailable),
      enabled: Boolean(status.allowLanClients),
      desktopEnabled: Boolean(status.enabled),
      allowLanClients: Boolean(status.allowLanClients),
      runtimeReady: status.runtimeReady,
      modelReady: status.modelReady,
      modelId: status.modelId,
      sidecarState: status.sidecarState,
      hardwareSummary: status.hardwareSummary,
      translateEnabled: Boolean(status.settings.translateEnabled),
      translateAvailable: Boolean(status.lanTranslateAvailable),
      translateModelId: status.settings.translateProvider === 'local' ? status.settings.translateModelId : 'openai-compat',
      translatorState: status.translatorState,
      error: status.error,
    };
  }

  async probeHardware() {
    const hardware = await this.manager.probeHardware();
    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return hardware;
  }

  async applyRecommendedSettings({ enableTranslate } = {}) {
    const hardware = this.manager.hardware || await this.manager.probeHardware();
    const recommendation = hardware.recommendation;
    const patch = {
      ...recommendation.recommendedPatch,
    };
    if (typeof enableTranslate === 'boolean') {
      patch.translateEnabled = enableTranslate;
    }
    const status = await this.updateSettings(patch);
    return {
      applied: true,
      patch,
      recommendation,
      settings: status.settings,
      status,
    };
  }

  async updateSettings(nextSettings) {
    const prev = this.getCurrentSettings();
    const sanitized = sanitizeLiveAsrSettings(nextSettings, prev);

    // 校验自定义目录安全性后再提交。
    if (sanitized.customStorageDir !== prev.customStorageDir) {
      this.manager.setCustomStorageDir(sanitized.customStorageDir);
    }

    this._settings = sanitized;
    this.manager.setIdleUnloadMinutes(sanitized.idleUnloadMinutes);
    this.translator.setIdleUnloadMinutes(sanitized.idleUnloadMinutes);

    if (!sanitized.enabled && prev.enabled) {
      // 关闭电脑端开关仅停止桌面会话，不影响正在使用局域网实时字幕的已配对手机。
      const stoppedDesktop = await this.scheduler.stopClient('desktop');
      if (stoppedDesktop.activeClients === 0) {
        await this.scheduler.stopTranslation();
      }
    }
    if (!sanitized.allowLanClients && prev.allowLanClients) {
      await this.scheduler.stopClientsMatching(id => id.startsWith('lan:'));
      if (this.scheduler.getActiveClientCount() === 0) {
        await this.scheduler.stopTranslation();
        await this.manager.unload();
        await this.translator.unload();
      }
    }

    if (sanitized.customStorageDir !== prev.customStorageDir) {
      await this.scheduler.resetAllCaches();
      await this.manager.shutdown();
      await this.translator.shutdown();
    } else {
      if (sanitized.modelId !== prev.modelId || sanitized.device !== prev.device) {
        this.manager.resetCircuit();
        await this.scheduler.stopAll();
      }
      if (!sanitized.translateEnabled && prev.translateEnabled) {
        await this.scheduler.stopTranslation();
      } else if (
        sanitized.translateModelId !== prev.translateModelId
        || sanitized.translateProvider !== prev.translateProvider
        || sanitized.device !== prev.device
      ) {
        this.translator.resetCircuit();
        await this.scheduler.stopTranslation();
        await this.translator.unload();
      }
      if ((sanitized.enabled || sanitized.allowLanClients) && sanitized.translateEnabled) {
        this.scheduler.kickTranslation();
      }
    }

    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return status;
  }

  async focusTrack(req = {}) {
    const settings = this.getCurrentSettings();
    const clientId = typeof req.clientId === 'string' && req.clientId.trim() ? req.clientId.trim() : 'desktop';
    const isLanClient = clientId.startsWith('lan:');

    if (req.enabled === false) {
      if (req.unload === true) {
        await this.stopClient(clientId, { unload: true });
        return {
          sessionActive: false,
          trackKey: null,
          workId: req.workId ?? null,
          trackId: req.trackId ?? null,
          trackPath: req.trackPath ?? null,
          status: 'stopped',
          seq: 0,
          coveredRanges: [],
          durationMs: Math.max(0, Math.round(Number(req.durationMs) || 0)),
          bufferedUntilMs: 0,
          progressPct: 0,
          complete: false,
          error: '',
        };
      }
      return this.scheduler.focusTrack({ ...req, clientId, enabled: false });
    }

    if (isLanClient) {
      if (!settings.allowLanClients) {
        return {
          sessionActive: false,
          trackKey: null,
          workId: req.workId ?? null,
          trackId: req.trackId ?? null,
          trackPath: req.trackPath ?? null,
          status: 'forbidden',
          seq: 0,
          coveredRanges: [],
          durationMs: Math.max(0, Math.round(Number(req.durationMs) || 0)),
          bufferedUntilMs: 0,
          progressPct: 0,
          complete: false,
          error: '电脑端已关闭允许已配对手机调用本机显卡。',
        };
      }
    } else if (!settings.enabled) {
      return {
        sessionActive: false,
        trackKey: null,
        workId: req.workId ?? null,
        trackId: req.trackId ?? null,
        trackPath: req.trackPath ?? null,
        status: 'disabled',
        seq: 0,
        coveredRanges: [],
        durationMs: Math.max(0, Math.round(Number(req.durationMs) || 0)),
        bufferedUntilMs: 0,
        progressPct: 0,
        complete: false,
        error: '电脑端实时字幕开关已关闭。',
      };
    }

    const modelId = req.modelId && getLiveAsrModel(req.modelId) ? req.modelId : settings.modelId;
    const channelMode = req.channelMode || settings.channelMode;
    const entry = await this.scheduler.ensureTrackEntry({
      audioPath: req.audioPath,
      workId: req.workId ?? null,
      trackId: req.trackId ?? null,
      trackPath: req.trackPath ?? null,
      durationMs: req.durationMs,
      modelId,
      channelMode,
    });

    // 若磁盘已有完整缓存，即使当前 ASR 运行时未部署也可直接返回并支持补翻！
    if (!entry.complete && !this.manager.injectedBackend) {
      const [runtime, model] = await Promise.all([
        this.manager.inspectRuntime(),
        this.manager.inspectModel(modelId),
      ]);
      if (!runtime.ready || !model.ready) {
        const snap = this.scheduler.getTrackSnapshot(entry.trackKey, req.positionMs || 0);
        return {
          sessionActive: false,
          trackKey: snap.trackKey,
          workId: snap.workId,
          trackId: snap.trackId,
          trackPath: snap.trackPath,
          status: 'unavailable',
          seq: snap.seq,
          coveredRanges: snap.coveredRanges,
          durationMs: snap.durationMs,
          bufferedUntilMs: snap.bufferedUntilMs,
          progressPct: snap.progressPct,
          complete: snap.complete,
          modelId,
          channelMode,
          error: !runtime.ready ? '实时字幕运行环境尚未部署，请先在偏好设置中下载或导入。' : '所选语音识别模型尚未下载。',
        };
      }
    }

    if (this.manager.circuitOpen && req.seek) {
      this.manager.resetCircuit();
    }

    return this.scheduler.focusTrack({
      ...req,
      clientId,
      modelId,
      channelMode,
    });
  }

  async getTrackDelta(req = {}) {
    const afterSeq = Number.isFinite(Number(req.afterSeq)) ? Math.floor(Number(req.afterSeq)) : 0;
    const positionMs = Math.max(0, Math.round(Number(req.positionMs) || 0));
    let trackKey = typeof req.trackKey === 'string' && req.trackKey.trim() ? req.trackKey.trim() : null;

    if (!trackKey && req.audioPath) {
      const settings = this.getCurrentSettings();
      const modelId = req.modelId && getLiveAsrModel(req.modelId) ? req.modelId : settings.modelId;
      const channelMode = req.channelMode || settings.channelMode;
      const entry = await this.scheduler.ensureTrackEntry({
        audioPath: req.audioPath,
        workId: req.workId ?? null,
        trackId: req.trackId ?? null,
        trackPath: req.trackPath ?? null,
        durationMs: req.durationMs,
        modelId,
        channelMode,
      });
      trackKey = entry.trackKey;
    } else if (!trackKey && req.clientId) {
      trackKey = this.scheduler.getClientFocus(req.clientId)?.trackKey || null;
    }

    const delta = this.scheduler.getTrackDelta(trackKey, afterSeq, positionMs);
    if (req.lastTrackKey && delta.trackKey && req.lastTrackKey !== delta.trackKey && !delta.reset) {
      const full = this.scheduler.getTrackDelta(trackKey, -1, positionMs);
      return { ...full, reset: true };
    }
    return delta;
  }

  async stopClient(clientId = 'desktop', { unload = false } = {}) {
    const id = typeof clientId === 'string' && clientId.trim() ? clientId.trim() : 'desktop';
    const result = await this.scheduler.stopClient(id);
    if (unload && result.activeClients === 0) {
      await this.scheduler.stopTranslation();
      await this.manager.unload();
      await this.translator.unload();
    }
    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return result;
  }

  async unloadModel() {
    await this.scheduler.stopAll();
    await this.manager.unload();
    await this.translator.unload();
    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return status;
  }

  async unloadTranslateModel() {
    await this.scheduler.stopTranslation();
    await this.translator.unload();
    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return status;
  }

  async exportSrt({ audioPath, workDir, trackName, targetPath, cacheParams = {}, displayMode, includeTranslation } = {}) {
    const settings = this.getCurrentSettings();
    const modelId = cacheParams.modelId || settings.modelId;
    const channelMode = cacheParams.channelMode || settings.channelMode;

    let entry = null;
    if (cacheParams.trackKey) {
      const snap = this.scheduler.getTrackSnapshot(cacheParams.trackKey);
      if (snap.cues.length > 0) entry = snap;
    }
    if (!entry && audioPath) {
      const resolved = await this.scheduler.resolveTrackKey({ audioPath, modelId, channelMode });
      const snap = this.scheduler.getTrackSnapshot(resolved.trackKey);
      if (snap.cues.length > 0) {
        entry = snap;
      } else {
        const fingerprint = resolved.fingerprint || await computeAudioFingerprint(audioPath);
        const cacheKey = buildCacheKey({ fingerprint, modelId, channelMode });
        entry = await readCacheEntry(this.getStoragePaths().baseDir, cacheKey);
      }
    }

    if (!entry || !Array.isArray(entry.cues) || entry.cues.length === 0) {
      throw new Error('当前音轨尚无已生成的实时字幕可供导出。');
    }

    let finalPath = '';
    if (typeof targetPath === 'string' && targetPath.trim()) {
      if (!path.isAbsolute(targetPath.trim())) {
        throw new Error('导出字幕目标路径必须是绝对路径。');
      }
      finalPath = path.resolve(targetPath.trim());
      if (!/\.srt$/i.test(finalPath)) {
        finalPath = `${finalPath}.srt`;
      }
    } else if (typeof workDir === 'string' && workDir.trim()) {
      const safeWorkDir = path.resolve(workDir.trim());
      plainPath(safeWorkDir);
      const fileName = sanitizeSrtFileName(trackName || (audioPath ? path.basename(audioPath) : 'subtitle'));
      finalPath = path.join(safeWorkDir, fileName);
      if (!isInsideDir(safeWorkDir, finalPath)) {
        throw new Error('导出的字幕文件路径超出作品目录边界。');
      }
    } else {
      throw new Error('缺少导出 SRT 的目标路径或作品目录。');
    }

    plainPath(path.dirname(finalPath));
    plainPath(finalPath);

    const effectiveDisplayMode = displayMode
      || (includeTranslation === false ? 'original' : settings.subtitleDisplayMode || 'bilingual');
    const srtContent = formatSrt(entry.cues, { displayMode: effectiveDisplayMode });
    if (!srtContent) {
      throw new Error('当前音轨尚无有效字幕文本可供导出。');
    }

    await fsp.mkdir(path.dirname(finalPath), { recursive: true });
    const temp = `${finalPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      await fsp.writeFile(temp, srtContent, 'utf8');
      await atomicReplaceFile(temp, finalPath);
    } finally {
      await fsp.rm(temp, { force: true }).catch(() => {});
    }

    return {
      exported: true,
      canceled: false,
      path: finalPath,
      fileName: path.basename(finalPath),
      cueCount: entry.cues.length,
    };
  }

  async clearCache() {
    await this.scheduler.resetAllCaches();
    const result = await clearCacheDir(this.getStoragePaths().baseDir);
    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return { cleared: true, removedFiles: result.removedFiles };
  }

  async downloadRuntime(options = {}) {
    await this.manager.downloadRuntime(options);
    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return status;
  }

  async cancelDownload() {
    this.manager.cancelDownload();
    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return status;
  }

  async importRuntime(dirPath) {
    await this.manager.importRuntime(dirPath);
    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return status;
  }

  async downloadModel(modelId, options = {}) {
    const settings = this.getCurrentSettings();
    const source = options.source || settings.modelSource;
    await this.manager.downloadModel(modelId, { ...options, source });
    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return status;
  }

  async importModel(modelId, dirPath) {
    await this.manager.importModel(modelId, dirPath);
    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return status;
  }

  async deleteModel(modelId) {
    await this.manager.deleteModel(modelId);
    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return status;
  }

  async downloadTranslateRuntime(options = {}) {
    await this.manager.downloadTranslateRuntime({
      ...options,
      beforeSwap: async () => {
        await this.scheduler.stopTranslation();
        await this.translator.shutdown();
      },
    });
    this.translator.resetCircuit();
    if (this.getCurrentSettings().translateEnabled) this.scheduler.kickTranslation();
    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return status;
  }

  async importTranslateRuntime(dirPath) {
    await this.manager.importTranslateRuntime(dirPath, {
      beforeSwap: async () => {
        await this.scheduler.stopTranslation();
        await this.translator.shutdown();
      },
    });
    this.translator.resetCircuit();
    if (this.getCurrentSettings().translateEnabled) this.scheduler.kickTranslation();
    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return status;
  }

  async downloadTranslateModel(modelId, options = {}) {
    const settings = this.getCurrentSettings();
    const source = options.source || settings.modelSource;
    await this.manager.downloadTranslateModel(modelId, { ...options, source });
    if (settings.translateEnabled && settings.translateModelId === modelId) {
      this.scheduler.kickTranslation();
    }
    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return status;
  }

  async importTranslateModel(modelId, sourcePath) {
    await this.manager.importTranslateModel(modelId, sourcePath, {
      beforeSwap: async () => {
        if (this.translator.loadedTranslateModelId === modelId) {
          await this.scheduler.stopTranslation();
          await this.translator.unload();
        }
      },
    });
    const settings = this.getCurrentSettings();
    if (settings.translateEnabled && settings.translateModelId === modelId) {
      this.scheduler.kickTranslation();
    }
    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return status;
  }

  async deleteTranslateModel(modelId) {
    await this.manager.deleteTranslateModel(modelId, {
      beforeDelete: async () => {
        if (this.translator.loadedTranslateModelId === modelId) {
          await this.scheduler.stopTranslation();
          await this.translator.unload();
        }
      },
    });
    const status = await this.getStatus();
    this._emitUpdate({ type: 'status', status });
    return status;
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    await this.scheduler.dispose();
    await this.manager.shutdown();
    await this.translator.shutdown();
  }
}

module.exports = {
  LiveAsrService,
  sanitizeSrtFileName,
};
