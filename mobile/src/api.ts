import { Capacitor, registerPlugin } from '@capacitor/core';

export type LibrarySource = 'local' | 'lan';

export interface MobileWork {
  id: string;
  rootId?: string;
  title: string;
  manualTitle?: string;
  rjId: string | null;
  manualRjId?: string;
  circle: string;
  cvs: string[];
  tags: string[];
  trackNames?: string[];
  description: string;
  makerId?: string;
  seriesId?: string;
  seriesName?: string;
  releaseDate?: string;
  ageCategory?: string;
  metadataStatus?: 'local' | 'synced' | 'failed' | 'missing' | 'error';
  metadataError?: string;
  coverUrl: string | null;
  audioCount: number;
  videoCount: number;
  formats: string[];
  addedAt: string;
  modifiedAt: string;
  favorite: boolean;
  lastPlayedAt?: string | null;
}

export interface LocalRoot {
  id: string;
  treeUri?: string;
  name: string;
  lastScannedAt?: string | null;
  workCount?: number;
  canWrite?: boolean;
  error?: string;
}

export interface LocalSettings {
  scraperLocale: 'ja_jp' | 'zh_cn' | 'zh_tw' | 'en_us' | 'ko_kr';
  scraperSleepIntervalMs: number;
}

export interface MobilePlaylist { id: string; name: string; workIds: string[] }

export interface DeleteWorksResponse {
  deletedIds: string[];
  failures: string[];
  library: LibraryResponse;
}

export interface MobileIgnoredWork {
  id: string;
  rootId?: string;
  title: string;
  rjId: string | null;
  circle?: string;
  cvs?: string[];
  tags?: string[];
  formats?: string[];
  audioCount?: number;
  videoCount?: number;
  releaseDate?: string;
  coverUrl?: string | null;
  removedAt: string;
}

export interface LibraryResponse {
  revision: string | number;
  works: MobileWork[];
  playlists: MobilePlaylist[];
  roots?: LocalRoot[];
  ignoredWorks?: MobileIgnoredWork[];
}

export interface MobileEntry {
  id: string;
  path: string;
  name: string;
  parent: string;
  type: 'folder' | 'audio' | 'video' | 'image' | 'text' | 'file';
  size: number;
  extension: string;
  url: string | null;
}

export interface Pairing { host: string; port: number; deviceId: string }

export interface QueueItemSummary {
  workId: string;
  entryId: string;
  title: string;
  artist: string;
}

export type RemoteShutdownPhase = 'idle' | 'sending' | 'scheduled' | 'cancelled' | 'error';

export interface RemotePowerStatus {
  paired: boolean;
  reachable: boolean;
  supported: boolean;
  enabled: boolean;
  delaySec: number;
  pending: boolean;
  remainingSec: number;
  cancelled?: boolean;
  scheduledAt: string | null;
  requestedBy: string | null;
  error: string;
}

export interface PlaybackState {
  workId: string | null;
  entryId: string | null;
  video?: boolean;
  videoListening?: boolean;
  source?: LibrarySource;
  title: string;
  artist: string;
  coverPath: string | null;
  playing: boolean;
  error: string | null;
  positionMs: number;
  durationMs: number;
  index: number;
  count: number;
  repeatMode: number;
  shuffle?: boolean;
  speed?: number;
  queue?: QueueItemSummary[];
  sleepMode?: 'off' | 'timer' | 'track';
  sleepRemainingMs?: number;
  sleepShutdownPc?: boolean;
  remoteShutdownPhase?: RemoteShutdownPhase;
  remoteShutdownRemainingSec?: number;
  remoteShutdownMessage?: string;
}

export interface QueueTrack {
  workId: string;
  entryId: string;
  source?: LibrarySource;
  title: string;
  artist: string;
  coverPath: string | null;
  path: string;
}

export const LIVE_ASR_SUBTITLE_ID = '__onkyou_live_asr__';

export type LiveSubtitleChannelMode = 'dual-merge' | 'mono' | 'left' | 'right';

export type LiveSubtitleDisplayMode = 'bilingual' | 'translated' | 'original';

export type CoveredRange = [number, number];

export interface SubtitleCue {
  startMs: number;
  endMs: number | null;
  text: string;
  id?: string;
  seq?: number;
  channel?: string;
  translatedText?: string;
}

