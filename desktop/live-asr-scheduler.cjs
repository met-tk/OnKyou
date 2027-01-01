'use strict';

const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { readTrackProgress, writeTrackSubtitles } = require('./live-asr-export.cjs');
const { LIVE_ASR_PRESET_VERSION } = require('./live-asr-manifest.cjs');
const {
  computeAudioFingerprint,
  buildCacheKey,
  mergeCoveredRanges,
  findMissingRanges,
  mergeSegmentCues,
  patchCueTranslations,
  calculateCoverageStats,
  createEmptyCacheEntry,
  snapshotCacheEntry,
  readCacheEntry,
  writeCacheEntry,
} = require('./live-asr-cache.cjs');

const DEFAULT_P0_WINDOW_MS = 15_000;
const DEFAULT_P1_WINDOW_MS = 20_000;
const DEFAULT_OVERLAP_MS = 2_500;
const DEFAULT_LOOKAHEAD_MS = 90_000;
const DEFAULT_MIN_GAP_MS = 1;
const DEFAULT_MAX_CACHED_TRACKS = 32;
const DEFAULT_TRACK_ERROR_COOLDOWN_MS = 5_000;

// 两台电脑可能分别听过同一音轨的不同部分。合并覆盖区间，并保留已翻译的定稿句。
function mergeTrackProgress(cached, local) {
  if (!cached || !local) return cached || local;
  const [base, other] = local.seq > cached.seq ? [local, cached] : [cached, local];
  const byTime = new Map(base.cues.map(cue => [JSON.stringify([cue.startMs, cue.endMs, cue.text]), cue]));
  const additions = [];
  const translations = [];
  for (const cue of other.cues) {
    const known = byTime.get(JSON.stringify([cue.startMs, cue.endMs, cue.text]));
    if (!known) additions.push(cue);
    else if (!known.translatedText && cue.translatedText) {
      translations.push({ id: known.id, translatedText: cue.translatedText });
    }
  }
  if (additions.length) {
    const merged = mergeSegmentCues(base.cues, additions, base.seq + 1);
    base.cues = merged.cues;
    base.seq = merged.nextSeq - 1;
  }
  if (translations.length) patchCueTranslations(base, translations);
  base.coveredRanges = mergeCoveredRanges([...base.coveredRanges, ...other.coveredRanges]);
  base.durationMs = base.durationMs || other.durationMs;
  return base;
}

class LiveAsrScheduler {
  constructor({
    manager,
    translator = null,
    canTranslate = async () => false,
    getTranslateModelPath = async () => '',
    getSettings,
    getStorageDir,
    getAudioDurationMs = async () => 0,
    onTrackUpdate = () => {},
    logError = () => {},
    p0WindowMs = DEFAULT_P0_WINDOW_MS,
    p1WindowMs = DEFAULT_P1_WINDOW_MS,
    overlapMs = DEFAULT_OVERLAP_MS,
    lookaheadMs = DEFAULT_LOOKAHEAD_MS,
    minGapMs = DEFAULT_MIN_GAP_MS,
    maxCachedTracks = DEFAULT_MAX_CACHED_TRACKS,
    trackErrorCooldownMs = DEFAULT_TRACK_ERROR_COOLDOWN_MS,
    translateBatchSize = 4,
    translateContextLines = 3,
    // 预留调度策略开关：当前默认 'priority'（P0/P1 两级抢占），
    // 未来多端并发扩展可无缝接入 'edf'（Earliest Deadline First，按各客户端播放截止时间 deadlineMs 动态排序）。
    schedulingPolicy = 'priority',
  }) {
    this.manager = manager;
    this.translator = translator;
    this.canTranslate = canTranslate;
    this.getTranslateModelPath = getTranslateModelPath;
    this.getSettings = getSettings;
    this.getStorageDir = getStorageDir;
    this.getAudioDurationMs = getAudioDurationMs;
    this.onTrackUpdate = onTrackUpdate;
    this.logError = logError;

    this.p0WindowMs = p0WindowMs;
    this.p1WindowMs = p1WindowMs;
    this.overlapMs = overlapMs;
    this.lookaheadMs = lookaheadMs;
    this.minGapMs = minGapMs;
    this.maxCachedTracks = maxCachedTracks;
    this.trackErrorCooldownMs = trackErrorCooldownMs;
    this.translateBatchSize = Math.max(1, Math.min(8, Math.round(translateBatchSize)));
    this.translateContextLines = Math.max(0, Math.min(5, Math.round(translateContextLines)));
    this.schedulingPolicy = schedulingPolicy;

    this.clients = new Map();       // clientId -> ClientFocus
    this.tracks = new Map();        // trackKey (cacheKey) -> TrackEntry
    this.fingerprintCache = new Map(); // audioPath -> { signature, fingerprint }
    this.pendingLoads = new Map();
    this.pendingSaves = new Map();
    this.trackRetryAfter = new Map();  // trackKey -> timestamp
    this.translateRetryAfter = new Map(); // trackKey -> timestamp

    this.runningJob = null;
    this.loopPromise = null;
    this.loopRunning = false;
    this.wakeNeeded = false;

    this.activeTranslateJob = null;
    this.translateLoopPromise = null;
    this.translateLoopRunning = false;
    this.translateWakeNeeded = false;

    this.disposed = false;
    this._seekClock = 0;
  }

