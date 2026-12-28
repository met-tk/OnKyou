import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowLeft, ChevronDown, Disc3, ImagePlus } from 'lucide-react';
import { evictCachedImage, getCachedImage, getImage, type LibrarySource, type MobileWork } from './api';

export type WorkDetailMode = 'classic' | 'collapse' | 'compact';

interface HeaderMetrics {
  subbarH: number;
  dockH: number;
  heroCx: number;
  heroCyDoc: number;
  heroSize: number;
  dockCx: number;
  dockCyView: number;
  dockSize: number;
  collapseDist: number;
  canCollapse: boolean;
}

interface WorkDetailHeaderProps {
  mode: WorkDetailMode;
  work: MobileWork;
  revision?: string | number;
  librarySource: LibrarySource;
  screenRef: RefObject<HTMLElement | null>;
  workEditorOpen: boolean;
  layoutDeps: string;
  onBack: () => void;
  onPickCover: () => void;
  subbarDockActionsSlot?: ReactNode;
  compactActionsSlot?: ReactNode;
  compactPillsSlot?: ReactNode;
  actionBarSlot?: ReactNode;
  creditsSlot?: ReactNode;
  metaSlot?: ReactNode;
  tagsSlot?: ReactNode;
  descriptionSlot?: ReactNode;
  editorSlot?: ReactNode;
}

const DEFAULT_SUBBAR_H = 59;
const DEFAULT_DOCK_H = 176;
const MIN_COLLAPSE_SCROLL = 130;
const MIN_COLLAPSE_DIST = 200;
const MAX_COLLAPSE_DIST = 340;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function smoothstep(value: number) {
  const t = clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
}