export interface LanLiveSubtitleStatus {
  available: boolean;
  enabled: boolean;
  desktopEnabled?: boolean;
  allowLanClients: boolean;
  runtimeReady: boolean;
  modelReady: boolean;
  modelId: string;
  sidecarState: string;
  hardwareSummary: string;
  translateAvailable?: boolean;
  translateEnabled?: boolean;
  translateModelId?: string;
  reason?: string;
  error: string;
}

export interface LanLiveSubtitleFocusRequest {
  workId: string;
  trackId: string;
  enabled: boolean;
  positionMs: number;
  playing: boolean;
  seek: boolean;
  unload?: boolean;
  channelMode?: LiveSubtitleChannelMode;
}

export interface LanLiveSubtitleFocusResponse {
  sessionActive: boolean;
  status: string;
  seq: number;
  durationMs: number;
  bufferedUntilMs: number;
  progressPct: number;
  coveredRanges: CoveredRange[];
  complete?: boolean;
  available?: boolean;
  reason?: string;
  error: string;
}

export interface LanLiveSubtitleCue {
  id?: string;
  seq?: number;
  startMs: number;
  endMs: number | null;
  text: string;
  channel?: string;
  translatedText?: string | null;
}

export interface LanLiveSubtitleFetchResponse {
  status: string;
  seq: number;
  reset: boolean;
  cues: LanLiveSubtitleCue[];
  coveredRanges: CoveredRange[];
  durationMs: number;
  bufferedUntilMs: number;
  progressPct: number;
  complete?: boolean;
  available?: boolean;
  reason?: string;
  error: string;
}

export interface CachedLiveSubtitleEntry {
  key: string;
  modelId: string;
  durationMs: number;
  coveredRanges: CoveredRange[];
  cues: SubtitleCue[];
  updatedAt: number;
}

export interface MobileSubtitleOption {
  id: string;
  path: string;
  name: string;
  parent: string;
  extension: string;
  format: string;
  label: string;
  matched: boolean;
  score: number;
  url: string;
}

export interface TrackSubtitlesResponse {
  trackId: string;
  subtitles: MobileSubtitleOption[];
}

export interface SubtitleContentResponse {
  id: string;
  path: string;
  name: string;
  format: string;
  timed: boolean;
  cues: SubtitleCue[];
}

export interface WorkPatch {
  title?: string;
  rjId?: string;
  circle?: string;
  cvs?: string[];
  tags?: string[];
  description?: string;
  favorite?: boolean;
}

export interface FloatingLyricsState {
  enabled: boolean;
  locked: boolean;
  overlayGranted: boolean;
  ignoringBatteryOptimizations: boolean;
  compactContext?: 'next' | 'prev';
  theme?: string;
}

export interface BatchSyncProgress {
  completed: number;
  total: number;
  workId: string;
  title: string;
  status: string;
}

export interface BatchSyncResult {
  total: number;
  synced: number;
  failed: number;
  skipped: number;
  failures: { id: string; title: string; error: string }[];
  library: LibraryResponse;
}

export type MobileUpdatePhase = 'idle' | 'checking' | 'available' | 'up-to-date' | 'downloading' | 'verifying' | 'installing' | 'error';

export interface MobileUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  tagName: string;
  releaseUrl: string;
  notes: string;
  publishedAt: string;
  assetName: string;
  assetSize: number;
}

export interface MobileUpdateState {
  phase: MobileUpdatePhase;
  readyToInstall?: boolean;
  currentVersion: string;
  update: MobileUpdateInfo | null;
  receivedBytes: number;
  totalBytes: number;
  percent: number | null;
  error: string;
}

