import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, ChevronDown, ChevronRight, Disc3, Heart, Image as ImageIcon, Moon, Video,
  ListMusic, LoaderCircle, Music2, Pause, Play, Repeat1, Repeat2, RotateCcw, RotateCw, ScanLine,
  Search, Settings2, SkipBack, SkipForward, Unplug, Wifi, X, Check, Palette,
} from 'lucide-react';
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { getImage, getJson, native, type LibraryResponse, type MobileEntry, type MobileSubtitleOption, type MobileWork, type Pairing, type PlaybackState, type QueueTrack, type SubtitleContentResponse, type TrackSubtitlesResponse } from './api';
import ImageLightbox from './ImageLightbox';
import MarqueeText from './MarqueeText';
import SleepSheet, { formatSleepClock } from './SleepSheet';
import SubtitleView from './SubtitleView';
import { version as appVersion } from '../package.json';

type Shelf = 'all' | 'favorites' | string;
type Screen = 'library' | 'work' | 'player' | 'connection' | 'settings';
type ThemeId = 'dark-pink' | 'night-blue' | 'ink-green' | 'light-pink' | 'mist-blue' | 'warm-cream';
type GridColumns = 1 | 2 | 3;
type LibraryFilter = { kind: 'tag' | 'circle' | 'cv'; value: string } | null;

const CREATOR_URL = 'https://space.bilibili.com/24340298?spm_id_from=333.1007.0.0';

const themeOptions: { id: ThemeId; name: string; mode: '暗色' | '亮色'; swatches: [string, string, string] }[] = [
  { id: 'dark-pink', name: '暗粉', mode: '暗色', swatches: ['#1d1720', '#342634', '#e4b4ca'] },
  { id: 'night-blue', name: '夜蓝', mode: '暗色', swatches: ['#121c2b', '#23364c', '#acc8e2'] },
  { id: 'ink-green', name: '墨绿', mode: '暗色', swatches: ['#101b18', '#22362e', '#badbc7'] },
  { id: 'light-pink', name: '亮粉', mode: '亮色', swatches: ['#fbf8f8', '#eedee5', '#995b78'] },
  { id: 'mist-blue', name: '雾蓝', mode: '亮色', swatches: ['#f8fafb', '#e1eaf0', '#567a98'] },
  { id: 'warm-cream', name: '米白', mode: '亮色', swatches: ['#faf8f1', '#ebe7d9', '#75684e'] },
];

function readTheme(): ThemeId {
  try {
    const stored = localStorage.getItem('otoha.mobile.theme');
    if (themeOptions.some(option => option.id === stored)) return stored as ThemeId;
  } catch { /* Storage may be unavailable in a browser preview. */ }
  return 'dark-pink';
}

function readSpeed(): number {
  try {
    const stored = Number(localStorage.getItem('otoha.mobile.speed'));
    if ([1, 1.25, 1.5, 2].includes(stored)) return stored;
  } catch { /* Keep the standard playback speed. */ }
  return 1;
}

function readColumns(): GridColumns {
  try {
    const stored = localStorage.getItem('otoha.mobile.columns');
    if (stored === '1') return 1;
    if (stored === '3') return 3;
  } catch { /* Default to two columns when storage is unavailable. */ }
  return 2;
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

const initialPlayback: PlaybackState = {
  workId: null, entryId: null, title: '', artist: '', coverPath: null,
  playing: false, error: null, positionMs: 0, durationMs: 0, index: 0, count: 0, repeatMode: 0,
  sleepMode: 'off', sleepRemainingMs: 0,
};

function formatTime(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/ECONNREFUSED|Failed to connect|timeout|unreachable|UnknownHost/i.test(message)) return '连接不到电脑。请确认音羽仍在运行，且手机与电脑连接同一 Wi-Fi。';
  if (/401|403|revoked|授权/i.test(message)) return '这台手机的授权已失效，请在电脑端重新配对。';
  if (/SSL|certificate|fingerprint|证书/i.test(message)) return '电脑身份验证失败。请重新扫描电脑当前显示的二维码。';
  return message || '连接失败，请稍后重试。';
}

function useCover(path: string | null, revision: string | number) {
  const [source, setSource] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!element.current) return;
    const observer = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) setVisible(true); }, { rootMargin: '300px' });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let active = true;
    setSource(null);
    if (visible && path) getImage(path, revision).then(url => { if (active) setSource(url); }).catch(() => {});
    return () => { active = false; };
  }, [path, revision, visible]);
  return { element, source };
}

function Cover({ path, title, className = '', revision = 0, fallback = 'disc' }: { path: string | null; title: string; className?: string; revision?: string | number; fallback?: 'disc' | 'image' }) {
  const { element, source } = useCover(path, revision);
  return <div className={`cover ${className}`} ref={element}>
    {source
      ? <img src={source} alt={fallback === 'image' ? title : `${title}封面`} />
      : <div className="cover-fallback">{fallback === 'image' ? <ImageIcon size={28} strokeWidth={1.25} /> : <Disc3 size={38} strokeWidth={1.25} />}</div>}
  </div>;
}

