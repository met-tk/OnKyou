import { useEffect, useRef, useState } from 'react';
import { Disc3, EyeOff, FolderOpen, LayoutGrid, List, RotateCcw, Trash2, X } from 'lucide-react';
import type { DeleteWorksMode, IgnoredWork, Work } from './types';

function HiddenWorkCover({ item }: { item: IgnoredWork }) {
  const [broken, setBroken] = useState(false);
  const [loaded, setLoaded] = useState(false);
  return (
    <div className="cover">
      <div className="cover-fallback" aria-hidden="true">
        <Disc3 size={38} strokeWidth={1} />
        <span>{item.rjId || '音境'}</span>
      </div>
      {item.coverUrl && !broken && (
        <img
          key={item.coverUrl}
          className={loaded ? 'is-loaded' : ''}
          src={item.coverUrl}
          alt={`${item.title} 封面`}
          onLoad={() => setLoaded(true)}
          onError={() => setBroken(true)}
          loading="lazy"
          decoding="async"
        />
      )}
    </div>
  );
}

interface HiddenWorksModalProps {
  items: IgnoredWork[];
  busy: boolean;
  onRestore: (ids: string[]) => void;
  onOpenFolder?: (id: string) => void;
  onClose: () => void;
}

export function HiddenWorksModal({ items, busy, onRestore, onOpenFolder, onClose }: HiddenWorksModalProps) {
  const [layout, setLayout] = useState<'grid' | 'list'>('grid');
  const closeRef = useRef<HTMLButtonElement>(null);
  const busyRef = useRef(busy);
  const onCloseRef = useRef(onClose);
  busyRef.current = busy;
  onCloseRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyRef.current) onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previous?.focus();
    };
  }, []);

  return (
    <div className="playlist-dialog-backdrop" onClick={() => { if (!busy) onClose(); }}>
      <section
        className="playlist-dialog library-action-dialog hidden-gallery-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="已隐藏的作品"
        onClick={event => event.stopPropagation()}
      >
        <header className="library-action-head">
          <div>
            <h2>已隐藏的作品 <small>{items.length}</small></h2>
            <p className="dialog-subcopy">隐藏仅从音声库列表移除，磁盘源文件始终保留。</p>
          </div>
          <div className="dialog-header-actions">
            {items.length > 0 && (
              <>
                <button
                  type="button"
                  className={`icon-button${layout === 'grid' ? ' active' : ''}`}
                  aria-label="封面视图"
                  title="封面视图"
                  onClick={() => setLayout('grid')}
                >
                  <LayoutGrid size={16} />
                </button>
                <button
                  type="button"
                  className={`icon-button${layout === 'list' ? ' active' : ''}`}
                  aria-label="列表视图"
                  title="列表视图"
                  onClick={() => setLayout('list')}
                >
                  <List size={17} />
                </button>
              </>
            )}
            {items.length > 1 && (
              <button
                type="button"
                className="icon-button"
                aria-label="全部恢复显示"
                title="全部恢复显示"
                disabled={busy}
                onClick={() => onRestore(items.map(item => item.id))}
              >
                <RotateCcw size={17} />
              </button>
            )}
            <button ref={closeRef} type="button" className="icon-button" aria-label="关闭" disabled={busy} onClick={onClose}>
              <X size={19} />
            </button>
          </div>
        </header>
        <div className="hidden-works-body">
          {items.length === 0 ? (
            <div className="inline-empty hidden-works-empty">
              <EyeOff size={30} />
              <p>当前没有被隐藏的作品。</p>
            </div>
          ) : (
            <div className={`work-collection hidden-work-collection ${layout === 'list' ? 'work-list' : 'work-grid'}`}>
              {items.map(item => {
                const counts = [
                  (item.audioCount ?? 0) > 0 ? `${item.audioCount} 轨` : '',
                  (item.videoCount ?? 0) > 0 ? `${item.videoCount} 视频` : '',
                ].filter(Boolean).join(' · ');
                const formats = item.formats || [];
                const cvs = item.cvs || [];
                return (
                  <article className="work-card hidden-work-card" key={item.id} title={item.path || item.title}>
                    <div className="card-art">
                      <div className="cover-button hidden-cover-frame">
                        <HiddenWorkCover item={item} />
                      </div>
                      {formats.length > 0 && (
                        <span className="format-badge">{formats.slice(0, 2).join(' / ')}</span>
                      )}
                    </div>
                    <div className="card-copy">
                      <div className="card-meta">
                        <span className="card-meta-id">{item.rjId || '本地作品'}</span>
                        <div className="card-actions">
                          {onOpenFolder && (
                            <button
                              type="button"
                              className="icon-button"
                              aria-label={`打开 ${item.title} 所在文件夹`}
                              title="在资源管理器中打开"
                              disabled={busy}
                              onClick={() => onOpenFolder(item.id)}
                            >
                              <FolderOpen size={15} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={`恢复显示 ${item.title}`}
                            title="取消隐藏并恢复"
                            disabled={busy}
                            onClick={() => onRestore([item.id])}
                          >
                            <RotateCcw size={15} />
                          </button>
                        </div>
                      </div>
                      <div className="card-title hidden-card-title" title={item.title}>{item.title}</div>
                      <div className="card-footer">
                        <span>{item.circle || (item.releaseDate || '未知社团')}</span>
                        <span>{counts || (item.releaseDate ? item.releaseDate : '')}</span>
                      </div>
                      {cvs.length > 0 && (
                        <div className="card-cvs" title={cvs.join(' / ')}>{cvs.join(' / ')}</div>
                      )}
                      {layout === 'list' && item.path && (
                        <div className="hidden-work-path" title={item.path}>{item.path}</div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

interface DeleteWorksDialogProps {
  works: Work[];
  busy: boolean;
  onConfirm: (mode: DeleteWorksMode) => void;
  onClose: () => void;
}

export function DeleteWorksDialog({ works, busy, onConfirm, onClose }: DeleteWorksDialogProps) {
  const [confirmPermanent, setConfirmPermanent] = useState(false);
  const [confirmReady, setConfirmReady] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const busyRef = useRef(busy);
  const onCloseRef = useRef(onClose);
  const confirmPermanentRef = useRef(confirmPermanent);
  busyRef.current = busy;
  onCloseRef.current = onClose;
  confirmPermanentRef.current = confirmPermanent;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyRef.current) {
        if (confirmPermanentRef.current) setConfirmPermanent(false);
        else onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previous?.focus();
    };
  }, []);

  useEffect(() => {
    if (!confirmPermanent) {
      setConfirmReady(false);
      return;
    }
    const timer = window.setTimeout(() => setConfirmReady(true), 350);
    return () => window.clearTimeout(timer);
  }, [confirmPermanent]);

  const previewWorks = works.slice(0, 6);
  const remaining = works.length - previewWorks.length;

  return (
    <div className="playlist-dialog-backdrop" onClick={() => { if (!busy) onClose(); }}>
      <section
        className="playlist-dialog library-action-dialog delete-works-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={confirmPermanent ? '确认永久删除源文件' : '删除音声作品与源文件'}
        onClick={event => event.stopPropagation()}
      >
        <header className="library-action-head">
          <div>
            <h2>{confirmPermanent ? '确认永久删除' : `删除 ${works.length} 部作品`}</h2>
            <p className="dialog-subcopy">
              {confirmPermanent
                ? '即将直接删除以下磁盘文件夹及全部音轨文件，操作不可撤销。'
                : '请选择删除方式。此操作会影响本地磁盘源文件，若仅想收起条目可使用隐藏功能。'}
            </p>
          </div>
          <button ref={closeRef} type="button" className="icon-button" aria-label="关闭" disabled={busy} onClick={onClose}>
            <X size={19} />
          </button>
        </header>
        <ul className="delete-works-preview">
          {previewWorks.map(work => (
            <li key={work.id}>
              <strong>{work.title}</strong>
              <small>{[work.rjId, work.path].filter(Boolean).join(' · ')}</small>
            </li>
          ))}
          {remaining > 0 && <li className="delete-works-more">其余 {remaining} 部作品…</li>}
        </ul>
        <footer className="delete-works-actions">
          {confirmPermanent ? (
            <>
              <button type="button" className="button button-danger-solid" disabled={busy || !confirmReady || works.length === 0} onClick={() => onConfirm('permanent')}>
                <Trash2 size={15} />确认永久删除
              </button>
              <button type="button" className="button" disabled={busy} onClick={() => setConfirmPermanent(false)}>返回</button>
            </>
          ) : (
            <>
              <button type="button" className="button" disabled={busy} onClick={onClose}>取消</button>
              <button type="button" className="button danger" disabled={busy || works.length === 0} onClick={() => setConfirmPermanent(true)}>
                <Trash2 size={15} />永久删除源文件
              </button>
              <button type="button" className="button button-primary" disabled={busy || works.length === 0} onClick={() => onConfirm('trash')}>
                移入系统回收站
              </button>
            </>
          )}
        </footer>
      </section>
    </div>
  );
}