interface NativeApi {
  setSystemBarBackground(options: { color: string }): Promise<void>;
  scan(): Promise<{ value: string }>;
  pair(options: { qr: string; deviceName: string }): Promise<Pairing>;
  getPairing(): Promise<{ pairing: Pairing | null }>;
  disconnect(): Promise<void>;
  request(options: { path: string; ifNoneMatch?: string }): Promise<{ data?: unknown; notModified?: boolean }>;
  image(options: { path: string; revision: string }): Promise<{ fileUri: string }>;
  play(options: { tracks: QueueTrack[]; index: number; revision: string; positionMs?: number; source?: LibrarySource }): Promise<void>;
  openVideo(options: { path: string; title: string; artist?: string; coverPath?: string | null; revision?: string; source?: LibrarySource; workId?: string; entryId?: string; extension?: string; listenOnly?: boolean }): Promise<void>;
  openCreatorProfile(): Promise<void>;
  openExternalUrl(options: { url: string }): Promise<void>;
  minimize(): Promise<void>;
  control(options: { action: 'play' | 'pause' | 'next' | 'previous' | 'seek' | 'speed' | 'retry' | 'repeat' | 'shuffle' | 'jump' | 'showVideo' | 'closeVideo'; value?: number }): Promise<void>;
  setSleep(options: { mode: 'off' | 'timer' | 'track'; minutes?: number; shutdownPc?: boolean }): Promise<void>;
  setSleepShutdown(options: { enabled: boolean }): Promise<void>;
  getRemotePowerStatus(): Promise<RemotePowerStatus>;
  cancelRemoteShutdown(): Promise<RemotePowerStatus>;
  getPlayback(): Promise<PlaybackState>;
  getFloatingLyricsState(): Promise<FloatingLyricsState>;
  setFloatingLyrics(options: { enabled?: boolean; locked?: boolean; compactContext?: 'next' | 'prev'; theme?: string }): Promise<FloatingLyricsState>;
  setFloatingLyricsSubtitle(options: { workId: string; trackId: string; subtitleId: string | null; cues?: SubtitleCue[] }): Promise<void>;
  lanLiveSubtitleStatus(): Promise<LanLiveSubtitleStatus>;
  lanLiveSubtitleFocus(options: LanLiveSubtitleFocusRequest): Promise<LanLiveSubtitleFocusResponse>;
  lanLiveSubtitleFetch(options: { workId: string; trackId: string; afterSeq: number }): Promise<LanLiveSubtitleFetchResponse>;
  requestBatteryOptimizationExemption(): Promise<FloatingLyricsState>;
  localGetLibrary(): Promise<LibraryResponse>;
  localPickRoot(): Promise<LibraryResponse>;
  localRemoveRoot(options: { rootId: string }): Promise<LibraryResponse>;
  localRemoveWorks(options: { workIds: string[] }): Promise<LibraryResponse>;
  localRestoreIgnoredWorks(options: { workIds: string[] }): Promise<LibraryResponse>;
  localDeleteWorks(options: { workIds: string[] }): Promise<DeleteWorksResponse>;
  localRescan(): Promise<LibraryResponse>;
  localGetEntries(options: { workId: string }): Promise<{ entries: MobileEntry[] }>;
  localGetText(options: { workId: string; entryId: string }): Promise<{ text: string }>;
  localGetTrackSubtitles(options: { workId: string; trackId: string }): Promise<TrackSubtitlesResponse>;
  localGetSubtitle(options: { workId: string; subtitleId: string }): Promise<SubtitleContentResponse>;
  localUpdateWork(options: { workId: string; patch: WorkPatch }): Promise<{ work: MobileWork; library: LibraryResponse }>;
  localPickCover(options: { workId: string }): Promise<{ work: MobileWork; library: LibraryResponse }>;
  localCreatePlaylist(options: { name: string }): Promise<LibraryResponse>;
  localRenamePlaylist(options: { playlistId: string; name: string }): Promise<LibraryResponse>;
  localDeletePlaylist(options: { playlistId: string }): Promise<LibraryResponse>;
  localAddWorkToPlaylist(options: { playlistId: string; workId?: string; workIds?: string[] }): Promise<LibraryResponse>;
  localRemoveWorkFromPlaylist(options: { playlistId: string; workId: string }): Promise<LibraryResponse>;
  lanCreatePlaylist(options: { name: string }): Promise<LibraryResponse>;
  lanRenamePlaylist(options: { playlistId: string; name: string }): Promise<LibraryResponse>;
  lanDeletePlaylist(options: { playlistId: string }): Promise<LibraryResponse>;
  lanAddWorkToPlaylist(options: { playlistId: string; workId?: string; workIds?: string[] }): Promise<LibraryResponse>;
  lanRemoveWorkFromPlaylist(options: { playlistId: string; workId: string }): Promise<LibraryResponse>;
  localSyncMetadata(options: { workId: string; force?: boolean }): Promise<{ work: MobileWork; library: LibraryResponse }>;
  localBatchSyncMetadata(options: { workIds?: string[]; force?: boolean }): Promise<BatchSyncResult>;
  localClearMetadataCache(): Promise<void>;
  localClearFingerprintCache(): Promise<void>;
  localGetSettings(): Promise<LocalSettings>;
  localSaveSettings(options: Partial<LocalSettings>): Promise<LocalSettings>;
  localImage(options: { path: string; thumb?: boolean }): Promise<{ fileUri: string }>;
  getUpdateState(): Promise<MobileUpdateState>;
  checkForUpdates(options?: { silent?: boolean }): Promise<MobileUpdateState>;
  startUpdate(): Promise<MobileUpdateState>;
  cancelUpdate(): Promise<MobileUpdateState>;
  addListener(event: 'playback', callback: (state: PlaybackState) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: 'batchSyncProgress', callback: (progress: BatchSyncProgress) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: 'floatingLyrics', callback: (state: FloatingLyricsState) => void): Promise<{ remove(): Promise<void> }>;
  addListener(event: 'updateState', callback: (state: MobileUpdateState) => void): Promise<{ remove(): Promise<void> }>;
}

