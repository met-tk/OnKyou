import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Captions, Languages, LoaderCircle, LocateFixed, RotateCw, X } from 'lucide-react';
import type { CoveredRange, LanLiveSubtitleStatus, LiveSubtitleDisplayMode, MobileSubtitleOption, SubtitleContentResponse } from './api';

export type LiveSubtitlePhase =
  | 'idle'
  | 'checking'
  | 'buffering'
  | 'running'
  | 'complete'
  | 'paused'
  | 'disabled'
  | 'unsupported'
  | 'offline'
  | 'error';

export interface LiveSubtitleViewState {
  lanEligible: boolean;
  mobileEnabled: boolean;
  isLiveSelected: boolean;
  hostStatus: LanLiveSubtitleStatus | null;
  phase: LiveSubtitlePhase;
  progressPct: number;
  coveredRanges: CoveredRange[];
  durationMs: number;
  bufferedUntilMs: number;
  message: string;
  displayMode: LiveSubtitleDisplayMode;
  hasTranslations: boolean;
  hostTranslateActive: boolean;
  onCycleDisplayMode: () => void;
  onToggleMobileEnabled: () => void;
  onTriggerLive: () => void;
}

interface SubtitleViewProps {
  subtitles: MobileSubtitleOption[];
  selectedId: string | null;
  content: SubtitleContentResponse | null;
  loading: boolean;
  error: string;
  positionMs: number;
  trackKey?: string | null;
  liveState?: LiveSubtitleViewState | null;
  onSelectSubtitle: (id: string) => void;
  onRetry: () => void;
  onSeek: (ms: number) => void;
  onExit: () => void;
}