  _nextLogicalClock() {
    const now = Date.now();
    this._seekClock = now > this._seekClock ? now : this._seekClock + 1;
    return this._seekClock;
  }

  _normalizeAudioPath(audioPath) {
    if (typeof audioPath !== 'string' || !audioPath.trim()) {
      throw new Error('缺少有效的音频文件路径。');
    }
    return path.resolve(audioPath.trim());
  }

  async _resolveFingerprint(audioPath) {
    const normalized = this._normalizeAudioPath(audioPath);
    const stat = await fsp.stat(normalized);
    const signature = [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino].join(':');
    const cached = this.fingerprintCache.get(normalized);
    if (cached?.signature === signature) return cached.fingerprint;
    const fp = await computeAudioFingerprint(normalized);
    if (this.fingerprintCache.size >= 256) {
      const oldestKey = this.fingerprintCache.keys().next().value;
      if (oldestKey) this.fingerprintCache.delete(oldestKey);
    }
    this.fingerprintCache.set(normalized, { signature, fingerprint: fp });
    return fp;
  }

  async resolveTrackKey({ audioPath, modelId, channelMode, presetVersion = LIVE_ASR_PRESET_VERSION }) {
    const normalized = this._normalizeAudioPath(audioPath);
    const settings = this.getSettings();
    const effectiveModelId = modelId || settings.modelId;
    const effectiveChannelMode = channelMode || settings.channelMode;
    const fingerprint = await this._resolveFingerprint(normalized);
    const trackKey = buildCacheKey({
      fingerprint,
      modelId: effectiveModelId,
      channelMode: effectiveChannelMode,
      presetVersion,
    });
    return { trackKey, fingerprint, modelId: effectiveModelId, channelMode: effectiveChannelMode };
  }

  async _loadEntry(audioPath, resolved, durationMs) {
    const { trackKey, fingerprint, modelId, channelMode } = resolved;
    const [cached, local] = await Promise.all([
      readCacheEntry(this.getStorageDir(), trackKey).catch(() => null),
      readTrackProgress(audioPath, trackKey).catch(() => null),
    ]);
    const matches = row => row && row.fingerprint === fingerprint && row.modelId === modelId
      && row.channelMode === channelMode && row.presetVersion === LIVE_ASR_PRESET_VERSION;
    const persisted = mergeTrackProgress(matches(cached) ? cached : null, matches(local) ? local : null);
    let duration = Math.max(0, Math.round(Number(durationMs) || 0)) || persisted?.durationMs || 0;
    if (!duration) {
      const probed = await Promise.resolve(this.getAudioDurationMs(audioPath)).catch(() => 0);
      if (Number.isFinite(probed) && probed > 0) duration = Math.round(probed);
    }
    const entry = {
      ...(persisted || createEmptyCacheEntry({ cacheKey: trackKey, fingerprint, modelId, channelMode })),
      trackKey, audioPath, durationMs: duration,
      workId: null, trackId: null, trackPath: null,
      status: persisted?.coveredRanges.length || persisted?.cues.length ? 'ready' : 'idle',
      error: '',
      lastTouchedAt: Date.now(),
      savedPaths: new Set(),
    };
    // 旧版可能留下 complete 标志与实际覆盖范围不一致的记录，不能跳过空洞。
    entry.complete = duration > 0 && !findMissingRanges(entry.coveredRanges, 0, duration, this.minGapMs).length;
    if (entry.complete) entry.status = 'complete';
    this._storeTrackEntry(entry);
    return entry;
  }

  async ensureTrackEntry({ audioPath, workId = null, trackId = null, trackPath = null, durationMs = 0, modelId, channelMode }) {
    const normalized = this._normalizeAudioPath(audioPath);
    const resolved = await this.resolveTrackKey({ audioPath: normalized, modelId, channelMode });
    const { trackKey } = resolved;
    let entry = this.tracks.get(trackKey);
    if (!entry) {
      let loading = this.pendingLoads.get(trackKey);
      if (!loading) {
        loading = this._loadEntry(normalized, resolved, durationMs)
          .finally(() => this.pendingLoads.delete(trackKey));
        this.pendingLoads.set(trackKey, loading);
      }
      entry = await loading;
    }
    entry.audioPath = normalized;
    if (workId != null) entry.workId = workId;
    if (trackId != null) entry.trackId = trackId;
    if (trackPath != null) entry.trackPath = trackPath;
    if (Number.isFinite(durationMs) && durationMs > 0 && entry.durationMs <= 0) {
      entry.durationMs = Math.round(durationMs);
      entry.complete = !findMissingRanges(entry.coveredRanges, 0, entry.durationMs, this.minGapMs).length;
      if (entry.complete) entry.status = 'complete';
    }
    entry.lastTouchedAt = Date.now();
    return entry;
  }