function App() {
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [library, setLibrary] = useState<LibraryResponse | null>(null);
  const [screen, setScreen] = useState<Screen>('connection');
  const [playlistDrawerOpen, setPlaylistDrawerOpen] = useState(false);
  const [settingsReturnScreen, setSettingsReturnScreen] = useState<'library' | 'connection'>('library');
  const [playerReturnScreen, setPlayerReturnScreen] = useState<'library' | 'work'>('library');
  const [theme, setTheme] = useState<ThemeId>(readTheme);
  const [shelf, setShelf] = useState<Shelf>('all');
  const [query, setQuery] = useState('');
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>(null);
  const [work, setWork] = useState<MobileWork | null>(null);
  const [entries, setEntries] = useState<MobileEntry[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [playback, setPlayback] = useState<PlaybackState>(initialPlayback);
  const [qrInput, setQrInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [speed, setSpeed] = useState(readSpeed);
  const [columns, setColumns] = useState<GridColumns>(readColumns);
  const [seekPosition, setSeekPosition] = useState<number | null>(null);
  const [online, setOnline] = useState(false);
  const [focusEntryId, setFocusEntryId] = useState<string | null>(null);
  const [locatingTrack, setLocatingTrack] = useState(false);
  const [subtitleOpen, setSubtitleOpen] = useState(false);
  const [trackSubtitles, setTrackSubtitles] = useState<MobileSubtitleOption[]>([]);
  const [selectedSubtitleId, setSelectedSubtitleId] = useState<string | null>(null);
  const [subtitleContent, setSubtitleContent] = useState<SubtitleContentResponse | null>(null);
  const [subtitleListLoading, setSubtitleListLoading] = useState(false);
  const [subtitleContentLoading, setSubtitleContentLoading] = useState(false);
  const [subtitleError, setSubtitleError] = useState('');
  const [subtitleReloadKey, setSubtitleReloadKey] = useState(0);
  const [workTab, setWorkTab] = useState<'files' | 'images'>('files');
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [sleepSheetOpen, setSleepSheetOpen] = useState(false);
  const [sleepCustomMinutes, setSleepCustomMinutes] = useState('');
  const playlistTrigger = useRef<HTMLButtonElement>(null);
  const playlistDrawer = useRef<HTMLElement>(null);
  const playlistClose = useRef<HTMLButtonElement>(null);
  const filterReturn = useRef<{ screen: 'work' | 'player'; work: MobileWork | null; entries: MobileEntry[]; expanded: Set<string>; playerReturnScreen: 'library' | 'work' } | null>(null);
  const subtitleListCache = useRef<Map<string, MobileSubtitleOption[]>>(new Map());
  const subtitleContentCache = useRef<Map<string, SubtitleContentResponse>>(new Map());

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
    }
    try { localStorage.setItem('otoha.mobile.theme', theme); } catch { /* Theme still applies for this session. */ }
  }, [theme]);

  useEffect(() => {
    try { localStorage.setItem('otoha.mobile.speed', String(speed)); } catch { /* Playback remains available. */ }
  }, [speed]);

  useEffect(() => {
    try { localStorage.setItem('otoha.mobile.columns', String(columns)); } catch { /* Layout remains available. */ }
  }, [columns]);

  useEffect(() => {
    subtitleListCache.current.clear();
    subtitleContentCache.current.clear();
  }, [library?.revision]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const value = await getJson<LibraryResponse>('/v1/library');
      setLibrary(value);
      setOnline(true);
      setError('');
      if (Capacitor.isNativePlatform()) {
        native.getPairing().then(({ pairing: latest }) => { if (latest) setPairing(latest); }).catch(() => {});
      }
    } catch (failure) {
      setOnline(false);
      setError(errorMessage(failure));
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    native.getPairing().then(({ pairing: saved }) => {
      if (saved) { setPairing(saved); setScreen('library'); refresh(); }
    }).catch(failure => setError(errorMessage(failure)));
    native.getPlayback().then(setPlayback).catch(() => {});
    const listener = native.addListener('playback', setPlayback);
    const onVisible = () => { if (document.visibilityState === 'visible') { native.getPlayback().then(setPlayback).catch(() => {}); native.getPairing().then(({ pairing: saved }) => { if (saved) refresh(); }).catch(() => {}); } };
    document.addEventListener('visibilitychange', onVisible);
    return () => { listener.then(item => item.remove()); document.removeEventListener('visibilitychange', onVisible); };
  }, [refresh]);

  useEffect(() => {
    if (!pairing || screen !== 'library') return;
    const timer = window.setInterval(refresh, 30000);
    return () => window.clearInterval(timer);
  }, [pairing, screen, refresh]);

  useEffect(() => {
    if (library && shelf !== 'all' && shelf !== 'favorites' && !library.playlists.some(list => list.id === shelf)) setShelf('all');
  }, [library, shelf]);

  useEffect(() => {
    if (!playlistDrawerOpen || screen !== 'library') return;
    const background = [document.querySelector<HTMLElement>('.library-screen'), document.querySelector<HTMLElement>('.bottom-nav'), document.querySelector<HTMLElement>('.mini-player')]
      .filter((element): element is HTMLElement => Boolean(element));
    for (const element of background) element.inert = true;
    playlistClose.current?.focus();
    const onTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !playlistDrawer.current) return;
      const focusable = [...playlistDrawer.current.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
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
      playlistTrigger.current?.focus();
    };
  }, [playlistDrawerOpen, screen]);

  useEffect(() => {
    const onBack = () => {
      if (lightboxIndex !== null) setLightboxIndex(null);
      else if (sleepSheetOpen) setSleepSheetOpen(false);
      else if (playlistDrawerOpen) setPlaylistDrawerOpen(false);
      else if (screen === 'settings') setScreen(settingsReturnScreen);
      else if (screen === 'player' && subtitleOpen) setSubtitleOpen(false);
      else if (screen === 'player') setScreen(playerReturnScreen);
      else if (screen === 'work' || (screen === 'connection' && pairing)) setScreen('library');
      else if (screen === 'library' && libraryFilter && filterReturn.current) {
        const saved = filterReturn.current;
        setWork(saved.work);
        setEntries(saved.entries);
        setExpanded(saved.expanded);
        setPlayerReturnScreen(saved.playerReturnScreen);
        setLibraryFilter(null);
        filterReturn.current = null;
        setScreen(saved.screen);
      }
      else void native.minimize().catch(failure => setError(errorMessage(failure)));
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && (sleepSheetOpen || playlistDrawerOpen)) { event.preventDefault(); onBack(); }
    };
    window.addEventListener('otoha:back', onBack);
    window.addEventListener('keydown', onKeyDown);
    return () => { window.removeEventListener('otoha:back', onBack); window.removeEventListener('keydown', onKeyDown); };
  }, [screen, pairing, work, libraryFilter, playerReturnScreen, playlistDrawerOpen, settingsReturnScreen, subtitleOpen, lightboxIndex, sleepSheetOpen]);

  useEffect(() => {
    if (screen !== 'player' || !pairing || !playback.workId || !playback.entryId) {
      if (!playback.workId || !playback.entryId) {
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
    const cacheKey = `${workId}:${entryId}`;
    const cached = subtitleListCache.current.get(cacheKey);
    if (cached) {
      const nextSub = cached.find(item => item.matched)?.id ?? null;
      const cachedBody = nextSub ? subtitleContentCache.current.get(`${workId}:${nextSub}`) ?? null : null;
      setTrackSubtitles(cached);
      setSelectedSubtitleId(nextSub);
      setSubtitleContent(cachedBody);
      setSubtitleError('');
      setSubtitleListLoading(false);
      return;
    }
    let active = true;
    setTrackSubtitles([]);
    setSelectedSubtitleId(null);
    setSubtitleContent(null);
    setSubtitleError('');
    setSubtitleListLoading(true);
    getJson<TrackSubtitlesResponse>(`/v1/works/${workId}/tracks/${entryId}/subtitles`)
      .then(response => {
        if (!active) return;
        const list = Array.isArray(response.subtitles) ? response.subtitles : [];
        setBoundedCache(subtitleListCache.current, cacheKey, list);
        const nextSub = list.find(item => item.matched)?.id ?? null;
        const cachedBody = nextSub ? subtitleContentCache.current.get(`${workId}:${nextSub}`) ?? null : null;
        setTrackSubtitles(list);
        setSelectedSubtitleId(nextSub);
        setSubtitleContent(cachedBody);
        setSubtitleListLoading(false);
      })
      .catch(failure => {
        if (!active) return;
        setSubtitleError(errorMessage(failure));
        setSubtitleListLoading(false);
      });
    return () => { active = false; };
  }, [screen, pairing, playback.workId, playback.entryId, subtitleReloadKey]);

  useEffect(() => {
    if (screen !== 'player' || !subtitleOpen || !pairing || !playback.workId || !selectedSubtitleId) {
      if (!selectedSubtitleId) { setSubtitleContent(null); setSubtitleContentLoading(false); }
      return;
    }
    const workId = playback.workId;
    const subtitleId = selectedSubtitleId;
    const cacheKey = `${workId}:${subtitleId}`;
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
    getJson<SubtitleContentResponse>(`/v1/works/${workId}/subtitles/${subtitleId}`)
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
  }, [screen, subtitleOpen, pairing, playback.workId, selectedSubtitleId, subtitleReloadKey]);

  const connect = async (qr: string) => {
    if (!qr.trim()) return;
    setBusy(true);
    setError('');
    try {
      const connected = await native.pair({ qr: qr.trim(), deviceName: 'Android 音羽' });
      setPairing(connected);
      setQrInput('');
      setScreen('library');
      await refresh();
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  };

  const scan = async () => {
    try { const result = await native.scan(); await connect(result.value); }
    catch (failure) { if (!/cancel/i.test(String(failure))) setError(errorMessage(failure)); }
  };

  const disconnect = async () => {
    await native.disconnect();
    subtitleListCache.current.clear();
    subtitleContentCache.current.clear();
    setSubtitleOpen(false);
    setSleepSheetOpen(false);
    setLightboxIndex(null);
    setPairing(null); setLibrary(null); setWork(null); setEntries([]);
    setScreen('connection'); setOnline(false); setError(''); setPlayback(initialPlayback);
  };

  const openWork = async (selected: MobileWork, activeEntryId?: string) => {
    setLightboxIndex(null);
    setWorkTab('files');
    if (!activeEntryId) {
      setWork(selected); setEntries([]); setExpanded(new Set()); setFocusEntryId(null);
      setError(''); setScreen('work');
    }
    try {
      const response = await getJson<{ entries: MobileEntry[] }>(`/v1/works/${selected.id}/entries`);
      setWork(selected);
      setEntries(response.entries);
      const activeEntry = response.entries.find(entry => entry.id === activeEntryId);
      if (activeEntry) {
        const byPath = new Map(response.entries.map(entry => [entry.path, entry]));
        const ancestors = new Set<string>();
        for (let parent = activeEntry.parent; parent;) {
          const folder = byPath.get(parent);
          if (!folder || folder.type !== 'folder') break;
          ancestors.add(folder.path);
          parent = folder.parent;
        }
        setExpanded(ancestors);
        setFocusEntryId(activeEntry.id);
      } else {
        const firstFolder = response.entries.find(entry => entry.type === 'folder' && !entry.parent);
        if (firstFolder) setExpanded(new Set([firstFolder.path]));
        if (activeEntryId) setError('当前音轨已不在此作品的目录中。');
      }
      if (activeEntryId) setScreen('work');
      setOnline(true);
    } catch (failure) { setOnline(false); setError(errorMessage(failure)); }
  };

  useEffect(() => {
    if (screen !== 'work' || !focusEntryId) return;
    const target = [...document.querySelectorAll<HTMLElement>('[data-entry-id]')]
      .find(element => element.dataset.entryId === focusEntryId);
    if (target) { target.scrollIntoView({ block: 'center', behavior: 'smooth' }); setFocusEntryId(null); }
  }, [screen, entries, expanded, focusEntryId]);

  const viewCurrentWork = async () => {
    if (!playback.workId || !playback.entryId) return;
    setLocatingTrack(true);
    setError('');
    try {
      let currentLibrary = library;
      if (!currentLibrary?.works.some(item => item.id === playback.workId)) {
        currentLibrary = await getJson<LibraryResponse>('/v1/library');
        setLibrary(currentLibrary);
      }
      const selected = currentLibrary.works.find(item => item.id === playback.workId);
      if (!selected) { setError('当前作品已不在音声库中。'); return; }
      await openWork(selected, playback.entryId);
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setLocatingTrack(false); }
  };

  const filterLibrary = (kind: 'tag' | 'circle' | 'cv', value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (screen === 'work' || screen === 'player') {
      filterReturn.current = {
        screen,
        work,
        entries,
        expanded: new Set(expanded),
        playerReturnScreen,
      };
    }
    setSubtitleOpen(false);
    setShelf('all'); setQuery(''); setLibraryFilter({ kind, value: trimmed }); setScreen('library');
  };

  const clearLibraryFilter = () => { filterReturn.current = null; setLibraryFilter(null); };

  const selectShelf = (next: Shelf) => {
    setShelf(next);
    setQuery('');
    clearLibraryFilter();
    setPlaylistDrawerOpen(false);
  };

  const openSettings = (from: 'library' | 'connection') => {
    setSettingsReturnScreen(from);
    setScreen('settings');
  };

  const openPlayer = () => {
    setSubtitleOpen(false);
    setPlayerReturnScreen(screen === 'work' ? 'work' : 'library');
    setScreen('player');
  };

  const audioEntries = useMemo(() => entries.filter(entry => entry.type === 'audio' && entry.url && entry.extension.toLowerCase() !== '.wma'), [entries]);
  const imageEntries = useMemo(() => entries.filter(entry => entry.type === 'image' && entry.url), [entries]);
  const applySleep = async (mode: 'off' | 'timer' | 'track', minutes?: number) => {
    try {
      await native.setSleep({ mode, minutes });
      setPlayback(previous => ({
        ...previous,
        sleepMode: mode,
        sleepRemainingMs: mode === 'timer' && minutes ? minutes * 60_000 : 0,
      }));
      setError('');
      setSleepSheetOpen(false);
    } catch (failure) { setError(errorMessage(failure)); }
  };
  const playTrack = async (selected: MobileEntry) => {
    if (!work) return;
    const tracks: QueueTrack[] = audioEntries.map(entry => ({
      workId: work.id, entryId: entry.id, title: entry.name.replace(/\.[^.]+$/, ''),
      artist: work.circle || work.title, coverPath: work.coverUrl, path: entry.url!,
    }));
    const index = tracks.findIndex(track => track.entryId === selected.id);
    if (index < 0) return;
    try {
      await native.play({ tracks, index, revision: String(library?.revision ?? 0) });
      if (speed !== 1) await native.control({ action: 'speed', value: speed });
    }
    catch (failure) { setError(errorMessage(failure)); }
  };

  const openVideo = async (selected: MobileEntry) => {
    if (!selected.url) return;
    try { await native.openVideo({ path: selected.url, title: selected.name.replace(/\.[^.]+$/, '') }); }
    catch (failure) { setError(errorMessage(failure)); }
  };

  const control = async (action: 'play' | 'pause' | 'next' | 'previous' | 'seek' | 'speed' | 'retry' | 'repeat', value?: number) => {
    try {
      await native.control({ action, value });
      if (action === 'repeat' && value !== undefined) setPlayback(previous => ({ ...previous, repeatMode: value }));
    }
    catch (failure) { setError(errorMessage(failure)); }
  };

  const toggleFolder = (path: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (next.has(path)) next.delete(path); else next.add(path);
    return next;
  });

  const renderTree = (parent = '', depth = 0): React.ReactNode => entries.filter(entry => entry.parent === parent).map(entry => {
    if (entry.type === 'folder') return <div key={entry.id} className="folder-group">
      <button className="folder-row" style={{ paddingLeft: `${16 + depth * 15}px` }} onClick={() => toggleFolder(entry.path)} aria-expanded={expanded.has(entry.path)}>
        {expanded.has(entry.path) ? <ChevronDown size={17} /> : <ChevronRight size={17} />}
        <span className="folder-spine" /><span className="folder-name">{entry.name}</span>
      </button>
      {expanded.has(entry.path) && <div className="folder-children">{renderTree(entry.path, depth + 1)}</div>}
    </div>;
    if (entry.type === 'video') return <button key={entry.id} className="track-row video-row" style={{ paddingLeft: `${19 + depth * 16}px` }} onClick={() => openVideo(entry)}>
      <span className="track-icon"><Video size={17} /></span>
      <span className="track-name">{entry.name.replace(/\.[^.]+$/, '')}</span>
      <span className="track-extension">MP4</span>
    </button>;
    if (entry.type === 'image' && entry.url) {
      const imageIndex = imageEntries.findIndex(item => item.id === entry.id);
      return <button key={entry.id} data-entry-id={entry.id} className="track-row image-row" style={{ paddingLeft: `${19 + depth * 16}px` }} onClick={() => setLightboxIndex(imageIndex >= 0 ? imageIndex : 0)}>
        <span className="track-icon"><ImageIcon size={17} /></span>
        <span className="track-name">{entry.name}</span>
        <span className="track-extension">{entry.extension.replace('.', '').toUpperCase() || 'IMG'}</span>
      </button>;
    }
    if (entry.type !== 'audio') return null;
    if (entry.extension.toLowerCase() === '.wma') return <div key={entry.id} className="track-row unsupported" style={{ paddingLeft: `${19 + depth * 16}px` }}>
      <span className="track-icon"><Music2 size={16} /></span>
      <span className="track-name">{entry.name.replace(/\.[^.]+$/, '')}</span>
      <span className="track-extension">WMA · 请在电脑端收听</span>
    </div>;
    const active = playback.workId === work?.id && playback.entryId === entry.id;
    const trackTitle = entry.name.replace(/\.[^.]+$/, '');
    return <button key={entry.id} data-entry-id={entry.id} className={`track-row ${active ? 'active' : ''}`} style={{ paddingLeft: `${19 + depth * 16}px` }} onClick={() => playTrack(entry)}>
      <span className="track-icon">{active && playback.playing ? <Music2 size={17} /> : <Play size={15} fill="currentColor" />}</span>
      {active ? <MarqueeText className="track-name" text={trackTitle} /> : <span className="track-name">{trackTitle}</span>}
      <span className="track-extension">{entry.extension.replace('.', '').toUpperCase()}</span>
    </button>;
  });

  const filteredWorks = useMemo(() => {
    const selected = library?.works.filter(item => shelf === 'all' ? true : shelf === 'favorites' ? item.favorite : library.playlists.find(list => list.id === shelf)?.workIds.includes(item.id)) ?? [];
    const normalized = query.trim().toLocaleLowerCase();
    return selected.filter(item => {
      const matchesFilter = !libraryFilter
        || (libraryFilter.kind === 'tag' && item.tags?.includes(libraryFilter.value))
        || (libraryFilter.kind === 'circle' && item.circle === libraryFilter.value)
        || (libraryFilter.kind === 'cv' && item.cvs?.includes(libraryFilter.value));
      return matchesFilter && (!normalized || [item.title, item.circle, item.rjId, ...(item.cvs ?? [])].some(value => value?.toLocaleLowerCase().includes(normalized)));
    });
  }, [library, shelf, query, libraryFilter]);
  const currentPlayerWork = useMemo(() => {
    if (!playback.workId) return null;
    return library?.works.find(item => item.id === playback.workId) ?? (work?.id === playback.workId ? work : null);
  }, [library, playback.workId, work]);
  const filterPrefix = libraryFilter?.kind === 'circle' ? '社团' : libraryFilter?.kind === 'cv' ? '声优' : 'ジャンル';
  const title = shelf === 'all' ? '音声库' : shelf === 'favorites' ? '收藏' : library?.playlists.find(list => list.id === shelf)?.name ?? '播放列表';
  const repeatMode = playback.repeatMode === 1 || playback.repeatMode === 2 ? playback.repeatMode : 0;
  const repeatLabel = ['顺序播放', '单曲循环', '列表循环'][repeatMode];
  const sleepMode = playback.sleepMode === 'timer' || playback.sleepMode === 'track' ? playback.sleepMode : 'off';
  const sleepRemainingMs = typeof playback.sleepRemainingMs === 'number' ? playback.sleepRemainingMs : 0;
  const sleepLabel = sleepMode === 'timer' ? `${formatSleepClock(sleepRemainingMs)} 后暂停` : sleepMode === 'track' ? '播完本曲暂停' : '睡眠定时';

  return <div className="app-shell">
    {screen === 'connection' && <main className="connection-screen">
      <div className="connection-heading"><div className="brand-lockup"><img className="brand-icon" src="/icon.png" alt="" /><span>音羽</span></div><button className="icon-button" aria-label="设置" onClick={() => openSettings('connection')}><Settings2 size={23} /></button></div>
      <h1>连接电脑</h1>
      <p className="connection-copy">在电脑端开启「手机访问」，然后扫描二维码。</p>
      <button className="primary-action" onClick={scan} disabled={busy || !Capacitor.isNativePlatform()}><ScanLine size={20} />{busy ? '正在连接…' : '扫描电脑二维码'}</button>
      <div className="manual-pair"><label htmlFor="pair-code">或粘贴配对内容</label><div className="manual-field"><input id="pair-code" value={qrInput} onChange={event => setQrInput(event.target.value)} placeholder="otoha://pair?..." autoComplete="off" /><button onClick={() => connect(qrInput)} disabled={busy || !qrInput.trim()} aria-label="连接电脑"><ArrowRight size={20} /></button></div></div>
      {!Capacitor.isNativePlatform() && <p className="hint">请在 Android 应用中扫码连接。浏览器预览仅展示界面。</p>}
      {error && <p className="error-box" role="alert">{error}</p>}
    </main>}

    {screen === 'library' && <main className="library-screen">
      <header className="library-toolbar"><label className="search-field"><Search size={19} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索作品、社团或 RJ 号" /><span className="sr-only">搜索音声库</span></label><button ref={playlistTrigger} className="playlist-trigger" aria-label="浏览播放列表" aria-expanded={playlistDrawerOpen} onClick={() => setPlaylistDrawerOpen(true)}><ListMusic size={22} /></button></header>
      <section className="page-intro"><h1>{title}</h1><p>{library ? `${filteredWorks.length} 部作品` : '正在读取电脑音声库'}</p></section>
      {libraryFilter && <div className="active-filter"><span>{filterPrefix}：{libraryFilter.value}</span><button onClick={clearLibraryFilter} aria-label={`清除 ${libraryFilter.value} 筛选`}><X size={16} />清除</button></div>}
      {error && <div className="inline-error" role="alert"><span>{error}</span><button onClick={refresh}>重试</button></div>}
      {!library && !error && <div className="loading-state"><LoaderCircle className="spin" size={26} />正在读取音声库</div>}
      {library && filteredWorks.length === 0 && <div className="empty-state"><Disc3 size={39} strokeWidth={1.2} /><h2>{libraryFilter || query ? '没有找到相关作品' : shelf === 'all' ? '音声库还没有作品' : '这里还没有作品'}</h2>{!libraryFilter && !query && <p>{shelf === 'all' ? '请在电脑端添加文件夹。' : '请在电脑端整理收藏和播放列表。'}</p>}</div>}
      {filteredWorks.length > 0 && <div className="work-grid" data-columns={columns}>{filteredWorks.map(item => <button className="work-card" key={item.id} onClick={() => openWork(item)}><Cover path={item.coverUrl} title={item.title} revision={library?.revision} /><span className="work-title">{item.title}</span><span className="work-circle">{item.circle || item.rjId || `${item.audioCount} 条音轨`}</span>{item.cvs?.length > 0 && <span className="work-cvs">{item.cvs.join('、')}</span>}</button>)}</div>}
      {library && <div className="library-footer"><button onClick={refresh} disabled={refreshing}><RotateCw size={15} className={refreshing ? 'spin' : ''} />刷新音声库</button></div>}
    </main>}

    {screen === 'settings' && <main className="settings-screen">
      <header className="subbar"><button className="icon-button" aria-label="返回" onClick={() => setScreen(settingsReturnScreen)}><ArrowLeft size={23} /></button><span>设置</span><div className="subbar-spacer" /></header>
      <div className="settings-content">
        <section className="settings-group" aria-labelledby="settings-theme"><div className="settings-heading"><Palette size={18} /><h2 id="settings-theme">外观主题</h2></div>
          <div className="theme-grid">{themeOptions.map(option => <button key={option.id} className={`theme-choice ${theme === option.id ? 'selected' : ''}`} aria-pressed={theme === option.id} aria-label={`${option.mode}主题：${option.name}`} onClick={() => setTheme(option.id)}>
            <span className="theme-swatch" style={{ background: option.swatches[0] }}><span style={{ background: option.swatches[1] }} /><i style={{ background: option.swatches[2] }} /></span><span className="theme-name">{option.name}</span>{theme === option.id && <Check size={15} className="theme-check" />}
          </button>)}</div>
          <div className="setting-row stacked library-view-setting"><span>音声库视图</span><div className="setting-options" role="group" aria-label="音声库视图">{([1, 2, 3] as const).map(count => <button key={count} type="button" className={columns === count ? 'selected' : ''} aria-pressed={columns === count} onClick={() => setColumns(count)}>{count === 1 ? '单栏' : count === 2 ? '双栏' : '三栏'}</button>)}</div></div>
        </section>
        <section className="settings-group" aria-labelledby="settings-playback"><div className="settings-heading"><Music2 size={18} /><h2 id="settings-playback">播放</h2></div>
          <div className="setting-row stacked"><span>播放模式</span><div className="setting-options" role="group" aria-label="播放模式">{['顺序播放', '单曲循环', '列表循环'].map((label, index) => <button key={label} className={repeatMode === index ? 'selected' : ''} aria-pressed={repeatMode === index} disabled={!pairing} onClick={() => control('repeat', index)}>{label}</button>)}</div></div>
          <div className="setting-row stacked"><span>播放速度</span><div className="setting-options" role="group" aria-label="播放速度">{[1, 1.25, 1.5, 2].map(value => <button key={value} className={speed === value ? 'selected' : ''} aria-pressed={speed === value} onClick={() => { setSpeed(value); if (pairing && playback.entryId) void control('speed', value); }}>{value}×</button>)}</div></div>
        </section>
        <section className="settings-group" aria-labelledby="settings-connection"><div className="settings-heading"><Wifi size={18} /><h2 id="settings-connection">电脑连接</h2></div>
          <div className="connection-summary"><span className={`connection-dot ${online ? 'online' : ''}`} /><div><strong>{pairing ? online ? '已连接' : '暂时离线' : '尚未连接'}</strong>{pairing && <small>{pairing.host}:{pairing.port}</small>}</div></div>
          {pairing ? <div className="connection-actions"><button onClick={refresh} disabled={refreshing}><RotateCw size={17} className={refreshing ? 'spin' : ''} />刷新音声库</button><button onClick={() => { setError(''); setScreen('connection'); }}><ScanLine size={17} />重新扫码</button><button className="destructive" onClick={() => void disconnect().catch(failure => setError(errorMessage(failure)))}><Unplug size={17} />断开这台电脑</button></div>
            : <button className="connect-action" onClick={() => setScreen('connection')}><ScanLine size={18} />连接电脑<ChevronRight size={17} /></button>}
          {error && <p className="error-box" role="alert">{error}</p>}
        </section>
        <footer className="settings-version"><span>版本 {appVersion}</span><span className="settings-version-sep" aria-hidden="true">·</span><a className="creator-link" href={CREATOR_URL} onClick={event => { event.preventDefault(); if (Capacitor.isNativePlatform()) void native.openCreatorProfile().catch(failure => setError(errorMessage(failure))); else window.open(CREATOR_URL, '_blank', 'noopener,noreferrer'); }}>AI-driven by Taketo</a></footer>
      </div>
    </main>}

    {screen === 'work' && <main className="work-screen">
      <header className="subbar"><button className="icon-button" aria-label="返回音声库" onClick={() => setScreen('library')}><ArrowLeft size={23} /></button><span>作品详情</span><div className="subbar-spacer" /></header>
      {work && <><div className="work-hero"><Cover path={work.coverUrl} title={work.title} className="hero-cover" revision={library?.revision} /><h1>{work.title}</h1><div className="work-credits" aria-label="作品社团与声优">{work.circle ? <button type="button" className="credit-chip circle" onClick={() => filterLibrary('circle', work.circle)} aria-label={`按社团筛选：${work.circle}`}><span className="credit-chip-kind">社团</span><span className="credit-chip-value">{work.circle}</span></button> : <span className="credit-fallback">{work.rjId || '未知社团'}</span>}{work.cvs?.map(cv => <button key={cv} type="button" className="credit-chip cv" onClick={() => filterLibrary('cv', cv)} aria-label={`按声优筛选：${cv}`}><span className="credit-chip-kind">CV</span><span className="credit-chip-value">{cv}</span></button>)}</div><div className="work-meta"><span>{work.audioCount} 条音轨</span>{work.videoCount > 0 && <span>{work.videoCount} 个视频</span>}{work.rjId && <span>{work.rjId}</span>}{work.favorite && <span><Heart size={13} fill="currentColor" />已收藏</span>}</div>{work.tags?.length > 0 && <div className="work-tags" aria-label="ジャンル标签">{work.tags.map(tag => <button key={tag} onClick={() => filterLibrary('tag', tag)}>#{tag}</button>)}</div>}</div>
        <section className="track-section"><div className="section-heading"><h2>音轨与文件夹</h2><span>{imageEntries.length > 0 ? `${audioEntries.length + entries.filter(entry => entry.type === 'video').length} 媒体 · ${imageEntries.length} 图` : `${audioEntries.length + entries.filter(entry => entry.type === 'video').length} 项`}</span></div>{imageEntries.length > 0 && <div className="work-tabs" role="tablist" aria-label="作品内容分类"><button type="button" role="tab" aria-selected={workTab === 'files'} className={workTab === 'files' ? 'selected' : ''} onClick={() => setWorkTab('files')}>目录</button><button type="button" role="tab" aria-selected={workTab === 'images'} className={workTab === 'images' ? 'selected' : ''} onClick={() => setWorkTab('images')}>图片 ({imageEntries.length})</button></div>}{error && <p className="error-box" role="alert">{error}</p>}{entries.length ? (workTab === 'images' && imageEntries.length > 0 ? <div className="work-image-grid">{imageEntries.map((item, idx) => <button key={item.id} type="button" className="work-image-card" onClick={() => setLightboxIndex(idx)}><Cover path={`${item.url}/thumb`} title={item.name} fallback="image" revision={library?.revision} /><span>{item.name}</span></button>)}</div> : <div className="track-tree">{renderTree()}</div>) : !error && <div className="loading-state"><LoaderCircle className="spin" size={25} />正在读取目录</div>}</section>
      </>}
    </main>}

    {screen === 'player' && <main className="player-screen"><header className="subbar"><button className="icon-button" aria-label="收起播放器" onClick={() => { setSubtitleOpen(false); setScreen(playerReturnScreen); }}><ChevronDown size={26} /></button><span>正在播放</span><div className="subbar-spacer" /></header>
      <div className={`player-art ${subtitleOpen ? 'is-subtitle' : ''}`}>
        {subtitleOpen ? (
          <SubtitleView
            subtitles={trackSubtitles}
            selectedId={selectedSubtitleId}
            content={subtitleContent}
            loading={subtitleListLoading || subtitleContentLoading}
            error={subtitleError}
            positionMs={seekPosition ?? playback.positionMs}
            onSelectSubtitle={id => setSelectedSubtitleId(id)}
            onRetry={() => {
              if (playback.workId && playback.entryId) subtitleListCache.current.delete(`${playback.workId}:${playback.entryId}`);
              if (playback.workId && selectedSubtitleId) subtitleContentCache.current.delete(`${playback.workId}:${selectedSubtitleId}`);
              setSubtitleReloadKey(key => key + 1);
            }}
            onSeek={ms => {
              void control('seek', ms);
              setPlayback(previous => ({ ...previous, positionMs: ms }));
            }}
            onExit={() => setSubtitleOpen(false)}
          />
        ) : (
          <>
            <button className="art-seek" aria-label="后退十五秒" onClick={() => control('seek', Math.max(0, playback.positionMs - 15000))}><RotateCcw size={24} /><span>15</span></button>
            <button type="button" className="player-cover-trigger" aria-label="查看滚动字幕" onClick={() => setSubtitleOpen(true)}>
              <Cover path={playback.coverPath} title={playback.title} revision={library?.revision} />
              {trackSubtitles.some(item => item.matched) && <span className="cover-subtitle-badge">字幕</span>}
            </button>
            <button className="art-seek" aria-label="前进十五秒" onClick={() => control('seek', playback.positionMs + 15000)}><RotateCw size={24} /><span>15</span></button>
          </>
        )}
      </div>
      <div className="player-title"><MarqueeText as="h1" text={playback.title || '尚未播放'} />{currentPlayerWork && (currentPlayerWork.circle || currentPlayerWork.cvs?.length > 0) ? <div className="player-credits" aria-label="作品社团与声优">{currentPlayerWork.circle && <button type="button" className="credit-chip circle" onClick={() => filterLibrary('circle', currentPlayerWork.circle)} aria-label={`按社团筛选：${currentPlayerWork.circle}`}><span className="credit-chip-kind">社团</span><span className="credit-chip-value">{currentPlayerWork.circle}</span></button>}{currentPlayerWork.cvs?.map(cv => <button key={cv} type="button" className="credit-chip cv" onClick={() => filterLibrary('cv', cv)} aria-label={`按声优筛选：${cv}`}><span className="credit-chip-kind">CV</span><span className="credit-chip-value">{cv}</span></button>)}</div> : playback.artist ? <MarqueeText as="p" text={playback.artist} /> : <p />}</div>
      {error && <div className="player-error" role="alert"><span>{error}</span></div>}
      {playback.error && <div className="player-error" role="alert"><span>{playback.error}</span><button onClick={() => control('retry')}>重试播放</button></div>}
      <div className="seek-area"><input type="range" aria-label="播放进度" min="0" max={Math.max(1, playback.durationMs)} value={seekPosition ?? playback.positionMs} onChange={event => setSeekPosition(Number(event.target.value))} onPointerUp={event => { control('seek', Number(event.currentTarget.value)); setSeekPosition(null); }} onKeyUp={event => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { control('seek', Number(event.currentTarget.value)); setSeekPosition(null); } }} /><div><span>{formatTime(seekPosition ?? playback.positionMs)}</span><span>{formatTime(playback.durationMs)}</span></div></div>
      <div className="player-controls">
        <button className={`mode-control ${repeatMode ? 'selected' : ''}`} aria-label={`播放模式：${repeatLabel}，点击切换`} title={repeatLabel} onClick={() => control('repeat', (repeatMode + 1) % 3)}>{repeatMode === 0 ? <ListMusic size={23} /> : repeatMode === 1 ? <Repeat1 size={23} /> : <Repeat2 size={23} />}</button>
        <button aria-label="上一首" onClick={() => control('previous')}><SkipBack size={25} fill="currentColor" /></button>
        <button className="play-large" aria-label={playback.playing ? '暂停' : '播放'} onClick={() => control(playback.playing ? 'pause' : 'play')}>{playback.playing ? <Pause size={28} fill="currentColor" /> : <Play size={28} fill="currentColor" />}</button>
        <button aria-label="下一首" onClick={() => control('next')}><SkipForward size={25} fill="currentColor" /></button>
        <button className="work-control" aria-label={locatingTrack ? '正在查找所属作品' : '查看所属作品'} title="查看所属作品" onClick={viewCurrentWork} disabled={!playback.workId || locatingTrack}>{locatingTrack ? <LoaderCircle className="spin" size={23} /> : <Disc3 size={23} />}</button>
      </div>
      <div className="player-extras"><button onClick={() => { const next = speed === 1 ? 1.25 : speed === 1.25 ? 1.5 : speed === 1.5 ? 2 : 1; setSpeed(next); control('speed', next); }} aria-label="播放速度">{speed.toFixed(speed === 1 ? 0 : speed === 1.5 ? 1 : 2)}× 速度</button><button type="button" className={`player-sleep-btn ${sleepMode !== 'off' ? 'active' : ''}`} aria-label={sleepLabel} onClick={() => setSleepSheetOpen(true)}><Moon size={14} /><span>{sleepLabel}</span></button><span>{playback.count ? `${playback.index + 1} / ${playback.count}` : ''}</span></div>
    </main>}

    {screen === 'connection' && pairing && <button className="connection-back" onClick={() => setScreen('library')}><X size={18} />返回音声库</button>}
    {screen !== 'connection' && playback.entryId && screen !== 'player' && <button className={`mini-player ${screen === 'work' ? 'in-work' : ''}`} onClick={openPlayer}><Cover path={playback.coverPath} title={playback.title} revision={library?.revision} /><span className="mini-info"><MarqueeText as="strong" text={playback.title} /><small>{playback.artist}</small></span><span className="mini-control" onClick={event => { event.stopPropagation(); control(playback.playing ? 'pause' : 'play'); }}>{playback.playing ? <Pause size={21} fill="currentColor" /> : <Play size={21} fill="currentColor" />}</span></button>}
    {(screen === 'library' || (screen === 'settings' && pairing)) && <nav className="bottom-nav" aria-label="主导航"><button className={screen === 'library' ? 'active' : ''} aria-current={screen === 'library' ? 'page' : undefined} onClick={() => setScreen('library')}><Disc3 size={21} /><span>音声库</span></button><button className={screen === 'settings' ? 'active' : ''} aria-current={screen === 'settings' ? 'page' : undefined} onClick={() => openSettings('library')}><Settings2 size={21} /><span>设置</span></button></nav>}
    {screen === 'work' && playback.entryId && <div className="work-bottom-space" />}
    {playlistDrawerOpen && screen === 'library' && <div className="playlist-layer"><button className="playlist-backdrop" aria-label="关闭播放列表" onClick={() => setPlaylistDrawerOpen(false)} /><aside ref={playlistDrawer} className="playlist-drawer" role="dialog" aria-modal="true" aria-label="播放列表"><header><div><ListMusic size={20} /><h2>播放列表</h2></div><button ref={playlistClose} className="icon-button" aria-label="关闭播放列表" onClick={() => setPlaylistDrawerOpen(false)}><X size={22} /></button></header><div className="playlist-drawer-content"><button className={`playlist-item ${shelf === 'all' ? 'selected' : ''}`} onClick={() => selectShelf('all')}><Disc3 size={19} /><span>全部作品</span><small>{library?.works.length ?? 0}</small>{shelf === 'all' && <Check size={17} />}</button><button className={`playlist-item ${shelf === 'favorites' ? 'selected' : ''}`} onClick={() => selectShelf('favorites')}><Heart size={19} /><span>收藏</span><small>{library?.works.filter(item => item.favorite).length ?? 0}</small>{shelf === 'favorites' && <Check size={17} />}</button><h3>我的播放列表</h3>{library?.playlists.length ? library.playlists.map(list => <button key={list.id} className={`playlist-item ${shelf === list.id ? 'selected' : ''}`} onClick={() => selectShelf(list.id)}><ListMusic size={19} /><span>{list.name}</span><small>{list.workIds.length}</small>{shelf === list.id && <Check size={17} />}</button>) : <p className="playlist-empty">还没有播放列表，可在电脑端创建。</p>}</div></aside></div>}
    <SleepSheet
      open={sleepSheetOpen}
      sleepMode={sleepMode}
      sleepRemainingMs={sleepRemainingMs}
      customMinutes={sleepCustomMinutes}
      onCustomMinutesChange={setSleepCustomMinutes}
      onSelect={(mode, minutes) => void applySleep(mode, minutes)}
      onClose={() => setSleepSheetOpen(false)}
      error={error}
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
  </div>;
}

export default App;
