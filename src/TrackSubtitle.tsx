import { useEffect, useMemo, useRef, useState } from 'react';
import { Captions, LocateFixed, RefreshCw } from 'lucide-react';
import type { SubtitleContent, TrackSubtitleOption } from './types';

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
}

function formatCueTime(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const totalSeconds = Math.floor(ms / 1000);
  return `${String(Math.floor(totalSeconds / 60)).padStart(2, '0')}:${String(totalSeconds % 60).padStart(2, '0')}`;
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
}: TrackSubtitleProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const cueRefs = useRef<(HTMLButtonElement | HTMLDivElement | null)[]>([]);
  const programmaticUntilRef = useRef(0);
  const resumeTimerRef = useRef<number | undefined>(undefined);
  const panelRef = useRef<HTMLElement>(null);
  useEffect(() => { panelRef.current?.scrollIntoView({ block: 'nearest' }); }, []);
  const [userScrolling, setUserScrolling] = useState(false);

  const cues = content?.cues ?? [];
  const timed = Boolean(content?.timed);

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

  useEffect(() => {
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

  useEffect(() => {
    if (userScrolling || scrollTargetIndex < 0) return;
    scrollToCue(scrollTargetIndex, true);
  }, [scrollTargetIndex, userScrolling, cues.length]);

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
    if (scrollTargetIndex >= 0) scrollToCue(scrollTargetIndex, true);
  };

  const matchedSubtitles = subtitles.filter(item => item.matched);
  const otherSubtitles = subtitles.filter(item => !item.matched);

  return (
    <section ref={panelRef} className="track-subtitle-panel" aria-label="滚动字幕">
      <header className="track-subtitle-header">
        <div className="track-subtitle-source">
          <Captions size={16} />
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
      </header>

      <div
        ref={scrollRef}
        className="track-subtitle-scroll"
        onScroll={handleScroll}
        onWheel={markUserScrolling}
      >
        {loading && !content ? (
          <div className="track-subtitle-empty">
            <RefreshCw size={20} className="spinning" />
            <span>正在读取字幕…</span>
          </div>
        ) : error ? (
          <div className="track-subtitle-empty">
            <p>{error}</p>
            <button type="button" className="button" onClick={onRetry}>重试</button>
          </div>
        ) : !subtitles.length ? (
          <div className="track-subtitle-empty">
            <p>当前音轨暂无字幕</p>
          </div>
        ) : !selectedPath ? (
          <div className="track-subtitle-empty">
            <p>当前音轨暂无自动匹配的字幕</p>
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
              if (clickable) {
                return (
                  <button
                    key={`${cue.startMs}-${index}`}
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
                    <span className="track-subtitle-text">{cue.text}</span>
                  </button>
                );
              }
              return (
                <div
                  key={`plain-${index}`}
                  ref={element => { cueRefs.current[index] = element; }}
                  className="track-subtitle-line"
                >
                  <span className="track-subtitle-text">{cue.text}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {userScrolling && scrollTargetIndex >= 0 && (
        <button type="button" className="track-subtitle-locate" onClick={handleReturnToCurrent}>
          <LocateFixed size={14} />
          <span>回到当前</span>
        </button>
      )}
    </section>
  );
}

function elHeight(element: HTMLElement) {
  return element.clientHeight;
}
