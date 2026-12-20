import { useEffect, useState } from 'react';
import { Check, ListMusic, Plus, Trash2, X } from 'lucide-react';
import type { MobilePlaylist } from './api';

interface PlaylistSheetProps {
  open: boolean;
  playlists: MobilePlaylist[];
  targetWorkIds: string[];
  busy: boolean;
  error?: string;
  onTogglePlaylist: (playlistId: string, included: boolean) => void;
  onCreatePlaylist: (name: string) => Promise<boolean> | boolean | void;
  onDeletePlaylist: (playlistId: string) => void;
  onClose: () => void;
}

export default function PlaylistSheet({
  open,
  playlists,
  targetWorkIds,
  busy,
  error = '',
  onTogglePlaylist,
  onCreatePlaylist,
  onDeletePlaylist,
  onClose,
}: PlaylistSheetProps) {
  const [newName, setNewName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  useEffect(() => {
    if (!open) {
      setConfirmDeleteId(null);
      setNewName('');
    }
  }, [open]);
  if (!open) return null;

  const isSingle = targetWorkIds.length === 1;
  const targetId = isSingle ? targetWorkIds[0] : '';
  const submitNew = async () => {
    const trimmed = newName.trim();
    if (!trimmed || busy) return;
    const ok = await onCreatePlaylist(trimmed);
    if (ok !== false) setNewName('');
  };

  return (
    <div className="sheet-layer">
      <button type="button" className="playlist-backdrop" aria-label="关闭播放列表选择" onClick={() => { setConfirmDeleteId(null); onClose(); }} />
      <section className="sleep-sheet" role="dialog" aria-modal="true" aria-label="播放列表分类">
        <header>
          <div className="sleep-sheet-title">
            <ListMusic size={19} />
            <h2>{isSingle ? '播放列表' : `批量分类（${targetWorkIds.length} 项）`}</h2>
          </div>
          <button type="button" className="icon-button" aria-label="关闭" onClick={() => { setConfirmDeleteId(null); onClose(); }}>
            <X size={21} />
          </button>
        </header>
        <div className="sleep-sheet-body">
          <div className="playlist-create-row">
            <input
              type="text"
              value={newName}
              onChange={event => setNewName(event.target.value)}
              onKeyDown={event => { if (event.key === 'Enter') void submitNew(); }}
              placeholder="新建播放列表名称"
              maxLength={64}
            />
            <button
              type="button"
              aria-label="创建播放列表"
              title="创建播放列表"
              disabled={busy || !newName.trim()}
              onClick={() => void submitNew()}
            >
              <Plus size={18} />
            </button>
          </div>
          {error && <p className="error-box" role="alert">{error}</p>}
          <div className="playlist-pick-list">
            {playlists.length ? playlists.map(list => {
              const included = isSingle
                ? list.workIds.includes(targetId)
                : targetWorkIds.every(id => list.workIds.includes(id));
              const confirming = confirmDeleteId === list.id;
              return (
                <div key={list.id} className="playlist-pick-row">
                  <button
                    type="button"
                    disabled={busy}
                    className={`playlist-item ${included ? 'selected' : ''}`}
                    onClick={() => onTogglePlaylist(list.id, included)}
                  >
                    <ListMusic size={18} />
                    <span>{list.name}</span>
                    <small>{list.workIds.length}</small>
                    {included && <Check size={17} />}
                  </button>
                  {confirming ? (
                    <div className="playlist-pick-ops">
                      <button
                        type="button"
                        className="icon-button playlist-delete-confirm"
                        aria-label={`确认删除 ${list.name}`}
                        title="确认删除"
                        disabled={busy}
                        onClick={() => { setConfirmDeleteId(null); onDeletePlaylist(list.id); }}
                      >
                        <Check size={16} />
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label="取消删除"
                        title="取消"
                        disabled={busy}
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        <X size={16} />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="icon-button playlist-pick-delete"
                      aria-label={`删除 ${list.name}`}
                      title="删除播放列表"
                      disabled={busy}
                      onClick={() => setConfirmDeleteId(list.id)}
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              );
            }) : <p className="playlist-empty">暂无播放列表</p>}
          </div>
        </div>
      </section>
    </div>
  );
}
