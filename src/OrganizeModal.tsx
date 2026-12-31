import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Eye, EyeOff, FolderSync, Image as ImageIcon, RefreshCw, X } from 'lucide-react';
import type { BatchOrganizeResult, LibraryAPI, OrganizePreviewItem, OrganizeResult } from './types';
import { formatIpcError } from './defaults';
import { buildOrganizePreviewView } from '../shared/organizePreview';

const PREVIEW_DISPLAY_LIMIT = 120;

interface Props {
  api: LibraryAPI;
  workIds: string[] | null;
  activePlayingWorkId: string | null;
  stopPlayback: () => void;
  onClose: () => void;
  onDone: (idMap: Record<string, string>, message: string) => Promise<void>;
  onRefresh?: () => Promise<void>;
  duplicateCount?: number;
  onOpenDuplicates?: () => void;
}

export default function OrganizeModal({ api, workIds, activePlayingWorkId, stopPlayback, onClose, onDone, onRefresh, duplicateCount = 0, onOpenDuplicates }: Props) {
  const [items, setItems] = useState<OrganizePreviewItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [executing, setExecuting] = useState(false);
  const [forceIcon, setForceIcon] = useState(false);
  const [hideUnchanged, setHideUnchanged] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    if (!api.previewOrganize) {
      setError('当前环境不支持文件夹整理预览。');
      setLoading(false);
      return;
    }
    void api.previewOrganize(workIds, forceIcon ? { forceIcon: true } : undefined)
      .then(list => { if (active) { setItems(list); setLoading(false); } })
      .catch(err => { if (active) { setError(formatIpcError(err)); setLoading(false); } });
    return () => { active = false; };
  }, [api, workIds, forceIcon]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || executing) return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [executing, onClose]);

  const readyItems = useMemo(() => items.filter(item => item.status === 'ready'), [items]);
  const unchangedCount = useMemo(() => items.filter(item => item.status === 'unchanged').length, [items]);
  const conflictCount = useMemo(() => items.filter(item => item.status === 'conflict').length, [items]);
  const skipCount = useMemo(() => items.filter(item => item.status === 'skip').length, [items]);
  const { displayedItems, hiddenUnchangedCount, truncatedCount } = useMemo(
    () => buildOrganizePreviewView(items, { hideUnchanged, limit: PREVIEW_DISPLAY_LIMIT }),
    [items, hideUnchanged],
  );

  const confirm = async () => {
    if (!readyItems.length || executing) return;
    setExecuting(true);
    setError('');
    try {
      const runOptions = forceIcon ? { forceIcon: true } : undefined;
      if (activePlayingWorkId && readyItems.some(item => item.workId === activePlayingWorkId && item.willRename)) {
        stopPlayback();
      }
      if (workIds && workIds.length === 1 && api.organizeWork) {
        const res: OrganizeResult = await api.organizeWork(workIds[0], runOptions);
        const msg = [
          res.renamed ? '已重命名/移动目录' : res.linked ? '已创建目录联接' : '',
          res.iconWritten ? '已写入文件夹图标' : '',
        ].filter(Boolean).join('，') || '目录无需变更';
        await onDone({ [res.previousId]: res.work.id }, msg);
      } else if (api.batchOrganize) {
        const res: BatchOrganizeResult = await api.batchOrganize(workIds, runOptions);
        const msg = `整理完成：重命名/移动 ${res.renamed} · 联接 ${res.linked} · 图标 ${res.iconWritten} · 跳过 ${res.skipped} · 失败 ${res.failed}`;
        await onDone(res.idMap, msg);
      }
      onClose();
    } catch (err) {
      await onRefresh?.().catch(() => {});
      setError(formatIpcError(err));
    } finally {
      setExecuting(false);
    }
  };

  return (
    <div className="playlist-dialog-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !executing) onClose(); }}>
      <section className="playlist-dialog organize-dialog" role="dialog" aria-modal="true" aria-labelledby="organize-dialog-title">
        <header className="playlist-dialog-head">
          <span className="playlist-dialog-icon"><FolderSync size={20} /></span>
          <div>
            <h2 id="organize-dialog-title">{workIds?.length === 1 ? '整理文件夹与封面' : '批量整理文件夹与封面'}</h2>
            <p>{loading ? '正在计算整理预览…' : `可变更 ${readyItems.length} 项 · 无需变更 ${unchangedCount} · 冲突 ${conflictCount} · 跳过 ${skipCount}`}</p>
          </div>
          {conflictCount > 0 && duplicateCount > 0 && onOpenDuplicates && (
            <button
              type="button"
              className="icon-button"
              aria-label={`查看 ${duplicateCount} 组重复作品`}
              title={`查看 ${duplicateCount} 组重复作品`}
              onClick={() => { onClose(); onOpenDuplicates(); }}
              disabled={executing}
            >
              <Copy size={17} />
            </button>
          )}
          <button
            type="button"
            className={`icon-button${hideUnchanged && unchangedCount > 0 ? ' active' : ''}`}
            aria-label={unchangedCount === 0 ? '当前没有无需变更的项目' : hideUnchanged ? `显示无需变更的 ${unchangedCount} 项` : `隐藏无需变更的 ${unchangedCount} 项`}
            aria-pressed={hideUnchanged}
            title={unchangedCount === 0 ? '当前没有无需变更的项目' : hideUnchanged ? `已隐藏 ${unchangedCount} 项无需变更（点击显示）` : `隐藏 ${unchangedCount} 项无需变更`}
            onClick={() => setHideUnchanged(prev => !prev)}
            disabled={executing || loading || unchangedCount === 0}
          >
            {hideUnchanged ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
          <button
            type="button"
            className={`icon-button${forceIcon ? ' active' : ''}`}
            aria-label="强制重绘全部图标"
            aria-pressed={forceIcon}
            title="强制重绘全部图标"
            onClick={() => setForceIcon(prev => !prev)}
            disabled={executing || loading}
          >
            <RefreshCw size={16} />
          </button>
          <button type="button" className="icon-button" aria-label="关闭" onClick={onClose} disabled={executing}><X size={19} /></button>
        </header>

        <div className="playlist-dialog-content organize-dialog-body">
          {loading ? (
            <div className="organize-loading"><RefreshCw size={18} className="spinning" /><span>正在生成整理预览…</span></div>
          ) : error ? (
            <p className="playlist-dialog-error" role="alert">{error}</p>
          ) : items.length === 0 ? (
            <p className="playlist-dialog-empty">没有可整理的作品。</p>
          ) : displayedItems.length === 0 && hiddenUnchangedCount > 0 ? (
            <div className="organize-hidden-empty">
              <EyeOff size={22} />
              <p>全部 {hiddenUnchangedCount} 项均无需变更（已隐藏）</p>
            </div>
          ) : (
            <div className="organize-preview-list">
              {displayedItems.map(item => (
                <div key={item.workId} className={`organize-preview-item is-${item.status}`}>
                  <div className="organize-preview-top">
                    <strong>{item.title}</strong>
                    <span className="organize-badge">{item.rjId || '无编号'}</span>
                    {item.willWriteIcon && <span className="organize-badge" title="将写入文件夹图标"><ImageIcon size={12} /></span>}
                  </div>
                  <div className="organize-paths">
                    <small>{item.currentPath}</small>
                    {item.willRename && <small className="organize-target">→ {item.targetPath}</small>}
                    {item.reason && <small className="organize-reason">{item.reason}</small>}
                  </div>
                </div>
              ))}
              {truncatedCount > 0 && <p className="playlist-dialog-note">仅展示前 {PREVIEW_DISPLAY_LIMIT} 项（另有 {truncatedCount} 项未展开），确认后将处理全部可变更项目。</p>}
            </div>
          )}

          <div className="playlist-dialog-actions">
            <button type="button" className="button" onClick={onClose} disabled={executing}>取消</button>
            <button type="button" className="button button-primary" onClick={() => void confirm()} disabled={loading || executing || !readyItems.length}>
              <Check size={15} />{executing ? '正在整理…' : `确认整理 (${readyItems.length})`}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