export const native = registerPlugin<NativeApi>('OnKyouMobile');

export function validApiPath(path: string): boolean {
  return /^\/v1\/(?:library|live-subtitles\/status|power\/(?:status|shutdown|cancel)|works\/[A-Za-z0-9_-]+\/(?:entries|cover|tracks\/[A-Za-z0-9_-]+(?:\/subtitles|\/live-subtitles(?:\/focus|\?afterSeq=[0-9]{1,12})?)?|videos\/[A-Za-z0-9_-]+|images\/[A-Za-z0-9_-]+(?:\/thumb)?|subtitles\/[A-Za-z0-9_-]+))$/.test(path);
}

export function validLocalPath(path: string): boolean {
  return /^local:\/\/(?:cover\/[A-Za-z0-9_-]+|entry\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+(?:\/thumb)?)$/.test(path);
}

export async function getJson<T>(path: string): Promise<T> {
  if (!validApiPath(path)) throw new Error('无效的音声库地址');
  return (await native.request({ path })).data as T;
}

const IMAGE_CACHE_LIMIT = 360;
const imageUrlCache = new Map<string, string>();
const imageInFlight = new Map<string, Promise<string | null>>();
let imageCacheEpoch = 0;

function imageCacheKey(path: string, revision: string | number): string {
  return `${path}|${String(revision)}`;
}

function storeCachedImage(key: string, url: string) {
  if (imageUrlCache.has(key)) imageUrlCache.delete(key);
  imageUrlCache.set(key, url);
  while (imageUrlCache.size > IMAGE_CACHE_LIMIT) {
    const oldest = imageUrlCache.keys().next().value;
    if (oldest === undefined) break;
    imageUrlCache.delete(oldest);
  }
}

export function clearImageCache() {
  imageCacheEpoch += 1;
  imageUrlCache.clear();
  imageInFlight.clear();
}

export function evictCachedImage(path: string | null, revision: string | number = 0) {
  if (!path) return;
  imageUrlCache.delete(imageCacheKey(path, revision));
}

export function getCachedImage(path: string | null, revision: string | number = 0): string | null {
  if (!path) return null;
  const key = imageCacheKey(path, revision);
  const hit = imageUrlCache.get(key);
  if (hit !== undefined) {
    imageUrlCache.delete(key);
    imageUrlCache.set(key, hit);
    return hit;
  }
  return null;
}

export async function getImage(path: string | null, revision: string | number = 0): Promise<string | null> {
  if (!path) return null;
  const cached = getCachedImage(path, revision);
  if (cached) return cached;
  const isLocal = validLocalPath(path);
  if (!isLocal && !validApiPath(path)) return null;
  const key = imageCacheKey(path, revision);
  const pending = imageInFlight.get(key);
  if (pending) return pending;
  const epoch = imageCacheEpoch;
  const request = (isLocal
    ? native.localImage({ path })
    : native.image({ path, revision: String(revision) })
  )
    .then(({ fileUri }) => {
      const converted = Capacitor.convertFileSrc(fileUri);
      if (epoch === imageCacheEpoch) storeCachedImage(key, converted);
      return converted;
    })
    .finally(() => {
      if (imageInFlight.get(key) === request) imageInFlight.delete(key);
    });
  imageInFlight.set(key, request);
  return request;
}

export async function fetchLibrary(source: LibrarySource): Promise<LibraryResponse> {
  return source === 'local' ? native.localGetLibrary() : getJson<LibraryResponse>('/v1/library');
}

