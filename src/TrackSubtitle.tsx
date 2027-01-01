import { useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Captions, Download, FileDown, Languages, LoaderCircle, LocateFixed, RefreshCw, Settings2 } from 'lucide-react';
import { LIVE_ASR_SUBTITLE_PATH } from './defaults';
import type { LiveAsrChannelMode, LiveAsrRange, LiveSubtitleDisplayMode, SubtitleContent, TrackSubtitleOption } from './types';

export interface TrackSubtitleLiveAsrProps {
  supported: boolean;
  enabled: boolean;
  runtimeReady: boolean;
  modelReady: boolean;
  status: string;
  progressPct: number;
  durationMs: number;
  bufferedUntilMs: number;
  coveredRanges: LiveAsrRange[];
  channelMode: LiveAsrChannelMode;
  displayMode?: LiveSubtitleDisplayMode;
  translateEnabled?: boolean;
  exporting?: boolean;
  error?: string;
  onCycleChannelMode?: () => void;
  onCycleDisplayMode?: () => void;
  onExportSrt?: () => void;
  onEnableLiveAsr?: () => void;
  onOpenLiveAsrSettings?: () => void;
  onSelectLiveAsr?: () => void;
}

interface TrackSubtitleProps {
  subtitles: TrackSubtitleOption[];
  selectedPath: string | null;
  content: SubtitleContent | null;
  loading: boolean;
  error: string;
  positionMs: number;
  onSelectSubtitle: (path: string) => void;
  onRetry: () => void;
  onSeek: (seconds: number) => void;
  liveAsr?: TrackSubtitleLiveAsrProps;
}

const CHANNEL_MODE_LABELS: Record<LiveAsrChannelMode, string> = {
  'dual-merge': '双声道分别识别',
  mono: '混合单声道',
  left: '仅左声道',
  right: '仅右声道',
};

const DISPLAY_MODE_LABELS: Record<LiveSubtitleDisplayMode, string> = {
  bilingual: '双语对照',
  translated: '仅译文',
  original: '仅原文',
};

const NEXT_DISPLAY_MODE_LABELS: Record<LiveSubtitleDisplayMode, string> = {
  bilingual: '仅译文',
  translated: '仅原文',
  original: '双语对照',
};

function ChannelModeGlyph({ mode }: { mode: LiveAsrChannelMode }) {
  if (mode === 'dual-merge') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M2.5 5.8V10.2M5 4V12" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
        <path d="M8 2.8V13.2" stroke="currentColor" strokeWidth="1.1" strokeDasharray="1.6 1.8" strokeLinecap="round" opacity="0.55" />
        <path d="M11 4V12M13.5 5.8V10.2" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
      </svg>
    );
  }
  if (mode === 'mono') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M3 8H4.8M6.5 5.2V10.8M8 3.2V12.8M9.5 5.2V10.8M11.2 8H13" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
      </svg>
    );
  }
  if (mode === 'left') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M2.8 5.6V10.4M5.4 3.6V12.4M8 5.8V10.2" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        <path d="M11.2 6.8V9.2M13.2 7.4V8.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.32" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.8 7.4V8.6M4.8 6.8V9.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.32" />
      <path d="M8 5.8V10.2M10.6 3.6V12.4M13.2 5.6V10.4" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

function formatCueTime(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const totalSeconds = Math.floor(ms / 1000);
  return `${String(Math.floor(totalSeconds / 60)).padStart(2, '0')}:${String(totalSeconds % 60).padStart(2, '0')}`;
}

function formatChannelBadge(channel?: string): 'L' | 'R' | null {
  if (!channel) return null;
  const normalized = channel.trim().toLowerCase();
  if (normalized === 'left' || normalized === 'l') return 'L';
  if (normalized === 'right' || normalized === 'r') return 'R';
  return null;
}

