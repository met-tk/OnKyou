import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { ArrowDownWideNarrow, ArrowLeft, ArrowRight, ArrowUpRight, AudioLines, Captions, Check, ChevronRight, Clock3, Copy, Disc3, Eye, EyeOff, File, FileImage, FileText, Folder, FolderOpen, FolderPlus, FolderSync, Headphones, Heart, LayoutGrid, Library as LibraryIcon, List, ListChecks, ListMusic, Lock, LockOpen, Maximize2, Mic, Minus, Moon, Music2, Pause, Pencil, Play, Plus, Power, RefreshCw, Repeat, Repeat1, RotateCcw, RotateCw, Search, Settings2, Shuffle, SkipBack, SkipForward, Smartphone, Tag, Tags, Trash2, Video, Volume2, VolumeX, X } from 'lucide-react';
import type { BackgroundSyncStatus, DeleteWorksMode, DesktopLyricsCommand, DesktopLyricsCompactContext, DesktopLyricsSettings, DuplicateReport, FileEntry, Library, LibraryAPI, LiveAsrChannelMode, LiveAsrCue, LiveAsrRange, LiveAsrSettings, LiveAsrStatus, LiveAsrTrackDelta, LiveAsrTrackSnapshot, LiveSubtitleDisplayMode, SubtitleContent, TrackSubtitleOption, UpdateState, Work } from './types';
import { defaultDesktopLyrics, defaultLiveAsr, emptyLibrary, formatIpcError, LIVE_ASR_SUBTITLE_PATH } from './defaults';
import AudioFocusButton from './AudioFocusButton';
import FolderTree from './FolderTree';
import TrackSubtitle from './TrackSubtitle';
import PlaylistDialog from './PlaylistDialog';
import { DeleteWorksDialog, HiddenWorksModal } from './LibraryActionDialogs';
import LanSettings from './LanSettings';
import OrganizerSettingsSection from './OrganizerSettingsSection';
import LiveAsrSettingsSection from './LiveAsrSettingsSection';
import OrganizeModal from './OrganizeModal';
import DuplicateModal from './DuplicateModal';
import UpdateDialog, { UpdateSettings } from './UpdateDialog';
import { isUpdating, updateError } from '../shared/updates';
import { filterRecentSearches, pushRecentSearch, removeRecentSearch, sanitizeRecentSearches } from '../shared/recentSearches';
import {
  collectSearchFacets,
  EMPTY_STRUCTURED_FILTER,
  filterFacetItems,
  hasFacetValue,
  hasStructuredFilter,
  matchesStructuredFilter,
  sameStructuredFilter,
  scoreWorkSearch,
  toggleFacetValue,
  tokenizeSearchQuery,
  type StructuredSearchFilter,
} from '../shared/search';
import { compareReleaseDate, compareWorkCode } from '../shared/sort';
import { cleanCopyValue, copyTextToClipboard, type CopyFieldKind } from '../shared/copyText';
import SelectMenu from './SelectMenu';
import SleepPopover from './SleepPopover';
import ThemePicker from './ThemePicker';
import { timeLabel, usePlayer, type Player } from './usePlayer';
import { version } from '../package.json';

type View = 'all' | 'recent' | 'favorites' | 'playlist' | 'root' | 'sources' | 'mobile' | 'settings';
type Page = { view: View; selected: string | null; playlistId: string | null; rootId?: string | null; tags?: string[]; cvs?: string[] };
type DetailView = { tab: 'audio' | 'video' | 'files' | 'images' | 'about' | 'subtitles'; folder?: string | null };
type PlaylistDialogState = { mode: 'pick' | 'create' | 'rename' | 'delete'; workId?: string; workIds?: string[]; playlistId?: string };
const sizeLabel = (bytes: number) => bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
const stripExtension = (name: string) => name.replace(/\.[a-z0-9]+$/i, '');
const setBoundedCache = <K, V>(cache: Map<K, V>, key: K, value: V, limit = 40) => {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > limit) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
};
const CREATOR_URL = 'https://space.bilibili.com/24340298?spm_id_from=333.1007.0.0';
const playbackRateOptions = [.5, .75, 1, 1.25, 1.5, 2].map(rate => ({ value: String(rate), label: rate + '×' }));
const LIVE_ASR_CHANNEL_CYCLE: LiveAsrChannelMode[] = ['dual-merge', 'mono', 'left', 'right'];
const LIVE_ASR_CHANNEL_NAMES: Record<LiveAsrChannelMode, string> = {
  'dual-merge': '双声道分别识别',
  mono: '混合单声道',
  left: '仅左声道',
  right: '仅右声道',
};
const LIVE_ASR_DISPLAY_CYCLE: LiveSubtitleDisplayMode[] = ['bilingual', 'translated', 'original'];
const LIVE_ASR_DISPLAY_NAMES: Record<LiveSubtitleDisplayMode, string> = {
  bilingual: '双语对照',
  translated: '仅译文',
  original: '仅原文',
};
function formatCueForDisplayMode(cue: LiveAsrCue, mode: LiveSubtitleDisplayMode): string {
  const orig = (cue.text || '').trim();
  const trans = (cue.translatedText || '').trim();
  if (mode === 'original' || !trans) return orig;
  if (mode === 'translated') return trans;
  return orig && orig !== trans ? `${trans}\n${orig}` : trans;
}
interface LiveAsrTrackSession {
  trackKey: string;
  workId: string;
  trackPath: string;
  channelMode: LiveAsrChannelMode;
  status: string;
  seq: number;
  complete: boolean;
  durationMs: number;
  bufferedUntilMs: number;
  progressPct: number;
  coveredRanges: LiveAsrRange[];
  cues: LiveAsrCue[];
  error: string;
}
const EMPTY_LIVE_ASR_SESSION: LiveAsrTrackSession = {
  trackKey: '',
  workId: '',
  trackPath: '',
  channelMode: 'dual-merge',
  status: 'idle',
  seq: 0,
  complete: false,
  durationMs: 0,
  bufferedUntilMs: 0,
  progressPct: 0,
  coveredRanges: [],
  cues: [],
  error: '',
};
function cueIdentity(cue: LiveAsrCue): string {
  if (cue.id) return `id:${cue.id}`;
  return `ts:${cue.startMs}:${cue.text}`;
}
function sortLiveAsrCues(cues: LiveAsrCue[]): LiveAsrCue[] {
  return [...cues].sort((a, b) => (
    (a.startMs - b.startMs)
    || ((a.endMs ?? Number.MAX_SAFE_INTEGER) - (b.endMs ?? Number.MAX_SAFE_INTEGER))
    || String(a.id || '').localeCompare(String(b.id || ''))
    || ((a.seq ?? 0) - (b.seq ?? 0))
  ));
}
function mergeLiveAsrCues(existing: LiveAsrCue[], incoming: LiveAsrCue[], reset: boolean): LiveAsrCue[] {
  if (reset) {
    if (!incoming.length) return existing.length ? [] : existing;
    const dedup = new Map<string, LiveAsrCue>();
    for (const cue of incoming) dedup.set(cueIdentity(cue), cue);
    return sortLiveAsrCues([...dedup.values()]);
  }
  if (!incoming.length) return existing;
  const merged = new Map<string, LiveAsrCue>();
  for (const cue of existing) merged.set(cueIdentity(cue), cue);
  let changed = false;
  for (const cue of incoming) {
    const key = cueIdentity(cue);
    const prev = merged.get(key);
    const nextTranslated = cue.translatedText !== undefined && cue.translatedText !== null
      ? cue.translatedText
      : (prev?.translatedText ?? null);
    const nextCue: LiveAsrCue = prev
      ? { ...prev, ...cue, translatedText: nextTranslated }
      : { ...cue, translatedText: nextTranslated };
    if (
      !prev
      || prev.text !== nextCue.text
      || prev.endMs !== nextCue.endMs
      || prev.startMs !== nextCue.startMs
      || prev.channel !== nextCue.channel
      || (prev.translatedText ?? null) !== (nextCue.translatedText ?? null)
    ) {
      merged.set(key, nextCue);
      changed = true;
    }
  }
  if (!changed) return existing;
  return sortLiveAsrCues([...merged.values()]);
}
function IconButton({ label, children, active, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode; active?: boolean }) {
  return <button {...props} title={props.title ?? label} aria-label={label} className={`icon-button ${active ? 'active' : ''} ${props.className || ''}`}>{children}</button>;
}
function CoverImage({ src, alt }: { src: string; alt: string }) {
  const [broken, setBroken] = useState(false), [loaded, setLoaded] = useState(false);
  return broken ? null : <img className={loaded ? 'is-loaded' : ''} src={src} alt={alt} onLoad={() => setLoaded(true)} onError={() => setBroken(true)} loading="lazy" decoding="async" />;
}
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
function Cover({ work, className = '' }: { work: Work; className?: string }) {
  return <div className={`cover ${className}`}>
    <div className="cover-fallback" aria-hidden="true"><Disc3 size={46} strokeWidth={1} /><span>{work.rjId || '音境'}</span></div>
    {work.coverUrl && <CoverImage key={work.coverUrl} src={work.coverUrl} alt={`${work.title} 封面`} />}
  </div>;
}
function SeekBar({ player }: { player: Player }) {
  return <div className="seek-row"><span>{timeLabel(player.position)}</span><input aria-label="播放进度" type="range" min="0" max={player.duration || 1} step=".1" value={Math.min(player.position, player.duration || 0)} disabled={!player.duration} onChange={e => player.seek(Number(e.target.value))} style={{ '--progress': `${player.duration ? player.position / player.duration * 100 : 0}%` } as CSSProperties} /><span>{timeLabel(player.duration)}</span></div>;
}
const seekShortcuts = [
  { key: 'ArrowLeft', hint: '←', seconds: -15 },
  { key: 'A', hint: 'A', seconds: -5 },
  { key: 'D', hint: 'D', seconds: 5 },
  { key: 'ArrowRight', hint: '→', seconds: 15 },
];
function Transport({ player }: { player: Player }) {
  const seekButton = ({ key, hint, seconds }: typeof seekShortcuts[number]) => {
    const amount = Math.abs(seconds);
    const label = `${seconds < 0 ? '后退' : '前进'} ${amount} 秒`;
    return <IconButton key={key} label={label} title={`${label} (${hint})`} aria-keyshortcuts={key}
      disabled={!player.duration} onClick={() => player.seekBy(seconds)}>
      <svg aria-hidden="true" width={22} height={22} viewBox="0 0 24 24" fill="none">
        <path d="M5 7.6A8.8 8.8 0 1 0 12 4.2h-1.5M13.3 1.4l-2.8 2.8L13.3 7"
          transform={seconds > 0 ? 'translate(24 0) scale(-1 1)' : undefined}
          stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
        <text x="12" y="16.7" fill="currentColor" textAnchor="middle" fontSize="9.5" fontWeight="600">{amount}</text>
      </svg>
    </IconButton>;
  };
  return <div className="transport">
    {seekShortcuts.slice(0, 2).map(seekButton)}
    <IconButton label={player.settings.shuffle ? '关闭随机播放' : '随机播放'} active={player.settings.shuffle} onClick={() => player.patchSettings({ shuffle: !player.settings.shuffle })}><Shuffle size={17} /></IconButton>
    <IconButton label="上一首" disabled={!player.work} onClick={() => player.next(-1)}><SkipBack size={21} fill="currentColor" /></IconButton>
    <button className="play-button" aria-label={player.playing ? '暂停' : '播放'} disabled={!player.work} onClick={player.toggle}>{player.playing ? <Pause size={21} fill="currentColor" /> : <Play size={21} fill="currentColor" />}</button>
    <IconButton label="下一首" disabled={!player.work} onClick={() => player.next()}><SkipForward size={21} fill="currentColor" /></IconButton>
    <IconButton label={`循环模式：${{ off: '关闭', all: '列表循环', one: '单曲循环' }[player.settings.repeat]}`} active={player.settings.repeat !== 'off'} onClick={() => player.patchSettings({ repeat: player.settings.repeat === 'off' ? 'all' : player.settings.repeat === 'all' ? 'one' : 'off' })}>{player.settings.repeat === 'one' ? <Repeat1 size={18} /> : <Repeat size={18} />}</IconButton>
    {seekShortcuts.slice(2).map(seekButton)}
  </div>;
}