export async function fetchLanLibraryIfChanged(currentRevision?: string | number | null): Promise<LibraryResponse | null> {
  const rev = currentRevision !== null && currentRevision !== undefined ? String(currentRevision).trim() : '';
  const ifNoneMatch = rev && rev.length <= 120 && !/["\r\n]/.test(rev) ? `"${rev}"` : undefined;
  const response = await native.request({ path: '/v1/library', ifNoneMatch });
  if (response.notModified) return null;
  return response.data as LibraryResponse;
}

export async function fetchWorkEntries(source: LibrarySource, workId: string): Promise<{ entries: MobileEntry[] }> {
  return source === 'local'
    ? native.localGetEntries({ workId })
    : getJson<{ entries: MobileEntry[] }>(`/v1/works/${workId}/entries`);
}

export async function fetchTrackSubtitles(source: LibrarySource, workId: string, trackId: string): Promise<TrackSubtitlesResponse> {
  return source === 'local'
    ? native.localGetTrackSubtitles({ workId, trackId })
    : getJson<TrackSubtitlesResponse>(`/v1/works/${workId}/tracks/${trackId}/subtitles`);
}

export async function fetchSubtitle(source: LibrarySource, workId: string, subtitleId: string): Promise<SubtitleContentResponse> {
  return source === 'local'
    ? native.localGetSubtitle({ workId, subtitleId })
    : getJson<SubtitleContentResponse>(`/v1/works/${workId}/subtitles/${subtitleId}`);
}

// ---- Mobile LAN Live Subtitles API & Local Cache ----

const LIVE_SUB_ENABLED_KEY = 'onkyou.mobile.liveSubtitlesEnabled';
const LIVE_SUB_DISPLAY_MODE_KEY = 'onkyou.mobile.liveSubtitleDisplayMode';
const LIVE_SUB_CACHE_KEY = 'onkyou.mobile.liveSubtitlesCache.v1';
const MAX_LIVE_SUB_CACHE_ENTRIES = 12;
const MAX_LIVE_SUB_CACHE_CHARS = 750_000;
const SAFE_RESOURCE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function readMobileLiveSubtitlesEnabled(): boolean {
  try {
    return localStorage.getItem(LIVE_SUB_ENABLED_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function writeMobileLiveSubtitlesEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(LIVE_SUB_ENABLED_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage error
  }
}

export function readMobileLiveSubtitleDisplayMode(): LiveSubtitleDisplayMode {
  try {
    const stored = localStorage.getItem(LIVE_SUB_DISPLAY_MODE_KEY);
    if (stored === 'translated' || stored === 'original' || stored === 'bilingual') {
      return stored;
    }
  } catch {
    // Ignore storage error
  }
  return 'bilingual';
}

export function writeMobileLiveSubtitleDisplayMode(mode: LiveSubtitleDisplayMode): void {
  try {
    localStorage.setItem(LIVE_SUB_DISPLAY_MODE_KEY, mode);
  } catch {
    // Ignore storage error
  }
}

export function formatLiveCuesForFloatingLyrics(
  cues: SubtitleCue[],
  displayMode: LiveSubtitleDisplayMode,
): SubtitleCue[] {
  return cues.map(cue => {
    const original = cue.text.trim();
    const translated = cue.translatedText?.trim() || '';
    let formattedText = original;
    if (displayMode === 'translated') {
      formattedText = translated || original;
    } else if (displayMode === 'bilingual') {
      formattedText = translated && translated !== original ? `${original}\n${translated}` : original;
    }
    return {
      startMs: cue.startMs,
      endMs: cue.endMs,
      text: formattedText,
    };
  });
}

export function normalizeCoveredRanges(raw: unknown): CoveredRange[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const valid: CoveredRange[] = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const start = Number(item[0]);
    const end = Number(item[1]);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const s = Math.max(0, Math.round(start));
    const e = Math.max(s, Math.round(end));
    if (e > s) valid.push([s, e]);
  }
  if (valid.length <= 1) return valid;
  valid.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  const merged: CoveredRange[] = [valid[0]];
  for (let i = 1; i < valid.length; i++) {
    const prev = merged[merged.length - 1];
    const cur = valid[i];
    if (cur[0] <= prev[1] + 500) {
      if (cur[1] > prev[1]) prev[1] = cur[1];
    } else {
      merged.push([cur[0], cur[1]]);
    }
  }
  return merged;
}

export function isRangeCovered(ranges: CoveredRange[], startMs: number, endMs: number): boolean {
  if (!ranges.length) return false;
  const s = Math.max(0, startMs);
  const e = Math.max(s, endMs);
  for (const [rs, re] of ranges) {
    if (rs <= s + 500 && re >= e - 500) return true;
  }
  return false;
}

function normalizeCueTextForDedup(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function normalizeLiveSubtitleCues(raw: unknown): SubtitleCue[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: SubtitleCue[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const text = typeof rec.text === 'string' ? rec.text.trim() : '';
    if (!text) continue;
    const rawStart = Number(rec.startMs);
    if (!Number.isFinite(rawStart) || rawStart < 0) continue;
    const startMs = Math.round(rawStart);
    const rawEnd = rec.endMs === null || rec.endMs === undefined ? null : Number(rec.endMs);
    const endMs = rawEnd !== null && Number.isFinite(rawEnd) ? Math.max(startMs, Math.round(rawEnd)) : null;
    const cue: SubtitleCue = { startMs, endMs, text };
    if (typeof rec.id === 'string' && rec.id.trim()) cue.id = rec.id.trim();
    if (typeof rec.seq === 'number' && Number.isFinite(rec.seq)) cue.seq = Math.floor(rec.seq);
    if (typeof rec.channel === 'string' && rec.channel.trim()) cue.channel = rec.channel.trim();
    if (typeof rec.translatedText === 'string' && rec.translatedText.trim()) {
      cue.translatedText = rec.translatedText.trim();
    }
    out.push(cue);
  }
  return out;
}

export function mergeLiveSubtitleCues(existing: SubtitleCue[], incoming: LanLiveSubtitleCue[]): SubtitleCue[] {
  const normalizedIncoming = normalizeLiveSubtitleCues(incoming);
  if (normalizedIncoming.length === 0) return existing;
  const result = existing.slice();
  const byId = new Map<string, number>();
  for (let i = 0; i < result.length; i++) {
    const id = result[i].id;
    if (id) byId.set(id, i);
  }

  for (const cue of normalizedIncoming) {
    if (cue.id && byId.has(cue.id)) {
      const idx = byId.get(cue.id)!;
      const prev = result[idx];
      const nextTranslated = cue.translatedText || prev.translatedText;
      const nextSeq = cue.seq !== undefined ? Math.max(prev.seq ?? 0, cue.seq) : prev.seq;
      result[idx] = {
        ...prev,
        ...cue,
        ...(nextSeq !== undefined ? { seq: nextSeq } : {}),
        ...(nextTranslated ? { translatedText: nextTranslated } : {}),
      };
      continue;
    }
    const normText = normalizeCueTextForDedup(cue.text);
    let duplicate = false;
    for (let i = 0; i < result.length; i++) {
      const prev = result[i];
      if (Math.abs(prev.startMs - cue.startMs) > 1500) continue;
      if (normalizeCueTextForDedup(prev.text) === normText) {
        const nextTranslated = cue.translatedText || prev.translatedText;
        const nextId = prev.id || cue.id;
        const nextSeq = cue.seq !== undefined ? Math.max(prev.seq ?? 0, cue.seq) : prev.seq;
        if (nextTranslated !== prev.translatedText || nextId !== prev.id || nextSeq !== prev.seq) {
          result[i] = {
            ...prev,
            ...(nextId ? { id: nextId } : {}),
            ...(nextSeq !== undefined ? { seq: nextSeq } : {}),
            ...(nextTranslated ? { translatedText: nextTranslated } : {}),
          };
          if (nextId) byId.set(nextId, i);
        }
        duplicate = true;
        break;
      }
    }
    if (duplicate) continue;
    const nextIndex = result.length;
    result.push(cue);
    if (cue.id) byId.set(cue.id, nextIndex);
  }

  result.sort((a, b) => (a.startMs - b.startMs)
    || ((a.endMs ?? a.startMs) - (b.endMs ?? b.startMs))
    || ((a.seq ?? 0) - (b.seq ?? 0)));
  return result;
}

function clampProgressPct(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n * 10) / 10));
}

