import { useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, MouseEvent } from 'react';
import { Check, FolderHeart, ListPlus, Pencil, Trash2, X } from 'lucide-react';
import type { Library, LibraryAPI, Playlist, Work } from './types';
import './playlist-dialog.css';

export interface PlaylistDialogProps {
  api: LibraryAPI;
  library: Library;
  work?: Work | null;
  workIds?: string[];
  mode: 'pick' | 'create' | 'rename' | 'delete';
  playlist?: Playlist | null;
  onClose: () => void;
  onChange: (next: Library) => void;
  onCreated?: (id: string) => void;
  onDeleted?: (id: string) => void;
  notify: (message: string) => void;
}

export default function PlaylistDialog({ api, library, work, workIds, mode, playlist, onClose, onChange, onCreated, onDeleted, notify }: PlaylistDialogProps) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState(mode === 'rename' ? playlist?.name || '' : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialogRef = useRef<HTMLElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const targets = workIds ? library.works.filter(item => workIds.includes(item.id)) : work ? [work] : [];
  const bulk = !!workIds;

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => previous?.focus();
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (creating || mode === 'create' || mode === 'rename') nameRef.current?.focus();
      else closeRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [creating, mode]);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (busy) return;
        event.preventDefault();
        event.stopPropagation();
        if (creating) { setCreating(false); setError(''); }
        else onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [busy, creating, onClose]);

  const trapTab = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Tab') return;
    const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)') || [])];
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '操作没有完成，请重试。'); }
    finally { setBusy(false); }
  };

  const create = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const next = await api.createPlaylist(name.trim());
      const known = new Set(library.playlists.map(item => item.id));
      const created = next.playlists.find(item => !known.has(item.id));
      if (!created) throw new Error('播放列表已建立，请重新打开后查看。');
      onChange(next);
      onCreated?.(created.id);
      if (targets.length) {
        const updated = await api.addWorkToPlaylist(created.id, targets.map(target => target.id));
        onChange(updated);
      }
      notify(targets.length ? `已将 ${targets.length} 部作品加入「${created.name}」` : `已创建「${created.name}」`);
      if (mode === 'pick') { setCreating(false); setName(''); }
      else onClose();
    });
  };

  const rename = (event: FormEvent) => {
    event.preventDefault();
    if (!playlist) return;
    void run(async () => {
      const next = await api.renamePlaylist(playlist.id, name.trim());
      onChange(next);
      notify('播放列表已重命名');
      onClose();
    });
  };

  const remove = () => {
    if (!playlist) return;
    void run(async () => {
      onChange(await api.deletePlaylist(playlist.id));
      onDeleted?.(playlist.id);
      notify('播放列表已删除，音声文件未受影响');
      onClose();
    });
  };

  const toggle = (target: Playlist) => {
    if (!targets.length) return;
    void run(async () => {
      if (bulk) {
        const missing = targets.filter(item => !target.workIds.includes(item.id));
        if (missing.length) {
          const updated = await api.addWorkToPlaylist(target.id, missing.map(item => item.id));
          onChange(updated);
        }
        notify(`已将 ${missing.length} 部作品加入「${target.name}」`);
      } else {
        const included = target.workIds.includes(targets[0].id);
        const next = included ? await api.removeWorkFromPlaylist(target.id, targets[0].id) : await api.addWorkToPlaylist(target.id, targets[0].id);
        onChange(next);
        notify(included ? `已从「${target.name}」移出` : `已加入「${target.name}」`);
      }
    });
  };

  const title = mode === 'pick' ? '加入播放列表' : mode === 'create' ? '新建播放列表' : mode === 'rename' ? '重命名播放列表' : '删除播放列表';
  const icon = mode === 'delete' ? <Trash2 size={20} /> : mode === 'rename' ? <Pencil size={20} /> : mode === 'create' ? <ListPlus size={20} /> : <FolderHeart size={20} />;
  const backdropClick = (event: MouseEvent<HTMLDivElement>) => { if (event.target === event.currentTarget && !busy) onClose(); };

  return <div className="playlist-dialog-backdrop" onMouseDown={backdropClick}>
    <section className="playlist-dialog" role="dialog" aria-modal="true" aria-labelledby="playlist-dialog-title" ref={dialogRef} onKeyDown={trapTab}>
      <header className="playlist-dialog-head">
        <span className="playlist-dialog-icon">{icon}</span>
        <div><h2 id="playlist-dialog-title">{title}</h2>{mode === 'pick' && (bulk ? <p>{targets.length} 部作品</p> : work && <p title={work.title}>{work.title}</p>)}</div>
        <button ref={closeRef} type="button" className="icon-button" aria-label="关闭" onClick={onClose} disabled={busy}><X size={19} /></button>
      </header>

      {mode === 'pick' && <div className="playlist-dialog-content">
        <p className="playlist-dialog-note">可加入多个列表。这里只保存作品索引，不会移动音声文件。</p>
        {!targets.length ? <p className="playlist-dialog-empty">请先选择作品。</p> : library.playlists.length ? <div className="playlist-dialog-list">
          {library.playlists.map(item => {
            const includedCount = targets.filter(target => item.workIds.includes(target.id)).length;
            const included = includedCount === targets.length;
            return <button key={item.id} type="button" role={bulk ? undefined : 'checkbox'} aria-checked={bulk ? undefined : included} className={`playlist-dialog-choice${included ? ' selected' : ''}`} disabled={busy || bulk && included} onClick={() => toggle(item)}>
              <span className="playlist-dialog-check">{included && <Check size={14} />}</span>
              <span className="playlist-dialog-choice-text"><strong>{item.name}</strong><small>{bulk ? `${includedCount} / ${targets.length} 已加入` : `${item.workIds.length} 部作品`}</small></span>
            </button>;
          })}
        </div> : <p className="playlist-dialog-empty">暂无播放列表。</p>}
        {creating ? <form className="playlist-dialog-create" onSubmit={create}>
          <label htmlFor="playlist-new-name">列表名称</label>
          <div className="playlist-dialog-create-row"><input ref={nameRef} id="playlist-new-name" value={name} onChange={event => setName(event.target.value)} maxLength={80} placeholder="例如：睡前听" disabled={busy} /><button className="button button-primary" type="submit" disabled={busy || !name.trim()}>创建并加入</button></div>
          <button className="text-button" type="button" disabled={busy} onClick={() => { setCreating(false); setError(''); }}>取消新建</button>
        </form> : <button className="playlist-dialog-add" type="button" onClick={() => { setCreating(true); setError(''); }} disabled={busy}><ListPlus size={17} />新建播放列表</button>}
      </div>}

      {(mode === 'create' || mode === 'rename') && <form className="playlist-dialog-content playlist-dialog-form" onSubmit={mode === 'create' ? create : rename}>
        <p className="playlist-dialog-note">播放列表只记录作品，原始文件始终留在原处。</p>
        <label htmlFor="playlist-name">列表名称</label>
        <input ref={nameRef} id="playlist-name" value={name} onChange={event => setName(event.target.value)} maxLength={80} placeholder="例如：睡前听" disabled={busy} />
        <div className="playlist-dialog-actions"><button className="button" type="button" disabled={busy} onClick={onClose}>取消</button><button className="button button-primary" type="submit" disabled={busy || !name.trim()}>{mode === 'create' ? '创建列表' : '保存名称'}</button></div>
      </form>}

      {mode === 'delete' && <div className="playlist-dialog-content">
        <p className="playlist-dialog-warning">确定删除「{playlist?.name}」？</p>
        <p className="playlist-dialog-note">列表及其作品索引会清除。作品仍在音声库中，原始文件不会删除。</p>
        <div className="playlist-dialog-actions"><button className="button" type="button" disabled={busy} onClick={onClose}>取消</button><button className="button playlist-dialog-danger" type="button" disabled={busy || !playlist} onClick={remove}>删除列表</button></div>
      </div>}

      {error && <p className="playlist-dialog-error" role="alert">{error}</p>}
    </section>
  </div>;
}
