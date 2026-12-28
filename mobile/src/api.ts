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

export interface SubtitleCue {
  startMs: number;
  endMs: number | null;
  text: string;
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
  setFloatingLyrics(options: { enabled?: boolean; locked?: boolean; compactContext?: 'next' | 'prev' }): Promise<FloatingLyricsState>;
  setFloatingLyricsSubtitle(options: { workId: string; trackId: string; subtitleId: string | null }): Promise<void>;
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
  return /^\/v1\/(?:library|power\/(?:status|shutdown|cancel)|works\/[A-Za-z0-9_-]+\/(?:entries|cover|tracks\/[A-Za-z0-9_-]+(?:\/subtitles)?|videos\/[A-Za-z0-9_-]+|images\/[A-Za-z0-9_-]+(?:\/thumb)?|subtitles\/[A-Za-z0-9_-]+))$/.test(path);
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
