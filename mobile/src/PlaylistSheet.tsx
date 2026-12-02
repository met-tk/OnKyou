import { useState } from 'react';
import { Check, ListMusic, Plus, X } from 'lucide-react';
import type { MobilePlaylist } from './api';

interface PlaylistSheetProps {
  open: boolean;
  playlists: MobilePlaylist[];
  targetWorkIds: string[];
  busy: boolean;
  onTogglePlaylist: (playlistId: string, included: boolean) => void;
  onCreatePlaylist: (name: string) => void;
  onClose: () => void;
}

export default function PlaylistSheet({
  open,
  playlists,
  targetWorkIds,
  busy,
  onTogglePlaylist,
  onCreatePlaylist,
  onClose,
}: PlaylistSheetProps) {
  const [newName, setNewName] = useState('');
  if (!open) return null;

  const isSingle = targetWorkIds.length === 1;
  const targetId = isSingle ? targetWorkIds[0] : '';
  const submitNew = () => {
    const trimmed = newName.trim();
    if (!trimmed || busy) return;
    onCreatePlaylist(trimmed);
    setNewName('');
  };

  return (
    <div className="sheet-layer">
      <button type="button" className="playlist-backdrop" aria-label="关闭播放列表选择" onClick={onClose} />
      <section className="sleep-sheet" role="dialog" aria-modal="true" aria-label="加入播放列表">
        <header>
          <div className="sleep-sheet-title">
            <ListMusic size={19} />
            <h2>{isSingle ? '加入播放列表' : `批量加入（${targetWorkIds.length} 项）`}</h2>
          </div>
          <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}>
            <X size={21} />
          </button>
        </header>
        <div className="sleep-sheet-body">
          <div className="playlist-create-row">
            <input
              type="text"
              value={newName}
              onChange={event => setNewName(event.target.value)}
              onKeyDown={event => { if (event.key === 'Enter') submitNew(); }}
              placeholder="新建播放列表名称"
              maxLength={64}
            />
            <button
              type="button"
              aria-label="创建播放列表"
              title="创建播放列表"
              disabled={busy || !newName.trim()}
              onClick={submitNew}
            >
              <Plus size={18} />
            </button>
          </div>
          <div className="playlist-pick-list">
            {playlists.length ? playlists.map(list => {
              const included = isSingle
                ? list.workIds.includes(targetId)
                : targetWorkIds.every(id => list.workIds.includes(id));
              return (
                <button
                  key={list.id}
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
              );
            }) : <p className="playlist-empty">暂无播放列表</p>}
          </div>
        </div>
      </section>
    </div>
  );
}
