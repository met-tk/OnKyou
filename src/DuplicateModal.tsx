import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Eye, EyeOff, FolderOpen, GitMerge, Heart, ListMusic, RefreshCw, Trash2, X } from 'lucide-react';
import type { DuplicateGroup, DuplicatePairPreview, DuplicateReport, Library, LibraryAPI } from './types';
import { formatIpcError } from './defaults';

interface Props {
  api: LibraryAPI;
  initialReport: DuplicateReport;
  focusRjId?: string | null;
  activePlayingWorkId: string | null;
  stopPlayback: () => void;
  onClose: () => void;
  onUpdated: (library: Library, duplicates: DuplicateReport, message?: string) => void;
}

type ConfirmState =
  | { type: 'single'; action: 'trash' | 'merge'; rjId: string; keepId: string; sourceId: string; sourcePath: string; addFiles: string[]; kind: DuplicatePairPreview['kind'] }
  | { type: 'batch-exact'; items: Array<{ rjId: string; keepId: string; sourceId: string; sourcePath: string }> };

const formatBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
};

const KIND_LABELS: Record<DuplicateGroup['kind'], string> = {
  exact: '完全一致',
  mergeable: '可增量合并',
  conflict: '存在冲突',
};

export default function DuplicateModal({ api, initialReport, focusRjId, activePlayingWorkId, stopPlayback, onClose, onUpdated }: Props) {
  const [report, setReport] = useState<DuplicateReport>(initialReport);
  const [showIgnored, setShowIgnored] = useState(false);
  const [keepers, setKeepers] = useState<Record<string, string>>({});
  const [pairCache, setPairCache] = useState<Record<string, DuplicatePairPreview>>({});
  const [checkedExact, setCheckedExact] = useState<Set<string>>(new Set());
  const [migrateRefs, setMigrateRefs] = useState(true);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const previewSeqRef = useRef(0);
  const seenExactRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setReport(initialReport);
  }, [initialReport]);

  useEffect(() => {
    setPairCache({});
    previewSeqRef.current++;
    const nextKeepers: Record<string, string> = {};
    const validExact = new Set<string>();
    const newlySeenExact: string[] = [];
    for (const group of [...report.groups, ...report.ignoredGroups]) {
      const current = keepers[group.rjId];
      nextKeepers[group.rjId] = current && group.works.some(w => w.id === current) ? current : group.recommendedKeepId;
      if (!group.ignored && group.kind === 'exact') {
        validExact.add(group.rjId);
        if (!seenExactRef.current.has(group.rjId)) {
          seenExactRef.current.add(group.rjId);
          if (!focusRjId || group.rjId === focusRjId) newlySeenExact.push(group.rjId);
        }
      }
    }
    setKeepers(nextKeepers);
    setCheckedExact(prev => {
      const next = new Set<string>();
      for (const rj of prev) {
        if (validExact.has(rj)) next.add(rj);
      }
      for (const rj of newlySeenExact) next.add(rj);
      return next;
    });
  }, [report.groups, report.ignoredGroups, focusRjId]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || busy) return;
      event.stopPropagation();
      if (confirm) setConfirm(null);
      else onClose();
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [busy, confirm, onClose]);

  const visibleGroups = useMemo(() => {
    const base = showIgnored ? [...report.groups, ...report.ignoredGroups] : report.groups;
    if (!focusRjId) return base;
    const focused = [...report.groups, ...report.ignoredGroups].filter(g => g.rjId === focusRjId);
    const others = base.filter(g => g.rjId !== focusRjId);
    return [...focused, ...others];
  }, [report, showIgnored, focusRjId]);

  const exactGroups = report.groups.filter(g => g.kind === 'exact');
  const mergeableCount = report.groups.filter(g => g.kind === 'mergeable').length;
  const conflictCount = report.groups.filter(g => g.kind === 'conflict').length;
  const selectedExactGroups = exactGroups.filter(g => checkedExact.has(g.rjId));

  const pairFor = (group: DuplicateGroup, keepId: string, sourceId: string): DuplicatePairPreview | null => {
    const cacheKey = `${keepId}:${sourceId}`;
    if (pairCache[cacheKey]) return pairCache[cacheKey];
    return group.pairs.find(p => p.keepId === keepId && p.sourceId === sourceId) || null;
  };

  const selectKeeper = async (group: DuplicateGroup, nextKeepId: string) => {
    if (busy || keepers[group.rjId] === nextKeepId) return;
    setKeepers(prev => ({ ...prev, [group.rjId]: nextKeepId }));
    setConfirm(null);
    if (!api.previewDuplicateResolution) return;
    const seq = ++previewSeqRef.current;
    const sources = group.works.filter(w => w.id !== nextKeepId);
    try {
      const results = await Promise.all(
        sources.map(src => api.previewDuplicateResolution!(nextKeepId, src.id)),
      );
      if (seq !== previewSeqRef.current) return;
      setPairCache(prev => {
        const next = { ...prev };
        for (const item of results) next[`${item.keepId}:${item.sourceId}`] = item;
        return next;
      });
    } catch (err) {
      if (seq === previewSeqRef.current) setError(formatIpcError(err));
    }
  };

  const toggleIgnore = async (group: DuplicateGroup) => {
    if (!api.resolveDuplicate || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.resolveDuplicate({ action: 'ignore', rjId: group.rjId, ignored: !group.ignored });
      setReport(res.duplicates);
      setConfirm(null);
      onUpdated(res.library, res.duplicates, group.ignored ? `已恢复 ${group.rjId} 重复提醒` : `已保留 ${group.rjId} 多版本`);
    } catch (err) {
      setError(formatIpcError(err));
    } finally {
      setBusy(false);
    }
  };

  const executeConfirm = async () => {
    if (!confirm || !api.resolveDuplicate || busy) return;
    setBusy(true);
    setError('');
    if (confirm.type === 'single') {
      try {
        if (activePlayingWorkId && (activePlayingWorkId === confirm.sourceId || (confirm.action === 'merge' && activePlayingWorkId === confirm.keepId))) {
          stopPlayback();
        }
        const res = await api.resolveDuplicate({
          action: confirm.action,
          keepId: confirm.keepId,
          sourceId: confirm.sourceId,
          migrateRefs,
        });
        setReport(res.duplicates);
        setConfirm(null);
        const msg = confirm.action === 'merge' && (res.mergedCount || 0) > 0
          ? `已补齐 ${res.mergedCount} 个文件并将副本移入回收站`
          : '已将重复副本移入回收站';
        onUpdated(res.library, res.duplicates, msg);
      } catch (err) {
        setError(formatIpcError(err));
      } finally {
        setBusy(false);
      }
      return;
    }
    let latestLibrary: Library | null = null;
    let latestDuplicates: DuplicateReport = report;
    let cleaned = 0;
    try {
      if (activePlayingWorkId && confirm.items.some(item => item.sourceId === activePlayingWorkId)) {
        stopPlayback();
      }
      for (const item of confirm.items) {
        const res = await api.resolveDuplicate({
          action: 'trash',
          keepId: item.keepId,
          sourceId: item.sourceId,
          migrateRefs,
          expectedKind: 'exact',
        });
        latestLibrary = res.library;
        latestDuplicates = res.duplicates;
        cleaned++;
      }
      setReport(latestDuplicates);
      setCheckedExact(new Set());
      setConfirm(null);
      if (latestLibrary) onUpdated(latestLibrary, latestDuplicates, `已将 ${cleaned} 份完全一致的副本移入回收站`);
    } catch (err) {
      if (cleaned > 0 && latestLibrary) {
        setReport(latestDuplicates);
        onUpdated(latestLibrary, latestDuplicates, `已清理 ${cleaned} 份，后续项未完成`);
      }
      setConfirm(null);
      setError(formatIpcError(err));
    } finally {
      setBusy(false);
    }
  };

  const openBatchExactConfirm = () => {
    if (!selectedExactGroups.length || busy) return;
    const items: Array<{ rjId: string; keepId: string; sourceId: string; sourcePath: string }> = [];
    for (const group of selectedExactGroups) {
      const keepId = keepers[group.rjId] || group.recommendedKeepId;
      for (const work of group.works) {
        if (work.id !== keepId && !work.isRoot && !work.offline) {
          items.push({ rjId: group.rjId, keepId, sourceId: work.id, sourcePath: work.path });
        }
      }
    }
    if (!items.length) return;
    setConfirm({ type: 'batch-exact', items });
  };

  return (
    <div className="playlist-dialog-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <section className="playlist-dialog duplicate-dialog" role="dialog" aria-modal="true" aria-labelledby="duplicate-dialog-title">
        <header className="playlist-dialog-head">
          <span className="playlist-dialog-icon"><Copy size={19} /></span>
          <div>
            <h2 id="duplicate-dialog-title">重复作品</h2>
            <p>完全一致 {exactGroups.length} · 可合并 {mergeableCount} · 冲突 {conflictCount}{report.ignoredGroups.length ? ` · 已忽略 ${report.ignoredGroups.length}` : ''}</p>
          </div>
          {report.ignoredGroups.length > 0 && (
            <button
              type="button"
              className={`icon-button${showIgnored ? ' active' : ''}`}
              aria-label={showIgnored ? '隐藏已忽略组' : '显示已忽略组'}
              title={showIgnored ? '隐藏已忽略组' : '显示已忽略组'}
              aria-pressed={showIgnored}
              onClick={() => setShowIgnored(v => !v)}
              disabled={busy}
            >
              {showIgnored ? <Eye size={17} /> : <EyeOff size={17} />}
            </button>
          )}
          {selectedExactGroups.length > 0 && (
            <button
              type="button"
              className="button button-danger-soft duplicate-batch-btn"
              onClick={openBatchExactConfirm}
              disabled={busy}
              aria-label={`清理 ${selectedExactGroups.length} 组完全一致副本`}
              title={`将勾选的 ${selectedExactGroups.length} 组完全一致多余副本移入回收站`}
            >
              <Trash2 size={14} /><span>{selectedExactGroups.length}</span>
            </button>
          )}
          <button type="button" className="icon-button" aria-label="关闭" onClick={onClose} disabled={busy}><X size={19} /></button>
        </header>

        <div className="playlist-dialog-content duplicate-dialog-body">
          {error && <p className="playlist-dialog-error" role="alert">{error}</p>}

          {confirm && (
            <div className="duplicate-confirm-box" role="alertdialog" aria-label="确认操作">
              <strong>
                {confirm.type === 'batch-exact'
                  ? `确认将以下 ${confirm.items.length} 个重复目录移入回收站`
                  : confirm.action === 'merge' && confirm.addFiles.length > 0
                    ? `确认增量合并 ${confirm.addFiles.length} 个文件，并将以下目录移入回收站`
                    : '确认将以下目录移入回收站'}
              </strong>
              <ul className="duplicate-confirm-paths">
                {confirm.type === 'batch-exact'
                  ? confirm.items.map(item => <li key={item.sourceId}><span>{item.rjId}</span><code>{item.sourcePath}</code></li>)
                  : <li><span>{confirm.rjId}</span><code>{confirm.sourcePath}</code></li>}
              </ul>
              {confirm.type === 'single' && confirm.action === 'merge' && confirm.addFiles.length > 0 && (
                <div className="duplicate-add-files">
                  {confirm.addFiles.slice(0, 8).map(file => <code key={file}>{file}</code>)}
                  {confirm.addFiles.length > 8 && <span>…共 {confirm.addFiles.length} 个</span>}
                </div>
              )}
              <label className="organizer-check">
                <input type="checkbox" checked={migrateRefs} onChange={e => setMigrateRefs(e.target.checked)} disabled={busy} />
                <span>迁移收藏、播放列表与播放进度</span>
              </label>
              <div className="duplicate-confirm-actions">
                <button type="button" className="icon-button" aria-label="取消" title="取消" onClick={() => setConfirm(null)} disabled={busy}><X size={16} /></button>
                <button type="button" className="button button-primary" onClick={() => void executeConfirm()} disabled={busy} aria-label="确认执行">
                  {busy ? <RefreshCw size={14} className="spinning" /> : <Check size={14} />}
                </button>
              </div>
            </div>
          )}

          {visibleGroups.length === 0 ? (
            <p className="playlist-dialog-empty">当前没有需要处理的重复编号作品。</p>
          ) : (
            <div className="duplicate-group-list">
              {visibleGroups.map(group => {
                const keepId = keepers[group.rjId] || group.recommendedKeepId;
                const sources = group.works.filter(w => w.id !== keepId);
                return (
                  <article key={group.rjId} className={`duplicate-group is-${group.kind}${group.ignored ? ' is-ignored' : ''}${focusRjId === group.rjId ? ' is-focused' : ''}`}>
                    <div className="duplicate-group-head">
                      {!group.ignored && group.kind === 'exact' && (
                        <input
                          type="checkbox"
                          className="duplicate-group-check"
                          aria-label={`选择清理 ${group.rjId}`}
                          checked={checkedExact.has(group.rjId)}
                          disabled={busy || group.works.filter(w => w.id !== keepId && (w.isRoot || w.offline)).length > 0}
                          onChange={() => setCheckedExact(prev => {
                            const next = new Set(prev);
                            if (next.has(group.rjId)) next.delete(group.rjId);
                            else next.add(group.rjId);
                            return next;
                          })}
                        />
                      )}
                      <span className="organize-badge duplicate-rj">{group.rjId}</span>
                      <span className={`duplicate-kind is-${group.kind}`}>{KIND_LABELS[group.kind]}</span>
                      <span className="duplicate-group-spacer" />
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={group.ignored ? '取消忽略此组' : '保留多版本并忽略提醒'}
                        title={group.ignored ? '取消忽略此组' : '保留多版本并忽略提醒'}
                        disabled={busy}
                        onClick={() => void toggleIgnore(group)}
                      >
                        {group.ignored ? <Eye size={15} /> : <EyeOff size={15} />}
                      </button>
                    </div>

                    <div className="duplicate-copies">
                      {group.works.map(work => {
                        const isKeep = work.id === keepId;
                        const pair = isKeep ? null : pairFor(group, keepId, work.id);
                        return (
                          <div key={work.id} className={`duplicate-copy-row${isKeep ? ' is-keep' : ''}`}>
                            <button
                              type="button"
                              className={`duplicate-keep-btn${isKeep ? ' active' : ''}`}
                              aria-label={isKeep ? '当前保留项' : `设为保留：${work.title}`}
                              title={isKeep ? '保留' : '设为保留'}
                              aria-pressed={isKeep}
                              disabled={busy || work.offline}
                              onClick={() => void selectKeeper(group, work.id)}
                            >
                              {isKeep ? <Check size={14} /> : null}
                            </button>
                            <div className="duplicate-copy-main">
                              <div className="duplicate-copy-title">
                                <strong>{work.title}</strong>
                                {work.favorite && <Heart size={12} fill="currentColor" className="duplicate-ref-icon" aria-label="已收藏" />}
                                {work.playlistNames.length > 0 && <span className="organize-badge" title={work.playlistNames.join('、')}><ListMusic size={11} />{work.playlistNames.length}</span>}
                                {work.metadataStatus === 'synced' && <span className="organize-badge">已匹配</span>}
                                {work.isRoot && <span className="organize-badge">根目录</span>}
                                {work.offline && <span className="organize-badge is-warn">离线</span>}
                              </div>
                              <small className="duplicate-copy-path" title={work.path}>{work.path}</small>
                              <div className="duplicate-copy-stats">
                                <span>{work.formats.join(' / ') || '无'}</span>
                                {work.audioCount > 0 && <span>{work.audioCount} 轨</span>}
                                {work.videoCount > 0 && <span>{work.videoCount} 视频</span>}
                                {work.subtitleCount > 0 && <span>{work.subtitleCount} 字幕</span>}
                                <span>{formatBytes(work.totalBytes)}</span>
                              </div>
                              {!isKeep && pair && (
                                <div className={`duplicate-preview-line is-${pair.kind}`}>
                                  <span>{pair.reason}</span>
                                  {pair.addFiles.length > 0 && (
                                    <span className="duplicate-preview-files" title={pair.addFiles.join('\n')}>
                                      （+{pair.addFiles.slice(0, 2).join(', ')}{pair.addFiles.length > 2 ? '…' : ''}）
                                    </span>
                                  )}
                                  {pair.conflictFiles.length > 0 && (
                                    <span className="duplicate-preview-files" title={pair.conflictFiles.join('\n')}>
                                      （{pair.conflictFiles.slice(0, 2).join(', ')}{pair.conflictFiles.length > 2 ? '…' : ''}）
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                            <div className="duplicate-copy-actions">
                              <button
                                type="button"
                                className="icon-button"
                                aria-label="在资源管理器中打开"
                                title="在资源管理器中打开"
                                disabled={busy || work.offline}
                                onClick={() => void api.showInFolder(work.id).catch(err => setError(formatIpcError(err)))}
                              >
                                <FolderOpen size={15} />
                              </button>
                              {!isKeep && pair && pair.kind === 'mergeable' && pair.addFiles.length > 0 && !work.isRoot && (
                                <button
                                  type="button"
                                  className="icon-button duplicate-merge-btn"
                                  aria-label={`增量合并 ${pair.addFiles.length} 个文件并移走副本`}
                                  title={`增量合并 ${pair.addFiles.length} 个文件并移走副本`}
                                  disabled={busy || work.offline}
                                  onClick={() => setConfirm({
                                    type: 'single',
                                    action: 'merge',
                                    rjId: group.rjId,
                                    keepId,
                                    sourceId: work.id,
                                    sourcePath: work.path,
                                    addFiles: pair.addFiles,
                                    kind: pair.kind,
                                  })}
                                >
                                  <GitMerge size={15} />
                                </button>
                              )}
                              {!isKeep && !work.isRoot && !pair?.reason?.includes('包含关系') && (
                                <button
                                  type="button"
                                  className="icon-button duplicate-trash-btn"
                                  aria-label="移入回收站"
                                  title="移入回收站"
                                  disabled={busy || work.offline}
                                  onClick={() => setConfirm({
                                    type: 'single',
                                    action: 'trash',
                                    rjId: group.rjId,
                                    keepId,
                                    sourceId: work.id,
                                    sourcePath: work.path,
                                    addFiles: [],
                                    kind: pair?.kind || 'conflict',
                                  })}
                                >
                                  <Trash2 size={15} />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {sources.length > 0 && group.kind === 'conflict' && !group.ignored && (
                      <div className="duplicate-group-hint">请先确认保留项或打开目录核对后再清理</div>
                    )}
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