export async function fetchLanLiveSubtitleStatus(): Promise<LanLiveSubtitleStatus> {
  const fallback: LanLiveSubtitleStatus = {
    available: false,
    enabled: false,
    allowLanClients: false,
    runtimeReady: false,
    modelReady: false,
    modelId: '',
    sidecarState: 'unsupported',
    hardwareSummary: '',
    error: '',
  };
  if (!Capacitor.isNativePlatform()) return fallback;
  try {
    const raw = await native.lanLiveSubtitleStatus();
    if (!raw || typeof raw !== 'object') return fallback;
    return {
      available: Boolean(raw.available),
      enabled: Boolean(raw.enabled),
      desktopEnabled: typeof raw.desktopEnabled === 'boolean' ? raw.desktopEnabled : undefined,
      allowLanClients: Boolean(raw.allowLanClients),
      runtimeReady: Boolean(raw.runtimeReady),
      modelReady: Boolean(raw.modelReady),
      modelId: typeof raw.modelId === 'string' ? raw.modelId : '',
      sidecarState: typeof raw.sidecarState === 'string' ? raw.sidecarState : (raw.available ? 'idle' : 'unsupported'),
      hardwareSummary: typeof raw.hardwareSummary === 'string' ? raw.hardwareSummary : '',
      translateAvailable: Boolean(raw.translateAvailable),
      translateEnabled: Boolean(raw.translateEnabled),
      translateModelId: typeof raw.translateModelId === 'string' ? raw.translateModelId : '',
      reason: typeof raw.reason === 'string' ? raw.reason : undefined,
      error: typeof raw.error === 'string' ? raw.error : '',
    };
  } catch {
    return { ...fallback, sidecarState: 'offline' };
  }
}

