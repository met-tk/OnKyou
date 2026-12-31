import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, LoaderCircle, RotateCw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { evictCachedImage, getImage, type MobileEntry } from './api';
import MarqueeText from './MarqueeText';

interface ImageLightboxProps {
  images: MobileEntry[];
  index: number;
  revision: string | number;
  onChangeIndex: (index: number) => void;
  onClose: () => void;
}

function ImageLightbox({ images, index, revision, onChangeIndex, onClose }: ImageLightboxProps) {
  const current = images[index];
  const [source, setSource] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const lastTapRef = useRef<{ at: number; x: number; y: number }>({ at: 0, x: 0, y: 0 });

  useEffect(() => {
    setZoomed(false);
    if (stageRef.current) {
      stageRef.current.scrollLeft = 0;
      stageRef.current.scrollTop = 0;
    }
  }, [index, current?.id]);

  useEffect(() => {
    if (!zoomed && stageRef.current) {
      stageRef.current.scrollLeft = 0;
      stageRef.current.scrollTop = 0;
    }
  }, [zoomed]);

  useEffect(() => {
    if (!current?.url) {
      setSource(null);
      setLoading(false);
      setError('图片地址不可用。');
      return;
    }
    let active = true;
    setSource(null);
    setLoading(true);
    setError('');
    getImage(current.url, revision)
      .then(url => {
        if (!active) return;
        setSource(url);
        setLoading(false);
      })
      .catch(failure => {
        if (!active) return;
        setError(failure instanceof Error ? failure.message : String(failure));
        setLoading(false);
      });
    return () => { active = false; };
  }, [current?.id, current?.url, revision, reloadKey]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      } else if (event.key === 'ArrowLeft' && index > 0) {
        event.preventDefault();
        onChangeIndex(index - 1);
      } else if (event.key === 'ArrowRight' && index < images.length - 1) {
        event.preventDefault();
        onChangeIndex(index + 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [index, images.length, onChangeIndex, onClose]);

  if (!current) return null;

  const hasPrev = index > 0;
  const hasNext = index < images.length - 1;

  const handleImageTap = (event: React.MouseEvent<HTMLDivElement>) => {
    const now = Date.now();
    const prev = lastTapRef.current;
    if (now - prev.at < 320 && Math.hypot(event.clientX - prev.x, event.clientY - prev.y) < 36) {
      setZoomed(value => !value);
      lastTapRef.current = { at: 0, x: 0, y: 0 };
      return;
    }
    lastTapRef.current = { at: now, x: event.clientX, y: event.clientY };
  };

  return (
    <div className="lightbox-overlay" role="dialog" aria-modal="true" aria-label={`图片查看：${current.name}`}>
      <header className="lightbox-bar">
        <button type="button" className="lightbox-icon" aria-label="关闭图片查看" onClick={onClose}>
          <X size={22} />
        </button>
        <div className="lightbox-title">
          <MarqueeText text={current.name} />
          <span>{index + 1} / {images.length}</span>
        </div>
        <button
          type="button"
          className="lightbox-icon"
          aria-label={zoomed ? '还原大小' : '放大查看'}
          aria-pressed={zoomed}
          onClick={() => setZoomed(value => !value)}
        >
          {zoomed ? <ZoomOut size={20} /> : <ZoomIn size={20} />}
        </button>
      </header>

      <div
        ref={stageRef}
        className={`lightbox-stage ${zoomed ? 'is-zoomed' : ''}`}
        onTouchStart={event => {
          if (zoomed || event.touches.length !== 1) {
            touchStartRef.current = null;
            return;
          }
          touchStartRef.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
        }}
        onTouchCancel={() => { touchStartRef.current = null; }}
        onTouchEnd={event => {
          const start = touchStartRef.current;
          touchStartRef.current = null;
          if (zoomed || !start || event.changedTouches.length !== 1) return;
          const dx = event.changedTouches[0].clientX - start.x;
          const dy = event.changedTouches[0].clientY - start.y;
          if (Math.abs(dy) > Math.abs(dx)) return;
          if (dx > 56 && hasPrev) onChangeIndex(index - 1);
          else if (dx < -56 && hasNext) onChangeIndex(index + 1);
        }}
      >
        {loading && (
          <div className="lightbox-status">
            <LoaderCircle className="spin" size={28} />
            <span>正在加载原图</span>
          </div>
        )}
        {!loading && error && (
          <div className="lightbox-status">
            <p>{error}</p>
            <button
              type="button"
              className="subtitle-action"
              onClick={() => {
                evictCachedImage(current.url, revision);
                setReloadKey(value => value + 1);
              }}
            >
              <RotateCw size={14} /> 重试
            </button>
          </div>
        )}
        {!loading && !error && source && (
          <div className={`lightbox-canvas ${zoomed ? 'is-zoomed' : ''}`} onClick={handleImageTap}>
            <img
              src={source}
              alt={current.name}
              onError={() => {
                evictCachedImage(current.url, revision);
                setSource(null);
                setError('图片解码失败或已无法读取。');
              }}
            />
          </div>
        )}

        {hasPrev && (
          <button
            type="button"
            className="lightbox-nav prev"
            aria-label="上一张图片"
            onClick={() => onChangeIndex(index - 1)}
          >
            <ChevronLeft size={24} />
          </button>
        )}
        {hasNext && (
          <button
            type="button"
            className="lightbox-nav next"
            aria-label="下一张图片"
            onClick={() => onChangeIndex(index + 1)}
          >
            <ChevronRight size={24} />
          </button>
        )}
      </div>
    </div>
  );
}

export default ImageLightbox;
