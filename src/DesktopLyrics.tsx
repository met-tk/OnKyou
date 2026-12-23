import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from 'react';
import { Captions, Lock, LockOpen, Minus, Pause, Play, Plus, SkipBack, SkipForward, X } from 'lucide-react';
import { defaultDesktopLyrics } from './defaults';
import type {
  DesktopLyricsAlign,
  DesktopLyricsCommand,
  DesktopLyricsCompactContext,
  DesktopLyricsCursorEvent,
  DesktopLyricsMode,
  DesktopLyricsPalette,
  DesktopLyricsPayload,
  DesktopLyricsSettings,
  SubtitleCue,
} from './types';

type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
type DragMode = 'move' | ResizeDirection;

interface HoveredCueInfo {
  index: number;
  rect: { left: number; top: number; right: number; bottom: number };
}

interface UnlockAnchor {
  x: number;
  y: number;
  side: 'left' | 'right';
  cueRect: { left: number; top: number; right: number; bottom: number };
}

const PALETTES: DesktopLyricsPalette[] = ['theme', 'sakura', 'amber', 'cyan', 'emerald', 'pure'];
const RESIZE_HANDLES: ResizeDirection[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
const HOVER_DELAY_MS = 80;
const HOVER_CHARGE_MS = 800;
const UNLOCK_HIDE_GRACE_MS = 900;
const SCROLL_RESUME_MS = 3500;
const SCROLL_ITEM_GAP = 10;

const EMPTY_PAYLOAD: DesktopLyricsPayload = {
  workId: null,
  workTitle: '',
  circle: '',
  trackPath: null,
  trackTitle: '',
  playing: false,
  positionMs: 0,
  durationMs: 0,
  playbackRate: 1,
  syncTimestamp: Date.now(),
  theme: 'dark-pink',
  subtitles: [],
  selectedSubtitlePath: null,
  content: null,
  loading: false,
  settings: defaultDesktopLyrics,
};

function splitBilingualLines(text: string): { primary: string; secondary: string[] } {
  const parts = String(text || '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  if (!parts.length) return { primary: '', secondary: [] };
  return { primary: parts[0], secondary: parts.slice(1) };
}

function findCuePosition(cues: SubtitleCue[], timed: boolean, effectiveMs: number) {
  if (!timed || !cues.length) return { activeIndex: -1, focusIndex: -1, prevIndex: -1, nextIndex: -1 };
  let active = -1;
  let latestStarted = -1;
  for (let i = cues.length - 1; i >= 0; i--) {
    const cue = cues[i];
    if (cue.startMs >= 0 && cue.startMs <= effectiveMs + 80) {
      if (latestStarted < 0) latestStarted = i;
      if (cue.endMs === null || effectiveMs <= cue.endMs + 150) {
        active = i;
        break;
      }
    }
  }
  const focusIndex = active >= 0 ? active : latestStarted >= 0 ? latestStarted : 0;
  const prevIndex = focusIndex > 0 ? focusIndex - 1 : -1;
  const nextIndex = active >= 0
    ? (active + 1 < cues.length ? active + 1 : -1)
    : latestStarted >= 0
      ? (latestStarted + 1 < cues.length ? latestStarted + 1 : -1)
      : (cues.length > 1 ? 1 : -1);
  return { activeIndex: active, focusIndex, prevIndex, nextIndex };
}

function pointInExpandedRect(
  x: number,
  y: number,
  rect: { left: number; top: number; right: number; bottom: number },
  pad: number,
) {
  return x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad;
}

function computeAnchorNearRect(
  cueRect: { left: number; top: number; right: number; bottom: number },
  viewportW: number,
  viewportH: number,
): UnlockAnchor {
  const size = 34;
  const gap = 12;
  const preferRight = cueRect.right + gap + size <= viewportW - 8;
  const canPlaceLeft = cueRect.left - gap - size >= 8;
  const side: 'left' | 'right' = preferRight || !canPlaceLeft ? 'right' : 'left';
  const rawX = side === 'right' ? cueRect.right + gap : cueRect.left - gap - size;
  const x = Math.max(8, Math.min(Math.max(8, viewportW - size - 8), Math.round(rawX)));
  const rawY = (cueRect.top + cueRect.bottom) / 2 - size / 2;
  const y = Math.max(8, Math.min(Math.max(8, viewportH - size - 8), Math.round(rawY)));
  return { x, y, side, cueRect };
}

function ModeGlyph({ mode }: { mode: DesktopLyricsMode }) {
  if (mode === 'compact') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M2.5 5.5H13.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
        <path d="M4.5 10.5H11.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity="0.6" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M5 3H11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" opacity="0.45" />
      <path d="M2.5 6.4H13.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
      <path d="M4 9.7H12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity="0.72" />
      <path d="M5.5 13H10.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" opacity="0.45" />
    </svg>
  );
}

function AlignGlyph({ align }: { align: DesktopLyricsAlign }) {
  if (align === 'stagger') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M2.5 5.5H10.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        <path d="M5.5 10.5H13.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" opacity="0.7" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.5 5.5H13.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <path d="M4.5 10.5H11.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" opacity="0.7" />
    </svg>
  );
}