  _persist(entry, audioPath = entry.audioPath) {
    const snapshot = snapshotCacheEntry(entry);
    const storageDir = this.getStorageDir();
    const paths = new Set([audioPath]);
    for (const client of this.clients.values()) {
      if (client.trackKey === entry.trackKey) paths.add(client.audioPath);
    }
    // 串行提交同一音轨的分段和补译，两个保存位置独立容错。
    const previous = this.pendingSaves.get(entry.trackKey) || Promise.resolve();
    const saving = previous.then(async () => {
      await writeCacheEntry(storageDir, snapshot).catch(err => this.logError('live-asr persist cache', err));
      if (this.getSettings().saveBesideAudio === false) return;
      for (const target of paths) {
        entry.savedPaths.add(target);
        try {
          await writeTrackSubtitles(target, snapshot);
        } catch (err) {
          this.logError('live-asr save beside audio', err);
        }
      }
    }).finally(() => {
      if (this.pendingSaves.get(entry.trackKey) === saving) this.pendingSaves.delete(entry.trackKey);
    });
    this.pendingSaves.set(entry.trackKey, saving);
    return saving;
  }

  async saveExistingProgress(entry, audioPath) {
    if (this.getSettings().saveBesideAudio === false || entry.savedPaths.has(audioPath)) return;
    if (!entry.cues.length && !entry.coveredRanges.length) return;
    // 旧版应用缓存、迁移过来的作品及相同音频的其他路径，在首次收听时补齐副本。
    entry.savedPaths.add(audioPath);
    await this._persist(entry, audioPath);
  }

  _storeTrackEntry(entry) {
    this.tracks.set(entry.trackKey, entry);
    if (this.tracks.size <= this.maxCachedTracks) return;

    const pinned = new Set();
    for (const client of this.clients.values()) pinned.add(client.trackKey);
    if (this.runningJob) pinned.add(this.runningJob.trackKey);
    if (this.activeTranslateJob) pinned.add(this.activeTranslateJob.trackKey);
    for (const key of this.pendingSaves.keys()) pinned.add(key);
    pinned.add(entry.trackKey);

    const candidates = [...this.tracks.values()]
      .filter(item => !pinned.has(item.trackKey))
      .sort((a, b) => (a.lastTouchedAt || 0) - (b.lastTouchedAt || 0));

    while (this.tracks.size > this.maxCachedTracks && candidates.length) {
      const victim = candidates.shift();
      this.tracks.delete(victim.trackKey);
    }
  }

  _buildTrackSnapshot(entry, anchorMs = 0) {
    if (!entry) {
      return {
        trackKey: null,
        workId: null,
        trackId: null,
        trackPath: null,
        status: 'idle',
        seq: 0,
        cues: [],
        coveredRanges: [],
        durationMs: 0,
        bufferedUntilMs: 0,
        progressPct: 0,
        complete: false,
        modelId: '',
        channelMode: '',
        error: '',
      };
    }
    const stats = calculateCoverageStats(entry.coveredRanges, entry.durationMs, anchorMs);
    const isRunningThis = this.runningJob && this.runningJob.trackKey === entry.trackKey;
    let status = entry.status;
    if (entry.complete) status = 'complete';
    else if (isRunningThis) status = 'running';
    else if (entry.error) status = 'error';
    else if (entry.cues.length > 0 || entry.coveredRanges.length > 0) status = 'ready';

    return {
      trackKey: entry.trackKey,
      workId: entry.workId ?? null,
      trackId: entry.trackId ?? null,
      trackPath: entry.trackPath ?? null,
      status,
      seq: entry.seq,
      cues: entry.cues.slice(),
      coveredRanges: entry.coveredRanges.map(range => [range[0], range[1]]),
      durationMs: entry.durationMs,
      bufferedUntilMs: stats.bufferedUntilMs,
      progressPct: entry.complete ? 100 : stats.progressPct,
      complete: Boolean(entry.complete),
      modelId: entry.modelId,
      channelMode: entry.channelMode,
      error: entry.error || '',
    };
  }

  getTrackSnapshot(trackKey, anchorMs = 0) {
    const entry = this.tracks.get(trackKey) || null;
    return this._buildTrackSnapshot(entry, anchorMs);
  }

  getTrackDelta(trackKey, afterSeq = 0, anchorMs = 0) {
    const entry = this.tracks.get(trackKey) || null;
    if (!entry) {
      return {
        trackKey: trackKey || null,
        workId: null,
        trackId: null,
        trackPath: null,
        status: 'idle',
        seq: 0,
        reset: false,
        cues: [],
        coveredRanges: [],
        durationMs: 0,
        bufferedUntilMs: 0,
        progressPct: 0,
        complete: false,
        error: '',
      };
    }
    const snap = this._buildTrackSnapshot(entry, anchorMs);
    const requestedSeq = Number.isFinite(Number(afterSeq)) ? Math.floor(Number(afterSeq)) : 0;
    const reset = requestedSeq < 0 || requestedSeq > entry.seq;
    const cues = reset
      ? entry.cues.slice()
      : entry.cues.filter(cue => cue.seq > requestedSeq);

    return {
      trackKey: snap.trackKey,
      workId: snap.workId,
      trackId: snap.trackId,
      trackPath: snap.trackPath,
      status: snap.status,
      seq: snap.seq,
      reset,
      cues,
      coveredRanges: snap.coveredRanges,
      durationMs: snap.durationMs,
      bufferedUntilMs: snap.bufferedUntilMs,
      progressPct: snap.progressPct,
      complete: snap.complete,
      error: snap.error,
    };
  }

