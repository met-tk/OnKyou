import type { DesktopLyricsSettings, Library, LiveAsrSettings, OrganizerSettings, Settings } from './types';

export const LIVE_ASR_SUBTITLE_PATH = '__onkyou_live_asr__';

export const defaultLiveAsr: LiveAsrSettings = {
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
};

export const defaultDesktopLyrics: DesktopLyricsSettings = {
  enabled: false,
  locked: false,
  mode: 'scroll',
  align: 'center',
  compactContext: 'next',
  fontSize: 28,
  palette: 'theme',
  offsetMs: 0,
  bounds: null,
};

export const defaultOrganizer: OrganizerSettings = {
  scraperLocale: 'ja_jp',
  scraperSleepIntervalMs: 500,
  autoRenameOnMatch: false,
  autoFolderIconOnMatch: false,
  mode: 'RENAME',
  template: 'age_cat[maker_name][rjcode] work_name cv_list_str',
  moveRoot: '',
  moveTemplate: 'maker_name/series_name/age_cat[rjcode] work_name cv_list_str',
  releaseDateFormat: '%y%m%d',
  excludeSquareBrackets: true,
  illegalCharToFullWidth: true,
  makeFolderIcon: true,
  removeJpgFile: true,
  delimiter: ' ',
  cvListLeft: '(CV ',
  cvListRight: ')',
  tagsMaxNumber: 5,
  tagsOrderedList: [],
  ageCatMapGen: '全年龄',
  ageCatMapR15: 'R15',
  ageCatMapR18: 'R18',
  ageCatLeft: '(',
  ageCatRight: ')',
  ageCatIgnoreR18: true,
  seriesNameLeft: '',
  seriesNameRight: '',
};

export const defaultSettings: Settings = {
  volume: .7,
  playbackRate: 1,
  repeat: 'off',
  shuffle: false,
  playback: null,
  theme: 'dark-pink',
  libraryZoom: 1,
  backgroundSync: false,
  lanHost: 'auto',
  remoteShutdownEnabled: false,
  remoteShutdownDelaySec: 60,
  autoCheckUpdates: true,
  ignoredUpdateVersion: '',
  ignoredDuplicateRjIds: [],
  recentSearches: [],
  organizer: defaultOrganizer,
  desktopLyrics: defaultDesktopLyrics,
  liveAsr: defaultLiveAsr,
};

export const emptyLibrary: Library = { roots: [], works: [], playlists: [], warnings: [], settings: defaultSettings };

export function formatIpcError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  return raw.replace(/^Error invoking remote method '[^']+':\s*(?:[A-Za-z0-9_]+Error:\s*|Error:\s*)?/, '').trim() || raw;
}