function CompactContextGlyph({ context }: { context: DesktopLyricsCompactContext }) {
  if (context === 'prev') {
    // 上一句（细淡）+ 当前句（粗亮），用于防剧透模式
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M4.2 4.8H11.8" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" opacity="0.48" />
        <path d="M2.4 9.2H13.6" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
        <path d="M5.8 12.2H10.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" opacity="0.72" />
      </svg>
    );
  }
  // 当前句（粗亮）+ 下一句（细淡）
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.4 4.8H13.6" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
      <path d="M5.8 7.8H10.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" opacity="0.72" />
      <path d="M4.2 11.4H11.8" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" opacity="0.48" />
    </svg>
  );
}

function PaletteGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="5.6" stroke="currentColor" strokeWidth="1.5" opacity="0.88" />
      <circle cx="8" cy="8" r="2.6" fill="var(--dl-swatch, currentColor)" />
    </svg>
  );
}

function OffsetStepGlyph({ direction }: { direction: 'earlier' | 'later' }) {
  if (direction === 'earlier') {
    return (
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M9.5 4.2L5.7 8L9.5 11.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M12.5 5L9.5 8L12.5 11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" opacity="0.65" />
      </svg>
    );
  }
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M6.5 4.2L10.3 8L6.5 11.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3.5 5L6.5 8L3.5 11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" opacity="0.65" />
    </svg>
  );
}

function OffsetResetGlyph({ active }: { active: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="4.6" stroke="currentColor" strokeWidth="1.4" opacity={active ? 0.95 : 0.45} />
      <circle cx="8" cy="8" r="1.7" fill={active ? 'var(--dl-accent)' : 'currentColor'} opacity={active ? 1 : 0.6} />
    </svg>
  );
}

function CueStepGlyph({ direction }: { direction: 'prev' | 'next' }) {
  if (direction === 'prev') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M4.2 3.8H11.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.78" />
        <path d="M4.6 11.4L8 7.8L11.4 11.4" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M4.6 4.6L8 8.2L11.4 4.6" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4.2 12.2H11.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.78" />
    </svg>
  );
}

function WaveGlyph({ animated }: { animated: boolean }) {
  return (
    <span className={`dl-wave-glyph ${animated ? 'is-animated' : ''}`} aria-hidden="true">
      <i /><i /><i />
    </span>
  );
}

function CueTextLines({ text, isPrimary = true }: { text: string; isPrimary?: boolean }) {
  const { primary, secondary } = splitBilingualLines(text);
  return (
    <>
      <span className={isPrimary ? 'dl-line-primary' : 'dl-line-primary is-secondary-cue'}>{primary}</span>
      {secondary.map((line, idx) => (
        <span key={idx} className="dl-line-translation">{line}</span>
      ))}
    </>
  );
}

