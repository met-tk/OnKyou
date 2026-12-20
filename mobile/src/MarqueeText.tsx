import { useEffect, useRef, useState, type CSSProperties } from 'react';

interface MarqueeTextProps {
  text: string;
  as?: 'span' | 'h1' | 'p' | 'strong';
  className?: string;
}

const MARQUEE_GAP_PX = 44;

function MarqueeText({ text, as = 'span', className = '' }: MarqueeTextProps) {
  const Tag = as;
  const boxRef = useRef<HTMLElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [metrics, setMetrics] = useState<{ overflow: boolean; shift: number; duration: number }>({
    overflow: false,
    shift: 0,
    duration: 8,
  });

  useEffect(() => {
    const box = boxRef.current;
    const measure = measureRef.current;
    if (!box || !measure) return;

    const update = () => {
      const boxWidth = box.clientWidth;
      const textWidth = measure.scrollWidth;
      const overflow = boxWidth > 0 && textWidth > boxWidth + 2;
      if (!overflow) {
        setMetrics(prev => (prev.overflow ? { overflow: false, shift: 0, duration: 8 } : prev));
        return;
      }
      const shift = Math.ceil(textWidth + MARQUEE_GAP_PX);
      const duration = Number(Math.max(6, Math.min(28, shift / 36)).toFixed(2));
      setMetrics(prev => (prev.overflow && prev.shift === shift && prev.duration === duration ? prev : { overflow: true, shift, duration }));
    };

    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(box);
    observer.observe(measure);
    return () => observer.disconnect();
  }, [text]);

  const style = metrics.overflow
    ? ({ '--marquee-shift': `-${metrics.shift}px`, '--marquee-duration': `${metrics.duration}s` } as CSSProperties)
    : undefined;

  return (
    <Tag
      ref={boxRef as never}
      className={`marquee-box ${metrics.overflow ? 'is-scrolling' : ''} ${className}`.trim()}
      style={style}
    >
      <span ref={measureRef} className="marquee-measure" aria-hidden="true">{text}</span>
      {metrics.overflow ? (
        <span className="marquee-track">
          <span>{text}</span>
          <span aria-hidden="true">{text}</span>
        </span>
      ) : (
        <span className="marquee-static">{text}</span>
      )}
    </Tag>
  );
}

export default MarqueeText;
