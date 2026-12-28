export interface LibraryRoot { id: string; path: string; name: string; addedAt: string; error?: string }
export interface Playlist { id: string; name: string; workIds: string[]; createdAt: string; updatedAt: string }
export type ScraperLocale = 'ja_jp' | 'zh_cn' | 'zh_tw' | 'en_us' | 'ko_kr';
export type OrganizerMode = 'RENAME' | 'MOVE' | 'LINK';
export type TagOrderRule = string | [string, string];

export interface OrganizerSettings {
  scraperLocale: ScraperLocale;
  scraperSleepIntervalMs: number;
  autoRenameOnMatch: boolean;
  autoFolderIconOnMatch: boolean;
  mode: OrganizerMode;
  template: string;
  moveRoot: string;
  moveTemplate: string;
  releaseDateFormat: string;
  excludeSquareBrackets: boolean;
  illegalCharToFullWidth: boolean;
  makeFolderIcon: boolean;
  removeJpgFile: boolean;
  delimiter: string;
  cvListLeft: string;
  cvListRight: string;
  tagsMaxNumber: number;
  tagsOrderedList: TagOrderRule[];
  ageCatMapGen: string;
  ageCatMapR15: string;
  ageCatMapR18: string;
  ageCatLeft: string;
  ageCatRight: string;
  ageCatIgnoreR18: boolean;
  seriesNameLeft: string;
  seriesNameRight: string;
}

export interface Work {
  id: string; rootId: string; path: string; title: string; rjId: string | null;
  circle: string; makerId?: string; seriesId?: string; seriesName?: string;
  releaseDate?: string; ageCategory?: 'GEN' | 'R15' | 'R18' | '';
  cvs: string[]; tags: string[]; description: string;
  trackNames?: string[];
  coverUrl: string | null; audioCount: number; videoCount: number; formats: string[];
  addedAt: string; modifiedAt: string; favorite: boolean;
  lastPlayedAt?: string; metadataStatus?: 'local' | 'synced' | 'error';
}
export interface FileEntry {
  path: string; name: string; parent: string; type: 'folder' | 'audio' | 'video' | 'image' | 'text' | 'file';
  size: number; extension: string; url: string | null;
}
export type DesktopLyricsMode = 'scroll' | 'compact';
export type DesktopLyricsAlign = 'center' | 'stagger';
export type DesktopLyricsCompactContext = 'next' | 'prev';
export type DesktopLyricsPalette = 'theme' | 'sakura' | 'amber' | 'cyan' | 'emerald' | 'pure';

export interface DesktopLyricsBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopLyricsSettings {
  enabled: boolean;
  locked: boolean;
  mode: DesktopLyricsMode;
  align: DesktopLyricsAlign;
  compactContext: DesktopLyricsCompactContext;
  fontSize: number;
  palette: DesktopLyricsPalette;
  offsetMs: number;
  bounds: DesktopLyricsBounds | null;
}

export interface DesktopLyricsPayload {
  workId: string | null;
  workTitle: string;
  circle: string;
  trackPath: string | null;
  trackTitle: string;
  playing: boolean;
  positionMs: number;
  durationMs: number;
  playbackRate: number;
  syncTimestamp: number;
  theme: Settings['theme'];
  subtitles: TrackSubtitleOption[];
  selectedSubtitlePath: string | null;
  content: SubtitleContent | null;
  loading: boolean;
  settings: DesktopLyricsSettings;
}

export type DesktopLyricsCommand =
  | { type: 'toggle-play' }
  | { type: 'prev-track' }
  | { type: 'next-track' }
  | { type: 'seek'; seconds: number }
  | { type: 'select-subtitle'; path: string };

export interface DesktopLyricsCursorEvent {
  relX: number;
  relY: number;
  inside: boolean;
}