export async function focusLanLiveSubtitle(options: LanLiveSubtitleFocusRequest): Promise<LanLiveSubtitleFocusResponse> {
  const fallback: LanLiveSubtitleFocusResponse = {
    sessionActive: false,
    status: 'offline',
    seq: 0,
    durationMs: 0,
    bufferedUntilMs: 0,
    progressPct: 0,
    coveredRanges: [],
    error: '',
  };
  if (!Capacitor.isNativePlatform()) return { ...fallback, status: 'unsupported' };
  if (!SAFE_RESOURCE_ID_RE.test(options.workId) || !SAFE_RESOURCE_ID_RE.test(options.trackId)) {
    return { ...fallback, status: 'error', error: '无效的音轨标识' };
  }
  try {
    const raw = await native.lanLiveSubtitleFocus({
      workId: options.workId,
      trackId: options.trackId,
      enabled: Boolean(options.enabled),
      positionMs: Math.max(0, Math.round(Number(options.positionMs) || 0)),
      playing: Boolean(options.playing),
      seek: Boolean(options.seek),
      ...(options.unload ? { unload: true } : {}),
      ...(options.channelMode ? { channelMode: options.channelMode } : {}),
    });
    if (!raw || typeof raw !== 'object') return fallback;
    const disabledByHost = raw.available === false && raw.reason === 'disabled-by-host';
    const rawStatus = typeof raw.status === 'string' && raw.status ? raw.status : (raw.sessionActive ? 'running' : 'idle');
    const isComplete = !disabledByHost && (Boolean(raw.complete) || rawStatus === 'complete');
    return {
      sessionActive: Boolean(raw.sessionActive) && !disabledByHost,
      status: disabledByHost ? 'disabled' : (isComplete ? 'complete' : rawStatus),
      seq: Math.max(0, Math.floor(Number(raw.seq) || 0)),
      durationMs: Math.max(0, Math.round(Number(raw.durationMs) || 0)),
      bufferedUntilMs: Math.max(0, Math.round(Number(raw.bufferedUntilMs) || 0)),
      progressPct: isComplete ? 100 : clampProgressPct(raw.progressPct),
      coveredRanges: normalizeCoveredRanges(raw.coveredRanges),
      complete: isComplete,
      available: raw.available,
      reason: raw.reason,
      error: typeof raw.error === 'string' ? raw.error : '',
    };
  } catch {
    return fallback;
  }
}

export async function fetchLanLiveSubtitle(
  workId: string,
  trackId: string,
  afterSeq = 0,
): Promise<LanLiveSubtitleFetchResponse> {
  const safeSeq = Math.max(0, Math.floor(Number(afterSeq) || 0));
  const fallback: LanLiveSubtitleFetchResponse = {
    status: 'offline',
    seq: safeSeq,
    reset: false,
    cues: [],
    coveredRanges: [],
    durationMs: 0,
    bufferedUntilMs: 0,
    progressPct: 0,
    error: '',
  };
  if (!Capacitor.isNativePlatform()) return { ...fallback, status: 'unsupported' };
  if (!SAFE_RESOURCE_ID_RE.test(workId) || !SAFE_RESOURCE_ID_RE.test(trackId)) {
    return { ...fallback, status: 'error', error: '无效的音轨标识' };
  }
  try {
    const raw = await native.lanLiveSubtitleFetch({ workId, trackId, afterSeq: safeSeq });
    if (!raw || typeof raw !== 'object') return fallback;
    const disabledByHost = raw.available === false && raw.reason === 'disabled-by-host';
    const rawStatus = typeof raw.status === 'string' && raw.status ? raw.status : 'idle';
    const isComplete = !disabledByHost && (Boolean(raw.complete) || rawStatus === 'complete');
    return {
      status: disabledByHost ? 'disabled' : (isComplete ? 'complete' : rawStatus),
      seq: Math.max(0, Math.floor(Number(raw.seq) || safeSeq)),
      reset: Boolean(raw.reset),
      cues: normalizeLiveSubtitleCues(raw.cues),
      coveredRanges: normalizeCoveredRanges(raw.coveredRanges),
      durationMs: Math.max(0, Math.round(Number(raw.durationMs) || 0)),
      bufferedUntilMs: Math.max(0, Math.round(Number(raw.bufferedUntilMs) || 0)),
      progressPct: isComplete ? 100 : clampProgressPct(raw.progressPct),
      complete: isComplete,
      available: raw.available,
      reason: raw.reason,
      error: typeof raw.error === 'string' ? raw.error : '',
    };
  } catch {
    return fallback;
  }
}

