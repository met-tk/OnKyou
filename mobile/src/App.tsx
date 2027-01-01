import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowDownAZ, ArrowDownWideNarrow, ArrowLeft, ArrowRight, ArrowUp, AudioLines, Calendar, Captions, Check, CheckCheck, ChevronDown, ChevronRight,
  Clock3, Disc3, ExternalLink, Eye, EyeOff, FileText, Folder, FolderOpen, FolderPlus, Hash, Heart,
  Image as ImageIcon, ImagePlus, List, ListChecks, ListMusic, ListOrdered,
  ListPlus, LoaderCircle, LockOpen, Mic, Moon, Music2, Palette, Pause, Pencil, Play, Plus, Power,
  RefreshCw, Repeat1, Repeat2, RotateCcw, RotateCw, ScanLine, Search, Settings2,
  Shield, Shuffle, SkipBack, SkipForward, Smartphone, Sparkles, Tag, Tags, Trash2, Unplug, Users, Video, Wifi, X,
} from 'lucide-react';
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import {
  LIVE_ASR_SUBTITLE_ID, buildLiveSubtitleCacheKey, clearCachedLiveSubtitles, clearImageCache, evictCachedImage,
  fetchLanLibraryIfChanged, fetchLanLiveSubtitle, fetchLanLiveSubtitleStatus, fetchLibrary, fetchSubtitle,
  fetchTrackSubtitles, fetchWorkEntries, focusLanLiveSubtitle, formatLiveCuesForFloatingLyrics, getCachedImage,
  getImage, isRangeCovered, mergeLiveSubtitleCues, native, readCachedLiveSubtitle, readMobileLiveSubtitleDisplayMode,
  readMobileLiveSubtitlesEnabled, writeCachedLiveSubtitle, writeMobileLiveSubtitleDisplayMode,
  writeMobileLiveSubtitlesEnabled,
  type BatchSyncProgress, type CoveredRange, type FloatingLyricsState, type LanLiveSubtitleStatus, type LibraryResponse,
  type LibrarySource, type LiveSubtitleDisplayMode, type LocalSettings, type MobileEntry, type MobileSubtitleOption,
  type MobileUpdateState, type MobileWork, type Pairing, type PlaybackState, type QueueItemSummary, type QueueTrack,
  type RemotePowerStatus, type RemoteShutdownPhase, type SubtitleContentResponse, type SubtitleCue,
} from './api';
import { FilePeekOverlay, FilePeekTrigger, type FilePeekState } from './FilePeek';
import ImageLightbox from './ImageLightbox';
import MarqueeText from './MarqueeText';
import PlaylistSheet from './PlaylistSheet';
import QueueSheet from './QueueSheet';
import SleepSheet, { formatSleepClock } from './SleepSheet';
import SubtitleView, { type LiveSubtitlePhase, type LiveSubtitleViewState } from './SubtitleView';
import TextPreviewModal from './TextPreviewModal';
import UpdateSheet, { UpdateSettings } from './UpdateSheet';
import WorkDetailHeader, { type WorkDetailMode } from './WorkDetailHeader';
import { isUpdating, updateError } from '../../shared/updates';
import { filterRecentSearches, pushRecentSearch, removeRecentSearch, sanitizeRecentSearches } from '../../shared/recentSearches';
import {
  collectSearchFacets,
  EMPTY_STRUCTURED_FILTER,
  filterFacetItems,
  hasFacetValue,
  matchesStructuredFilter,
  scoreWorkSearch,
  toggleFacetValue,
  tokenizeSearchQuery,
  type StructuredSearchFilter,
} from '../../shared/search';
import { compareReleaseDate, compareWorkCode } from '../../shared/sort';
import { cleanCopyValue, copyTextToClipboard, type CopyFieldKind } from '../../shared/copyText';
import { version as appVersion } from '../package.json';

type Shelf = 'all' | 'recent' | 'favorites' | string;
const ROOT_SHELF_PREFIX = 'root:';
type Screen = 'library' | 'work' | 'player' | 'connection' | 'settings' | 'sources';
type ThemeId = 'dark-pink' | 'night-blue' | 'ink-green' | 'light-pink' | 'mist-blue' | 'warm-cream';
type GridColumns = 1 | 2 | 3;
type ViewMode = 'grid' | 'list';
type SortMode = 'added' | 'title' | 'recent' | 'rj-asc' | 'rj-desc' | 'release-desc' | 'release-asc' | 'playlist';
type FormatFilter = 'all' | 'FLAC' | 'WAV' | 'MP3' | 'MP4';
type LibraryFilter = { tags: string[]; cvs: string[]; circle: string | null } | null;

function normalizeLibraryFilter(next: { tags: string[]; cvs: string[]; circle: string | null } | null): LibraryFilter {
  if (!next) return null;
  const circle = next.circle?.trim() || null;
  const tags = next.tags.map(item => item.trim()).filter(Boolean);
  const cvs = next.cvs.map(item => item.trim()).filter(Boolean);
  if (!circle && tags.length === 0 && cvs.length === 0) return null;
  return { tags, cvs, circle };
}

const CREATOR_URL = 'https://space.bilibili.com/24340298?spm_id_from=333.1007.0.0';
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;
const FORMAT_FILTERS: FormatFilter[] = ['all', 'FLAC', 'WAV', 'MP3', 'MP4'];
const LOCALE_OPTIONS: { value: LocalSettings['scraperLocale']; label: string }[] = [
  { value: 'zh_cn', label: '简中' },
  { value: 'zh_tw', label: '繁中' },
  { value: 'ja_jp', label: '日语' },
  { value: 'en_us', label: 'English' },
  { value: 'ko_kr', label: '한국어' },
];

const themeOptions: { id: ThemeId; name: string; mode: '暗色' | '亮色'; swatches: [string, string, string] }[] = [
  { id: 'dark-pink', name: '暗粉', mode: '暗色', swatches: ['#1d1720', '#342634', '#e4b4ca'] },
  { id: 'night-blue', name: '夜蓝', mode: '暗色', swatches: ['#121c2b', '#23364c', '#acc8e2'] },
  { id: 'ink-green', name: '墨绿', mode: '暗色', swatches: ['#101b18', '#22362e', '#badbc7'] },
  { id: 'light-pink', name: '亮粉', mode: '亮色', swatches: ['#fbf8f8', '#eedee5', '#995b78'] },
  { id: 'mist-blue', name: '雾蓝', mode: '亮色', swatches: ['#f8fafb', '#e1eaf0', '#567a98'] },
  { id: 'warm-cream', name: '米白', mode: '亮色', swatches: ['#faf8f1', '#ebe7d9', '#75684e'] },
];

function readStorage(key: string, legacyKey?: string): string | null {
  try {
    return localStorage.getItem(key) ?? (legacyKey ? localStorage.getItem(legacyKey) : null);
  } catch {
    return null;
  }
}

function readTheme(): ThemeId {
  const stored = readStorage('onkyou.mobile.theme', 'otoha.mobile.theme');
  if (themeOptions.some(option => option.id === stored)) return stored as ThemeId;
  return 'dark-pink';
}

function readSpeed(): number {
  const stored = Number(readStorage('onkyou.mobile.speed', 'otoha.mobile.speed'));
  if ((SPEEDS as readonly number[]).includes(stored)) return stored;
  return 1;
}

function readColumns(): GridColumns {
  const stored = readStorage('onkyou.mobile.columns', 'otoha.mobile.columns');
  if (stored === '1') return 1;
  if (stored === '3') return 3;
  return 2;
}

function readViewMode(): ViewMode {
  return readStorage('onkyou.mobile.viewMode') === 'list' ? 'list' : 'grid';
}

function readWorkDetailMode(): WorkDetailMode {
  const stored = readStorage('onkyou.mobile.workDetailMode');
  if (stored === 'collapse' || stored === 'compact') return stored;
  return 'classic';
}

function readSource(): LibrarySource | null {
  const s = readStorage('onkyou.mobile.source');
  return s === 'local' || s === 'lan' ? s : null;
}

function readAutoCheckUpdates(): boolean {
  return readStorage('onkyou.mobile.autoCheckUpdates') !== 'false';
}

function readIgnoredUpdateVersion(): string {
  return readStorage('onkyou.mobile.ignoredUpdateVersion') || '';
}

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V, limit = 40) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > limit) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

const EMPTY_WORK_ID_SET = new Set<string>();

interface PlaybackClockSnapshot {
  positionMs: number;
  durationMs: number;
  sleepMode: 'off' | 'timer' | 'track';
  sleepRemainingMs: number;
  remoteShutdownPhase: RemoteShutdownPhase;
  remoteShutdownRemainingSec: number;
}

const initialPlayback: PlaybackState = {
  workId: null, entryId: null, source: 'local', title: '', artist: '', coverPath: null,
  playing: false, error: null, positionMs: 0, durationMs: 0, index: 0, count: 0, repeatMode: 0,
  shuffle: false, speed: 1, queue: [], sleepMode: 'off', sleepRemainingMs: 0,
  sleepShutdownPc: false, remoteShutdownPhase: 'idle', remoteShutdownRemainingSec: 0, remoteShutdownMessage: '',
};

function sameBackgroundPlaybackSnapshot(prev: PlaybackState, next: PlaybackState): boolean {
  return prev.workId === next.workId
    && prev.entryId === next.entryId
    && prev.source === next.source
    && Boolean(prev.video) === Boolean(next.video)
    && Boolean(prev.videoListening) === Boolean(next.videoListening)
    && prev.title === next.title
    && prev.artist === next.artist
    && prev.coverPath === next.coverPath
    && prev.playing === next.playing
    && prev.error === next.error
    && prev.index === next.index
    && prev.count === next.count
    && prev.repeatMode === next.repeatMode
    && Boolean(prev.shuffle) === Boolean(next.shuffle)
    && prev.speed === next.speed
    && prev.sleepMode === next.sleepMode
    && Boolean(prev.sleepShutdownPc) === Boolean(next.sleepShutdownPc)
    && prev.remoteShutdownPhase === next.remoteShutdownPhase
    && prev.remoteShutdownRemainingSec === next.remoteShutdownRemainingSec
    && prev.remoteShutdownMessage === next.remoteShutdownMessage;
}

const initialFloatingLyrics: FloatingLyricsState = {
  enabled: false,
  locked: false,
  overlayGranted: false,
  ignoringBatteryOptimizations: true,
  compactContext: 'next',
};

interface LiveSubtitleTrackState {
  trackKey: string;
  phase: LiveSubtitlePhase;
  seq: number;
  cues: SubtitleCue[];
  coveredRanges: CoveredRange[];
  durationMs: number;
  bufferedUntilMs: number;
  progressPct: number;
  error: string;
  fromCache: boolean;
}

function emptyLiveSubtitleSession(trackKey = ''): LiveSubtitleTrackState {
  return {
    trackKey,
    phase: 'idle',
    seq: 0,
    cues: [],
    coveredRanges: [],
    durationMs: 0,
    bufferedUntilMs: 0,
    progressPct: 0,
    error: '',
    fromCache: false,
  };
}

function formatTime(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/ECONNREFUSED|Failed to connect|timeout|unreachable|UnknownHost/i.test(message)) {
    return '连接不到电脑。请确认音境仍在运行，且手机与电脑连接同一 Wi-Fi。';
  }
  if (/401|403|revoked|授权/i.test(message)) return '这台手机的授权已失效，请在电脑端重新配对。';
  if (/SSL|certificate|fingerprint|证书/i.test(message)) return '电脑身份验证失败。请重新扫描电脑当前显示的二维码。';
  return message || '操作失败，请稍后重试。';
}

function useCover(path: string | null, revision: string | number) {
  const cachedInitial = getCachedImage(path, revision);
  const [source, setSource] = useState<string | null>(cachedInitial);
  const [visible, setVisible] = useState<boolean>(Boolean(cachedInitial));
  const loadedPathRef = useRef<string | null>(path);
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (visible || !element.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: '300px' });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [visible]);
  useEffect(() => {
    let active = true;
    if (!path) {
      loadedPathRef.current = null;
      setSource(null);
      return;
    }
    const cached = getCachedImage(path, revision);
    if (cached) {
      loadedPathRef.current = path;
      setSource(cached);
      return;
    }
    if (loadedPathRef.current !== path) {
      loadedPathRef.current = path;
      setSource(null);
    }
    if (visible) {
      getImage(path, revision).then(url => { if (active) setSource(url); }).catch(() => {});
    }
    return () => { active = false; };
  }, [path, revision, visible]);
  const handleError = useCallback(() => {
    evictCachedImage(path, revision);
    setSource(null);
  }, [path, revision]);
  return { element, source, handleError };
}

const Cover = memo(function Cover({ path, title, className = '', revision = 0, fallback = 'disc' }: { path: string | null; title: string; className?: string; revision?: string | number; fallback?: 'disc' | 'image' | 'video' }) {
  const { element, source, handleError } = useCover(path, revision);
  return (
    <div className={`cover ${className}`} ref={element}>
      {source
        ? <img src={source} alt={fallback === 'image' ? title : `${title}封面`} draggable={false} decoding="async" onError={handleError} />
        : <div className="cover-fallback">{fallback === 'image' ? <ImageIcon size={28} strokeWidth={1.25} /> : fallback === 'video' ? <Video size={26} strokeWidth={1.35} /> : <Disc3 size={38} strokeWidth={1.25} />}</div>}
    </div>
  );
});

const LibraryCatalog = memo(function LibraryCatalog({
  works,
  viewMode,
  columns,
  revision,
  selectMode,
  selectedWorkIds,
  onOpenWork,
  onLongPressWork,
  onToggleSelect,
}: {
  works: MobileWork[];
  viewMode: ViewMode;
  columns: GridColumns;
  revision?: string | number;
  selectMode: boolean;
  selectedWorkIds: Set<string>;
  onOpenWork: (work: MobileWork) => void;
  onLongPressWork: (workId: string) => void;
  onToggleSelect: (workId: string) => void;
}) {
  if (works.length === 0) return null;
  if (viewMode === 'list') {
    return (
      <div className="work-list">
        {works.map(item => {
          const picked = selectMode && selectedWorkIds.has(item.id);
          return (
            <LongPressButton
              key={item.id}
              className={`work-list-row ${picked ? 'selected' : ''}`}
              onLongPress={() => { if (!selectMode) onLongPressWork(item.id); }}
              onClick={() => { if (selectMode) onToggleSelect(item.id); else onOpenWork(item); }}
            >
              <Cover path={item.coverUrl} title={item.title} revision={revision} />
              <div className="work-list-info">
                <strong>{item.title}</strong>
                <span>{[item.circle, item.rjId, `${item.audioCount} 轨`].filter(Boolean).join(' · ')}</span>
              </div>
              {selectMode
                ? <span className={`card-select-mark static ${picked ? 'checked' : ''}`}>{picked && <Check size={14} />}</span>
                : item.favorite && <Heart size={15} fill="currentColor" className="list-fav-icon" />}
            </LongPressButton>
          );
        })}
      </div>
    );
  }
  return (
    <div className="work-grid" data-columns={columns}>
      {works.map(item => {
        const picked = selectMode && selectedWorkIds.has(item.id);
        return (
          <LongPressButton
            className={`work-card ${picked ? 'selected' : ''}`}
            key={item.id}
            onLongPress={() => { if (!selectMode) onLongPressWork(item.id); }}
            onClick={() => { if (selectMode) onToggleSelect(item.id); else onOpenWork(item); }}
          >
            <div className="work-cover-box">
              <Cover path={item.coverUrl} title={item.title} revision={revision} />
              {item.favorite && !selectMode && <span className="card-fav-mark" aria-hidden="true"><Heart size={12} fill="currentColor" /></span>}
              {selectMode && <span className={`card-select-mark ${picked ? 'checked' : ''}`}>{picked && <Check size={14} />}</span>}
            </div>
            <span className="work-title">{item.title}</span>
            <span className="work-circle">{item.circle || item.rjId || `${item.audioCount} 条音轨`}</span>
            {item.cvs?.length > 0 && <span className="work-cvs">{item.cvs.join('、')}</span>}
          </LongPressButton>
        );
      })}
    </div>
  );
});

const MiniVideoStatus = memo(function MiniVideoStatus({
  error,
  clockRef,
  subscribe,
}: {
  error: string | null;
  clockRef: React.RefObject<PlaybackClockSnapshot>;
  subscribe: (listener: () => void) => () => void;
}) {
  const [, setTick] = useState(0);
  useEffect(() => subscribe(() => setTick(v => (v + 1) & 0xffff)), [subscribe]);
  if (error) return <small role="alert">{error}</small>;
  const snap = clockRef.current;
  const timeText = `${formatTime(snap.positionMs)}${snap.durationMs > 0 ? ` / ${formatTime(snap.durationMs)}` : ''}`;
  const sleepTag = snap.sleepMode === 'timer'
    ? ` · 定时 ${formatSleepClock(snap.sleepRemainingMs)}`
    : snap.sleepMode === 'track'
      ? ' · 播完暂停'
      : snap.remoteShutdownPhase === 'scheduled' && snap.remoteShutdownRemainingSec > 0
        ? ` · 关机 ${snap.remoteShutdownRemainingSec}s`
        : '';
  return <small>{timeText}{sleepTag}</small>;
});

function LongPressButton({
  onLongPress,
  onClick,
  delayMs = 450,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { onLongPress: () => void; delayMs?: number }) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const firedRef = useRef(false);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startRef.current = null;
  };

  useEffect(() => clearTimer, []);

  return (
    <button
      {...props}
      onContextMenu={event => { event.preventDefault(); props.onContextMenu?.(event); }}
      onPointerDown={event => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        firedRef.current = false;
        clearTimer();
        startRef.current = { x: event.clientX, y: event.clientY };
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          firedRef.current = true;
          try { navigator.vibrate?.(15); } catch { /* ignore */ }
          onLongPress();
        }, delayMs);
        props.onPointerDown?.(event);
      }}
      onPointerMove={event => {
        if (startRef.current) {
          const dx = event.clientX - startRef.current.x;
          const dy = event.clientY - startRef.current.y;
          if (Math.hypot(dx, dy) > 10) clearTimer();
        }
        props.onPointerMove?.(event);
      }}
      onPointerUp={event => { clearTimer(); props.onPointerUp?.(event); }}
      onPointerCancel={event => { clearTimer(); firedRef.current = false; props.onPointerCancel?.(event); }}
      onPointerLeave={event => { clearTimer(); props.onPointerLeave?.(event); }}
      onClick={event => {
        if (firedRef.current) {
          event.preventDefault();
          event.stopPropagation();
          firedRef.current = false;
          return;
        }
        onClick?.(event);
      }}
    />
  );
}