function WorkDetailHeader({
  mode,
  work,
  revision = 0,
  librarySource,
  screenRef,
  workEditorOpen,
  layoutDeps,
  onBack,
  onPickCover,
  subbarDockActionsSlot,
  compactActionsSlot,
  compactPillsSlot,
  actionBarSlot,
  creditsSlot,
  metaSlot,
  tagsSlot,
  descriptionSlot,
  editorSlot,
}: WorkDetailHeaderProps) {
  const [coverSrc, setCoverSrc] = useState<string | null>(() => getCachedImage(work.coverUrl, revision));
  const loadedCoverPathRef = useRef<string | null>(work.coverUrl);

  const subbarRef = useRef<HTMLElement>(null);
  const subbarTitleRef = useRef<HTMLSpanElement>(null);
  const subbarCodeRef = useRef<HTMLSpanElement>(null);
  const subbarActionsRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const dockBgRef = useRef<HTMLDivElement>(null);
  const dockCoverRef = useRef<HTMLDivElement>(null);
  const dockInfoRef = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const heroMotionRef = useRef<HTMLDivElement>(null);
  const heroEditRef = useRef<HTMLButtonElement>(null);
  const collapseGroupRef = useRef<HTMLDivElement>(null);
  const collapseEndAnchorRef = useRef<HTMLDivElement>(null);

  const metricsRef = useRef<HeaderMetrics | null>(null);
  const reducedMotionRef = useRef(false);
  const workEditorOpenRef = useRef(workEditorOpen);
  workEditorOpenRef.current = workEditorOpen;

  const dockInteractiveRef = useRef<boolean | null>(null);
  const dockVisibleRef = useRef<boolean | null>(null);
  const isDockedRef = useRef<boolean | null>(null);
  const editHiddenRef = useRef<boolean | null>(null);
  const reducedAppliedRef = useRef<boolean | null>(null);

  const measureRafRef = useRef<number | null>(null);
  const lastSizeRef = useRef<{ screenW: number; screenH: number; heroH: number; dockH: number; subbarH: number } | null>(null);
  const prevEditorOpenRef = useRef(workEditorOpen);

  useEffect(() => {
    let active = true;
    if (!work.coverUrl) {
      loadedCoverPathRef.current = null;
      setCoverSrc(null);
      return;
    }
    const cached = getCachedImage(work.coverUrl, revision);
    if (cached) {
      loadedCoverPathRef.current = work.coverUrl;
      setCoverSrc(cached);
      return;
    }
    if (loadedCoverPathRef.current !== work.coverUrl) {
      loadedCoverPathRef.current = work.coverUrl;
      setCoverSrc(null);
    }
    getImage(work.coverUrl, revision)
      .then(url => {
        if (active) setCoverSrc(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [work.coverUrl, revision]);

  const clearCollapseState = useCallback(() => {
    const screenEl = screenRef.current;
    if (!screenEl) return;
    delete screenEl.dataset.docked;
    delete screenEl.dataset.dockInteractive;
    delete screenEl.dataset.dockVisible;
    delete screenEl.dataset.editHidden;
    delete screenEl.dataset.reducedMotion;
    screenEl.style.removeProperty('--work-dock-height');
    screenEl.style.removeProperty('--work-subbar-height');
    dockInteractiveRef.current = null;
    dockVisibleRef.current = null;
    isDockedRef.current = null;
    editHiddenRef.current = null;
    reducedAppliedRef.current = null;
    metricsRef.current = null;
  }, [screenRef]);

  const applyScroll = useCallback(() => {
    if (mode !== 'collapse') return;
    const screenEl = screenRef.current;
    const m = metricsRef.current;
    if (!screenEl || !m) return;

    const reduced = reducedMotionRef.current;
    const activeCollapse = m.canCollapse && !workEditorOpenRef.current;
    const y = activeCollapse ? Math.max(0, window.scrollY) : 0;
    const p = activeCollapse ? clamp(y / m.collapseDist, 0, 1) : 0;

    const dockContentT = smoothstep((p - 0.50) / 0.42);
    const contentTy = reduced ? 0 : 10 * (1 - dockContentT);
    const dockBgT = smoothstep((p - 0.14) / 0.50);
    const dockBgTy = reduced ? 0 : -10 * (1 - dockBgT);
    const groupT = smoothstep((p - 0.04) / 0.52);
    const groupOpacity = 1 - groupT;
    const groupTy = reduced ? 0 : -14 * groupT;
    const groupScale = reduced ? 1 : 1 - 0.025 * groupT;
    const editOpacity = 1 - smoothstep(p / 0.25);
    const subbarTitleOpacity = 1 - smoothstep((p - 0.18) / 0.34);

    if (heroMotionRef.current && dockCoverRef.current) {
      if (!reduced && activeCollapse) {
        const ep = 1 - Math.pow(1 - p, 2.2);
        const curScale = 1 + (m.dockSize / m.heroSize - 1) * ep;
        const dx = (m.dockCx - m.heroCx) * ep;
        const dy = (m.dockCyView - m.heroCyDoc) * ep + Math.min(y, m.collapseDist);
        const crossfade = smoothstep((p - 0.80) / 0.20);
        heroMotionRef.current.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${curScale.toFixed(4)})`;
        heroMotionRef.current.style.opacity = (1 - crossfade).toFixed(3);
        dockCoverRef.current.style.opacity = crossfade.toFixed(3);
      } else {
        heroMotionRef.current.style.transform = 'translate3d(0px, 0px, 0px) scale(1)';
        heroMotionRef.current.style.opacity = '1';
        dockCoverRef.current.style.opacity = activeCollapse ? dockContentT.toFixed(3) : '0';
      }
    }

    if (heroEditRef.current) {
      heroEditRef.current.style.opacity = editOpacity.toFixed(3);
    }

    if (collapseGroupRef.current) {
      collapseGroupRef.current.style.opacity = groupOpacity.toFixed(3);
      collapseGroupRef.current.style.transform = `translate3d(0px, ${groupTy.toFixed(2)}px, 0) scale(${groupScale.toFixed(4)})`;
    }

    if (dockBgRef.current) {
      dockBgRef.current.style.opacity = dockBgT.toFixed(3);
      dockBgRef.current.style.transform = `translate3d(0px, ${dockBgTy.toFixed(2)}px, 0)`;
    }

    const contentTransform = `translate3d(0px, ${contentTy.toFixed(2)}px, 0)`;
    const contentOpacityStr = dockContentT.toFixed(3);

    if (dockInfoRef.current) {
      dockInfoRef.current.style.opacity = contentOpacityStr;
      dockInfoRef.current.style.transform = contentTransform;
    }
    if (subbarActionsRef.current) {
      subbarActionsRef.current.style.opacity = contentOpacityStr;
      subbarActionsRef.current.style.transform = contentTransform;
    }
    if (subbarTitleRef.current) {
      subbarTitleRef.current.style.opacity = subbarTitleOpacity.toFixed(3);
    }
    if (subbarCodeRef.current) {
      subbarCodeRef.current.style.opacity = contentOpacityStr;
    }

    const isDocked = activeCollapse && p >= 0.995;
    const isInteractive = activeCollapse && p >= 0.72;
    const isDockVisible = activeCollapse && p >= 0.48;
    const isEditHidden = p > 0.15;

    if (reducedAppliedRef.current !== reduced) {
      reducedAppliedRef.current = reduced;
      screenEl.dataset.reducedMotion = reduced ? 'true' : 'false';
    }
    if (editHiddenRef.current !== isEditHidden) {
      editHiddenRef.current = isEditHidden;
      screenEl.dataset.editHidden = isEditHidden ? 'true' : 'false';
    }
    if (isDockedRef.current !== isDocked) {
      isDockedRef.current = isDocked;
      screenEl.dataset.docked = isDocked ? 'true' : 'false';
      if (collapseGroupRef.current) {
        collapseGroupRef.current.inert = isDocked;
        collapseGroupRef.current.setAttribute('aria-hidden', String(isDocked));
      }
    }
    if (dockVisibleRef.current !== isDockVisible) {
      dockVisibleRef.current = isDockVisible;
      screenEl.dataset.dockVisible = isDockVisible ? 'true' : 'false';
    }
    if (dockInteractiveRef.current !== isInteractive) {
      dockInteractiveRef.current = isInteractive;
      screenEl.dataset.dockInteractive = isInteractive ? 'true' : 'false';
      if (dockRef.current) {
        dockRef.current.inert = !isInteractive;
        dockRef.current.setAttribute('aria-hidden', String(!isInteractive));
      }
      if (subbarActionsRef.current) {
        subbarActionsRef.current.inert = !isInteractive;
        subbarActionsRef.current.setAttribute('aria-hidden', String(!isInteractive));
      }
    }
  }, [mode, screenRef]);

  const measure = useCallback(() => {
    if (mode !== 'collapse') return;
    const screenEl = screenRef.current;
    const subbarEl = subbarRef.current;
    const dockEl = dockRef.current;
    const dockCoverEl = dockCoverRef.current;
    const stageEl = stageRef.current;
    const endAnchorEl = collapseEndAnchorRef.current;
    if (!screenEl || !subbarEl || !dockEl || !dockCoverEl || !stageEl || !endAnchorEl) return;

    const subbarH = subbarEl.getBoundingClientRect().height || DEFAULT_SUBBAR_H;
    const dockH = dockEl.getBoundingClientRect().height || DEFAULT_DOCK_H;

    screenEl.style.setProperty('--work-subbar-height', `${subbarH.toFixed(2)}px`);
    screenEl.style.setProperty('--work-dock-height', `${dockH.toFixed(2)}px`);

    const stageRect = stageEl.getBoundingClientRect();
    const endRect = endAnchorEl.getBoundingClientRect();
    const dockRect = dockCoverEl.getBoundingClientRect();

    const heroSize = stageRect.width;
    const heroCx = stageRect.left + stageRect.width / 2;
    const heroCyDoc = stageRect.top + window.scrollY + stageRect.height / 2;
    const collapseEndDoc = endRect.top + window.scrollY;

    const dockSize = dockRect.width;
    const dockCx = dockRect.left + dockRect.width / 2;
    const dockCyView = dockRect.top + dockRect.height / 2;

    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const canCollapse = maxScroll >= MIN_COLLAPSE_SCROLL && heroSize > 0 && dockSize > 0;
    const rawCollapseDist = clamp(Math.round(collapseEndDoc - (subbarH + dockH) + 32), MIN_COLLAPSE_DIST, MAX_COLLAPSE_DIST);
    const collapseDist = canCollapse ? Math.min(rawCollapseDist, maxScroll) : rawCollapseDist;

    metricsRef.current = {
      subbarH,
      dockH,
      heroCx,
      heroCyDoc,
      heroSize,
      dockCx,
      dockCyView,
      dockSize,
      collapseDist,
      canCollapse,
    };

    lastSizeRef.current = {
      screenW: screenEl.offsetWidth,
      screenH: screenEl.scrollHeight,
      heroH: heroRef.current?.offsetHeight ?? 0,
      dockH,
      subbarH,
    };

    applyScroll();
  }, [mode, screenRef, applyScroll]);

  const scheduleMeasureIfResized = useCallback(() => {
    if (mode !== 'collapse' || measureRafRef.current !== null) return;
    measureRafRef.current = window.requestAnimationFrame(() => {
      measureRafRef.current = null;
      const screenEl = screenRef.current;
      const subbarEl = subbarRef.current;
      const dockEl = dockRef.current;
      const prev = lastSizeRef.current;
      if (!screenEl || !subbarEl || !dockEl || !prev) {
        measure();
        return;
      }
      const screenW = screenEl.offsetWidth;
      const screenH = screenEl.scrollHeight;
      const heroH = heroRef.current?.offsetHeight ?? 0;
      const dockH = dockEl.getBoundingClientRect().height;
      const subbarH = subbarEl.getBoundingClientRect().height;
      if (
        Math.abs(screenW - prev.screenW) > 1
        || Math.abs(screenH - prev.screenH) > 1
        || Math.abs(heroH - prev.heroH) > 1
        || Math.abs(dockH - prev.dockH) > 1
        || Math.abs(subbarH - prev.subbarH) > 1
      ) {
        measure();
      }
    });
  }, [mode, screenRef, measure]);

  useLayoutEffect(() => {
    if (mode !== 'collapse') {
      clearCollapseState();
      return;
    }
    reducedMotionRef.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (dockRef.current) {
      dockRef.current.inert = true;
      dockRef.current.setAttribute('aria-hidden', 'true');
    }
    if (subbarActionsRef.current) {
      subbarActionsRef.current.inert = true;
      subbarActionsRef.current.setAttribute('aria-hidden', 'true');
    }
    if (collapseGroupRef.current) {
      collapseGroupRef.current.inert = false;
      collapseGroupRef.current.setAttribute('aria-hidden', 'false');
    }
    dockInteractiveRef.current = false;
    dockVisibleRef.current = false;
    isDockedRef.current = false;
    editHiddenRef.current = false;
    reducedAppliedRef.current = null;
    if (screenRef.current) {
      screenRef.current.dataset.docked = 'false';
      screenRef.current.dataset.dockInteractive = 'false';
      screenRef.current.dataset.dockVisible = 'false';
      screenRef.current.dataset.editHidden = 'false';
    }
    measure();
  }, [mode, measure, clearCollapseState, layoutDeps, screenRef]);

  useLayoutEffect(() => {
    if (mode !== 'collapse') return;
    const onScroll = () => applyScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    applyScroll();
    return () => {
      window.removeEventListener('scroll', onScroll);
    };
  }, [mode, applyScroll]);

  useEffect(() => {
    if (mode !== 'collapse') return;
    const onResize = () => measure();

    window.addEventListener('resize', onResize);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => scheduleMeasureIfResized());
      if (screenRef.current) observer.observe(screenRef.current);
      if (heroRef.current) observer.observe(heroRef.current);
      if (dockRef.current) observer.observe(dockRef.current);
    }

    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onMotionChange = (event: MediaQueryListEvent) => {
      reducedMotionRef.current = event.matches;
      applyScroll();
    };
    const onLegacyMotionChange = () => {
      reducedMotionRef.current = motionQuery.matches;
      applyScroll();
    };
    if (motionQuery.addEventListener) motionQuery.addEventListener('change', onMotionChange);
    else motionQuery.addListener(onLegacyMotionChange);

    return () => {
      window.removeEventListener('resize', onResize);
      observer?.disconnect();
      if (motionQuery.removeEventListener) motionQuery.removeEventListener('change', onMotionChange);
      else motionQuery.removeListener(onLegacyMotionChange);
      if (measureRafRef.current !== null) {
        window.cancelAnimationFrame(measureRafRef.current);
        measureRafRef.current = null;
      }
      clearCollapseState();
    };
  }, [mode, applyScroll, measure, scheduleMeasureIfResized, clearCollapseState, screenRef]);

  useEffect(() => {
    const wasOpen = prevEditorOpenRef.current;
    prevEditorOpenRef.current = workEditorOpen;
    if (!wasOpen && workEditorOpen) {
      window.requestAnimationFrame(() => {
        const card = screenRef.current?.querySelector<HTMLElement>('.work-editor-card');
        card?.scrollIntoView({ behavior: reducedMotionRef.current ? 'auto' : 'smooth', block: 'center' });
      });
    }
  }, [workEditorOpen, screenRef]);

  const scrollToTop = () => {
    window.scrollTo({ top: 0, behavior: reducedMotionRef.current ? 'auto' : 'smooth' });
  };

  const renderCoverBadges = () => (
    <>
      {work.rjId && <span className="cover-badge-rj">{work.rjId}</span>}
      {work.releaseDate && <span className="cover-badge-date">{work.releaseDate}</span>}
    </>
  );

  const renderCoverImage = (alt: string, iconSize: number, strokeWidth: number) => (
    coverSrc
      ? <img src={coverSrc} alt={alt} onError={() => { evictCachedImage(work.coverUrl, revision); setCoverSrc(null); }} />
      : <div className="cover-fallback"><Disc3 size={iconSize} strokeWidth={strokeWidth} /></div>
  );

  if (mode === 'classic') {
    return (
      <>
        <header className="subbar work-subbar-static">
          <button className="icon-button" aria-label="返回音声库" onClick={onBack}><ArrowLeft size={23} /></button>
          <span>作品详情</span>
          <div className="subbar-spacer" />
        </header>
        <div className="work-hero">
          <div className="hero-cover-wrap">
            <div className="cover hero-cover">
              {renderCoverImage(`${work.title}封面`, 38, 1.25)}
            </div>
            {librarySource === 'local' && (
              <button
                type="button"
                className="hero-cover-edit"
                aria-label="更换封面"
                title="更换本地封面"
                onClick={onPickCover}
              >
                <ImagePlus size={18} />
              </button>
            )}
          </div>
          {actionBarSlot}
          <h1>{work.title}</h1>
          {creditsSlot}
          {metaSlot}
          {descriptionSlot}
          {tagsSlot}
          {workEditorOpen && librarySource === 'local' && editorSlot}
        </div>
      </>
    );
  }

  if (mode === 'compact') {
    return (
      <>
        <header className="subbar work-subbar is-compact">
          <button className="icon-button" aria-label="返回音声库" onClick={onBack}><ArrowLeft size={23} /></button>
          <span className="work-subbar-code">{work.rjId || '作品详情'}</span>
          <div className="work-subbar-compact-actions">{compactActionsSlot}</div>
        </header>
        <div className="work-compact-hero">
          <div className="ref-compact-card is-flow">
            <div className="ref-compact-cover-wrap">
              <div className="cover ref-compact-cover">
                {renderCoverImage(`${work.title}封面`, 32, 1.3)}
              </div>
              {renderCoverBadges()}
              {librarySource === 'local' && (
                <button
                  type="button"
                  className="ref-cover-edit-mini"
                  aria-label="更换封面"
                  title="更换本地封面"
                  onClick={onPickCover}
                >
                  <ImagePlus size={14} />
                </button>
              )}
            </div>
            <div className="ref-compact-body">
              <h1 className="ref-compact-title is-full">{work.title}</h1>
              {compactPillsSlot && <div className="ref-pill-flow">{compactPillsSlot}</div>}
            </div>
          </div>
          {workEditorOpen && librarySource === 'local' && editorSlot}
        </div>
      </>
    );
  }

  return (
    <>
      <header ref={subbarRef} className="subbar work-subbar">
        <button className="icon-button" aria-label="返回音声库" onClick={onBack}><ArrowLeft size={23} /></button>
        <span ref={subbarCodeRef} className="work-subbar-code is-dock-code">{work.rjId || ''}</span>
        <span ref={subbarTitleRef} className="work-subbar-title">作品详情</span>
        <div ref={subbarActionsRef} className="work-subbar-dock-actions" aria-hidden="true">
          {subbarDockActionsSlot}
          <button
            type="button"
            className="work-subbar-expand"
            aria-label="展开作品详情"
            title="展开作品详情"
            onClick={scrollToTop}
          >
            <ChevronDown size={18} />
          </button>
        </div>
      </header>

      <div ref={dockRef} className="work-compact-dock" aria-hidden="true">
        <div ref={dockBgRef} className="work-dock-bg" aria-hidden="true" />
        <div className="work-dock-scroll">
          <div className="ref-compact-card">
            <button
              type="button"
              className="work-compact-cover-btn"
              aria-label="回到顶部展开作品详情"
              onClick={scrollToTop}
            >
              <div ref={dockCoverRef} className="cover work-compact-cover">
                {renderCoverImage('', 32, 1.3)}
                {renderCoverBadges()}
              </div>
            </button>
            <div ref={dockInfoRef} className="ref-compact-body work-dock-info">
              <button
                type="button"
                className="work-compact-title-btn"
                aria-label="回到顶部展开作品详情"
                onClick={scrollToTop}
              >
                <strong className="ref-compact-title is-clamped">{work.title}</strong>
              </button>
              {compactPillsSlot && <div className="ref-pill-flow">{compactPillsSlot}</div>}
            </div>
          </div>
        </div>
      </div>

      <div ref={heroRef} className="work-hero">
        <div ref={stageRef} className="hero-cover-stage">
          <div ref={heroMotionRef} className="hero-cover-motion">
            <div className="cover hero-cover">
              {renderCoverImage(`${work.title}封面`, 38, 1.25)}
            </div>
            {librarySource === 'local' && (
              <button
                ref={heroEditRef}
                type="button"
                className="hero-cover-edit"
                aria-label="更换封面"
                title="更换本地封面"
                onClick={onPickCover}
              >
                <ImagePlus size={18} />
              </button>
            )}
          </div>
        </div>
        <div ref={collapseGroupRef} className="work-hero-collapse-group" aria-hidden="false">
          {actionBarSlot}
          <h1 className="work-hero-title">{work.title}</h1>
          {creditsSlot}
          {metaSlot}
          {tagsSlot}
        </div>
        <div ref={collapseEndAnchorRef} className="work-collapse-end-anchor" aria-hidden="true" />
        {descriptionSlot}
        {workEditorOpen && librarySource === 'local' && editorSlot}
      </div>
    </>
  );
}

export default WorkDetailHeader;