export interface Settings {
  volume: number; playbackRate: number; repeat: 'off' | 'all' | 'one'; shuffle: boolean;
  playback: { workId: string; trackPath: string; currentTime: number } | null;
  theme: 'dark-pink' | 'dark-blue' | 'dark-green' | 'light-pink' | 'light-blue' | 'light-ivory';
  libraryZoom: number;
  backgroundSync?: boolean;
  lanHost?: string;
  remoteShutdownEnabled?: boolean;
  remoteShutdownDelaySec?: number;
  autoCheckUpdates?: boolean;
  ignoredUpdateVersion?: string;
  ignoredDuplicateRjIds?: string[];
  recentSearches?: string[];
  organizer?: OrganizerSettings;
  desktopLyrics?: DesktopLyricsSettings;
}
export type UpdateMode = 'installed' | 'portable' | 'dev';
export type UpdatePhase = 'idle' | 'checking' | 'available' | 'up-to-date' | 'downloading' | 'verifying' | 'extracting' | 'installing' | 'error';
export interface UpdateReleaseInfo {
  currentVersion: string;
  latestVersion: string;
  tagName: string;
  releaseUrl: string;
  notes: string;
  publishedAt: string;
  mode: UpdateMode;
  canAutoUpdate: boolean;
  assetName: string | null;
  assetSize: number;
}
export interface UpdateState {
  phase: UpdatePhase;
  mode: UpdateMode;
  currentVersion: string;
  update: UpdateReleaseInfo | null;
  receivedBytes: number;
  totalBytes: number;
  percent: number | null;
  error: string;
}
export interface SubtitleCue {
  startMs: number;
  endMs: number | null;
  text: string;
}
export interface TrackSubtitleOption {
  path: string;
  name: string;
  parent: string;
  extension: string;
  format: string;
  label: string;
  matched: boolean;
  score: number;
}
export interface SubtitleContent {
  path: string;
  name: string;
  format: string;
  timed: boolean;
  cues: SubtitleCue[];
}
export interface IgnoredWork {
  id: string;
  path?: string;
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
  ageCategory?: 'GEN' | 'R15' | 'R18' | '';
  seriesName?: string;
  metadataStatus?: 'local' | 'synced' | 'error';
  coverUrl?: string | null;
  removedAt: string;
}
export type DeleteWorksMode = 'trash' | 'permanent';
export interface DeleteWorksResult { mode: DeleteWorksMode; deletedIds: string[]; failures: string[]; library: Library }
export interface Library { roots: LibraryRoot[]; works: Work[]; playlists: Playlist[]; ignoredWorks?: IgnoredWork[]; settings: Settings; warnings: string[] }
export interface LanHost { name: string; address: string }
export interface RemotePowerStatus {
  supported: boolean;
  enabled: boolean;
  delaySec: number;
  pending: boolean;
  requestedAt: string | null;
  scheduledAt: string | null;
  remainingSec: number;
  requestedBy: string | null;
}
export interface LanStatus { active: boolean; host: string | null; mode?: 'auto' | 'fixed'; port: number | null; fingerprint: string | null; deviceCount: number; waitingForNetwork?: boolean }
export interface BackgroundSyncStatus { enabled: boolean; openAtLogin: boolean; preferredHost: string; daemonRunning?: boolean; active: boolean; lanStatus: LanStatus; powerStatus?: RemotePowerStatus; lastError: string }
export interface LanPairing { url: string; code: string; expiresAt: string | number }
export interface LanDevice { id: string; name: string; pairedAt: string }
export interface BatchSyncProgress { processed: number; total: number; matched: number; skipped: number; failed: number }
export interface BatchSyncResult extends Omit<BatchSyncProgress, 'processed'> { failures: string[]; duplicateGroups?: number }
export type DuplicateKind = 'exact' | 'mergeable' | 'conflict';
export interface DuplicateWorkSummary {
  id: string;
  title: string;
  rjId: string;
  path: string;
  rootId: string;
  rootName: string;
  coverUrl: string | null;
  audioCount: number;
  videoCount: number;
  subtitleCount: number;
  formats: string[];
  totalBytes: number;
  fileCount: number;
  modifiedAt: string;
  addedAt: string;
  metadataStatus: 'local' | 'synced' | 'error';
  favorite: boolean;
  playlistNames: string[];
  isPlaybackTarget: boolean;
  offline: boolean;
  isRoot: boolean;
}
export interface DuplicatePairPreview {
  keepId: string;
  sourceId: string;
  kind: DuplicateKind;
  addFiles: string[];
  addBytes: number;
  sharedCount: number;
  conflictFiles: string[];
  reason: string;
}
export interface DuplicateGroup {
  rjId: string;
  kind: DuplicateKind;
  recommendedKeepId: string;
  ignored: boolean;
  works: DuplicateWorkSummary[];
  pairs: DuplicatePairPreview[];
}
export interface DuplicateReport {
  groups: DuplicateGroup[];
  ignoredGroups: DuplicateGroup[];
}
export type ResolveDuplicatePayload =
  | { action: 'ignore'; rjId: string; ignored?: boolean }
  | { action: 'trash' | 'merge'; keepId: string; sourceId: string; migrateRefs?: boolean; expectedKind?: DuplicateKind };
