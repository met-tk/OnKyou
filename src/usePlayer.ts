import { useEffect, useRef, useState } from 'react';
import type { FileEntry, LibraryAPI, Settings, Work } from './types';
import { defaultLiveAsr, defaultSettings } from './defaults';

export type SleepMode = 'off' | 'timer' | 'track';

export interface UsePlayerOptions {
  onSeek?: (seconds: number) => void;
}

export const timeLabel = (value: number) => {
  if (!Number.isFinite(value)) return '0:00';
  const seconds = Math.max(0, Math.floor(value));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};
export function usePlayer(
  api: LibraryAPI | null,
  onWork: (work: Work) => void,
  onError: (message: string) => void,
  options?: UsePlayerOptions,
) {
  const audio = useRef<HTMLAudioElement | null>(null);
  if (!audio.current) audio.current = new Audio();
  const [work, setWork] = useState<Work | null>(null), [queue, setQueue] = useState<FileEntry[]>([]), [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false), [position, setPosition] = useState(0), [duration, setDuration] = useState(0);
  const [seekNonce, setSeekNonce] = useState(0), [lastSeekTime, setLastSeekTime] = useState(0);
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  const [sleepMode, setSleepMode] = useState<SleepMode>('off');
  const [sleepUntil, setSleepUntil] = useState<number | null>(null);
  const [sleepRemaining, setSleepRemaining] = useState(0);
  const [sleepRemainingMs, setSleepRemainingMs] = useState(0);
  const onSeekRef = useRef(options?.onSeek);
  onSeekRef.current = options?.onSeek;
  const emitSeek = (seconds: number) => {
    setLastSeekTime(seconds);
    setSeekNonce(n => n + 1);
    onSeekRef.current?.(seconds);
  };
  const latest = useRef({ api, work, queue, index, settings, sleepMode });
  latest.current = { api, work, queue, index, settings, sleepMode };
  const pendingSeek = useRef(0), playToken = useRef(0);
  const lastSavedPlayback = useRef('');
  const playbackSnapshotKey = (workId: string, trackPath: string, currentTime: number) => (
    `${workId}\0${trackPath}\0${Math.round(Math.max(0, currentTime) * 2) / 2}`
  );
  const savePosition = (force = false) => {
    const s = latest.current;
    if (!s.work || !s.queue[s.index]) return;
    const currentTime = audio.current!.currentTime || 0;
    const key = playbackSnapshotKey(s.work.id, s.queue[s.index].path, currentTime);
    if (!force && key === lastSavedPlayback.current) return;
    lastSavedPlayback.current = key;
    void s.api?.saveSettings({ playback: { workId: s.work.id, trackPath: s.queue[s.index].path, currentTime } }).catch(() => {
      if (lastSavedPlayback.current === key) lastSavedPlayback.current = '';
    });
  };
  const load = (entry: FileEntry, seek = 0, play = true) => {
    if (!entry.url) return;
    const element = audio.current!;
    element.pause(); pendingSeek.current = seek; setPosition(seek); setDuration(0);
    element.src = entry.url; element.load();
    if (play) void element.play().catch(error => {
      if (error.name !== 'AbortError') onError('这条音轨暂时无法播放。请检查文件是否仍在原位置，或尝试 MP3、WAV、FLAC 格式。');
    });
  };
  const start = async (nextWork: Work, entry?: FileEntry, items?: FileEntry[]) => {
    const token = ++playToken.current;
    try {
      savePosition();
      const tracks = (items ?? await api?.getEntries(nextWork.id) ?? []).filter(item => item.type === 'audio');
      if (token !== playToken.current) return;
      if (!tracks.length) throw new Error('这个作品中没有可播放的音频文件。');
      const at = Math.max(0, tracks.findIndex(item => item.path === entry?.path));
      setWork(nextWork); setQueue(tracks); setIndex(at); load(tracks[at]);
      if (api) { const updated = await api.updateWork(nextWork.id, { lastPlayedAt: new Date().toISOString() }); onWork(updated); }
    } catch (error) { onError(error instanceof Error ? error.message : '读取音轨失败'); }
  };
  const next = (direction = 1, ended = false) => {
    const s = latest.current, element = audio.current!;
    if (!s.queue.length) return;
    if (ended && s.sleepMode === 'track') {
      element.pause();
      setPlaying(false);
      savePosition();
      setSleepMode('off');
      setSleepUntil(null);
      return;
    }
    if (ended && s.settings.repeat === 'one') { element.currentTime = 0; setPosition(0); emitSeek(0); void element.play(); return; }
    if (direction < 0 && element.currentTime > 3) { element.currentTime = 0; setPosition(0); emitSeek(0); return; }
    let at = s.index + direction;
    if (s.settings.shuffle && s.queue.length > 1) at = (s.index + 1 + Math.floor(Math.random() * (s.queue.length - 1))) % s.queue.length;
    if (ended && at >= s.queue.length && s.settings.repeat === 'off') { setPlaying(false); savePosition(); return; }
    at = (at + s.queue.length) % s.queue.length;
    savePosition(); setIndex(at); load(s.queue[at]);
  };
  const nextRef = useRef(next); nextRef.current = next;
  useEffect(() => {
    const element = audio.current!;
    element.hidden = true;
    element.preload = 'metadata';
    element.setAttribute('aria-hidden', 'true');
    document.body.appendChild(element);
    const events = {
      timeupdate: () => setPosition(element.currentTime),
      loadedmetadata: () => { setDuration(Number.isFinite(element.duration) ? element.duration : 0); if (pendingSeek.current) { element.currentTime = Math.min(pendingSeek.current, element.duration || 0); pendingSeek.current = 0; } },
      durationchange: () => setDuration(Number.isFinite(element.duration) ? element.duration : 0),
      play: () => setPlaying(true), pause: () => { setPlaying(false); savePosition(); },
      ended: () => nextRef.current(1, true),
      error: () => { if (element.getAttribute('src')) onError('音频读取失败：文件可能已移动，或其编码不受播放器支持。'); },
    };
    Object.entries(events).forEach(([name, handler]) => element.addEventListener(name, handler));
    const interval = window.setInterval(() => {
      if (!element.paused && !element.ended) savePosition(false);
    }, 5000);
    const onBeforeUnload = () => savePosition(false);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => { savePosition(false); element.pause(); Object.entries(events).forEach(([name, handler]) => element.removeEventListener(name, handler)); element.remove(); window.clearInterval(interval); window.removeEventListener('beforeunload', onBeforeUnload); };
  }, []);
  useEffect(() => {
    let valid = true; ++playToken.current;
    audio.current!.pause(); audio.current!.removeAttribute('src'); audio.current!.load(); setWork(null); setQueue([]); setPosition(0); setDuration(0);
    void api?.getLibrary().then(async library => {
      if (!valid) return;
      setSettings({
        ...defaultSettings,
        ...library.settings,
        liveAsr: { ...defaultLiveAsr, ...(library.settings.liveAsr || {}) },
      });
      const saved = library.settings.playback;
      const savedWork = library.works.find(w => w.id === saved?.workId);
      if (saved && savedWork) {
        const tracks = (await api.getEntries(saved.workId)).filter(entry => entry.type === 'audio');
        const at = tracks.findIndex(track => track.path === saved.trackPath);
        if (!valid || at < 0) return;
        lastSavedPlayback.current = playbackSnapshotKey(savedWork.id, tracks[at].path, saved.currentTime || 0);
        setWork(savedWork); setQueue(tracks); setIndex(at); load(tracks[at], saved.currentTime, false);
      }
    }).catch(error => { if (valid) onError(String(error.message || error)); });
    return () => { valid = false; };
  }, [api]);
  useEffect(() => { audio.current!.volume = settings.volume; audio.current!.playbackRate = settings.playbackRate; }, [settings.volume, settings.playbackRate]);
  useEffect(() => {
    if (sleepMode !== 'timer' || !sleepUntil) {
      setSleepRemaining(0);
      setSleepRemainingMs(0);
      return;
    }
    const tick = () => {
      const left = Math.max(0, sleepUntil - Date.now());
      setSleepRemainingMs(left);
      setSleepRemaining(Math.ceil(left / 60000));
      if (!left) {
        audio.current!.pause();
        setSleepMode('off');
        setSleepUntil(null);
      }
    };
    tick();
    const interval = setInterval(tick, 200);
    return () => clearInterval(interval);
  }, [sleepMode, sleepUntil]);
  const patchSettings = (patch: Partial<Settings>) => { setSettings(s => ({ ...s, ...patch })); void api?.saveSettings(patch).catch(error => onError(error.message)); };
  const toggle = () => { const element = audio.current!; if (!element.src) return; if (element.paused) void element.play().catch(() => onError('无法播放此音轨，请重新选择文件。')); else element.pause(); };
  const seek = (value: number) => {
    if (!Number.isFinite(value) || !duration) return;
    const target = Math.max(0, Math.min(duration, value));
    audio.current!.currentTime = target;
    setPosition(target);
    savePosition();
    emitSeek(target);
  };
  // Read the live position so consecutive jumps also work between timeupdate events.
  const seekBy = (seconds: number) => seek(audio.current!.currentTime + seconds);
  const stop = () => { savePosition(); audio.current!.pause(); audio.current!.removeAttribute('src'); audio.current!.load(); setWork(null); setQueue([]); setDuration(0); setPosition(0); };
  useEffect(() => {
    if (!('mediaSession' in navigator) || !work) return;
    navigator.mediaSession.metadata = new MediaMetadata({ title: queue[index]?.name || work.title, artist: work.circle || '音境', album: work.title });
    navigator.mediaSession.setActionHandler('play', () => { void audio.current!.play(); });
    navigator.mediaSession.setActionHandler('pause', () => audio.current!.pause());
    navigator.mediaSession.setActionHandler('previoustrack', () => nextRef.current(-1));
    navigator.mediaSession.setActionHandler('nexttrack', () => nextRef.current(1));
    return () => { ['play', 'pause', 'previoustrack', 'nexttrack'].forEach(action => navigator.mediaSession.setActionHandler(action as MediaSessionAction, null)); };
  }, [work, index, queue]);
  return {
    work, queue, index, playing, position, duration, seekNonce, lastSeekTime, settings, start, next, toggle, seek, seekBy, patchSettings, stop,
    sleepMode, sleepRemaining, sleepRemainingMs, sleepUntil,
    setSleep: (minutes: number) => {
      const safe = Math.floor(minutes);
      if (!Number.isFinite(safe) || safe <= 0) {
        setSleepMode('off');
        setSleepUntil(null);
        return;
      }
      setSleepMode('timer');
      setSleepUntil(Date.now() + Math.min(240, Math.max(1, safe)) * 60000);
    },
    setSleepTrackEnd: () => {
      setSleepMode('track');
      setSleepUntil(null);
    },
    jump: (at: number) => { savePosition(); setIndex(at); load(queue[at]); },
  };
}
export type Player = ReturnType<typeof usePlayer>;