export default function TrackSubtitle({
  subtitles,
  selectedPath,
  content,
  loading,
  error,
  positionMs,
  onSelectSubtitle,
  onRetry,
  onSeek,
  liveAsr,
}: TrackSubtitleProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const cueRefs = useRef<(HTMLButtonElement | HTMLDivElement | null)[]>([]);
  const programmaticUntilRef = useRef(0);
  const resumeTimerRef = useRef<number | undefined>(undefined);
  const lastPathRef = useRef<string | null>(null);
  const lastScrolledKeyRef = useRef<string>('');
  const prevUserScrollingRef = useRef(false);
  const panelRef = useRef<HTMLElement>(null);
  useEffect(() => { panelRef.current?.scrollIntoView({ block: 'nearest' }); }, []);
  const [userScrolling, setUserScrolling] = useState(false);

  const cues = content?.cues ?? [];
  const timed = Boolean(content?.timed);
  const isLiveAsrSelected = selectedPath === LIVE_ASR_SUBTITLE_PATH;
  const displayMode: LiveSubtitleDisplayMode = isLiveAsrSelected ? (liveAsr?.displayMode ?? 'bilingual') : 'bilingual';
  const hasAnyTranslation = useMemo(() => cues.some(cue => Boolean(cue.translatedText && cue.translatedText.trim())), [cues]);
  const liveStatus = liveAsr?.status || 'idle';
  const isLiveActive = Boolean(
    isLiveAsrSelected && liveAsr?.enabled && liveAsr.runtimeReady && liveAsr.modelReady
    && ['starting', 'transcribing', 'running', 'buffering', 'loading'].includes(liveStatus),
  );
  const effectiveError = isLiveAsrSelected ? (liveAsr?.error || error) : error;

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

  const activeCueKey = useMemo(() => {
    if (scrollTargetIndex < 0) return '';
    const cue = cues[scrollTargetIndex];
    if (!cue) return '';
    return `${selectedPath || ''}|${cue.id ?? `${cue.startMs}:${cue.endMs ?? ''}`}`;
  }, [cues, scrollTargetIndex, selectedPath]);

  const clearResumeTimer = () => {
    if (resumeTimerRef.current !== undefined) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = undefined;
    }
  };

  useEffect(() => () => clearResumeTimer(), []);

  useEffect(() => {
    const effectivePath = selectedPath || content?.path || null;
    if (effectivePath === lastPathRef.current) return;
    lastPathRef.current = effectivePath;
    lastScrolledKeyRef.current = '';
    setUserScrolling(false);
    clearResumeTimer();
    if (scrollRef.current) {
      programmaticUntilRef.current = Date.now() + 250;
      scrollRef.current.scrollTop = 0;
    }
  }, [selectedPath, content?.path]);

  const scrollToCue = (index: number, smooth: boolean) => {
    const container = scrollRef.current;
    const element = cueRefs.current[index];
    if (!container || !element) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const targetTop = Math.max(0, element.offsetTop - container.clientHeight / 2 + elHeight(element) / 2);
    if (Math.abs(container.scrollTop - targetTop) <= 2) return;
    programmaticUntilRef.current = Date.now() + (smooth && !reduced ? 480 : 120);
    container.scrollTo({ top: targetTop, behavior: smooth && !reduced ? 'smooth' : 'auto' });
  };

  // 仅在目标句实际变化或用户结束手动翻看后才自动滚动，避免增量台词到达时打断浏览
  useEffect(() => {
    const resumed = prevUserScrollingRef.current && !userScrolling;
    prevUserScrollingRef.current = userScrolling;
    if (userScrolling || scrollTargetIndex < 0) return;
    if (!resumed && activeCueKey === lastScrolledKeyRef.current) return;
    lastScrolledKeyRef.current = activeCueKey;
    scrollToCue(scrollTargetIndex, true);
  }, [scrollTargetIndex, activeCueKey, userScrolling]);

  const markUserScrolling = () => {
    setUserScrolling(true);
    clearResumeTimer();
    resumeTimerRef.current = window.setTimeout(() => {
      setUserScrolling(false);
    }, 4000);
  };

  const handleScroll = () => {
    if (Date.now() < programmaticUntilRef.current) return;
    markUserScrolling();
  };

  const handleReturnToCurrent = () => {
    clearResumeTimer();
    setUserScrolling(false);
    if (scrollTargetIndex >= 0) {
      lastScrolledKeyRef.current = activeCueKey;
      scrollToCue(scrollTargetIndex, true);
    }
  };

  const matchedSubtitles = subtitles.filter(item => item.matched);
  const otherSubtitles = subtitles.filter(item => !item.matched);

  const coverageSegments = useMemo(() => {
    if (!liveAsr || !isLiveAsrSelected) return [];
    const total = liveAsr.durationMs;
    if (!Number.isFinite(total) || total <= 0 || !liveAsr.coveredRanges.length) return [];
    return liveAsr.coveredRanges
      .map(([start, end]) => {
        const s = Math.max(0, Math.min(total, start));
        const e = Math.max(s, Math.min(total, end));
        const left = (s / total) * 100;
        const width = ((e - s) / total) * 100;
        return { left, width };
      })
      .filter(seg => seg.width > 0.05);
  }, [liveAsr, isLiveAsrSelected]);

  const clampedProgress = Math.max(0, Math.min(100, Number.isFinite(liveAsr?.progressPct) ? (liveAsr?.progressPct ?? 0) : 0));
  const playheadPct = liveAsr && liveAsr.durationMs > 0
    ? Math.max(0, Math.min(100, (positionMs / liveAsr.durationMs) * 100))
    : null;

  const renderLiveEmptyActions = () => {
    if (!liveAsr?.supported) return null;
    if (!liveAsr.runtimeReady || !liveAsr.modelReady) {
      return (
        <div className="track-subtitle-trigger-row">
          <button
            type="button"
            className="track-subtitle-trigger-btn is-setup"
            aria-label="前往偏好设置下载运行时与模型"
            title="前往偏好设置下载实时字幕运行时与模型"
            onClick={() => liveAsr.onOpenLiveAsrSettings?.()}
          >
            <Download size={18} aria-hidden="true" />
          </button>
        </div>
      );
    }
    if (!liveAsr.enabled) {
      return (
        <div className="track-subtitle-trigger-row">
          <button
            type="button"
            className="track-subtitle-trigger-btn"
            aria-label="开启本地实时字幕"
            title="开启本地实时字幕"
            onClick={() => liveAsr.onEnableLiveAsr?.()}
          >
            <AudioLines size={18} aria-hidden="true" />
          </button>
        </div>
      );
    }
    if (!isLiveAsrSelected) {
      return (
        <div className="track-subtitle-trigger-row">
          <button
            type="button"
            className="track-subtitle-trigger-btn"
            aria-label="使用本地实时字幕"
            title="切换到本地实时字幕"
            onClick={() => liveAsr.onSelectLiveAsr?.()}
          >
            <AudioLines size={18} aria-hidden="true" />
          </button>
        </div>
      );
    }
    return null;
  };

  return (
    <section ref={panelRef} className="track-subtitle-panel" aria-label="滚动字幕">
      <header className="track-subtitle-header">
        <div className="track-subtitle-source">
          {isLiveAsrSelected ? (
            <AudioLines size={16} className={isLiveActive ? 'live-asr-icon-pulse' : ''} aria-hidden="true" />
          ) : (
            <Captions size={16} aria-hidden="true" />
          )}
          {subtitles.length > 1 ? (
            <select
              className="track-subtitle-select"
              aria-label="切换字幕"
              value={selectedPath ?? ''}
              onChange={event => {
                if (event.target.value) onSelectSubtitle(event.target.value);
              }}
            >
              {!selectedPath && <option value="">选择字幕文件</option>}
              {matchedSubtitles.length > 0 && otherSubtitles.length > 0 ? (
                <>
                  <optgroup label="自动匹配">
                    {matchedSubtitles.map(item => (
                      <option key={item.path} value={item.path}>{item.label}</option>
                    ))}
                  </optgroup>
                  <optgroup label="作品内其他字幕">
                    {otherSubtitles.map(item => (
                      <option key={item.path} value={item.path}>{item.label}</option>
                    ))}
                  </optgroup>
                </>
              ) : (
                subtitles.map(item => (
                  <option key={item.path} value={item.path}>{item.label}</option>
                ))
              )}
            </select>
          ) : (
            <span className="track-subtitle-name">{subtitles[0]?.label || '字幕'}</span>
          )}
        </div>

        {isLiveAsrSelected && liveAsr?.supported && (
          <div className="track-subtitle-actions">
            {liveAsr.onCycleDisplayMode && (
              <button
                type="button"
                className={`icon-button track-subtitle-lang-btn is-${displayMode} ${liveAsr.translateEnabled || hasAnyTranslation ? 'is-translated-ready' : ''}`}
                aria-label={`字幕显示模式：${DISPLAY_MODE_LABELS[displayMode]}（点击切换为${NEXT_DISPLAY_MODE_LABELS[displayMode]}）`}
                title={`显示模式：${DISPLAY_MODE_LABELS[displayMode]}（点击切换为${NEXT_DISPLAY_MODE_LABELS[displayMode]}）`}
                onClick={liveAsr.onCycleDisplayMode}
              >
                <Languages size={15} aria-hidden="true" />
                <span className={`track-subtitle-mode-mark is-${displayMode}`} aria-hidden="true">
                  <i />
                  <i />
                </span>
              </button>
            )}
            {liveAsr.onCycleChannelMode && (
              <button
                type="button"
                className="icon-button"
                aria-label={`声道策略：${CHANNEL_MODE_LABELS[liveAsr.channelMode]}（点击切换）`}
                title={`声道策略：${CHANNEL_MODE_LABELS[liveAsr.channelMode]}（点击切换）`}
                onClick={liveAsr.onCycleChannelMode}
              >
                <ChannelModeGlyph mode={liveAsr.channelMode} />
              </button>
            )}
            {liveAsr.onExportSrt && (
              <button
                type="button"
                className="icon-button"
                aria-label="导出实时字幕为 .srt"
                title={cues.length ? '导出实时字幕为 .srt' : '暂无可导出的台词'}
                disabled={!cues.length || Boolean(liveAsr.exporting)}
                onClick={liveAsr.onExportSrt}
              >
                {liveAsr.exporting ? (
                  <LoaderCircle size={15} className="spinning" aria-hidden="true" />
                ) : (
                  <FileDown size={15} aria-hidden="true" />
                )}
              </button>
            )}
            {liveAsr.onOpenLiveAsrSettings && (
              <button
                type="button"
                className="icon-button"
                aria-label="本地实时字幕设置"
                title="本地实时字幕设置"
                onClick={liveAsr.onOpenLiveAsrSettings}
              >
                <Settings2 size={15} aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        {isLiveAsrSelected && liveAsr?.supported && (
          <div
            className={`track-subtitle-coverage ${isLiveActive ? 'is-active' : ''}`}
            role="progressbar"
            aria-label="预转录覆盖进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(clampedProgress)}
            title={`预转录覆盖 ${Math.round(clampedProgress)}%`}
          >
            {coverageSegments.length > 0 ? (
              coverageSegments.map((seg, idx) => (
                <span
                  key={idx}
                  className="track-subtitle-coverage-seg"
                  style={{ left: `${seg.left}%`, width: `${seg.width}%` }}
                />
              ))
            ) : clampedProgress > 0 ? (
              <span
                className="track-subtitle-coverage-seg"
                style={{ left: '0%', width: `${clampedProgress}%` }}
              />
            ) : null}
            {playheadPct !== null && (
              <span
                className="track-subtitle-coverage-head"
                style={{ left: `${playheadPct}%` }}
              />
            )}
          </div>
        )}
      </header>

      <div
        ref={scrollRef}
        className="track-subtitle-scroll"
        onScroll={handleScroll}
        onWheel={markUserScrolling}
      >
        {loading && !content && !isLiveAsrSelected ? (
          <div className="track-subtitle-empty">
            <RefreshCw size={20} className="spinning" aria-hidden="true" />
            <span>正在读取字幕…</span>
          </div>
        ) : effectiveError && !cues.length ? (
          <div className="track-subtitle-empty">
            <p className="error-text">{effectiveError}</p>
            <div className="track-subtitle-trigger-row">
              <button
                type="button"
                className="track-subtitle-trigger-btn"
                aria-label="重试"
                title="重试"
                onClick={onRetry}
              >
                <RefreshCw size={16} aria-hidden="true" />
              </button>
              {isLiveAsrSelected && liveAsr?.onOpenLiveAsrSettings && (
                <button
                  type="button"
                  className="track-subtitle-trigger-btn"
                  aria-label="打开实时字幕设置"
                  title="打开实时字幕设置"
                  onClick={liveAsr.onOpenLiveAsrSettings}
                >
                  <Settings2 size={16} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        ) : isLiveAsrSelected && !cues.length ? (
          <div className="track-subtitle-empty">
            {!liveAsr?.runtimeReady || !liveAsr?.modelReady ? (
              <>
                {renderLiveEmptyActions()}
                <p>尚未部署本地实时字幕运行时或模型</p>
              </>
            ) : !liveAsr.enabled ? (
              <>
                {renderLiveEmptyActions()}
                <p>本地实时字幕已暂停</p>
              </>
            ) : liveStatus === 'complete' ? (
              <p>当前音轨未检测到人声台词</p>
            ) : (
              <>
                <LoaderCircle size={20} className="spinning" aria-hidden="true" />
                <span>正在本地识别台词…</span>
              </>
            )}
          </div>
        ) : !subtitles.length ? (
          <div className="track-subtitle-empty">
            {renderLiveEmptyActions()}
            <p>当前音轨暂无字幕</p>
          </div>
        ) : !selectedPath ? (
          <div className="track-subtitle-empty">
            <p>当前音轨暂无自动匹配的字幕</p>
            {renderLiveEmptyActions()}
            <div className="track-subtitle-picks">
              {subtitles.map(item => (
                <button
                  key={item.path}
                  type="button"
                  className="track-subtitle-pick"
                  onClick={() => onSelectSubtitle(item.path)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        ) : !cues.length ? (
          <div className="track-subtitle-empty">
            <p>字幕文件内容为空</p>
          </div>
        ) : (
          <div className="track-subtitle-lines">
            {cues.map((cue, index) => {
              const isActive = index === activeIndex;
              const clickable = timed && cue.startMs >= 0;
              const cueKey = cue.id || `${cue.startMs}-${cue.endMs ?? 'x'}-${index}`;
              const channelBadge = isLiveAsrSelected ? formatChannelBadge(cue.channel) : null;
              const origText = (cue.text || '').trim();
              const transText = (cue.translatedText || '').trim();
              const renderCueBody = () => {
                if (!isLiveAsrSelected) {
                  return (
                    <span className="track-subtitle-text">
                      <span className="track-subtitle-primary">{cue.text}</span>
                      {transText && <span className="track-subtitle-secondary">{transText}</span>}
                    </span>
                  );
                }
                if (displayMode === 'original' || !transText) {
                  return (
                    <span className="track-subtitle-text">
                      <span className={`track-subtitle-primary ${displayMode === 'translated' && !transText ? 'is-fallback' : ''}`}>
                        {origText}
                      </span>
                    </span>
                  );
                }
                if (displayMode === 'translated') {
                  return (
                    <span className="track-subtitle-text">
                      <span className="track-subtitle-primary">{transText}</span>
                    </span>
                  );
                }
                return (
                  <span className="track-subtitle-text is-bilingual">
                    <span className="track-subtitle-primary">{transText}</span>
                    {origText && origText !== transText && (
                      <span className="track-subtitle-secondary">{origText}</span>
                    )}
                  </span>
                );
              };
              if (clickable) {
                return (
                  <button
                    key={cueKey}
                    ref={element => { cueRefs.current[index] = element; }}
                    type="button"
                    className={`track-subtitle-line clickable ${isActive ? 'active' : ''}`}
                    aria-current={isActive ? 'true' : undefined}
                    onClick={event => {
                      event.stopPropagation();
                      clearResumeTimer();
                      setUserScrolling(false);
                      onSeek(cue.startMs / 1000);
                    }}
                  >
                    <span className="track-subtitle-time">{formatCueTime(cue.startMs)}</span>
                    {channelBadge && <span className="track-subtitle-channel" aria-hidden="true">{channelBadge}</span>}
                    {renderCueBody()}
                  </button>
                );
              }
              return (
                <div
                  key={`plain-${cueKey}`}
                  ref={element => { cueRefs.current[index] = element; }}
                  className="track-subtitle-line"
                >
                  {renderCueBody()}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {userScrolling && scrollTargetIndex >= 0 && (
        <button
          type="button"
          className="track-subtitle-locate"
          aria-label="回到当前句"
          title="回到当前句"
          onClick={handleReturnToCurrent}
        >
          <LocateFixed size={15} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}

function elHeight(element: HTMLElement) {
  return element.clientHeight;
}
