import { useEffect, useRef, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react';
import { File as FileIcon, FileText, Folder, Image as ImageIcon, Music2, Video } from 'lucide-react';

export type FilePeekKind = 'folder' | 'audio' | 'video' | 'image' | 'text' | 'file';

export interface FilePeekState {
  id: string;
  name: string;
  kind: FilePeekKind;
  extension?: string;
  size?: number;
  parent?: string;
  placement: 'top' | 'bottom';
}

export function formatFileSize(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

type TriggerCommonProps = {
  peek: Omit<FilePeekState, 'placement'>;
  activePeekId?: string | null;
  onPeekStart?: (state: FilePeekState) => void;
  onPeekEnd?: () => void;
  delayMs?: number;
  children?: ReactNode;
};

type TriggerProps =
  | (TriggerCommonProps & { as?: 'button' } & ButtonHTMLAttributes<HTMLButtonElement>)
  | (TriggerCommonProps & { as: 'div' } & HTMLAttributes<HTMLDivElement>);

export function FilePeekTrigger(props: TriggerProps) {
  const {
    peek,
    activePeekId = null,
    onPeekStart,
    onPeekEnd,
    delayMs = 350,
    as = 'button',
    className = '',
    children,
    ...rest
  } = props;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const firedRef = useRef(false);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startRef.current = null;
  };

  const clearResetTimer = () => {
    if (resetTimerRef.current !== null) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  };

  useEffect(() => () => {
    clearTimer();
    clearResetTimer();
  }, []);

  const isPeeking = activePeekId === peek.id;
  const wasPeekingRef = useRef(false);
  useEffect(() => {
    if (wasPeekingRef.current && !isPeeking) {
      clearTimer();
      clearResetTimer();
      resetTimerRef.current = setTimeout(() => {
        resetTimerRef.current = null;
        firedRef.current = false;
      }, 120);
    }
    wasPeekingRef.current = isPeeking;
  }, [isPeeking]);

  const mergedClassName = isPeeking ? `${className} is-peeking`.trim() : className;

  const startPeek = (clientX: number, clientY: number) => {
    if (!onPeekStart) return;
    clearTimer();
    clearResetTimer();
    firedRef.current = false;
    startRef.current = { x: clientX, y: clientY };
    const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
    const placement: 'top' | 'bottom' = clientY >= viewportHeight * 0.45 ? 'top' : 'bottom';
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      firedRef.current = true;
      try { navigator.vibrate?.(12); } catch { /* ignore */ }
      onPeekStart({ ...peek, placement });
    }, delayMs);
  };

  const movePeek = (clientX: number, clientY: number) => {
    if (timerRef.current !== null && startRef.current) {
      const dx = clientX - startRef.current.x;
      const dy = clientY - startRef.current.y;
      if (Math.hypot(dx, dy) > 12) clearTimer();
    }
  };

  const endPeek = () => {
    clearTimer();
    if (firedRef.current) {
      onPeekEnd?.();
      clearResetTimer();
      resetTimerRef.current = setTimeout(() => {
        resetTimerRef.current = null;
        firedRef.current = false;
      }, 400);
    }
  };

  if (as === 'div') {
    const divProps = rest as HTMLAttributes<HTMLDivElement>;
    return (
      <div
        {...divProps}
        className={mergedClassName}
        onContextMenu={event => {
          event.preventDefault();
          divProps.onContextMenu?.(event);
        }}
        onPointerDown={event => {
          if (!event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
          startPeek(event.clientX, event.clientY);
          divProps.onPointerDown?.(event);
        }}
        onPointerMove={event => {
          if (!event.isPrimary) return;
          movePeek(event.clientX, event.clientY);
          divProps.onPointerMove?.(event);
        }}
        onPointerUp={event => {
          if (!event.isPrimary) return;
          endPeek();
          divProps.onPointerUp?.(event);
        }}
        onPointerCancel={event => {
          if (!event.isPrimary) return;
          endPeek();
          divProps.onPointerCancel?.(event);
        }}
      >
        {children}
      </div>
    );
  }

  const buttonProps = rest as ButtonHTMLAttributes<HTMLButtonElement>;
  return (
    <button
      {...buttonProps}
      type={buttonProps.type ?? 'button'}
      className={mergedClassName}
      onContextMenu={event => {
        event.preventDefault();
        buttonProps.onContextMenu?.(event);
      }}
      onPointerDown={event => {
        if (!event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
        startPeek(event.clientX, event.clientY);
        buttonProps.onPointerDown?.(event);
      }}
      onPointerMove={event => {
        if (!event.isPrimary) return;
        movePeek(event.clientX, event.clientY);
        buttonProps.onPointerMove?.(event);
      }}
      onPointerUp={event => {
        if (!event.isPrimary) return;
        endPeek();
        buttonProps.onPointerUp?.(event);
      }}
      onPointerCancel={event => {
        if (!event.isPrimary) return;
        endPeek();
        buttonProps.onPointerCancel?.(event);
      }}
      onClick={event => {
        if (firedRef.current) {
          event.preventDefault();
          event.stopPropagation();
          clearResetTimer();
          firedRef.current = false;
          return;
        }
        buttonProps.onClick?.(event);
      }}
    >
      {children}
    </button>
  );
}

function PeekIcon({ kind }: { kind: FilePeekKind }) {
  if (kind === 'folder') return <Folder size={14} />;
  if (kind === 'video') return <Video size={14} />;
  if (kind === 'image') return <ImageIcon size={14} />;
  if (kind === 'text') return <FileText size={14} />;
  if (kind === 'audio') return <Music2 size={14} />;
  return <FileIcon size={14} />;
}

export function FilePeekOverlay({ peek }: { peek: FilePeekState | null }) {
  if (!peek) return null;
  const extLabel = peek.extension ? peek.extension.replace(/^\./, '').toUpperCase() : '';
  const sizeLabel = formatFileSize(peek.size);
  return (
    <div
      className={`file-peek-overlay ${peek.placement === 'top' ? 'is-top' : 'is-bottom'}`}
      role="status"
      aria-live="polite"
    >
      <div className="file-peek-card">
        <div className="file-peek-meta">
          <span className="file-peek-icon"><PeekIcon kind={peek.kind} /></span>
          {extLabel && <span className="file-peek-ext">{extLabel}</span>}
          {sizeLabel && <span className="file-peek-size">{sizeLabel}</span>}
        </div>
        <div className="file-peek-name">{peek.name}</div>
        {peek.parent && (
          <div className="file-peek-path">
            <Folder size={11} />
            <span>{peek.parent}</span>
          </div>
        )}
      </div>
    </div>
  );
}
