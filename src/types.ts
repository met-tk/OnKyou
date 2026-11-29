export interface LibraryRoot { id: string; path: string; name: string; addedAt: string; error?: string }
export interface Playlist { id: string; name: string; workIds: string[]; createdAt: string; updatedAt: string }
export interface Work {
  id: string; rootId: string; path: string; title: string; rjId: string | null;
  circle: string; cvs: string[]; tags: string[]; description: string;
  coverUrl: string | null; audioCount: number; videoCount: number; formats: string[];
  addedAt: string; modifiedAt: string; favorite: boolean;
  lastPlayedAt?: string; metadataStatus?: 'local' | 'synced' | 'error';
}
export interface FileEntry {
  path: string; name: string; parent: string; type: 'folder' | 'audio' | 'video' | 'image' | 'text' | 'file';
  size: number; extension: string; url: string | null;
}
export interface Settings {
  volume: number; playbackRate: number; repeat: 'off' | 'all' | 'one'; shuffle: boolean;
  playback: { workId: string; trackPath: string; currentTime: number } | null;
  theme: 'dark-pink' | 'dark-blue' | 'dark-green' | 'light-pink' | 'light-blue' | 'light-ivory';
  libraryZoom: number;
  backgroundSync?: boolean;
  lanHost?: string;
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
export interface Library { roots: LibraryRoot[]; works: Work[]; playlists: Playlist[]; settings: Settings; warnings: string[] }
export interface LanHost { name: string; address: string }
export interface LanStatus { active: boolean; host: string | null; mode?: 'auto' | 'fixed'; port: number | null; fingerprint: string | null; deviceCount: number; waitingForNetwork?: boolean }
export interface BackgroundSyncStatus { enabled: boolean; openAtLogin: boolean; preferredHost: string; active: boolean; lanStatus: LanStatus; lastError: string }
export interface LanPairing { url: string; code: string; expiresAt: string | number }
export interface LanDevice { id: string; name: string; pairedAt: string }
export interface BatchSyncProgress { processed: number; total: number; matched: number; skipped: number; failed: number }
export interface BatchSyncResult extends Omit<BatchSyncProgress, 'processed'> { failures: string[] }
export interface LibraryAPI {
  getLibrary(): Promise<Library>;
  getLanHosts(): Promise<LanHost[]>;
  getLanStatus(): Promise<LanStatus>;
  startLan(host: string): Promise<LanStatus>;
  stopLan(): Promise<LanStatus>;
  getBackgroundSyncStatus?(): Promise<BackgroundSyncStatus>;
  setBackgroundSync?(enabled: boolean, preferredHost?: string): Promise<BackgroundSyncStatus>;
  createLanPairing(): Promise<LanPairing>;
  listLanDevices(): Promise<LanDevice[]>;
  revokeLanDevice(id: string): Promise<LanDevice[]>;
  addRoot(path?: string): Promise<Library | null>;
  rescan(): Promise<Library>;
  removeRoot(id: string): Promise<Library>;
  createPlaylist(name: string): Promise<Library>;
  renamePlaylist(id: string, name: string): Promise<Library>;
  deletePlaylist(id: string): Promise<Library>;
  addWorkToPlaylist(id: string, workId: string): Promise<Library>;
  removeWorkFromPlaylist(id: string, workId: string): Promise<Library>;
  getEntries(workId: string): Promise<FileEntry[]>;
  getText(workId: string, relativePath: string): Promise<string>;
  getTrackSubtitles(workId: string, trackPath: string): Promise<TrackSubtitleOption[]>;
  getSubtitle(workId: string, relativePath: string): Promise<SubtitleContent>;
  updateWork(id: string, patch: Partial<Pick<Work, 'favorite' | 'title' | 'rjId' | 'lastPlayedAt'>>): Promise<Work>;
  syncMetadata(id: string): Promise<Work>;
  batchSyncMetadata(): Promise<BatchSyncResult>;
  onBatchSyncProgress(callback: (progress: BatchSyncProgress) => void): () => void;
  openVideo(workId: string, relativePath: string): Promise<void>;
  pickCover(id: string): Promise<Work | null>;
  saveSettings(patch: Partial<Settings>): Promise<Settings>;
  showInFolder(workId: string, relativePath?: string): Promise<void>;
  openDLsite(rjId: string): Promise<void>;
  openCreatorProfile(): Promise<void>;
  onNavigate(callback: (direction: 'back' | 'forward') => void): () => void;
  windowControl(action: 'minimize' | 'maximize' | 'close'): void;
}
declare global { interface Window { otoha?: LibraryAPI } }