export function buildLiveSubtitleCacheKey(scope: string, workId: string, trackId: string): string {
  return `${scope}:${workId}:${trackId}`;
}

function loadLiveSubtitleCacheEntries(): CachedLiveSubtitleEntry[] {
  try {
    const raw = localStorage.getItem(LIVE_SUB_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is CachedLiveSubtitleEntry => (
      Boolean(item)
      && typeof item === 'object'
      && typeof item.key === 'string'
      && Array.isArray(item.cues)
    ));
  } catch {
    return [];
  }
}

function persistLiveSubtitleCacheEntries(entries: CachedLiveSubtitleEntry[]): void {
  const list = entries
    .slice()
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, MAX_LIVE_SUB_CACHE_ENTRIES);
  while (list.length > 0) {
    const serialized = JSON.stringify(list);
    if (serialized.length <= MAX_LIVE_SUB_CACHE_CHARS) {
      try {
        localStorage.setItem(LIVE_SUB_CACHE_KEY, serialized);
        return;
      } catch {
        // Storage quota exceeded: evict oldest and retry
      }
    }
    list.pop();
  }
  try {
    localStorage.removeItem(LIVE_SUB_CACHE_KEY);
  } catch {
    // Ignore storage error
  }
}

export function readCachedLiveSubtitle(key: string, expectedModelId?: string): CachedLiveSubtitleEntry | null {
  const entries = loadLiveSubtitleCacheEntries();
  const idx = entries.findIndex(item => item.key === key);
  if (idx < 0) return null;
  const hit = entries[idx];
  if (expectedModelId && hit.modelId && hit.modelId !== expectedModelId) {
    return null;
  }
  const normalizedCues = normalizeLiveSubtitleCues(hit.cues);
  if (normalizedCues.length === 0) return null;
  const normalized: CachedLiveSubtitleEntry = {
    key: hit.key,
    modelId: typeof hit.modelId === 'string' ? hit.modelId : '',
    durationMs: Math.max(0, Math.round(Number(hit.durationMs) || 0)),
    coveredRanges: normalizeCoveredRanges(hit.coveredRanges),
    cues: normalizedCues,
    updatedAt: Date.now(),
  };
  entries[idx] = normalized;
  persistLiveSubtitleCacheEntries(entries);
  return normalized;
}

export function writeCachedLiveSubtitle(entry: Omit<CachedLiveSubtitleEntry, 'updatedAt'>): void {
  if (!entry.key || !entry.cues.length) return;
  const compactCues: SubtitleCue[] = entry.cues.map(cue => ({
    ...(cue.id ? { id: cue.id } : {}),
    startMs: Math.max(0, Math.round(cue.startMs)),
    endMs: cue.endMs !== null && Number.isFinite(cue.endMs) ? Math.max(0, Math.round(cue.endMs)) : null,
    text: cue.text,
    ...(cue.channel ? { channel: cue.channel } : {}),
    ...(cue.translatedText ? { translatedText: cue.translatedText } : {}),
  }));
  const entries = loadLiveSubtitleCacheEntries().filter(item => item.key !== entry.key);
  entries.unshift({
    key: entry.key,
    modelId: entry.modelId || '',
    durationMs: Math.max(0, Math.round(entry.durationMs || 0)),
    coveredRanges: normalizeCoveredRanges(entry.coveredRanges),
    cues: compactCues,
    updatedAt: Date.now(),
  });
  persistLiveSubtitleCacheEntries(entries);
}

export function clearCachedLiveSubtitles(): void {
  try {
    localStorage.removeItem(LIVE_SUB_CACHE_KEY);
  } catch {
    // Ignore storage error
  }
}
