import { ListOrdered, Music2, X } from 'lucide-react';
import type { QueueItemSummary } from './api';

interface QueueSheetProps {
  open: boolean;
  queue: QueueItemSummary[];
  currentIndex: number;
  playing: boolean;
  onJump: (index: number) => void;
  onClose: () => void;
}

export default function QueueSheet({ open, queue, currentIndex, playing, onJump, onClose }: QueueSheetProps) {
  if (!open) return null;

  return (
    <div className="sheet-layer">
      <button type="button" className="playlist-backdrop" aria-label="关闭播放队列" onClick={onClose} />
      <section className="sleep-sheet queue-sheet" role="dialog" aria-modal="true" aria-label="播放队列">
        <header>
          <div className="sleep-sheet-title">
            <ListOrdered size={19} />
            <h2>队列 ({queue.length})</h2>
          </div>
          <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}>
            <X size={21} />
          </button>
        </header>
        <div className="sleep-sheet-body queue-list">
          {queue.length ? queue.map((item, idx) => {
            const active = idx === currentIndex;
            return (
              <button
                key={`${item.workId}:${item.entryId}:${idx}`}
                type="button"
                className={`queue-row ${active ? 'active' : ''}`}
                onClick={() => onJump(idx)}
              >
                <span className="queue-num">
                  {active && playing ? <Music2 size={14} /> : idx + 1}
                </span>
                <span className="queue-info">
                  <strong>{item.title || '音轨'}</strong>
                  {item.artist && <small>{item.artist}</small>}
                </span>
              </button>
            );
          }) : <p className="playlist-empty">播放队列为空</p>}
        </div>
      </section>
    </div>
  );
}