export interface ResolveDuplicateResult {
  action: 'ignore' | 'trash' | 'merge';
  rjId?: string;
  ignored?: boolean;
  keepId?: string;
  sourceId?: string;
  mergedCount?: number;
  library: Library;
  duplicates: DuplicateReport;
}
export interface OrganizePreviewItem {
  workId: string;
  title: string;
  rjId: string | null;
  currentPath: string;
  targetPath: string;
  mode: OrganizerMode;
  willRename: boolean;
  willWriteIcon: boolean;
  status: 'ready' | 'unchanged' | 'conflict' | 'skip';
  reason: string;
}
export interface OrganizeResult {
  work: Work;
  previousId: string;
  renamed: boolean;
  linked: boolean;
  iconWritten: boolean;
  targetPath: string;
}
export interface BatchOrganizeProgress {
  processed: number;
  total: number;
  renamed: number;
  iconWritten: number;
  skipped: number;
  failed: number;
}
export interface BatchOrganizeResult extends Omit<BatchOrganizeProgress, 'processed'> {
  linked: number;
  failures: string[];
  idMap: Record<string, string>;
}
export interface AudioFocusState {
  supported: boolean;
  enabled: boolean;
  busy: boolean;
  restorePending?: boolean;
  error?: string;
}

export interface LibraryAPI {
  getAudioFocus?(): Promise<AudioFocusState>;
  setAudioFocus?(enabled: boolean): Promise<AudioFocusState>;
  onAudioFocusChanged?(callback: (state: AudioFocusState) => void): () => void;
  getLibrary(): Promise<Library>;
  getLanHosts(): Promise<LanHost[]>;
  getLanStatus(): Promise<LanStatus>;
  startLan(host: string): Promise<LanStatus>;
  getBackgroundSyncStatus?(): Promise<BackgroundSyncStatus>;
  setBackgroundSync?(enabled: boolean, preferredHost?: string): Promise<BackgroundSyncStatus>;
  createLanPairing(): Promise<LanPairing>;
  listLanDevices(): Promise<LanDevice[]>;
  revokeLanDevice(id: string): Promise<LanDevice[]>;
  cancelRemoteShutdown?(): Promise<BackgroundSyncStatus>;
  addRoot(path?: string): Promise<Library | null>;
  rescan(): Promise<Library>;
  removeRoot(id: string): Promise<Library>;
  removeWorks?(workId: string | string[]): Promise<Library>;
  restoreIgnoredWorks?(workId: string | string[]): Promise<Library>;
  deleteWorks?(workId: string | string[], options: { mode: DeleteWorksMode }): Promise<DeleteWorksResult>;
  createPlaylist(name: string): Promise<Library>;
  renamePlaylist(id: string, name: string): Promise<Library>;
  deletePlaylist(id: string): Promise<Library>;
  addWorkToPlaylist(id: string, workId: string | string[]): Promise<Library>;
  removeWorkFromPlaylist(id: string, workId: string | string[]): Promise<Library>;
  getEntries(workId: string): Promise<FileEntry[]>;
  getText(workId: string, relativePath: string): Promise<string>;
  getTrackSubtitles(workId: string, trackPath: string): Promise<TrackSubtitleOption[]>;
  getSubtitle(workId: string, relativePath: string): Promise<SubtitleContent>;
  updateWork(id: string, patch: Partial<Pick<Work, 'favorite' | 'title' | 'rjId' | 'lastPlayedAt'>>): Promise<Work>;
  syncMetadata(id: string, options?: { forceRefresh?: boolean; locale?: ScraperLocale }): Promise<Work>;
  batchSyncMetadata(workIds?: string[] | null): Promise<BatchSyncResult>;
  onBatchSyncProgress(callback: (progress: BatchSyncProgress) => void): () => void;
  previewOrganize?(workIds?: string[] | null, options?: { rename?: boolean; folderIcon?: boolean; forceIcon?: boolean }): Promise<OrganizePreviewItem[]>;
  organizeWork?(id: string, options?: { rename?: boolean; folderIcon?: boolean; forceIcon?: boolean }): Promise<OrganizeResult>;
  batchOrganize?(workIds?: string[] | null, options?: { rename?: boolean; folderIcon?: boolean; forceIcon?: boolean }): Promise<BatchOrganizeResult>;
  getDuplicates?(): Promise<DuplicateReport>;
  previewDuplicateResolution?(keepId: string, sourceId: string): Promise<DuplicatePairPreview>;
  resolveDuplicate?(payload: ResolveDuplicatePayload): Promise<ResolveDuplicateResult>;
  onBatchOrganizeProgress?(callback: (progress: BatchOrganizeProgress) => void): () => void;
  pickMoveRoot?(): Promise<string | null>;
  clearMetadataCache?(): Promise<{ cleared: boolean }>;
  clearFingerprintCache?(): Promise<{ cleared: boolean }>;
  openVideo(workId: string, relativePath: string): Promise<void>;
  pickCover(id: string): Promise<Work | null>;
  saveSettings(patch: Partial<Settings>): Promise<Settings>;
  showInFolder(workId: string, relativePath?: string): Promise<void>;
  showIgnoredInFolder?(workId: string): Promise<void>;
  openDLsite(rjId: string): Promise<void>;
  openCreatorProfile(): Promise<void>;
  onNavigate(callback: (direction: 'back' | 'forward') => void): () => void;
  onLibraryChanged?(callback: () => void): () => void;
  windowControl(action: 'minimize' | 'maximize' | 'close'): void;
  getDesktopLyricsState?(): Promise<DesktopLyricsPayload>;
  updateDesktopLyricsSettings?(patch: Partial<DesktopLyricsSettings>): Promise<DesktopLyricsSettings>;
  syncDesktopLyricsPlayback?(snapshot: Omit<DesktopLyricsPayload, 'settings'>): void;
  sendDesktopLyricsCommand?(command: DesktopLyricsCommand): void;
  setDesktopLyricsPassthrough?(passthrough: boolean): void;
  startDesktopLyricsDrag?(mode: 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'): void;
  moveDesktopLyricsDrag?(delta?: { dx: number; dy: number }): void;
  endDesktopLyricsDrag?(): Promise<DesktopLyricsSettings>;
  onDesktopLyricsState?(callback: (payload: DesktopLyricsPayload) => void): () => void;
  onDesktopLyricsSettings?(callback: (settings: DesktopLyricsSettings) => void): () => void;
  onDesktopLyricsCommand?(callback: (command: DesktopLyricsCommand) => void): () => void;
  onDesktopLyricsCursor?(callback: (cursor: DesktopLyricsCursorEvent) => void): () => void;
  getUpdateState?(): Promise<UpdateState>;
  checkForUpdates?(options?: { silent?: boolean }): Promise<UpdateState>;
  startUpdate?(): Promise<UpdateState>;
  cancelUpdate?(): Promise<UpdateState>;
  openUpdateRelease?(): Promise<void>;
  onUpdateState?(callback: (state: UpdateState) => void): () => void;
}
declare global { interface Window { onkyou?: LibraryAPI } }
