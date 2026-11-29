import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, LoaderCircle, RotateCw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { getImage, type MobileEntry } from './api';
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
  const touchStartX = useRef<number | null>(null);
  const lastTapAt = useRef(0);

  useEffect(() => {
    setZoomed(false);
  }, [index]);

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

  const handleImageTap = () => {
    const now = Date.now();
    if (now - lastTapAt.current < 320) {
      setZoomed(value => !value);
      lastTapAt.current = 0;
      return;
    }
    lastTapAt.current = now;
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
        className={`lightbox-stage ${zoomed ? 'is-zoomed' : ''}`}
        onTouchStart={event => {
          if (zoomed || event.touches.length !== 1) {
            touchStartX.current = null;
            return;
          }
          touchStartX.current = event.touches[0].clientX;
        }}
        onTouchEnd={event => {
          if (zoomed || touchStartX.current === null || event.changedTouches.length !== 1) return;
          const delta = event.changedTouches[0].clientX - touchStartX.current;
          touchStartX.current = null;
          if (delta > 56 && hasPrev) onChangeIndex(index - 1);
          else if (delta < -56 && hasNext) onChangeIndex(index + 1);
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
            <button type="button" className="subtitle-action" onClick={() => setReloadKey(value => value + 1)}>
              <RotateCw size={14} /> 重试
            </button>
          </div>
        )}
        {!loading && !error && source && (
          <div className={`lightbox-canvas ${zoomed ? 'is-zoomed' : ''}`} onClick={handleImageTap}>
            <img src={source} alt={current.name} />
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
