import { useEffect, useState } from 'react';
import { FileText, LoaderCircle, RotateCw, X } from 'lucide-react';
import { native, type MobileEntry } from './api';

interface TextPreviewModalProps {
  workId: string | null;
  entry: MobileEntry | null;
  onClose: () => void;
}

export default function TextPreviewModal({ workId, entry, onClose }: TextPreviewModalProps) {
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!workId || !entry) return;
    let active = true;
    setLoading(true);
    setError('');
    setContent('');
    native.localGetText({ workId, entryId: entry.id })
      .then(res => {
        if (!active) return;
        setContent(res.text);
        setLoading(false);
      })
      .catch(err => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });
    return () => { active = false; };
  }, [workId, entry?.id, reloadKey]);

  if (!workId || !entry) return null;

  return (
    <div className="lightbox-overlay text-preview-overlay" role="dialog" aria-modal="true" aria-label={entry.name}>
      <header className="lightbox-bar">
        <button type="button" className="lightbox-icon" aria-label="关闭文本预览" onClick={onClose}>
          <X size={22} />
        </button>
        <div className="lightbox-title">
          <span><FileText size={14} style={{ verticalAlign: '-2px', marginRight: 6 }} />{entry.name}</span>
          <span>{entry.extension.replace('.', '').toUpperCase() || 'TEXT'}</span>
        </div>
        <button
          type="button"
          className="lightbox-icon"
          aria-label="重新加载"
          disabled={loading}
          onClick={() => setReloadKey(k => k + 1)}
        >
          <RotateCw size={18} />
        </button>
      </header>
      <div className="text-preview-body">
        {loading && <div className="loading-state"><LoaderCircle className="spin" size={24} /></div>}
        {!loading && error && (
          <div className="inline-error" role="alert">
            <span>{error}</span>
            <button type="button" aria-label="重试" onClick={() => setReloadKey(k => k + 1)}>
              <RotateCw size={16} />
            </button>
          </div>
        )}
        {!loading && !error && <pre className="text-preview-pre">{content || '（空文件）'}</pre>}
      </div>
    </div>
  );
}