export default function App() {
  const api: LibraryAPI | null = window.onkyou ?? null;
  const [library, setLibrary] = useState<Library>(emptyLibrary), [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>('all'), [selected, setSelected] = useState<string | null>(null), [playlistId, setPlaylistId] = useState<string | null>(null), [activeRootId, setActiveRootId] = useState<string | null>(null);
  const [playlistDialog, setPlaylistDialog] = useState<PlaylistDialogState | null>(null);
  const [query, setQuery] = useState(''), [format, setFormat] = useState('all'), [sort, setSort] = useState('added'), [layout, setLayout] = useState('grid'), [appliedFilter, setAppliedFilter] = useState<StructuredSearchFilter>(EMPTY_STRUCTURED_FILTER);
  const [batchFailures, setBatchFailures] = useState<string[]>([]);
  const [batchProgress, setBatchProgress] = useState<{ processed: number; total: number } | null>(null);
  const [multiSelect, setMultiSelect] = useState(false), [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [hiddenModalOpen, setHiddenModalOpen] = useState(false), [deleteWorksOpen, setDeleteWorksOpen] = useState(false);
  const deleteSubmitRef = useRef(false);
  const [draggedWorkId, setDraggedWorkId] = useState<string | null>(null), [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [busy, setBusy] = useState(''), [toast, setToast] = useState(''), [toastAction, setToastAction] = useState<{ label: string; onClick: () => void } | null>(null), [queueOpen, setQueueOpen] = useState(false);
  const [detailView, setDetailView] = useState<DetailView | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pendingScrollToLiveAsrRef = useRef(false);
  const [sleepOpen, setSleepOpen] = useState(false), [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [organizeWorkIds, setOrganizeWorkIds] = useState<string[] | null | undefined>(undefined);
  const [duplicateReport, setDuplicateReport] = useState<DuplicateReport>({ groups: [], ignoredGroups: [] });
  const [duplicateModal, setDuplicateModal] = useState<{ open: boolean; focusRjId?: string | null }>({ open: false });
  const [bgSync, setBgSync] = useState<BackgroundSyncStatus | null>(null), [bgSyncBusy, setBgSyncBusy] = useState(false);
  const [remotePowerBusy, setRemotePowerBusy] = useState(false);
  const [updateState, setUpdateState] = useState<UpdateState | null>(null), [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [updateCheckError, setUpdateCheckError] = useState('');
  const [libraryZoom, setLibraryZoom] = useState(1), [zoomHud, setZoomHud] = useState('');
  const [trackSubtitles, setTrackSubtitles] = useState<TrackSubtitleOption[]>([]), [selectedSubtitlePath, setSelectedSubtitlePath] = useState<string | null>(null);
  const [subtitleListForKey, setSubtitleListForKey] = useState('');
  const [subtitleContent, setSubtitleContent] = useState<SubtitleContent | null>(null), [subtitleListLoading, setSubtitleListLoading] = useState(false), [subtitleContentLoading, setSubtitleContentLoading] = useState(false), [subtitleError, setSubtitleError] = useState('');
  const [subtitleReloadKey, setSubtitleReloadKey] = useState(0);
  const [desktopLyrics, setDesktopLyrics] = useState<DesktopLyricsSettings>(defaultDesktopLyrics);
  const [liveAsrStatus, setLiveAsrStatus] = useState<LiveAsrStatus | null>(null);
  const [liveAsrSession, setLiveAsrSession] = useState<LiveAsrTrackSession>(EMPTY_LIVE_ASR_SESSION);
  const [liveAsrExporting, setLiveAsrExporting] = useState(false);
  const liveAsrSessionRef = useRef<LiveAsrTrackSession>(EMPTY_LIVE_ASR_SESSION);
  liveAsrSessionRef.current = liveAsrSession;
  const liveAsrSeekHandlerRef = useRef<(seconds: number) => void>(() => {});
  const liveAsrSeekTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const liveAsrLastSeekAtRef = useRef(0);
  const liveAsrDeltaInFlightRef = useRef(new Set<string>());
  const liveAsrWasTranscribingRef = useRef(false);
  const [searchOpen, setSearchOpen] = useState(false), [searchActiveIndex, setSearchActiveIndex] = useState(-1);
  const [searchPanelMode, setSearchPanelMode] = useState<'history' | 'facets'>('history');
  const [draftFilter, setDraftFilter] = useState<StructuredSearchFilter>(EMPTY_STRUCTURED_FILTER);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null), toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const zoomSaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), zoomHudTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const libraryZoomRef = useRef(1);
  const subtitleListCache = useRef<Map<string, TrackSubtitleOption[]>>(new Map());
  const subtitleContentCache = useRef<Map<string, SubtitleContent>>(new Map());
  const historyRef = useRef<Page[]>([{ view: 'all', selected: null, playlistId: null, rootId: null }]), historyIndexRef = useRef(0);
  const lastSideNavigation = useRef<{ direction: 'back' | 'forward'; at: number } | null>(null);
  const autoPromptedVersionRef = useRef('');
  const autoCheckUpdates = library.settings.autoCheckUpdates !== false;
  const notify = useCallback((message: unknown, action?: { label: string; onClick: () => void } | null) => {
    setToast(formatIpcError(message));
    setToastAction(action ?? null);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => { setToast(''); setToastAction(null); }, 6500);
  }, []);
  const refreshBgSync = useCallback(async () => {
    if (!api?.getBackgroundSyncStatus) return;
    try { setBgSync(await api.getBackgroundSyncStatus()); } catch { /* ignore */ }
  }, [api]);
  const toggleBackgroundSync = async (enabled: boolean) => {
    if (!api?.setBackgroundSync || bgSyncBusy) return;
    setBgSyncBusy(true);
    try {
      const next = await api.setBackgroundSync(enabled);
      setBgSync(next);
      setLibrary(current => ({ ...current, settings: { ...current.settings, backgroundSync: next.enabled } }));
      notify(next.enabled ? '已开启后台常驻同步服务，退出音境后手机仍可保持连接。' : '已关闭后台常驻同步服务，后台同步进程已停止。');
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    } finally {
      setBgSyncBusy(false);
    }
  };
  const remoteShutdownEnabled = Boolean(library.settings.remoteShutdownEnabled);
  const remoteShutdownDelaySec = typeof library.settings.remoteShutdownDelaySec === 'number' ? library.settings.remoteShutdownDelaySec : 60;
  const remoteShutdownDelayValues = [30, 60, 120, 300].includes(remoteShutdownDelaySec)
    ? [30, 60, 120, 300]
    : [30, 60, 120, 300, remoteShutdownDelaySec].sort((a, b) => a - b);
  const remoteShutdownDelayOptions = remoteShutdownDelayValues.map(sec => ({ value: String(sec), label: sec === 60 ? '60 秒（推荐）' : `${sec} 秒` }));
  const toggleRemoteShutdown = async (enabled: boolean) => {
    if (!api || remotePowerBusy) return;
    setRemotePowerBusy(true);
    try {
      const updated = await api.saveSettings({ remoteShutdownEnabled: enabled });
      setLibrary(current => ({ ...current, settings: updated }));
      await refreshBgSync();
      notify(enabled ? `已允许已配对手机在定时结束后延迟 ${updated.remoteShutdownDelaySec ?? remoteShutdownDelaySec} 秒关闭本机。` : '已关闭手机远程关机权限。');
    } catch (error) {
      notify(error);
    } finally {
      setRemotePowerBusy(false);
    }
  };
  const changeRemoteShutdownDelay = async (seconds: number) => {
    if (!api || remotePowerBusy) return;
    setRemotePowerBusy(true);
    try {
      const updated = await api.saveSettings({ remoteShutdownDelaySec: seconds });
      setLibrary(current => ({ ...current, settings: updated }));
      await refreshBgSync();
    } catch (error) {
      notify(error);
    } finally {
      setRemotePowerBusy(false);
    }
  };
  const cancelPendingRemoteShutdown = async () => {
    if (!api?.cancelRemoteShutdown || remotePowerBusy) return;
    setRemotePowerBusy(true);
    try {
      const next = await api.cancelRemoteShutdown();
      setBgSync(next);
      notify('已取消计划中的远程关机。');
    } catch (error) {
      notify(error);
    } finally {
      setRemotePowerBusy(false);
    }
  };
  const toggleAutoCheckUpdates = async () => {
    if (!api) return;
    const nextValue = library.settings.autoCheckUpdates === false;
    try {
      const updated = await api.saveSettings({ autoCheckUpdates: nextValue });
      setLibrary(current => ({ ...current, settings: updated }));
    } catch (error) {
      notify(error);
    }
  };
  const manualCheckUpdate = async () => {
    if (!api?.checkForUpdates || isUpdating(updateState?.phase) || updateState?.phase === 'checking') return;
    setUpdateCheckError('');
    try {
      const next = await api.checkForUpdates({ silent: false });
      setUpdateState(next);
      if (next.phase === 'available' && next.update) {
        autoPromptedVersionRef.current = next.update.latestVersion;
        setUpdateDialogOpen(true);
      }
    } catch (error) {
      setUpdateCheckError(updateError(formatIpcError(error)));
    }
  };
  useEffect(() => {
    if (!api?.getUpdateState || !api?.onUpdateState) return;
    let active = true, receivedEvent = false;
    const handleState = (next: UpdateState) => {
      if (!active) return;
      setUpdateState(next);
      setUpdateCheckError('');
      if (!next.update) setUpdateDialogOpen(false);
    };
    const unsubscribe = api.onUpdateState(next => {
      receivedEvent = true;
      handleState(next);
    });
    void api.getUpdateState().then(next => { if (!receivedEvent) handleState(next); }).catch(() => {});
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api]);
  useEffect(() => {
    // Wait for saved preferences and any open editor before prompting.
    const latest = updateState?.update?.latestVersion;
    if (loading || busy || playlistDialog || organizeWorkIds !== undefined || !latest) return;
    if (isUpdating(updateState?.phase)) {
      setUpdateDialogOpen(true);
    } else if (autoCheckUpdates && updateState?.phase === 'available'
        && latest !== library.settings.ignoredUpdateVersion && latest !== autoPromptedVersionRef.current) {
      autoPromptedVersionRef.current = latest;
      setUpdateDialogOpen(true);
    }
  }, [updateState, loading, busy, playlistDialog, organizeWorkIds, autoCheckUpdates, library.settings.ignoredUpdateVersion]);
  useEffect(() => {
    if (view !== 'settings') return;
    void refreshBgSync();
    const timer = window.setInterval(() => void refreshBgSync(), 5000);
    return () => window.clearInterval(timer);
  }, [view, refreshBgSync]);
  const updateWork = useCallback((work: Work) => setLibrary(current => ({ ...current, works: current.works.map(w => w.id === work.id ? work : w) })), []);
  const handlePlayerSeek = useCallback((seconds: number) => {
    liveAsrSeekHandlerRef.current(seconds);
  }, []);
  const player = usePlayer(api, updateWork, notify, { onSeek: handlePlayerSeek });
  const applyPage = useCallback((page: Page) => {
    const nextFilter: StructuredSearchFilter = { tags: [...(page.tags ?? [])], cvs: [...(page.cvs ?? [])] };
    setView(page.view); setSelected(page.selected); setPlaylistId(page.playlistId); setActiveRootId(page.rootId || null);
    setAppliedFilter(nextFilter); setDraftFilter(nextFilter);
    setSearchOpen(false); setSearchPanelMode('history'); setSearchActiveIndex(-1);
    setDetailView(null); setQueueOpen(false); setSleepOpen(false); setMultiSelect(false); setSelectedIds(new Set());
  }, []);
  const openPage = useCallback((page: Page) => {
    const current = historyRef.current[historyIndexRef.current];
    const currentFilter: StructuredSearchFilter = { tags: current.tags ?? [], cvs: current.cvs ?? [] };
    const nextFilter: StructuredSearchFilter = { tags: [...(page.tags ?? [])], cvs: [...(page.cvs ?? [])] };
    if (
      current.view === page.view
      && current.selected === page.selected
      && current.playlistId === page.playlistId
      && (current.rootId || null) === (page.rootId || null)
      && sameStructuredFilter(currentFilter, nextFilter)
    ) return;
    const normalizedPage: Page = { ...page, tags: nextFilter.tags, cvs: nextFilter.cvs };
    historyRef.current = [...historyRef.current.slice(0, historyIndexRef.current + 1), normalizedPage];
    historyIndexRef.current = historyRef.current.length - 1;
    applyPage(normalizedPage);
  }, [applyPage]);
  const goHistory = useCallback((direction: 'back' | 'forward') => {
    const next = historyIndexRef.current + (direction === 'back' ? -1 : 1);
    if (next < 0 || next >= historyRef.current.length) return;
    historyIndexRef.current = next;
    applyPage(historyRef.current[next]);
  }, [applyPage]);
  const goSideHistory = useCallback((direction: 'back' | 'forward') => {
    const now = performance.now();
    if (lastSideNavigation.current?.direction === direction && now - lastSideNavigation.current.at < 200) return;
    lastSideNavigation.current = { direction, at: now };
    goHistory(direction);
  }, [goHistory]);
  useEffect(() => {
    let valid = true; setLoading(true); setSelected(null);
    if (!api) { setLibrary(emptyLibrary); setLoading(false); return; }
    void api.getLibrary().then(data => { if (valid) setLibrary(data); }).catch(error => notify(error)).finally(() => { if (valid) setLoading(false); });
    return () => { valid = false; };
  }, [api, notify]);
  useEffect(() => {
    if (player.settings.desktopLyrics) setDesktopLyrics(player.settings.desktopLyrics);
  }, [player.settings.desktopLyrics]);
  useEffect(() => api?.onDesktopLyricsSettings?.(next => setDesktopLyrics(next)), [api]);
  useEffect(() => { document.documentElement.dataset.theme = player.settings.theme; }, [player.settings.theme]);
  useEffect(() => {
    if (zoomSaveTimer.current) return;
    const next = Number.isFinite(player.settings.libraryZoom) ? Math.round(Math.min(1.6, Math.max(0.6, player.settings.libraryZoom)) * 100) / 100 : 1;
    libraryZoomRef.current = next;
    setLibraryZoom(next);
  }, [player.settings.libraryZoom]);
  useEffect(() => () => {
    clearTimeout(zoomSaveTimer.current);
    clearTimeout(zoomHudTimer.current);
  }, []);
  const applyLibraryZoom = useCallback((rawZoom: number) => {
    const next = Math.round(Math.min(1.6, Math.max(0.6, rawZoom)) * 100) / 100;
    libraryZoomRef.current = next;
    setLibraryZoom(next);
    setZoomHud(`${Math.round(next * 100)}%`);
    clearTimeout(zoomHudTimer.current);
    zoomHudTimer.current = setTimeout(() => setZoomHud(''), 1200);
    clearTimeout(zoomSaveTimer.current);
    zoomSaveTimer.current = setTimeout(() => {
      zoomSaveTimer.current = undefined;
      player.patchSettings({ libraryZoom: next });
    }, 250);
  }, [player.patchSettings]);
  const refreshDuplicates = useCallback(async () => {
    if (!api?.getDuplicates) return { groups: [], ignoredGroups: [] } as DuplicateReport;
    try {
      const report = await api.getDuplicates();
      setDuplicateReport(report);
      return report;
    } catch {
      return { groups: [], ignoredGroups: [] } as DuplicateReport;
    }
  }, [api]);
  useEffect(() => {
    if (!api?.getDuplicates || loading) return;
    void refreshDuplicates();
  }, [api, loading, library.works, library.playlists, library.settings.ignoredDuplicateRjIds, refreshDuplicates]);
  const duplicateCountByRj = new Map<string, number>();
  for (const group of duplicateReport.groups) duplicateCountByRj.set(group.rjId, group.works.length);
  const activeDuplicateCount = duplicateReport.groups.length;
  const totalDuplicateGroups = activeDuplicateCount + duplicateReport.ignoredGroups.length;
  const inLibraryCollection = !loading && !selected && !playlistDialog && organizeWorkIds === undefined && !duplicateModal.open && ['all', 'recent', 'favorites', 'playlist', 'root'].includes(view);
  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      if (!inLibraryCollection || !event.ctrlKey || event.deltaY === 0) return;
      event.preventDefault();
      applyLibraryZoom(libraryZoomRef.current + (event.deltaY < 0 ? 0.1 : -0.1));
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => window.removeEventListener('wheel', onWheel);
  }, [inLibraryCollection, applyLibraryZoom]);
  useEffect(() => api?.onBatchSyncProgress(progress => setBatchProgress({ processed: progress.processed, total: progress.total })), [api]);
  useEffect(() => api?.onBatchOrganizeProgress?.(progress => setBatchProgress({ processed: progress.processed, total: progress.total })), [api]);
  useEffect(() => api?.onLibraryChanged?.(() => {
    void api.getLibrary().then(setLibrary).catch(() => {});
  }), [api]);
  useEffect(() => {
    if (view === 'playlist' && playlistId && !library.playlists.some(item => item.id === playlistId)) {
      openPage({ view: 'all', selected: null, playlistId: null, rootId: null });
    }
  }, [library.playlists, view, playlistId, openPage]);
  useEffect(() => {
    if (view === 'root' && activeRootId && !library.roots.some(item => item.id === activeRootId)) {
      openPage({ view: 'all', selected: null, playlistId: null, rootId: null });
    }
  }, [library.roots, view, activeRootId, openPage]);
  const modalOpen = Boolean(playlistDialog) || organizeWorkIds !== undefined || duplicateModal.open || updateDialogOpen || hiddenModalOpen || deleteWorksOpen;
  useEffect(() => api?.onNavigate(direction => { if (!modalOpen) goSideHistory(direction); }), [api, goSideHistory, modalOpen]);
  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return;
      event.preventDefault();
      event.stopPropagation();
      if (!modalOpen) goSideHistory(event.button === 3 ? 'back' : 'forward');
    };
    const onAuxClick = (event: MouseEvent) => {
      if (event.button === 3 || event.button === 4) event.preventDefault();
    };
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('auxclick', onAuxClick, true);
    return () => { window.removeEventListener('mousedown', onMouseDown, true); window.removeEventListener('auxclick', onAuxClick, true); };
  }, [goSideHistory, modalOpen]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (modalOpen || event.defaultPrevented || event.isComposing || !(event.target instanceof HTMLElement)) return;
      const target = event.target;
      const tag = target.tagName;
      if (event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) { event.preventDefault(); goHistory(event.key === 'ArrowLeft' ? 'back' : 'forward'); }
      if (event.key === 'BrowserBack' || event.key === 'BrowserForward') { event.preventDefault(); if (!modalOpen) goSideHistory(event.key === 'BrowserBack' ? 'back' : 'forward'); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (selected || !['all', 'favorites', 'recent', 'playlist', 'root'].includes(view)) {
          openPage({ view: 'all', selected: null, playlistId: null, rootId: null, tags: appliedFilter.tags, cvs: appliedFilter.cvs });
        }
        setDraftFilter({ tags: [...appliedFilter.tags], cvs: [...appliedFilter.cvs] });
        setSearchOpen(true);
        searchRef.current?.focus();
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && (event.key === '0' || event.code === 'Digit0' || event.code === 'Numpad0') && inLibraryCollection) { event.preventDefault(); applyLibraryZoom(1); }
      if (event.key === 'Escape') {
        if (searchOpen) {
          setSearchOpen(false);
          setSearchActiveIndex(-1);
          setSearchPanelMode('history');
          setDraftFilter({ tags: [...appliedFilter.tags], cvs: [...appliedFilter.cvs] });
          searchRef.current?.blur();
          return;
        }
        if (detailView?.tab === 'subtitles' && !queueOpen && !sleepOpen) setDetailView(null);
        setQueueOpen(false); setSleepOpen(false); setMultiSelect(false); setSelectedIds(new Set());
      }
      if (event.code === 'Space' && !['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(tag) && !target.isContentEditable) { event.preventDefault(); player.toggle(); }
      if (!player.duration || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
      const shortcut = seekShortcuts.find(item => item.key === key);
      if (!shortcut || target.isContentEditable) return;
      if (target.matches('input, textarea, select') && !target.matches('.seek-row input')) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      event.preventDefault();
      player.seekBy(shortcut.seconds);
    };
    window.addEventListener('keydown', keydown); return () => window.removeEventListener('keydown', keydown);
  }, [player.toggle, player.seekBy, player.duration, goHistory, goSideHistory, openPage, modalOpen, detailView, queueOpen, sleepOpen, inLibraryCollection, applyLibraryZoom, searchOpen, selected, view, appliedFilter]);
  const run = async (label: string, action: () => Promise<unknown>) => {
    if (busy) return; setBusy(label);
    try { await action(); } catch (error) { notify(error instanceof Error ? error.message : String(error)); } finally { setBusy(''); }
  };
  const addFolder = () => {
    if (!api) { notify('请在 Windows 桌面版中添加本地文件夹。'); return; }
    void run('正在扫描文件夹…', async () => { const data = await api.addRoot(); if (data) { setLibrary(data); navigate('all'); notify(`已收录 ${data.works.length} 部作品${data.warnings.length ? '，部分目录需要检查' : ''}`); } });
  };
  const refreshLibrary = () => {
    if (!api) { notify('请在 Windows 桌面版中刷新本地文件夹。'); return; }
    if (!library.roots.length) return;
    void run('正在重新扫描…', async () => {
      const data = await api.rescan();
      setLibrary(data);
      notify('音声库已更新');
    });
  };
  const batchMatch = (workIds?: string[] | null) => void run('正在批量匹配 DLsite 资料…', async () => {
    if (!api) return;
    setBatchFailures([]);
    setBatchProgress(null);
    try {
      const result = await api.batchSyncMetadata(workIds);
      setLibrary(await api.getLibrary());
      const dupes = await refreshDuplicates();
      setBatchFailures(result.failures);
      const dupCount = result.duplicateGroups ?? dupes.groups.length;
      notify(`匹配完成：成功 ${result.matched} · 跳过 ${result.skipped} · 失败 ${result.failed}${dupCount ? ` · 发现 ${dupCount} 组重复` : ''}`);
    } finally { setBatchProgress(null); }
  });
  const toggleFavorite = async (work: Work) => { try { if (api) updateWork(await api.updateWork(work.id, { favorite: !work.favorite })); } catch (error) { notify(error); } };
  const stopMultiSelect = () => { setMultiSelect(false); setSelectedIds(new Set()); setDeleteWorksOpen(false); };
  const toggleSelected = (workId: string) => setSelectedIds(current => { const next = new Set(current); if (next.has(workId)) next.delete(workId); else next.add(workId); return next; });
  const bulkChange = (label: string, workIds: string[], action: (workId: string) => Promise<unknown>, success: string) => {
    if (!api || !workIds.length) return;
    void run(label, async () => {
      let done = 0;
      const failedIds = new Set<string>();
      for (const workId of workIds) { try { await action(workId); done++; } catch { failedIds.add(workId); } }
      setLibrary(await api.getLibrary());
      notify(`${done} 部作品${success}${failedIds.size ? `，${failedIds.size} 部未完成，请重试` : ''}`);
      if (failedIds.size) setSelectedIds(current => new Set([...current].filter(id => !workIds.includes(id) || failedIds.has(id))));
      else stopMultiSelect();
    });
  };
  const dropWorkOnPlaylist = (targetId: string, workId: string) => {
    setDraggedWorkId(null); setDropTargetId(null);
    if (!api || busy || !library.works.some(work => work.id === workId)) return;
    const target = library.playlists.find(item => item.id === targetId);
    if (!target) return;
    if (target.workIds.includes(workId)) { notify(`已在「${target.name}」中`); return; }
    void run('正在加入播放列表…', async () => { setLibrary(await api.addWorkToPlaylist(targetId, workId)); notify(`已加入「${target.name}」`); });
  };
  const recentSearches = sanitizeRecentSearches(library.settings.recentSearches);
  const searchSuggestions = filterRecentSearches(recentSearches, query);
  const activePlaylist = useMemo(
    () => library.playlists.find(playlist => playlist.id === playlistId),
    [library.playlists, playlistId],
  );
  const facetScopeWorks = useMemo(() => {
    if (view === 'favorites') return library.works.filter(work => work.favorite);
    if (view === 'recent') return library.works.filter(work => Boolean(work.lastPlayedAt));
    if (view === 'playlist') {
      if (!activePlaylist) return [];
      const ids = new Set(activePlaylist.workIds);
      return library.works.filter(work => ids.has(work.id));
    }
    if (view === 'root') return library.works.filter(work => work.rootId === activeRootId);
    return library.works;
  }, [library.works, view, activePlaylist, activeRootId]);
  const facetCatalog = useMemo(() => collectSearchFacets(facetScopeWorks), [facetScopeWorks]);
  const hasFacets = facetCatalog.tags.length > 0 || facetCatalog.cvs.length > 0;
  const visibleTagFacets = useMemo(
    () => filterFacetItems(facetCatalog.tags, query, draftFilter.tags),
    [facetCatalog.tags, query, draftFilter.tags],
  );
  const visibleCvFacets = useMemo(
    () => filterFacetItems(facetCatalog.cvs, query, draftFilter.cvs),
    [facetCatalog.cvs, query, draftFilter.cvs],
  );
  const appliedCount = appliedFilter.tags.length + appliedFilter.cvs.length;
  const draftCount = draftFilter.tags.length + draftFilter.cvs.length;
  const showSearchMenu = searchOpen && (searchSuggestions.length > 0 || hasFacets || appliedCount > 0 || draftCount > 0);
  const saveRecentSearches = useCallback((next: string[]) => {
    setLibrary(current => ({ ...current, settings: { ...current.settings, recentSearches: next } }));
    void api?.saveSettings({ recentSearches: next }).catch(() => {});
  }, [api]);
  const recordRecentSearch = useCallback((rawTerm: string) => {
    const trimmed = rawTerm.trim();
    if (!trimmed) return;
    const current = sanitizeRecentSearches(library.settings.recentSearches);
    if (current[0] === trimmed) return;
    saveRecentSearches(pushRecentSearch(current, trimmed));
  }, [library.settings.recentSearches, saveRecentSearches]);
  const closeSearchMenu = useCallback(() => {
    setSearchOpen(false);
    setSearchActiveIndex(-1);
    setSearchPanelMode('history');
    setDraftFilter({ tags: [...appliedFilter.tags], cvs: [...appliedFilter.cvs] });
    searchRef.current?.blur();
  }, [appliedFilter]);
  const openFacetsPanel = () => {
    if (!searchOpen) setDraftFilter({ tags: [...appliedFilter.tags], cvs: [...appliedFilter.cvs] });
    setSearchPanelMode('facets');
    setSearchActiveIndex(-1);
    setSearchOpen(true);
  };
  const toggleFacetsPanel = () => {
    if (searchPanelMode === 'facets') {
      setSearchPanelMode('history');
      setSearchActiveIndex(-1);
    } else {
      openFacetsPanel();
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
  const collectionTargetView = () => (['all', 'favorites', 'recent', 'playlist', 'root'].includes(view) ? view : 'all') as View;
  const commitFacetSearch = () => {
    if (query.trim()) recordRecentSearch(query);
    const targetView = collectionTargetView();
    openPage({
      view: targetView,
      selected: null,
      playlistId: targetView === 'playlist' ? playlistId : null,
      rootId: targetView === 'root' ? activeRootId : null,
      tags: [...draftFilter.tags],
      cvs: [...draftFilter.cvs],
    });
    setSearchOpen(false);
    setSearchPanelMode('history');
    setSearchActiveIndex(-1);
  };
  const removeAppliedFacet = (kind: 'tag' | 'cv', value: string) => {
    const targetView = collectionTargetView();
    const nextFilter: StructuredSearchFilter = kind === 'tag'
      ? { tags: toggleFacetValue(appliedFilter.tags, value), cvs: [...appliedFilter.cvs] }
      : { tags: [...appliedFilter.tags], cvs: toggleFacetValue(appliedFilter.cvs, value) };
    openPage({
      view: targetView,
      selected: null,
      playlistId: targetView === 'playlist' ? playlistId : null,
      rootId: targetView === 'root' ? activeRootId : null,
      tags: nextFilter.tags,
      cvs: nextFilter.cvs,
    });
  };
  const clearAppliedFilter = () => {
    const targetView = collectionTargetView();
    openPage({
      view: targetView,
      selected: null,
      playlistId: targetView === 'playlist' ? playlistId : null,
      rootId: targetView === 'root' ? activeRootId : null,
      tags: [],
      cvs: [],
    });
  };
  const applyRecentSearch = (term: string) => {
    setQuery(term);
    recordRecentSearch(term);
    setSearchOpen(false);
    setSearchPanelMode('history');
    setSearchActiveIndex(-1);
    if (selected || !['all', 'favorites', 'recent', 'playlist', 'root'].includes(view)) {
      openPage({ view: 'all', selected: null, playlistId: null, rootId: null, tags: appliedFilter.tags, cvs: appliedFilter.cvs });
    }
  };
  useEffect(() => {
    if (!searchOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(event.target as Node)) {
        closeSearchMenu();
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [searchOpen, closeSearchMenu]);
  const navigate = (nextView: View, nextPlaylistId: string | null = null, nextRootId: string | null = null) => { openPage({ view: nextView, selected: null, playlistId: nextPlaylistId, rootId: nextRootId }); setQuery(''); setFormat('all'); setSort(nextView === 'playlist' ? 'playlist' : nextView === 'recent' ? 'recent' : 'added'); };
  const openWork = (workId: string) => {
    if (query.trim()) recordRecentSearch(query);
    setSearchOpen(false);
    setSearchPanelMode('history');
    openPage({ view, selected: workId, playlistId, rootId: activeRootId, tags: appliedFilter.tags, cvs: appliedFilter.cvs });
  };
  const filterByTag = (tag: string) => { setQuery(''); setFormat('all'); openPage({ view: 'all', selected: null, playlistId: null, rootId: null, tags: [tag], cvs: [] }); };
  const activeWork = library.works.find(work => work.id === selected);
  const activeRoot = library.roots.find(root => root.id === activeRootId);
  const activeRootWorkIds = view === 'root' && activeRootId
    ? library.works.filter(work => work.rootId === activeRootId).map(work => work.id)
    : null;
  const collectionActionIds = view === 'root' ? activeRootWorkIds : null;
  const collectionActionCount = view === 'root' ? (activeRootWorkIds?.length ?? 0) : library.works.length;
  const rootCounts = new Map<string, number>();
  for (const work of library.works) rootCounts.set(work.rootId, (rootCounts.get(work.rootId) || 0) + 1);
  const indexedPlaylistCount = activePlaylist?.workIds.filter(id => library.works.some(work => work.id === id)).length || 0;
  const missingPlaylistCount = view === 'playlist' && activePlaylist ? activePlaylist.workIds.length - indexedPlaylistCount : 0;
  const allPlaylistWorksMissing = missingPlaylistCount > 0 && indexedPlaylistCount === 0;
  const checkPlaylistSources = <IconButton label="检查本地文件夹" onClick={() => navigate('sources')}><FolderOpen size={18} /></IconButton>;
  const featured = library.works.find(work => work.id === player.work?.id) || [...library.works].sort((a, b) => (b.lastPlayedAt || '').localeCompare(a.lastPlayedAt || ''))[0];
  const formats = [...new Set(library.works.flatMap(work => work.formats))].sort();
  const searchTokens = tokenizeSearchQuery(query);
  const compareWorks = (a: Work, b: Work) =>
    sort === 'playlist' && activePlaylist ? activePlaylist.workIds.indexOf(a.id) - activePlaylist.workIds.indexOf(b.id)
      : sort === 'title' ? a.title.localeCompare(b.title, 'zh-CN', { numeric: true })
        : sort === 'rj-asc' ? compareWorkCode(a, b, 'asc')
          : sort === 'rj-desc' ? compareWorkCode(a, b, 'desc')
            : sort === 'release-desc' ? compareReleaseDate(a, b, 'desc')
              : sort === 'release-asc' ? compareReleaseDate(a, b, 'asc')
                : sort === 'recent' ? (b.lastPlayedAt || '').localeCompare(a.lastPlayedAt || '')
                  : b.addedAt.localeCompare(a.addedAt);
  const filtered = facetScopeWorks.reduce<Array<{ work: Work; score: number }>>((acc, work) => {
    if (format !== 'all' && !work.formats.includes(format)) return acc;
    if (!matchesStructuredFilter(work, appliedFilter)) return acc;
    if (searchTokens.length > 0) {
      const score = scoreWorkSearch(work, searchTokens);
      if (score === 0) return acc;
      acc.push({ work, score });
    } else {
      acc.push({ work, score: 0 });
    }
    return acc;
  }, []).sort((a, b) => (searchTokens.length > 0 ? b.score - a.score : 0) || compareWorks(a.work, b.work)).map(item => item.work);
  const selectedWorks = library.works.filter(work => selectedIds.has(work.id));
  useEffect(() => { setSelectedIds(new Set()); setDeleteWorksOpen(false); }, [view, playlistId, activeRootId, appliedFilter, query, format]);
  useEffect(() => { if (!multiSelect || !selectedIds.size) setDeleteWorksOpen(false); }, [multiSelect, selectedIds.size]);
  const currentWork = library.works.find(work => work.id === player.work?.id) || player.work;
  const currentTrack = player.queue[player.index] || null;
  const desktopLyricsEnabled = desktopLyrics.enabled;
  const playingDetail = !!currentWork && !!currentTrack && activeWork?.id === currentWork.id;
  const liveAsrSettings = useMemo<LiveAsrSettings>(
    () => ({ ...defaultLiveAsr, ...(library.settings.liveAsr || {}) }),
    [library.settings.liveAsr],
  );
  const liveAsrSupported = Boolean(api?.getLiveAsrStatus && api?.focusLiveAsrTrack && api?.getLiveAsrTrackDelta);
  const liveAsrTrackActive = Boolean(liveAsrSupported && liveAsrSettings.enabled && currentWork && currentTrack);
  const needsSubtitles = desktopLyricsEnabled || (playingDetail && detailView?.tab === 'subtitles') || liveAsrTrackActive;
  const currentTrackKey = currentWork && currentTrack ? `${currentWork.id}:${currentTrack.path}` : '';
  const subtitleListSettled = Boolean(currentTrackKey && subtitleListForKey === currentTrackKey);
  const hasMatchedExternalSubtitle = useMemo(() => trackSubtitles.some(item => item.matched), [trackSubtitles]);
  const liveAsrRuntimeReady = Boolean(liveAsrStatus?.runtimeReady ?? liveAsrStatus?.runtime?.installed ?? liveAsrStatus?.runtime?.ready);
  const liveAsrModelReady = Boolean(liveAsrStatus?.modelReady);
  const liveAsrEngineReady = liveAsrRuntimeReady && liveAsrModelReady;

  const effectiveTrackSubtitles = useMemo<TrackSubtitleOption[]>(() => {
    if (!liveAsrSupported || !currentTrack) return trackSubtitles;
    const virtualOption: TrackSubtitleOption = {
      path: LIVE_ASR_SUBTITLE_PATH,
      name: '本地实时字幕',
      parent: '',
      extension: '.srt',
      format: 'live-asr',
      label: '本地实时字幕',
      matched: !hasMatchedExternalSubtitle && liveAsrSettings.enabled && liveAsrSettings.autoStartNoSubtitle,
      score: 0,
    };
    return [...trackSubtitles, virtualOption];
  }, [liveAsrSupported, currentTrack, trackSubtitles, hasMatchedExternalSubtitle, liveAsrSettings.enabled, liveAsrSettings.autoStartNoSubtitle]);

  const liveAsrSubtitleContent = useMemo<SubtitleContent | null>(() => {
    if (selectedSubtitlePath !== LIVE_ASR_SUBTITLE_PATH || !currentTrack) return null;
    return {
      path: LIVE_ASR_SUBTITLE_PATH,
      name: `${stripExtension(currentTrack.name)} · 本地实时字幕`,
      format: 'live-asr',
      timed: true,
      cues: liveAsrSession.cues,
    };
  }, [selectedSubtitlePath, currentTrack?.path, currentTrack?.name, liveAsrSession.cues]);

  const effectiveSubtitleContent = selectedSubtitlePath === LIVE_ASR_SUBTITLE_PATH
    ? liveAsrSubtitleContent
    : subtitleContent;

  const desktopLyricsContent = useMemo<SubtitleContent | null>(() => {
    if (selectedSubtitlePath !== LIVE_ASR_SUBTITLE_PATH) return subtitleContent;
    if (!liveAsrSubtitleContent) return null;
    const mode = liveAsrSettings.subtitleDisplayMode || 'bilingual';
    return {
      ...liveAsrSubtitleContent,
      cues: liveAsrSubtitleContent.cues.map(cue => ({
        ...cue,
        text: formatCueForDisplayMode(cue, mode),
      })),
    };
  }, [selectedSubtitlePath, subtitleContent, liveAsrSubtitleContent, liveAsrSettings.subtitleDisplayMode]);

  const openLiveAsrSettings = useCallback(() => {
    pendingScrollToLiveAsrRef.current = true;
    openPage({ view: 'settings', selected: null, playlistId: null, rootId: null });
  }, [openPage]);

  useEffect(() => {
    if (view !== 'settings' || !pendingScrollToLiveAsrRef.current) return;
    pendingScrollToLiveAsrRef.current = false;
    const timer = window.setTimeout(() => {
      document.getElementById('live-asr-settings')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [view]);

  const refreshLiveAsrStatus = useCallback(async () => {
    if (!api?.getLiveAsrStatus) return null;
    try {
      const next = await api.getLiveAsrStatus();
      setLiveAsrStatus(next);
      return next;
    } catch {
      return null;
    }
  }, [api]);

  const saveLiveAsrSettings = useCallback(async (next: LiveAsrSettings) => {
    if (!api) return;
    const updated = await api.saveSettings({ liveAsr: next });
    setLibrary(current => ({ ...current, settings: updated }));
    if (!next.enabled) {
      void api.stopLiveAsrTrack?.({ unload: true }).catch(() => {});
    }
  }, [api]);

  const applyLiveAsrDelta = useCallback((
    workId: string,
    trackPath: string,
    channelMode: LiveAsrChannelMode,
    modelId: string,
    delta: Partial<LiveAsrTrackDelta>,
  ) => {
    const key = `${workId}:${trackPath}:${channelMode}:${modelId}`;
    setLiveAsrSession(prev => {
      const sameKey = prev.trackKey === key;
      const base = sameKey ? prev : {
        ...EMPTY_LIVE_ASR_SESSION,
        trackKey: key,
        workId,
        trackPath,
        channelMode,
      };
      const incomingCues = Array.isArray(delta.cues) ? delta.cues : [];
      const nextCues = mergeLiveAsrCues(base.cues, incomingCues, Boolean(delta.reset));
      const nextSeq = typeof delta.seq === 'number' && Number.isFinite(delta.seq)
        ? (delta.reset ? delta.seq : Math.max(base.seq, delta.seq))
        : base.seq;
      const nextStatus = typeof delta.status === 'string' && delta.status ? delta.status : base.status;
      const nextComplete = typeof delta.complete === 'boolean' ? delta.complete : (nextStatus === 'complete' ? true : base.complete);
      const nextDuration = typeof delta.durationMs === 'number' && Number.isFinite(delta.durationMs) && delta.durationMs > 0
        ? delta.durationMs
        : base.durationMs;
      const nextBuffered = typeof delta.bufferedUntilMs === 'number' && Number.isFinite(delta.bufferedUntilMs)
        ? delta.bufferedUntilMs
        : base.bufferedUntilMs;
      const nextPct = typeof delta.progressPct === 'number' && Number.isFinite(delta.progressPct)
        ? delta.progressPct
        : base.progressPct;
      const nextRanges = Array.isArray(delta.coveredRanges) ? delta.coveredRanges : base.coveredRanges;
      const nextError = typeof delta.error === 'string' ? delta.error : (delta.status === 'error' ? base.error : '');
      if (
        sameKey
        && nextCues === base.cues
        && nextSeq === base.seq
        && nextStatus === base.status
        && nextComplete === base.complete
        && nextDuration === base.durationMs
        && nextBuffered === base.bufferedUntilMs
        && nextPct === base.progressPct
        && nextRanges === base.coveredRanges
        && nextError === base.error
      ) {
        return prev;
      }
      return {
        ...base,
        status: nextStatus,
        seq: nextSeq,
        complete: nextComplete,
        durationMs: nextDuration,
        bufferedUntilMs: nextBuffered,
        progressPct: nextPct,
        coveredRanges: nextRanges,
        cues: nextCues,
        error: nextError,
      };
    });
  }, []);

  const applyLiveAsrSnapshot = useCallback((
    workId: string,
    trackPath: string,
    channelMode: LiveAsrChannelMode,
    modelId: string,
    snapshot: LiveAsrTrackSnapshot,
  ) => {
    applyLiveAsrDelta(workId, trackPath, channelMode, modelId, {
      status: snapshot.status,
      seq: snapshot.cues ? snapshot.seq : undefined,
      complete: snapshot.complete ?? snapshot.status === 'complete',
      durationMs: snapshot.durationMs,
      bufferedUntilMs: snapshot.bufferedUntilMs,
      progressPct: snapshot.progressPct,
      coveredRanges: snapshot.coveredRanges,
      cues: snapshot.cues,
      reset: false,
      error: snapshot.error || '',
    });
  }, [applyLiveAsrDelta]);

  const liveAsrEventTargetRef = useRef({
    workId: '',
    trackPath: '',
    channelMode: 'dual-merge' as LiveAsrChannelMode,
    modelId: defaultLiveAsr.modelId,
  });
  liveAsrEventTargetRef.current = {
    workId: currentWork?.id || '',
    trackPath: currentTrack?.path || '',
    channelMode: liveAsrSettings.channelMode,
    modelId: liveAsrSettings.modelId,
  };

  useEffect(() => {
    if (!api?.getLiveAsrStatus) return;
    let active = true;
    const unsubscribe = api.onLiveAsrUpdate?.(event => {
      if (!active || !event) return;
      if (event.status) {
        setLiveAsrStatus(event.status);
      } else if (event.sidecar || event.translator || event.download !== undefined) {
        setLiveAsrStatus(prev => {
          if (!prev) return prev;
          return {
            ...prev,
            ...(event.sidecar ? {
              sidecarState: event.sidecar.sidecarState ?? prev.sidecarState,
              loadedModelId: event.sidecar.loadedModelId !== undefined ? event.sidecar.loadedModelId : prev.loadedModelId,
              activeDevice: event.sidecar.activeDevice !== undefined ? event.sidecar.activeDevice : prev.activeDevice,
              activeComputeType: event.sidecar.activeComputeType !== undefined ? event.sidecar.activeComputeType : prev.activeComputeType,
              fallbackNotice: event.sidecar.fallbackNotice !== undefined ? event.sidecar.fallbackNotice : prev.fallbackNotice,
              busy: event.sidecar.busy !== undefined ? event.sidecar.busy : prev.busy,
              error: event.sidecar.error !== undefined ? event.sidecar.error : prev.error,
            } : {}),
            ...(event.translator ? {
              translatorState: event.translator.translatorState ?? prev.translatorState,
              loadedTranslateModelId: event.translator.loadedTranslateModelId !== undefined ? event.translator.loadedTranslateModelId : prev.loadedTranslateModelId,
              translatorFallbackNotice: (event.translator.translatorFallbackNotice ?? event.translator.fallbackNotice) !== undefined
                ? (event.translator.translatorFallbackNotice ?? event.translator.fallbackNotice)
                : prev.translatorFallbackNotice,
              translatorError: (event.translator.translatorError ?? event.translator.error) !== undefined
                ? (event.translator.translatorError ?? event.translator.error)
                : prev.translatorError,
            } : {}),
            ...(event.download !== undefined ? { download: event.download } : {}),
          };
        });
      }
      // 恢复旧进度时，补译事件可能早于首次拉取抵达。序号不连续时改用同一事件中的完整快照。
      const current = liveAsrSessionRef.current;
      const deltaPayload = event.track?.cues && event.delta && event.delta.seq > current.seq + 1
        ? event.track
        : (event.delta ?? event.track);
      const target = liveAsrEventTargetRef.current;
      const evWorkId = event.workId || deltaPayload?.workId || '';
      const evTrackPath = event.trackPath || deltaPayload?.trackPath || '';
      const evChannelMode = event.track?.channelMode || deltaPayload?.channelMode || '';
      const evModelId = event.track?.modelId || deltaPayload?.modelId || '';
      if (
        deltaPayload
        && target.workId
        && target.trackPath
        && (!evWorkId || evWorkId === target.workId)
        && (!evTrackPath || evTrackPath === target.trackPath)
        && (!evChannelMode || evChannelMode === target.channelMode)
        && (!evModelId || evModelId === target.modelId)
      ) {
        applyLiveAsrDelta(target.workId, target.trackPath, target.channelMode, target.modelId, deltaPayload);
      }
    });
    void refreshLiveAsrStatus();
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [api, refreshLiveAsrStatus, applyLiveAsrDelta]);

  useEffect(() => {
    if (!api?.getLiveAsrStatus) return;
    const fast = view === 'settings' && Boolean(liveAsrStatus?.download?.active);
    if (view !== 'settings' && !liveAsrStatus?.download?.active) return;
    const timer = window.setInterval(() => void refreshLiveAsrStatus(), fast ? 1500 : 5000);
    return () => window.clearInterval(timer);
  }, [api, view, liveAsrStatus?.download?.active, refreshLiveAsrStatus]);

  const openPlayingWork = () => {
    if (!currentWork) return;
    // Re-selecting the current page should reset its tab and directory without pushing history.
    setDetailView(null);
    setQueueOpen(false);
    setSleepOpen(false);
    contentRef.current?.scrollTo({ top: 0 });
    openWork(currentWork.id);
  };
  useEffect(() => {
    subtitleListCache.current.clear();
    subtitleContentCache.current.clear();
  }, [library.roots, library.works.length]);
  useEffect(() => {
    if (!needsSubtitles || !api || !currentWork || !currentTrack) {
      if (!currentWork || !currentTrack) {
        setTrackSubtitles([]);
        setSubtitleListForKey('');
        setSelectedSubtitlePath(null);
        setSubtitleContent(null);
        setSubtitleError('');
        setSubtitleListLoading(false);
        setSubtitleContentLoading(false);
      }
      return;
    }
    const workId = currentWork.id;
    const trackPath = currentTrack.path;
    const cacheKey = `${workId}:${trackPath}`;
    const pickDefaultSubtitle = (list: TrackSubtitleOption[]) => {
      const matchedExt = list.find(item => item.matched)?.path ?? null;
      if (matchedExt) return matchedExt;
      if (liveAsrSupported && liveAsrSettings.enabled && liveAsrSettings.autoStartNoSubtitle) {
        return LIVE_ASR_SUBTITLE_PATH;
      }
      return null;
    };
    const cached = subtitleListCache.current.get(cacheKey);
    if (cached) {
      const nextSub = pickDefaultSubtitle(cached);
      const cachedBody = nextSub && nextSub !== LIVE_ASR_SUBTITLE_PATH
        ? subtitleContentCache.current.get(`${workId}:${nextSub}`) ?? null
        : null;
      setTrackSubtitles(cached);
      setSubtitleListForKey(cacheKey);
      setSelectedSubtitlePath(nextSub);
      setSubtitleContent(cachedBody);
      setSubtitleError('');
      setSubtitleListLoading(false);
      return;
    }
    let active = true;
    setTrackSubtitles([]);
    setSubtitleListForKey('');
    setSelectedSubtitlePath(null);
    setSubtitleContent(null);
    setSubtitleError('');
    setSubtitleListLoading(true);
    void api.getTrackSubtitles(workId, trackPath)
      .then(list => {
        if (!active) return;
        setBoundedCache(subtitleListCache.current, cacheKey, list);
        const nextSub = pickDefaultSubtitle(list);
        const cachedBody = nextSub && nextSub !== LIVE_ASR_SUBTITLE_PATH
          ? subtitleContentCache.current.get(`${workId}:${nextSub}`) ?? null
          : null;
        setTrackSubtitles(list);
        setSubtitleListForKey(cacheKey);
        setSelectedSubtitlePath(nextSub);
        setSubtitleContent(cachedBody);
        setSubtitleListLoading(false);
      })
      .catch(error => {
        if (!active) return;
        setSubtitleListForKey(cacheKey);
        setSubtitleError(error instanceof Error ? error.message : String(error));
        setSubtitleListLoading(false);
      });
    return () => { active = false; };
  }, [needsSubtitles, api, currentWork?.id, currentTrack?.path, subtitleReloadKey]);

  // 无外挂字幕且用户在播放中途开启实时字幕时，自动切换到虚拟实时字幕轨
  useEffect(() => {
    if (!subtitleListSettled || !liveAsrSupported) return;
    if (!selectedSubtitlePath && !hasMatchedExternalSubtitle && liveAsrSettings.enabled && liveAsrSettings.autoStartNoSubtitle) {
      setSelectedSubtitlePath(LIVE_ASR_SUBTITLE_PATH);
    }
  }, [subtitleListSettled, liveAsrSupported, selectedSubtitlePath, hasMatchedExternalSubtitle, liveAsrSettings.enabled, liveAsrSettings.autoStartNoSubtitle]);

  useEffect(() => {
    if (!needsSubtitles || !api || !currentWork || !selectedSubtitlePath || selectedSubtitlePath === LIVE_ASR_SUBTITLE_PATH) {
      if (!selectedSubtitlePath || selectedSubtitlePath === LIVE_ASR_SUBTITLE_PATH) {
        setSubtitleContent(null);
        setSubtitleContentLoading(false);
      }
      return;
    }
    const workId = currentWork.id;
    const subPath = selectedSubtitlePath;
    const cacheKey = `${workId}:${subPath}`;
    const cached = subtitleContentCache.current.get(cacheKey);
    if (cached) {
      setSubtitleContent(cached);
      setSubtitleError('');
      setSubtitleContentLoading(false);
      return;
    }
    let active = true;
    setSubtitleContentLoading(true);
    setSubtitleError('');
    void api.getSubtitle(workId, subPath)
      .then(data => {
        if (!active) return;
        setBoundedCache(subtitleContentCache.current, cacheKey, data);
        setSubtitleContent(data);
        setSubtitleContentLoading(false);
      })
      .catch(error => {
        if (!active) return;
        setSubtitleError(error instanceof Error ? error.message : String(error));
        setSubtitleContentLoading(false);
      });
    return () => { active = false; };
  }, [needsSubtitles, api, currentWork?.id, selectedSubtitlePath, subtitleReloadKey]);

  // 音轨、声道策略或模型切换时重置当前实时字幕会话缓存，避免跨轨或跨模型混淆
  const activeLiveAsrKey = currentWork && currentTrack
    ? `${currentWork.id}:${currentTrack.path}:${liveAsrSettings.channelMode}:${liveAsrSettings.modelId}`
    : '';
  useEffect(() => {
    if (!activeLiveAsrKey) {
      setLiveAsrSession(EMPTY_LIVE_ASR_SESSION);
      return;
    }
    setLiveAsrSession(prev => (
      prev.trackKey === activeLiveAsrKey
        ? prev
        : {
          ...EMPTY_LIVE_ASR_SESSION,
          trackKey: activeLiveAsrKey,
          workId: currentWork!.id,
          trackPath: currentTrack!.path,
          channelMode: liveAsrSettings.channelMode,
        }
    ));
  }, [activeLiveAsrKey, currentWork?.id, currentTrack?.path, liveAsrSettings.channelMode]);

  // 即使模型已移除，也让宿主先按音轨查找缓存。只有缺失片段才依赖识别引擎。
  const shouldTranscribeLiveAsr = Boolean(
    liveAsrSupported
    && liveAsrSettings.enabled
    && currentWork
    && currentTrack
    && subtitleListSettled
    && selectedSubtitlePath === LIVE_ASR_SUBTITLE_PATH,
  );

  const playerPositionRef = useRef(0);
  playerPositionRef.current = player.position;
  const playerDurationRef = useRef(0);
  playerDurationRef.current = player.duration;
  const playerPlayingRef = useRef(false);
  playerPlayingRef.current = player.playing;

  const pullLiveAsrDelta = useCallback(async (workId: string, trackPath: string, channelMode: LiveAsrChannelMode, modelId: string) => {
    if (!api?.getLiveAsrTrackDelta) return;
    const expectedKey = `${workId}:${trackPath}:${channelMode}:${modelId}`;
    if (liveAsrDeltaInFlightRef.current.has(expectedKey)) return;
    liveAsrDeltaInFlightRef.current.add(expectedKey);
    try {
      const curSession = liveAsrSessionRef.current;
      const afterSeq = curSession.trackKey === expectedKey ? curSession.seq : 0;
      const delta = await api.getLiveAsrTrackDelta({ workId, trackPath, afterSeq, channelMode });
      const target = liveAsrEventTargetRef.current;
      if (target.workId !== workId || target.trackPath !== trackPath || target.channelMode !== channelMode || target.modelId !== modelId) {
        return;
      }
      applyLiveAsrDelta(workId, trackPath, channelMode, modelId, delta);
    } catch {
      // 忽略瞬时轮询失败，下次自动重试
    } finally {
      liveAsrDeltaInFlightRef.current.delete(expectedKey);
    }
  }, [api, applyLiveAsrDelta]);

  const dispatchLiveAsrFocus = useCallback(async (opts: { seek: boolean; positionMs: number; playing?: boolean }) => {
    if (!api?.focusLiveAsrTrack || !currentWork || !currentTrack) return;
    const workId = currentWork.id;
    const trackPath = currentTrack.path;
    const channelMode = liveAsrSettings.channelMode;
    const modelId = liveAsrSettings.modelId;
    try {
      const snapshot = await api.focusLiveAsrTrack({
        workId,
        trackPath,
        positionMs: Math.max(0, Math.round(opts.positionMs)),
        playing: opts.playing ?? playerPlayingRef.current,
        seek: opts.seek,
        enabled: true,
        channelMode,
        durationMs: playerDurationRef.current > 0 ? Math.round(playerDurationRef.current * 1000) : undefined,
      });
      const target = liveAsrEventTargetRef.current;
      if (target.workId !== workId || target.trackPath !== trackPath || target.channelMode !== channelMode || target.modelId !== modelId) return;
      applyLiveAsrSnapshot(workId, trackPath, channelMode, modelId, snapshot);
      const curSeq = liveAsrSessionRef.current.trackKey === `${workId}:${trackPath}:${channelMode}:${modelId}`
        ? liveAsrSessionRef.current.seq
        : 0;
      if (!snapshot.cues?.length && (snapshot.seq !== curSeq || (curSeq === 0 && snapshot.status !== 'unavailable'))) {
        void pullLiveAsrDelta(workId, trackPath, channelMode, modelId);
      }
    } catch (error) {
      const target = liveAsrEventTargetRef.current;
      if (target.workId !== workId || target.trackPath !== trackPath || target.channelMode !== channelMode || target.modelId !== modelId) return;
      applyLiveAsrDelta(workId, trackPath, channelMode, modelId, {
        status: 'error',
        error: formatIpcError(error),
      });
    }
  }, [api, currentWork, currentTrack, liveAsrSettings.channelMode, liveAsrSettings.modelId, applyLiveAsrSnapshot, applyLiveAsrDelta, pullLiveAsrDelta]);

  // 毫秒级 Seek P0 抢占：首次点击/跳转立即下发 seek: true，连续拖动进度条 90ms 合并防抖
  liveAsrSeekHandlerRef.current = (seconds: number) => {
    if (!shouldTranscribeLiveAsr) return;
    const positionMs = Math.max(0, Math.round(seconds * 1000));
    const now = performance.now();
    clearTimeout(liveAsrSeekTimerRef.current);
    if (now - liveAsrLastSeekAtRef.current >= 90) {
      liveAsrLastSeekAtRef.current = now;
      void dispatchLiveAsrFocus({ seek: true, positionMs });
    } else {
      liveAsrSeekTimerRef.current = setTimeout(() => {
        liveAsrLastSeekAtRef.current = performance.now();
        void dispatchLiveAsrFocus({ seek: true, positionMs });
      }, 90);
    }
  };
  useEffect(() => () => clearTimeout(liveAsrSeekTimerRef.current), [activeLiveAsrKey]);

  // 聚焦当前实时字幕音轨，并在退出实时字幕或关闭开关时立刻释放后台任务
  useEffect(() => {
    if (!shouldTranscribeLiveAsr) {
      if (liveAsrWasTranscribingRef.current) {
        liveAsrWasTranscribingRef.current = false;
        clearTimeout(liveAsrSeekTimerRef.current);
        void api?.stopLiveAsrTrack?.({ unload: false }).catch(() => {});
      }
      return;
    }
    liveAsrWasTranscribingRef.current = true;
    void dispatchLiveAsrFocus({
      seek: false,
      positionMs: Math.round(playerPositionRef.current * 1000),
      playing: player.playing,
    });
  }, [
    shouldTranscribeLiveAsr,
    liveAsrEngineReady,
    api,
    currentWork?.id,
    currentTrack?.path,
    player.playing,
    liveAsrSettings.channelMode,
    liveAsrSettings.modelId,
    liveAsrSettings.preloadMode,
    liveAsrSettings.saveBesideAudio,
    liveAsrSettings.translateEnabled,
    liveAsrSettings.translateProvider,
    liveAsrSettings.translateModelId,
    subtitleReloadKey,
    dispatchLiveAsrFocus,
  ]);

  // 正常播放不会触发 seek。滚动预读需要跟随播放位置推进，已完成的音轨无需心跳。
  useEffect(() => {
    if (!shouldTranscribeLiveAsr || !liveAsrEngineReady || !player.playing
      || liveAsrSettings.preloadMode !== 'lookahead' || liveAsrSession.complete) return;
    const timer = window.setInterval(() => {
      if (liveAsrSessionRef.current.complete || !playerPlayingRef.current) return;
      void dispatchLiveAsrFocus({ seek: false, positionMs: Math.round(playerPositionRef.current * 1000) });
    }, 6000);
    return () => window.clearInterval(timer);
  }, [shouldTranscribeLiveAsr, liveAsrEngineReady, player.playing, liveAsrSettings.preloadMode,
    liveAsrSession.complete, dispatchLiveAsrFocus]);

  const liveAsrTranslateEngineReady = Boolean(
    liveAsrSettings.translateEnabled && (
      liveAsrSettings.translateProvider === 'openai-compat'
        ? Boolean(liveAsrSettings.translateApiBaseUrl.trim() && liveAsrSettings.translateApiModel.trim())
        : Boolean(liveAsrStatus?.translateRuntimeReady && liveAsrStatus?.translateModelReady)
    ),
  );
  const liveAsrNeedsMoreTranslation = Boolean(
    liveAsrTranslateEngineReady
    && liveAsrSession.cues.some(cue => !cue.translatedText || !cue.translatedText.trim()),
  );
  const liveAsrNeedsMoreTranslationRef = useRef(false);
  liveAsrNeedsMoreTranslationRef.current = liveAsrNeedsMoreTranslation;

  // 自适应增量拉取：语音与待补翻全部完结即停止轮询，识别中 650ms、补翻中 1000ms 拉取增量 seq
  useEffect(() => {
    if (!shouldTranscribeLiveAsr || !currentWork || !currentTrack) return;
    if (!liveAsrEngineReady && !liveAsrSession.complete) return;
    if (liveAsrSession.complete && liveAsrSession.status === 'complete' && !liveAsrNeedsMoreTranslation) return;
    const workId = currentWork.id;
    const trackPath = currentTrack.path;
    const channelMode = liveAsrSettings.channelMode;
    const modelId = liveAsrSettings.modelId;
    const intervalMs = liveAsrSession.complete && liveAsrSession.status === 'complete'
      ? 1000
      : (player.playing ? 650 : 1400);
    const timer = window.setInterval(() => {
      if (
        liveAsrSessionRef.current.complete
        && liveAsrSessionRef.current.status === 'complete'
        && !liveAsrNeedsMoreTranslationRef.current
      ) return;
      void pullLiveAsrDelta(workId, trackPath, channelMode, modelId);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [
    shouldTranscribeLiveAsr,
    liveAsrEngineReady,
    currentWork?.id,
    currentTrack?.path,
    liveAsrSettings.channelMode,
    liveAsrSettings.modelId,
    liveAsrSession.complete,
    liveAsrSession.status,
    liveAsrNeedsMoreTranslation,
    player.playing,
    pullLiveAsrDelta,
  ]);

  const toggleLiveAsrMaster = useCallback(async () => {
    if (!api) return;
    const nextEnabled = !liveAsrSettings.enabled;
    const nextSettings: LiveAsrSettings = { ...liveAsrSettings, enabled: nextEnabled };
    try {
      const updated = await api.saveSettings({ liveAsr: nextSettings });
      setLibrary(current => ({ ...current, settings: updated }));
      if (!nextEnabled) {
        clearTimeout(liveAsrSeekTimerRef.current);
        void api.stopLiveAsrTrack?.({ unload: true }).catch(() => {});
        void refreshLiveAsrStatus();
        if (!liveAsrEngineReady) {
          notify('已关闭本地实时字幕（尚未部署运行时或模型，点击右侧图标可前往偏好设置）', {
            label: '前往实时字幕设置',
            onClick: () => { setToast(''); setToastAction(null); openLiveAsrSettings(); },
          });
        } else {
          notify('已关闭电脑端实时字幕（若无手机端使用已自动释放显存）');
        }
        return;
      }
      const latestStatus = await refreshLiveAsrStatus() ?? liveAsrStatus;
      const ready = Boolean((latestStatus?.runtimeReady ?? latestStatus?.runtime?.installed) && latestStatus?.modelReady);
      if (!hasMatchedExternalSubtitle && currentTrack && !selectedSubtitlePath) {
        setSelectedSubtitlePath(LIVE_ASR_SUBTITLE_PATH);
      }
      if (!ready) {
        notify('已开启实时字幕，可读取已有缓存。识别新片段需部署运行时和模型。', {
          label: '前往实时字幕设置',
          onClick: () => { setToast(''); setToastAction(null); openLiveAsrSettings(); },
        });
      } else {
        notify('已开启本地实时字幕');
      }
    } catch (error) {
      notify(error);
    }
  }, [api, liveAsrSettings, liveAsrStatus, liveAsrEngineReady, hasMatchedExternalSubtitle, currentTrack, selectedSubtitlePath, refreshLiveAsrStatus, openLiveAsrSettings, notify]);

  const cycleLiveAsrChannelMode = useCallback(() => {
    if (!api) return;
    const idx = LIVE_ASR_CHANNEL_CYCLE.indexOf(liveAsrSettings.channelMode);
    const nextMode = LIVE_ASR_CHANNEL_CYCLE[(idx + 1) % LIVE_ASR_CHANNEL_CYCLE.length];
    void saveLiveAsrSettings({ ...liveAsrSettings, channelMode: nextMode })
      .then(() => notify(`声道识别策略已切换为：${LIVE_ASR_CHANNEL_NAMES[nextMode]}`))
      .catch(notify);
  }, [api, liveAsrSettings, saveLiveAsrSettings, notify]);

  const cycleLiveAsrDisplayMode = useCallback(() => {
    if (!api) return;
    const idx = LIVE_ASR_DISPLAY_CYCLE.indexOf(liveAsrSettings.subtitleDisplayMode || 'bilingual');
    const nextMode = LIVE_ASR_DISPLAY_CYCLE[(idx + 1) % LIVE_ASR_DISPLAY_CYCLE.length];
    void saveLiveAsrSettings({ ...liveAsrSettings, subtitleDisplayMode: nextMode })
      .then(() => notify(`实时字幕显示模式：${LIVE_ASR_DISPLAY_NAMES[nextMode]}`))
      .catch(notify);
  }, [api, liveAsrSettings, saveLiveAsrSettings, notify]);

  const exportLiveAsrSrt = useCallback(async () => {
    if (!api?.exportLiveAsrSrt || !currentWork || !currentTrack || liveAsrExporting) return;
    setLiveAsrExporting(true);
    try {
      const res = await api.exportLiveAsrSrt({
        workId: currentWork.id,
        trackPath: currentTrack.path,
        mode: 'dialog',
        channelMode: liveAsrSettings.channelMode,
        displayMode: liveAsrSettings.subtitleDisplayMode,
      });
      if (res?.exported) {
        const namePart = res.fileName ? `：${res.fileName}` : '';
        const countPart = res.cueCount ? `（${res.cueCount} 句）` : '';
        notify(`已导出实时字幕${namePart}${countPart}`);
      } else if (res && !res.canceled && res.error) {
        notify(res.error);
      }
    } catch (error) {
      notify(error);
    } finally {
      setLiveAsrExporting(false);
    }
  }, [api, currentWork, currentTrack, liveAsrSettings.channelMode, liveAsrSettings.subtitleDisplayMode, liveAsrExporting, notify]);

  const liveAsrEngineBusy = Boolean(
    liveAsrStatus?.activeTask || liveAsrStatus?.busy
    || ['starting', 'loading', 'running', 'busy', 'transcribing'].includes(liveAsrStatus?.sidecarState || '')
    || ['starting', 'loading', 'busy', 'translating'].includes(liveAsrStatus?.translatorState || ''),
  );
  const liveAsrLanActive = liveAsrEngineBusy && Boolean(
    liveAsrStatus?.activeTask?.clientId?.startsWith('lan:')
    ?? ((liveAsrStatus?.lanActiveClients ?? 0) > 0),
  );

  const liveAsrIndicatorState = useMemo<'off' | 'running' | 'ready' | 'setup' | 'downloading' | 'error'>(() => {
    if (liveAsrStatus?.download?.active) return 'downloading';
    if (!liveAsrSettings.enabled) {
      if (liveAsrEngineBusy) return 'running';
      return 'off';
    }
    if (liveAsrStatus && !liveAsrEngineReady) {
      if (liveAsrEngineBusy) return 'running';
      return shouldTranscribeLiveAsr && liveAsrSession.complete ? 'ready' : 'setup';
    }
    if (
      liveAsrStatus?.error
      || liveAsrStatus?.sidecarState === 'circuit-open'
      || liveAsrStatus?.sidecarState === 'error'
      || (selectedSubtitlePath === LIVE_ASR_SUBTITLE_PATH && liveAsrSession.error)
    ) return 'error';
    if (
      (shouldTranscribeLiveAsr && ['starting', 'transcribing', 'running', 'buffering', 'loading'].includes(liveAsrSession.status))
      || liveAsrEngineBusy
    ) {
      return 'running';
    }
    return 'ready';
  }, [liveAsrSettings.enabled, liveAsrStatus, liveAsrEngineReady, liveAsrEngineBusy, selectedSubtitlePath, liveAsrSession.complete, liveAsrSession.error, liveAsrSession.status, shouldTranscribeLiveAsr]);

  const liveAsrButtonLabel = useMemo(() => {
    if (liveAsrIndicatorState === 'downloading') return '本地实时字幕：正在下载组件';
    if (!liveAsrSettings.enabled) {
      if (liveAsrLanActive) {
        return '手机端正在使用本机显卡生成实时字幕（点击开启电脑端实时字幕，右键前往设置）';
      }
      return '开启电脑端实时字幕';
    }
    if (liveAsrIndicatorState === 'setup') return '本地实时字幕：尚未下载运行时或模型（点击关闭，右键前往设置）';
    if (liveAsrIndicatorState === 'error') return '本地实时字幕：运行异常（点击关闭，右键前往设置）';
    if (liveAsrLanActive) return '本地实时字幕：正在为手机端识别（点击关闭电脑端实时字幕，右键前往设置）';
    if (liveAsrIndicatorState === 'running') return '本地实时字幕：正在识别或翻译中（点击关闭电脑端实时字幕）';
    return '关闭电脑端实时字幕';
  }, [liveAsrSettings.enabled, liveAsrIndicatorState, liveAsrLanActive]);

  const lyricsSyncTimerRef = useRef<number>(0);
  const lyricsMetaKeyRef = useRef('');
  // 悬浮窗按顺序切换字幕。没有引擎也没有已读台词时，跳过空的实时选项。
  const lyricsSubtitleOptions = useMemo(() => {
    if (selectedSubtitlePath === LIVE_ASR_SUBTITLE_PATH
      || (liveAsrSettings.enabled && (liveAsrEngineReady || liveAsrSession.cues.length))) {
      return effectiveTrackSubtitles;
    }
    return trackSubtitles;
  }, [selectedSubtitlePath, liveAsrSettings.enabled, liveAsrEngineReady,
    liveAsrSession.cues.length, effectiveTrackSubtitles, trackSubtitles]);
  const liveAsrTranslatedCount = useMemo(
    () => liveAsrSession.cues.reduce((count, cue) => count + (cue.translatedText && cue.translatedText.trim() ? 1 : 0), 0),
    [liveAsrSession.cues],
  );
  useEffect(() => {
    if (!api?.syncDesktopLyricsPlayback || !desktopLyricsEnabled) return;
    const metaKey = [
      currentWork?.id ?? '',
      currentTrack?.path ?? '',
      player.playing ? '1' : '0',
      player.settings.playbackRate,
      player.settings.theme,
      selectedSubtitlePath ?? '',
      desktopLyricsContent?.path ?? '',
      desktopLyricsContent?.cues.length ?? 0,
      selectedSubtitlePath === LIVE_ASR_SUBTITLE_PATH ? liveAsrSession.seq : 0,
      selectedSubtitlePath === LIVE_ASR_SUBTITLE_PATH ? liveAsrTranslatedCount : 0,
      selectedSubtitlePath === LIVE_ASR_SUBTITLE_PATH ? liveAsrSettings.subtitleDisplayMode : '',
      subtitleListLoading || subtitleContentLoading ? '1' : '0',
      lyricsSubtitleOptions.length,
    ].join('|');
    const now = performance.now();
    const metaChanged = metaKey !== lyricsMetaKeyRef.current;
    if (!metaChanged && now - lyricsSyncTimerRef.current < 220) return;
    lyricsMetaKeyRef.current = metaKey;
    lyricsSyncTimerRef.current = now;
    api.syncDesktopLyricsPlayback({
      workId: currentWork?.id ?? null,
      workTitle: currentWork?.title ?? '',
      circle: currentWork?.circle ?? '',
      trackPath: currentTrack?.path ?? null,
      trackTitle: currentTrack ? stripExtension(currentTrack.name) : '',
      playing: player.playing,
      positionMs: Math.round(player.position * 1000),
      durationMs: Math.round(player.duration * 1000),
      playbackRate: player.settings.playbackRate,
      syncTimestamp: Date.now(),
      theme: player.settings.theme,
      subtitles: lyricsSubtitleOptions,
      selectedSubtitlePath,
      content: desktopLyricsContent,
      loading: subtitleListLoading || subtitleContentLoading,
    });
  }, [
    api,
    desktopLyricsEnabled,
    currentWork?.id,
    currentWork?.title,
    currentWork?.circle,
    currentTrack?.path,
    currentTrack?.name,
    player.playing,
    player.position,
    player.duration,
    player.settings.playbackRate,
    player.settings.theme,
    lyricsSubtitleOptions,
    selectedSubtitlePath,
    desktopLyricsContent,
    liveAsrSession.seq,
    liveAsrTranslatedCount,
    liveAsrSettings.subtitleDisplayMode,
    subtitleListLoading,
    subtitleContentLoading,
  ]);

  const lyricsCmdRef = useRef({
    toggle: player.toggle,
    next: player.next,
    seek: player.seek,
    subtitles: effectiveTrackSubtitles,
  });
  lyricsCmdRef.current = {
    toggle: player.toggle,
    next: player.next,
    seek: player.seek,
    subtitles: effectiveTrackSubtitles,
  };
  useEffect(() => api?.onDesktopLyricsCommand?.((command: DesktopLyricsCommand) => {
    const cur = lyricsCmdRef.current;
    if (command.type === 'toggle-play') cur.toggle();
    else if (command.type === 'prev-track') cur.next(-1);
    else if (command.type === 'next-track') cur.next(1);
    else if (command.type === 'seek' && Number.isFinite(command.seconds)) {
      lyricsSyncTimerRef.current = 0;
      cur.seek(command.seconds);
    } else if (command.type === 'select-subtitle' && command.path) {
      if (cur.subtitles.some(item => item.path === command.path)) {
        setSelectedSubtitlePath(command.path);
      }
    }
  }), [api]);

  const toggleDesktopLyrics = useCallback(() => {
    if (!api?.updateDesktopLyricsSettings) return;
    const nextEnabled = !desktopLyrics.enabled;
    setDesktopLyrics(prev => ({ ...prev, enabled: nextEnabled }));
    void api.updateDesktopLyricsSettings({ enabled: nextEnabled }).then(setDesktopLyrics).catch(error => {
      setDesktopLyrics(prev => ({ ...prev, enabled: !nextEnabled }));
      notify(error instanceof Error ? error.message : String(error));
    });
  }, [api, desktopLyrics.enabled, notify]);

  const toggleDesktopLyricsLock = useCallback(() => {
    if (!api?.updateDesktopLyricsSettings) return;
    const nextLocked = !desktopLyrics.locked;
    setDesktopLyrics(prev => ({ ...prev, locked: nextLocked }));
    void api.updateDesktopLyricsSettings({ locked: nextLocked }).then(setDesktopLyrics).catch(error => {
      setDesktopLyrics(prev => ({ ...prev, locked: !nextLocked }));
      notify(error instanceof Error ? error.message : String(error));
    });
  }, [api, desktopLyrics.locked, notify]);

  const changeDesktopLyricsCompactContext = useCallback((compactContext: DesktopLyricsCompactContext) => {
    if (!api?.updateDesktopLyricsSettings) return;
    const prevContext = desktopLyrics.compactContext;
    setDesktopLyrics(prev => ({ ...prev, compactContext }));
    void api.updateDesktopLyricsSettings({ compactContext }).then(setDesktopLyrics).catch(error => {
      setDesktopLyrics(prev => ({ ...prev, compactContext: prevContext }));
      notify(error instanceof Error ? error.message : String(error));
    });
  }, [api, desktopLyrics.compactContext, notify]);

  const subtitlePanel = playingDetail ? (
    <TrackSubtitle
      subtitles={effectiveTrackSubtitles}
      selectedPath={selectedSubtitlePath}
      content={effectiveSubtitleContent}
      loading={subtitleListLoading || subtitleContentLoading}
      error={subtitleError}
      positionMs={player.position * 1000}
      onSeek={player.seek}
      onSelectSubtitle={setSelectedSubtitlePath}
      onRetry={() => {
        if (selectedSubtitlePath === LIVE_ASR_SUBTITLE_PATH) {
          void refreshLiveAsrStatus();
          setSubtitleReloadKey(key => key + 1);
          return;
        }
        subtitleListCache.current.delete(currentWork.id + ':' + currentTrack.path);
        if (selectedSubtitlePath) subtitleContentCache.current.delete(currentWork.id + ':' + selectedSubtitlePath);
        setSubtitleReloadKey(key => key + 1);
      }}
      liveAsr={liveAsrSupported ? {
        supported: liveAsrSupported,
        enabled: liveAsrSettings.enabled,
        runtimeReady: liveAsrRuntimeReady || liveAsrSession.complete,
        modelReady: liveAsrModelReady || liveAsrSession.complete,
        status: liveAsrSession.status,
        progressPct: liveAsrSession.progressPct,
        durationMs: liveAsrSession.durationMs || Math.round(player.duration * 1000),
        bufferedUntilMs: liveAsrSession.bufferedUntilMs,
        coveredRanges: liveAsrSession.coveredRanges,
        channelMode: liveAsrSettings.channelMode,
        displayMode: liveAsrSettings.subtitleDisplayMode,
        translateEnabled: liveAsrSettings.translateEnabled,
        exporting: liveAsrExporting,
        error: liveAsrSession.error || (liveAsrSession.complete ? '' : liveAsrStatus?.error) || '',
        onCycleChannelMode: cycleLiveAsrChannelMode,
        onCycleDisplayMode: cycleLiveAsrDisplayMode,
        onExportSrt: api?.exportLiveAsrSrt ? () => void exportLiveAsrSrt() : undefined,
        onEnableLiveAsr: () => {
          void saveLiveAsrSettings({ ...liveAsrSettings, enabled: true }).then(() => {
            setSelectedSubtitlePath(LIVE_ASR_SUBTITLE_PATH);
            void refreshLiveAsrStatus();
          }).catch(notify);
        },
        onOpenLiveAsrSettings: openLiveAsrSettings,
        onSelectLiveAsr: () => setSelectedSubtitlePath(LIVE_ASR_SUBTITLE_PATH),
      } : undefined}
    />
  ) : null;

  return <div className="app">
    <div className="titlebar"><span>音境 <span className="titlebar-sub">おんきょう · OnKyou</span></span><div className="window-controls"><button aria-label="最小化" onClick={() => window.onkyou?.windowControl('minimize')}><Minus size={15} /></button><button aria-label="最大化" onClick={() => window.onkyou?.windowControl('maximize')}><Maximize2 size={12} /></button><button className="window-close" aria-label="关闭窗口" onClick={() => window.onkyou?.windowControl('close')}><X size={17} /></button></div></div>
    <aside className="sidebar">
      <button className="brand" onClick={() => navigate('all')} aria-label="音境首页"><img className="brand-symbol" src="./icon.png" alt="" /><span>音境<small>おんきょう · OnKyou</small></span></button>
      <nav aria-label="主导航">
        <button className={view === 'all' && !selected ? 'nav-item selected' : 'nav-item'} onClick={() => navigate('all')}><LibraryIcon size={19} />全部作品<span>{library.works.length || ''}</span></button>
        <button className={view === 'recent' ? 'nav-item selected' : 'nav-item'} onClick={() => navigate('recent')}><Clock3 size={19} />最近收听</button>
        <button className={view === 'favorites' ? 'nav-item selected' : 'nav-item'} onClick={() => navigate('favorites')}><Heart size={19} />我的收藏<span>{library.works.filter(work => work.favorite).length || ''}</span></button>
      </nav>
      <div className="sidebar-divider" />
      <div className="sidebar-label sidebar-label-row">我的播放列表<IconButton label="新建播放列表" onClick={() => setPlaylistDialog({ mode: 'create' })} disabled={!api}><Plus size={17} /></IconButton></div>
      <nav className="playlist-shortcuts" aria-label="播放列表">
        {library.roots.map(root => <button key={`root:${root.id}`} title={`${root.name} · ${root.path}`} className={`nav-item playlist-root-item${view === 'root' && activeRootId === root.id && !selected ? ' selected' : ''}`} onClick={() => navigate('root', null, root.id)}><Folder size={18} /><span className="playlist-shortcut-name">{root.name}</span><span className="playlist-drop-hint">{rootCounts.get(root.id) || 0}</span></button>)}
        {library.roots.length > 0 && library.playlists.length > 0 && <div className="playlist-shortcuts-divider" />}
        {library.playlists.map(playlist => <button key={playlist.id} title={playlist.name} className={`nav-item${view === 'playlist' && playlistId === playlist.id && !selected ? ' selected' : ''}${dropTargetId === playlist.id ? ' drop-target' : ''}${dropTargetId === playlist.id && draggedWorkId && playlist.workIds.includes(draggedWorkId) ? ' drop-included' : ''}`} onClick={() => navigate('playlist', playlist.id)} onDragOver={event => { if (!draggedWorkId || busy) return; event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDropTargetId(playlist.id); }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropTargetId(null); }} onDrop={event => { event.preventDefault(); dropWorkOnPlaylist(playlist.id, event.dataTransfer.getData('application/x-onkyou-work')); }}><ListMusic size={18} /><span className="playlist-shortcut-name">{playlist.name}</span><span className="playlist-drop-hint">{dropTargetId === playlist.id && draggedWorkId ? playlist.workIds.includes(draggedWorkId) ? '已加入' : '加入' : playlist.workIds.length}</span></button>)}
      </nav>
      <div className="sidebar-bottom">
        <div className="sidebar-divider" />
        <div className="sidebar-label sidebar-label-row">音声来源<IconButton label="添加音声文件夹" onClick={addFolder} disabled={!!busy}><FolderPlus size={16} /></IconButton></div>
        <button className={view === 'sources' ? 'nav-item selected' : 'nav-item'} onClick={() => navigate('sources')}><FolderOpen size={19} />本地文件夹<span>{library.roots.length || ''}</span></button>
        <button className={view === 'mobile' ? 'nav-item selected' : 'nav-item'} onClick={() => navigate('mobile')}><Smartphone size={19} />手机收听</button>
        <button className={view === 'settings' ? 'nav-item selected' : 'nav-item'} onClick={() => navigate('settings')}><Settings2 size={19} />偏好设置</button>
      </div>
    </aside>
    <main className="main">
      <header className="toolbar"><div className="toolbar-left"><div className="history-controls"><IconButton label="后退 (Alt+← / 鼠标侧键)" disabled={historyIndexRef.current === 0} onClick={() => goHistory('back')}><ArrowLeft size={18} /></IconButton><IconButton label="前进 (Alt+→ / 鼠标侧键)" disabled={historyIndexRef.current >= historyRef.current.length - 1} onClick={() => goHistory('forward')}><ArrowRight size={18} /></IconButton></div><span className="breadcrumb">我的音声库</span><ChevronRight size={14} className="muted" /><span className="toolbar-location">{activeWork ? '作品详情' : view === 'playlist' ? activePlaylist?.name || '播放列表' : view === 'root' ? activeRoot?.name || '本地文件夹' : { all: '全部作品', favorites: '我的收藏', recent: '最近收听', sources: '本地文件夹', mobile: '手机收听', settings: '偏好设置' }[view]}</span></div><div className="toolbar-actions"><div className="search-wrap" ref={searchWrapRef}><label className="search"><Search size={17} /><input ref={searchRef} aria-label="搜索音声库" aria-expanded={showSearchMenu} aria-controls="desktop-recent-searches" placeholder="搜索标签、作品、音轨…" value={query} onFocus={() => { if (!searchOpen) setDraftFilter({ tags: [...appliedFilter.tags], cvs: [...appliedFilter.cvs] }); setSearchOpen(true); setSearchActiveIndex(-1); }} onClick={() => { if (!searchOpen) { setDraftFilter({ tags: [...appliedFilter.tags], cvs: [...appliedFilter.cvs] }); setSearchOpen(true); setSearchActiveIndex(-1); } }} onChange={e => { setQuery(e.target.value); if (searchPanelMode !== 'facets' && (selected || !['all', 'favorites', 'recent', 'playlist', 'root'].includes(view))) openPage({ view: 'all', selected: null, playlistId: null, rootId: null, tags: appliedFilter.tags, cvs: appliedFilter.cvs }); setSearchOpen(true); setSearchActiveIndex(-1); }} onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (searchPanelMode === 'history' && e.key === 'ArrowDown' && searchSuggestions.length > 0) { e.preventDefault(); setSearchOpen(true); setSearchActiveIndex(prev => (prev + 1) % searchSuggestions.length); }
        else if (searchPanelMode === 'history' && e.key === 'ArrowUp' && searchSuggestions.length > 0) { e.preventDefault(); setSearchOpen(true); setSearchActiveIndex(prev => (prev <= 0 ? searchSuggestions.length - 1 : prev - 1)); }
        else if (e.key === 'Enter') {
          e.preventDefault();
          if (searchPanelMode === 'facets') commitFacetSearch();
          else if (searchOpen && searchActiveIndex >= 0 && searchSuggestions[searchActiveIndex]) applyRecentSearch(searchSuggestions[searchActiveIndex]);
          else if (query.trim()) { recordRecentSearch(query); setSearchOpen(false); setSearchActiveIndex(-1); }
        } else if (e.key === 'Escape' && searchOpen) { e.stopPropagation(); closeSearchMenu(); }
      }} /><kbd>Ctrl K</kbd>{query && <button type="button" onClick={() => { setQuery(''); setSearchActiveIndex(-1); setSearchOpen(true); searchRef.current?.focus(); }} aria-label="清除搜索"><X size={14} /></button>}</label>{showSearchMenu && <div id="desktop-recent-searches" className={`recent-search-menu${searchPanelMode === 'facets' ? ' is-facets' : ''}`} role={searchPanelMode === 'history' ? 'listbox' : 'dialog'} aria-label={searchPanelMode === 'history' ? '最近搜索' : '标签与 CV 筛选'}><div className="recent-search-head"><div className="search-mode-tabs"><button type="button" className={`icon-button search-mode-btn${searchPanelMode === 'history' ? ' is-active' : ''}`} aria-label="最近搜索" title="最近搜索" aria-pressed={searchPanelMode === 'history'} onMouseDown={e => e.preventDefault()} onClick={() => { setSearchPanelMode('history'); setSearchActiveIndex(-1); }}><Clock3 size={13} /></button>{(hasFacets || appliedCount > 0 || draftCount > 0) && <button type="button" className={`icon-button search-mode-btn${searchPanelMode === 'facets' ? ' is-active' : ''}`} aria-label="点选作品类型与 CV 标签" title="点选作品类型与 CV 标签" aria-pressed={searchPanelMode === 'facets'} onMouseDown={e => e.preventDefault()} onClick={toggleFacetsPanel}><Tags size={13} />{(searchPanelMode === 'facets' ? draftCount : appliedCount) > 0 && <span className="search-mode-badge">{searchPanelMode === 'facets' ? draftCount : appliedCount}</span>}</button>}</div>{searchPanelMode === 'history' && recentSearches.length > 0 && <button type="button" className="icon-button recent-search-clear" aria-label="清空搜索记录" title="清空搜索记录" onMouseDown={e => e.preventDefault()} onClick={() => { saveRecentSearches([]); setSearchActiveIndex(-1); }}><Trash2 size={13} /></button>}</div>{searchPanelMode === 'history' ? (searchSuggestions.length > 0 && <div className="recent-search-list">{searchSuggestions.map((term, i) => <div key={term} className={`recent-search-row${i === searchActiveIndex ? ' is-active' : ''}`} role="option" aria-selected={i === searchActiveIndex}><button type="button" className="recent-search-pick" onMouseDown={e => e.preventDefault()} onClick={() => applyRecentSearch(term)}><Clock3 size={13} /><span title={term}>{term}</span></button><button type="button" className="icon-button recent-search-remove" aria-label={`删除搜索记录 ${term}`} title="删除" onMouseDown={e => e.preventDefault()} onClick={() => { saveRecentSearches(removeRecentSearch(recentSearches, term)); setSearchActiveIndex(-1); }}><X size={12} /></button></div>)}</div>) : <><div className="search-facets-body">{facetCatalog.tags.length > 0 && <section className="search-facet-section is-tag" aria-label="作品类型标签"><div className="search-facet-head"><span className="search-facet-label" title="作品类型标签" aria-label="作品类型标签"><Tag size={12} /></span><span className="search-facet-count">{visibleTagFacets.length}</span></div>{visibleTagFacets.length > 0 && <div className="search-facet-chips">{visibleTagFacets.map(item => { const isSelected = hasFacetValue(draftFilter.tags, item.value); return <button key={`tag:${item.value}`} type="button" className={`search-facet-chip is-tag${isSelected ? ' is-selected' : ''}`} aria-pressed={isSelected} title={item.value} onMouseDown={e => e.preventDefault()} onClick={() => toggleDraftFacet('tag', item.value)}><span>{item.value}</span><small>{item.count}</small></button>; })}</div>}</section>}{facetCatalog.cvs.length > 0 && <section className="search-facet-section is-cv" aria-label="CV"><div className="search-facet-head"><span className="search-facet-label" title="CV" aria-label="CV"><Mic size={12} /></span><span className="search-facet-count">{visibleCvFacets.length}</span></div>{visibleCvFacets.length > 0 && <div className="search-facet-chips">{visibleCvFacets.map(item => { const isSelected = hasFacetValue(draftFilter.cvs, item.value); return <button key={`cv:${item.value}`} type="button" className={`search-facet-chip is-cv${isSelected ? ' is-selected' : ''}`} aria-pressed={isSelected} title={item.value} onMouseDown={e => e.preventDefault()} onClick={() => toggleDraftFacet('cv', item.value)}><span>{item.value}</span><small>{item.count}</small></button>; })}</div>}</section>}{visibleTagFacets.length === 0 && visibleCvFacets.length === 0 && <div className="search-facets-empty" aria-label="无匹配标签"><Search size={16} /></div>}</div><div className="search-facets-footer"><div className="search-facets-summary">{draftFilter.tags.length > 0 && <span title="已选作品类型标签"><Tag size={11} />{draftFilter.tags.length}</span>}{draftFilter.cvs.length > 0 && <span title="已选 CV"><Mic size={11} />{draftFilter.cvs.length}</span>}</div><div className="search-facets-actions"><button type="button" className="icon-button search-facets-reset" aria-label="清空已选标签" title="清空已选标签" disabled={draftCount === 0} onMouseDown={e => e.preventDefault()} onClick={clearDraftFilter}><RotateCcw size={13} /></button><button type="button" className="search-facets-confirm" aria-label="确认搜索" title="确认搜索" disabled={draftCount === 0 && appliedCount === 0 && !query.trim()} onMouseDown={e => e.preventDefault()} onClick={commitFacetSearch}><Search size={13} />{draftCount > 0 && <span>{draftCount}</span>}</button></div></div></>}</div>}</div><IconButton className="toolbar-refresh" label="刷新音声库" disabled={!api || !library.roots.length || !!busy} onClick={refreshLibrary}><RotateCw size={17} className={busy === '正在重新扫描…' ? 'spinning' : ''} /></IconButton><button className="button button-primary import-button" onClick={addFolder} disabled={!!busy}><FolderPlus size={17} />添加文件夹</button></div></header>
      <div className="scroll-content" ref={contentRef}>
        {busy && <div className="activity-banner" role="status"><RefreshCw size={15} className="spinning" />{busy}{batchProgress && ` ${batchProgress.processed} / ${batchProgress.total}`}</div>}
        {library.warnings.length > 0 && <details className="warning-banner"><summary>有 {library.warnings.length} 条导入提醒，点击查看</summary>{library.warnings.map((warning, i) => <p key={i}>{warning}</p>)}</details>}
        {loading ? <div className="loading-state"><Disc3 className="spinning" size={34} /><p>正在打开音声库…</p></div> : activeWork ? <WorkDetail key={activeWork.id} detailView={detailView} onViewChange={setDetailView} subtitlePanel={subtitlePanel} work={activeWork} api={api} player={player} onUpdate={updateWork} onReloadLibrary={async nextId => { if (!api) return; setLibrary(await api.getLibrary()); if (nextId) setSelected(nextId); }} onOrganize={() => setOrganizeWorkIds([activeWork.id])} duplicateCount={activeWork.rjId ? duplicateCountByRj.get(activeWork.rjId.toUpperCase()) || 0 : 0} onOpenDuplicates={rjId => setDuplicateModal({ open: true, focusRjId: rjId })} onRefreshDuplicates={refreshDuplicates} notify={notify} favorite={toggleFavorite} busy={busy} run={run} onPlaylist={() => setPlaylistDialog({ mode: 'pick', workId: activeWork.id })} onTag={filterByTag} /> : view === 'sources' ? <section className="page-section"><div className="section-heading"><div><h1>本地文件夹</h1></div><button className="button" onClick={() => void run('正在重新扫描…', async () => { if (api) { setLibrary(await api.rescan()); notify('音声库已更新'); } })} disabled={!library.roots.length || !!busy}><RefreshCw size={16} />重新扫描</button></div>{library.roots.length ? <div className="source-list">{library.roots.map(root => <div className="source-row" key={root.id}><FolderOpen size={26} /><div><h3>{root.name}</h3><p>{root.path}</p>{root.error && <p className="error-text">{root.error}</p>}<small>{library.works.filter(work => work.rootId === root.id).length} 部作品</small></div>{confirmRemove === root.id ? <div className="remove-confirm"><span>仅移出音声库，原文件保留。</span><button className="button danger" onClick={() => void run('正在移除索引…', async () => { if (!api) return; if (currentWork?.rootId === root.id) player.stop(); setLibrary(await api.removeRoot(root.id)); setConfirmRemove(null); })}>确认移除</button><button className="button" onClick={() => setConfirmRemove(null)}>取消</button></div> : <button className="text-button" onClick={() => setConfirmRemove(root.id)}>移除</button>}</div>)}</div> : <div className="inline-empty"><FolderOpen size={38} /><h2>还没有添加文件夹</h2><p>选择音声总目录，或单独一部作品的文件夹。</p></div>}<button className="add-source" onClick={addFolder} disabled={!!busy}><FolderPlus size={22} /><span>添加音声文件夹<small>自动发现子目录中的作品与本地封面</small></span></button><p className="quiet-note">文件夹中的文件不会被移动、重命名或删除。文件增减后，点击「重新扫描」更新索引。</p>{(library.ignoredWorks?.length ?? 0) > 0 && <div className="ignored-works-section"><div className="ignored-works-head"><h2>已隐藏的作品 ({library.ignoredWorks!.length})</h2>{api?.restoreIgnoredWorks && library.ignoredWorks!.length > 1 && <IconButton label="全部恢复显示" disabled={!!busy} onClick={() => void run('正在恢复隐藏作品…', async () => { const allIds = (library.ignoredWorks || []).map(item => item.id); setLibrary(await api.restoreIgnoredWorks!(allIds)); void refreshDuplicates(); notify('已恢复全部已隐藏作品'); })}><RotateCcw size={16} /></IconButton>}</div><div className="ignored-works-list">{library.ignoredWorks!.map(item => <div className="ignored-work-row" key={item.id}><div><strong>{item.title}</strong><small>{[item.rjId, item.path].filter(Boolean).join(' · ')}</small></div><div className="ignored-work-actions">{api?.showIgnoredInFolder && <IconButton label={`打开 ${item.title} 所在文件夹`} disabled={!!busy} onClick={() => void api.showIgnoredInFolder!(item.id).catch(err => notify(err))}><FolderOpen size={16} /></IconButton>}{api?.restoreIgnoredWorks && <IconButton label={`恢复显示 ${item.title}`} disabled={!!busy} onClick={() => void run('正在恢复隐藏作品…', async () => { setLibrary(await api.restoreIgnoredWorks!(item.id)); void refreshDuplicates(); notify(`已恢复「${item.title}」`); })}><RotateCcw size={16} /></IconButton>}</div></div>)}</div></div>}</section> : view === 'mobile' ? <LanSettings api={api} notify={notify} onOpenSettings={() => navigate('settings')} /> : view === 'settings' ? <section className="page-section settings-page"><div className="section-heading"><div><h1>偏好设置</h1></div></div><h2>聆听与外观</h2><div className="setting-row theme-setting"><div><h3>界面外观</h3></div><ThemePicker value={player.settings.theme} onChange={theme => player.patchSettings({ theme })} /></div><div className="setting-row"><div><h3>播放速度</h3><p>对当前音轨和之后播放的音轨生效。</p></div><SelectMenu label="默认播放速度" value={String(player.settings.playbackRate)} options={playbackRateOptions} onChange={value => player.patchSettings({ playbackRate: Number(value) })} /></div><div className="setting-row"><div><h3>睡眠定时</h3>{player.sleepMode === 'timer' && <p>剩余 {timeLabel(Math.ceil(player.sleepRemainingMs / 1000))}。</p>}{player.sleepMode === 'track' && <p>将在当前音轨播完后暂停。</p>}</div><SelectMenu label="设置睡眠定时" value={player.sleepMode === 'track' ? 'track' : player.sleepMode === 'timer' ? String([15, 30, 45, 60, 90].find(m => m >= player.sleepRemaining) ?? 90) : '0'} options={[{ value: '0', label: '关闭' }, { value: '15', label: '15 分钟' }, { value: '30', label: '30 分钟' }, { value: '45', label: '45 分钟' }, { value: '60', label: '60 分钟' }, { value: '90', label: '90 分钟' }, { value: 'track', label: '播完当前音轨后暂停' }]} onChange={value => value === 'track' ? player.setSleepTrackEnd() : player.setSleep(Number(value))} /></div>{api?.updateDesktopLyricsSettings && <div className="setting-row"><div><h3>桌面歌词双行显示</h3><p>控制精简双行模式下显示「当前句 + 下一句」或防剧透的「上一句 + 当前句」。</p></div><SelectMenu label="桌面歌词双行显示" value={desktopLyrics.compactContext || 'next'} options={[{ value: 'next', label: '当前句 + 下一句' }, { value: 'prev', label: '上一句 + 当前句' }]} onChange={value => changeDesktopLyricsCompactContext(value === 'prev' ? 'prev' : 'next')} /></div>}<OrganizerSettingsSection api={api} value={library.settings.organizer} onSave={async organizer => { if (!api) return; const updated = await api.saveSettings({ organizer }); setLibrary(current => ({ ...current, settings: updated })); }} notify={notify} />{liveAsrSupported && <LiveAsrSettingsSection api={api} value={liveAsrSettings} status={liveAsrStatus} onSave={saveLiveAsrSettings} onSettingsSynced={nextLiveAsr => setLibrary(current => ({ ...current, settings: { ...current.settings, liveAsr: nextLiveAsr } }))} onRefreshStatus={refreshLiveAsrStatus} onStatusChange={setLiveAsrStatus} notify={notify} />}<h2>手机同步</h2><div className="setting-row"><div><h3>后台常驻同步服务</h3><p>{bgSync?.enabled ? (bgSync.active && bgSync.lanStatus.host ? `已开启：独立在后台持续运行并随系统自动启动，退出音境后手机仍可连接（${bgSync.lanStatus.host}:${bgSync.lanStatus.port}）。关闭此开关即可停止同步服务。` : '已开启：后台同步服务正在运行，正在等待局域网连接恢复… 关闭此开关即可停止同步服务。') : '开启后，同步服务将在后台独立运行并随系统自动启动；退出音境不会中断手机连接，仅在此处关闭后才会停止服务。'}</p>{bgSync?.lastError && <p className="error-text">{bgSync.lastError}</p>}</div><button type="button" role="switch" className={`toggle-switch ${bgSync?.enabled ? 'is-on' : ''}`} aria-checked={Boolean(bgSync?.enabled)} aria-label="后台常驻同步服务" disabled={!api?.setBackgroundSync || bgSyncBusy} onClick={() => void toggleBackgroundSync(!bgSync?.enabled)}><span className="toggle-thumb" /></button></div>
<div className="setting-row"><div><h3>允许已配对手机远程关机</h3><p>{remoteShutdownEnabled ? `已开启：已配对手机在睡眠定时结束时，可通知本机在延迟 ${remoteShutdownDelaySec} 秒后自动关机（倒计时内可取消；倒计时结束后系统会强制关闭未保存应用）。` : '默认关闭。开启后，已配对的手机可在睡眠定时结束时通过局域网通知本机延迟关机。'}</p>{bgSync?.powerStatus?.pending && <div className="remote-power-alert" role="status"><Power size={14} /><span>已收到{bgSync.powerStatus.requestedBy ? `「${bgSync.powerStatus.requestedBy}」` : '手机'}关机指令，约 {bgSync.powerStatus.remainingSec} 秒后关机。</span><button type="button" className="button danger" disabled={remotePowerBusy} onClick={() => void cancelPendingRemoteShutdown()}>取消关机</button></div>}</div><button type="button" role="switch" className={`toggle-switch ${remoteShutdownEnabled ? 'is-on' : ''}`} aria-checked={remoteShutdownEnabled} aria-label="允许已配对手机远程关机" disabled={!api || remotePowerBusy || bgSync?.powerStatus?.supported === false} onClick={() => void toggleRemoteShutdown(!remoteShutdownEnabled)}><span className="toggle-thumb" /></button></div>
<div className="setting-row"><div><h3>远程关机延迟时间</h3><p>电脑收到手机关机指令后的缓冲倒计时，便于在误触发时及时取消；倒计时结束后 Windows 将自动关闭未保存应用并关机。</p></div><SelectMenu label="远程关机延迟时间" value={String(remoteShutdownDelaySec)} options={remoteShutdownDelayOptions} disabled={!api || !remoteShutdownEnabled || remotePowerBusy} onChange={value => void changeRemoteShutdownDelay(Number(value))} /></div>
          {api?.checkForUpdates && <UpdateSettings
            state={updateState}
            version={version}
            checkError={updateCheckError}
            autoCheck={autoCheckUpdates}
            onToggle={() => void toggleAutoCheckUpdates()}
            onCheck={() => void manualCheckUpdate()}
            onView={() => setUpdateDialogOpen(true)}
          />}
          <h2>关于音境</h2><div className="about-copy"><p className="about-version-line"><span>音境 おんきょう · OnKyou</span><span className="small-badge">v{version}</span><a className="creator-link" href={CREATOR_URL} onClick={event => { event.preventDefault(); if (api) void api.openCreatorProfile().catch(err => notify(err)); else window.open(CREATOR_URL, '_blank', 'noopener,noreferrer'); }}>AI-driven by Taketo</a></p><p>文件夹中的 RJ / BJ / VJ 编号会自动识别，支持 RJ / BJ / VJ 作品资料匹配及本地文件夹模板命名、整理与文件夹封面图标生成。在线接口可能因地区、网络或站点变更不可用；你始终可以使用本地封面与音频。</p><p><kbd>Space</kbd> 播放 / 暂停　<kbd>A</kbd> / <kbd>D</kbd> 后退 / 前进 5 秒　<kbd>←</kbd> / <kbd>→</kbd> 后退 / 前进 15 秒　<kbd>Ctrl K</kbd> 搜索　<kbd>Ctrl 滚轮</kbd> 缩放布局　<kbd>Ctrl 0</kbd> 重置缩放　<kbd>Ctrl Shift D</kbd> 桌面歌词　<kbd>Ctrl Shift L</kbd> 锁定桌面歌词　<kbd>Alt ←</kbd> / <kbd>Alt →</kbd> 浏览历史　<kbd>Esc</kbd> 关闭字幕、队列或预览。鼠标侧键也可前进、后退。</p></div></section> : view !== 'playlist' && view !== 'root' && !library.works.length && !query ? <section className="welcome"><div className="welcome-art"><div className="record"><div className="record-label"><Headphones size={37} strokeWidth={1.3} /></div></div><span className="record-sleeve">音境</span></div><h1>还没有添加音声文件夹</h1><div className="welcome-actions"><button className="button button-primary" onClick={addFolder} disabled={!!busy}><FolderPlus size={18} />添加第一个文件夹</button></div></section> : <section className="library-page">
          <div className="section-heading">
            <div>
              <h1>{view === 'playlist' ? activePlaylist?.name || '播放列表' : view === 'root' ? activeRoot?.name || '本地文件夹' : { all: '我的音声库', recent: '最近收听', favorites: '我的收藏', sources: '', mobile: '', settings: '' }[view]}</h1>

            </div>
            {view === 'playlist' && activePlaylist ? <div className="playlist-heading-actions">
              <span>{activePlaylist.workIds.length} 部作品</span>
              <IconButton label="重命名播放列表" onClick={() => setPlaylistDialog({ mode: 'rename', playlistId: activePlaylist.id })}><Pencil size={17} /></IconButton>
              <IconButton label="删除播放列表" onClick={() => setPlaylistDialog({ mode: 'delete', playlistId: activePlaylist.id })}><Trash2 size={17} /></IconButton>
            </div> : <div className="collection-heading-actions"><span className="collection-total">{filtered.length} 部作品</span>{(view === 'all' || view === 'root') && <>{api?.getDuplicates && totalDuplicateGroups > 0 && <button type="button" className={`icon-button duplicate-toolbar-btn${activeDuplicateCount > 0 ? ' has-dupes' : ''}`} aria-label={activeDuplicateCount > 0 ? `处理 ${activeDuplicateCount} 组重复作品` : '查看已忽略的重复作品'} title={activeDuplicateCount > 0 ? `处理 ${activeDuplicateCount} 组重复作品` : '查看已忽略的重复作品'} onClick={() => setDuplicateModal({ open: true, focusRjId: null })} disabled={!!busy}><Copy size={16} />{activeDuplicateCount > 0 && <span className="duplicate-count-dot">{activeDuplicateCount}</span>}</button>}<button className="button" onClick={() => batchMatch(collectionActionIds)} disabled={!api || !!busy || !collectionActionCount}><RefreshCw size={15} />批量匹配资料</button>{api?.previewOrganize && <IconButton label={view === 'root' ? '整理当前文件夹的作品与封面' : '整理文件夹与封面'} disabled={!api || !!busy || !collectionActionCount} onClick={() => setOrganizeWorkIds(collectionActionIds)}><FolderSync size={17} /></IconButton>}</>}</div>}
          </div>
          {missingPlaylistCount > 0 && !allPlaylistWorksMissing && <p className="playlist-unavailable">音声库中未找到 {missingPlaylistCount} 部作品，列表记录已保留。{checkPlaylistSources}</p>}
          {(view === 'all' || view === 'root') && batchFailures.length > 0 && <div className="warning-banner batch-failures"><details><summary>{batchFailures.length} 部作品匹配失败</summary>{batchFailures.map((failure, index) => <p key={index}>{failure}</p>)}</details><IconButton label="关闭匹配失败提示" onClick={() => setBatchFailures([])}><X size={16} /></IconButton></div>}
          {hasStructuredFilter(appliedFilter) && <div className="active-filters" role="group" aria-label="已应用的筛选条件">{appliedFilter.tags.map(tag => <button key={`active-tag:${tag}`} type="button" className="active-filter-chip is-tag" aria-label={`移除标签筛选 ${tag}`} title={`移除标签筛选：${tag}`} onClick={() => removeAppliedFacet('tag', tag)}><Tag size={12} /><span>{tag}</span><X size={11} /></button>)}{appliedFilter.cvs.map(cv => <button key={`active-cv:${cv}`} type="button" className="active-filter-chip is-cv" aria-label={`移除 CV 筛选 ${cv}`} title={`移除 CV 筛选：${cv}`} onClick={() => removeAppliedFacet('cv', cv)}><Mic size={12} /><span>{cv}</span><X size={11} /></button>)}<IconButton className="active-filters-clear" label="清除筛选" onClick={clearAppliedFilter}><X size={14} /></IconButton></div>}
          {featured && featured.audioCount > 0 && (featured.lastPlayedAt || player.work?.id === featured.id) && view === 'all' && !query && !hasStructuredFilter(appliedFilter) && format === 'all' && <div className="featured"><button className="featured-art" onClick={() => openWork(featured.id)} aria-label={`查看 ${featured.title}`}><Cover work={featured} /></button><div className="featured-copy"><span className="listening-label"><Headphones size={15} />{player.work?.id === featured.id ? '当前播放' : '最近收听'}</span><button className="featured-title" onClick={() => openWork(featured.id)}>{featured.title}</button><p>{featured.circle || '本地作品'} <span>·</span> {featured.audioCount} 条音轨{featured.cvs.length ? ` · ${featured.cvs.join(' / ')}` : ''}</p><div className="featured-actions"><button className="button button-primary" onClick={() => player.work?.id === featured.id ? player.toggle() : void player.start(featured)}>{player.playing && player.work?.id === featured.id ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}{player.work?.id === featured.id ? player.playing ? '暂停播放' : '继续收听' : '开始收听'}</button><button className="text-button" onClick={() => openWork(featured.id)}>查看作品 <ChevronRight size={15} /></button></div></div><div className="featured-end"><Disc3 size={108} strokeWidth={.45} /></div></div>}
          <div className="library-controls">
            <div className="filter-tabs">
              <button className={format === 'all' ? 'selected' : ''} onClick={() => setFormat('all')}>全部作品 <span>{filtered.length}</span></button>
              {formats.length > 1 && formats.slice(0, 3).map(item => <button key={item} className={format === item ? 'selected' : ''} onClick={() => setFormat(item)}>{item}</button>)}
            </div>
            <div className="sort-controls">
              <button className={'multi-toggle' + (multiSelect ? ' selected' : '')} type="button" aria-pressed={multiSelect} onClick={() => multiSelect ? stopMultiSelect() : (setMultiSelect(true), setSelectedIds(new Set()))} disabled={!!busy || !api || !filtered.length}><ListChecks size={16} />{multiSelect ? '完成多选' : '多选'}</button>
              <ArrowDownWideNarrow size={16} />
              <SelectMenu label="作品排序" value={sort} onChange={setSort} options={[...(view === 'playlist' ? [{ value: 'playlist', label: '列表顺序' }] : []), { value: 'added', label: '最近添加' }, { value: 'title', label: '作品名称' }, { value: 'recent', label: '最近收听' }, { value: 'rj-asc', label: 'RJ 号升序' }, { value: 'rj-desc', label: 'RJ 号降序' }, { value: 'release-desc', label: '发售日期降序' }, { value: 'release-asc', label: '发售日期升序' }]} />
              <span className="control-divider" />
              {Math.abs(libraryZoom - 1) > 0.001 && <button type="button" className="zoom-reset" title="点击重置缩放 (Ctrl + 0)" aria-label="重置布局缩放" onClick={() => applyLibraryZoom(1)}>{Math.round(libraryZoom * 100)}%</button>}
              <IconButton label="封面视图" active={layout === 'grid'} onClick={() => setLayout('grid')}><LayoutGrid size={17} /></IconButton>
              <IconButton label="列表视图" active={layout === 'list'} onClick={() => setLayout('list')}><List size={18} /></IconButton>
            </div>
          </div>
          {multiSelect && <div className="bulk-bar" role="toolbar" aria-label="批量整理作品">
            <strong>{selectedIds.size} 部已选</strong>
            <button className="text-button" onClick={() => setSelectedIds(new Set(filtered.map(work => work.id)))} disabled={!!busy || selectedIds.size === filtered.length}>全选当前结果</button>
            <button className="text-button" onClick={() => setSelectedIds(new Set())} disabled={!!busy || !selectedIds.size}>清空</button>
            <span className="bulk-spacer" />
            {api?.removeWorks && (
              <IconButton
                className="bulk-hide-btn"
                label="隐藏所选作品（不删除源文件）"
                disabled={!!busy || !selectedIds.size}
                onClick={() => void run('正在隐藏作品…', async () => {
                  const ids = [...selectedIds];
                  if (currentWork && ids.includes(currentWork.id)) player.stop();
                  const nextLibrary = await api.removeWorks!(ids);
                  setLibrary(nextLibrary);
                  if (selected && ids.includes(selected)) setSelected(null);
                  void refreshDuplicates();
                  notify(`已隐藏 ${ids.length} 部作品（源文件已保留，可在已隐藏列表中恢复）`);
                  stopMultiSelect();
                })}
              ><EyeOff size={15} /></IconButton>
            )}
            {api?.restoreIgnoredWorks && (
              <button
                type="button"
                className={`icon-button bulk-hidden-toggle${(library.ignoredWorks?.length ?? 0) > 0 ? ' has-hidden' : ''}`}
                aria-label={(library.ignoredWorks?.length ?? 0) > 0 ? `浏览已隐藏的作品（${library.ignoredWorks!.length}）` : '浏览已隐藏的作品'}
                title={(library.ignoredWorks?.length ?? 0) > 0 ? `浏览已隐藏的作品（${library.ignoredWorks!.length}）` : '浏览已隐藏的作品'}
                disabled={!!busy}
                onClick={() => setHiddenModalOpen(true)}
              >
                <Eye size={15} />
                {(library.ignoredWorks?.length ?? 0) > 0 && <span className="bulk-hidden-count">{library.ignoredWorks!.length}</span>}
              </button>
            )}
            {api?.deleteWorks && (
              <IconButton
                className="bulk-remove-btn"
                label="删除所选作品及源文件"
                disabled={!!busy || !selectedIds.size}
                onClick={() => setDeleteWorksOpen(true)}
              ><Trash2 size={15} /></IconButton>
            )}
            <button className="button" onClick={() => setPlaylistDialog({ mode: 'pick', workIds: [...selectedIds] })} disabled={!!busy || !selectedIds.size}><ListMusic size={15} />加入播放列表</button>
            {view === 'playlist' && activePlaylist && <button className="button" onClick={() => void run('正在移出播放列表…', async () => {
              const ids = [...selectedIds];
              setLibrary(await api!.removeWorkFromPlaylist(activePlaylist.id, ids));
              notify(`${ids.length} 部作品已移出播放列表`);
              stopMultiSelect();
            })} disabled={!!busy || !selectedIds.size}><X size={15} />移出列表</button>}
            <button className="button" onClick={() => bulkChange('正在收藏作品…', selectedWorks.filter(work => !work.favorite).map(work => work.id), id => api!.updateWork(id, { favorite: true }), '已收藏')} disabled={!!busy || !selectedWorks.some(work => !work.favorite)}><Heart size={15} />收藏</button>
            <button className="button" onClick={() => bulkChange('正在取消收藏…', selectedWorks.filter(work => work.favorite).map(work => work.id), id => api!.updateWork(id, { favorite: false }), '已取消收藏')} disabled={!!busy || !selectedWorks.some(work => work.favorite)}><Heart size={15} />取消收藏</button>
            {api?.previewOrganize && <IconButton label="整理选中作品文件夹与封面" disabled={!!busy || !selectedIds.size} onClick={() => setOrganizeWorkIds([...selectedIds])}><FolderSync size={16} /></IconButton>}
          </div>}
          {allPlaylistWorksMissing ? <div className="inline-empty">
            <FolderSync size={34} />
            <h2>暂时找不到列表中的 {missingPlaylistCount} 部作品</h2>
            <p>列表记录已保留。请检查本地文件夹并重新扫描。</p>
            {checkPlaylistSources}
          </div> : !filtered.length ? <div className="inline-empty">
            <Search size={34} />
            <h2>{hasStructuredFilter(appliedFilter) || query || format !== 'all' ? '没有找到匹配的作品' : view === 'playlist' ? '播放列表为空' : view === 'root' ? '该文件夹暂无作品' : view === 'favorites' ? '还没有收藏作品' : '还没有收听记录'}</h2>
            {!hasStructuredFilter(appliedFilter) && !query && format === 'all' && view === 'playlist' && <p>可将作品拖入左侧播放列表。</p>}
            {view === 'playlist' && <IconButton label="浏览全部作品" onClick={() => navigate('all')}><LibraryIcon size={18} /></IconButton>}
            {(query || format !== 'all' || hasStructuredFilter(appliedFilter)) && <IconButton label="清除筛选" onClick={() => { setQuery(''); setFormat('all'); clearAppliedFilter(); }}><X size={18} /></IconButton>}
          </div> : <div className={'work-collection ' + (layout === 'list' ? 'work-list' : 'work-grid') + (multiSelect ? ' selecting' : '')} style={{ '--library-zoom': String(libraryZoom) } as CSSProperties} data-zoom-compact={libraryZoom <= 0.75 ? 'true' : undefined}>
            {filtered.map(work => <article className={'work-card' + (selectedIds.has(work.id) ? ' is-selected' : '') + (draggedWorkId === work.id ? ' is-dragging' : '')} key={work.id} draggable={!multiSelect && !!api && library.playlists.length > 0} onDragStart={event => { if (!api || multiSelect) { event.preventDefault(); return; } event.dataTransfer.setData('application/x-onkyou-work', work.id); event.dataTransfer.effectAllowed = 'copy'; setDraggedWorkId(work.id); }} onDragEnd={() => { setDraggedWorkId(null); setDropTargetId(null); }}>
              <div className="card-art" inert={multiSelect}>
                <button className="cover-button" aria-label={'查看 ' + work.title} onClick={() => openWork(work.id)}><Cover work={work} /></button>
                <span className="format-badge">{work.formats.slice(0, 2).join(' / ')}</span>
                {work.audioCount > 0 && <button className="card-play" aria-label={'播放 ' + work.title} onClick={() => void player.start(work)}><Play size={20} fill="currentColor" /></button>}
              </div>
              <div className="card-copy" inert={multiSelect}>
                <div className="card-meta"><span className="card-meta-id">{work.rjId || '本地作品'}{work.rjId && (duplicateCountByRj.get(work.rjId.toUpperCase()) || 0) >= 2 && <button type="button" className="duplicate-chip" aria-label={`发现 ${duplicateCountByRj.get(work.rjId.toUpperCase())} 份重复作品`} title="发现重复编号，点击对比" onClick={e => { e.stopPropagation(); setDuplicateModal({ open: true, focusRjId: work.rjId!.toUpperCase() }); }}><Copy size={10} /><span>{duplicateCountByRj.get(work.rjId.toUpperCase())}</span></button>}</span><div className="card-actions">
                  {view === 'playlist' && activePlaylist ? <IconButton label={'从「' + activePlaylist.name + '」移除 ' + work.title} onClick={() => void run('正在移出播放列表…', async () => { setLibrary(await api!.removeWorkFromPlaylist(activePlaylist.id, work.id)); notify('已从播放列表移出'); })}><X size={15} /></IconButton> : <IconButton label={'将 ' + work.title + ' 加入播放列表'} onClick={() => setPlaylistDialog({ mode: 'pick', workId: work.id })}><ListMusic size={16} /></IconButton>}
                  <IconButton label={(work.favorite ? '取消收藏 ' : '收藏 ') + work.title} active={work.favorite} onClick={() => void toggleFavorite(work)}><Heart size={16} fill={work.favorite ? 'currentColor' : 'none'} /></IconButton>
                </div></div>
                <button className="card-title" onClick={() => openWork(work.id)} title={work.title}>{work.title}</button>
                <div className="card-footer"><span>{work.circle || '未知社团'}</span><span>{[work.audioCount > 0 ? work.audioCount + ' 轨' : '', work.videoCount > 0 ? work.videoCount + ' 视频' : ''].filter(Boolean).join(' · ')}</span></div>
                {work.cvs.length > 0 && <div className="card-cvs" title={work.cvs.join(' / ')}>{work.cvs.join(' / ')}</div>}
              </div>
              {multiSelect && <button className="card-select-hit" type="button" aria-label={(selectedIds.has(work.id) ? '取消选择 ' : '选择 ') + work.title} aria-pressed={selectedIds.has(work.id)} onClick={() => toggleSelected(work.id)}><span className="card-select-indicator">{selectedIds.has(work.id) && <Check size={15} />}</span></button>}
            </article>)}
          </div>}
        </section>}
      </div>
    </main>
    {queueOpen && <aside className="queue-panel" aria-label="播放队列"><div className="queue-heading"><h2>播放队列 <small>{player.queue.length}</small></h2><IconButton label="关闭队列" onClick={() => setQueueOpen(false)}><X size={19} /></IconButton></div>{player.queue.length ? <><p className="queue-album">{currentWork?.title}</p><div className="queue-tracks">{player.queue.map((track, i) => <button key={track.path} className={i === player.index ? 'queue-track selected' : 'queue-track'} onClick={() => player.jump(i)}><span>{i === player.index && player.playing ? <span className="equalizer"><i /><i /><i /></span> : String(i + 1).padStart(2, '0')}</span><div><strong>{stripExtension(track.name)}</strong><small>{track.parent || '根目录'}</small></div>{i === player.index && <Volume2 size={15} />}</button>)}</div></> : <div className="inline-empty"><ListMusic size={34} /><p>开始播放后，音轨会出现在这里。</p></div>}</aside>}
    <footer className="player-bar"><div className="now-playing">{currentWork ? <><button type="button" className="now-cover" onClick={openPlayingWork} aria-label="查看正在播放的作品" title="查看正在播放的作品"><Cover work={currentWork} /><ListMusic size={19} /></button><div className="now-text"><button onClick={openPlayingWork}>{stripExtension(player.queue[player.index]?.name || currentWork.title)}</button><span>{currentWork.circle || currentWork.title}</span></div><IconButton label="收藏正在播放的作品" active={currentWork.favorite} onClick={() => void toggleFavorite(currentWork)}><Heart size={17} fill={currentWork.favorite ? 'currentColor' : 'none'} /></IconButton></> : <><div className="idle-cover"><Music2 size={23} /></div><div className="now-text"><strong>未在播放</strong></div></>}</div><div className="player-center"><Transport player={player} /><SeekBar player={player} /></div><div className="player-options"><SelectMenu className="speed-select-menu" label="播放速度" value={String(player.settings.playbackRate)} options={playbackRateOptions} onChange={value => player.patchSettings({ playbackRate: Number(value) })} /><div className="sleep-control"><IconButton label={player.sleepMode === 'timer' ? `睡眠定时：剩余 ${player.sleepRemaining} 分钟` : player.sleepMode === 'track' ? '睡眠定时：播完当前音轨后暂停' : '睡眠定时'} active={player.sleepMode !== 'off'} onClick={() => setSleepOpen(!sleepOpen)}><Moon size={17} /></IconButton>{sleepOpen && <SleepPopover player={player} onClose={() => setSleepOpen(false)} />}</div><IconButton label={player.settings.volume ? '静音' : '取消静音'} onClick={() => player.patchSettings({ volume: player.settings.volume ? 0 : .7 })}>{player.settings.volume ? <Volume2 size={18} /> : <VolumeX size={18} />}</IconButton><input className="volume-slider" type="range" aria-label="音量" min="0" max="1" step=".01" value={player.settings.volume} onChange={e => player.patchSettings({ volume: Number(e.target.value) })} style={{ '--progress': `${player.settings.volume * 100}%` } as CSSProperties} /><span className="control-divider" />{liveAsrSupported && <button type="button" className={`icon-button live-asr-toggle is-${liveAsrIndicatorState}`} aria-label={liveAsrButtonLabel} aria-pressed={liveAsrSettings.enabled} title={liveAsrButtonLabel} onClick={() => void toggleLiveAsrMaster()} onContextMenu={event => { event.preventDefault(); openLiveAsrSettings(); }}><AudioLines size={18} aria-hidden="true" /><span className="live-asr-dot" aria-hidden="true" /></button>}{api?.updateDesktopLyricsSettings && <IconButton label={desktopLyricsEnabled ? '关闭桌面歌词 (Ctrl+Shift+D)' : '桌面歌词 (Ctrl+Shift+D)'} active={desktopLyricsEnabled} onClick={toggleDesktopLyrics}><Captions size={18} /></IconButton>}{api?.updateDesktopLyricsSettings && desktopLyricsEnabled && <IconButton label={desktopLyrics.locked ? '解锁桌面歌词 (Ctrl+Shift+L)' : '锁定桌面歌词 (Ctrl+Shift+L)'} active={desktopLyrics.locked} onClick={toggleDesktopLyricsLock}>{desktopLyrics.locked ? <Lock size={16} /> : <LockOpen size={16} />}</IconButton>}
      <AudioFocusButton api={api} notify={notify} />
      <IconButton label="播放队列" active={queueOpen} onClick={() => setQueueOpen(!queueOpen)}><ListMusic size={19} /></IconButton></div></footer>
    {playlistDialog && api && <PlaylistDialog
      key={`${playlistDialog.mode}-${playlistDialog.workId || playlistDialog.playlistId || playlistDialog.workIds?.join(',') || ''}`}
      api={api} library={library}
      work={playlistDialog.workId ? library.works.find(work => work.id === playlistDialog.workId) : null}
      workIds={playlistDialog.workIds}
      mode={playlistDialog.mode}
      playlist={playlistDialog.playlistId ? library.playlists.find(item => item.id === playlistDialog.playlistId) : null}
      onClose={() => setPlaylistDialog(null)} onChange={setLibrary}
      onCreated={id => { if (playlistDialog.mode === 'create') navigate('playlist', id); }}
      onDeleted={() => { const home: Page = { view: 'all', selected: null, playlistId: null }; historyRef.current = [home]; historyIndexRef.current = 0; applyPage(home); }}
      notify={notify}
    />}
    {organizeWorkIds !== undefined && api && <OrganizeModal
      api={api}
      workIds={organizeWorkIds}
      activePlayingWorkId={currentWork?.id || null}
      stopPlayback={player.stop}
      onClose={() => setOrganizeWorkIds(undefined)}
      onDone={async (idMap, message) => {
        const nextLibrary = await api.getLibrary();
        setLibrary(nextLibrary);
        if (selected && idMap[selected]) setSelected(idMap[selected]);
        if (view === 'root' && activeRootId && idMap[activeRootId]
          && !nextLibrary.roots.some(r => r.id === activeRootId)
          && nextLibrary.roots.some(r => r.id === idMap[activeRootId])) {
          const nextRootId = idMap[activeRootId];
          setActiveRootId(nextRootId);
          const currentEntry = historyRef.current[historyIndexRef.current];
          if (currentEntry && currentEntry.view === 'root' && currentEntry.rootId === activeRootId) {
            historyRef.current[historyIndexRef.current] = { ...currentEntry, rootId: nextRootId };
          }
        }
        if (multiSelect) stopMultiSelect();
        notify(message);
      }}
      onRefresh={async () => {
        const latest = await api.getLibrary();
        setLibrary(latest);
        if (selected && !latest.works.some(w => w.id === selected)) setSelected(null);
      }}
      duplicateCount={activeDuplicateCount}
      onOpenDuplicates={() => setDuplicateModal({ open: true, focusRjId: null })}
    />}
    {duplicateModal.open && api?.getDuplicates && <DuplicateModal
      api={api}
      initialReport={duplicateReport}
      focusRjId={duplicateModal.focusRjId}
      activePlayingWorkId={currentWork?.id || null}
      stopPlayback={player.stop}
      onClose={() => setDuplicateModal({ open: false })}
      onUpdated={(nextLibrary, nextDuplicates, message) => {
        setLibrary(nextLibrary);
        setDuplicateReport(nextDuplicates);
        if (selected && !nextLibrary.works.some(w => w.id === selected)) setSelected(null);
        if (message) notify(message);
      }}
    />}
    {updateDialogOpen && updateState?.update && api && <UpdateDialog
      state={updateState}
      onStart={() => void api.startUpdate?.().then(setUpdateState).catch(notify)}
      onCancel={() => void api.cancelUpdate?.().then(setUpdateState).catch(notify)}
      onOpenRelease={() => void api.openUpdateRelease?.().catch(notify)}
      onIgnore={ver => {
        setUpdateDialogOpen(false);
        void api.saveSettings({ ignoredUpdateVersion: ver }).then(settings => {
          setLibrary(current => ({ ...current, settings }));
        }).catch(notify);
      }}
      onClose={() => setUpdateDialogOpen(false)}
    />}
    {hiddenModalOpen && api?.restoreIgnoredWorks && <HiddenWorksModal
      items={library.ignoredWorks || []}
      busy={!!busy}
      onRestore={ids => void run('正在恢复隐藏作品…', async () => {
        setLibrary(await api.restoreIgnoredWorks!(ids));
        void refreshDuplicates();
        notify(ids.length > 1 ? `已恢复 ${ids.length} 部已隐藏作品` : '已恢复显示作品');
      })}
      onOpenFolder={api.showIgnoredInFolder ? id => void api.showIgnoredInFolder!(id).catch(err => notify(err)) : undefined}
      onClose={() => setHiddenModalOpen(false)}
    />}
    {deleteWorksOpen && api?.deleteWorks && <DeleteWorksDialog
      works={selectedWorks}
      busy={!!busy}
      onConfirm={(mode: DeleteWorksMode) => {
        if (deleteSubmitRef.current) return;
        deleteSubmitRef.current = true;
        void run(mode === 'trash' ? '正在移入系统回收站…' : '正在永久删除源文件…', async () => {
          const ids = selectedWorks.map(work => work.id);
          if (currentWork && ids.includes(currentWork.id)) player.stop();
          const result = await api.deleteWorks!(ids, { mode });
          setLibrary(result.library);
          if (selected && result.deletedIds.includes(selected)) setSelected(null);
          void refreshDuplicates();
          setDeleteWorksOpen(false);
          if (result.failures.length) {
            notify(`已删除 ${result.deletedIds.length} 部，${result.failures.length} 部失败：${result.failures[0]}`);
          } else {
            notify(mode === 'trash'
              ? `已将 ${result.deletedIds.length} 部作品移入系统回收站`
              : `已永久删除 ${result.deletedIds.length} 部作品及源文件`);
            stopMultiSelect();
          }
        }).finally(() => { deleteSubmitRef.current = false; });
      }}
      onClose={() => setDeleteWorksOpen(false)}
    />}
    {zoomHud && <div className="zoom-hud" role="status" aria-live="polite">布局缩放 {zoomHud}</div>}
    {toast && <div className="toast" role="status"><span>{toast}</span>{toastAction && <IconButton className="toast-action-btn" label={toastAction.label} onClick={toastAction.onClick}><Settings2 size={15} /></IconButton>}<IconButton label="关闭提示" onClick={() => { setToast(''); setToastAction(null); }}><X size={16} /></IconButton></div>}
  </div>;
}

function WorkDetail({ detailView, onViewChange, subtitlePanel, work, api, player, onUpdate, onReloadLibrary, onOrganize, duplicateCount, onOpenDuplicates, onRefreshDuplicates, notify, favorite, busy, run, onPlaylist, onTag }: {
  detailView: DetailView | null;
  onViewChange: (view: DetailView) => void;
  subtitlePanel: ReactNode;
  work: Work; api: LibraryAPI | null; player: Player; onUpdate: (work: Work) => void; onReloadLibrary: (nextSelectedId?: string) => Promise<void>; onOrganize: () => void; duplicateCount: number; onOpenDuplicates: (rjId: string) => void; onRefreshDuplicates: () => Promise<DuplicateReport>; notify: (message: unknown) => void; favorite: (work: Work) => Promise<void>; busy: string; run: (label: string, action: () => Promise<unknown>) => Promise<void>; onPlaylist: () => void; onTag: (tag: string) => void }) {
  const [entries, setEntries] = useState<FileEntry[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState('');
  const defaultTab = work.audioCount || !work.videoCount ? 'audio' : 'video';
  const tab = detailView?.tab === 'subtitles' && !subtitlePanel ? defaultTab : detailView?.tab ?? defaultTab;
  const folder = detailView?.folder ?? null;
  const setFolder = (folder: string | null) => onViewChange({ tab, folder });
  const [match, setMatch] = useState(false), [rj, setRj] = useState(work.rjId || '');
  const [preview, setPreview] = useState<{ title: string; text?: string; image?: string } | null>(null);
  const closePreviewRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let valid = true;
    void api?.getEntries(work.id).then(items => { if (valid) { setEntries(items); setLoading(false); } }).catch(err => { if (valid) { setError(formatIpcError(err)); setLoading(false); } });
    return () => { valid = false; };
  }, [api, work.id]);
  useEffect(() => { if (!preview) return; const previous = document.activeElement as HTMLElement; closePreviewRef.current?.focus(); const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape') setPreview(null); if (event.key === 'Tab') { event.preventDefault(); closePreviewRef.current?.focus(); } }; window.addEventListener('keydown', keydown); return () => { window.removeEventListener('keydown', keydown); previous?.focus(); }; }, [preview]);
  const tracks = entries.filter(entry => entry.type === 'audio');
  const videos = entries.filter(entry => entry.type === 'video');
  const shown = entries.filter(entry => tab === 'audio' || tab === 'video' ? entry.type === tab && (folder === null || entry.parent === folder || entry.path.startsWith(`${folder}/`)) : tab === 'images' ? entry.type === 'image' : entry.parent === (folder || ''));
  const play = (entry?: FileEntry) => void player.start(work, entry, tab === 'audio' && shown.length ? shown : tracks);
  const openEntry = async (entry: FileEntry) => {
    if (entry.type === 'folder') { setFolder(entry.path); return; }
    if (entry.type === 'audio') { play(entry); return; }
    if (entry.type === 'video') { try { if (player.playing) player.toggle(); await api?.openVideo(work.id, entry.path); } catch (err) { notify(err); } return; }
    if (entry.type === 'image' && entry.url) { setPreview({ title: entry.name, image: entry.url }); return; }
    if (entry.type === 'text') { try { const text = await api?.getText(work.id, entry.path); setPreview({ title: entry.name, text }); } catch (err) { notify(err); } return; }
    try { await api?.showInFolder(work.id, entry.path); } catch (err) { notify(err); }
  };
  const copyCredit = (kind: CopyFieldKind, raw: string) => {
    const clean = cleanCopyValue(kind, raw);
    if (!clean) return;
    void copyTextToClipboard(clean).then(ok => {
      if (ok) notify(`已复制：${clean}`);
      else notify('复制失败，请手动复制');
    });
  };
  const ageLabel = work.ageCategory === 'GEN' ? '全年龄' : work.ageCategory === 'R15' ? 'R15' : work.ageCategory === 'R18' ? 'R18' : '';
  return <section className="detail-page"><div className="detail-hero"><div className="detail-cover-wrap"><Cover work={work} className="detail-cover" /><button className="cover-edit" onClick={() => void run('正在更新封面…', async () => { const updated = await api?.pickCover(work.id); if (updated) onUpdate(updated); })} disabled={!!busy}><FileImage size={15} />更换封面</button></div><div className="detail-info"><div className="detail-id"><span>{work.rjId || '本地作品'}</span>{duplicateCount >= 2 && work.rjId && <button type="button" className="duplicate-chip" aria-label={`发现 ${duplicateCount} 份重复作品`} title="发现重复编号，点击对比" onClick={() => onOpenDuplicates(work.rjId!.toUpperCase())}><Copy size={11} /><span>{duplicateCount}</span></button>}<span className="small-badge">{work.metadataStatus === 'synced' ? '资料已匹配' : '本地收藏'}</span>{ageLabel && <span className="small-badge">{ageLabel}</span>}{work.seriesName && <span className="small-badge">{work.seriesName}</span>}</div><h1>{work.title}</h1><p className="detail-circle">{work.circle ? <LongPressButton type="button" className="detail-credit-btn" title="长按复制社团名" aria-label={`社团：${work.circle}（长按复制）`} onLongPress={() => copyCredit('circle', work.circle)}>{work.circle}{work.makerId ? ` (${work.makerId})` : ''}</LongPressButton> : '未标注社团'}{work.cvs.length > 0 && <span>声优{work.cvs.map(cv => <LongPressButton key={cv} type="button" className="detail-credit-btn" title="长按复制声优名" aria-label={`声优：${cv}（长按复制）`} onLongPress={() => copyCredit('cv', cv)}>{cv}</LongPressButton>)}</span>}</p><div className="work-tags">{work.tags.map(tag => <LongPressButton type="button" key={tag} title={`点击筛选，长按复制：${tag}`} aria-label={`筛选标签：${tag}（长按复制）`} onLongPress={() => copyCredit('tag', tag)} onClick={() => onTag(tag)}>{tag}</LongPressButton>)}</div><p className="detail-summary">{[work.audioCount > 0 ? `${work.audioCount} 条音轨` : "", work.videoCount > 0 ? `${work.videoCount} 个视频` : ""].filter(Boolean).join(" · ")} <span>·</span> {work.formats.join(' / ') || '音频文件'} <span>·</span> {work.releaseDate ? `${work.releaseDate} 发售` : `${new Date(work.addedAt).toLocaleDateString('zh-CN')} 加入`}</p><div className="detail-actions"><button className="button button-primary" disabled={!tracks.length} onClick={() => play()}><Play size={17} fill="currentColor" />播放作品</button><button className={`button ${work.favorite ? 'favorited' : ''}`} onClick={() => void favorite(work)}><Heart size={17} fill={work.favorite ? 'currentColor' : 'none'} />{work.favorite ? '已收藏' : '收藏作品'}</button><button className="button" onClick={onPlaylist}><ListMusic size={17} />加入播放列表</button><IconButton label="在资源管理器中打开"  onClick={() => void api?.showInFolder(work.id).catch(err => notify(err))}><FolderOpen size={20} /></IconButton><IconButton label="匹配 DLsite 资料" disabled={!!busy} onClick={() => setMatch(!match)}><RefreshCw size={18} /></IconButton>{api?.previewOrganize && <IconButton label="整理文件夹与封面" disabled={!!busy || !work.rjId} onClick={onOrganize}><FolderSync size={18} /></IconButton>}{work.rjId && /^(?:RJ|BJ|VJ)/i.test(work.rjId) && <IconButton label="打开 DLsite 作品页" onClick={() => void api?.openDLsite(work.rjId!).catch(err => notify(err))}><ArrowUpRight size={20} /></IconButton>}</div>{match && <form className="match-form" onSubmit={event => { event.preventDefault(); void run('正在匹配 DLsite 资料…', async () => { if (!api) return; const id = rj.trim().toUpperCase(); if (!/^(?:RJ|BJ|VJ)\d{6,10}$/.test(id)) throw new Error('请输入有效的 RJ / BJ / VJ 编号，例如 RJ123456。'); if (player.work?.id === work.id) player.stop(); onUpdate(await api.updateWork(work.id, { rjId: id })); const synced = await api.syncMetadata(work.id, { forceRefresh: true }); if (synced.id !== work.id) await onReloadLibrary(synced.id); else onUpdate(synced); const dupes = await onRefreshDuplicates(); setMatch(false); if (dupes.groups.some(g => g.rjId === id)) { onOpenDuplicates(id); notify(`已匹配，发现 ${id} 存在重复作品`); } else { notify('作品资料与封面已更新'); } }); }}><label>DLsite 编号<input aria-label="DLsite 作品编号" value={rj} onChange={event => setRj(event.target.value)} placeholder="RJ123456 / BJ / VJ" /></label><button className="button" disabled={!!busy}>匹配资料</button></form>}</div></div>
    <div className="detail-tabs">
      {work.audioCount > 0 && <button className={tab === 'audio' ? 'selected' : ''} onClick={() => onViewChange({ tab: 'audio' })}>音轨 <span>{tracks.length}</span></button>}
      {subtitlePanel && <button className={tab === 'subtitles' ? 'selected' : ''} onClick={() => onViewChange({ tab: 'subtitles' })}>字幕</button>}
      {videos.length > 0 && <button className={tab === 'video' ? 'selected' : ''} onClick={() => onViewChange({ tab: 'video' })}>视频 <span>{videos.length}</span></button>}
      <button className={tab === 'files' ? 'selected' : ''} onClick={() => onViewChange({ tab: 'files' })}>全部文件</button>
      <button className={tab === 'images' ? 'selected' : ''} onClick={() => onViewChange({ tab: 'images' })}>图片</button>
      <button className={tab === 'about' ? 'selected' : ''} onClick={() => onViewChange({ tab: 'about' })}>作品信息</button>
    </div>
    {loading ? <div className="loading-state">正在读取作品文件…</div> : error ? <div className="inline-empty"><Folder size={32} /><h2>作品文件暂时无法读取</h2><p>{error}</p></div> : tab === 'subtitles' ? subtitlePanel : tab === 'about' ? <div className="work-about"><h2>关于这部作品</h2>{work.description && <p>{work.description}</p>}<dl><dt>本地路径</dt><dd>{work.path}</dd><dt>作品编号</dt><dd>{work.rjId || '未匹配'}</dd>{work.seriesName && <><dt>所属系列</dt><dd>{work.seriesName}</dd></>}{work.releaseDate && <><dt>发售日期</dt><dd>{work.releaseDate}</dd></>}{ageLabel && <><dt>年龄分级</dt><dd>{ageLabel}</dd></>}<dt>收录格式</dt><dd>{work.formats.join('、')}</dd></dl></div> : tab === 'images' ? shown.length ? <div className="image-grid">{shown.map(entry => <button key={entry.path} onClick={() => void openEntry(entry)}><img src={entry.url!} alt={entry.name} loading="lazy" /><span>{entry.name}</span></button>)}</div> : <div className="inline-empty"><FileImage size={32} /><h2>文件夹里没有图片</h2><p>作品封面也可以通过「更换封面」手动选择。</p></div> : <div className="file-browser"><FolderTree entries={entries} activePath={folder} onSelect={setFolder} mode={tab === 'audio' ? 'audio' : tab === 'video' ? 'video' : 'files'} /><div className="track-list"><div className="track-list-header"><span>{folder || (tab === 'audio' ? '全部音轨' : tab === 'video' ? '全部视频' : '作品根目录')}</span>{folder && tab === 'files' && <button className="text-button" onClick={() => setFolder(folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : null)}><ArrowLeft size={13} />上一级</button>}<span>{shown.length} 项</span></div>{shown.map((entry, i) => { const active = player.work?.id === work.id && player.queue[player.index]?.path === entry.path; return <button className={`track-row ${active ? 'selected' : ''}`} key={entry.path} onClick={() => void openEntry(entry)}><span className="track-number">{active && player.playing ? <span className="equalizer"><i /><i /><i /></span> : entry.type === 'audio' ? String(i + 1).padStart(2, '0') : entry.type === 'video' ? <Video size={18} /> : entry.type === 'folder' ? <Folder size={18} /> : entry.type === 'text' ? <FileText size={18} /> : entry.type === 'image' ? <FileImage size={18} /> : <File size={18} />}</span><span className="track-name"><strong>{entry.type === 'audio' ? stripExtension(entry.name) : entry.name}</strong>{entry.parent && <small>{entry.parent}</small>}</span><span className="track-format">{entry.extension.replace(/^\./, '').toUpperCase()}</span><span className="track-size">{entry.type !== 'folder' ? sizeLabel(entry.size) : ''}</span><span className="track-action">{entry.type === 'video' ? <ArrowUpRight size={16} /> : entry.type === 'audio' ? <Play size={15} /> : <ChevronRight size={16} />}</span></button>; })}{!shown.length && <div className="inline-empty"><Music2 size={28} /><p>这个文件夹里没有{tab === 'audio' ? '音轨' : tab === 'video' ? '视频' : '文件'}。</p></div>}</div></div>}
    {preview && <div className="preview-backdrop" onClick={() => setPreview(null)}><section className={`preview-dialog ${preview.image ? 'image-preview' : ''}`} role="dialog" aria-modal="true" aria-label={preview.title} onClick={event => event.stopPropagation()}><header><h2>{preview.title}</h2><button ref={closePreviewRef} className="icon-button" aria-label="关闭预览" onClick={() => setPreview(null)}><X size={20} /></button></header>{preview.image ? <img src={preview.image} alt={preview.title} /> : <pre>{preview.text}</pre>}</section></div>}
  </section>;
}