function App() {
  const [librarySource, setLibrarySource] = useState<LibrarySource>(() => readSource() ?? 'local');
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [localLibrary, setLocalLibrary] = useState<LibraryResponse | null>(null);
  const [lanLibrary, setLanLibrary] = useState<LibraryResponse | null>(null);
  const [localSettings, setLocalSettings] = useState<LocalSettings>({ scraperLocale: 'zh_cn', scraperSleepIntervalMs: 300 });

  const [screen, setScreen] = useState<Screen>('connection');
  const [playlistDrawerOpen, setPlaylistDrawerOpen] = useState(false);
  const [settingsReturnScreen, setSettingsReturnScreen] = useState<'library' | 'connection'>('library');
  const [sourcesReturnScreen, setSourcesReturnScreen] = useState<'library' | 'settings'>('library');
  const [playerReturnScreen, setPlayerReturnScreen] = useState<'library' | 'work'>('library');

  const [theme, setTheme] = useState<ThemeId>(readTheme);
  const [shelf, setShelf] = useState<Shelf>('all');
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchPanelMode, setSearchPanelMode] = useState<'history' | 'facets'>('history');
  const [draftFilter, setDraftFilter] = useState<StructuredSearchFilter>(EMPTY_STRUCTURED_FILTER);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('onkyou.mobile.recentSearches');
      return raw ? sanitizeRecentSearches(JSON.parse(raw)) : [];
    } catch {
      return [];
    }
  });
  const searchWrapRef = useRef<HTMLFormElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [formatFilter, setFormatFilter] = useState<FormatFilter>('all');
  const [sortMode, setSortMode] = useState<SortMode>('added');
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>(null);

  const [work, setWork] = useState<MobileWork | null>(null);
  const activeWorkIdRef = useRef<string | null>(null);
  const workActionSeqRef = useRef(0);
  const openWorkSeqRef = useRef(0);
  activeWorkIdRef.current = work?.id ?? null;
  const sourceRef = useRef<LibrarySource>(librarySource);
  sourceRef.current = librarySource;
  const screenRef = useRef<Screen>(screen);
  screenRef.current = screen;
  const pairingEpochRef = useRef(0);
  const refreshSeqRef = useRef<{ local: number; lan: number }>({ local: 0, lan: 0 });
  const refreshCountRef = useRef(0);
  const userNavigatedRef = useRef(false);
  const [entries, setEntries] = useState<MobileEntry[]>([]);
  const audioEntries = useMemo(() => entries.filter(entry => entry.type === 'audio' && entry.url && entry.extension.toLowerCase() !== '.wma'), [entries]);
  const imageEntries = useMemo(() => entries.filter(entry => entry.type === 'image' && entry.url), [entries]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [playback, setPlayback] = useState<PlaybackState>(initialPlayback);
  const playbackRef = useRef<PlaybackState>(initialPlayback);
  playbackRef.current = playback;
  const [qrInput, setQrInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [workError, setWorkError] = useState('');
  const [sleepError, setSleepError] = useState('');
  const [playlistError, setPlaylistError] = useState('');
  const [speed, setSpeed] = useState(readSpeed);
  const [columns, setColumns] = useState<GridColumns>(readColumns);
  const [viewMode, setViewMode] = useState<ViewMode>(readViewMode);
  const [workDetailMode, setWorkDetailMode] = useState<WorkDetailMode>(readWorkDetailMode);
  const [seekPosition, setSeekPosition] = useState<number | null>(null);
  const [online, setOnline] = useState(false);
  const [focusEntryId, setFocusEntryId] = useState<string | null>(null);
  const [locatingTrack, setLocatingTrack] = useState(false);

  const [subtitleOpen, setSubtitleOpen] = useState(false);
  const [trackSubtitles, setTrackSubtitles] = useState<MobileSubtitleOption[]>([]);
  const trackSubtitlesRef = useRef<MobileSubtitleOption[]>([]);
  trackSubtitlesRef.current = trackSubtitles;
  const [selectedSubtitleId, setSelectedSubtitleId] = useState<string | null>(null);
  const selectedSubtitleIdRef = useRef<string | null>(null);
  selectedSubtitleIdRef.current = selectedSubtitleId;
  const [subtitleOwnerKey, setSubtitleOwnerKey] = useState<string | null>(null);
  const [subtitleContent, setSubtitleContent] = useState<SubtitleContentResponse | null>(null);
  const [subtitleListLoading, setSubtitleListLoading] = useState(false);
  const [subtitleContentLoading, setSubtitleContentLoading] = useState(false);
  const [subtitleError, setSubtitleError] = useState('');
  const [subtitleListReloadKey, setSubtitleListReloadKey] = useState(0);
  const [subtitleContentReloadKey, setSubtitleContentReloadKey] = useState(0);
  const [floatingLyrics, setFloatingLyrics] = useState<FloatingLyricsState>(initialFloatingLyrics);
  const floatingLyricsRef = useRef<FloatingLyricsState>(initialFloatingLyrics);
  floatingLyricsRef.current = floatingLyrics;
  const batteryPromptedRef = useRef(false);

  // LAN live subtitles state
  const [liveSubEnabled, setLiveSubEnabled] = useState<boolean>(readMobileLiveSubtitlesEnabled);
  const liveSubEnabledRef = useRef<boolean>(liveSubEnabled);
  liveSubEnabledRef.current = liveSubEnabled;
  const [liveDisplayMode, setLiveDisplayMode] = useState<LiveSubtitleDisplayMode>(readMobileLiveSubtitleDisplayMode);
  const [liveHostStatus, setLiveHostStatus] = useState<LanLiveSubtitleStatus | null>(null);
  const liveHostStatusRef = useRef<LanLiveSubtitleStatus | null>(null);
  liveHostStatusRef.current = liveHostStatus;
  const liveStatusFetchedAtRef = useRef<number>(0);
  const [liveTriggerNonce, setLiveTriggerNonce] = useState(0);
  const [liveSeekNonce, setLiveSeekNonce] = useState(0);
  const liveForceFreshNonceRef = useRef<number>(0);
  const liveManualNoticeRef = useRef<boolean>(false);
  const [liveSession, setLiveSession] = useState<LiveSubtitleTrackState>(() => emptyLiveSubtitleSession());
  const liveSessionRef = useRef<LiveSubtitleTrackState>(liveSession);
  liveSessionRef.current = liveSession;
  const activeLanFocusRef = useRef<{ workId: string; trackId: string } | null>(null);
  const livePollWakeRef = useRef<(() => void) | null>(null);
  const liveSeekBoostUntilRef = useRef<number>(0);
  const lastManualSeekAtRef = useRef<number>(0);
  const lastObservedPlaybackRef = useRef<{ trackKey: string; positionMs: number; wallMs: number; speed: number } | null>(null);
  const externalLiveSeekRef = useRef<(targetMs: number, prevMs: number) => void>(() => {});
  const lastFloatingSyncRef = useRef<{
    key: string;
    subtitleId: string | null;
    count: number;
    seq: number;
    displayMode: LiveSubtitleDisplayMode;
    at: number;
  }>({
    key: '',
    subtitleId: null,
    count: -1,
    seq: -1,
    displayMode: 'bilingual',
    at: 0,
  });

  const [workTab, setWorkTab] = useState<'files' | 'images'>('files');
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [filePeek, setFilePeek] = useState<FilePeekState | null>(null);
  const endFilePeek = useCallback(() => setFilePeek(null), []);
  const [sleepSheetOpen, setSleepSheetOpen] = useState(false);
  const sleepSheetOpenRef = useRef(false);
  sleepSheetOpenRef.current = sleepSheetOpen;
  const skippedPlaybackTickRef = useRef<{ seq: number; state: PlaybackState } | null>(null);
  const lanRevisionRef = useRef<string | number | null>(null);
  lanRevisionRef.current = lanLibrary?.revision ?? null;
  const [sleepCustomMinutes, setSleepCustomMinutes] = useState('');
  const [sleepShutdownIntent, setSleepShutdownIntent] = useState(false);
  const [remotePower, setRemotePower] = useState<RemotePowerStatus | null>(null);
  const [remotePowerLoading, setRemotePowerLoading] = useState(false);
  const [remotePowerBusy, setRemotePowerBusy] = useState(false);
  const powerReqSeqRef = useRef(0);
  const prevPowerPhaseRef = useRef<RemoteShutdownPhase>('idle');
  const [queueSheetOpen, setQueueSheetOpen] = useState(false);
  const [playlistSheetTarget, setPlaylistSheetTarget] = useState<string[] | null>(null);
  const [textPreviewEntry, setTextPreviewEntry] = useState<MobileEntry | null>(null);
  const [autoCheckUpdates, setAutoCheckUpdates] = useState<boolean>(readAutoCheckUpdates);
  const [ignoredUpdateVersion, setIgnoredUpdateVersion] = useState<string>(readIgnoredUpdateVersion);
  const [updateState, setUpdateState] = useState<MobileUpdateState | null>(null);
  const updateStateRef = useRef<MobileUpdateState | null>(null);
  updateStateRef.current = updateState;
  const [updateSheetOpen, setUpdateSheetOpen] = useState(false);
  const [updateCheckError, setUpdateCheckError] = useState('');
  const [updateSheetError, setUpdateSheetError] = useState('');
  const autoUpdatePromptedRef = useRef('');
  const lastUpdateCheck = useRef(0);
  const lastUpdateCheckSucceeded = useRef(false);
  const lastUpdateCheckFailedAt = useRef(0);
  const updateCheckEpoch = useRef(0);
  const updateActionInFlightRef = useRef(false);
  const favInFlightRef = useRef<Set<string>>(new Set());
  const quickPlayBusyRef = useRef(false);
  const playbackSeqRef = useRef(0);
  const playbackQueueSeqRef = useRef(0);
  const lyricsSeqRef = useRef(0);
  const [clearingCache, setClearingCache] = useState(false);
  const [clearingFingerprintCache, setClearingFingerprintCache] = useState(false);

  // Local multi-select & batch sync
  const [selectMode, setSelectMode] = useState(false);
  const [selectedWorkIds, setSelectedWorkIds] = useState<Set<string>>(new Set());
  const [batchSyncing, setBatchSyncing] = useState(false);
  const [batchProgress, setBatchProgress] = useState<BatchSyncProgress | null>(null);
  const [batchSummary, setBatchSummary] = useState<string>('');
  const [batchFailures, setBatchFailures] = useState<{ id: string; title: string; error: string }[]>([]);
  const [batchDetailsOpen, setBatchDetailsOpen] = useState(false);

  // Playlist editing inside drawer
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [renamingPlaylistId, setRenamingPlaylistId] = useState<string | null>(null);
  const [renamingPlaylistValue, setRenamingPlaylistValue] = useState('');
  const [confirmDeleteDrawerPlaylistId, setConfirmDeleteDrawerPlaylistId] = useState<string | null>(null);
  const [confirmRemoveRootId, setConfirmRemoveRootId] = useState<string | null>(null);
  const [hiddenModalOpen, setHiddenModalOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [confirmPermanentDelete, setConfirmPermanentDelete] = useState(false);
  const [deleteConfirmReady, setDeleteConfirmReady] = useState(false);
  const deleteSubmitRef = useRef(false);

  // Work detail inline metadata editor
  const [workEditorOpen, setWorkEditorOpen] = useState(false);
  const workEditorOpenRef = useRef(false);
  workEditorOpenRef.current = workEditorOpen;
  const [editTitle, setEditTitle] = useState('');
  const [editRjId, setEditRjId] = useState('');
  const [editCircle, setEditCircle] = useState('');
  const [editCvs, setEditCvs] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [workSyncing, setWorkSyncing] = useState(false);

  const playlistTrigger = useRef<HTMLButtonElement>(null);
  const playlistDrawer = useRef<HTMLElement>(null);
  const playlistClose = useRef<HTMLButtonElement>(null);
  const libraryScrollRef = useRef<HTMLElement>(null);
  const workScreenRef = useRef<HTMLElement>(null);
  const libraryScrollTopRef = useRef(0);
  const savedBaseLibraryScrollRef = useRef<number | null>(null);
  const workScrollMapRef = useRef<Map<string, number>>(new Map());
  const settingsScrollTopRef = useRef(0);
  const pendingWindowScrollRef = useRef<number | null>(null);
  const workEntriesCacheRef = useRef<Map<string, MobileEntry[]>>(new Map());
  const filterReturn = useRef<{ screen: 'work' | 'player'; work: MobileWork | null; entries: MobileEntry[]; expanded: Set<string>; playerReturnScreen: 'library' | 'work'; scrollY: number } | null>(null);
  const subtitleListCache = useRef<Map<string, MobileSubtitleOption[]>>(new Map());
  const subtitleContentCache = useRef<Map<string, SubtitleContentResponse>>(new Map());
  const subtitleOwnerRef = useRef<string | null>(null);
  const [playerWorkEntries, setPlayerWorkEntries] = useState<MobileEntry[]>([]);
  const playbackClockRef = useRef<PlaybackClockSnapshot>({
    positionMs: 0,
    durationMs: 0,
    sleepMode: 'off',
    sleepRemainingMs: 0,
    remoteShutdownPhase: 'idle',
    remoteShutdownRemainingSec: 0,
  });
  const playbackClockSubsRef = useRef<Set<() => void>>(new Set());
  const subscribePlaybackClock = useCallback((listener: () => void) => {
    playbackClockSubsRef.current.add(listener);
    return () => { playbackClockSubsRef.current.delete(listener); };
  }, []);
  const publishPlaybackClock = useCallback((state: PlaybackState) => {
    const mode = state.sleepMode === 'timer' || state.sleepMode === 'track' ? state.sleepMode : 'off';
    const phase: RemoteShutdownPhase = (
      state.remoteShutdownPhase === 'sending'
      || state.remoteShutdownPhase === 'scheduled'
      || state.remoteShutdownPhase === 'cancelled'
      || state.remoteShutdownPhase === 'error'
    ) ? state.remoteShutdownPhase : 'idle';
    playbackClockRef.current = {
      positionMs: state.positionMs ?? 0,
      durationMs: state.durationMs ?? 0,
      sleepMode: mode,
      sleepRemainingMs: typeof state.sleepRemainingMs === 'number' ? state.sleepRemainingMs : 0,
      remoteShutdownPhase: phase,
      remoteShutdownRemainingSec: typeof state.remoteShutdownRemainingSec === 'number' ? state.remoteShutdownRemainingSec : 0,
    };
    for (const listener of playbackClockSubsRef.current) listener();
  }, []);

  const library = librarySource === 'local' ? localLibrary : lanLibrary;
  const setActiveLibrary = useCallback((next: LibraryResponse | null, src: LibrarySource = librarySource) => {
    if (src === 'local') setLocalLibrary(next);
    else setLanLibrary(next);
  }, [librarySource]);

  const resetLibraryScroll = useCallback(() => {
    libraryScrollTopRef.current = 0;
    if (libraryScrollRef.current) libraryScrollRef.current.scrollTop = 0;
  }, []);

  const saveCurrentScreenScroll = useCallback(() => {
    const current = screenRef.current;
    if (current === 'library') {
      if (libraryScrollRef.current) {
        libraryScrollTopRef.current = libraryScrollRef.current.scrollTop;
      }
    } else if (current === 'work') {
      const wid = activeWorkIdRef.current;
      if (wid) setBoundedCache(workScrollMapRef.current, wid, window.scrollY, 60);
    } else if (current === 'settings') {
      settingsScrollTopRef.current = window.scrollY;
    }
  }, []);

  const goToScreen = useCallback((next: Screen, opts?: { windowScroll?: number | null; skipSaveScroll?: boolean }) => {
    if (next !== screenRef.current && !opts?.skipSaveScroll) saveCurrentScreenScroll();
    if (opts && opts.windowScroll !== undefined) {
      pendingWindowScrollRef.current = opts.windowScroll;
    } else if (next === 'work') {
      const wid = activeWorkIdRef.current;
      pendingWindowScrollRef.current = wid ? (workScrollMapRef.current.get(wid) ?? 0) : 0;
    } else if (next === 'settings') {
      pendingWindowScrollRef.current = settingsScrollTopRef.current;
    } else if (next === 'sources' || next === 'player' || next === 'connection') {
      pendingWindowScrollRef.current = 0;
    }
    setScreen(next);
  }, [saveCurrentScreenScroll]);

  useLayoutEffect(() => {
    if (screen === 'library') {
      pendingWindowScrollRef.current = null;
      const el = libraryScrollRef.current;
      const target = libraryScrollTopRef.current;
      if (el && Math.abs(el.scrollTop - target) > 1) {
        el.scrollTop = target;
      }
      return;
    }
    if (pendingWindowScrollRef.current !== null) {
      const targetY = pendingWindowScrollRef.current;
      pendingWindowScrollRef.current = null;
      window.scrollTo(0, targetY);
      if (screen === 'work') {
        window.dispatchEvent(new Event('scroll'));
      }
    }
  }, [screen, libraryFilter]);

  const hasLocalRoots = (localLibrary?.roots?.length ?? 0) > 0;
  const canReturnLibrary = Boolean(pairing || hasLocalRoots);
  const keepLibraryMounted = screen === 'library' || library !== null || canReturnLibrary;

  useEffect(() => {
    if (libraryScrollRef.current) {
      libraryScrollRef.current.inert = screen !== 'library' || playlistDrawerOpen;
    }
  }, [screen, playlistDrawerOpen, keepLibraryMounted]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const light = theme === 'light-pink' || theme === 'mist-blue' || theme === 'warm-cream';
    document.documentElement.style.colorScheme = light ? 'light' : 'dark';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim());
    if (Capacitor.isNativePlatform()) {
      const color = getComputedStyle(document.documentElement).getPropertyValue('--surface').trim();
      void SystemBars.setStyle({ style: light ? SystemBarsStyle.Light : SystemBarsStyle.Dark })
        .then(() => native.setSystemBarBackground({ color }))
        .catch(console.error);
      void native.setFloatingLyrics({ theme }).catch(() => {});
    }
    try { localStorage.setItem('onkyou.mobile.theme', theme); } catch { /* Ignore storage error */ }
  }, [theme]);

  useEffect(() => {
    try { localStorage.setItem('onkyou.mobile.speed', String(speed)); } catch {}
  }, [speed]);

  useEffect(() => {
    try { localStorage.setItem('onkyou.mobile.columns', String(columns)); } catch {}
  }, [columns]);

  useEffect(() => {
    try { localStorage.setItem('onkyou.mobile.viewMode', viewMode); } catch {}
  }, [viewMode]);

  useEffect(() => {
    try { localStorage.setItem('onkyou.mobile.workDetailMode', workDetailMode); } catch {}
  }, [workDetailMode]);

  useEffect(() => {
    try { localStorage.setItem('onkyou.mobile.source', librarySource); } catch {}
  }, [librarySource]);

  useEffect(() => {
    try { localStorage.setItem('onkyou.mobile.autoCheckUpdates', String(autoCheckUpdates)); } catch {}
  }, [autoCheckUpdates]);

  useEffect(() => {
    try { localStorage.setItem('onkyou.mobile.ignoredUpdateVersion', ignoredUpdateVersion); } catch {}
  }, [ignoredUpdateVersion]);

  useEffect(() => {
    try { localStorage.setItem('onkyou.mobile.recentSearches', JSON.stringify(recentSearches)); } catch {}
  }, [recentSearches]);

  const appliedFacetFilter = useMemo<StructuredSearchFilter>(
    () => ({ tags: libraryFilter?.tags ?? [], cvs: libraryFilter?.cvs ?? [] }),
    [libraryFilter],
  );
  const currentRoot = useMemo(() => {
    if (!shelf.startsWith(ROOT_SHELF_PREFIX)) return null;
    const rid = shelf.slice(ROOT_SHELF_PREFIX.length);
    return (library?.roots ?? []).find(root => root.id === rid) ?? null;
  }, [library, shelf]);

  const currentPlaylist = useMemo(() => (
    shelf !== 'all' && shelf !== 'recent' && shelf !== 'favorites' && !shelf.startsWith(ROOT_SHELF_PREFIX)
      ? library?.playlists.find(list => list.id === shelf) ?? null
      : null
  ), [library, shelf]);

  const shelfWorks = useMemo(() => {
    if (shelf === 'recent') {
      return (library?.works ?? [])
        .filter(item => Boolean(item.lastPlayedAt))
        .slice()
        .sort((a, b) => String(b.lastPlayedAt || '').localeCompare(String(a.lastPlayedAt || '')));
    }
    if (shelf === 'favorites') {
      return (library?.works ?? []).filter(item => item.favorite);
    }
    if (currentRoot) {
      return (library?.works ?? []).filter(item => item.rootId === currentRoot.id);
    }
    if (currentPlaylist) {
      const orderMap = new Map(currentPlaylist.workIds.map((id, idx) => [id, idx]));
      return (library?.works ?? [])
        .filter(item => orderMap.has(item.id))
        .slice()
        .sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));
    }
    return library?.works ?? [];
  }, [library, shelf, currentRoot, currentPlaylist]);

  const facetCatalog = useMemo(() => collectSearchFacets(shelfWorks), [shelfWorks]);
  const hasFacets = facetCatalog.tags.length > 0 || facetCatalog.cvs.length > 0;
  const visibleTagFacets = useMemo(
    () => filterFacetItems(facetCatalog.tags, query, draftFilter.tags),
    [facetCatalog.tags, query, draftFilter.tags],
  );
  const visibleCvFacets = useMemo(
    () => filterFacetItems(facetCatalog.cvs, query, draftFilter.cvs),
    [facetCatalog.cvs, query, draftFilter.cvs],
  );
  const appliedFacetCount = appliedFacetFilter.tags.length + appliedFacetFilter.cvs.length;
  const draftCount = draftFilter.tags.length + draftFilter.cvs.length;

  const closeSearchMenu = useCallback(() => {
    setSearchOpen(false);
    setSearchPanelMode('history');
    setDraftFilter({ tags: [...appliedFacetFilter.tags], cvs: [...appliedFacetFilter.cvs] });
    searchInputRef.current?.blur();
  }, [appliedFacetFilter]);

  useEffect(() => {
    if (!searchOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(event.target as Node)) {
        closeSearchMenu();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [searchOpen, closeSearchMenu]);

  const recordRecentSearch = useCallback((rawTerm: string) => {
    const trimmed = rawTerm.trim();
    if (!trimmed) return;
    setRecentSearches(prev => (prev[0] === trimmed ? prev : pushRecentSearch(prev, trimmed)));
  }, []);

  const searchSuggestions = useMemo(
    () => filterRecentSearches(recentSearches, query),
    [recentSearches, query],
  );
  const showSearchMenu = searchOpen && (searchSuggestions.length > 0 || hasFacets || appliedFacetCount > 0 || draftCount > 0);

  const toggleFacetsPanel = () => {
    if (searchPanelMode === 'facets') {
      setSearchPanelMode('history');
    } else {
      if (!searchOpen) setDraftFilter({ tags: [...appliedFacetFilter.tags], cvs: [...appliedFacetFilter.cvs] });
      setSearchPanelMode('facets');
      setSearchOpen(true);
      searchInputRef.current?.blur();
    }
  };

  const toggleDraftFacet = (kind: 'tag' | 'cv', value: string) => {
    setDraftFilter(current => (
      kind === 'tag'
        ? { ...current, tags: toggleFacetValue(current.tags, value) }
        : { ...current, cvs: toggleFacetValue(current.cvs, value) }
    ));
  };

  const clearDraftFilter = () => setDraftFilter(EMPTY_STRUCTURED_FILTER);

  const commitFacetSearch = () => {
    if (query.trim()) recordRecentSearch(query);
    filterReturn.current = null;
    savedBaseLibraryScrollRef.current = null;
    resetLibraryScroll();
    const nextFilter = normalizeLibraryFilter({
      tags: [...draftFilter.tags],
      cvs: [...draftFilter.cvs],
      circle: null,
    });
    setLibraryFilter(nextFilter);
    setSearchOpen(false);
    setSearchPanelMode('history');
    searchInputRef.current?.blur();
  };

  useEffect(() => {
    setUpdateSheetError('');
  }, [updateState?.phase]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let active = true;
    let receivedEvent = false;
    const handleUpdate = (next: MobileUpdateState) => {
      if (!active) return;
      setUpdateState(next);
      setUpdateCheckError('');
      if (!next.update) setUpdateSheetOpen(false);
    };
    const subPromise = native.addListener('updateState', next => {
      receivedEvent = true;
      handleUpdate(next);
    });
    void native.getUpdateState().then(next => { if (!receivedEvent) handleUpdate(next); }).catch(() => {});
    return () => {
      active = false;
      void subPromise.then(sub => sub.remove()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform() || !autoCheckUpdates || updateSheetOpen
        || updateState?.phase === 'checking' || isUpdating(updateState?.phase)) return;
    const interval = 6 * 60 * 60 * 1000;
    const retryInterval = 5 * 60 * 1000;
    const resumeCooldown = 15 * 1000;
    let cancelled = false;
    let timer: number;
    const schedule = (fromResume = false) => {
      window.clearTimeout(timer);
      if (cancelled || document.hidden) return;
      let delay: number;
      if (!lastUpdateCheck.current) {
        delay = 2500;
      } else if (lastUpdateCheckSucceeded.current) {
        const elapsed = Date.now() - lastUpdateCheck.current;
        delay = Math.max(0, interval - Math.max(0, elapsed));
      } else {
        const elapsed = Date.now() - (lastUpdateCheckFailedAt.current || lastUpdateCheck.current);
        delay = Math.max(1500, (fromResume ? resumeCooldown : retryInterval) - Math.max(0, elapsed));
      }
      timer = window.setTimeout(() => {
        if (cancelled || document.hidden) return;
        const epoch = updateCheckEpoch.current;
        lastUpdateCheck.current = Date.now();
        void native.checkForUpdates({ silent: true }).then(next => {
          if (epoch === updateCheckEpoch.current && next.phase !== 'checking') {
            const ok = next.phase === 'available' || next.phase === 'up-to-date';
            const now = Date.now();
            lastUpdateCheckSucceeded.current = ok;
            lastUpdateCheck.current = now;
            if (!ok) lastUpdateCheckFailedAt.current = now;
          }
          if (cancelled || epoch !== updateCheckEpoch.current) return;
          setUpdateState(next);
          schedule(false);
        }).catch(() => {
          if (epoch === updateCheckEpoch.current) {
            const now = Date.now();
            lastUpdateCheckSucceeded.current = false;
            lastUpdateCheckFailedAt.current = now;
            lastUpdateCheck.current = now;
          }
          if (!cancelled) schedule(false);
        });
      }, delay);
    };
    const onResume = () => schedule(true);
    schedule(false);
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('online', onResume);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('online', onResume);
    };
  }, [autoCheckUpdates, updateSheetOpen, updateState?.phase]);

  const anotherSheetOpen = sleepSheetOpen || queueSheetOpen || playlistDrawerOpen || playlistSheetTarget !== null
    || textPreviewEntry !== null || lightboxIndex !== null || workEditorOpen;
  useEffect(() => {
    const latest = updateState?.update?.latestVersion;
    if (!latest || anotherSheetOpen) return;
    if (isUpdating(updateState?.phase)) {
      setUpdateSheetOpen(true);
    } else if (autoCheckUpdates && updateState?.phase === 'available'
        && latest !== ignoredUpdateVersion && autoUpdatePromptedRef.current !== latest) {
      autoUpdatePromptedRef.current = latest;
      setUpdateSheetOpen(true);
    }
  }, [updateState, autoCheckUpdates, ignoredUpdateVersion, anotherSheetOpen]);

  const manualCheckUpdate = async () => {
    if (!Capacitor.isNativePlatform() || updateActionInFlightRef.current || updateState?.phase === 'checking' || isUpdating(updateState?.phase)) return;
    updateActionInFlightRef.current = true;
    setUpdateCheckError('');
    setUpdateSheetError('');
    const epoch = updateCheckEpoch.current;
    lastUpdateCheck.current = Date.now();
    try {
      const next = await native.checkForUpdates({ silent: false });
      setUpdateState(next);
      if (epoch === updateCheckEpoch.current && next.phase !== 'checking') {
        if (next.phase === 'available' || next.phase === 'up-to-date') {
          lastUpdateCheckSucceeded.current = true;
          lastUpdateCheck.current = Date.now();
        } else {
          lastUpdateCheckSucceeded.current = false;
          lastUpdateCheckFailedAt.current = Date.now();
          lastUpdateCheck.current = Date.now();
        }
      }
      if (next.phase === 'available' && next.update) {
        autoUpdatePromptedRef.current = next.update.latestVersion;
        setUpdateSheetOpen(true);
      }
    } catch (failure) {
      if (epoch === updateCheckEpoch.current) {
        lastUpdateCheckSucceeded.current = false;
        lastUpdateCheckFailedAt.current = Date.now();
        lastUpdateCheck.current = Date.now();
      }
      setUpdateCheckError(updateError(errorMessage(failure)));
    } finally {
      updateActionInFlightRef.current = false;
    }
  };

  useEffect(() => {
    subtitleListCache.current.clear();
    subtitleContentCache.current.clear();
  }, [library?.revision, librarySource]);

  const refreshSource = useCallback(async (targetSource: LibrarySource, rescanLocal = false) => {
    const reqSeq = ++refreshSeqRef.current[targetSource];
    const pairEpoch = pairingEpochRef.current;
    refreshCountRef.current += 1;
    setRefreshing(true);
    try {
      const value = targetSource === 'local'
        ? (rescanLocal ? await native.localRescan() : await native.localGetLibrary())
        : await fetchLanLibraryIfChanged(lanRevisionRef.current);
      if (reqSeq !== refreshSeqRef.current[targetSource]) return null;
      if (targetSource === 'lan' && pairEpoch !== pairingEpochRef.current) return null;
      if (targetSource === 'local') {
        if (value) setLocalLibrary(value);
      } else {
        if (value) setLanLibrary(value);
        setOnline(true);
        if (Capacitor.isNativePlatform()) {
          native.getPairing()
            .then(({ pairing: latest }) => {
              if (latest && pairEpoch === pairingEpochRef.current) setPairing(latest);
            })
            .catch(() => {});
        }
      }
      if (sourceRef.current === targetSource) setError('');
      return value;
    } catch (failure) {
      if (reqSeq !== refreshSeqRef.current[targetSource]) return null;
      if (targetSource === 'lan' && pairEpoch !== pairingEpochRef.current) return null;
      if (targetSource === 'lan') setOnline(false);
      if (sourceRef.current === targetSource) setError(errorMessage(failure));
      return null;
    } finally {
      refreshCountRef.current = Math.max(0, refreshCountRef.current - 1);
      setRefreshing(refreshCountRef.current > 0);
    }
  }, []);

  const refresh = useCallback(() => refreshSource(librarySource, librarySource === 'local'), [librarySource, refreshSource]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let active = true;
    const bootPairingEpoch = pairingEpochRef.current;
    Promise.all([
      native.localGetLibrary().catch(() => null),
      native.getPairing().catch(() => ({ pairing: null })),
      native.localGetSettings().catch(() => null),
    ]).then(([localLib, pairRes, settingsRes]) => {
      if (!active) return;
      if (settingsRes) setLocalSettings(settingsRes);
      if (localLib) setLocalLibrary(localLib);
      if (bootPairingEpoch !== pairingEpochRef.current) return;
      const savedPairing = pairRes?.pairing ?? null;
      if (savedPairing) setPairing(savedPairing);
      if (userNavigatedRef.current) return;

      const hasLocalRoots = (localLib?.roots?.length ?? 0) > 0;
      const savedSource = readSource();

      if (savedPairing && !hasLocalRoots) {
        setLibrarySource('lan');
        setScreen('library');
        void refreshSource('lan');
      } else if (savedSource === 'lan' && savedPairing) {
        setLibrarySource('lan');
        setScreen('library');
        void refreshSource('lan');
      } else if (hasLocalRoots) {
        setLibrarySource('local');
        setScreen('library');
      } else if (savedPairing) {
        setLibrarySource('lan');
        setScreen('library');
        void refreshSource('lan');
      }
    }).catch(failure => { if (active) setError(errorMessage(failure)); });

    const initPlaybackSeq = playbackSeqRef.current;
    const initQueueSeq = playbackQueueSeqRef.current;
    native.getPlayback().then(next => {
      if (!active) return;
      if (initPlaybackSeq === playbackSeqRef.current) {
        if (next.queue !== undefined) playbackQueueSeqRef.current += 1;
        skippedPlaybackTickRef.current = null;
        playbackRef.current = next;
        publishPlaybackClock(next);
        setPlayback(next);
      } else if (next.queue !== undefined && initQueueSeq === playbackQueueSeqRef.current) {
        playbackQueueSeqRef.current += 1;
        setPlayback(previous => (previous.count === 0 || previous.video ? previous : { ...previous, queue: next.queue }));
      }
    }).catch(() => {});
    const initLyricsSeq = lyricsSeqRef.current;
    native.getFloatingLyricsState().then(next => {
      if (active && initLyricsSeq === lyricsSeqRef.current) setFloatingLyrics(next);
    }).catch(() => {});
    const playListener = native.addListener('playback', next => {
      const seq = ++playbackSeqRef.current;
      const nowMs = Date.now();
      const nextTrackKey = next.workId && next.entryId ? `${next.workId}:${next.entryId}` : '';
      const prevObs = lastObservedPlaybackRef.current;
      if (nextTrackKey && prevObs && prevObs.trackKey === nextTrackKey && !next.video) {
        const dt = Math.max(0, nowMs - prevObs.wallMs);
        const effSpeed = typeof next.speed === 'number' && Number.isFinite(next.speed) && next.speed > 0 ? next.speed : 1;
        const expectedDelta = next.playing ? dt * effSpeed : 0;
        const actualDelta = (next.positionMs ?? 0) - prevObs.positionMs;
        if (dt < 5000 && Math.abs(actualDelta - expectedDelta) >= 2200 && nowMs - lastManualSeekAtRef.current > 600) {
          externalLiveSeekRef.current(next.positionMs ?? 0, prevObs.positionMs);
        }
      }
      lastObservedPlaybackRef.current = nextTrackKey
        ? { trackKey: nextTrackKey, positionMs: next.positionMs ?? 0, wallMs: nowMs, speed: typeof next.speed === 'number' ? next.speed : 1 }
        : null;
      publishPlaybackClock(next);
      if (next.queue !== undefined) {
        playbackQueueSeqRef.current += 1;
        skippedPlaybackTickRef.current = null;
        playbackRef.current = next;
        setPlayback(next);
        return;
      }
      // 非播放器页面且未打开睡眠定时弹窗时，由迷你栏局部时钟承接进度显示，跳过纯进度心跳触发的整页重渲染。
      if (screenRef.current !== 'player' && !sleepSheetOpenRef.current
          && sameBackgroundPlaybackSnapshot(playbackRef.current, next)) {
        skippedPlaybackTickRef.current = { seq, state: next };
        playbackRef.current = {
          ...next,
          queue: next.count === 0 || next.video ? [] : playbackRef.current.queue,
        };
        return;
      }
      skippedPlaybackTickRef.current = null;
      playbackRef.current = {
        ...next,
        queue: next.count === 0 || next.video ? [] : playbackRef.current.queue,
      };
      setPlayback(previous => ({
        ...next,
        queue: next.count === 0 || next.video ? [] : previous.queue,
      }));
    });
    const syncListener = native.addListener('batchSyncProgress', setBatchProgress);
    const lyricsListener = native.addListener('floatingLyrics', next => {
      lyricsSeqRef.current += 1;
      setFloatingLyrics(next);
    });
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        const pbSeq = playbackSeqRef.current;
        const queueSeq = playbackQueueSeqRef.current;
        native.getPlayback().then(next => {
          if (!active) return;
          if (pbSeq === playbackSeqRef.current) {
            if (next.queue !== undefined) playbackQueueSeqRef.current += 1;
            skippedPlaybackTickRef.current = null;
            playbackRef.current = next;
            publishPlaybackClock(next);
            setPlayback(next);
          } else if (next.queue !== undefined && queueSeq === playbackQueueSeqRef.current) {
            playbackQueueSeqRef.current += 1;
            setPlayback(previous => (previous.count === 0 || previous.video ? previous : { ...previous, queue: next.queue }));
          }
        }).catch(() => {});
        const lySeq = lyricsSeqRef.current;
        native.getFloatingLyricsState().then(next => {
          if (active && lySeq === lyricsSeqRef.current) setFloatingLyrics(next);
        }).catch(() => {});
        if (updateStateRef.current?.phase === 'installing') {
          native.getUpdateState().then(setUpdateState).catch(() => {});
        }
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      playListener.then(item => item.remove()).catch(() => {});
      syncListener.then(item => item.remove()).catch(() => {});
      lyricsListener.then(item => item.remove()).catch(() => {});
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refreshSource]);

  useEffect(() => {
    if (librarySource !== 'lan' || !pairing || screen !== 'library') return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && refreshCountRef.current === 0) {
        void refreshSource('lan');
      }
    }, 30000);
    return () => window.clearInterval(timer);
  }, [librarySource, pairing, screen, refreshSource]);

  useEffect(() => {
    if (!library) return;
    if (shelf.startsWith(ROOT_SHELF_PREFIX)) {
      const rid = shelf.slice(ROOT_SHELF_PREFIX.length);
      if (!(library.roots ?? []).some(root => root.id === rid)) {
        setShelf('all');
        setSortMode('added');
      }
      return;
    }
    if (shelf !== 'all' && shelf !== 'recent' && shelf !== 'favorites' && !library.playlists.some(list => list.id === shelf)) {
      setShelf('all');
      if (sortMode === 'playlist') setSortMode('added');
    }
  }, [library, shelf, sortMode]);

  useEffect(() => {
    if (!playlistDrawerOpen || screen !== 'library') return;
    const background = [document.querySelector<HTMLElement>('.bottom-nav'), document.querySelector<HTMLElement>('.mini-player')]
      .filter((element): element is HTMLElement => Boolean(element));
    for (const element of background) element.inert = true;
    playlistClose.current?.focus();
    const onTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !playlistDrawer.current) return;
      const focusable = [...playlistDrawer.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')];
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && (document.activeElement === first || !playlistDrawer.current.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !playlistDrawer.current.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onTab);
    return () => {
      document.removeEventListener('keydown', onTab);
      for (const element of background) element.inert = false;
      if (screenRef.current === 'library') playlistTrigger.current?.focus();
    };
  }, [playlistDrawerOpen, screen]);

  useEffect(() => {
    if (lightboxIndex !== null && (imageEntries.length === 0 || lightboxIndex >= imageEntries.length)) {
      setLightboxIndex(null);
    }
  }, [lightboxIndex, imageEntries.length]);

  useEffect(() => {
    if (!filePeek) return;
    const dismiss = () => setFilePeek(null);
    window.addEventListener('pointerup', dismiss);
    window.addEventListener('pointercancel', dismiss);
    window.addEventListener('touchend', dismiss);
    window.addEventListener('touchcancel', dismiss);
    window.addEventListener('blur', dismiss);
    return () => {
      window.removeEventListener('pointerup', dismiss);
      window.removeEventListener('pointercancel', dismiss);
      window.removeEventListener('touchend', dismiss);
      window.removeEventListener('touchcancel', dismiss);
      window.removeEventListener('blur', dismiss);
    };
  }, [filePeek]);

  useEffect(() => {
    setFilePeek(null);
  }, [screen, work?.id, workTab, lightboxIndex, textPreviewEntry, queueSheetOpen]);

  const backHandlerRef = useRef<() => void>(() => {});
  const escapeActiveRef = useRef(false);
  escapeActiveRef.current = updateSheetOpen || sleepSheetOpen || playlistDrawerOpen || queueSheetOpen
    || playlistSheetTarget !== null || textPreviewEntry !== null
    || (screen === 'work' && workEditorOpen) || (screen === 'library' && showSearchMenu);
  backHandlerRef.current = () => {
    if (updateSheetOpen) {
      if (!isUpdating(updateState?.phase)) {
        setUpdateSheetError('');
        setUpdateSheetOpen(false);
      }
    } else if (lightboxIndex !== null) setLightboxIndex(null);
    else if (textPreviewEntry !== null) setTextPreviewEntry(null);
    else if (playlistSheetTarget !== null) { setPlaylistError(''); setPlaylistSheetTarget(null); }
    else if (queueSheetOpen) setQueueSheetOpen(false);
    else if (sleepSheetOpen) { setSleepError(''); setSleepSheetOpen(false); }
    else if (playlistDrawerOpen && renamingPlaylistId) { setRenamingPlaylistId(null); setRenamingPlaylistValue(''); }
    else if (playlistDrawerOpen) {
      setPlaylistError('');
      setNewPlaylistName('');
      setConfirmDeleteDrawerPlaylistId(null);
      setPlaylistDrawerOpen(false);
    }
    else if (screen === 'work' && workEditorOpen) { setWorkError(''); setWorkEditorOpen(false); }
    else if (screen === 'library' && showSearchMenu) closeSearchMenu();
    else if (selectMode) { setSelectMode(false); setSelectedWorkIds(new Set()); }
    else if (screen === 'sources') goToScreen(sourcesReturnScreen);
    else if (screen === 'settings') goToScreen(settingsReturnScreen);
    else if (screen === 'player' && subtitleOpen) setSubtitleOpen(false);
    else if (screen === 'player') goToScreen(playerReturnScreen);
    else if (screen === 'work' || (screen === 'connection' && canReturnLibrary)) goToScreen('library');
    else if (screen === 'library' && libraryFilter && filterReturn.current) {
      const saved = filterReturn.current;
      setLibraryFilter(null);
      setDraftFilter(EMPTY_STRUCTURED_FILTER);
      filterReturn.current = null;
      if (savedBaseLibraryScrollRef.current !== null) {
        libraryScrollTopRef.current = savedBaseLibraryScrollRef.current;
        savedBaseLibraryScrollRef.current = null;
      }
      if (saved.screen === 'work' && !saved.work) {
        goToScreen('library', { skipSaveScroll: true });
      } else {
        setWork(saved.work);
        setEntries(saved.entries);
        setExpanded(saved.expanded);
        setPlayerReturnScreen(saved.playerReturnScreen);
        goToScreen(saved.screen, { windowScroll: saved.scrollY, skipSaveScroll: true });
      }
    } else void native.minimize().catch(failure => setError(errorMessage(failure)));
  };

  useEffect(() => {
    const onBack = () => backHandlerRef.current();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && escapeActiveRef.current) {
        event.preventDefault();
        backHandlerRef.current();
      }
    };
    window.addEventListener('onkyou:back', onBack);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('onkyou:back', onBack);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const activePlaybackSource: LibrarySource = playback.source === 'lan' || playback.source === 'local'
    ? playback.source
    : (pairing ? 'lan' : 'local');

  useEffect(() => {
    if (playback.entryId || screen !== 'player') return;
    setQueueSheetOpen(false);
    setSubtitleOpen(false);
    setSeekPosition(null);
    goToScreen(playerReturnScreen);
  }, [playback.entryId, screen, playerReturnScreen, goToScreen]);

  useEffect(() => {
    setSeekPosition(null);
  }, [playback.entryId]);

  useEffect(() => {
    if (!playback.video || !playback.workId || (screen !== 'player' && !queueSheetOpen) || (activePlaybackSource === 'lan' && !pairing)) {
      if (!playback.video || !playback.workId) setPlayerWorkEntries([]);
      return;
    }
    const workId = playback.workId;
    const rev = (activePlaybackSource === 'local' ? localLibrary : lanLibrary)?.revision ?? 0;
    const cacheKey = `${activePlaybackSource}:${String(rev)}:${workId}`;
    const cached = workEntriesCacheRef.current.get(cacheKey);
    if (cached) {
      setPlayerWorkEntries(cached);
      return;
    }
    let active = true;
    setPlayerWorkEntries([]);
    fetchWorkEntries(activePlaybackSource, workId)
      .then(response => {
        if (!active) return;
        setBoundedCache(workEntriesCacheRef.current, cacheKey, response.entries, 40);
        setPlayerWorkEntries(response.entries);
      })
      .catch(() => {
        if (active) setPlayerWorkEntries([]);
      });
    return () => { active = false; };
  }, [playback.video, playback.workId, screen, queueSheetOpen, activePlaybackSource, pairing, localLibrary, lanLibrary]);

  useEffect(() => {
    const shouldTrackSubtitles = screen === 'player'
      || floatingLyrics.enabled
      || (activePlaybackSource === 'lan' && !playback.video && liveSubEnabled);
    if (!shouldTrackSubtitles || !playback.workId || !playback.entryId || (activePlaybackSource === 'lan' && !pairing)) {
      if (!playback.workId || !playback.entryId) {
        subtitleOwnerRef.current = null;
        setSubtitleOwnerKey(null);
        setTrackSubtitles([]);
        setSelectedSubtitleId(null);
        setSubtitleContent(null);
        setSubtitleError('');
        setSubtitleListLoading(false);
        setSubtitleContentLoading(false);
      }
      return;
    }
    const workId = playback.workId;
    const entryId = playback.entryId;
    const isVideoTrack = Boolean(playback.video);
    const ownerKey = `${workId}:${entryId}`;
    const cacheKey = `${activePlaybackSource}:${workId}:${entryId}`;
    const cached = subtitleListCache.current.get(cacheKey);
    if (cached) {
      const currentManual = subtitleOwnerRef.current === ownerKey ? selectedSubtitleIdRef.current : null;
      const keepManual = currentManual === LIVE_ASR_SUBTITLE_ID || (currentManual !== null && cached.some(item => item.id === currentManual));
      const nextSub = keepManual ? currentManual : (cached.find(item => item.matched)?.id ?? null);
      const cachedBody = nextSub && nextSub !== LIVE_ASR_SUBTITLE_ID
        ? subtitleContentCache.current.get(`${activePlaybackSource}:${workId}:${nextSub}`) ?? null
        : null;
      subtitleOwnerRef.current = ownerKey;
      setSubtitleOwnerKey(ownerKey);
      setTrackSubtitles(cached);
      setSelectedSubtitleId(nextSub);
      setSubtitleContent(cachedBody);
      setSubtitleError('');
      setSubtitleListLoading(false);
      return;
    }
    let active = true;
    subtitleOwnerRef.current = null;
    setSubtitleOwnerKey(null);
    setTrackSubtitles([]);
    setSelectedSubtitleId(null);
    setSubtitleContent(null);
    setSubtitleError('');
    setSubtitleListLoading(true);
    fetchTrackSubtitles(activePlaybackSource, workId, entryId)
      .then(response => {
        if (!active) return;
        const list = Array.isArray(response.subtitles) ? response.subtitles : [];
        setBoundedCache(subtitleListCache.current, cacheKey, list);
        const nextSub = list.find(item => item.matched)?.id ?? null;
        const cachedBody = nextSub ? subtitleContentCache.current.get(`${activePlaybackSource}:${workId}:${nextSub}`) ?? null : null;
        subtitleOwnerRef.current = ownerKey;
        setSubtitleOwnerKey(ownerKey);
        setTrackSubtitles(list);
        setSelectedSubtitleId(nextSub);
        setSubtitleContent(cachedBody);
        setSubtitleListLoading(false);
      })
      .catch(failure => {
        if (!active) return;
        const rawMsg = failure instanceof Error ? failure.message : String(failure);
        // 兼容 1.0.29 及更早电脑端（尚未对视频条目开放字幕接口），静默降级为无外挂字幕。
        if (isVideoTrack && /404|不存在/i.test(rawMsg)) {
          setBoundedCache(subtitleListCache.current, cacheKey, []);
          subtitleOwnerRef.current = ownerKey;
          setSubtitleOwnerKey(ownerKey);
          setTrackSubtitles([]);
          setSelectedSubtitleId(null);
          setSubtitleContent(null);
          setSubtitleError('');
          setSubtitleListLoading(false);
          return;
        }
        setSubtitleError(errorMessage(failure));
        setSubtitleListLoading(false);
      });
    return () => { active = false; };
  }, [screen, floatingLyrics.enabled, liveSubEnabled, activePlaybackSource, pairing, playback.video, playback.workId, playback.entryId, subtitleListReloadKey]);

  useEffect(() => {
    if (selectedSubtitleId === LIVE_ASR_SUBTITLE_ID) {
      setSubtitleContentLoading(false);
      return;
    }
    if (screen !== 'player' || !subtitleOpen || !playback.workId || !selectedSubtitleId || (activePlaybackSource === 'lan' && !pairing)) {
      if (!selectedSubtitleId) { setSubtitleContent(null); setSubtitleContentLoading(false); }
      return;
    }
    const workId = playback.workId;
    const subtitleId = selectedSubtitleId;
    const cacheKey = `${activePlaybackSource}:${workId}:${subtitleId}`;
    const cached = subtitleContentCache.current.get(cacheKey);
    if (cached) {
      setSubtitleContent(cached);
      setSubtitleError('');
      setSubtitleContentLoading(false);
      return;
    }
    let active = true;
    setSubtitleContent(null);
    setSubtitleContentLoading(true);
    setSubtitleError('');
    fetchSubtitle(activePlaybackSource, workId, subtitleId)
      .then(data => {
        if (!active) return;
        setBoundedCache(subtitleContentCache.current, cacheKey, data);
        setSubtitleContent(data);
        setSubtitleContentLoading(false);
      })
      .catch(failure => {
        if (!active) return;
        setSubtitleError(errorMessage(failure));
        setSubtitleContentLoading(false);
      });
    return () => { active = false; };
  }, [screen, subtitleOpen, activePlaybackSource, pairing, playback.workId, selectedSubtitleId, subtitleContentReloadKey]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform() || !playback.workId || !playback.entryId) return;
    const ownerKey = `${playback.workId}:${playback.entryId}`;
    if (subtitleOwnerRef.current !== ownerKey) return;
    if (selectedSubtitleId !== LIVE_ASR_SUBTITLE_ID) {
      lastFloatingSyncRef.current = {
        key: ownerKey,
        subtitleId: selectedSubtitleId,
        count: -1,
        seq: -1,
        displayMode: liveDisplayMode,
        at: Date.now(),
      };
      void native.setFloatingLyricsSubtitle({
        workId: playback.workId,
        trackId: playback.entryId,
        subtitleId: selectedSubtitleId,
      }).catch(() => {});
      return;
    }
    if (liveSession.trackKey !== ownerKey) return;
    const workId = playback.workId;
    const trackId = playback.entryId;
    const cues = liveSession.cues;
    const seq = liveSession.seq;
    const prev = lastFloatingSyncRef.current;
    const sameTrackAndSub = prev.key === ownerKey && prev.subtitleId === LIVE_ASR_SUBTITLE_ID;
    const modeChanged = prev.displayMode !== liveDisplayMode;
    if (sameTrackAndSub && !modeChanged && prev.count === cues.length && prev.seq === seq) return;
    const pushNow = () => {
      const formattedCues = formatLiveCuesForFloatingLyrics(cues, liveDisplayMode);
      lastFloatingSyncRef.current = {
        key: ownerKey,
        subtitleId: LIVE_ASR_SUBTITLE_ID,
        count: cues.length,
        seq,
        displayMode: liveDisplayMode,
        at: Date.now(),
      };
      void native.setFloatingLyricsSubtitle({
        workId,
        trackId,
        subtitleId: LIVE_ASR_SUBTITLE_ID,
        cues: formattedCues,
      }).catch(() => {});
    };
    const elapsed = Date.now() - prev.at;
    if (!sameTrackAndSub || modeChanged || elapsed >= 400 || liveSession.phase === 'complete') {
      pushNow();
      return;
    }
    const timer = window.setTimeout(pushNow, Math.max(80, 400 - elapsed));
    return () => window.clearTimeout(timer);
  }, [playback.workId, playback.entryId, selectedSubtitleId, liveSession.trackKey, liveSession.cues, liveSession.seq, liveSession.phase, liveDisplayMode]);

  const switchSource = (next: LibrarySource) => {
    if (next === librarySource) return;
    userNavigatedRef.current = true;
    setSelectMode(false);
    setSelectedWorkIds(new Set());
    setLibraryFilter(null);
    setDraftFilter(EMPTY_STRUCTURED_FILTER);
    setSearchOpen(false);
    setSearchPanelMode('history');
    filterReturn.current = null;
    savedBaseLibraryScrollRef.current = null;
    resetLibraryScroll();
    setFormatFilter('all');
    setShelf('all');
    setError('');
    setPlaylistError('');
    setLibrarySource(next);
    if (next === 'local') {
      void refreshSource('local', false).then(() => {
        if (sourceRef.current === 'local') goToScreen('library');
      });
    } else if (pairing) {
      goToScreen('library');
      void refreshSource('lan');
    } else {
      goToScreen('connection');
    }
  };

  const pickLocalFolder = async () => {
    userNavigatedRef.current = true;
    setBusy(true);
    setError('');
    try {
      const nextLib = await native.localPickRoot();
      setLocalLibrary(nextLib);
      setLibrarySource('local');
      setScreen('library');
    } catch (failure) {
      if (!/cancel/i.test(String(failure))) setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const removeLocalRoot = async (rootId: string) => {
    try {
      const nextLib = await native.localRemoveRoot({ rootId });
      setLocalLibrary(nextLib);
      setConfirmRemoveRootId(null);
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };

  const connect = async (qr: string) => {
    if (!qr.trim()) return;
    userNavigatedRef.current = true;
    const epoch = ++pairingEpochRef.current;
    refreshSeqRef.current.lan += 1;
    powerReqSeqRef.current += 1;
    setSleepShutdownIntent(false);
    setRemotePower(null);
    setBusy(true);
    setError('');
    try {
      const connected = await native.pair({ qr: qr.trim(), deviceName: 'Android 音境' });
      if (epoch !== pairingEpochRef.current) return;
      clearImageCache();
      workEntriesCacheRef.current.clear();
      savedBaseLibraryScrollRef.current = null;
      resetLibraryScroll();
      lanRevisionRef.current = null;
      setLanLibrary(null);
      setPairing(connected);
      setLiveHostStatus(null);
      liveStatusFetchedAtRef.current = 0;
      activeLanFocusRef.current = null;
      setLiveSession(emptyLiveSubtitleSession());
      setSleepShutdownIntent(false);
      setRemotePower(null);
      setQrInput('');
      setLibrarySource('lan');
      goToScreen('library');
      await refreshSource('lan');
    } catch (failure) { if (epoch === pairingEpochRef.current) setError(errorMessage(failure)); }
    finally { setBusy(false); }
  };

  const scan = async () => {
    try { const result = await native.scan(); await connect(result.value); }
    catch (failure) { if (!/cancel/i.test(String(failure))) setError(errorMessage(failure)); }
  };

  const disconnect = async () => {
    userNavigatedRef.current = true;
    pairingEpochRef.current += 1;
    refreshSeqRef.current.lan += 1;
    powerReqSeqRef.current += 1;
    await native.disconnect();
    clearImageCache();
    clearCachedLiveSubtitles();
    subtitleListCache.current.clear();
    subtitleContentCache.current.clear();
    workEntriesCacheRef.current.clear();
    activeLanFocusRef.current = null;
    liveStatusFetchedAtRef.current = 0;
    setLiveHostStatus(null);
    setLiveSession(emptyLiveSubtitleSession());
    savedBaseLibraryScrollRef.current = null;
    resetLibraryScroll();
    setSubtitleOpen(false);
    setSleepSheetOpen(false);
    setQueueSheetOpen(false);
    setPlaylistSheetTarget(null);
    setPlaylistDrawerOpen(false);
    setLightboxIndex(null);
    lanRevisionRef.current = null;
    skippedPlaybackTickRef.current = null;
    setPairing(null);
    setLanLibrary(null);
    setOnline(false);
    setSleepShutdownIntent(false);
    setRemotePower(null);
    setError('');
    setWorkError('');
    setSleepError('');
    setPlaylistError('');
    if (hasLocalRoots) {
      setLibrarySource('local');
      goToScreen('library');
    } else {
      setWork(null);
      setEntries([]);
      setPlayback(initialPlayback);
      publishPlaybackClock(initialPlayback);
      goToScreen('connection');
    }
  };

  const syncEditorFields = (w: MobileWork) => {
    setEditTitle(w.manualTitle || w.title || '');
    setEditRjId(w.manualRjId || w.rjId || '');
    setEditCircle(w.circle || '');
    setEditCvs((w.cvs || []).join(', '));
    setEditTags((w.tags || []).join(', '));
    setEditDesc(w.description || '');
  };

  const openWork = async (selected: MobileWork, activeEntryId?: string, overrideSource?: LibrarySource) => {
    userNavigatedRef.current = true;
    const src = overrideSource ?? librarySource;
    const openSeq = ++openWorkSeqRef.current;
    const switchingWork = selected.id !== activeWorkIdRef.current;
    if (!activeEntryId || switchingWork) {
      workActionSeqRef.current += 1;
      setWorkSyncing(false);
      setWorkError('');
    }
    setLightboxIndex(null);
    setWorkTab('files');
    setWorkEditorOpen(false);
    setTextPreviewEntry(null);
    if (overrideSource && overrideSource !== librarySource) {
      setLibrarySource(overrideSource);
      if (activeEntryId) {
        setWork(null);
        setEntries([]);
        setExpanded(new Set());
      }
    }
    const targetRev = (src === 'local' ? localLibrary : lanLibrary)?.revision ?? 0;
    const cacheKey = `${src}:${String(targetRev)}:${selected.id}`;
    const cachedEntries = workEntriesCacheRef.current.get(cacheKey);

    const applyResolvedEntries = (list: MobileEntry[]) => {
      setEntries(list);
      const activeEntry = activeEntryId ? list.find(entry => entry.id === activeEntryId) : undefined;
      if (activeEntry) {
        const byPath = new Map(list.map(entry => [entry.path, entry]));
        const ancestors = new Set<string>();
        for (let parent = activeEntry.parent; parent;) {
          const folder = byPath.get(parent);
          if (!folder || folder.type !== 'folder' || ancestors.has(folder.path)) break;
          ancestors.add(folder.path);
          parent = folder.parent;
        }
        setExpanded(ancestors);
        setFocusEntryId(activeEntry.id);
      } else {
        const firstFolder = list.find(entry => entry.type === 'folder' && !entry.parent);
        setExpanded(firstFolder ? new Set([firstFolder.path]) : new Set());
        if (activeEntryId) setWorkError('当前媒体已不在此作品的目录中。');
      }
    };

    if (!activeEntryId) {
      setWork(selected);
      syncEditorFields(selected);
      setFocusEntryId(null);
      if (cachedEntries) {
        applyResolvedEntries(cachedEntries);
      } else {
        setEntries([]);
        setExpanded(new Set());
      }
      goToScreen('work', { windowScroll: 0 });
      if (cachedEntries) return;
    } else if (cachedEntries) {
      setWork(selected);
      syncEditorFields(selected);
      applyResolvedEntries(cachedEntries);
      goToScreen('work', { windowScroll: 0 });
      return;
    }

    try {
      const response = await fetchWorkEntries(src, selected.id);
      if (openSeq !== openWorkSeqRef.current) return;
      setBoundedCache(workEntriesCacheRef.current, cacheKey, response.entries, 40);
      if (activeEntryId) {
        setWork(selected);
        syncEditorFields(selected);
      }
      applyResolvedEntries(response.entries);
      if (activeEntryId) goToScreen('work', { windowScroll: 0 });
      if (src === 'lan') setOnline(true);
    } catch (failure) {
      if (openSeq !== openWorkSeqRef.current) return;
      if (src === 'lan') setOnline(false);
      if (activeEntryId) setError(errorMessage(failure));
      else setWorkError(errorMessage(failure));
    }
  };

  useEffect(() => {
    if (screen !== 'work' || !focusEntryId) return;
    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        const target = [...document.querySelectorAll<HTMLElement>('[data-entry-id]')]
          .find(element => element.dataset.entryId === focusEntryId);
        if (!target) return;
        const subbar = document.querySelector<HTMLElement>('.work-subbar');
        const dock = document.querySelector<HTMLElement>('.work-compact-dock');
        const mini = document.querySelector<HTMLElement>('.mini-player');
        const topSafe = (subbar?.getBoundingClientRect().height ?? 59) + (dock?.getBoundingClientRect().height ?? 0) + 12;
        const bottomSafe = (mini?.getBoundingClientRect().height ?? 0) + 20;
        const rect = target.getBoundingClientRect();
        const visibleH = Math.max(120, window.innerHeight - topSafe - bottomSafe);
        const targetCenterDoc = rect.top + window.scrollY + rect.height / 2;
        const desiredTop = Math.max(0, Math.round(targetCenterDoc - topSafe - visibleH / 2));
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollTo({ top: desiredTop, behavior: reduced ? 'auto' : 'smooth' });
        setFocusEntryId(null);
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [screen, entries, expanded, focusEntryId]);

  const viewCurrentWork = async () => {
    if (!playback.workId || !playback.entryId) return;
    const src = activePlaybackSource;
    setLocatingTrack(true);
    setError('');
    try {
      let targetLib = src === 'local' ? localLibrary : lanLibrary;
      if (!targetLib?.works.some(item => item.id === playback.workId)) {
        targetLib = await fetchLibrary(src);
        setActiveLibrary(targetLib, src);
      }
      const selected = targetLib.works.find(item => item.id === playback.workId);
      if (!selected) { setError('当前作品已不在音声库中。'); return; }
      await openWork(selected, playback.entryId, src);
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setLocatingTrack(false); }
  };

  const filterLibrary = (kind: 'tag' | 'circle' | 'cv', value: string, overrideSource?: LibrarySource) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (screen === 'work' || screen === 'player') {
      if (!libraryFilter && savedBaseLibraryScrollRef.current === null) {
        savedBaseLibraryScrollRef.current = libraryScrollTopRef.current;
      }
      filterReturn.current = {
        screen,
        work,
        entries,
        expanded: new Set(expanded),
        playerReturnScreen,
        scrollY: screen === 'work' ? window.scrollY : 0,
      };
    }
    if (overrideSource && overrideSource !== librarySource) setLibrarySource(overrideSource);
    setSubtitleOpen(false);
    setShelf('all');
    setQuery('');
    setLibraryFilter(
      kind === 'tag'
        ? { tags: [trimmed], cvs: [], circle: null }
        : kind === 'cv'
          ? { tags: [], cvs: [trimmed], circle: null }
          : { tags: [], cvs: [], circle: trimmed },
    );
    setDraftFilter(
      kind === 'tag'
        ? { tags: [trimmed], cvs: [] }
        : kind === 'cv'
          ? { tags: [], cvs: [trimmed] }
          : EMPTY_STRUCTURED_FILTER,
    );
    resetLibraryScroll();
    goToScreen('library');
  };

  const clearLibraryFilter = () => {
    filterReturn.current = null;
    if (savedBaseLibraryScrollRef.current !== null) {
      libraryScrollTopRef.current = savedBaseLibraryScrollRef.current;
      savedBaseLibraryScrollRef.current = null;
    } else {
      libraryScrollTopRef.current = 0;
    }
    setLibraryFilter(null);
    setDraftFilter(EMPTY_STRUCTURED_FILTER);
  };

  const removeActiveFilterItem = (kind: 'tag' | 'cv' | 'circle', value: string) => {
    if (!libraryFilter) return;
    const next = normalizeLibraryFilter({
      tags: kind === 'tag' ? toggleFacetValue(libraryFilter.tags, value) : [...libraryFilter.tags],
      cvs: kind === 'cv' ? toggleFacetValue(libraryFilter.cvs, value) : [...libraryFilter.cvs],
      circle: kind === 'circle' ? null : libraryFilter.circle,
    });
    if (!next) {
      clearLibraryFilter();
      return;
    }
    resetLibraryScroll();
    setLibraryFilter(next);
    setDraftFilter({ tags: [...next.tags], cvs: [...next.cvs] });
  };

  const selectShelf = (next: Shelf) => {
    setShelf(next);
    setQuery('');
    filterReturn.current = null;
    savedBaseLibraryScrollRef.current = null;
    setLibraryFilter(null);
    setDraftFilter(EMPTY_STRUCTURED_FILTER);
    setSearchOpen(false);
    setSearchPanelMode('history');
    resetLibraryScroll();
    setPlaylistDrawerOpen(false);
    setSortMode(next !== 'all' && next !== 'recent' && next !== 'favorites' && !next.startsWith(ROOT_SHELF_PREFIX) ? 'playlist' : next === 'recent' ? 'recent' : 'added');
  };

  const openSettings = (from: 'library' | 'connection') => {
    userNavigatedRef.current = true;
    setSettingsReturnScreen(from);
    goToScreen('settings');
  };

  const openSources = (from: 'library' | 'settings') => {
    userNavigatedRef.current = true;
    setSourcesReturnScreen(from);
    setPlaylistDrawerOpen(false);
    goToScreen('sources');
  };

  const openPlayer = () => {
    userNavigatedRef.current = true;
    setSubtitleOpen(false);
    setPlayerReturnScreen(screen === 'work' ? 'work' : 'library');
    goToScreen('player');
  };

  useEffect(() => {
    if (screen !== 'player' && !sleepSheetOpen) return;
    const pending = skippedPlaybackTickRef.current;
    if (!pending) return;
    skippedPlaybackTickRef.current = null;
    if (pending.seq !== playbackSeqRef.current) return;
    setPlayback(previous => ({
      ...pending.state,
      queue: pending.state.count === 0 || pending.state.video ? [] : previous.queue,
    }));
  }, [screen, sleepSheetOpen]);

  const refreshRemotePower = useCallback(async () => {
    const reqSeq = ++powerReqSeqRef.current;
    const epoch = pairingEpochRef.current;
    if (!pairing) {
      setRemotePower(null);
      setSleepShutdownIntent(false);
      setRemotePowerLoading(false);
      return;
    }
    setRemotePowerLoading(true);
    try {
      const status = await native.getRemotePowerStatus();
      if (epoch !== pairingEpochRef.current || reqSeq !== powerReqSeqRef.current) return;
      setRemotePower(status);
      if (!status.paired || (status.reachable && (!status.supported || !status.enabled))) {
        setSleepShutdownIntent(false);
      }
    } catch (failure) {
      if (epoch === pairingEpochRef.current && reqSeq === powerReqSeqRef.current) {
        setSleepError(errorMessage(failure));
      }
    } finally {
      if (epoch === pairingEpochRef.current && reqSeq === powerReqSeqRef.current) {
        setRemotePowerLoading(false);
      }
    }
  }, [pairing]);

  useEffect(() => {
    if (!sleepSheetOpen) {
      setSleepShutdownIntent(false);
      return;
    }
    if (!pairing) return;
    void refreshRemotePower();
  }, [sleepSheetOpen, pairing, refreshRemotePower]);

  const sleepMode = playback.sleepMode === 'timer' || playback.sleepMode === 'track' ? playback.sleepMode : 'off';
  const canArmShutdown = Boolean(pairing && remotePower?.reachable && remotePower.supported && remotePower.enabled);
  const sleepShutdownActive = sleepMode !== 'off'
    ? Boolean(playback.sleepShutdownPc)
    : (sleepShutdownIntent && canArmShutdown);

  const toggleSleepShutdown = async (enabled: boolean) => {
    setSleepError('');
    if (enabled && !canArmShutdown) return;
    if (sleepMode !== 'off') {
      setRemotePowerBusy(true);
      try {
        await native.setSleepShutdown({ enabled });
        skippedPlaybackTickRef.current = null;
        setPlayback(previous => ({ ...previous, sleepShutdownPc: enabled }));
        setSleepShutdownIntent(false);
      } catch (failure) {
        setSleepError(errorMessage(failure));
      } finally {
        setRemotePowerBusy(false);
      }
      return;
    }
    setSleepShutdownIntent(enabled);
  };

  const cancelRemoteShutdown = async () => {
    const epoch = pairingEpochRef.current;
    setRemotePowerBusy(true);
    setSleepError('');
    try {
      const status = await native.cancelRemoteShutdown();
      if (epoch !== pairingEpochRef.current) return;
      setRemotePower(status);
      skippedPlaybackTickRef.current = null;
      const nextState: PlaybackState = {
        ...playbackRef.current,
        remoteShutdownPhase: 'cancelled',
        remoteShutdownRemainingSec: 0,
        remoteShutdownMessage: status.cancelled ? '已取消电脑关机计划。' : '电脑当前没有待执行的关机计划。',
      };
      playbackRef.current = nextState;
      publishPlaybackClock(nextState);
      setPlayback(previous => ({
        ...previous,
        remoteShutdownPhase: 'cancelled',
        remoteShutdownRemainingSec: 0,
        remoteShutdownMessage: status.cancelled ? '已取消电脑关机计划。' : '电脑当前没有待执行的关机计划。',
      }));
    } catch (failure) {
      if (epoch === pairingEpochRef.current) setSleepError(errorMessage(failure));
    } finally {
      setRemotePowerBusy(false);
    }
  };

  const applySleep = async (mode: 'off' | 'timer' | 'track', minutes?: number) => {
    const shutdownPc = mode !== 'off' && Boolean(pairing) && (
      sleepMode !== 'off' ? Boolean(playback.sleepShutdownPc) : (sleepShutdownIntent && canArmShutdown)
    );
    try {
      await native.setSleep({ mode, minutes, shutdownPc });
      skippedPlaybackTickRef.current = null;
      const nextRemainingMs = mode === 'timer' && minutes ? minutes * 60_000 : 0;
      const nextState: PlaybackState = {
        ...playbackRef.current,
        sleepMode: mode,
        sleepRemainingMs: nextRemainingMs,
        sleepShutdownPc: shutdownPc,
      };
      playbackRef.current = nextState;
      publishPlaybackClock(nextState);
      setPlayback(previous => ({
        ...previous,
        sleepMode: mode,
        sleepRemainingMs: nextRemainingMs,
        sleepShutdownPc: shutdownPc,
      }));
      // 一次性关机意图在提交或关闭定时后立即清零，防止跨睡眠定时周期粘滞误关电脑。
      setSleepShutdownIntent(false);
      setSleepError('');
      setSleepSheetOpen(false);
    } catch (failure) { setSleepError(errorMessage(failure)); }
  };

  const playTrack = async (selected: MobileEntry) => {
    if (!work) return;
    const tracks: QueueTrack[] = audioEntries.map(entry => ({
      workId: work.id,
      entryId: entry.id,
      source: librarySource,
      title: entry.name.replace(/\.[^.]+$/, ''),
      artist: work.circle || work.title,
      coverPath: work.coverUrl,
      path: entry.url!,
    }));
    const index = tracks.findIndex(track => track.entryId === selected.id);
    if (index < 0) return;
    try {
      await native.play({ tracks, index, source: librarySource, revision: String(library?.revision ?? 0) });
      if (speed !== 1) await native.control({ action: 'speed', value: speed });
      if (librarySource === 'local') {
        void native.localGetLibrary().then(setLocalLibrary).catch(() => {});
      }
    } catch (failure) { setWorkError(errorMessage(failure)); }
  };

  const quickPlayWork = async (target: MobileWork) => {
    if (quickPlayBusyRef.current) return;
    quickPlayBusyRef.current = true;
    try {
      const { entries: list } = await fetchWorkEntries(librarySource, target.id);
      const audios = list.filter(e => e.type === 'audio' && e.url && e.extension.toLowerCase() !== '.wma');
      if (!audios.length) {
        await openWork(target);
        return;
      }
      const tracks: QueueTrack[] = audios.map(entry => ({
        workId: target.id,
        entryId: entry.id,
        source: librarySource,
        title: entry.name.replace(/\.[^.]+$/, ''),
        artist: target.circle || target.title,
        coverPath: target.coverUrl,
        path: entry.url!,
      }));
      await native.play({ tracks, index: 0, source: librarySource, revision: String(library?.revision ?? 0) });
      if (speed !== 1) await native.control({ action: 'speed', value: speed });
      if (librarySource === 'local') {
        void native.localGetLibrary().then(setLocalLibrary).catch(() => {});
      }
    } catch (failure) { setError(errorMessage(failure)); }
    finally { quickPlayBusyRef.current = false; }
  };

  const openVideo = async (selected: MobileEntry) => {
    if (!selected.url || !work) return;
    try {
      await native.openVideo({
        path: selected.url,
        title: selected.name.replace(/\.[^.]+$/, ''),
        artist: work.circle || work.title,
        coverPath: work.coverUrl,
        revision: String(library?.revision ?? 0),
        source: librarySource,
        workId: work.id,
        entryId: selected.id,
        extension: selected.extension,
      });
    } catch (failure) { setWorkError(errorMessage(failure)); }
  };

  const control = async (
    action: Parameters<typeof native.control>[0]['action'],
    value?: number,
  ): Promise<boolean> => {
    try {
      await native.control({ action, value });
      if (action === 'repeat' && value !== undefined) {
        skippedPlaybackTickRef.current = null;
        setPlayback(previous => ({ ...previous, repeatMode: value }));
      }
      if (action === 'shuffle' && value !== undefined) {
        skippedPlaybackTickRef.current = null;
        setPlayback(previous => ({ ...previous, shuffle: value !== 0 }));
      }
      if (action === 'speed' && value !== undefined) {
        skippedPlaybackTickRef.current = null;
        setPlayback(previous => ({ ...previous, speed: value }));
      }
      return true;
    } catch (failure) { setError(errorMessage(failure)); return false; }
  };

  const cyclePlaybackMode = async () => {
    if (playback.video) {
      const nextRepeat = repeatMode === 1 ? 0 : 1;
      await control('repeat', nextRepeat);
      return;
    }
    if (shuffleEnabled) {
      if (!(await control('shuffle', 0))) return;
      await control('repeat', 0);
      return;
    }
    if (repeatMode === 0) {
      await control('repeat', 1);
      return;
    }
    if (repeatMode === 1) {
      await control('repeat', 2);
      return;
    }
    await control('shuffle', 1);
  };

  const toggleFloatingLyrics = async () => {
    if (!Capacitor.isNativePlatform()) {
      setError('桌面悬浮歌词仅支持在 Android 客户端中使用。');
      return;
    }
    const nextEnabled = !floatingLyrics.enabled;
    try {
      const state = await native.setFloatingLyrics({ enabled: nextEnabled, locked: false, theme });
      setFloatingLyrics(state);
      if (nextEnabled && !state.overlayGranted) {
        setError('请允许音境显示在其他应用上层以开启桌面歌词。');
        return;
      }
      setError('');
      if (nextEnabled && state.enabled && !state.ignoringBatteryOptimizations && !batteryPromptedRef.current) {
        batteryPromptedRef.current = true;
        const updated = await native.requestBatteryOptimizationExemption().catch(() => state);
        setFloatingLyrics(updated);
      }
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };

  const unlockFloatingLyrics = async () => {
    if (!Capacitor.isNativePlatform()) return;
    try {
      const state = await native.setFloatingLyrics({ locked: false });
      setFloatingLyrics(state);
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };

  const setFloatingLyricsContext = async (compactContext: 'next' | 'prev') => {
    if (!Capacitor.isNativePlatform()) return;
    try {
      const state = await native.setFloatingLyrics({ compactContext });
      setFloatingLyrics(state);
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };

  const requestKeepAliveExemption = async () => {
    if (!Capacitor.isNativePlatform()) return;
    try {
      const state = await native.requestBatteryOptimizationExemption();
      setFloatingLyrics(state);
    } catch (failure) {
      setError(errorMessage(failure));
    }
  };

  // ---- Local Editing, Playlists & Sync Handlers ----

  const toggleWorkFavorite = async (target: MobileWork, source: LibrarySource = librarySource) => {
    if (source !== 'local' || favInFlightRef.current.has(target.id)) return;
    favInFlightRef.current.add(target.id);
    try {
      const res = await native.localUpdateWork({ workId: target.id, patch: { favorite: !target.favorite } });
      setLocalLibrary(res.library);
      setWork(prev => (prev?.id === target.id ? res.work : prev));
    } catch (failure) {
      const msg = errorMessage(failure);
      if (screenRef.current === 'work') setWorkError(msg);
      else setError(msg);
    } finally {
      favInFlightRef.current.delete(target.id);
    }
  };

  const saveWorkEdits = async () => {
    if (!work || librarySource !== 'local') return;
    const targetWorkId = work.id;
    const seq = ++workActionSeqRef.current;
    setWorkSyncing(true);
    setWorkError('');
    try {
      const nextTitle = editTitle.trim();
      const prevTitle = (work.manualTitle || work.title || '').trim();
      const nextRj = editRjId.trim();
      const prevRj = (work.manualRjId || work.rjId || '').trim();
      const patch: {
        title?: string;
        rjId?: string;
        circle: string;
        cvs: string[];
        tags: string[];
        description: string;
      } = {
        circle: editCircle.trim(),
        cvs: editCvs.split(/[,，、]+/).map(s => s.trim()).filter(Boolean),
        tags: editTags.split(/[,，、]+/).map(s => s.trim()).filter(Boolean),
        description: editDesc.trim(),
      };
      const keptTitle = nextTitle === '' && prevTitle !== '';
      if (nextTitle !== prevTitle && !keptTitle) patch.title = nextTitle;
      if (nextRj.toUpperCase() !== prevRj.toUpperCase()) patch.rjId = nextRj;
      const res = await native.localUpdateWork({ workId: targetWorkId, patch });
      setLocalLibrary(res.library);
      if (activeWorkIdRef.current === targetWorkId && seq === workActionSeqRef.current) {
        setWork(res.work);
        syncEditorFields(res.work);
        setWorkEditorOpen(false);
        if (keptTitle) showToast('标题不能为空，已保留原标题');
      }
    } catch (failure) {
      if (activeWorkIdRef.current === targetWorkId && seq === workActionSeqRef.current) {
        setWorkError(errorMessage(failure));
      }
    } finally {
      if (seq === workActionSeqRef.current) setWorkSyncing(false);
    }
  };

  const syncSingleWork = async () => {
    if (!work || librarySource !== 'local') return;
    const targetWorkId = work.id;
    const seq = ++workActionSeqRef.current;
    setWorkSyncing(true);
    setWorkError('');
    try {
      const nextRj = editRjId.trim();
      const currentRj = (work.manualRjId || work.rjId || '').trim();
      const nextTitle = editTitle.trim();
      const currentTitle = (work.manualTitle || work.title || '').trim();
      const nextCircle = editCircle.trim();
      const currentCircle = (work.circle || '').trim();
      const patch: { rjId?: string; title?: string; circle?: string } = {};
      if (nextRj.toUpperCase() !== currentRj.toUpperCase()) {
        patch.rjId = nextRj;
      }
      if (!nextRj) {
        if (nextTitle !== currentTitle) patch.title = nextTitle;
        if (nextCircle !== currentCircle) patch.circle = nextCircle;
      }
      if (Object.keys(patch).length > 0) {
        const updated = await native.localUpdateWork({ workId: targetWorkId, patch });
        setLocalLibrary(updated.library);
        if (activeWorkIdRef.current === targetWorkId && seq === workActionSeqRef.current) {
          setWork(updated.work);
          if (patch.rjId !== undefined) setEditRjId(updated.work.manualRjId || updated.work.rjId || '');
        }
      }
      const res = await native.localSyncMetadata({ workId: targetWorkId, force: true });
      setLocalLibrary(res.library);
      if (activeWorkIdRef.current === targetWorkId && seq === workActionSeqRef.current) {
        setWork(res.work);
        if (res.work.metadataStatus === 'missing' || res.work.metadataStatus === 'failed') {
          if (patch.rjId !== undefined && res.work.rjId) setEditRjId(res.work.manualRjId || res.work.rjId);
          setWorkError(res.work.metadataError || '未能从 DLsite 匹配到唯一作品');
        } else {
          syncEditorFields(res.work);
        }
      }
    } catch (failure) {
      if (activeWorkIdRef.current === targetWorkId && seq === workActionSeqRef.current) {
        setWorkError(errorMessage(failure));
      }
    } finally {
      if (seq === workActionSeqRef.current) setWorkSyncing(false);
    }
  };

  const pickLocalWorkCover = async () => {
    if (!work || librarySource !== 'local') return;
    const targetWorkId = work.id;
    const seq = ++workActionSeqRef.current;
    try {
      const res = await native.localPickCover({ workId: targetWorkId });
      setLocalLibrary(res.library);
      if (activeWorkIdRef.current === targetWorkId && seq === workActionSeqRef.current) setWork(res.work);
    } catch (failure) {
      if (activeWorkIdRef.current === targetWorkId && seq === workActionSeqRef.current && !/cancel/i.test(String(failure))) {
        setWorkError(errorMessage(failure));
      }
    }
  };

  const startBatchSync = async (workIds?: string[], force = false) => {
    if (librarySource !== 'local' || batchSyncing) return;
    setBatchSyncing(true);
    setBatchSummary('');
    setBatchFailures([]);
    setBatchDetailsOpen(false);
    setBatchProgress(null);
    setError('');
    try {
      const result = await native.localBatchSyncMetadata({ workIds, force });
      setLocalLibrary(result.library);
      const openWorkId = activeWorkIdRef.current;
      if (openWorkId) {
        const refreshed = result.library.works.find(item => item.id === openWorkId);
        if (refreshed) {
          setWork(refreshed);
          if (!workEditorOpenRef.current) syncEditorFields(refreshed);
        }
      }
      const failures = Array.isArray(result.failures)
        ? result.failures
          .filter(item => item && (item.title || item.error))
          .map(item => ({
            id: item.id,
            title: item.title || item.id,
            error: (item.error || '').trim() || '未能从 DLsite 获取作品资料',
          }))
        : [];
      setBatchSummary(`匹配完成：成功 ${result.synced}，未匹配 ${result.skipped}，失败 ${result.failed}`);
      setBatchFailures(failures);
      if (failures.length > 0) {
        const distinctErrors = new Set(failures.map(item => item.error));
        setBatchDetailsOpen(distinctErrors.size > 1);
      }
      if (workIds?.length && force) {
        setSelectMode(false);
        setSelectedWorkIds(new Set());
      }
    } catch (failure) { setError(errorMessage(failure)); }
    finally {
      setBatchSyncing(false);
      setBatchProgress(null);
    }
  };

  const handleBulkFavorite = async (fav: boolean) => {
    if (librarySource !== 'local' || selectedWorkIds.size === 0 || busy) return;
    setBusy(true);
    let latest: LibraryResponse | null = null;
    try {
      for (const id of selectedWorkIds) {
        const res = await native.localUpdateWork({ workId: id, patch: { favorite: fav } });
        latest = res.library;
      }
      setSelectMode(false);
      setSelectedWorkIds(new Set());
    } catch (failure) { setError(errorMessage(failure)); }
    finally {
      if (latest) setLocalLibrary(latest);
      setBusy(false);
    }
  };

  const handleBulkRemoveWorks = async () => {
    if (librarySource !== 'local' || selectedWorkIds.size === 0 || busy) return;
    const ids = [...selectedWorkIds];
    setBusy(true);
    try {
      const nextLib = await native.localRemoveWorks({ workIds: ids });
      setLocalLibrary(nextLib);
      if (work && ids.includes(work.id)) {
        setWork(null);
        setEntries([]);
        setScreen('library');
      }
      setSelectMode(false);
      setSelectedWorkIds(new Set());
      showToast(`已隐藏 ${ids.length} 部作品（源文件已保留，可在已隐藏列表中恢复）`);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const handleBulkDeleteWorks = async () => {
    if (librarySource !== 'local' || selectedWorkIds.size === 0 || busy || deleteSubmitRef.current) return;
    deleteSubmitRef.current = true;
    const ids = [...selectedWorkIds];
    setBusy(true);
    try {
      if (playback.source === 'local' && playback.workId && ids.includes(playback.workId) && playback.playing) {
        await control('pause');
      }
      const result = await native.localDeleteWorks({ workIds: ids });
      setLocalLibrary(result.library);
      if (work && result.deletedIds.includes(work.id)) {
        setWork(null);
        setEntries([]);
        setScreen('library');
      }
      setDeleteDialogOpen(false);
      setConfirmPermanentDelete(false);
      if (result.failures.length > 0) {
        setError(`已删除 ${result.deletedIds.length} 部，${result.failures.length} 部失败：${result.failures[0]}`);
      } else {
        setSelectMode(false);
        setSelectedWorkIds(new Set());
        showToast(`已永久删除 ${result.deletedIds.length} 部作品及源文件`);
      }
    } catch (failure) {
      setDeleteDialogOpen(false);
      setConfirmPermanentDelete(false);
      setError(errorMessage(failure));
    } finally {
      deleteSubmitRef.current = false;
      setBusy(false);
    }
  };

  const handleRestoreIgnoredWorks = async (ids: string[]) => {
    if (!ids.length || busy) return;
    setBusy(true);
    try {
      const nextLib = await native.localRestoreIgnoredWorks({ workIds: ids });
      setLocalLibrary(nextLib);
      showToast(ids.length > 1 ? `已恢复 ${ids.length} 部已隐藏作品` : '已恢复显示作品');
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const [toastMessage, setToastMessage] = useState('');
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = useCallback((message: string) => {
    setToastMessage(message);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMessage(''), 2200);
  }, []);
  useEffect(() => () => { if (toastTimerRef.current) clearTimeout(toastTimerRef.current); }, []);
  const copyCredit = useCallback((kind: CopyFieldKind, raw: string) => {
    const clean = cleanCopyValue(kind, raw);
    if (!clean) return;
    void copyTextToClipboard(clean).then(ok => {
      if (ok) showToast(`已复制：${clean}`);
      else showToast('复制失败，请手动复制');
    });
  }, [showToast]);

  // ---- LAN Live Subtitles Negotiation, Adaptive Polling & P0 Seek Preemption ----

  const currentTrackKey = playback.workId && playback.entryId ? `${playback.workId}:${playback.entryId}` : '';
  const isLanAudioTrack = activePlaybackSource === 'lan'
    && Boolean(pairing)
    && Boolean(playback.workId)
    && Boolean(playback.entryId)
    && !playback.video;
  const trackSubtitlesResolved = Boolean(currentTrackKey) && subtitleOwnerKey === currentTrackKey;
  const hasMatchedExternalSubtitle = useMemo(
    () => trackSubtitles.some(item => item.matched),
    [trackSubtitles],
  );
  const liveAutoEligible = isLanAudioTrack
    && liveSubEnabled
    && trackSubtitlesResolved
    && !hasMatchedExternalSubtitle
    && selectedSubtitleId === null;
  const liveTrackWanted = isLanAudioTrack
    && liveSubEnabled
    && trackSubtitlesResolved
    && (selectedSubtitleId === LIVE_ASR_SUBTITLE_ID || liveAutoEligible);

  const releaseActiveLanFocus = useCallback((target?: { workId: string; trackId: string } | null, unload = false) => {
    const prev = target ?? activeLanFocusRef.current;
    if (!prev) return;
    if (!target || (activeLanFocusRef.current?.workId === prev.workId && activeLanFocusRef.current?.trackId === prev.trackId)) {
      activeLanFocusRef.current = null;
    }
    if (!pairing) return;
    void focusLanLiveSubtitle({
      workId: prev.workId,
      trackId: prev.trackId,
      enabled: false,
      positionMs: 0,
      playing: false,
      seek: false,
      ...(unload ? { unload: true } : {}),
    });
  }, [pairing]);

  useEffect(() => {
    writeMobileLiveSubtitlesEnabled(liveSubEnabled);
  }, [liveSubEnabled]);

  useEffect(() => {
    writeMobileLiveSubtitleDisplayMode(liveDisplayMode);
  }, [liveDisplayMode]);

  const cycleLiveDisplayMode = useCallback(() => {
    setLiveDisplayMode(prev => (prev === 'bilingual' ? 'translated' : prev === 'translated' ? 'original' : 'bilingual'));
  }, []);

  useEffect(() => {
    if (!isLanAudioTrack || !playback.workId || !playback.entryId || !pairing) {
      if (activeLanFocusRef.current) {
        releaseActiveLanFocus();
      }
      if (liveSessionRef.current.trackKey !== '') {
        setLiveSession(emptyLiveSubtitleSession());
      }
      return;
    }
    const workId = playback.workId;
    const trackId = playback.entryId;
    const trackKey = `${workId}:${trackId}`;
    const prevFocus = activeLanFocusRef.current;
    if (prevFocus && (prevFocus.workId !== workId || prevFocus.trackId !== trackId)) {
      releaseActiveLanFocus(prevFocus);
    }
    if (liveSessionRef.current.trackKey !== trackKey) {
      setLiveSession(emptyLiveSubtitleSession(trackKey));
    }
    if (!liveSubEnabled) {
      releaseActiveLanFocus();
      if (selectedSubtitleIdRef.current === LIVE_ASR_SUBTITLE_ID) {
        setSelectedSubtitleId(trackSubtitlesRef.current.find(item => item.matched)?.id ?? null);
      }
      setLiveSession(prev => (prev.trackKey === trackKey && prev.phase !== 'idle'
        ? { ...prev, phase: 'idle', error: '' }
        : prev));
      return;
    }
    if (!trackSubtitlesResolved) return;
    if (!liveTrackWanted) {
      releaseActiveLanFocus();
      return;
    }

    const cacheScope = pairing.deviceId || `${pairing.host}:${pairing.port}`;
    const cacheKey = buildLiveSubtitleCacheKey(cacheScope, workId, trackId);
    const forceFresh = liveForceFreshNonceRef.current === liveTriggerNonce && liveTriggerNonce > 0;
    if (forceFresh) liveForceFreshNonceRef.current = 0;

    if (!forceFresh && (liveSessionRef.current.trackKey !== trackKey || liveSessionRef.current.cues.length === 0)) {
      const cached = readCachedLiveSubtitle(cacheKey, liveHostStatusRef.current?.modelId || undefined);
      if (cached && cached.cues.length > 0) {
        const nextDuration = cached.durationMs || playbackRef.current.durationMs || 0;
        const hostWantsTranslate = Boolean(
          liveHostStatusRef.current?.translateEnabled && liveHostStatusRef.current?.translateAvailable,
        );
        const cachedHasTranslations = cached.cues.some(cue => Boolean(cue.translatedText));
        const hydrated: LiveSubtitleTrackState = {
          trackKey,
          phase: 'complete',
          seq: cachedHasTranslations || !hostWantsTranslate ? cached.cues.length : 0,
          cues: cached.cues,
          coveredRanges: cached.coveredRanges.length > 0
            ? cached.coveredRanges
            : (nextDuration > 0 ? [[0, nextDuration]] : []),
          durationMs: nextDuration,
          bufferedUntilMs: nextDuration,
          progressPct: 100,
          error: '',
          fromCache: true,
        };
        liveSessionRef.current = hydrated;
        setLiveSession(hydrated);
        if (selectedSubtitleIdRef.current === null || selectedSubtitleIdRef.current === LIVE_ASR_SUBTITLE_ID) {
          setSelectedSubtitleId(LIVE_ASR_SUBTITLE_ID);
        }
        liveManualNoticeRef.current = false;
        if (!hostWantsTranslate || cachedHasTranslations) {
          return;
        }
      }
    }

    if (!forceFresh && liveSessionRef.current.trackKey === trackKey && liveSessionRef.current.phase === 'complete') {
      const hostWantsTranslate = Boolean(
        liveHostStatusRef.current?.translateEnabled && liveHostStatusRef.current?.translateAvailable,
      );
      const allTranslated = liveSessionRef.current.cues.length > 0
        && liveSessionRef.current.cues.every(cue => Boolean(cue.translatedText));
      if (!hostWantsTranslate || allTranslated || !playbackRef.current.playing) {
        if (selectedSubtitleIdRef.current === null) {
          setSelectedSubtitleId(LIVE_ASR_SUBTITLE_ID);
        }
        return;
      }
    }

    let active = true;
    let wakeTimer: number | null = null;
    const sleepInterruptible = (ms: number) => new Promise<void>(resolve => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        if (wakeTimer !== null) {
          window.clearTimeout(wakeTimer);
          wakeTimer = null;
        }
        if (livePollWakeRef.current === done) livePollWakeRef.current = null;
        resolve();
      };
      livePollWakeRef.current = done;
      wakeTimer = window.setTimeout(done, ms);
    });

    const run = async () => {
      const notifyManual = liveManualNoticeRef.current;
      liveManualNoticeRef.current = false;

      let status = liveHostStatusRef.current;
      const statusAge = Date.now() - liveStatusFetchedAtRef.current;
      const shouldProbe = forceFresh
        || !status
        || (status.sidecarState !== 'unsupported' && (!status.available || !status.runtimeReady || !status.modelReady || statusAge > 15_000));

      if (shouldProbe) {
        setLiveSession(prev => {
          const base = prev.trackKey === trackKey ? prev : emptyLiveSubtitleSession(trackKey);
          return base.cues.length > 0 ? base : { ...base, phase: 'checking', error: '' };
        });
        status = await fetchLanLiveSubtitleStatus();
        if (!active) return;
        liveStatusFetchedAtRef.current = Date.now();
        setLiveHostStatus(status);
        liveHostStatusRef.current = status;
      }

      if (!status || status.sidecarState === 'unsupported') {
        setLiveSession(prev => ({
          ...(prev.trackKey === trackKey ? prev : emptyLiveSubtitleSession(trackKey)),
          phase: 'unsupported',
          error: '',
        }));
        if (notifyManual) showToast('电脑端版本暂不支持实时字幕');
        return;
      }
      if (!status.allowLanClients) {
        const msg = status.error || '电脑端未开启「允许已配对手机调用本机显卡」';
        setLiveSession(prev => ({
          ...(prev.trackKey === trackKey ? prev : emptyLiveSubtitleSession(trackKey)),
          phase: 'disabled',
          error: msg,
        }));
        if (notifyManual) showToast(msg);
        return;
      }
      if (!status.runtimeReady || !status.modelReady) {
        const msg = status.error || '电脑端尚未部署实时字幕运行时或模型';
        setLiveSession(prev => ({
          ...(prev.trackKey === trackKey ? prev : emptyLiveSubtitleSession(trackKey)),
          phase: 'disabled',
          error: msg,
        }));
        if (notifyManual) showToast(msg);
        return;
      }
      if (status.sidecarState === 'offline' || status.sidecarState === 'unauthorized') {
        const msg = status.error || '当前无法连接电脑实时字幕服务';
        setLiveSession(prev => ({
          ...(prev.trackKey === trackKey ? prev : emptyLiveSubtitleSession(trackKey)),
          phase: 'offline',
          error: msg,
        }));
        if (notifyManual) showToast(msg);
        return;
      }
      if (!status.available) {
        const msg = status.error || '电脑端实时字幕服务暂不可用';
        setLiveSession(prev => ({
          ...(prev.trackKey === trackKey ? prev : emptyLiveSubtitleSession(trackKey)),
          phase: 'disabled',
          error: msg,
        }));
        if (notifyManual) showToast(msg);
        return;
      }

      // Host is ready: auto-select the virtual live subtitle track if no external track is chosen.
      if (selectedSubtitleIdRef.current === null) {
        setSelectedSubtitleId(LIVE_ASR_SUBTITLE_ID);
      }

      const initPosMs = playbackClockRef.current.positionMs;
      const isPlayingNow = playbackRef.current.playing;
      const seekBoostActive = Date.now() <= liveSeekBoostUntilRef.current;

      const focusRes = await focusLanLiveSubtitle({
        workId,
        trackId,
        enabled: true,
        positionMs: initPosMs,
        playing: isPlayingNow,
        seek: forceFresh || seekBoostActive,
      });
      if (!active) return;

      if (focusRes.status === 'unsupported') {
        setLiveSession(prev => ({
          ...(prev.trackKey === trackKey ? prev : emptyLiveSubtitleSession(trackKey)),
          phase: 'unsupported',
          error: '',
        }));
        return;
      }
      if (focusRes.status === 'disabled' || focusRes.status === 'forbidden' || focusRes.status === 'unavailable' || focusRes.status === 'not-ready') {
        const msg = focusRes.error || '电脑端未开启或未就绪实时字幕';
        setLiveSession(prev => ({
          ...(prev.trackKey === trackKey ? prev : emptyLiveSubtitleSession(trackKey)),
          phase: 'disabled',
          error: msg,
        }));
        if (notifyManual) showToast(msg);
        return;
      }
      if (focusRes.status === 'offline' || focusRes.status === 'error') {
        const msg = focusRes.error || '实时字幕服务暂时不可用';
        setLiveSession(prev => ({
          ...(prev.trackKey === trackKey ? prev : emptyLiveSubtitleSession(trackKey)),
          phase: focusRes.status === 'offline' ? 'offline' : 'error',
          error: msg,
        }));
        return;
      }
      if (!focusRes.sessionActive && focusRes.status !== 'complete') {
        const inactivePhase: LiveSubtitlePhase = focusRes.status === 'paused'
          ? 'paused'
          : (focusRes.status === 'stopped' || focusRes.status === 'idle')
            ? 'idle'
            : 'disabled';
        const msg = focusRes.error || (inactivePhase === 'disabled' ? '电脑端实时字幕会话未激活' : '');
        setLiveSession(prev => ({
          ...(prev.trackKey === trackKey ? prev : emptyLiveSubtitleSession(trackKey)),
          phase: inactivePhase,
          error: msg,
        }));
        if (notifyManual && msg) showToast(msg);
        return;
      }

      activeLanFocusRef.current = { workId, trackId };
      let currentSeq = liveSessionRef.current.trackKey === trackKey && !forceFresh
        ? liveSessionRef.current.seq
        : 0;
      let currentCues = liveSessionRef.current.trackKey === trackKey
        ? liveSessionRef.current.cues
        : [];
      let currentRanges = liveSessionRef.current.trackKey === trackKey
        ? liveSessionRef.current.coveredRanges
        : [];
      let currentDuration = focusRes.durationMs
        || (liveSessionRef.current.trackKey === trackKey ? liveSessionRef.current.durationMs : 0)
        || playbackRef.current.durationMs
        || 0;
      if (focusRes.coveredRanges.length > 0) currentRanges = focusRes.coveredRanges;

      setLiveSession({
        trackKey,
        phase: focusRes.status === 'complete'
          ? 'complete'
          : (isPlayingNow || seekBoostActive)
            ? (currentCues.length > 0 ? 'running' : 'buffering')
            : 'paused',
        seq: currentSeq,
        cues: currentCues,
        coveredRanges: currentRanges,
        durationMs: currentDuration,
        bufferedUntilMs: focusRes.bufferedUntilMs,
        progressPct: focusRes.progressPct,
        error: focusRes.error,
        fromCache: false,
      });

      let lastFocusSentAt = Date.now();
      let lastFocusPosMs = initPosMs;
      let consecutiveFailures = 0;
      let idleTranslationPolls = 0;
      const hostTranslateActiveNow = Boolean(status.translateEnabled && status.translateAvailable);

      while (active) {
        const prevSeqBeforeFetch = currentSeq;
        const delta = await fetchLanLiveSubtitle(workId, trackId, currentSeq);
        if (!active) return;

        if (
          delta.status === 'unsupported'
          || delta.status === 'disabled'
          || delta.status === 'forbidden'
          || delta.status === 'unavailable'
          || delta.status === 'not-ready'
          || delta.status === 'stopped'
        ) {
          const nextPhase: LiveSubtitlePhase = delta.status === 'unsupported'
            ? 'unsupported'
            : delta.status === 'stopped'
              ? 'idle'
              : 'disabled';
          setLiveSession(prev => ({
            ...(prev.trackKey === trackKey ? prev : emptyLiveSubtitleSession(trackKey)),
            phase: nextPhase,
            error: delta.error || '',
          }));
          return;
        }
        if (delta.status === 'offline' || delta.status === 'error') {
          consecutiveFailures += 1;
          if (consecutiveFailures >= 3) {
            setLiveSession(prev => ({
              ...(prev.trackKey === trackKey ? prev : emptyLiveSubtitleSession(trackKey)),
              phase: delta.status === 'offline' ? 'offline' : 'error',
              error: delta.error || '连接电脑实时字幕中断',
            }));
            return;
          }
          await sleepInterruptible(900);
          continue;
        }
        consecutiveFailures = 0;

        if (delta.reset) {
          currentCues = mergeLiveSubtitleCues([], delta.cues);
          currentRanges = delta.coveredRanges;
          currentSeq = delta.seq;
        } else {
          if (delta.cues.length > 0) {
            currentCues = mergeLiveSubtitleCues(currentCues, delta.cues);
          }
          if (delta.coveredRanges.length > 0) {
            currentRanges = delta.coveredRanges;
          }
          currentSeq = Math.max(currentSeq, delta.seq);
        }
        if (delta.durationMs > 0) currentDuration = delta.durationMs;
        else if (!currentDuration && playbackRef.current.durationMs > 0) currentDuration = playbackRef.current.durationMs;

        const isComplete = delta.status === 'complete';
        const posNow = playbackClockRef.current.positionMs;
        const playingNow = playbackRef.current.playing;
        const stillSeekBoosted = Date.now() <= liveSeekBoostUntilRef.current;
        const nextPhase: LiveSubtitlePhase = isComplete
          ? 'complete'
          : (!playingNow && !stillSeekBoosted)
            ? 'paused'
            : (currentCues.length > 0 || delta.bufferedUntilMs > posNow)
              ? 'running'
              : 'buffering';

        setLiveSession({
          trackKey,
          phase: nextPhase,
          seq: currentSeq,
          cues: currentCues,
          coveredRanges: currentRanges,
          durationMs: currentDuration,
          bufferedUntilMs: delta.bufferedUntilMs,
          progressPct: isComplete ? 100 : delta.progressPct,
          error: delta.error,
          fromCache: false,
        });

        if (isComplete) {
          if (currentCues.length > 0) {
            writeCachedLiveSubtitle({
              key: cacheKey,
              modelId: status.modelId || '',
              durationMs: currentDuration,
              coveredRanges: currentRanges.length > 0
                ? currentRanges
                : (currentDuration > 0 ? [[0, currentDuration]] : []),
              cues: currentCues,
            });
          }
          const hasUntranslated = hostTranslateActiveNow && currentCues.some(cue => !cue.translatedText);
          if (!hasUntranslated || !playingNow) {
            return;
          }
          if (currentSeq > prevSeqBeforeFetch || delta.cues.length > 0) {
            idleTranslationPolls = 0;
          } else {
            idleTranslationPolls += 1;
            if (idleTranslationPolls >= 20) {
              return;
            }
          }
          await sleepInterruptible(document.hidden && !floatingLyricsRef.current.enabled ? 2500 : 1100);
          continue;
        }

        // Stop polling immediately when paused (after fetching any existing snapshot or finishing a short seek boost).
        if (!playingNow && (!stillSeekBoosted || isRangeCovered(currentRanges, posNow, posNow + 8_000))) {
          setLiveSession(prev => (prev.trackKey === trackKey && prev.phase !== 'complete'
            ? { ...prev, phase: 'paused' }
            : prev));
          return;
        }

        const now = Date.now();
        if (playingNow && (now - lastFocusSentAt >= 6000 || Math.abs(posNow - lastFocusPosMs) >= 15_000)) {
          lastFocusSentAt = now;
          lastFocusPosMs = posNow;
          void focusLanLiveSubtitle({
            workId,
            trackId,
            enabled: true,
            positionMs: posNow,
            playing: true,
            seek: false,
          });
        }

        const aheadCovered = delta.bufferedUntilMs >= posNow + 12_000
          || isRangeCovered(currentRanges, posNow, posNow + 12_000);
        let delayMs = aheadCovered ? 850 : 550;
        if (document.hidden && !floatingLyricsRef.current.enabled) {
          delayMs = 2500;
        }
        await sleepInterruptible(delayMs);
      }
    };

    void run();
    return () => {
      active = false;
      if (wakeTimer !== null) {
        window.clearTimeout(wakeTimer);
        wakeTimer = null;
      }
      livePollWakeRef.current = null;
    };
  }, [
    isLanAudioTrack,
    pairing,
    playback.workId,
    playback.entryId,
    playback.playing,
    liveSubEnabled,
    trackSubtitlesResolved,
    liveTrackWanted,
    liveTriggerNonce,
    liveSeekNonce,
    releaseActiveLanFocus,
    showToast,
  ]);

  const notifyLiveSeek = useCallback((targetMs: number, prevMs?: number) => {
    const pb = playbackRef.current;
    const pbSource: LibrarySource = pb.source === 'lan' || pb.source === 'local' ? pb.source : (pairing ? 'lan' : 'local');
    if (pbSource !== 'lan' || pb.video || !pb.workId || !pb.entryId || !pairing) return;
    if (!liveSubEnabledRef.current) return;
    if (selectedSubtitleIdRef.current !== LIVE_ASR_SUBTITLE_ID) return;
    const trackKey = `${pb.workId}:${pb.entryId}`;
    const sess = liveSessionRef.current;
    if (sess.trackKey !== trackKey) return;
    if (sess.phase === 'complete' || sess.phase === 'unsupported' || sess.phase === 'disabled') return;
    const baseMs = prevMs !== undefined ? prevMs : playbackClockRef.current.positionMs;
    if (Math.abs(targetMs - baseMs) < 2000) return;

    const workId = pb.workId;
    const trackId = pb.entryId;
    const safeTargetMs = Math.max(0, Math.round(targetMs));
    lastManualSeekAtRef.current = Date.now();
    liveSeekBoostUntilRef.current = Date.now() + 8000;

    // Preserve all historical sparse cues & coveredRanges while preempting PC GPU to P0 at new target.
    const targetCovered = isRangeCovered(sess.coveredRanges, safeTargetMs, safeTargetMs + 6000);
    if (!targetCovered) {
      setLiveSession(prev => (prev.trackKey === trackKey && prev.phase !== 'complete'
        ? { ...prev, phase: 'buffering' }
        : prev));
    }
    void focusLanLiveSubtitle({
      workId,
      trackId,
      enabled: true,
      positionMs: safeTargetMs,
      playing: pb.playing,
      seek: true,
    }).then(res => {
      if (liveSessionRef.current.trackKey !== trackKey) return;
      if (res.coveredRanges.length > 0 || res.bufferedUntilMs > 0 || res.progressPct > 0) {
        setLiveSession(prev => (prev.trackKey !== trackKey ? prev : {
          ...prev,
          coveredRanges: res.coveredRanges.length > 0 ? res.coveredRanges : prev.coveredRanges,
          bufferedUntilMs: res.bufferedUntilMs || prev.bufferedUntilMs,
          progressPct: res.status === 'complete' ? 100 : (res.progressPct || prev.progressPct),
          durationMs: res.durationMs || prev.durationMs,
        }));
      }
    });

    if (livePollWakeRef.current) {
      livePollWakeRef.current();
    } else {
      setLiveSeekNonce(n => n + 1);
    }
  }, [pairing]);

  externalLiveSeekRef.current = notifyLiveSeek;

  const handlePlayerSeek = useCallback((nextMs: number) => {
    const prevMs = playbackClockRef.current.positionMs;
    const duration = playbackRef.current.durationMs;
    const clamped = duration > 0 ? Math.max(0, Math.min(duration, nextMs)) : Math.max(0, nextMs);
    lastManualSeekAtRef.current = Date.now();
    void control('seek', clamped);
    playbackRef.current = { ...playbackRef.current, positionMs: clamped };
    setPlayback(previous => ({ ...previous, positionMs: clamped }));
    publishPlaybackClock(playbackRef.current);
    notifyLiveSeek(clamped, prevMs);
  }, [notifyLiveSeek, publishPlaybackClock]);

  const toggleMobileLiveSubtitles = useCallback(() => {
    const next = !liveSubEnabledRef.current;
    setLiveSubEnabled(next);
    writeMobileLiveSubtitlesEnabled(next);
    if (!next) {
      releaseActiveLanFocus(undefined, true);
      if (selectedSubtitleIdRef.current === LIVE_ASR_SUBTITLE_ID) {
        setSelectedSubtitleId(trackSubtitlesRef.current.find(item => item.matched)?.id ?? null);
      }
      setLiveSession(prev => ({ ...prev, phase: 'idle', error: '' }));
      showToast('已关闭电脑实时字幕');
      return;
    }
    liveManualNoticeRef.current = true;
    liveForceFreshNonceRef.current = liveTriggerNonce + 1;
    setLiveTriggerNonce(n => n + 1);
  }, [liveTriggerNonce, releaseActiveLanFocus, showToast]);

  const triggerLiveSubtitles = useCallback(() => {
    if (!isLanAudioTrack) return;
    if (!liveSubEnabledRef.current) {
      setLiveSubEnabled(true);
      writeMobileLiveSubtitlesEnabled(true);
    }
    setSelectedSubtitleId(LIVE_ASR_SUBTITLE_ID);
    liveManualNoticeRef.current = true;
    liveSeekBoostUntilRef.current = Date.now() + 8000;
    liveForceFreshNonceRef.current = liveTriggerNonce + 1;
    setLiveTriggerNonce(n => n + 1);
  }, [isLanAudioTrack, liveTriggerNonce]);

  const displaySubtitles = useMemo<MobileSubtitleOption[]>(() => {
    if (!isLanAudioTrack) return trackSubtitles;
    const showLiveOption = liveSubEnabled
      || liveSession.cues.length > 0
      || selectedSubtitleId === LIVE_ASR_SUBTITLE_ID;
    if (!showLiveOption || liveHostStatus?.sidecarState === 'unsupported') return trackSubtitles;
    const liveOption: MobileSubtitleOption = {
      id: LIVE_ASR_SUBTITLE_ID,
      path: LIVE_ASR_SUBTITLE_ID,
      name: '电脑实时字幕',
      parent: '',
      extension: '.live',
      format: 'LIVE',
      label: '电脑实时字幕',
      matched: !hasMatchedExternalSubtitle,
      score: 0,
      url: '',
    };
    return hasMatchedExternalSubtitle ? [...trackSubtitles, liveOption] : [liveOption, ...trackSubtitles];
  }, [isLanAudioTrack, trackSubtitles, liveSubEnabled, liveSession.cues.length, selectedSubtitleId, liveHostStatus?.sidecarState, hasMatchedExternalSubtitle]);

  const liveSubtitleContentObj = useMemo<SubtitleContentResponse>(() => ({
    id: LIVE_ASR_SUBTITLE_ID,
    path: LIVE_ASR_SUBTITLE_ID,
    name: '电脑实时字幕',
    format: 'LIVE',
    timed: true,
    cues: liveSession.trackKey === currentTrackKey ? liveSession.cues : [],
  }), [liveSession.trackKey, liveSession.cues, currentTrackKey]);

  const displaySubtitleContent = selectedSubtitleId === LIVE_ASR_SUBTITLE_ID
    ? liveSubtitleContentObj
    : subtitleContent;

  const liveHasTranslations = useMemo(
    () => liveSession.trackKey === currentTrackKey && liveSession.cues.some(cue => Boolean(cue.translatedText)),
    [liveSession.trackKey, liveSession.cues, currentTrackKey],
  );
  const hostTranslateActive = Boolean(liveHostStatus?.translateEnabled || liveHostStatus?.translateAvailable);

  const liveSubtitleViewState = useMemo<LiveSubtitleViewState>(() => ({
    lanEligible: isLanAudioTrack,
    mobileEnabled: liveSubEnabled,
    isLiveSelected: selectedSubtitleId === LIVE_ASR_SUBTITLE_ID,
    hostStatus: liveHostStatus,
    phase: liveSession.trackKey === currentTrackKey ? liveSession.phase : 'idle',
    progressPct: liveSession.trackKey === currentTrackKey ? liveSession.progressPct : 0,
    coveredRanges: liveSession.trackKey === currentTrackKey ? liveSession.coveredRanges : [],
    durationMs: (liveSession.trackKey === currentTrackKey ? liveSession.durationMs : 0) || playback.durationMs || 0,
    bufferedUntilMs: liveSession.trackKey === currentTrackKey ? liveSession.bufferedUntilMs : 0,
    message: liveSession.trackKey === currentTrackKey ? liveSession.error : '',
    displayMode: liveDisplayMode,
    hasTranslations: liveHasTranslations,
    hostTranslateActive,
    onCycleDisplayMode: cycleLiveDisplayMode,
    onToggleMobileEnabled: toggleMobileLiveSubtitles,
    onTriggerLive: triggerLiveSubtitles,
  }), [
    isLanAudioTrack,
    liveSubEnabled,
    selectedSubtitleId,
    liveHostStatus,
    liveSession,
    currentTrackKey,
    playback.durationMs,
    liveDisplayMode,
    liveHasTranslations,
    hostTranslateActive,
    cycleLiveDisplayMode,
    toggleMobileLiveSubtitles,
    triggerLiveSubtitles,
  ]);

  const liveCurrentPhase = liveSession.trackKey === currentTrackKey ? liveSession.phase : 'idle';
  const playerLiveToggleState = !liveSubEnabled
    ? 'off'
    : liveCurrentPhase === 'checking' || liveCurrentPhase === 'buffering' || liveCurrentPhase === 'running'
      ? 'running'
      : liveCurrentPhase === 'complete'
        ? 'complete'
        : liveCurrentPhase === 'error'
          ? 'error'
          : liveCurrentPhase === 'disabled' || liveCurrentPhase === 'offline'
            ? 'warning'
            : liveCurrentPhase === 'unsupported'
              ? 'muted'
              : 'ready';
  const playerLiveToggleLabel = !liveSubEnabled
    ? '开启电脑实时字幕'
    : liveCurrentPhase === 'complete'
      ? '关闭电脑实时字幕（整轨已完成）'
      : liveCurrentPhase === 'checking' || liveCurrentPhase === 'buffering' || liveCurrentPhase === 'running'
        ? `关闭电脑实时字幕（转录中 ${Math.round(liveSession.progressPct)}%）`
        : liveCurrentPhase === 'paused'
          ? '关闭电脑实时字幕（已暂停）'
          : liveCurrentPhase === 'unsupported'
            ? '电脑端版本暂不支持实时字幕，点击关闭'
            : liveCurrentPhase === 'disabled' || liveCurrentPhase === 'offline' || liveCurrentPhase === 'error'
              ? `关闭电脑实时字幕（${liveSession.error || '电脑端未就绪'}）`
              : hasMatchedExternalSubtitle && selectedSubtitleId !== LIVE_ASR_SUBTITLE_ID
                ? '关闭电脑实时字幕（当前使用外挂字幕）'
                : '关闭电脑实时字幕';

  const applyPlaylistLibrary = (next: LibraryResponse) => {
    if (librarySource === 'local') setLocalLibrary(next);
    else setLanLibrary(next);
  };

  const handlePlaylistSheetToggle = async (playlistId: string, included: boolean) => {
    if (!playlistSheetTarget) return;
    setBusy(true);
    setPlaylistError('');
    let latest: LibraryResponse | null = null;
    try {
      const removeFn = librarySource === 'local' ? native.localRemoveWorkFromPlaylist : native.lanRemoveWorkFromPlaylist;
      const addFn = librarySource === 'local' ? native.localAddWorkToPlaylist : native.lanAddWorkToPlaylist;
      if (included) {
        for (const wid of playlistSheetTarget) {
          latest = await removeFn({ playlistId, workId: wid });
        }
      } else {
        latest = await addFn({ playlistId, workIds: playlistSheetTarget });
      }
    } catch (failure) { setPlaylistError(errorMessage(failure)); }
    finally {
      if (latest) applyPlaylistLibrary(latest);
      setBusy(false);
    }
  };

  const handlePlaylistSheetCreate = async (name: string): Promise<boolean> => {
    if (!playlistSheetTarget) return false;
    setBusy(true);
    setPlaylistError('');
    try {
      const prevIds = new Set((library?.playlists ?? []).map(p => p.id));
      const normalized = name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('zh-CN');
      const createFn = librarySource === 'local' ? native.localCreatePlaylist : native.lanCreatePlaylist;
      const addFn = librarySource === 'local' ? native.localAddWorkToPlaylist : native.lanAddWorkToPlaylist;
      const created = await createFn({ name });
      applyPlaylistLibrary(created);
      const newList = created.playlists.find(p => !prevIds.has(p.id))
        ?? created.playlists.find(p => p.name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('zh-CN') === normalized);
      if (newList) {
        const updated = await addFn({ playlistId: newList.id, workIds: playlistSheetTarget });
        applyPlaylistLibrary(updated);
        showToast(`已创建并加入：${newList.name}`);
      } else {
        showToast(`已创建：${name.trim()}`);
      }
      return true;
    } catch (failure) {
      setPlaylistError(errorMessage(failure));
      return false;
    } finally { setBusy(false); }
  };

  const createDrawerPlaylist = async () => {
    const trimmed = newPlaylistName.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setPlaylistError('');
    try {
      const next = librarySource === 'local'
        ? await native.localCreatePlaylist({ name: trimmed })
        : await native.lanCreatePlaylist({ name: trimmed });
      applyPlaylistLibrary(next);
      setNewPlaylistName('');
      showToast(`已创建：${trimmed}`);
    } catch (failure) { setPlaylistError(errorMessage(failure)); }
    finally { setBusy(false); }
  };

  const commitRenamePlaylist = async () => {
    const trimmed = renamingPlaylistValue.trim();
    if (!renamingPlaylistId || !trimmed || busy) return;
    setBusy(true);
    setPlaylistError('');
    try {
      const next = librarySource === 'local'
        ? await native.localRenamePlaylist({ playlistId: renamingPlaylistId, name: trimmed })
        : await native.lanRenamePlaylist({ playlistId: renamingPlaylistId, name: trimmed });
      applyPlaylistLibrary(next);
      setRenamingPlaylistId(null);
      setRenamingPlaylistValue('');
    } catch (failure) { setPlaylistError(errorMessage(failure)); }
    finally { setBusy(false); }
  };

  const deleteDrawerPlaylist = async (playlistId: string) => {
    if (busy) return;
    setBusy(true);
    setPlaylistError('');
    try {
      const next = librarySource === 'local'
        ? await native.localDeletePlaylist({ playlistId })
        : await native.lanDeletePlaylist({ playlistId });
      applyPlaylistLibrary(next);
      setConfirmDeleteDrawerPlaylistId(null);
      showToast('已删除播放列表');
    } catch (failure) { setPlaylistError(errorMessage(failure)); }
    finally { setBusy(false); }
  };

  const updateLocalSetting = async (patch: Partial<LocalSettings>) => {
    try {
      const updated = await native.localSaveSettings(patch);
      setLocalSettings(updated);
    } catch (failure) { setError(errorMessage(failure)); }
  };

  const toggleFolder = (path: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (next.has(path)) next.delete(path); else next.add(path);
    return next;
  });

  const renderTree = (parent = '', depth = 0): React.ReactNode => entries.filter(entry => entry.parent === parent).map(entry => {
    if (entry.type === 'folder') return (
      <div key={entry.id} className="folder-group">
        <FilePeekTrigger
          peek={{ id: entry.id, name: entry.name, kind: 'folder', parent: entry.parent }}
          activePeekId={filePeek?.id ?? null}
          onPeekStart={setFilePeek}
          onPeekEnd={endFilePeek}
          className="folder-row"
          style={{ paddingLeft: `${12 + depth * 12}px` }}
          onClick={() => toggleFolder(entry.path)}
          aria-expanded={expanded.has(entry.path)}
        >
          {expanded.has(entry.path) ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
          <span className="folder-spine" /><span className="folder-name">{entry.name}</span>
        </FilePeekTrigger>
        {expanded.has(entry.path) && <div className="folder-children">{renderTree(entry.path, depth + 1)}</div>}
      </div>
    );
    const current = activePlaybackSource === librarySource && playback.workId === work?.id && playback.entryId === entry.id;
    if (entry.type === 'video') {
      const active = current && playback.video;
      return (
        <FilePeekTrigger
          key={entry.id}
          peek={{ id: entry.id, name: entry.name, kind: 'video', extension: entry.extension, size: entry.size, parent: entry.parent }}
          activePeekId={filePeek?.id ?? null}
          onPeekStart={setFilePeek}
          onPeekEnd={endFilePeek}
          data-entry-id={entry.id}
          className={`track-row video-row${active ? ' active' : ''}`}
          aria-current={active || undefined}
          style={{ paddingLeft: `${14 + depth * 12}px` }}
          onClick={() => active ? control('showVideo') : openVideo(entry)}
        >
          <span className="track-icon"><Video size={18} /></span>
          <span className="track-name">{entry.name.replace(/\.[^.]+$/, '')}</span>
          <span className="track-extension">{entry.extension.replace('.', '').toUpperCase() || 'VIDEO'}</span>
        </FilePeekTrigger>
      );
    }
    if (entry.type === 'image' && entry.url) {
      const imageIndex = imageEntries.findIndex(item => item.id === entry.id);
      return (
        <FilePeekTrigger
          key={entry.id}
          peek={{ id: entry.id, name: entry.name, kind: 'image', extension: entry.extension, size: entry.size, parent: entry.parent }}
          activePeekId={filePeek?.id ?? null}
          onPeekStart={setFilePeek}
          onPeekEnd={endFilePeek}
          data-entry-id={entry.id}
          className="track-row image-row"
          style={{ paddingLeft: `${14 + depth * 12}px` }}
          onClick={() => setLightboxIndex(imageIndex >= 0 ? imageIndex : 0)}
        >
          <span className="track-icon"><ImageIcon size={18} /></span>
          <span className="track-name">{entry.name}</span>
          <span className="track-extension">{entry.extension.replace('.', '').toUpperCase() || 'IMG'}</span>
        </FilePeekTrigger>
      );
    }
    if (entry.type === 'text' && librarySource === 'local') {
      return (
        <FilePeekTrigger
          key={entry.id}
          peek={{ id: entry.id, name: entry.name, kind: 'text', extension: entry.extension, size: entry.size, parent: entry.parent }}
          activePeekId={filePeek?.id ?? null}
          onPeekStart={setFilePeek}
          onPeekEnd={endFilePeek}
          className="track-row text-row"
          style={{ paddingLeft: `${14 + depth * 12}px` }}
          onClick={() => setTextPreviewEntry(entry)}
        >
          <span className="track-icon"><FileText size={17} /></span>
          <span className="track-name">{entry.name}</span>
          <span className="track-extension">{entry.extension.replace('.', '').toUpperCase() || 'TXT'}</span>
        </FilePeekTrigger>
      );
    }
    if (entry.type !== 'audio') return null;
    if (entry.extension.toLowerCase() === '.wma') return (
      <FilePeekTrigger
        as="div"
        key={entry.id}
        peek={{ id: entry.id, name: entry.name, kind: 'audio', extension: '.wma', size: entry.size, parent: entry.parent }}
        activePeekId={filePeek?.id ?? null}
        onPeekStart={setFilePeek}
        onPeekEnd={endFilePeek}
        className="track-row unsupported"
        style={{ paddingLeft: `${14 + depth * 12}px` }}
      >
        <span className="track-icon"><Music2 size={18} /></span>
        <span className="track-name">{entry.name.replace(/\.[^.]+$/, '')}</span>
        <span className="track-extension">WMA</span>
      </FilePeekTrigger>
    );
    const active = current && !playback.video;
    const trackTitle = entry.name.replace(/\.[^.]+$/, '');
    return (
      <FilePeekTrigger
        key={entry.id}
        peek={{ id: entry.id, name: entry.name, kind: 'audio', extension: entry.extension, size: entry.size, parent: entry.parent }}
        activePeekId={filePeek?.id ?? null}
        onPeekStart={setFilePeek}
        onPeekEnd={endFilePeek}
        data-entry-id={entry.id}
        className={`track-row ${active ? 'active' : ''}`}
        style={{ paddingLeft: `${14 + depth * 12}px` }}
        onClick={() => playTrack(entry)}
      >
        <span className="track-icon">{active && playback.playing ? <Music2 size={18} /> : <Play size={16} fill="currentColor" />}</span>
        {active ? <MarqueeText className="track-name" text={trackTitle} /> : <span className="track-name">{trackTitle}</span>}
        <span className="track-extension">{entry.extension.replace('.', '').toUpperCase()}</span>
      </FilePeekTrigger>
    );
  });

  const rootCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of library?.works ?? []) {
      if (item.rootId) counts.set(item.rootId, (counts.get(item.rootId) ?? 0) + 1);
    }
    return counts;
  }, [library]);

  const currentRootWorkIds = useMemo(() => (
    currentRoot ? (library?.works ?? []).filter(item => item.rootId === currentRoot.id).map(item => item.id) : null
  ), [library, currentRoot]);

  const filteredWorks = useMemo(() => {
    const tokens = tokenizeSearchQuery(query);
    const scored: Array<{ item: MobileWork; score: number }> = [];
    for (const item of shelfWorks) {
      const matchesFilter = !libraryFilter
        || ((!libraryFilter.circle || item.circle === libraryFilter.circle)
          && matchesStructuredFilter(item, libraryFilter));
      const matchesFormat = formatFilter === 'all'
        || (formatFilter === 'MP4' ? (item.videoCount > 0 || item.formats?.includes('MP4')) : item.formats?.includes(formatFilter));
      if (!matchesFilter || !matchesFormat) continue;
      if (tokens.length > 0) {
        const score = scoreWorkSearch(item, tokens);
        if (score === 0) continue;
        scored.push({ item, score });
      } else {
        scored.push({ item, score: 0 });
      }
    }

    const compareBase = (a: MobileWork, b: MobileWork) => {
      if (sortMode === 'title') return a.title.localeCompare(b.title, 'zh-CN');
      if (sortMode === 'rj-asc') return compareWorkCode(a, b, 'asc');
      if (sortMode === 'rj-desc') return compareWorkCode(a, b, 'desc');
      if (sortMode === 'release-desc') return compareReleaseDate(a, b, 'desc');
      if (sortMode === 'release-asc') return compareReleaseDate(a, b, 'asc');
      if (sortMode === 'recent') return String(b.lastPlayedAt || '').localeCompare(String(a.lastPlayedAt || ''));
      if (sortMode === 'added' && shelf !== 'recent' && !currentPlaylist) return String(b.addedAt || '').localeCompare(String(a.addedAt || ''));
      return 0;
    };

    if (tokens.length > 0) {
      return scored
        .sort((a, b) => (b.score - a.score) || compareBase(a.item, b.item))
        .map(entry => entry.item);
    }
    const matched = scored.map(entry => entry.item);
    if (sortMode === 'title' || sortMode === 'rj-asc' || sortMode === 'rj-desc' || sortMode === 'release-desc' || sortMode === 'release-asc' || sortMode === 'recent' || (sortMode === 'added' && shelf !== 'recent' && !currentPlaylist)) {
      return matched.slice().sort(compareBase);
    }
    return matched;
  }, [shelfWorks, shelf, currentPlaylist, query, libraryFilter, formatFilter, sortMode]);

  const featuredRecentWork = useMemo(() => {
    if (shelf !== 'all' || query.trim() || libraryFilter || formatFilter !== 'all' || selectMode) return null;
    const recent = (library?.works ?? [])
      .filter(w => Boolean(w.lastPlayedAt))
      .slice()
      .sort((a, b) => String(b.lastPlayedAt || '').localeCompare(String(a.lastPlayedAt || '')));
    return recent[0] ?? null;
  }, [library, shelf, query, libraryFilter, formatFilter, selectMode]);

  const activePlaybackRevision = (activePlaybackSource === 'local' ? localLibrary : lanLibrary)?.revision ?? library?.revision ?? 0;

  useEffect(() => {
    if (!selectMode) return;
    const visibleIds = new Set(filteredWorks.map(item => item.id));
    setSelectedWorkIds(prev => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [selectMode, filteredWorks]);

  const currentPlayerWork = useMemo(() => {
    if (!playback.workId) return null;
    const activeLib = activePlaybackSource === 'local' ? localLibrary : lanLibrary;
    return activeLib?.works.find(item => item.id === playback.workId)
      ?? library?.works.find(item => item.id === playback.workId)
      ?? (work?.id === playback.workId ? work : null);
  }, [activePlaybackSource, localLibrary, lanLibrary, library, playback.workId, work]);

  const title = shelf === 'all' ? '音声库' : shelf === 'recent' ? '最近收听' : shelf === 'favorites' ? '收藏' : currentRoot?.name ?? currentPlaylist?.name ?? '播放列表';
  const repeatMode = playback.repeatMode === 1 || playback.repeatMode === 2 ? playback.repeatMode : 0;
  const shuffleEnabled = Boolean(playback.shuffle);
  const modeLabel = playback.video
    ? (repeatMode === 1 ? '单曲循环' : '顺序播放')
    : (shuffleEnabled ? '随机播放' : ['顺序播放', '单曲循环', '列表循环'][repeatMode]);
  const playerCoverPath = playback.coverPath || currentPlayerWork?.coverUrl || null;
  const activePlaybackSpeed = (playback.video && typeof playback.speed === 'number' && Number.isFinite(playback.speed) && playback.speed > 0)
    ? Math.round(playback.speed * 100) / 100
    : speed;
  const playerVideoEntries = useMemo(
    () => (playback.video ? playerWorkEntries.filter(entry => entry.type === 'video' && Boolean(entry.url)) : []),
    [playback.video, playerWorkEntries],
  );
  const currentVideoIndex = useMemo(
    () => (playback.video && playback.entryId ? playerVideoEntries.findIndex(entry => entry.id === playback.entryId) : -1),
    [playback.video, playback.entryId, playerVideoEntries],
  );
  const videoQueueItems = useMemo<QueueItemSummary[]>(() => {
    if (!playback.video || !playback.workId) return [];
    const artistLabel = currentPlayerWork?.circle || currentPlayerWork?.title || playback.artist;
    return playerVideoEntries.map(entry => ({
      workId: playback.workId!,
      entryId: entry.id,
      title: entry.name.replace(/\.[^.]+$/, ''),
      artist: artistLabel,
    }));
  }, [playback.video, playback.workId, playback.artist, currentPlayerWork, playerVideoEntries]);

  const playVideoInListeningMode = async (targetEntry: MobileEntry) => {
    if (!targetEntry.url || !playback.workId) return;
    try {
      await native.openVideo({
        path: targetEntry.url,
        title: targetEntry.name.replace(/\.[^.]+$/, ''),
        artist: currentPlayerWork?.circle || currentPlayerWork?.title || playback.artist,
        coverPath: currentPlayerWork?.coverUrl ?? playback.coverPath,
        revision: String(activePlaybackRevision),
        source: activePlaybackSource,
        workId: playback.workId,
        entryId: targetEntry.id,
        extension: targetEntry.extension,
        listenOnly: true,
      });
    } catch (failure) { setError(errorMessage(failure)); }
  };

  const stepVideo = async (delta: -1 | 1) => {
    const total = playerVideoEntries.length;
    if (total <= 1) return;
    const base = currentVideoIndex >= 0 ? currentVideoIndex : 0;
    const target = playerVideoEntries[(base + delta + total) % total];
    if (target) await playVideoInListeningMode(target);
  };

  const sleepRemainingMs = typeof playback.sleepRemainingMs === 'number' ? playback.sleepRemainingMs : 0;
  const remoteShutdownPhase: RemoteShutdownPhase = (
    playback.remoteShutdownPhase === 'sending'
    || playback.remoteShutdownPhase === 'scheduled'
    || playback.remoteShutdownPhase === 'cancelled'
    || playback.remoteShutdownPhase === 'error'
  ) ? playback.remoteShutdownPhase : 'idle';
  const remoteShutdownRemainingSec = typeof playback.remoteShutdownRemainingSec === 'number' ? playback.remoteShutdownRemainingSec : 0;
  const remoteShutdownMessage = typeof playback.remoteShutdownMessage === 'string' ? playback.remoteShutdownMessage : '';
  useEffect(() => {
    const previous = prevPowerPhaseRef.current;
    prevPowerPhaseRef.current = remoteShutdownPhase;
    if (previous === 'scheduled' && remoteShutdownPhase !== 'scheduled') {
      setRemotePower(current => current ? { ...current, pending: false, remainingSec: 0 } : current);
    }
  }, [remoteShutdownPhase]);
  const sleepShutdownPc = Boolean(playback.sleepShutdownPc) && sleepMode !== 'off';
  const sleepLabel = sleepMode === 'timer'
    ? `${formatSleepClock(sleepRemainingMs)}`
    : sleepMode === 'track'
      ? (playback.video ? '播完本集' : '播完本曲')
      : remoteShutdownPhase === 'scheduled' && remoteShutdownRemainingSec > 0
        ? `关机 ${remoteShutdownRemainingSec}s`
        : '定时';
  const sleepAriaLabel = sleepMode === 'timer'
    ? `${formatSleepClock(sleepRemainingMs)} 后暂停${sleepShutdownPc ? '并关闭电脑' : ''}`
    : sleepMode === 'track'
      ? `${playback.video ? '播完当前视频' : '播完本曲'}暂停${sleepShutdownPc ? '并关闭电脑' : ''}`
      : remoteShutdownPhase === 'scheduled'
        ? `电脑将在 ${remoteShutdownRemainingSec} 秒后关机，点击管理`
        : '睡眠定时';
  useEffect(() => {
    if (!selectMode || selectedWorkIds.size === 0) {
      setDeleteDialogOpen(false);
      setConfirmPermanentDelete(false);
    }
  }, [selectMode, selectedWorkIds.size]);

  useEffect(() => {
    if (!deleteDialogOpen || !confirmPermanentDelete) {
      setDeleteConfirmReady(false);
      return;
    }
    const timer = window.setTimeout(() => setDeleteConfirmReady(true), 350);
    return () => window.clearTimeout(timer);
  }, [deleteDialogOpen, confirmPermanentDelete]);

  const SORT_META: Record<SortMode, { label: string; toast: string; direction: 'asc' | 'desc' | null }> = {
    added: { label: '添加时间（降序）', toast: '排序：添加时间 · 降序 ↓（新到旧）', direction: 'desc' },
    title: { label: '作品名称（升序）', toast: '排序：作品名称 · 升序 ↑（A→Z）', direction: 'asc' },
    'rj-asc': { label: 'RJ 号（升序）', toast: '排序：RJ 号 · 升序 ↑', direction: 'asc' },
    'rj-desc': { label: 'RJ 号（降序）', toast: '排序：RJ 号 · 降序 ↓', direction: 'desc' },
    'release-desc': { label: '发售日期（降序）', toast: '排序：发售日期 · 降序 ↓', direction: 'desc' },
    'release-asc': { label: '发售日期（升序）', toast: '排序：发售日期 · 升序 ↑', direction: 'asc' },
    recent: { label: '最近收听（降序）', toast: '排序：最近收听 · 降序 ↓（最近优先）', direction: 'desc' },
    playlist: { label: '列表顺序', toast: '排序：列表顺序', direction: null },
  };
  const sortMeta = SORT_META[sortMode];
  const sortLabel = sortMeta.label;
  const queueItems = playback.video ? videoQueueItems : (playback.queue ?? []);
  const activeQueueIndex = playback.video ? Math.max(0, currentVideoIndex) : playback.index;

  const cycleSort = () => {
    const order: SortMode[] = currentPlaylist
      ? ['playlist', 'added', 'title', 'recent', 'rj-asc', 'rj-desc', 'release-desc', 'release-asc']
      : ['added', 'title', 'recent', 'rj-asc', 'rj-desc', 'release-desc', 'release-asc'];
    const next = order[(order.indexOf(sortMode) + 1) % order.length];
    resetLibraryScroll();
    setSortMode(next);
    showToast(SORT_META[next].toast);
  };

  const openWorkRef = useRef(openWork);
  openWorkRef.current = openWork;
  const queryRef = useRef(query);
  queryRef.current = query;

  const handleCatalogOpenWork = useCallback((item: MobileWork) => {
    if (queryRef.current.trim()) recordRecentSearch(queryRef.current);
    setSearchOpen(false);
    setSearchPanelMode('history');
    searchInputRef.current?.blur();
    void openWorkRef.current(item);
  }, [recordRecentSearch]);

  const handleCatalogLongPress = useCallback((workId: string) => {
    setPlaylistError('');
    setPlaylistSheetTarget([workId]);
  }, []);

  const toggleWorkSelection = useCallback((id: string) => {
    setSelectedWorkIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  return (
    <div className="app-shell">
      {screen === 'connection' && (
        <main className="connection-screen">
          <div className="connection-heading">
            <div className="brand-lockup">
              <img className="brand-icon" src="/icon.png" alt="" />
              <span>音境</span>
            </div>
            <button className="icon-button" aria-label="设置" title="设置" onClick={() => openSettings('connection')}>
              <Settings2 size={23} />
            </button>
          </div>
          <h1>连接电脑</h1>
          <p className="connection-copy">选择本机存储文件夹直接收听，或在电脑端开启手机访问并扫码连接。</p>
          <button className="primary-action" onClick={() => void pickLocalFolder()} disabled={busy || !Capacitor.isNativePlatform()}>
            <FolderPlus size={20} />添加本地音声文件夹
          </button>
          <button className="secondary-action" onClick={scan} disabled={busy || !Capacitor.isNativePlatform()}>
            <ScanLine size={20} />{busy ? '正在连接…' : '扫描电脑二维码'}
          </button>
          <div className="manual-pair">
            <label htmlFor="pair-code">或粘贴配对内容</label>
            <div className="manual-field">
              <input id="pair-code" value={qrInput} onChange={event => setQrInput(event.target.value)} placeholder="onkyou://pair?..." autoComplete="off" />
              <button onClick={() => connect(qrInput)} disabled={busy || !qrInput.trim()} aria-label="连接电脑" title="连接电脑">
                <ArrowRight size={20} />
              </button>
            </div>
          </div>
          {!Capacitor.isNativePlatform() && <p className="hint">请在 Android 应用中使用本机文件夹或扫码连接。浏览器预览仅展示界面。</p>}
          {error && <p className="error-box" role="alert">{error}</p>}
        </main>
      )}

      {keepLibraryMounted && (
        <main
          ref={libraryScrollRef}
          className={`library-screen${screen !== 'library' ? ' is-inactive-screen' : ''}`}
          aria-hidden={screen !== 'library' || undefined}
          onScroll={event => {
            if (screenRef.current === 'library') {
              libraryScrollTopRef.current = event.currentTarget.scrollTop;
            }
          }}
        >
          <header className="library-toolbar">
            <form
              ref={searchWrapRef}
              className="search-wrap"
              onSubmit={event => {
                event.preventDefault();
                if (searchPanelMode === 'facets') {
                  commitFacetSearch();
                  return;
                }
                recordRecentSearch(query);
                setSearchOpen(false);
                searchInputRef.current?.blur();
              }}
            >
              <label className="search-field">
                <Search size={19} />
                <input
                  ref={searchInputRef}
                  type="search"
                  enterKeyHint="search"
                  value={query}
                  aria-expanded={showSearchMenu}
                  aria-controls="mobile-recent-searches"
                  onFocus={() => {
                    if (!searchOpen) {
                      setDraftFilter({ tags: [...appliedFacetFilter.tags], cvs: [...appliedFacetFilter.cvs] });
                    }
                    setSearchOpen(true);
                  }}
                  onClick={() => {
                    if (!searchOpen) {
                      setDraftFilter({ tags: [...appliedFacetFilter.tags], cvs: [...appliedFacetFilter.cvs] });
                      setSearchOpen(true);
                    }
                  }}
                  onChange={event => { resetLibraryScroll(); setQuery(event.target.value); setSearchOpen(true); }}
                  placeholder="搜索标签、作品、音轨或 RJ 号"
                />
                <span className="sr-only">搜索音声库</span>
                {query && (
                  <button
                    type="button"
                    className="search-clear-btn"
                    aria-label="清除搜索"
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => { resetLibraryScroll(); setQuery(''); setSearchOpen(true); searchInputRef.current?.focus(); }}
                  >
                    <X size={16} />
                  </button>
                )}
              </label>
              {showSearchMenu && (
                <div
                  id="mobile-recent-searches"
                  className={`search-history-menu${searchPanelMode === 'facets' ? ' is-facets' : ''}`}
                  role={searchPanelMode === 'history' ? 'listbox' : 'dialog'}
                  aria-label={searchPanelMode === 'history' ? '最近搜索' : '标签与 CV 筛选'}
                >
                  <div className="search-history-head">
                    <div className="search-mode-tabs">
                      <button
                        type="button"
                        className={`search-mode-btn${searchPanelMode === 'history' ? ' is-active' : ''}`}
                        aria-label="最近搜索"
                        title="最近搜索"
                        aria-pressed={searchPanelMode === 'history'}
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => setSearchPanelMode('history')}
                      >
                        <Clock3 size={15} />
                      </button>
                      {(hasFacets || appliedFacetCount > 0 || draftCount > 0) && (
                        <button
                          type="button"
                          className={`search-mode-btn${searchPanelMode === 'facets' ? ' is-active' : ''}`}
                          aria-label="点选作品类型与 CV 标签"
                          title="点选作品类型与 CV 标签"
                          aria-pressed={searchPanelMode === 'facets'}
                          onMouseDown={event => event.preventDefault()}
                          onClick={toggleFacetsPanel}
                        >
                          <Tags size={15} />
                          {(searchPanelMode === 'facets' ? draftCount : appliedFacetCount) > 0 && (
                            <span className="search-mode-badge">
                              {searchPanelMode === 'facets' ? draftCount : appliedFacetCount}
                            </span>
                          )}
                        </button>
                      )}
                    </div>
                    {searchPanelMode === 'history' && recentSearches.length > 0 && (
                      <button
                        type="button"
                        className="search-history-icon"
                        aria-label="清空搜索记录"
                        title="清空搜索记录"
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => setRecentSearches([])}
                      >
                        <Trash2 size={15} />
                      </button>
                    )}
                  </div>
                  {searchPanelMode === 'history' ? (
                    searchSuggestions.length > 0 && (
                      <div className="search-history-list">
                        {searchSuggestions.map(term => (
                          <div key={term} className="search-history-row" role="option" aria-selected={false}>
                            <button
                              type="button"
                              className="search-history-pick"
                              onMouseDown={event => event.preventDefault()}
                              onClick={() => {
                                resetLibraryScroll();
                                setQuery(term);
                                recordRecentSearch(term);
                                setSearchOpen(false);
                                setSearchPanelMode('history');
                                searchInputRef.current?.blur();
                              }}
                            >
                              <Clock3 size={14} />
                              <span>{term}</span>
                            </button>
                            <button
                              type="button"
                              className="search-history-icon"
                              aria-label={`删除搜索记录 ${term}`}
                              title="删除"
                              onMouseDown={event => event.preventDefault()}
                              onClick={() => setRecentSearches(prev => removeRecentSearch(prev, term))}
                            >
                              <X size={15} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )
                  ) : (
                    <>
                      <div className="search-facets-body">
                        {facetCatalog.tags.length > 0 && (
                          <section className="search-facet-section is-tag" aria-label="作品类型标签">
                            <div className="search-facet-head">
                              <span className="search-facet-label" title="作品类型标签" aria-label="作品类型标签">
                                <Tag size={13} />
                              </span>
                              <span className="search-facet-count">{visibleTagFacets.length}</span>
                            </div>
                            {visibleTagFacets.length > 0 && (
                              <div className="search-facet-chips">
                                {visibleTagFacets.map(item => {
                                  const isSelected = hasFacetValue(draftFilter.tags, item.value);
                                  return (
                                    <button
                                      key={`tag:${item.value}`}
                                      type="button"
                                      className={`search-facet-chip is-tag${isSelected ? ' is-selected' : ''}`}
                                      aria-pressed={isSelected}
                                      onMouseDown={event => event.preventDefault()}
                                      onClick={() => toggleDraftFacet('tag', item.value)}
                                    >
                                      <span>{item.value}</span>
                                      <small>{item.count}</small>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </section>
                        )}
                        {facetCatalog.cvs.length > 0 && (
                          <section className="search-facet-section is-cv" aria-label="CV">
                            <div className="search-facet-head">
                              <span className="search-facet-label" title="CV" aria-label="CV">
                                <Mic size={13} />
                              </span>
                              <span className="search-facet-count">{visibleCvFacets.length}</span>
                            </div>
                            {visibleCvFacets.length > 0 && (
                              <div className="search-facet-chips">
                                {visibleCvFacets.map(item => {
                                  const isSelected = hasFacetValue(draftFilter.cvs, item.value);
                                  return (
                                    <button
                                      key={`cv:${item.value}`}
                                      type="button"
                                      className={`search-facet-chip is-cv${isSelected ? ' is-selected' : ''}`}
                                      aria-pressed={isSelected}
                                      onMouseDown={event => event.preventDefault()}
                                      onClick={() => toggleDraftFacet('cv', item.value)}
                                    >
                                      <span>{item.value}</span>
                                      <small>{item.count}</small>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </section>
                        )}
                        {visibleTagFacets.length === 0 && visibleCvFacets.length === 0 && (
                          <div className="search-facets-empty" aria-label="无匹配标签">
                            <Search size={18} />
                          </div>
                        )}
                      </div>
                      <div className="search-facets-footer">
                        <div className="search-facets-summary">
                          {draftFilter.tags.length > 0 && (
                            <span title="已选作品类型标签"><Tag size={12} />{draftFilter.tags.length}</span>
                          )}
                          {draftFilter.cvs.length > 0 && (
                            <span title="已选 CV"><Mic size={12} />{draftFilter.cvs.length}</span>
                          )}
                        </div>
                        <div className="search-facets-actions">
                          <button
                            type="button"
                            className="search-facets-reset"
                            aria-label="清空已选标签"
                            title="清空已选标签"
                            disabled={draftCount === 0}
                            onMouseDown={event => event.preventDefault()}
                            onClick={clearDraftFilter}
                          >
                            <RotateCcw size={15} />
                          </button>
                          <button
                            type="button"
                            className="search-facets-confirm"
                            aria-label="确认搜索"
                            title="确认搜索"
                            disabled={draftCount === 0 && appliedFacetCount === 0 && !query.trim()}
                            onMouseDown={event => event.preventDefault()}
                            onClick={commitFacetSearch}
                          >
                            <Search size={15} />
                            {draftCount > 0 && <span>{draftCount}</span>}
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}
            </form>
            <button ref={playlistTrigger} className="playlist-trigger" aria-label="浏览播放列表" title="浏览播放列表" aria-expanded={playlistDrawerOpen} onClick={() => { setPlaylistError(''); setPlaylistDrawerOpen(true); }}>
              <ListMusic size={22} />
            </button>
          </header>

          <section className="page-intro">
            <h1>{title}</h1>
            <p>{library ? `${filteredWorks.length} 部作品` : '正在读取音声库'}</p>
          </section>

          <div className="library-controls-bar">
            <div className="format-chips" role="group" aria-label="格式筛选">
              {FORMAT_FILTERS.map(fmt => (
                <button
                  key={fmt}
                  type="button"
                  className={formatFilter === fmt ? 'selected' : ''}
                  aria-pressed={formatFilter === fmt}
                  onClick={() => { resetLibraryScroll(); setFormatFilter(fmt); }}
                >
                  {fmt === 'all' ? '全部' : fmt}
                </button>
              ))}
            </div>
            <div className="library-icon-actions">
              <button type="button" className={`icon-chip-btn sort-chip-btn ${sortMode !== 'added' && sortMode !== 'playlist' ? 'has-custom-sort' : ''}`} aria-label={`切换排序：当前${sortLabel}`} title={`排序：${sortLabel}`} onClick={cycleSort}>
                {sortMode === 'title' ? <ArrowDownAZ size={17} />
                  : sortMode === 'recent' ? <Clock3 size={16} />
                    : sortMode === 'rj-asc' || sortMode === 'rj-desc' ? <Hash size={16} />
                      : sortMode === 'release-desc' || sortMode === 'release-asc' ? <Calendar size={16} />
                        : sortMode === 'playlist' ? <ListOrdered size={17} />
                          : <ArrowDownWideNarrow size={17} />}
                {sortMeta.direction && sortMode !== 'added' && sortMode !== 'title' && (
                  <span className="sort-dir-badge" aria-hidden="true">
                    {sortMeta.direction === 'asc' ? <ArrowUp size={9} strokeWidth={2.75} /> : <ArrowDown size={9} strokeWidth={2.75} />}
                  </span>
                )}
              </button>
              {librarySource === 'local' && (
                <>
                  <button type="button" className="icon-chip-btn" aria-label="添加本地文件夹" title="添加本地文件夹" onClick={() => void pickLocalFolder()}>
                    <FolderPlus size={17} />
                  </button>
                  <button type="button" className={`icon-chip-btn ${batchSyncing ? 'active' : ''}`} aria-label={currentRoot ? '批量匹配当前文件夹 DLsite 资料' : '批量匹配 DLsite 资料'} title={currentRoot ? '批量匹配当前文件夹 DLsite 资料' : '批量匹配 DLsite 资料'} disabled={batchSyncing || !(currentRootWorkIds ? currentRootWorkIds.length : library?.works.length)} onClick={() => void startBatchSync(currentRootWorkIds ?? undefined, false)}>
                    {batchSyncing ? <LoaderCircle size={17} className="spin" /> : <Sparkles size={17} />}
                  </button>
                  <button type="button" className={`icon-chip-btn ${selectMode ? 'active' : ''}`} aria-label={selectMode ? '退出多选' : '多选作品'} title={selectMode ? '退出多选' : '多选作品'} onClick={() => { setSelectMode(v => !v); setSelectedWorkIds(new Set()); }}>
                    <ListChecks size={17} />
                  </button>
                </>
              )}
            </div>
          </div>

          {librarySource === 'local' && (batchSyncing || batchSummary) && (
            <div className={`batch-banner ${!batchSyncing && batchFailures.length > 0 ? 'has-failures' : ''}`} role={!batchSyncing && batchFailures.length > 0 ? 'alert' : 'status'}>
              {batchSyncing ? (
                <div className="batch-progress-row">
                  <span>{batchProgress ? `${batchProgress.completed} / ${batchProgress.total} · ${batchProgress.title}` : '正在批量匹配资料…'}</span>
                  <div className="batch-progress-bar">
                    <span style={{ width: `${batchProgress && batchProgress.total > 0 ? Math.round((batchProgress.completed / batchProgress.total) * 100) : 8}%` }} />
                  </div>
                </div>
              ) : (
                <>
                  <div className="batch-summary-row">
                    <span>{batchSummary}</span>
                    <div className="batch-summary-actions">
                      {batchFailures.length > 0 && (
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={batchDetailsOpen ? '收起失败明细' : '展开失败明细'}
                          aria-expanded={batchDetailsOpen}
                          onClick={() => setBatchDetailsOpen(prev => !prev)}
                        >
                          <ChevronDown size={16} className={batchDetailsOpen ? 'is-rotated' : ''} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-button"
                        aria-label="关闭匹配摘要"
                        onClick={() => {
                          setBatchSummary('');
                          setBatchFailures([]);
                          setBatchDetailsOpen(false);
                        }}
                      >
                        <X size={16} />
                      </button>
                    </div>
                  </div>
                  {batchFailures.length > 0 && (() => {
                    const uniqueErrors = Array.from(new Set(batchFailures.map(item => item.error)));
                    return (
                      <>
                        {uniqueErrors.length === 1 && !batchDetailsOpen && (
                          <p className="batch-failure-reason">{uniqueErrors[0]}</p>
                        )}
                        {batchDetailsOpen && (
                          <ul className="batch-failure-list">
                            {batchFailures.map((item, idx) => (
                              <li key={`${item.id}-${idx}`}>
                                <strong>{item.title}</strong>
                                <span>{item.error}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </>
                    );
                  })()}
                </>
              )}
            </div>
          )}

          {libraryFilter && (
            <div className="active-filter" role="group" aria-label="已应用的筛选条件">
              <div className="active-filter-chips">
                {libraryFilter.circle && (
                  <button
                    type="button"
                    className="active-filter-chip is-circle"
                    aria-label={`移除社团筛选 ${libraryFilter.circle}`}
                    onClick={() => removeActiveFilterItem('circle', libraryFilter.circle!)}
                  >
                    <Users size={12} />
                    <span>{libraryFilter.circle}</span>
                    <X size={12} />
                  </button>
                )}
                {libraryFilter.tags.map(tag => (
                  <button
                    key={`active-tag:${tag}`}
                    type="button"
                    className="active-filter-chip is-tag"
                    aria-label={`移除标签筛选 ${tag}`}
                    onClick={() => removeActiveFilterItem('tag', tag)}
                  >
                    <Tag size={12} />
                    <span>{tag}</span>
                    <X size={12} />
                  </button>
                ))}
                {libraryFilter.cvs.map(cv => (
                  <button
                    key={`active-cv:${cv}`}
                    type="button"
                    className="active-filter-chip is-cv"
                    aria-label={`移除 CV 筛选 ${cv}`}
                    onClick={() => removeActiveFilterItem('cv', cv)}
                  >
                    <Mic size={12} />
                    <span>{cv}</span>
                    <X size={12} />
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="active-filter-clear"
                onClick={clearLibraryFilter}
                aria-label="清除筛选"
                title="清除筛选"
              >
                <X size={16} />
              </button>
            </div>
          )}

          {error && (
            <div className="inline-error" role="alert">
              <span>{error}</span>
              <button onClick={() => void refresh()}>重试</button>
            </div>
          )}

          {featuredRecentWork && (
            <button type="button" className="featured-card" onClick={() => void quickPlayWork(featuredRecentWork)} aria-label={`继续收听：${featuredRecentWork.title}`}>
              <Cover path={featuredRecentWork.coverUrl} title={featuredRecentWork.title} revision={library?.revision} />
              <div className="featured-copy">
                <small>继续收听</small>
                <strong>{featuredRecentWork.title}</strong>
                <span>{featuredRecentWork.circle || featuredRecentWork.rjId || `${featuredRecentWork.audioCount} 条音轨`}</span>
              </div>
              <span className="featured-play"><Play size={18} fill="currentColor" /></span>
            </button>
          )}

          {!library && !error && <div className="loading-state"><LoaderCircle className="spin" size={26} />正在读取音声库</div>}
          {library && filteredWorks.length === 0 && (
            <div className="empty-state">
              <Disc3 size={39} strokeWidth={1.2} />
              <h2>{libraryFilter || query || formatFilter !== 'all' ? '没有找到相关作品' : shelf === 'all' ? '音声库还没有作品' : '这里还没有作品'}</h2>
              {!libraryFilter && !query && formatFilter === 'all' && (
                <p>{currentRoot ? '该母文件夹中暂无作品。' : librarySource === 'local' ? '点击上方文件夹图标添加手机内的音声目录。' : shelf === 'all' ? '请在电脑端添加文件夹。' : '长按作品封面或进入详情页整理播放列表。'}</p>
              )}
              {librarySource === 'local' && shelf === 'all' && !hasLocalRoots && (
                <button type="button" className="icon-pill-action" aria-label="添加本地文件夹" onClick={() => void pickLocalFolder()}>
                  <FolderPlus size={18} />
                </button>
              )}
            </div>
          )}

          <LibraryCatalog
            works={filteredWorks}
            viewMode={viewMode}
            columns={columns}
            revision={library?.revision}
            selectMode={selectMode}
            selectedWorkIds={selectMode ? selectedWorkIds : EMPTY_WORK_ID_SET}
            onOpenWork={handleCatalogOpenWork}
            onLongPressWork={handleCatalogLongPress}
            onToggleSelect={toggleWorkSelection}
          />

          {library && (
            <div className="library-footer">
              <button onClick={() => void refresh()} disabled={refreshing} aria-label="刷新音声库" title="刷新音声库">
                <RotateCw size={15} className={refreshing ? 'spin' : ''} />刷新音声库
              </button>
            </div>
          )}
        </main>
      )}

      {screen === 'sources' && (
        <main className="settings-screen">
          <header className="subbar">
            <button className="icon-button" aria-label="返回" onClick={() => goToScreen(sourcesReturnScreen)}><ArrowLeft size={23} /></button>
            <span>本地目录</span>
            <button className="icon-button" aria-label="添加本地文件夹" title="添加本地文件夹" onClick={() => void pickLocalFolder()}><FolderPlus size={21} /></button>
          </header>
          <div className="settings-content">
            <div className="sources-toolbar">
              <button type="button" className="icon-chip-btn wide" aria-label="全部重新扫描" title="全部重新扫描" disabled={refreshing || !hasLocalRoots} onClick={() => void refreshSource('local', true)}>
                <RotateCw size={17} className={refreshing ? 'spin' : ''} />
              </button>
              <button type="button" className="icon-chip-btn wide" aria-label="添加本地文件夹" title="添加本地文件夹" onClick={() => void pickLocalFolder()}>
                <FolderPlus size={17} />
              </button>
            </div>
            {(localLibrary?.roots ?? []).length === 0 ? (
              <div className="empty-state">
                <FolderOpen size={38} strokeWidth={1.2} />
                <h2>暂无本地音声目录</h2>
                <p>添加一个手机文件夹，即刻扫描音频、视频、字幕和图像特典。</p>
              </div>
            ) : (
              <div className="roots-list">
                {(localLibrary?.roots ?? []).map(root => (
                  <div key={root.id} className="root-card">
                    <div className="root-info">
                      <strong>{root.name}</strong>
                      <small>{root.workCount} 部作品{root.canWrite === false ? ' · 只读' : ''}{root.error ? ` · ${root.error}` : ''}</small>
                    </div>
                    {confirmRemoveRootId === root.id ? (
                      <div className="root-confirm-actions">
                        <button type="button" className="icon-chip-btn danger" aria-label="确认移出" title="确认移出" onClick={() => void removeLocalRoot(root.id)}>
                          <Check size={16} />
                        </button>
                        <button type="button" className="icon-chip-btn" aria-label="取消移出" title="取消" onClick={() => setConfirmRemoveRootId(null)}>
                          <X size={16} />
                        </button>
                      </div>
                    ) : (
                      <button type="button" className="icon-chip-btn" aria-label={`移出目录 ${root.name}`} title="移出目录" onClick={() => setConfirmRemoveRootId(root.id)}>
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
            {(localLibrary?.ignoredWorks?.length ?? 0) > 0 && (
              <section className="ignored-works-section" aria-label="已隐藏的作品">
                <div className="ignored-works-head">
                  <strong>已隐藏的作品 ({localLibrary!.ignoredWorks!.length})</strong>
                  {localLibrary!.ignoredWorks!.length > 1 && (
                    <button
                      type="button"
                      className="icon-chip-btn"
                      aria-label="全部恢复显示"
                      title="全部恢复"
                      disabled={busy}
                      onClick={() => void handleRestoreIgnoredWorks(localLibrary!.ignoredWorks!.map(item => item.id))}
                    >
                      <RotateCcw size={16} />
                    </button>
                  )}
                </div>
                <div className="roots-list">
                  {localLibrary!.ignoredWorks!.map(item => (
                    <div key={item.id} className="root-card">
                      <div className="root-info">
                        <strong>{item.title}</strong>
                        <small>{item.rjId || '本地作品'}</small>
                      </div>
                      <button
                        type="button"
                        className="icon-chip-btn"
                        aria-label={`恢复显示 ${item.title}`}
                        title="恢复显示"
                        disabled={busy}
                        onClick={() => void handleRestoreIgnoredWorks([item.id])}
                      >
                        <RotateCcw size={16} />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}
            {error && <p className="error-box" role="alert">{error}</p>}
          </div>
        </main>
      )}

      {screen === 'settings' && (
        <main className="settings-screen">
          <header className="subbar">
            <button className="icon-button" aria-label="返回" onClick={() => goToScreen(settingsReturnScreen)}><ArrowLeft size={23} /></button>
            <span>设置</span>
            <div className="subbar-spacer" />
          </header>
          <div className="settings-content">
            <section className="settings-group" aria-labelledby="settings-source">
              <div className="settings-heading"><Smartphone size={18} /><h2 id="settings-source">音声数据源</h2></div>
              <div className="setting-options" role="group" aria-label="数据源切换">
                <button type="button" className={librarySource === 'local' ? 'selected' : ''} aria-pressed={librarySource === 'local'} aria-label="本地存储音声库" onClick={() => switchSource('local')}>
                  <Smartphone size={15} style={{ verticalAlign: '-2px', marginRight: 5 }} />本地存储
                </button>
                <button type="button" className={librarySource === 'lan' ? 'selected' : ''} aria-pressed={librarySource === 'lan'} aria-label="局域网电脑端" onClick={() => switchSource('lan')}>
                  <Wifi size={15} style={{ verticalAlign: '-2px', marginRight: 5 }} />电脑局域网
                </button>
              </div>
            </section>

            <section className="settings-group" aria-labelledby="settings-theme">
              <div className="settings-heading"><Palette size={18} /><h2 id="settings-theme">外观主题</h2></div>
              <div className="theme-grid">
                {themeOptions.map(option => (
                  <button key={option.id} className={`theme-choice ${theme === option.id ? 'selected' : ''}`} aria-pressed={theme === option.id} aria-label={`${option.mode}主题：${option.name}`} onClick={() => setTheme(option.id)}>
                    <span className="theme-swatch" style={{ background: option.swatches[0] }}><span style={{ background: option.swatches[1] }} /><i style={{ background: option.swatches[2] }} /></span>
                    <span className="theme-name">{option.name}</span>
                    {theme === option.id && <Check size={15} className="theme-check" />}
                  </button>
                ))}
              </div>
              <div className="setting-row stacked library-view-setting">
                <span>音声库视图</span>
                <div className="setting-options" role="group" aria-label="音声库视图">
                  {([1, 2, 3] as const).map(count => (
                    <button key={count} type="button" className={viewMode === 'grid' && columns === count ? 'selected' : ''} aria-pressed={viewMode === 'grid' && columns === count} onClick={() => { setViewMode('grid'); setColumns(count); }}>
                      {count === 1 ? '单栏' : count === 2 ? '双栏' : '三栏'}
                    </button>
                  ))}
                  <button type="button" className={viewMode === 'list' ? 'selected' : ''} aria-pressed={viewMode === 'list'} onClick={() => setViewMode('list')}>列表</button>
                </div>
              </div>
              <div className="setting-row stacked library-view-setting">
                <span>作品详情布局</span>
                <div className="setting-options" role="group" aria-label="作品详情布局">
                  {([['classic', '经典'], ['collapse', '折叠悬停'], ['compact', '紧凑']] as const).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={workDetailMode === val ? 'selected' : ''}
                      aria-pressed={workDetailMode === val}
                      onClick={() => setWorkDetailMode(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </section>

            <section className="settings-group" aria-labelledby="settings-playback">
              <div className="settings-heading"><Music2 size={18} /><h2 id="settings-playback">播放</h2></div>
              <div className="setting-row stacked">
                <span>播放模式</span>
                <div className="setting-options" role="group" aria-label="播放模式">
                  {['顺序播放', '单曲循环', '列表循环'].map((label, index) => (
                    <button key={label} className={repeatMode === index ? 'selected' : ''} aria-pressed={repeatMode === index} onClick={() => control('repeat', index)}>{label}</button>
                  ))}
                </div>
              </div>
              <div className="setting-row">
                <span>随机播放</span>
                <button type="button" className={`icon-chip-btn ${shuffleEnabled ? 'active' : ''}`} aria-label="切换随机播放" aria-pressed={shuffleEnabled} onClick={() => control('shuffle', shuffleEnabled ? 0 : 1)}>
                  <Shuffle size={17} />
                </button>
              </div>
              {Capacitor.isNativePlatform() && (
                <>
                  <div className="setting-row">
                    <span>桌面悬浮歌词</span>
                    <div className="library-icon-actions">
                      {floatingLyrics.enabled && floatingLyrics.locked && (
                        <button type="button" className="icon-chip-btn" aria-label="解锁桌面悬浮歌词" title="解锁桌面悬浮歌词" onClick={() => void unlockFloatingLyrics()}>
                          <LockOpen size={17} />
                        </button>
                      )}
                      <button type="button" className={`icon-chip-btn ${floatingLyrics.enabled ? 'active' : ''}`} aria-label={floatingLyrics.enabled ? '关闭桌面悬浮歌词' : '开启桌面悬浮歌词'} aria-pressed={floatingLyrics.enabled} onClick={() => void toggleFloatingLyrics()}>
                        <Captions size={17} />
                      </button>
                    </div>
                  </div>
                  <div className="setting-row stacked">
                    <span>悬浮歌词双行显示</span>
                    <div className="setting-options" role="group" aria-label="悬浮歌词双行显示">
                      <button
                        type="button"
                        className={(floatingLyrics.compactContext ?? 'next') === 'next' ? 'selected' : ''}
                        aria-pressed={(floatingLyrics.compactContext ?? 'next') === 'next'}
                        onClick={() => void setFloatingLyricsContext('next')}
                      >
                        当前 + 下句
                      </button>
                      <button
                        type="button"
                        className={floatingLyrics.compactContext === 'prev' ? 'selected' : ''}
                        aria-pressed={floatingLyrics.compactContext === 'prev'}
                        onClick={() => void setFloatingLyricsContext('prev')}
                      >
                        上句 + 当前
                      </button>
                    </div>
                  </div>
                  <div className="setting-row">
                    <span>后台持续运行保护</span>
                    <button type="button" className={`icon-chip-btn ${floatingLyrics.ignoringBatteryOptimizations ? 'active' : ''}`} aria-label={floatingLyrics.ignoringBatteryOptimizations ? '已启用后台持续运行保护' : '允许后台无限制运行'} title={floatingLyrics.ignoringBatteryOptimizations ? '已开启后台无限制运行' : '点击开启后台无限制运行'} onClick={() => void requestKeepAliveExemption()}>
                      {floatingLyrics.ignoringBatteryOptimizations ? <Check size={17} /> : <Shield size={17} />}
                    </button>
                  </div>
                </>
              )}
              <div className="setting-row stacked">
                <span>播放速度</span>
                <div className="setting-options speed-wrap" role="group" aria-label="播放速度">
                  {SPEEDS.map(value => (
                    <button key={value} className={Math.abs(activePlaybackSpeed - value) < 0.01 ? 'selected' : ''} aria-pressed={Math.abs(activePlaybackSpeed - value) < 0.01} onClick={() => { if (!playback.video) setSpeed(value); if (playback.entryId) void control('speed', value); }}>{value}×</button>
                  ))}
                </div>
              </div>
            </section>

            <section className="settings-group" aria-labelledby="settings-local">
              <div className="settings-heading"><FolderOpen size={18} /><h2 id="settings-local">本地音声库</h2></div>
              <button type="button" className="connect-action" onClick={() => openSources('settings')}>
                <FolderOpen size={18} />管理本地目录 ({localLibrary?.roots?.length ?? 0})<ChevronRight size={17} />
              </button>
              <div className="setting-row stacked">
                <span>DLsite 资料语言</span>
                <div className="setting-options" role="group" aria-label="DLsite 资料语言">
                  {LOCALE_OPTIONS.map(opt => (
                    <button key={opt.value} type="button" className={localSettings.scraperLocale === opt.value ? 'selected' : ''} onClick={() => void updateLocalSetting({ scraperLocale: opt.value })}>
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="setting-row stacked">
                <span>批量抓取间隔</span>
                <div className="setting-options" role="group" aria-label="批量抓取间隔">
                  {[0, 300, 500, 1000].map(ms => (
                    <button key={ms} type="button" className={localSettings.scraperSleepIntervalMs === ms ? 'selected' : ''} onClick={() => void updateLocalSetting({ scraperSleepIntervalMs: ms })}>
                      {ms === 0 ? '无等待' : `${ms}ms`}
                    </button>
                  ))}
                </div>
              </div>
              <div className="setting-row">
                <span>元数据本地缓存</span>
                <button
                  type="button"
                  className="icon-chip-btn"
                  aria-label="清空元数据缓存"
                  title="清空元数据缓存"
                  disabled={clearingCache}
                  onClick={() => {
                    if (clearingCache) return;
                    setClearingCache(true);
                    void native.localClearMetadataCache()
                      .then(() => { clearImageCache(); setError(''); showToast('已清空元数据缓存'); })
                      .catch(failure => setError(errorMessage(failure)))
                      .finally(() => setClearingCache(false));
                  }}
                >
                  {clearingCache ? <LoaderCircle size={17} className="spin" /> : <Trash2 size={17} />}
                </button>
              </div>
              <div className="setting-row">
                <span>作品移动指纹缓存</span>
                <button
                  type="button"
                  className="icon-chip-btn"
                  aria-label="清理指纹缓存"
                  title="清理指纹缓存"
                  disabled={clearingFingerprintCache}
                  onClick={() => {
                    if (clearingFingerprintCache) return;
                    setClearingFingerprintCache(true);
                    void native.localClearFingerprintCache()
                      .then(() => { setError(''); showToast('已清理作品移动指纹缓存'); })
                      .catch(failure => setError(errorMessage(failure)))
                      .finally(() => setClearingFingerprintCache(false));
                  }}
                >
                  {clearingFingerprintCache ? <LoaderCircle size={17} className="spin" /> : <Trash2 size={17} />}
                </button>
              </div>
            </section>

            <section className="settings-group" aria-labelledby="settings-connection">
              <div className="settings-heading"><Wifi size={18} /><h2 id="settings-connection">电脑连接</h2></div>
              <div className="connection-summary">
                <span className={`connection-dot ${online ? 'online' : ''}`} />
                <div><strong>{pairing ? online ? '已连接' : '已配对' : '尚未连接'}</strong>{pairing && <small>{pairing.host}:{pairing.port}</small>}</div>
              </div>
              {pairing ? (
                <>
                  <div className="setting-row">
                    <span>电脑实时字幕</span>
                    <button
                      type="button"
                      className={`icon-chip-btn ${liveSubEnabled ? 'active' : ''}`}
                      aria-label={liveSubEnabled ? '关闭电脑实时字幕' : '开启电脑实时字幕'}
                      title={liveSubEnabled ? '关闭电脑实时字幕' : '开启电脑实时字幕'}
                      aria-pressed={liveSubEnabled}
                      onClick={toggleMobileLiveSubtitles}
                    >
                      <AudioLines size={17} />
                    </button>
                  </div>
                  <div className="connection-actions">
                    <button onClick={() => void refreshSource('lan')} disabled={refreshing}><RotateCw size={17} className={refreshing ? 'spin' : ''} />刷新电脑音声库</button>
                    <button onClick={() => { setError(''); goToScreen('connection'); }}><ScanLine size={17} />重新扫码</button>
                    <button className="destructive" onClick={() => void disconnect().catch(failure => setError(errorMessage(failure)))}><Unplug size={17} />断开这台电脑</button>
                  </div>
                </>
              ) : (
                <button className="connect-action" onClick={() => goToScreen('connection')}><ScanLine size={18} />连接电脑<ChevronRight size={17} /></button>
              )}
              {error && <p className="error-box" role="alert">{error}</p>}
            </section>

            {Capacitor.isNativePlatform() && <UpdateSettings
              state={updateState}
              version={appVersion}
              checkError={updateCheckError}
              autoCheck={autoCheckUpdates}
              onToggle={() => {
                updateCheckEpoch.current += 1;
                lastUpdateCheck.current = 0;
                lastUpdateCheckSucceeded.current = false;
                lastUpdateCheckFailedAt.current = 0;
                setAutoCheckUpdates(prev => !prev);
              }}
              onCheck={() => void manualCheckUpdate()}
              onView={() => setUpdateSheetOpen(true)}
            />}

            <footer className="settings-version">
              <span>音境 · おんきょう / OnKyou</span>
              <span className="settings-version-sep" aria-hidden="true">·</span>
              <span>版本 {updateState?.currentVersion || appVersion}</span>
              <span className="settings-version-sep" aria-hidden="true">·</span>
              <a className="creator-link" href={CREATOR_URL} onClick={event => {
                event.preventDefault();
                if (Capacitor.isNativePlatform()) void native.openCreatorProfile().catch(failure => setError(errorMessage(failure)));
                else window.open(CREATOR_URL, '_blank', 'noopener,noreferrer');
              }}>AI-driven by Taketo</a>
            </footer>
          </div>
        </main>
      )}

      {screen === 'work' && (
        <main className={`work-screen mode-${workDetailMode}`} ref={workScreenRef}>
          {work ? (
            <>
              <WorkDetailHeader
                mode={workDetailMode}
                work={work}
                revision={library?.revision}
                librarySource={librarySource}
                screenRef={workScreenRef}
                workEditorOpen={workEditorOpen}
                layoutDeps={`${workDetailMode}:${work.id}:${entries.length}:${expanded.size}:${workTab}:${workEditorOpen}:${work.tags?.length ?? 0}:${work.cvs?.length ?? 0}:${work.description?.length ?? 0}`}
                onBack={() => goToScreen('library')}
                onPickCover={() => void pickLocalWorkCover()}
                subbarDockActionsSlot={
                  <>
                    {librarySource === 'local' && (
                      <button
                        type="button"
                        className={`work-subbar-action ${work.favorite ? 'active' : ''}`}
                        aria-label={work.favorite ? '取消收藏' : '收藏'}
                        title={work.favorite ? '取消收藏' : '收藏'}
                        onClick={() => void toggleWorkFavorite(work)}
                      >
                        <Heart size={16} fill={work.favorite ? 'currentColor' : 'none'} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="work-subbar-action"
                      aria-label="加入播放列表"
                      title="加入播放列表"
                      onClick={() => { setPlaylistError(''); setPlaylistSheetTarget([work.id]); }}
                    >
                      <ListPlus size={17} />
                    </button>
                    {work.rjId && /^(?:RJ|BJ|VJ)\d{6,10}$/i.test(work.rjId) && (
                      <button
                        type="button"
                        className="work-subbar-action"
                        aria-label={`在 DLsite 打开 ${work.rjId}`}
                        title="打开 DLsite 页面"
                        onClick={() => {
                          const code = work.rjId!.trim().toUpperCase();
                          const url = `https://www.dlsite.com/maniax/work/=/product_id/${code}.html`;
                          if (Capacitor.isNativePlatform()) void native.openExternalUrl({ url }).catch(e => setWorkError(errorMessage(e)));
                          else window.open(url, '_blank', 'noopener,noreferrer');
                        }}
                      >
                        <ExternalLink size={16} />
                      </button>
                    )}
                  </>
                }
                compactActionsSlot={
                  <>
                    {librarySource === 'local' && (
                      <button
                        type="button"
                        className={`work-subbar-action ${work.favorite ? 'active' : ''}`}
                        aria-label={work.favorite ? '取消收藏' : '收藏'}
                        title={work.favorite ? '取消收藏' : '收藏'}
                        onClick={() => void toggleWorkFavorite(work)}
                      >
                        <Heart size={16} fill={work.favorite ? 'currentColor' : 'none'} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="work-subbar-action"
                      aria-label="加入播放列表"
                      title="加入播放列表"
                      onClick={() => { setPlaylistError(''); setPlaylistSheetTarget([work.id]); }}
                    >
                      <ListPlus size={17} />
                    </button>
                    {librarySource === 'local' && (
                      <button
                        type="button"
                        className="work-subbar-action"
                        aria-label="编辑与匹配资料"
                        title="编辑与匹配资料"
                        onClick={() => { setWorkError(''); syncEditorFields(work); setWorkEditorOpen(v => !v); }}
                      >
                        <Pencil size={16} />
                      </button>
                    )}
                    {work.rjId && /^(?:RJ|BJ|VJ)\d{6,10}$/i.test(work.rjId) && (
                      <button
                        type="button"
                        className="work-subbar-action"
                        aria-label={`在 DLsite 打开 ${work.rjId}`}
                        title="打开 DLsite 页面"
                        onClick={() => {
                          const code = work.rjId!.trim().toUpperCase();
                          const url = `https://www.dlsite.com/maniax/work/=/product_id/${code}.html`;
                          if (Capacitor.isNativePlatform()) void native.openExternalUrl({ url }).catch(e => setWorkError(errorMessage(e)));
                          else window.open(url, '_blank', 'noopener,noreferrer');
                        }}
                      >
                        <ExternalLink size={16} />
                      </button>
                    )}
                  </>
                }
                compactPillsSlot={
                  <>
                    {work.tags?.map(tag => (
                      <LongPressButton key={`tag-${tag}`} type="button" className="ref-pill is-tag" onLongPress={() => copyCredit('tag', tag)} onClick={() => filterLibrary('tag', tag)} aria-label={`按标签筛选：${tag}（长按复制）`}>{tag}</LongPressButton>
                    ))}
                    {work.ageCategory && <span className="ref-pill is-age">{work.ageCategory}</span>}
                    {work.audioCount > 0 && <span className="ref-pill is-meta">{work.audioCount} 轨</span>}
                    {work.videoCount > 0 && <span className="ref-pill is-meta">{work.videoCount} 视频</span>}
                    {work.seriesName && <span className="ref-pill is-meta">{work.seriesName}</span>}
                    {work.makerId && <span className="ref-pill is-meta">{work.makerId}</span>}
                    {work.favorite && <span className="ref-pill is-meta is-fav"><Heart size={10} fill="currentColor" /></span>}
                    {work.circle && (
                      <LongPressButton type="button" className="ref-pill is-circle" onLongPress={() => copyCredit('circle', work.circle)} onClick={() => filterLibrary('circle', work.circle)} aria-label={`按社团筛选：${work.circle}（长按复制）`}>{work.circle}</LongPressButton>
                    )}
                    {work.cvs?.map(cv => (
                      <LongPressButton key={`cv-${cv}`} type="button" className="ref-pill is-cv" onLongPress={() => copyCredit('cv', cv)} onClick={() => filterLibrary('cv', cv)} aria-label={`按声优筛选：${cv}（长按复制）`}>{cv}</LongPressButton>
                    ))}
                  </>
                }
                actionBarSlot={
                  <div className="work-action-bar" role="toolbar" aria-label="作品操作">
                    {librarySource === 'local' && (
                      <button type="button" className={`work-action-btn ${work.favorite ? 'active' : ''}`} aria-label={work.favorite ? '取消收藏' : '收藏'} title={work.favorite ? '取消收藏' : '收藏'} onClick={() => void toggleWorkFavorite(work)}>
                        <Heart size={19} fill={work.favorite ? 'currentColor' : 'none'} />
                      </button>
                    )}
                    <button type="button" className="work-action-btn" aria-label="加入播放列表" title="加入播放列表" onClick={() => { setPlaylistError(''); setPlaylistSheetTarget([work.id]); }}>
                      <ListPlus size={19} />
                    </button>
                    {librarySource === 'local' && (
                      <button type="button" className="work-action-btn" aria-label="编辑与匹配资料" title="编辑与匹配资料" onClick={() => { setWorkError(''); syncEditorFields(work); setWorkEditorOpen(v => !v); }}>
                        <Pencil size={18} />
                      </button>
                    )}
                    {work.rjId && /^(?:RJ|BJ|VJ)\d{6,10}$/i.test(work.rjId) && (
                      <button
                        type="button"
                        className="work-action-btn"
                        aria-label={`在 DLsite 打开 ${work.rjId}`}
                        title="打开 DLsite 页面"
                        onClick={() => {
                          const code = work.rjId!.trim().toUpperCase();
                          const url = `https://www.dlsite.com/maniax/work/=/product_id/${code}.html`;
                          if (Capacitor.isNativePlatform()) void native.openExternalUrl({ url }).catch(e => setWorkError(errorMessage(e)));
                          else window.open(url, '_blank', 'noopener,noreferrer');
                        }}
                      >
                        <ExternalLink size={18} />
                      </button>
                    )}
                  </div>
                }
                creditsSlot={
                  <div className="work-credits" aria-label="作品社团与声优">
                    {work.circle
                      ? <LongPressButton type="button" className="credit-chip circle" onLongPress={() => copyCredit('circle', work.circle)} onClick={() => filterLibrary('circle', work.circle)} aria-label={`按社团筛选：${work.circle}（长按复制）`}><span className="credit-chip-kind">社团</span><span className="credit-chip-value">{work.circle}</span></LongPressButton>
                      : <span className="credit-fallback">{work.rjId || '未知社团'}</span>}
                    {work.cvs?.map(cv => (
                      <LongPressButton key={cv} type="button" className="credit-chip cv" onLongPress={() => copyCredit('cv', cv)} onClick={() => filterLibrary('cv', cv)} aria-label={`按声优筛选：${cv}（长按复制）`}><span className="credit-chip-kind">CV</span><span className="credit-chip-value">{cv}</span></LongPressButton>
                    ))}
                  </div>
                }
                metaSlot={
                  <div className="work-meta">
                    <span>{work.audioCount} 条音轨</span>
                    {work.videoCount > 0 && <span>{work.videoCount} 个视频</span>}
                    {work.rjId && <span>{work.rjId}</span>}
                    {work.ageCategory && <span>{work.ageCategory}</span>}
                    {work.releaseDate && <span>{work.releaseDate}</span>}
                    {work.seriesName && <span>{work.seriesName}</span>}
                    {work.makerId && <span>{work.makerId}</span>}
                    {work.favorite && <span><Heart size={13} fill="currentColor" />已收藏</span>}
                  </div>
                }
                tagsSlot={
                  work.tags?.length > 0 ? (
                    <div className="work-tags" aria-label="ジャンル标签">
                      {work.tags.map(tag => <LongPressButton key={tag} type="button" onLongPress={() => copyCredit('tag', tag)} onClick={() => filterLibrary('tag', tag)} aria-label={`按标签筛选：${tag}（长按复制）`}>#{tag}</LongPressButton>)}
                    </div>
                  ) : null
                }
                descriptionSlot={work.description ? <p className="work-desc">{work.description}</p> : null}
                editorSlot={
                  <div className="work-editor-card">
                    <div className="work-editor-rj-row">
                      <input type="text" value={editRjId} onChange={e => { setEditRjId(e.target.value); setWorkError(''); }} placeholder="RJ / BJ / VJ 编号" />
                      <button type="button" className="icon-chip-btn active" aria-label="从 DLsite 匹配" title="从 DLsite 匹配" disabled={workSyncing} onClick={() => void syncSingleWork()}>
                        {workSyncing ? <LoaderCircle size={17} className="spin" /> : <Sparkles size={17} />}
                      </button>
                    </div>
                    <input type="text" value={editTitle} onChange={e => setEditTitle(e.target.value)} placeholder="作品标题" />
                    <input type="text" value={editCircle} onChange={e => setEditCircle(e.target.value)} placeholder="社团名称" />
                    <input type="text" value={editCvs} onChange={e => setEditCvs(e.target.value)} placeholder="声优（逗号分隔）" />
                    <input type="text" value={editTags} onChange={e => setEditTags(e.target.value)} placeholder="标签（逗号分隔）" />
                    <textarea rows={3} value={editDesc} onChange={e => setEditDesc(e.target.value)} placeholder="作品简介" />
                    <div className="work-editor-actions">
                      <button type="button" className="icon-chip-btn" aria-label="取消编辑" disabled={workSyncing} onClick={() => { setWorkError(''); setWorkEditorOpen(false); }}>
                        <X size={17} />
                      </button>
                      <button type="button" className="icon-chip-btn active" aria-label="保存修改" disabled={workSyncing} onClick={() => void saveWorkEdits()}>
                        <Check size={17} />
                      </button>
                    </div>
                    {(workError || ((work.metadataStatus === 'failed' || work.metadataStatus === 'missing') && work.metadataError)) && (
                      <p className="error-box" role="alert">{workError || work.metadataError}</p>
                    )}
                  </div>
                }
              />

              <section className="track-section">
                <div className="section-heading">
                  <h2>音轨与文件夹</h2>
                  <span>{imageEntries.length > 0 ? `${audioEntries.length + entries.filter(entry => entry.type === 'video').length} 媒体 · ${imageEntries.length} 图` : `${audioEntries.length + entries.filter(entry => entry.type === 'video').length} 项`}</span>
                </div>
                {imageEntries.length > 0 && (
                  <div className="work-tabs" role="tablist" aria-label="作品内容分类">
                    <button type="button" role="tab" aria-selected={workTab === 'files'} className={workTab === 'files' ? 'selected' : ''} onClick={() => setWorkTab('files')}>目录</button>
                    <button type="button" role="tab" aria-selected={workTab === 'images'} className={workTab === 'images' ? 'selected' : ''} onClick={() => setWorkTab('images')}>图片 ({imageEntries.length})</button>
                  </div>
                )}
                {!workEditorOpen && (workError || ((work.metadataStatus === 'failed' || work.metadataStatus === 'missing') && work.metadataError)) && (
                  <p className="error-box" role="alert">{workError || work.metadataError}</p>
                )}
                {entries.length ? (workTab === 'images' && imageEntries.length > 0 ? (
                  <div className="work-image-grid">
                    {imageEntries.map((item, idx) => (
                      <FilePeekTrigger
                        key={item.id}
                        peek={{ id: `img:${item.id}`, name: item.name, kind: 'image', extension: item.extension, size: item.size, parent: item.parent }}
                        activePeekId={filePeek?.id ?? null}
                        onPeekStart={setFilePeek}
                        onPeekEnd={endFilePeek}
                        className="work-image-card"
                        onClick={() => setLightboxIndex(idx)}
                      >
                        <Cover path={`${item.url}/thumb`} title={item.name} fallback="image" revision={library?.revision} />
                        <span>{item.name}</span>
                      </FilePeekTrigger>
                    ))}
                  </div>
                ) : <div className="track-tree">{renderTree()}</div>) : !workError && <div className="loading-state"><LoaderCircle className="spin" size={25} />正在读取目录</div>}
              </section>
            </>
          ) : (
            <header className="subbar work-subbar">
              <button className="icon-button" aria-label="返回音声库" onClick={() => goToScreen('library')}><ArrowLeft size={23} /></button>
              <span className="work-subbar-title">作品详情</span>
              <div className="subbar-spacer" />
            </header>
          )}
        </main>
      )}

      {screen === 'player' && (
        <main className={`player-screen ${subtitleOpen ? 'has-subtitle' : ''}`}>
          <header className="subbar">
            <button className="icon-button" aria-label="收起播放器" onClick={() => { setSubtitleOpen(false); goToScreen(playerReturnScreen); }}><ChevronDown size={26} /></button>
            <span>{playback.video ? '听视频' : '正在播放'}</span>
            <div className="subbar-actions">
              {playback.video && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="返回视频画面"
                  title="返回视频画面"
                  onClick={() => void control('showVideo')}
                >
                  <Video size={20} />
                </button>
              )}
              {currentPlayerWork && activePlaybackSource === 'local' && (
                <button type="button" className="icon-button" aria-label={currentPlayerWork.favorite ? '取消收藏' : '收藏'} title={currentPlayerWork.favorite ? '取消收藏' : '收藏'} onClick={() => void toggleWorkFavorite(currentPlayerWork, activePlaybackSource)}>
                  <Heart size={20} fill={currentPlayerWork.favorite ? 'currentColor' : 'none'} />
                </button>
              )}
            </div>
          </header>

          <div className={`player-art ${subtitleOpen ? 'is-subtitle' : ''}`}>
            {subtitleOpen ? (
              <SubtitleView
                subtitles={displaySubtitles}
                selectedId={selectedSubtitleId}
                content={displaySubtitleContent}
                loading={subtitleListLoading || subtitleContentLoading}
                error={subtitleError}
                positionMs={seekPosition ?? playback.positionMs}
                trackKey={currentTrackKey}
                liveState={liveSubtitleViewState}
                onSelectSubtitle={id => {
                  if (id !== selectedSubtitleId && id !== LIVE_ASR_SUBTITLE_ID) setSubtitleContent(null);
                  if (id === LIVE_ASR_SUBTITLE_ID && !liveSubEnabledRef.current) {
                    setLiveSubEnabled(true);
                    writeMobileLiveSubtitlesEnabled(true);
                  }
                  setSelectedSubtitleId(id);
                }}
                onRetry={() => {
                  if (selectedSubtitleId === LIVE_ASR_SUBTITLE_ID) {
                    triggerLiveSubtitles();
                  } else if (!selectedSubtitleId) {
                    if (playback.workId && playback.entryId) subtitleListCache.current.delete(`${activePlaybackSource}:${playback.workId}:${playback.entryId}`);
                    setSubtitleListReloadKey(key => key + 1);
                  } else {
                    if (playback.workId) subtitleContentCache.current.delete(`${activePlaybackSource}:${playback.workId}:${selectedSubtitleId}`);
                    setSubtitleContentReloadKey(key => key + 1);
                  }
                }}
                onSeek={handlePlayerSeek}
                onExit={() => setSubtitleOpen(false)}
              />
            ) : (
              <>
                <button className="art-seek" aria-label="后退十五秒" onClick={() => handlePlayerSeek(Math.max(0, playback.positionMs - 15000))}><RotateCcw size={24} /><span>15</span></button>
                <button type="button" className="player-cover-trigger" aria-label="查看滚动字幕" onClick={() => setSubtitleOpen(true)}>
                  <Cover path={playerCoverPath} title={playback.title} revision={activePlaybackRevision} fallback={playback.video ? 'video' : 'disc'} />
                  {trackSubtitles.some(item => item.matched) ? (
                    <span className="cover-subtitle-badge">字幕</span>
                  ) : isLanAudioTrack && selectedSubtitleId === LIVE_ASR_SUBTITLE_ID && (liveCurrentPhase === 'running' || liveCurrentPhase === 'buffering' || liveCurrentPhase === 'complete' || liveCurrentPhase === 'paused') ? (
                    <span className="cover-subtitle-badge is-live" aria-hidden="true"><AudioLines size={12} /></span>
                  ) : null}
                </button>
                <button className="art-seek" aria-label="前进十五秒" onClick={() => handlePlayerSeek(playback.durationMs > 0 ? Math.min(playback.durationMs, playback.positionMs + 15000) : playback.positionMs + 15000)}><RotateCw size={24} /><span>15</span></button>
              </>
            )}
          </div>

          <div className="player-title">
            <MarqueeText as="h1" text={playback.title || '尚未播放'} />
            {currentPlayerWork && (currentPlayerWork.circle || currentPlayerWork.cvs?.length > 0) ? (
              <div className="player-credits" aria-label="作品社团与声优">
                {currentPlayerWork.circle && <button type="button" className="credit-chip circle" onClick={() => filterLibrary('circle', currentPlayerWork.circle, activePlaybackSource)} aria-label={`按社团筛选：${currentPlayerWork.circle}`}><span className="credit-chip-kind">社团</span><span className="credit-chip-value">{currentPlayerWork.circle}</span></button>}
                {currentPlayerWork.cvs?.map(cv => <button key={cv} type="button" className="credit-chip cv" onClick={() => filterLibrary('cv', cv, activePlaybackSource)} aria-label={`按声优筛选：${cv}`}><span className="credit-chip-kind">CV</span><span className="credit-chip-value">{cv}</span></button>)}
              </div>
            ) : playback.artist ? <MarqueeText as="p" text={playback.artist} /> : <p />}
          </div>

          {error && <div className="player-error" role="alert"><span>{error}</span></div>}
          {playback.error && <div className="player-error" role="alert"><span>{playback.error}</span><button onClick={() => control('retry')}>重试播放</button></div>}

          <div className="seek-area">
            <input
              type="range"
              aria-label="播放进度"
              min="0"
              max={Math.max(1, playback.durationMs)}
              value={Math.max(0, Math.min(Math.max(1, playback.durationMs), seekPosition ?? playback.positionMs))}
              onChange={event => setSeekPosition(Number(event.target.value))}
              onPointerCancel={() => setSeekPosition(null)}
              onPointerUp={event => {
                const nextMs = Math.max(0, Math.min(Math.max(1, playback.durationMs), Number(event.currentTarget.value)));
                handlePlayerSeek(nextMs);
                setSeekPosition(null);
              }}
              onKeyUp={event => {
                if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
                  const nextMs = Math.max(0, Math.min(Math.max(1, playback.durationMs), Number(event.currentTarget.value)));
                  handlePlayerSeek(nextMs);
                  setSeekPosition(null);
                }
              }}
            />
            <div><span>{formatTime(seekPosition ?? playback.positionMs)}</span><span>{formatTime(playback.durationMs)}</span></div>
          </div>

          <div className="player-controls">
            <button
              className={`mode-control ${(playback.video ? repeatMode === 1 : Boolean(repeatMode || shuffleEnabled)) ? 'selected' : ''}`}
              aria-label={`播放模式：${modeLabel}，点击切换`}
              title={modeLabel}
              onClick={() => void cyclePlaybackMode()}
            >
              {playback.video
                ? (repeatMode === 1 ? <Repeat1 size={23} /> : <ListMusic size={23} />)
                : (shuffleEnabled ? <Shuffle size={22} /> : repeatMode === 0 ? <ListMusic size={23} /> : repeatMode === 1 ? <Repeat1 size={23} /> : <Repeat2 size={23} />)}
            </button>
            <button
              aria-label={playback.video ? '上一个视频' : '上一首'}
              disabled={playback.video && playerVideoEntries.length <= 1}
              onClick={() => playback.video ? void stepVideo(-1) : void control('previous')}
            >
              <SkipBack size={25} fill="currentColor" />
            </button>
            <button className="play-large" aria-label={playback.playing ? '暂停' : '播放'} onClick={() => control(playback.playing ? 'pause' : 'play')}>
              {playback.playing ? <Pause size={28} fill="currentColor" /> : <Play size={28} fill="currentColor" />}
            </button>
            <button
              aria-label={playback.video ? '下一个视频' : '下一首'}
              disabled={playback.video && playerVideoEntries.length <= 1}
              onClick={() => playback.video ? void stepVideo(1) : void control('next')}
            >
              <SkipForward size={25} fill="currentColor" />
            </button>
            <button className="work-control" aria-label={locatingTrack ? '正在查找所属作品' : '查看所属作品'} title="查看所属作品" onClick={viewCurrentWork} disabled={!playback.workId || locatingTrack}>
              {locatingTrack ? <LoaderCircle className="spin" size={23} /> : <Disc3 size={23} />}
            </button>
          </div>

          <div className="player-extras">
            <button
              onClick={() => {
                const idx = (SPEEDS as readonly number[]).findIndex(item => Math.abs(item - activePlaybackSpeed) < 0.01);
                const next = SPEEDS[(idx >= 0 ? idx + 1 : 2) % SPEEDS.length];
                if (!playback.video) setSpeed(next);
                void control('speed', next);
              }}
              aria-label="播放速度"
              title="切换播放速度"
            >
              {activePlaybackSpeed}×
            </button>
            <button
              type="button"
              className={`player-icon-extra ${floatingLyrics.enabled ? 'active' : ''}`}
              aria-label={floatingLyrics.enabled ? '关闭桌面歌词' : '开启桌面歌词'}
              title={floatingLyrics.enabled ? '关闭桌面歌词' : '开启桌面歌词'}
              aria-pressed={floatingLyrics.enabled}
              onClick={() => void toggleFloatingLyrics()}
            >
              <Captions size={18} />
            </button>
            {isLanAudioTrack && (
              <button
                type="button"
                className={`player-icon-extra live-asr-toggle is-${playerLiveToggleState}`}
                aria-label={playerLiveToggleLabel}
                title={playerLiveToggleLabel}
                aria-pressed={liveSubEnabled}
                onClick={toggleMobileLiveSubtitles}
              >
                <AudioLines size={18} />
                {liveSubEnabled && <span className="live-asr-dot" aria-hidden="true" />}
              </button>
            )}
            <button
              type="button"
              className="player-icon-extra"
              aria-label={playback.video ? '作品视频列表' : '播放队列'}
              title={playback.video ? '作品视频列表' : '播放队列'}
              onClick={() => setQueueSheetOpen(true)}
            >
              <ListOrdered size={17} />
            </button>
            <button
              type="button"
              className={`player-sleep-btn ${sleepMode !== 'off' || remoteShutdownPhase === 'scheduled' ? 'active' : ''}`}
              aria-label={sleepAriaLabel}
              onClick={() => { setSleepError(''); setSleepSheetOpen(true); }}
            >
              {sleepMode === 'off' && remoteShutdownPhase === 'scheduled'
                ? <Power size={14} />
                : <><Moon size={14} />{sleepShutdownPc && <Power size={12} />}</>}
              <span>{sleepLabel}</span>
            </button>
          </div>
        </main>
      )}

      {screen === 'connection' && canReturnLibrary && (
        <button className="connection-back" onClick={() => goToScreen('library')}><X size={18} />返回音声库</button>
      )}

      {selectMode && screen === 'library' && (
        <div className="multiselect-bar" role="toolbar" aria-label="批量操作">
          <button type="button" aria-label="全选当前列表" title="全选" disabled={busy || batchSyncing} onClick={() => setSelectedWorkIds(new Set(filteredWorks.map(w => w.id)))}>
            <CheckCheck size={19} />
          </button>
          <button type="button" aria-label="批量收藏" title="批量收藏" disabled={selectedWorkIds.size === 0 || busy} onClick={() => void handleBulkFavorite(true)}>
            <Heart size={19} fill="currentColor" />
          </button>
          <button type="button" aria-label="批量加入播放列表" title="批量加入播放列表" disabled={selectedWorkIds.size === 0 || busy} onClick={() => { setPlaylistError(''); setPlaylistSheetTarget([...selectedWorkIds]); }}>
            <ListPlus size={19} />
          </button>
          <button type="button" aria-label="批量匹配所选资料" title="批量匹配所选资料" disabled={selectedWorkIds.size === 0 || busy || batchSyncing} onClick={() => void startBatchSync([...selectedWorkIds], true)}>
            <Sparkles size={19} />
          </button>
          {librarySource === 'local' && (
            <>
              <button type="button" aria-label="隐藏所选作品（不删除源文件）" title="隐藏所选（不删除源文件）" disabled={selectedWorkIds.size === 0 || busy} onClick={() => void handleBulkRemoveWorks()}>
                <EyeOff size={19} />
              </button>
              <button type="button" className="multiselect-hidden-btn" aria-label={(localLibrary?.ignoredWorks?.length ?? 0) > 0 ? `浏览已隐藏的作品（${localLibrary!.ignoredWorks!.length}）` : '浏览已隐藏的作品'} title="浏览已隐藏" disabled={busy} onClick={() => setHiddenModalOpen(true)}>
                <Eye size={19} />
                {(localLibrary?.ignoredWorks?.length ?? 0) > 0 && <span className="multiselect-badge">{localLibrary!.ignoredWorks!.length}</span>}
              </button>
              <button type="button" className="multiselect-danger" aria-label="删除所选作品及源文件" title="删除源文件" disabled={selectedWorkIds.size === 0 || busy} onClick={() => { setConfirmPermanentDelete(false); setDeleteDialogOpen(true); }}>
                <Trash2 size={19} />
              </button>
            </>
          )}
          <button type="button" aria-label="退出多选" title="取消" disabled={busy} onClick={() => { setSelectMode(false); setSelectedWorkIds(new Set()); setDeleteDialogOpen(false); setConfirmPermanentDelete(false); }}>
            <X size={19} />
          </button>
        </div>
      )}

      {screen !== 'connection' && playback.entryId && screen !== 'player' && !selectMode && (playback.video ? (
        <div className={`mini-player video-mini${screen === 'work' ? ' in-work' : ''}`} role="group" aria-label="听视频播放">
          <button type="button" className="mini-player-main" onClick={openPlayer} aria-label="展开听视频播放器">
            <span className="mini-cover-wrap">
              <Cover path={playerCoverPath} title={playback.title} revision={activePlaybackRevision} fallback="video" />
              <span className="mini-video-badge" aria-hidden="true"><Video size={11} /></span>
            </span>
            <span className="mini-info">
              <MarqueeText as="strong" text={playback.title} />
              <MiniVideoStatus error={playback.error} clockRef={playbackClockRef} subscribe={subscribePlaybackClock} />
            </span>
          </button>
          <button type="button" className="mini-control mini-video-return" aria-label="返回视频画面" title="返回视频画面" onClick={() => void control('showVideo')}>
            <Video size={20} aria-hidden="true" />
          </button>
          {!playback.error && (
            <button type="button" className="mini-control" aria-label={playback.playing ? '暂停视频' : '继续播放视频'} title={playback.playing ? '暂停视频' : '继续播放视频'}
              onClick={() => void control(playback.playing ? 'pause' : 'play')}>
              {playback.playing ? <Pause size={20} fill="currentColor" aria-hidden="true" /> : <Play size={20} fill="currentColor" aria-hidden="true" />}
            </button>
          )}
          <button type="button" className="mini-control" aria-label="关闭视频" title="关闭视频" onClick={() => void control('closeVideo')}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div className={`mini-player ${screen === 'work' ? 'in-work' : ''}`} role="group" aria-label="音频播放">
          <button type="button" className="mini-player-main" onClick={openPlayer} aria-label="展开播放器">
            <Cover path={playback.coverPath} title={playback.title} revision={activePlaybackRevision} />
            <span className="mini-info"><MarqueeText as="strong" text={playback.title} /><small>{playback.artist}</small></span>
          </button>
          <button type="button" className="mini-control" aria-label={playback.playing ? '暂停' : '播放'} onClick={() => void control(playback.playing ? 'pause' : 'play')}>
            {playback.playing ? <Pause size={21} fill="currentColor" /> : <Play size={21} fill="currentColor" />}
          </button>
        </div>
      ))}

      {hiddenModalOpen && librarySource === 'local' && (
        <div className="modal-backdrop" onClick={() => { if (!busy) setHiddenModalOpen(false); }}>
          <section className="mobile-dialog hidden-gallery-mobile" role="dialog" aria-modal="true" aria-label="已隐藏的作品" onClick={e => e.stopPropagation()}>
            <header className="mobile-dialog-head">
              <div>
                <h2>已隐藏的作品 ({localLibrary?.ignoredWorks?.length ?? 0})</h2>
                <small>仅从列表隐藏，源文件始终保留</small>
              </div>
              <div className="root-confirm-actions">
                {(localLibrary?.ignoredWorks?.length ?? 0) > 1 && (
                  <button type="button" className="icon-chip-btn" aria-label="全部恢复显示" title="全部恢复" disabled={busy} onClick={() => void handleRestoreIgnoredWorks(localLibrary!.ignoredWorks!.map(item => item.id))}>
                    <RotateCcw size={16} />
                  </button>
                )}
                <button type="button" className="icon-chip-btn" aria-label="关闭" disabled={busy} onClick={() => setHiddenModalOpen(false)}>
                  <X size={16} />
                </button>
              </div>
            </header>
            <div className="mobile-dialog-body">
              {(localLibrary?.ignoredWorks?.length ?? 0) === 0 ? (
                <p className="mobile-dialog-empty">当前没有被隐藏的作品。</p>
              ) : (
                <div className="hidden-mobile-list">
                  {localLibrary!.ignoredWorks!.map(item => {
                    const counts = [
                      (item.audioCount ?? 0) > 0 ? `${item.audioCount} 轨` : '',
                      (item.videoCount ?? 0) > 0 ? `${item.videoCount} 视频` : '',
                    ].filter(Boolean).join(' · ');
                    const meta = [
                      item.rjId || '本地作品',
                      ...(item.formats?.slice(0, 2) ?? []),
                      counts,
                    ].filter(Boolean).join(' · ');
                    return (
                      <article key={item.id} className="hidden-mobile-card">
                        <div className="hidden-mobile-cover">
                          <Cover path={item.coverUrl ?? null} title={item.title} revision={localLibrary?.revision ?? 0} />
                        </div>
                        <div className="hidden-mobile-info">
                          <span className="hidden-mobile-meta">{meta}</span>
                          <strong>{item.title}</strong>
                          <small>{item.circle || item.releaseDate || '未知社团'}</small>
                          {(item.cvs?.length ?? 0) > 0 && (
                            <small className="hidden-mobile-cvs">{item.cvs!.join(' / ')}</small>
                          )}
                        </div>
                        <button type="button" className="icon-chip-btn" aria-label={`恢复显示 ${item.title}`} title="恢复显示" disabled={busy} onClick={() => void handleRestoreIgnoredWorks([item.id])}>
                          <RotateCcw size={16} />
                        </button>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {deleteDialogOpen && librarySource === 'local' && (
        <div className="modal-backdrop" onClick={() => { if (!busy) { setDeleteDialogOpen(false); setConfirmPermanentDelete(false); } }}>
          <section className="mobile-dialog" role="dialog" aria-modal="true" aria-label={confirmPermanentDelete ? '确认永久删除源文件' : '删除音声作品与源文件'} onClick={e => e.stopPropagation()}>
            <header className="mobile-dialog-head">
              <div>
                <h2>{confirmPermanentDelete ? '确认永久删除' : `删除 ${selectedWorkIds.size} 部作品`}</h2>
                <small>{confirmPermanentDelete ? 'Android 存储无回收站，删除后无法恢复' : '仅想收起条目可使用「隐藏」功能；直接删除会影响源文件'}</small>
              </div>
              <button type="button" className="icon-chip-btn" aria-label="关闭" disabled={busy} onClick={() => { setDeleteDialogOpen(false); setConfirmPermanentDelete(false); }}>
                <X size={16} />
              </button>
            </header>
            <div className="mobile-dialog-body">
              <div className="roots-list">
                {filteredWorks.filter(w => selectedWorkIds.has(w.id)).slice(0, 6).map(item => (
                  <div key={item.id} className="root-card">
                    <div className="root-info">
                      <strong>{item.title}</strong>
                      <small>{item.rjId || '本地作品'}</small>
                    </div>
                  </div>
                ))}
                {selectedWorkIds.size > 6 && (
                  <p className="mobile-dialog-empty">其余 {selectedWorkIds.size - 6} 部作品…</p>
                )}
              </div>
            </div>
            <footer className="mobile-dialog-actions">
              {confirmPermanentDelete ? (
                <>
                  <button type="button" className="dialog-btn danger-solid" disabled={busy || !deleteConfirmReady || selectedWorkIds.size === 0} onClick={() => void handleBulkDeleteWorks()}>确认永久删除</button>
                  <button type="button" className="dialog-btn" disabled={busy} onClick={() => setConfirmPermanentDelete(false)}>返回</button>
                </>
              ) : (
                <>
                  <button type="button" className="dialog-btn" disabled={busy} onClick={() => { setDeleteDialogOpen(false); setConfirmPermanentDelete(false); }}>取消</button>
                  <button type="button" className="dialog-btn danger-solid" disabled={busy || selectedWorkIds.size === 0} onClick={() => setConfirmPermanentDelete(true)}>永久删除源文件</button>
                </>
              )}
            </footer>
          </section>
        </div>
      )}

      {(screen === 'library' || screen === 'sources' || (screen === 'settings' && canReturnLibrary)) && !selectMode && (
        <nav className="bottom-nav" aria-label="主导航">
          <button
            className={screen === 'library' ? 'active' : ''}
            aria-current={screen === 'library' ? 'page' : undefined}
            onClick={() => {
              if (screen === 'library') {
                const el = libraryScrollRef.current;
                if (el && el.scrollTop > 0) {
                  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                  el.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
                }
              } else {
                goToScreen('library');
              }
            }}
          >
            <Disc3 size={21} /><span>音声库</span>
          </button>
          <button className={screen === 'settings' ? 'active' : ''} aria-current={screen === 'settings' ? 'page' : undefined} onClick={() => openSettings('library')}>
            <Settings2 size={21} /><span>设置</span>
          </button>
        </nav>
      )}

      {screen === 'work' && playback.entryId && <div className="work-bottom-space" />}

      {playlistDrawerOpen && screen === 'library' && (
        <div className="playlist-layer">
          <button className="playlist-backdrop" aria-label="关闭播放列表" onClick={() => { setPlaylistError(''); setNewPlaylistName(''); setRenamingPlaylistId(null); setRenamingPlaylistValue(''); setConfirmDeleteDrawerPlaylistId(null); setPlaylistDrawerOpen(false); }} />
          <aside ref={playlistDrawer} className="playlist-drawer" role="dialog" aria-modal="true" aria-label="播放列表">
            <header>
              <div><ListMusic size={20} /><h2>播放列表</h2></div>
              <div className="drawer-header-actions">
                <button type="button" className="icon-button" aria-label={librarySource === 'local' ? '切换为电脑局域网' : '切换为本地存储'} title={librarySource === 'local' ? '切换电脑局域网' : '切换本地存储'} onClick={() => { setPlaylistError(''); setNewPlaylistName(''); setRenamingPlaylistId(null); setRenamingPlaylistValue(''); setConfirmDeleteDrawerPlaylistId(null); setPlaylistDrawerOpen(false); switchSource(librarySource === 'local' ? 'lan' : 'local'); }}>
                  {librarySource === 'local' ? <Smartphone size={19} /> : <Wifi size={19} />}
                </button>
                <button ref={playlistClose} className="icon-button" aria-label="关闭播放列表" onClick={() => { setPlaylistError(''); setNewPlaylistName(''); setRenamingPlaylistId(null); setRenamingPlaylistValue(''); setConfirmDeleteDrawerPlaylistId(null); setPlaylistDrawerOpen(false); }}><X size={22} /></button>
              </div>
            </header>
            <div className="playlist-drawer-content">
              {playlistError && <p className="error-box" role="alert">{playlistError}</p>}
              <button className={`playlist-item ${shelf === 'all' ? 'selected' : ''}`} onClick={() => selectShelf('all')}>
                <Disc3 size={19} /><span>全部作品</span><small>{library?.works.length ?? 0}</small>{shelf === 'all' && <Check size={17} />}
              </button>
              <button className={`playlist-item ${shelf === 'recent' ? 'selected' : ''}`} onClick={() => selectShelf('recent')}>
                <Clock3 size={19} /><span>最近收听</span><small>{library?.works.filter(w => Boolean(w.lastPlayedAt)).length ?? 0}</small>{shelf === 'recent' && <Check size={17} />}
              </button>
              <button className={`playlist-item ${shelf === 'favorites' ? 'selected' : ''}`} onClick={() => selectShelf('favorites')}>
                <Heart size={19} /><span>收藏</span><small>{library?.works.filter(item => item.favorite).length ?? 0}</small>{shelf === 'favorites' && <Check size={17} />}
              </button>
              {librarySource === 'local' && (
                <button className="playlist-item" onClick={() => openSources('library')}>
                  <FolderOpen size={19} /><span>本地目录</span><small>{localLibrary?.roots?.length ?? 0}</small>
                </button>
              )}

              <h3>我的播放列表</h3>
              {(library?.roots ?? []).length > 0 && (
                <>
                  {(library?.roots ?? []).map(root => {
                    const rootShelf = `${ROOT_SHELF_PREFIX}${root.id}`;
                    const count = rootCounts.get(root.id) ?? root.workCount ?? 0;
                    return (
                      <button
                        key={rootShelf}
                        className={`playlist-item playlist-root-item ${shelf === rootShelf ? 'selected' : ''}`}
                        onClick={() => selectShelf(rootShelf)}
                      >
                        <Folder size={19} /><span>{root.name}</span><small>{count}</small>{shelf === rootShelf && <Check size={17} />}
                      </button>
                    );
                  })}
                  <div className="drawer-playlist-divider" />
                </>
              )}
              <div className="drawer-playlist-create">
                <input type="text" value={newPlaylistName} onChange={e => setNewPlaylistName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void createDrawerPlaylist(); }} placeholder="新建列表" maxLength={64} />
                <button type="button" aria-label="创建播放列表" disabled={busy || !newPlaylistName.trim()} onClick={() => void createDrawerPlaylist()}><Plus size={17} /></button>
              </div>

              {library?.playlists.length ? library.playlists.map(list => (
                <div key={list.id} className="drawer-playlist-row">
                  {renamingPlaylistId === list.id ? (
                    <div className="drawer-playlist-rename">
                      <input type="text" value={renamingPlaylistValue} onChange={e => setRenamingPlaylistValue(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void commitRenamePlaylist(); else if (e.key === 'Escape') { e.stopPropagation(); setRenamingPlaylistId(null); setRenamingPlaylistValue(''); } }} maxLength={64} />
                      <button type="button" aria-label="确认重命名" disabled={busy || !renamingPlaylistValue.trim()} onClick={() => void commitRenamePlaylist()}><Check size={16} /></button>
                      <button type="button" aria-label="取消重命名" disabled={busy} onClick={() => { setRenamingPlaylistId(null); setRenamingPlaylistValue(''); }}><X size={16} /></button>
                    </div>
                  ) : (
                    <>
                      <button className={`playlist-item ${shelf === list.id ? 'selected' : ''}`} onClick={() => selectShelf(list.id)}>
                        <ListMusic size={19} /><span>{list.name}</span><small>{list.workIds.length}</small>{shelf === list.id && <Check size={17} />}
                      </button>
                      <div className="drawer-playlist-ops">
                        {confirmDeleteDrawerPlaylistId === list.id ? (
                          <>
                            <button type="button" className="icon-button playlist-delete-confirm" aria-label={`确认删除 ${list.name}`} disabled={busy} onClick={() => void deleteDrawerPlaylist(list.id)}>
                              <Check size={15} />
                            </button>
                            <button type="button" className="icon-button" aria-label="取消删除" disabled={busy} onClick={() => setConfirmDeleteDrawerPlaylistId(null)}>
                              <X size={15} />
                            </button>
                          </>
                        ) : (
                          <>
                            <button type="button" className="icon-button" aria-label={`重命名 ${list.name}`} disabled={busy} onClick={() => { setConfirmDeleteDrawerPlaylistId(null); setRenamingPlaylistId(list.id); setRenamingPlaylistValue(list.name); }}>
                              <Pencil size={15} />
                            </button>
                            <button type="button" className="icon-button" aria-label={`删除 ${list.name}`} disabled={busy} onClick={() => setConfirmDeleteDrawerPlaylistId(list.id)}>
                              <Trash2 size={15} />
                            </button>
                          </>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )) : <p className="playlist-empty">上方可新建播放列表。</p>}
            </div>
          </aside>
        </div>
      )}

      <SleepSheet
        open={sleepSheetOpen}
        isVideo={Boolean(playback.video)}
        sleepMode={sleepMode}
        sleepRemainingMs={sleepRemainingMs}
        customMinutes={sleepCustomMinutes}
        onCustomMinutesChange={setSleepCustomMinutes}
        onSelect={(mode, minutes) => void applySleep(mode, minutes)}
        onClose={() => {
          setSleepError('');
          if (sleepMode === 'off') setSleepShutdownIntent(false);
          setSleepSheetOpen(false);
        }}
        paired={Boolean(pairing)}
        shutdownPc={sleepShutdownActive}
        onToggleShutdownPc={enabled => void toggleSleepShutdown(enabled)}
        remotePower={remotePower}
        remotePowerLoading={remotePowerLoading}
        remotePowerBusy={remotePowerBusy}
        remoteShutdownPhase={remoteShutdownPhase}
        remoteShutdownRemainingSec={remoteShutdownRemainingSec}
        remoteShutdownMessage={remoteShutdownMessage}
        onRefreshRemotePower={() => void refreshRemotePower()}
        onCancelRemoteShutdown={() => void cancelRemoteShutdown()}
        error={sleepError}
      />

      <PlaylistSheet
        open={playlistSheetTarget !== null}
        playlists={library?.playlists ?? []}
        targetWorkIds={playlistSheetTarget ?? []}
        busy={busy}
        error={playlistError}
        onTogglePlaylist={(pid, inc) => void handlePlaylistSheetToggle(pid, inc)}
        onCreatePlaylist={name => handlePlaylistSheetCreate(name)}
        onDeletePlaylist={pid => void deleteDrawerPlaylist(pid)}
        onClose={() => { setPlaylistError(''); setPlaylistSheetTarget(null); }}
      />

      {toastMessage && <div className="mobile-toast" role="status" aria-live="polite">{toastMessage}</div>}

      <QueueSheet
        open={queueSheetOpen}
        queue={queueItems}
        currentIndex={activeQueueIndex}
        playing={playback.playing}
        activePeekId={filePeek?.id ?? null}
        onPeekStart={setFilePeek}
        onPeekEnd={endFilePeek}
        onJump={idx => {
          if (playback.video) {
            const target = playerVideoEntries[idx];
            if (target) void playVideoInListeningMode(target);
          } else {
            void control('jump', idx);
          }
          setQueueSheetOpen(false);
        }}
        onClose={() => setQueueSheetOpen(false)}
      />

      <TextPreviewModal
        workId={work?.id ?? null}
        entry={textPreviewEntry}
        onClose={() => setTextPreviewEntry(null)}
      />

      <UpdateSheet
        open={updateSheetOpen}
        state={updateState}
        actionError={updateSheetError}
        onStart={() => {
          if (updateActionInFlightRef.current) return;
          updateActionInFlightRef.current = true;
          setUpdateSheetError('');
          void native.startUpdate()
            .then(setUpdateState)
            .catch(failure => setUpdateSheetError(errorMessage(failure)))
            .finally(() => { updateActionInFlightRef.current = false; });
        }}
        onCancel={() => {
          setUpdateSheetError('');
          void native.cancelUpdate().then(setUpdateState).catch(failure => setUpdateSheetError(errorMessage(failure)));
        }}
        onOpenRelease={url => {
          setUpdateSheetError('');
          void native.openExternalUrl({ url }).catch(failure => setUpdateSheetError(errorMessage(failure)));
        }}
        onIgnore={ver => {
          setUpdateSheetError('');
          setIgnoredUpdateVersion(ver);
          setUpdateSheetOpen(false);
        }}
        onClose={() => {
          setUpdateSheetError('');
          setUpdateSheetOpen(false);
        }}
      />

      {lightboxIndex !== null && imageEntries.length > 0 && (
        <ImageLightbox
          images={imageEntries}
          index={lightboxIndex}
          revision={library?.revision ?? 0}
          onChangeIndex={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      )}

      <FilePeekOverlay peek={filePeek} />
    </div>
  );
}

export default App;