export default function SubtitleView({
  subtitles,
  selectedId,
  content,
  loading,
  error,
  positionMs,
  trackKey,
  liveState,
  onSelectSubtitle,
  onRetry,
  onSeek,
  onExit,
}: SubtitleViewProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const cueRefs = useRef<(HTMLButtonElement | HTMLDivElement | null)[]>([]);
  const programmaticUntilRef = useRef(0);
  const resumeTimerRef = useRef<number | undefined>(undefined);
  const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
  const userScrollingRef = useRef(false);
  const anchorRef = useRef<{ key: string; offsetTop: number } | null>(null);
  const lastAutoCueKeyRef = useRef<string | null>(null);
  const [userScrolling, setUserScrolling] = useState(false);
  userScrollingRef.current = userScrolling;

  const cues = content?.cues ?? [];
  const timed = Boolean(content?.timed);
  const isLiveSelected = Boolean(liveState?.lanEligible && liveState.isLiveSelected);
  const liveDisplayMode: LiveSubtitleDisplayMode = isLiveSelected ? (liveState?.displayMode ?? 'bilingual') : 'bilingual';

  const cueKeys = useMemo(() => {
    const seen = new Map<string, number>();
    return cues.map((cue, idx) => {
      const base = timed
        ? (cue.id ? `id:${cue.id}` : `t:${cue.startMs}:${cue.endMs ?? ''}:${cue.text.slice(0, 32)}`)
        : `p:${idx}:${cue.text.slice(0, 24)}`;
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      return count === 0 ? base : `${base}#${count}`;
    });
  }, [cues, timed]);

  cueRefs.current.length = cues.length;

  const { activeIndex, scrollTargetIndex } = useMemo(() => {
    if (!timed || !cues.length) return { activeIndex: -1, scrollTargetIndex: -1 };
    let active = -1;
    let latestStarted = -1;
    for (let i = cues.length - 1; i >= 0; i--) {
      const cue = cues[i];
      if (cue.startMs >= 0 && cue.startMs <= positionMs + 80) {
        if (latestStarted < 0) latestStarted = i;
        if (cue.endMs === null || positionMs <= cue.endMs + 150) {
          active = i;
          break;
        }
      }
    }
    return { activeIndex: active, scrollTargetIndex: active >= 0 ? active : latestStarted };
  }, [cues, timed, positionMs]);

  const clearResumeTimer = () => {
    if (resumeTimerRef.current !== undefined) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = undefined;
    }
  };

  useEffect(() => () => clearResumeTimer(), []);

  // Only reset scroll position when switching tracks or subtitle source; never on incremental live cues.
  const resetScopeKey = `${trackKey ?? ''}|${selectedId ?? ''}`;
  useEffect(() => {
    setUserScrolling(false);
    userScrollingRef.current = false;
    anchorRef.current = null;
    lastAutoCueKeyRef.current = null;
    clearResumeTimer();
    if (scrollRef.current) {
      programmaticUntilRef.current = Date.now() + 250;
      scrollRef.current.scrollTop = 0;
    }
  }, [resetScopeKey]);

  const captureScrollAnchor = () => {
    const container = scrollRef.current;
    if (!container || !cueKeys.length) {
      anchorRef.current = null;
      return;
    }
    const topEdge = container.scrollTop + 16;
    for (let i = 0; i < cueKeys.length; i++) {
      const el = cueRefs.current[i];
      if (!el) continue;
      if (el.offsetTop + el.offsetHeight >= topEdge) {
        anchorRef.current = { key: cueKeys[i], offsetTop: el.offsetTop };
        return;
      }
    }
    anchorRef.current = null;
  };

  // Preserve manual reading position when sparse cues or async translations update line heights above viewport.
  useLayoutEffect(() => {
    if (!userScrollingRef.current || !anchorRef.current) return;
    const container = scrollRef.current;
    if (!container) return;
    const idx = cueKeys.indexOf(anchorRef.current.key);
    if (idx < 0) return;
    const el = cueRefs.current[idx];
    if (!el) return;
    const delta = el.offsetTop - anchorRef.current.offsetTop;
    if (Math.abs(delta) > 1) {
      programmaticUntilRef.current = Date.now() + 140;
      container.scrollTop = Math.max(0, container.scrollTop + delta);
    }
    anchorRef.current = { key: anchorRef.current.key, offsetTop: el.offsetTop };
  }, [cueKeys, liveDisplayMode]);

  const scrollToCue = (index: number, smooth: boolean) => {
    const container = scrollRef.current;
    const element = cueRefs.current[index];
    if (!container || !element) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const targetTop = Math.max(0, element.offsetTop - container.clientHeight / 2 + element.clientHeight / 2);
    if (Math.abs(container.scrollTop - targetTop) <= 2) return;
    programmaticUntilRef.current = Date.now() + (smooth && !reduced ? 480 : 120);
    container.scrollTo({ top: targetTop, behavior: smooth && !reduced ? 'smooth' : 'auto' });
  };

  const targetCueKey = scrollTargetIndex >= 0 ? (cueKeys[scrollTargetIndex] ?? null) : null;

  useEffect(() => {
    if (userScrolling || scrollTargetIndex < 0) return;
    const sameCueMoved = targetCueKey !== null && targetCueKey === lastAutoCueKeyRef.current;
    lastAutoCueKeyRef.current = targetCueKey;
    scrollToCue(scrollTargetIndex, !sameCueMoved);
  }, [scrollTargetIndex, targetCueKey, userScrolling, resetScopeKey]);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const onScrollEnd = () => {
      if (programmaticUntilRef.current > Date.now()) {
        programmaticUntilRef.current = 0;
      }
    };
    container.addEventListener('scrollend', onScrollEnd);
    return () => container.removeEventListener('scrollend', onScrollEnd);
  }, []);

  const markUserScrolling = () => {
    setUserScrolling(true);
    userScrollingRef.current = true;
    captureScrollAnchor();
    clearResumeTimer();
    resumeTimerRef.current = window.setTimeout(() => {
      setUserScrolling(false);
      userScrollingRef.current = false;
      anchorRef.current = null;
    }, 4000);
  };

  const handleScroll = () => {
    if (Date.now() < programmaticUntilRef.current) return;
    markUserScrolling();
  };

  const handleReturnToCurrent = () => {
    clearResumeTimer();
    setUserScrolling(false);
    userScrollingRef.current = false;
    anchorRef.current = null;
    if (scrollTargetIndex >= 0) scrollToCue(scrollTargetIndex, true);
  };

  const matchedSubtitles = subtitles.filter(item => item.matched);
  const otherSubtitles = subtitles.filter(item => !item.matched);

  const livePhase = liveState?.phase ?? 'idle';
  const liveActive = livePhase === 'checking' || livePhase === 'buffering' || livePhase === 'running';
  const showDisplayModeToggle = Boolean(
    isLiveSelected && liveState && (liveState.hasTranslations || liveState.hostTranslateActive),
  );
  const displayModeLabel = liveDisplayMode === 'bilingual'
    ? '当前：双语对照，点击切换为仅译文'
    : liveDisplayMode === 'translated'
      ? '当前：仅显示译文，点击切换为仅原文'
      : '当前：仅显示原文，点击切换为双语对照';
  const liveToneClass = !liveState?.mobileEnabled
    ? ''
    : livePhase === 'error'
      ? 'is-error'
      : livePhase === 'disabled' || livePhase === 'unsupported' || livePhase === 'offline'
        ? 'is-warning'
        : 'is-active';
  const liveToggleLabel = !liveState?.mobileEnabled
    ? '开启电脑实时字幕'
    : livePhase === 'complete'
      ? '电脑实时字幕已完成，点击关闭'
      : liveActive
        ? `电脑实时字幕转录中 ${Math.round(liveState.progressPct)}%，点击关闭`
        : livePhase === 'paused'
          ? '电脑实时字幕已暂停，点击关闭'
          : liveState.message
            ? `${liveState.message}，点击关闭`
            : '关闭电脑实时字幕';

  const coverageDurationMs = liveState?.durationMs ?? 0;
  const coverageProgressPct = Math.max(0, Math.min(100, liveState?.progressPct ?? 0));
  const playheadPct = coverageDurationMs > 0
    ? Math.max(0, Math.min(100, (positionMs / coverageDurationMs) * 100))
    : 0;

  return (
    <section
      className="subtitle-panel"
      aria-label="滚动字幕"
      onPointerDown={event => {
        if ((event.target as HTMLElement).closest('button, select, option, a, input')) {
          pointerDownRef.current = null;
          return;
        }
        pointerDownRef.current = { x: event.clientX, y: event.clientY };
      }}
      onPointerCancel={() => { pointerDownRef.current = null; }}
      onPointerUp={event => {
        const down = pointerDownRef.current;
        pointerDownRef.current = null;
        if (!down) return;
        if ((event.target as HTMLElement).closest('button, select, option, a, input')) return;
        if (Math.hypot(event.clientX - down.x, event.clientY - down.y) < 8) onExit();
      }}
    >
      <header className="subtitle-header">
        <div className="subtitle-source">
          {isLiveSelected ? <AudioLines size={16} /> : <Captions size={16} />}
          {subtitles.length > 1 ? (
            <select
              className="subtitle-select"
              aria-label="切换字幕"
              value={selectedId ?? ''}
              onChange={event => {
                if (event.target.value) onSelectSubtitle(event.target.value);
              }}
            >
              {!selectedId && <option value="">选择字幕文件</option>}
              {matchedSubtitles.length > 0 && otherSubtitles.length > 0 ? (
                <>
                  <optgroup label="自动匹配">
                    {matchedSubtitles.map(item => (
                      <option key={item.id} value={item.id}>{item.label}</option>
                    ))}
                  </optgroup>
                  <optgroup label="作品内其他字幕">
                    {otherSubtitles.map(item => (
                      <option key={item.id} value={item.id}>{item.label}</option>
                    ))}
                  </optgroup>
                </>
              ) : (
                subtitles.map(item => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))
              )}
            </select>
          ) : (
            <span className="subtitle-filename">{subtitles[0]?.label || (isLiveSelected ? '电脑实时字幕' : '字幕')}</span>
          )}
        </div>
        <div className="subtitle-header-actions">
          {showDisplayModeToggle && liveState && (
            <button
              type="button"
              className={`subtitle-icon-btn subtitle-lang-btn is-mode-${liveDisplayMode}`}
              aria-label={displayModeLabel}
              title={displayModeLabel}
              onClick={liveState.onCycleDisplayMode}
            >
              <Languages size={15} />
              <span className="subtitle-lang-pip" aria-hidden="true" />
            </button>
          )}
          {liveState?.lanEligible && (
            <>
              <button
                type="button"
                className={`subtitle-icon-btn ${liveToneClass} ${liveActive ? 'is-pulsing' : ''}`}
                aria-label={liveToggleLabel}
                title={liveToggleLabel}
                aria-pressed={liveState.mobileEnabled}
                onClick={liveState.onToggleMobileEnabled}
              >
                <AudioLines size={15} />
                {liveState.mobileEnabled && <span className="live-asr-dot" aria-hidden="true" />}
              </button>
              {(isLiveSelected || (liveState.mobileEnabled && livePhase !== 'complete')) && (
                <button
                  type="button"
                  className="subtitle-icon-btn"
                  aria-label="重新触发电脑实时字幕"
                  title="重新触发电脑实时字幕"
                  onClick={liveState.onTriggerLive}
                >
                  <RotateCw size={14} className={livePhase === 'checking' ? 'spin' : ''} />
                </button>
              )}
            </>
          )}
          <button type="button" className="subtitle-exit" aria-label="退出字幕" title="退出字幕" onClick={onExit}>
            <X size={16} />
            <span>封面</span>
          </button>
        </div>
      </header>

      {isLiveSelected && liveState && (
        <div
          className={`subtitle-live-progress ${liveActive ? 'is-active' : ''}`}
          role="progressbar"
          aria-label="整轨实时字幕覆盖进度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(coverageProgressPct)}
        >
          {coverageDurationMs > 0 && liveState.coveredRanges.length > 0 ? (
            liveState.coveredRanges.map(([start, end], idx) => {
              const left = Math.max(0, Math.min(100, (start / coverageDurationMs) * 100));
              const right = Math.max(left, Math.min(100, (end / coverageDurationMs) * 100));
              const width = Math.max(0.6, right - left);
              return (
                <span
                  key={`${start}-${end}-${idx}`}
                  className="subtitle-live-range"
                  style={{ left: `${left}%`, width: `${width}%` }}
                />
              );
            })
          ) : coverageProgressPct > 0 ? (
            <span className="subtitle-live-range" style={{ left: '0%', width: `${coverageProgressPct}%` }} />
          ) : null}
          {coverageDurationMs > 0 && (
            <span className="subtitle-live-playhead" style={{ left: `${playheadPct}%` }} aria-hidden="true" />
          )}
        </div>
      )}

      <div
        ref={scrollRef}
        className="subtitle-scroll"
        onScroll={handleScroll}
        onWheel={markUserScrolling}
        onTouchStart={markUserScrolling}
      >
        {loading && !content && !isLiveSelected ? (
          <div className="subtitle-empty">
            <LoaderCircle className="spin" size={22} />
            <span>正在读取字幕…</span>
          </div>
        ) : error && !isLiveSelected ? (
          <div className="subtitle-empty">
            <p>{error}</p>
            <button type="button" className="subtitle-action" onClick={onRetry}>重试</button>
          </div>
        ) : isLiveSelected && !cues.length ? (
          <div className="subtitle-empty">
            {liveActive ? (
              <>
                <LoaderCircle className="spin" size={22} />
                <span>{livePhase === 'checking' ? '正在连接电脑实时字幕…' : '正在生成实时字幕…'}</span>
              </>
            ) : !liveState?.mobileEnabled ? (
              <button
                type="button"
                className="subtitle-live-cta"
                aria-label="开启电脑实时字幕"
                title="开启电脑实时字幕"
                onClick={liveState?.onTriggerLive}
              >
                <AudioLines size={22} />
              </button>
            ) : (
              <>
                <p>{liveState?.message || (livePhase === 'complete' ? '未检测到可识别的人声台词' : livePhase === 'paused' ? '播放后自动生成实时字幕' : '电脑实时字幕暂不可用')}</p>
                <button
                  type="button"
                  className="subtitle-live-cta"
                  aria-label="重新触发电脑实时字幕"
                  title="重新触发电脑实时字幕"
                  onClick={liveState?.onTriggerLive}
                >
                  <RotateCw size={20} />
                </button>
              </>
            )}
          </div>
        ) : !subtitles.length ? (
          <div className="subtitle-empty">
            <p>{liveState?.lanEligible && liveState.message ? liveState.message : '当前音轨暂无字幕'}</p>
            {liveState?.lanEligible ? (
              <button
                type="button"
                className="subtitle-live-cta"
                aria-label={liveState.mobileEnabled ? '重新触发电脑实时字幕' : '开启电脑实时字幕'}
                title={liveState.mobileEnabled ? '重新触发电脑实时字幕' : '开启电脑实时字幕'}
                onClick={liveState.onTriggerLive}
              >
                {liveState.mobileEnabled ? <RotateCw size={20} /> : <AudioLines size={22} />}
              </button>
            ) : (
              <button type="button" className="subtitle-action" onClick={onExit}>返回封面</button>
            )}
          </div>
        ) : !selectedId ? (
          <div className="subtitle-empty">
            <p>当前音轨暂无自动匹配的字幕</p>
            <div className="subtitle-pick-list">
              {subtitles.map(item => (
                <button
                  key={item.id}
                  type="button"
                  className="subtitle-pick-item"
                  onClick={() => onSelectSubtitle(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        ) : !cues.length ? (
          <div className="subtitle-empty">
            <p>字幕文件内容为空</p>
            <button type="button" className="subtitle-action" onClick={onExit}>返回封面</button>
          </div>
        ) : (
          <div className="subtitle-lines">
            {cues.map((cue, index) => {
              const isActive = index === activeIndex;
              const clickable = timed && cue.startMs >= 0;
              const itemKey = cueKeys[index];
              const translated = cue.translatedText?.trim() || '';
              const hasDistinctTranslation = Boolean(translated) && translated !== cue.text.trim();
              const primaryText = isLiveSelected && liveDisplayMode === 'translated' && translated
                ? translated
                : cue.text;
              const showTranslationLine = (!isLiveSelected || liveDisplayMode === 'bilingual') && hasDistinctTranslation;
              if (clickable) {
                return (
                  <button
                    key={itemKey}
                    ref={element => { cueRefs.current[index] = element; }}
                    type="button"
                    className={`subtitle-line clickable ${isActive ? 'active' : ''}`}
                    data-channel={cue.channel || undefined}
                    aria-current={isActive ? 'true' : undefined}
                    onClick={event => {
                      event.stopPropagation();
                      clearResumeTimer();
                      setUserScrolling(false);
                      userScrollingRef.current = false;
                      anchorRef.current = null;
                      onSeek(cue.startMs);
                    }}
                  >
                    <span className="subtitle-line-primary">{primaryText}</span>
                    {showTranslationLine && (
                      <span className="subtitle-line-translation">{translated}</span>
                    )}
                  </button>
                );
              }
              return (
                <div
                  key={itemKey}
                  ref={element => { cueRefs.current[index] = element; }}
                  className="subtitle-line"
                >
                  <span className="subtitle-line-primary">{primaryText}</span>
                  {showTranslationLine && (
                    <span className="subtitle-line-translation">{translated}</span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {userScrolling && scrollTargetIndex >= 0 && (
        <button type="button" className="subtitle-locate" onClick={handleReturnToCurrent}>
          <LocateFixed size={14} />
          <span>回到当前</span>
        </button>
      )}
    </section>
  );
}