  getActiveClientCount() {
    return this.clients.size;
  }

  getLanActiveClientCount() {
    let count = 0;
    for (const id of this.clients.keys()) {
      if (id.startsWith('lan:')) count += 1;
    }
    return count;
  }

  getActiveTaskSummary() {
    if (!this.runningJob) return null;
    return {
      priority: this.runningJob.priority,
      trackKey: this.runningJob.trackKey,
      clientId: this.runningJob.clientId,
      startMs: this.runningJob.chunkStart,
      endMs: this.runningJob.chunkEnd,
      deadlineMs: this.runningJob.deadlineMs,
      schedulingPolicy: this.runningJob.schedulingPolicy,
    };
  }

  getClientFocus(clientId) {
    return this.clients.get(clientId) || null;
  }

  async focusTrack(req = {}, loadedEntry = null) {
    if (this.disposed) {
      throw new Error('实时字幕调度器已停止。');
    }
    const clientId = typeof req.clientId === 'string' && req.clientId.trim() ? req.clientId.trim() : 'desktop';
    if (req.enabled === false) {
      await this.stopClient(clientId);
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

    const entry = loadedEntry || await this.ensureTrackEntry({
      audioPath: req.audioPath,
      workId: req.workId ?? null,
      trackId: req.trackId ?? null,
      trackPath: req.trackPath ?? null,
      durationMs: req.durationMs,
      modelId: req.modelId,
      channelMode: req.channelMode,
    });

    const audioPath = this._normalizeAudioPath(req.audioPath);
    await this.saveExistingProgress(entry, audioPath);
    const prevClient = this.clients.get(clientId);
    const positionMs = Math.max(0, Math.round(Number(req.positionMs) || 0));
    const playing = req.playing !== false;
    const isNewTrack = !prevClient || prevClient.trackKey !== entry.trackKey;
    const jumped = req.seek === undefined && prevClient && !isNewTrack && Math.abs(positionMs - prevClient.positionMs) >= 2000;
    const isSeek = Boolean(req.seek || isNewTrack || jumped);
    const now = this._nextLogicalClock();

    const focus = {
      clientId,
      trackKey: entry.trackKey,
      audioPath,
      workId: entry.workId,
      trackId: entry.trackId,
      trackPath: entry.trackPath,
      modelId: entry.modelId,
      channelMode: entry.channelMode,
      positionMs,
      playing,
      lastSeekAt: isSeek ? now : (prevClient?.lastSeekAt || now),
      lastFocusAt: now,
    };
    this.clients.set(clientId, focus);
    if (isNewTrack || req.seek) {
      this.trackRetryAfter.delete(entry.trackKey);
      this.translateRetryAfter.delete(entry.trackKey);
    }
    if (entry.error && !this._isTrackInCooldown(entry.trackKey, Date.now())) {
      entry.error = '';
      entry.status = entry.complete ? 'complete' : 'queued';
    } else if (!entry.complete && entry.status === 'idle') {
      entry.status = 'queued';
    }

    await this._preemptIfNeeded(focus, entry, isSeek);
    this._preemptTranslationIfNeeded(focus, entry, isSeek);
    this._kickLoop();
    this.kickTranslation();

    const snap = this._buildTrackSnapshot(entry, positionMs);
    return {
      sessionActive: true,
      trackKey: snap.trackKey,
      workId: snap.workId,
      trackId: snap.trackId,
      trackPath: snap.trackPath,
      status: snap.status,
      seq: snap.seq,
      coveredRanges: snap.coveredRanges,
      durationMs: snap.durationMs,
      bufferedUntilMs: snap.bufferedUntilMs,
      progressPct: snap.progressPct,
      complete: snap.complete,
      modelId: snap.modelId,
      channelMode: snap.channelMode,
      error: snap.error,
    };
  }

  async _preemptIfNeeded(focus, entry, isSeek) {
    const running = this.runningJob;
    if (!running || running.preempted) return;

    const pos = entry.durationMs > 0 ? Math.min(focus.positionMs, entry.durationMs) : focus.positionMs;
    const targetEnd = entry.durationMs > 0 ? Math.min(entry.durationMs, pos + this.p0WindowMs) : pos + this.p0WindowMs;
    const needsP0 = !entry.complete && findMissingRanges(entry.coveredRanges, pos, targetEnd, this.minGapMs).length > 0;

    let shouldCancel = ![...this.clients.values()].some(client => client.trackKey === running.trackKey);
    if (!shouldCancel && running.priority === 'P1' && needsP0) {
      const sameRange = running.trackKey === entry.trackKey
        && pos >= running.chunkStart - 1000
        && pos < running.chunkEnd;
      if (!sameRange) shouldCancel = true;
    } else if (!shouldCancel && running.priority === 'P0' && isSeek && needsP0) {
      const sameRange = running.trackKey === entry.trackKey
        && pos >= running.chunkStart - 1000
        && pos <= running.chunkEnd - 2000;
      if (!sameRange) shouldCancel = true;
    }

    if (shouldCancel) {
      running.preempted = true;
      await this.manager.cancel(running.taskId).catch(() => {});
    }
  }

  async stopClient(clientId) {
    const existed = this.clients.delete(clientId);
    if (!existed) return { stopped: false, activeClients: this.clients.size };

    const running = this.runningJob;
    if (running && !running.preempted) {
      const stillNeeded = [...this.clients.values()].some(client => client.trackKey === running.trackKey);
      if (!stillNeeded) {
        running.preempted = true;
        await this.manager.cancel(running.taskId).catch(() => {});
      }
    }
    this._kickLoop();
    return { stopped: true, activeClients: this.clients.size };
  }

  async stopClientsMatching(predicate) {
    const targets = [...this.clients.keys()].filter(predicate);
    for (const id of targets) {
      await this.stopClient(id);
    }
    return targets.length;
  }

  _preemptTranslationIfNeeded(focus, entry, isSeek) {
    const active = this.activeTranslateJob;
    if (!active || active.preempted) return;
    const stillNeeded = [...this.clients.values()].some(client => client.trackKey === active.trackKey);
    if (stillNeeded && (!isSeek || entry.complete && active.trackKey !== entry.trackKey)) return;
    const farFromSeek = active.trackKey !== entry.trackKey
      || Math.abs((active.batchStartMs ?? 0) - focus.positionMs) > 25_000;
    if (farFromSeek) {
      active.preempted = true;
      active.controller.abort();
    }
  }

  async stopTranslation() {
    this.translateWakeNeeded = false;
    if (this.activeTranslateJob && !this.activeTranslateJob.preempted) {
      this.activeTranslateJob.preempted = true;
      this.activeTranslateJob.controller.abort();
    }
    if (this.translateLoopPromise) {
      await this.translateLoopPromise.catch(() => {});
    }
  }

  async stopAll() {
    this.clients.clear();
    if (this.runningJob && !this.runningJob.preempted) {
      this.runningJob.preempted = true;
      await this.manager.cancel(this.runningJob.taskId).catch(() => {});
    }
    await this.stopTranslation();
    if (this.loopPromise) {
      await this.loopPromise.catch(() => {});
    }
    await Promise.allSettled(this.pendingSaves.values());
  }

  async resetAllCaches() {
    await this.stopAll();
    await Promise.allSettled(this.pendingLoads.values());
    this.tracks.clear();
    this.fingerprintCache.clear();
    this.trackRetryAfter.clear();
    this.translateRetryAfter.clear();
  }

  async waitUntilIdle() {
    while (this.loopPromise || this.translateLoopPromise) {
      if (this.loopPromise) await this.loopPromise.catch(() => {});
      if (this.translateLoopPromise) await this.translateLoopPromise.catch(() => {});
    }
  }

  async dispose() {
    this.disposed = true;
    await this.stopAll();
  }

  _expandWithOverlap(coveredRanges, chunkStart, chunkEnd, durationMs) {
    const merged = mergeCoveredRanges(coveredRanges);
    let inferStart = chunkStart;
    let inferEnd = chunkEnd;

    if (chunkStart > 0) {
      const hasLeftNeighbor = merged.some(([, end]) => end <= chunkStart && (chunkStart - end) <= this.overlapMs);
      if (hasLeftNeighbor) {
        inferStart = Math.max(0, chunkStart - this.overlapMs);
      }
    }
    if (durationMs > 0 && chunkEnd < durationMs) {
      const hasRightNeighbor = merged.some(([start]) => start >= chunkEnd && (start - chunkEnd) <= this.overlapMs);
      if (hasRightNeighbor) {
        inferEnd = Math.min(durationMs, chunkEnd + this.overlapMs);
      }
    }

    return { inferStart, inferEnd };
  }

  _isTrackInCooldown(trackKey, now) {
    const until = this.trackRetryAfter.get(trackKey) || 0;
    return until > now;
  }

  _isClientAllowed(clientId, settings) {
    if (!settings) return false;
    if (typeof clientId === 'string' && clientId.startsWith('lan:')) {
      return Boolean(settings.allowLanClients);
    }
    return Boolean(settings.enabled);
  }

  async _pickNextJob() {
    if (this.disposed || this.clients.size === 0) return null;
    const settings = this.getSettings();
    const allowedClients = [...this.clients.values()].filter(c => this._isClientAllowed(c.clientId, settings));
    if (allowedClients.length === 0) return null;

    const now = Date.now();
    const clientsBySeek = [...allowedClients].sort(
      (a, b) => (b.lastSeekAt - a.lastSeekAt) || (b.lastFocusAt - a.lastFocusAt)
    );

    // 1. P0：最高优先级抢占，优先响应最近 Seek 的客户端 [t, t + 15s]
    // （EDF 扩展点：当 schedulingPolicy === 'edf' 时，可按 client.deadlineMs = pos + bufferSlack 排序）
    for (const client of clientsBySeek) {
      const entry = this.tracks.get(client.trackKey);
      if (!entry || entry.complete || this._isTrackInCooldown(entry.trackKey, now)) continue;
      const durationMs = entry.durationMs;
      const pos = durationMs > 0 ? Math.min(client.positionMs, durationMs) : client.positionMs;
      const targetEnd = durationMs > 0 ? Math.min(durationMs, pos + this.p0WindowMs) : pos + this.p0WindowMs;
      const missing = findMissingRanges(entry.coveredRanges, pos, targetEnd, this.minGapMs);
      if (missing.length > 0) {
        const [mStart, mEnd] = missing[0];
        const chunkStart = mStart;
        const chunkEnd = Math.min(mEnd, mStart + this.p0WindowMs);
        const { inferStart, inferEnd } = this._expandWithOverlap(entry.coveredRanges, chunkStart, chunkEnd, durationMs);
        return {
          taskId: `p0-${crypto.randomBytes(6).toString('hex')}`,
          priority: 'P0',
          clientId: client.clientId,
          trackKey: entry.trackKey,
          entry,
          chunkStart,
          chunkEnd,
          inferStart,
          inferEnd,
          deadlineMs: now + this.p0WindowMs,
          schedulingPolicy: this.schedulingPolicy,
          preempted: false,
        };
      }
    }

    // 2. P1：当前音轨持续滚动预读（窗口 20s，带 2.5s overlap）
    const clientsByFocus = [...allowedClients].sort((a, b) => b.lastFocusAt - a.lastFocusAt);
    for (const client of clientsByFocus) {
      const entry = this.tracks.get(client.trackKey);
      if (!entry || entry.complete || entry.durationMs <= 0 || this._isTrackInCooldown(entry.trackKey, now)) continue;
      const durationMs = entry.durationMs;
      const pos = Math.min(client.positionMs, durationMs);

      let missing = [];
      if (settings.preloadMode === 'lookahead') {
        const limitEnd = Math.min(durationMs, pos + this.lookaheadMs);
        missing = findMissingRanges(entry.coveredRanges, pos, limitEnd, this.minGapMs);
      } else {
        // full-track：优先从播放指针向后补全，再回补指针之前的缺失区间。
        missing = findMissingRanges(entry.coveredRanges, pos, durationMs, this.minGapMs);
        if (missing.length === 0 && pos > 0) {
          missing = findMissingRanges(entry.coveredRanges, 0, pos, this.minGapMs);
        }
      }

      if (missing.length > 0) {
        const [mStart, mEnd] = missing[0];
        const chunkStart = mStart;
        const chunkEnd = Math.min(mEnd, mStart + this.p1WindowMs);
        const { inferStart, inferEnd } = this._expandWithOverlap(entry.coveredRanges, chunkStart, chunkEnd, durationMs);
        return {
          taskId: `p1-${crypto.randomBytes(6).toString('hex')}`,
          priority: 'P1',
          clientId: client.clientId,
          trackKey: entry.trackKey,
          entry,
          chunkStart,
          chunkEnd,
          inferStart,
          inferEnd,
          deadlineMs: now + Math.max(this.p1WindowMs, chunkStart - pos),
          schedulingPolicy: this.schedulingPolicy,
          preempted: false,
        };
      }

      // 若全轨已无任何缺失，标记 complete。
      const allMissing = findMissingRanges(entry.coveredRanges, 0, durationMs, this.minGapMs);
      if (allMissing.length === 0 && !entry.complete) {
        entry.complete = true;
        entry.status = 'complete';
        await this._persist(entry);
        this._emitTrackUpdate(entry, client.positionMs, []);
      }
    }

    return null;
  }

  _emitTrackUpdate(entry, anchorMs, addedCues) {
    try {
      const snapshot = this._buildTrackSnapshot(entry, anchorMs);
      this.onTrackUpdate({
        type: 'track',
        trackKey: entry.trackKey,
        workId: entry.workId,
        trackId: entry.trackId,
        trackPath: entry.trackPath,
        track: snapshot,
        delta: {
          trackKey: snapshot.trackKey,
          workId: snapshot.workId,
          trackId: snapshot.trackId,
          trackPath: snapshot.trackPath,
          status: snapshot.status,
          seq: snapshot.seq,
          reset: false,
          cues: addedCues,
          coveredRanges: snapshot.coveredRanges,
          durationMs: snapshot.durationMs,
          bufferedUntilMs: snapshot.bufferedUntilMs,
          progressPct: snapshot.progressPct,
          complete: snapshot.complete,
          error: snapshot.error,
        },
      });
    } catch { /* ignore observer errors */ }
  }

  _kickLoop() {
    if (this.disposed) return;
    this.wakeNeeded = true;
    if (this.loopRunning) return;
    this.loopRunning = true;
    this.loopPromise = this._runLoop().finally(() => {
      this.loopRunning = false;
      this.loopPromise = null;
      if (this.wakeNeeded && !this.disposed && this.clients.size > 0) {
        this._kickLoop();
      }
    });
  }

  async _releaseCompleted(engine) {
    // 预读窗口暂时填满时保留热模型。整轨完成后，连接中的播放器只读缓存。
    if (this.disposed || !engine?.releaseIfIdle || !this.clients.size) return;
    for (const client of this.clients.values()) {
      if (!this.tracks.get(client.trackKey)?.complete) return;
    }
    try {
      await engine.releaseIfIdle();
    } catch (error) {
      this.logError('live-asr release completed track', error);
    }
  }

  async _runLoop() {
    while (!this.disposed) {
      this.wakeNeeded = false;
      const job = await this._pickNextJob();
      if (!job) {
        if (!this.wakeNeeded) {
          await this._releaseCompleted(this.manager);
          if (!this.translateLoopRunning) await this._releaseCompleted(this.translator);
        }
        break;
      }

      const settings = this.getSettings();
      if (this.clients.get(job.clientId)?.trackKey !== job.trackKey) continue;
      if (!this._isClientAllowed(job.clientId, settings)) break;

      const { entry } = job;
      this.runningJob = job;
      entry.status = 'running';
      entry.error = '';

      try {
        const result = await this.manager.transcribe({
          taskId: job.taskId,
          audioPath: entry.audioPath,
          startSec: job.inferStart / 1000,
          durationSec: Math.max(0.1, (job.inferEnd - job.inferStart) / 1000),
          modelId: entry.modelId,
          device: settings.device,
          channelMode: entry.channelMode,
          vadThreshold: settings.vadThreshold,
          vadSpeechPadMs: settings.vadSpeechPadMs,
          vadMinSilenceMs: settings.vadMinSilenceMs,
          noSpeechThreshold: settings.noSpeechThreshold,
          logProbThreshold: -1.2,
        });

        this.runningJob = null;

        if (job.preempted || result?.cancelled) {
          if (!entry.complete) {
            entry.status = entry.cues.length > 0 ? 'ready' : 'queued';
          }
          continue;
        }

        if (entry.durationMs <= 0 && Number.isFinite(result?.audioDurationMs) && result.audioDurationMs > 0) {
          entry.durationMs = Math.round(result.audioDurationMs);
        }

        const effectiveChunkEnd = entry.durationMs > 0
          ? Math.min(entry.durationMs, job.chunkEnd)
          : job.chunkEnd;

        const merged = mergeSegmentCues(entry.cues, result?.segments || [], entry.seq + 1);
        entry.cues = merged.cues;
        if (merged.changed) {
          entry.seq = merged.nextSeq - 1;
        }
        entry.coveredRanges = mergeCoveredRanges([...entry.coveredRanges, [job.chunkStart, effectiveChunkEnd]]);
        entry.updatedAt = new Date().toISOString();
        entry.lastTouchedAt = Date.now();

        if (entry.durationMs > 0 && findMissingRanges(entry.coveredRanges, 0, entry.durationMs, this.minGapMs).length === 0) {
          entry.complete = true;
          entry.status = 'complete';
        } else {
          entry.status = 'ready';
        }

        await this._persist(entry);

        const anchorClient = [...this.clients.values()].find(c => c.trackKey === entry.trackKey);
        this._emitTrackUpdate(entry, anchorClient ? anchorClient.positionMs : 0, merged.added);
        if (entry.cues.length > 0) {
          this.kickTranslation();
        }
      } catch (error) {
        this.runningJob = null;
        if (job.preempted || this.disposed) continue;

        entry.error = error?.message || '实时字幕转写失败。';
        entry.status = 'error';
        this.trackRetryAfter.set(entry.trackKey, Date.now() + this.trackErrorCooldownMs);
        this.logError('live-asr transcribe', error);

        const anchorClient = [...this.clients.values()].find(c => c.trackKey === entry.trackKey);
        this._emitTrackUpdate(entry, anchorClient ? anchorClient.positionMs : 0, []);

        if (error?.code === 'CIRCUIT_OPEN') {
          break;
        }
      }
    }
  }

  kickTranslation() {
    if (this.disposed || !this.translator) return;
    const settings = this.getSettings();
    if (!settings?.translateEnabled || (!settings?.enabled && !settings?.allowLanClients)) return;
    this.translateWakeNeeded = true;
    if (this.translateLoopRunning) return;
    this.translateLoopRunning = true;
    this.translateLoopPromise = this._runTranslateLoop().finally(() => {
      this.translateLoopRunning = false;
      this.translateLoopPromise = null;
      if (this.translateWakeNeeded && !this.disposed && this.clients.size > 0) {
        this.kickTranslation();
      }
    });
  }

  _selectBatchFromEntry(entry, anchorMs) {
    if (!entry || !Array.isArray(entry.cues) || entry.cues.length === 0) return null;
    const cues = entry.cues;
    const isUntranslated = cue => Boolean(cue && cue.id && cue.text && !(typeof cue.translatedText === 'string' && cue.translatedText.trim()));

    // P0 播放点优先：先寻找当前播放位置及之后的未译句，全部翻完再回补之前段落。
    let startIdx = -1;
    const pivotMs = Math.max(0, (Number(anchorMs) || 0) - 2000);
    for (let i = 0; i < cues.length; i++) {
      if (isUntranslated(cues[i]) && (cues[i].endMs ?? cues[i].startMs) >= pivotMs) {
        startIdx = i;
        break;
      }
    }
    if (startIdx < 0) {
      for (let i = 0; i < cues.length; i++) {
        if (isUntranslated(cues[i])) {
          startIdx = i;
          break;
        }
      }
    }
    if (startIdx < 0) return null;

    const items = [];
    for (let i = startIdx; i < cues.length && items.length < this.translateBatchSize; i++) {
      if (isUntranslated(cues[i])) {
        items.push({ id: cues[i].id, text: cues[i].text, startMs: cues[i].startMs });
      } else if (items.length > 0) {
        // 保持上下文连续，遇到已译区段先止步发送当前连续批
        break;
      }
    }
    if (!items.length) return null;

    const contextStart = Math.max(0, startIdx - this.translateContextLines);
    const context = cues.slice(contextStart, startIdx).map(c => ({
      text: c.text,
      translatedText: c.translatedText || '',
    }));

    return {
      entry,
      trackKey: entry.trackKey,
      anchorMs,
      batchStartMs: items[0].startMs,
      items,
      context,
    };
  }

  async _pickNextTranslateBatch() {
    if (this.disposed || !this.translator || this.clients.size === 0) return null;
    const settings = this.getSettings();
    if (!settings?.translateEnabled) return null;
    const allowedClients = [...this.clients.values()].filter(c => this._isClientAllowed(c.clientId, settings));
    if (allowedClients.length === 0) return null;

    const now = Date.now();
    const clientsBySeek = [...allowedClients].sort(
      (a, b) => (b.lastSeekAt - a.lastSeekAt) || (b.lastFocusAt - a.lastFocusAt)
    );

    // 1. 优先翻译活跃客户端当前音轨的未译句（播放点优先）
    for (const client of clientsBySeek) {
      const entry = this.tracks.get(client.trackKey);
      if (!entry) continue;
      if ((this.translateRetryAfter.get(entry.trackKey) || 0) > now) continue;
      const batch = this._selectBatchFromEntry(entry, client.positionMs);
      if (batch) {
        const ready = await Promise.resolve(this.canTranslate(settings)).catch(() => false);
        return ready ? { ...batch, settings } : null;
      }
    }

    return null;
  }

  async _runTranslateLoop() {
    while (!this.disposed) {
      this.translateWakeNeeded = false;
      const batch = await this._pickNextTranslateBatch();
      if (!batch) {
        if (!this.translateWakeNeeded) await this._releaseCompleted(this.translator);
        break;
      }
      if (this.disposed || !this.getSettings().translateEnabled
        || ![...this.clients.values()].some(client => client.trackKey === batch.trackKey)) continue;

      const controller = new AbortController();
      const job = {
        trackKey: batch.trackKey,
        anchorMs: batch.anchorMs,
        batchStartMs: batch.batchStartMs,
        controller,
        preempted: false,
      };
      this.activeTranslateJob = job;

      try {
        const modelPath = batch.settings.translateProvider === 'local'
          ? await Promise.resolve(this.getTranslateModelPath(batch.settings.translateModelId)).catch(() => '')
          : '';
        const translated = await this.translator.translateBatch({
          items: batch.items,
          context: batch.context,
          settings: batch.settings,
          modelPath,
          signal: controller.signal,
        });

        this.activeTranslateJob = null;
        if (this.disposed || job.preempted) continue;

        const patched = patchCueTranslations(batch.entry, translated);
        if (patched.changed) {
          await this._persist(batch.entry);
          const anchorClient = [...this.clients.values()].find(c => c.trackKey === batch.entry.trackKey);
          this._emitTrackUpdate(batch.entry, anchorClient ? anchorClient.positionMs : 0, patched.updatedCues);
        } else {
          // 防止模型返回空结果导致同一批次死循环重试
          this.translateRetryAfter.set(batch.trackKey, Date.now() + this.trackErrorCooldownMs);
        }
      } catch (error) {
        this.activeTranslateJob = null;
        if (job.preempted || this.disposed || error?.code === 'ABORT_ERR') continue;

        this.translateRetryAfter.set(batch.trackKey, Date.now() + this.trackErrorCooldownMs);
        this.logError('live-asr translate', error);
        if (error?.code === 'CIRCUIT_OPEN') break;
      }
    }
  }
}

module.exports = {
  DEFAULT_P0_WINDOW_MS,
  DEFAULT_P1_WINDOW_MS,
  DEFAULT_OVERLAP_MS,
  DEFAULT_LOOKAHEAD_MS,
  DEFAULT_MIN_GAP_MS,
  LiveAsrScheduler,
};