export default function DesktopLyrics() {
  const api = window.onkyou ?? null;
  const [payload, setPayload] = useState<DesktopLyricsPayload>(EMPTY_PAYLOAD);
  const [settings, setSettings] = useState<DesktopLyricsSettings>(defaultDesktopLyrics);
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  const [windowHovered, setWindowHovered] = useState(false);
  const [draggingMode, setDraggingMode] = useState<DragMode | null>(null);
  const [userScrollOffset, setUserScrollOffset] = useState(0);
  const [chargeProgress, setChargeProgress] = useState(0);
  const [chargingAnchor, setChargingAnchor] = useState<UnlockAnchor | null>(null);
  const [unlockAnchor, setUnlockAnchor] = useState<UnlockAnchor | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const rootRef = useRef<HTMLDivElement>(null);
  const scrollStageRef = useRef<HTMLDivElement>(null);
  const cueNodeRefs = useRef<(HTMLElement | null)[]>([]);
  const unlockButtonRef = useRef<HTMLButtonElement>(null);
  const [scrollTranslateY, setScrollTranslateY] = useState(0);
  const [scrollTransitionOn, setScrollTransitionOn] = useState(false);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const payloadRef = useRef(payload);
  payloadRef.current = payload;
  const passthroughRef = useRef(true);
  const scrollResumeTimerRef = useRef<number | undefined>(undefined);
  const wheelScaleTimerRef = useRef<number | undefined>(undefined);
  const pendingFontSizeRef = useRef<number | null>(null);

  const dragStateRef = useRef<{
    mode: DragMode;
    startScreenX: number;
    startScreenY: number;
  } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const pointerDownCueRef = useRef<{ x: number; y: number; index: number } | null>(null);

  // 锁定态 0.8s 悬停蓄力状态机
  const hoverStartAtRef = useRef<number | null>(null);
  const hoverTargetAnchorRef = useRef<UnlockAnchor | null>(null);
  const unlockVisibleRef = useRef<UnlockAnchor | null>(null);
  const unlockLastInsideAtRef = useRef<number>(0);
  const lastPointerRef = useRef<{ x: number; y: number; inside: boolean }>({ x: -1, y: -1, inside: false });

  const setPassthrough = useCallback((passthrough: boolean) => {
    if (!api?.setDesktopLyricsPassthrough) return;
    if (passthroughRef.current === passthrough) return;
    passthroughRef.current = passthrough;
    api.setDesktopLyricsPassthrough(passthrough);
  }, [api]);

  const clearHoverCharge = useCallback(() => {
    hoverStartAtRef.current = null;
    hoverTargetAnchorRef.current = null;
    setChargeProgress(0);
    setChargingAnchor(null);
  }, []);

  const hideUnlockButton = useCallback(() => {
    unlockVisibleRef.current = null;
    setUnlockAnchor(null);
    if (settingsRef.current.locked) setPassthrough(true);
  }, [setPassthrough]);

  // 同步当前应用主题到根节点
  useEffect(() => {
    document.documentElement.dataset.theme = payload.theme || 'dark-pink';
  }, [payload.theme]);

  // 初始拉取与主进程事件订阅
  useEffect(() => {
    if (!api) return;
    let alive = true;
    void api.getDesktopLyricsState?.().then(initial => {
      if (!alive || !initial) return;
      setPayload(initial);
      setSettings(initial.settings);
    }).catch(() => {});

    const offState = api.onDesktopLyricsState?.(next => {
      if (!alive) return;
      setPayload(next);
      if (next.settings) setSettings(next.settings);
    });
    const offSettings = api.onDesktopLyricsSettings?.(next => {
      if (!alive) return;
      setSettings(next);
      setPayload(prev => ({ ...prev, settings: next }));
    });
    return () => {
      alive = false;
      offState?.();
      offSettings?.();
    };
  }, [api]);

  // 监听窗口尺寸变化（供居中滚动和锚点避让使用）
  useEffect(() => {
    const updateSize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    const observer = new ResizeObserver(updateSize);
    if (rootRef.current) observer.observe(rootRef.current);
    window.addEventListener('resize', updateSize);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updateSize);
    };
  }, []);

  // 播放时 60fps 本地高精度插值推进时钟
  useEffect(() => {
    setNowMs(Date.now());
    if (!payload.playing) return;
    let raf = 0;
    const tick = () => {
      setNowMs(Date.now());
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [payload.playing, payload.positionMs, payload.syncTimestamp, payload.playbackRate]);

  const effectivePositionMs = useMemo(() => {
    const elapsed = payload.playing ? Math.max(0, nowMs - payload.syncTimestamp) * (payload.playbackRate || 1) : 0;
    const base = Math.max(0, payload.positionMs + elapsed);
    const bounded = payload.durationMs > 0 ? Math.min(payload.durationMs, base) : base;
    return bounded + settings.offsetMs;
  }, [payload.playing, payload.positionMs, payload.syncTimestamp, payload.playbackRate, payload.durationMs, nowMs, settings.offsetMs]);

  const cues = payload.content?.cues ?? [];
  const timed = Boolean(payload.content?.timed);
  const { activeIndex, focusIndex, prevIndex, nextIndex } = useMemo(
    () => findCuePosition(cues, timed, effectivePositionMs),
    [cues, timed, effectivePositionMs],
  );

  // 切换音轨或字幕时重置临时滚动偏移
  useEffect(() => {
    setUserScrollOffset(0);
    if (scrollResumeTimerRef.current !== undefined) {
      window.clearTimeout(scrollResumeTimerRef.current);
      scrollResumeTimerRef.current = undefined;
    }
  }, [payload.trackPath, payload.selectedSubtitlePath, payload.content?.path]);

  // 解锁切回或关闭时清理蓄力态
  useEffect(() => {
    if (!settings.locked) {
      clearHoverCharge();
      unlockVisibleRef.current = null;
      setUnlockAnchor(null);
      passthroughRef.current = false;
    } else {
      dragCleanupRef.current?.();
      setWindowHovered(false);
      setDraggingMode(null);
      dragStateRef.current = null;
      setUserScrollOffset(0);
      passthroughRef.current = true;
      api?.setDesktopLyricsPassthrough?.(true);
    }
  }, [settings.locked, clearHoverCharge, api]);

  // 滚动模式精确计算中心聚焦偏移量
  const scrollTargetIndex = useMemo(() => {
    if (!cues.length) return -1;
    const base = focusIndex >= 0 ? focusIndex : 0;
    return Math.max(0, Math.min(cues.length - 1, base + userScrollOffset));
  }, [cues.length, focusIndex, userScrollOffset]);

  const recomputeScrollPosition = useCallback((animate: boolean) => {
    const stage = scrollStageRef.current;
    if (!stage || scrollTargetIndex < 0) {
      setScrollTranslateY(0);
      return;
    }
    const targetNode = cueNodeRefs.current[scrollTargetIndex];
    if (!targetNode) return;
    const stageCenter = stage.clientHeight / 2;
    const itemCenter = targetNode.offsetTop + targetNode.offsetHeight / 2;
    setScrollTransitionOn(animate);
    setScrollTranslateY(Math.round(stageCenter - itemCenter));
  }, [scrollTargetIndex]);

  useEffect(() => {
    if (settings.mode !== 'scroll' || !cues.length) return;
    const raf = window.requestAnimationFrame(() => recomputeScrollPosition(true));
    return () => window.cancelAnimationFrame(raf);
  }, [settings.mode, settings.fontSize, settings.align, viewport.width, viewport.height, scrollTargetIndex, cues.length, recomputeScrollPosition]);

  const patchSettings = useCallback((patch: Partial<DesktopLyricsSettings>) => {
    const previous = settingsRef.current;
    setSettings(prev => ({ ...prev, ...patch }));
    void api?.updateDesktopLyricsSettings?.(patch)
      .then(updated => { if (updated) setSettings(updated); })
      .catch(() => setSettings(previous));
  }, [api]);

  const sendCommand = useCallback((command: DesktopLyricsCommand) => {
    api?.sendDesktopLyricsCommand?.(command);
  }, [api]);

  // 控制栏按钮交互动作
  const handleToggleLock = useCallback(() => {
    patchSettings({ locked: !settingsRef.current.locked });
  }, [patchSettings]);

  const handleClose = useCallback(() => {
    patchSettings({ enabled: false });
  }, [patchSettings]);

  const handleCycleMode = useCallback(() => {
    patchSettings({ mode: settingsRef.current.mode === 'scroll' ? 'compact' : 'scroll' });
  }, [patchSettings]);

  const handleToggleAlign = useCallback(() => {
    patchSettings({ align: settingsRef.current.align === 'center' ? 'stagger' : 'center' });
  }, [patchSettings]);

  const handleToggleCompactContext = useCallback(() => {
    const nextContext: DesktopLyricsCompactContext = settingsRef.current.compactContext === 'prev' ? 'next' : 'prev';
    patchSettings({
      compactContext: nextContext,
      ...(settingsRef.current.mode !== 'compact' ? { mode: 'compact' } : {}),
    });
  }, [patchSettings]);

  const handleCyclePalette = useCallback(() => {
    const idx = PALETTES.indexOf(settingsRef.current.palette);
    const next = PALETTES[(idx + 1) % PALETTES.length];
    patchSettings({ palette: next });
  }, [patchSettings]);

  const handleStepFontSize = useCallback((delta: number) => {
    const next = Math.max(16, Math.min(56, Math.round(settingsRef.current.fontSize + delta)));
    patchSettings({ fontSize: next });
  }, [patchSettings]);

  const handleStepOffset = useCallback((deltaMs: number) => {
    const next = Math.max(-30000, Math.min(30000, settingsRef.current.offsetMs + deltaMs));
    patchSettings({ offsetMs: next });
  }, [patchSettings]);

  const handleResetOffset = useCallback(() => {
    if (settingsRef.current.offsetMs !== 0) patchSettings({ offsetMs: 0 });
  }, [patchSettings]);

  const handleCycleSubtitle = useCallback(() => {
    const list = payloadRef.current.subtitles;
    if (list.length < 2) return;
    const currentIdx = list.findIndex(item => item.path === payloadRef.current.selectedSubtitlePath);
    const nextSub = list[(currentIdx + 1) % list.length];
    if (nextSub) sendCommand({ type: 'select-subtitle', path: nextSub.path });
  }, [sendCommand]);

  const seekToCueIndex = useCallback((targetIndex: number) => {
    if (!timed || !cues.length) return;
    const clampedIdx = Math.max(0, Math.min(cues.length - 1, targetIndex));
    const targetCue = cues[clampedIdx];
    if (!targetCue || targetCue.startMs < 0) return;
    if (scrollResumeTimerRef.current !== undefined) {
      window.clearTimeout(scrollResumeTimerRef.current);
      scrollResumeTimerRef.current = undefined;
    }
    setUserScrollOffset(0);
    const rawAudioMs = Math.max(0, targetCue.startMs - settingsRef.current.offsetMs);
    const durationMs = payloadRef.current.durationMs;
    const targetAudioMs = durationMs > 0 ? Math.min(durationMs, rawAudioMs) : rawAudioMs;
    sendCommand({ type: 'seek', seconds: targetAudioMs / 1000 });
  }, [cues, timed, sendCommand]);

  const handlePrevCue = useCallback(() => {
    const target = focusIndex > 0 ? focusIndex - 1 : 0;
    seekToCueIndex(target);
  }, [focusIndex, seekToCueIndex]);

  const handleNextCue = useCallback(() => {
    const target = focusIndex < 0 ? 0 : Math.min(cues.length - 1, focusIndex + 1);
    seekToCueIndex(target);
  }, [focusIndex, cues.length, seekToCueIndex]);

  // 滚轮事件：Ctrl/Alt+滚轮缩放字号；否则在滚动模式下浏览前后句
  const handleWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
    if (settingsRef.current.locked || event.deltaY === 0) return;
    if (event.ctrlKey || event.altKey) {
      event.preventDefault();
      const base = pendingFontSizeRef.current ?? settingsRef.current.fontSize;
      const next = Math.max(16, Math.min(56, base + (event.deltaY < 0 ? 2 : -2)));
      pendingFontSizeRef.current = next;
      setSettings(prev => ({ ...prev, fontSize: next }));
      if (wheelScaleTimerRef.current !== undefined) window.clearTimeout(wheelScaleTimerRef.current);
      wheelScaleTimerRef.current = window.setTimeout(() => {
        const finalSize = pendingFontSizeRef.current;
        pendingFontSizeRef.current = null;
        if (finalSize !== null) patchSettings({ fontSize: finalSize });
      }, 180);
      return;
    }
    if (settingsRef.current.mode === 'scroll' && cues.length > 1) {
      event.preventDefault();
      const step = event.deltaY > 0 ? 1 : -1;
      const base = focusIndex >= 0 ? focusIndex : 0;
      setUserScrollOffset(prev => {
        const candidate = prev + step;
        const clampedTarget = Math.max(0, Math.min(cues.length - 1, base + candidate));
        return clampedTarget - base;
      });
      if (scrollResumeTimerRef.current !== undefined) window.clearTimeout(scrollResumeTimerRef.current);
      scrollResumeTimerRef.current = window.setTimeout(() => {
        setUserScrollOffset(0);
      }, SCROLL_RESUME_MS);
    }
  }, [cues.length, focusIndex, patchSettings]);

  // 未锁定时：原生 DIP 窗口移动与八向拖拽缩放（同步绑定监听避免首帧丢失）
  const beginDrag = useCallback((mode: DragMode, event: ReactPointerEvent<HTMLElement>) => {
    if (settingsRef.current.locked || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    dragCleanupRef.current?.();
    dragStateRef.current = {
      mode,
      startScreenX: event.screenX,
      startScreenY: event.screenY,
    };
    setDraggingMode(mode);
    api?.startDesktopLyricsDrag?.(mode);

    const onPointerMove = (moveEvent: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag) return;
      api?.moveDesktopLyricsDrag?.({
        dx: moveEvent.screenX - drag.startScreenX,
        dy: moveEvent.screenY - drag.startScreenY,
      });
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', finishDrag, true);
      window.removeEventListener('pointercancel', finishDrag, true);
      window.removeEventListener('blur', finishDrag);
      dragCleanupRef.current = null;
    };
    const finishDrag = () => {
      cleanup();
      if (!dragStateRef.current) return;
      dragStateRef.current = null;
      setDraggingMode(null);
      void api?.endDesktopLyricsDrag?.().catch(() => {});
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', finishDrag, true);
    window.addEventListener('pointercancel', finishDrag, true);
    window.addEventListener('blur', finishDrag);
  }, [api]);

  // 锁定态：命中测试（检测文字包围盒与解锁按钮走廊）
  const hitTestTextAt = useCallback((x: number, y: number): HoveredCueInfo | null => {
    const nodes = rootRef.current?.querySelectorAll<HTMLElement>('.dl-text-hit');
    if (!nodes?.length) return null;
    for (let i = 0; i < nodes.length; i++) {
      const rect = nodes[i].getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (pointInExpandedRect(x, y, rect, 10)) {
        return {
          index: i,
          rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
        };
      }
    }
    return null;
  }, []);

  const isInsideUnlockInteractiveZone = useCallback((x: number, y: number, anchor: UnlockAnchor): boolean => {
    const btnSize = 34;
    const btnRect = { left: anchor.x, top: anchor.y, right: anchor.x + btnSize, bottom: anchor.y + btnSize };
    if (pointInExpandedRect(x, y, btnRect, 8)) return true;
    const bridgeLeft = Math.min(anchor.cueRect.right, btnRect.left);
    const bridgeRight = Math.max(anchor.cueRect.left, btnRect.right);
    const bridgeTop = Math.min(anchor.cueRect.top, btnRect.top);
    const bridgeBottom = Math.max(anchor.cueRect.bottom, btnRect.bottom);
    return x >= bridgeLeft - 8 && x <= bridgeRight + 8 && y >= bridgeTop - 8 && y <= bridgeBottom + 8;
  }, []);

  const isInsideUnlockButtonOnly = useCallback((x: number, y: number, anchor: UnlockAnchor): boolean => {
    const btnRect = { left: anchor.x, top: anchor.y, right: anchor.x + 34, bottom: anchor.y + 34 };
    return pointInExpandedRect(x, y, btnRect, 6);
  }, []);

  const processLockedPointer = useCallback((x: number, y: number, inside: boolean) => {
    if (!settingsRef.current.locked) return;
    lastPointerRef.current = { x, y, inside };
    const now = performance.now();

    if (!inside) {
      clearHoverCharge();
      if (unlockVisibleRef.current) {
        setPassthrough(true);
      }
      return;
    }

    const activeUnlock = unlockVisibleRef.current;
    if (activeUnlock) {
      const onButton = isInsideUnlockButtonOnly(x, y, activeUnlock);
      setPassthrough(!onButton);
      if (isInsideUnlockInteractiveZone(x, y, activeUnlock)) {
        unlockLastInsideAtRef.current = now;
        return;
      }
      // 光标移入另一句歌词，重新按新位置对齐或保留当前按钮直到超时
    }

    const hit = hitTestTextAt(x, y);
    if (hit) {
      const anchor = computeAnchorNearRect(hit.rect, window.innerWidth, window.innerHeight);
      if (activeUnlock) {
        // 如果解锁按钮已经浮现且光标落回同一文字或附近文字，持续续命
        unlockLastInsideAtRef.current = now;
        return;
      }
      hoverTargetAnchorRef.current = anchor;
      setChargingAnchor(anchor);
      if (hoverStartAtRef.current === null) {
        hoverStartAtRef.current = now;
      }
    } else if (!activeUnlock) {
      clearHoverCharge();
    }
  }, [clearHoverCharge, hitTestTextAt, isInsideUnlockButtonOnly, isInsideUnlockInteractiveZone, setPassthrough]);

  // 锁定态：监听渲染进程转发 mousemove + 主进程 OS 光标位置双重触发
  useEffect(() => {
    if (!settings.locked) return;

    const onMouseMove = (event: MouseEvent) => {
      processLockedPointer(event.clientX, event.clientY, true);
    };
    const onMouseLeave = () => {
      processLockedPointer(-1, -1, false);
    };
    window.addEventListener('mousemove', onMouseMove, true);
    window.addEventListener('pointermove', onMouseMove, true);
    document.addEventListener('mouseleave', onMouseLeave);
    const offCursor = api?.onDesktopLyricsCursor?.((cursor: DesktopLyricsCursorEvent) => {
      processLockedPointer(cursor.relX, cursor.relY, cursor.inside);
    });

    const interval = window.setInterval(() => {
      if (!settingsRef.current.locked) return;
      const now = performance.now();

      // 1) 更新 0.8s 环形蓄力进度
      if (hoverStartAtRef.current !== null && hoverTargetAnchorRef.current && !unlockVisibleRef.current) {
        const elapsed = now - hoverStartAtRef.current;
        if (elapsed >= HOVER_CHARGE_MS) {
          const revealed = hoverTargetAnchorRef.current;
          unlockVisibleRef.current = revealed;
          unlockLastInsideAtRef.current = now;
          hoverStartAtRef.current = null;
          hoverTargetAnchorRef.current = null;
          setChargeProgress(0);
          setChargingAnchor(null);
          setUnlockAnchor(revealed);
          const { x, y, inside } = lastPointerRef.current;
          setPassthrough(!(inside && isInsideUnlockButtonOnly(x, y, revealed)));
          return;
        }
        if (elapsed >= HOVER_DELAY_MS) {
          const ratio = Math.min(1, (elapsed - HOVER_DELAY_MS) / (HOVER_CHARGE_MS - HOVER_DELAY_MS));
          setChargeProgress(ratio);
        } else {
          setChargeProgress(0);
        }
      }

      // 2) 超时自动收起解锁按钮并恢复全穿透
      if (unlockVisibleRef.current) {
        const { x, y, inside } = lastPointerRef.current;
        const keeping = inside && (isInsideUnlockInteractiveZone(x, y, unlockVisibleRef.current) || Boolean(hitTestTextAt(x, y)));
        if (keeping) {
          unlockLastInsideAtRef.current = now;
        } else if (now - unlockLastInsideAtRef.current >= UNLOCK_HIDE_GRACE_MS) {
          hideUnlockButton();
        }
      }
    }, 32);

    return () => {
      window.removeEventListener('mousemove', onMouseMove, true);
      window.removeEventListener('pointermove', onMouseMove, true);
      document.removeEventListener('mouseleave', onMouseLeave);
      offCursor?.();
      window.clearInterval(interval);
    };
  }, [settings.locked, api, processLockedPointer, hitTestTextAt, isInsideUnlockButtonOnly, isInsideUnlockInteractiveZone, hideUnlockButton]);

  useEffect(() => () => {
    dragCleanupRef.current?.();
    if (scrollResumeTimerRef.current !== undefined) window.clearTimeout(scrollResumeTimerRef.current);
    if (wheelScaleTimerRef.current !== undefined) window.clearTimeout(wheelScaleTimerRef.current);
  }, []);

  const hasSubtitles = Boolean(payload.selectedSubtitlePath && cues.length > 0);
  const canStepCue = Boolean(payload.workId && hasSubtitles && timed && cues.length > 0);
  const compactToolbar = viewport.height < 132 || viewport.width < 620;
  const ringCircumference = 2 * Math.PI * 13;
  const ringDashOffset = ringCircumference * (1 - chargeProgress);

  const rootStyle = {
    '--dl-font-size': `${settings.fontSize}px`,
  } as CSSProperties;

  // 渲染无字幕兜底 / 空闲透明状态条
  const renderFallbackStatus = () => {
    const label = payload.trackTitle || (payload.loading ? '正在匹配台词…' : payload.workTitle || '音境 · OnKyou');
    return (
      <div className="dl-fallback-stage">
        <div className="dl-fallback-line dl-text-hit" style={{ fontSize: `${Math.min(34, Math.max(18, settings.fontSize * 0.86))}px` }}>
          <WaveGlyph animated={payload.playing} />
          <span className="dl-fallback-title">{label}</span>
        </div>
      </div>
    );
  };

  // 渲染精简双行模式（支持「当前句 + 下一句」或防剧透「上一句 + 当前句」，保留译文）
  const renderCompactLyrics = () => {
    const currentIdx = focusIndex >= 0 ? focusIndex : 0;
    const currentCue = cues[currentIdx];
    if (!currentCue) return renderFallbackStatus();

    const showPrev = settings.compactContext === 'prev';
    const currentLines = splitBilingualLines(currentCue.text);
    const isStagger = settings.align === 'stagger';

    if (showPrev) {
      const prevCue = prevIndex >= 0 && prevIndex < cues.length ? cues[prevIndex] : null;
      const prevLines = prevCue ? splitBilingualLines(prevCue.text) : null;
      return (
        <div className={`dl-compact-stage is-prev-mode ${isStagger ? 'is-stagger' : 'is-center'}`}>
          {prevCue && prevLines && (
            <div
              key={`prev-${prevIndex}-${prevCue.startMs}`}
              className="dl-compact-cue is-prev dl-text-hit"
            >
              <span className="dl-line-primary is-secondary-cue">{prevLines.primary}</span>
              {prevLines.secondary.map((line, i) => (
                <span key={i} className="dl-line-translation">{line}</span>
              ))}
            </div>
          )}
          <div
            key={`cur-${currentIdx}-${currentCue.startMs}`}
            className={`dl-compact-cue is-current ${activeIndex === currentIdx ? 'is-live' : ''} dl-text-hit`}
          >
            <span className="dl-line-primary">{currentLines.primary}</span>
            {currentLines.secondary.map((line, i) => (
              <span key={i} className="dl-line-translation">{line}</span>
            ))}
          </div>
        </div>
      );
    }

    const nextCue = nextIndex >= 0 && nextIndex < cues.length ? cues[nextIndex] : null;
    const nextLines = nextCue ? splitBilingualLines(nextCue.text) : null;

    return (
      <div className={`dl-compact-stage ${isStagger ? 'is-stagger' : 'is-center'}`}>
        <div
          key={`cur-${currentIdx}-${currentCue.startMs}`}
          className={`dl-compact-cue is-current ${activeIndex === currentIdx ? 'is-live' : ''} dl-text-hit`}
        >
          <span className="dl-line-primary">{currentLines.primary}</span>
          {currentLines.secondary.map((line, i) => (
            <span key={i} className="dl-line-translation">{line}</span>
          ))}
        </div>
        {nextCue && nextLines && (
          <div
            key={`next-${nextIndex}-${nextCue.startMs}`}
            className="dl-compact-cue is-next dl-text-hit"
          >
            <span className="dl-line-primary is-secondary-cue">{nextLines.primary}</span>
            {nextLines.secondary.map((line, i) => (
              <span key={i} className="dl-line-translation">{line}</span>
            ))}
          </div>
        )}
      </div>
    );
  };

  // 渲染中心聚焦滚动模式
  const renderScrollLyrics = () => {
    const targetIdx = scrollTargetIndex;
    const isStagger = settings.align === 'stagger';
    return (
      <div
        ref={scrollStageRef}
        className={`dl-scroll-stage ${isStagger ? 'is-left' : 'is-center'}`}
      >
        <div
          className={`dl-scroll-track ${scrollTransitionOn ? 'is-animated' : ''}`}
          style={{ transform: `translate3d(0, ${scrollTranslateY}px, 0)`, gap: `${SCROLL_ITEM_GAP}px` }}
        >
          {cues.map((cue, index) => {
            const dist = targetIdx >= 0 ? Math.abs(index - targetIdx) : index;
            const tier = dist === 0 ? 0 : dist === 1 ? 1 : dist === 2 ? 2 : 3;
            const isActive = index === activeIndex || (activeIndex < 0 && index === targetIdx);
            const clickable = timed && cue.startMs >= 0 && !settings.locked;
            return (
              <div
                key={`${cue.startMs}-${index}`}
                ref={el => { cueNodeRefs.current[index] = el; }}
                className={`dl-scroll-cue tier-${tier} ${isActive ? 'is-active' : ''} ${clickable ? 'is-clickable' : ''}`}
                onPointerDown={event => {
                  if (!clickable || event.button !== 0) return;
                  pointerDownCueRef.current = { x: event.screenX, y: event.screenY, index };
                }}
                onPointerUp={event => {
                  const down = pointerDownCueRef.current;
                  pointerDownCueRef.current = null;
                  if (!down || !clickable) return;
                  if (Math.hypot(event.screenX - down.x, event.screenY - down.y) < 5) {
                    event.stopPropagation();
                    seekToCueIndex(down.index);
                  }
                }}
              >
                <span className="dl-cue-hit-wrap dl-text-hit">
                  <CueTextLines text={cue.text} isPrimary={tier === 0} />
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div
      ref={rootRef}
      className={`dl-root ${settings.locked ? 'is-locked' : 'is-unlocked'} ${windowHovered ? 'is-hovered' : ''} ${draggingMode ? 'is-dragging' : ''} ${compactToolbar ? 'is-compact-bar' : ''}`}
      data-palette={settings.palette}
      style={rootStyle}
      onMouseEnter={() => { if (!settings.locked) setWindowHovered(true); }}
      onMouseMove={() => { if (!settings.locked && !windowHovered) setWindowHovered(true); }}
      onMouseLeave={() => { if (!settings.locked && !draggingMode) setWindowHovered(false); }}
      onWheel={handleWheel}
      onPointerDown={event => {
        if (settings.locked) return;
        const target = event.target as HTMLElement;
        if (target.closest('.dl-controls, .dl-resize-handle, .dl-unlock-btn')) return;
        beginDrag('move', event);
      }}
    >
      {/* 未锁定时显示极细微光边缘、四角尺寸锚点、八向缩放热区与纯图案控制栏 */}
      {!settings.locked && (
        <>
          <div className="dl-frame-guide" aria-hidden="true">
            <span className="dl-corner tl" />
            <span className="dl-corner tr" />
            <span className="dl-corner bl" />
            <span className="dl-corner br" />
          </div>

          {RESIZE_HANDLES.map(dir => (
            <div
              key={dir}
              className={`dl-resize-handle dl-resize-${dir}`}
              onPointerDown={event => beginDrag(dir, event)}
            />
          ))}

          <div
            className="dl-controls"
            role="toolbar"
            aria-label="桌面歌词控制栏"
            onPointerDown={event => event.stopPropagation()}
          >
            <button
              type="button"
              className="dl-icon-btn"
              aria-label="上一首"
              disabled={!payload.workId}
              onClick={() => sendCommand({ type: 'prev-track' })}
            >
              <SkipBack size={15} fill="currentColor" />
            </button>
            <button
              type="button"
              className="dl-icon-btn is-accent"
              aria-label={payload.playing ? '暂停' : '播放'}
              disabled={!payload.workId}
              onClick={() => sendCommand({ type: 'toggle-play' })}
            >
              {payload.playing ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
            </button>
            <button
              type="button"
              className="dl-icon-btn"
              aria-label="下一首"
              disabled={!payload.workId}
              onClick={() => sendCommand({ type: 'next-track' })}
            >
              <SkipForward size={15} fill="currentColor" />
            </button>

            <span className="dl-bar-sep" aria-hidden="true" />

            <button
              type="button"
              className="dl-icon-btn"
              aria-label="后退到上一句"
              disabled={!canStepCue || (focusIndex <= 0 && effectivePositionMs <= (cues[0]?.startMs ?? 0) + 120)}
              onClick={handlePrevCue}
            >
              <CueStepGlyph direction="prev" />
            </button>
            <button
              type="button"
              className="dl-icon-btn"
              aria-label="前进到下一句"
              disabled={!canStepCue || focusIndex >= cues.length - 1}
              onClick={handleNextCue}
            >
              <CueStepGlyph direction="next" />
            </button>

            <span className="dl-bar-sep" aria-hidden="true" />

            <button
              type="button"
              className={`dl-icon-btn ${settings.mode === 'compact' ? 'is-active' : ''}`}
              aria-label={settings.mode === 'scroll' ? '切换精简双行模式' : '切换中心滚动模式'}
              onClick={handleCycleMode}
            >
              <ModeGlyph mode={settings.mode} />
            </button>
            <button
              type="button"
              className={`dl-icon-btn ${settings.align === 'stagger' ? 'is-active' : ''}`}
              aria-label={settings.align === 'center' ? '切换交错对齐' : '切换居中对齐'}
              onClick={handleToggleAlign}
            >
              <AlignGlyph align={settings.align} />
            </button>
            <button
              type="button"
              className={`dl-icon-btn ${settings.compactContext === 'prev' ? 'is-active' : ''}`}
              aria-label={settings.compactContext === 'prev' ? '双行显示：上一句与当前句（点击切回当前句与下一句）' : '双行显示：当前句与下一句（点击切至上一句与当前句）'}
              title={settings.compactContext === 'prev' ? '切换为当前句 + 下一句' : '切换为上一句 + 当前句'}
              onClick={handleToggleCompactContext}
            >
              <CompactContextGlyph context={settings.compactContext} />
            </button>

            <span className="dl-bar-sep" aria-hidden="true" />

            <button
              type="button"
              className="dl-icon-btn"
              aria-label="减小字号"
              disabled={settings.fontSize <= 16}
              onClick={() => handleStepFontSize(-2)}
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              className="dl-icon-btn"
              aria-label="增大字号"
              disabled={settings.fontSize >= 56}
              onClick={() => handleStepFontSize(2)}
            >
              <Plus size={14} />
            </button>
            <button
              type="button"
              className="dl-icon-btn"
              aria-label="切换歌词配色"
              onClick={handleCyclePalette}
            >
              <PaletteGlyph />
            </button>

            <span className="dl-bar-sep" aria-hidden="true" />

            <button
              type="button"
              className="dl-icon-btn"
              aria-label="字幕提前 0.5 秒"
              onClick={() => handleStepOffset(500)}
            >
              <OffsetStepGlyph direction="earlier" />
            </button>
            <button
              type="button"
              className={`dl-icon-btn ${settings.offsetMs !== 0 ? 'is-active' : ''}`}
              aria-label="重置时间轴偏移"
              onClick={handleResetOffset}
            >
              <OffsetResetGlyph active={settings.offsetMs !== 0} />
            </button>
            <button
              type="button"
              className="dl-icon-btn"
              aria-label="字幕延后 0.5 秒"
              onClick={() => handleStepOffset(-500)}
            >
              <OffsetStepGlyph direction="later" />
            </button>

            {payload.subtitles.length > 1 && (
              <>
                <span className="dl-bar-sep" aria-hidden="true" />
                <button
                  type="button"
                  className="dl-icon-btn"
                  aria-label="切换字幕文件"
                  onClick={handleCycleSubtitle}
                >
                  <Captions size={15} />
                </button>
              </>
            )}

            <span className="dl-bar-sep" aria-hidden="true" />

            <button
              type="button"
              className="dl-icon-btn"
              aria-label="锁定桌面歌词"
              onClick={handleToggleLock}
            >
              <Lock size={14} />
            </button>
            <button
              type="button"
              className="dl-icon-btn is-close"
              aria-label="关闭桌面歌词"
              onClick={handleClose}
            >
              <X size={15} />
            </button>
          </div>
        </>
      )}

      {/* 歌词舞台主体 */}
      <div className="dl-stage">
        {!hasSubtitles
          ? renderFallbackStatus()
          : settings.mode === 'compact'
            ? renderCompactLyrics()
            : renderScrollLyrics()}
      </div>

      {/* 锁定态 0.8s 环形微光蓄力指示器（仍保持完全鼠标穿透） */}
      {settings.locked && chargingAnchor && chargeProgress > 0 && !unlockAnchor && (
        <div
          className="dl-charge-ring"
          style={{ left: `${chargingAnchor.x}px`, top: `${chargingAnchor.y}px` }}
          aria-hidden="true"
        >
          <svg width="34" height="34" viewBox="0 0 34 34">
            <circle className="dl-ring-track" cx="17" cy="17" r="13" />
            <circle
              className="dl-ring-fill"
              cx="17"
              cy="17"
              r="13"
              strokeDasharray={ringCircumference}
              strokeDashoffset={ringDashOffset}
            />
          </svg>
        </div>
      )}

      {/* 锁定态蓄力满 0.8s 绽放的纯图案解锁按钮 */}
      {settings.locked && unlockAnchor && (
        <button
          ref={unlockButtonRef}
          type="button"
          className="dl-unlock-btn"
          aria-label="解锁桌面歌词"
          style={{ left: `${unlockAnchor.x}px`, top: `${unlockAnchor.y}px` }}
          onMouseEnter={() => setPassthrough(false)}
          onMouseLeave={() => setPassthrough(true)}
          onClick={event => {
            event.stopPropagation();
            patchSettings({ locked: false });
          }}
        >
          <LockOpen size={16} />
        </button>
      )}
    </div>
  );
}
