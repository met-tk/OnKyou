import { useEffect, useRef } from 'react';
import { ArrowUpRight, Download, EyeOff, RefreshCw, X } from 'lucide-react';
import type { UpdateState } from './types';
import { formatIpcError } from './defaults';

interface UpdateDialogProps {
  state: UpdateState;
  onStart: () => void;
  onCancel: () => void;
  onOpenRelease: () => void;
  onIgnore: (version: string) => void;
  onClose: () => void;
}

const formatBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
};

const modeLabel = (mode: UpdateState['mode']) => (
  mode === 'installed' ? '安装版' : mode === 'portable' ? '便携版' : '开发版'
);

export default function UpdateDialog({
  state,
  onStart,
  onCancel,
  onOpenRelease,
  onIgnore,
  onClose,
}: UpdateDialogProps) {
  const info = state.update;
  const dialogRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busy = ['downloading', 'verifying', 'extracting', 'installing'].includes(state.phase);
  const applying = ['verifying', 'extracting', 'installing'].includes(state.phase);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLButtonElement>('.update-primary-icon-btn')?.focus();
    return () => {
      previous?.focus();
    };
  }, []);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onCloseRef.current();
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [busy]);

  if (!info) return null;

  const progressText = state.phase === 'downloading'
    ? `正在下载更新包${state.percent !== null ? ` ${state.percent}%` : ''} · ${formatBytes(state.receivedBytes)}${state.totalBytes > 0 ? ` / ${formatBytes(state.totalBytes)}` : ''}`
    : state.phase === 'verifying'
      ? '正在校验 SHA-256 完整性…'
      : state.phase === 'extracting'
        ? '正在解压便携版更新包…'
        : state.phase === 'installing'
          ? '正在应用更新并准备重启…'
          : '';

  return (
    <div className="playlist-dialog-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <section ref={dialogRef} className="playlist-dialog update-dialog" role="dialog" aria-modal="true" aria-labelledby="update-dialog-title">
        <header className="playlist-dialog-head">
          <span className="playlist-dialog-icon">
            {applying ? <RefreshCw size={20} className="spinning" /> : <Download size={20} />}
          </span>
          <div>
            <h2 id="update-dialog-title">发现新版本</h2>
            <p className="update-dialog-meta">
              <span>v{info.currentVersion} → v{info.latestVersion}</span>
              <span className="update-mode-badge">{modeLabel(info.mode)}</span>
              {info.assetSize > 0 && <span>{formatBytes(info.assetSize)}</span>}
            </p>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="关闭更新提示"
            title="关闭"
            disabled={busy}
            onClick={onClose}
          >
            <X size={19} />
          </button>
        </header>

        <div className="playlist-dialog-content update-dialog-body">
          <div className="update-notes">
            {(info.notes ? info.notes.split('\n') : [`GitHub 已发布音境 v${info.latestVersion}。`]).map((line, idx) => (
              <p key={idx}>{line}</p>
            ))}
          </div>

          {busy && (
            <div className="update-progress-box" role="status" aria-live="polite">
              <div className="update-progress-track">
                <span
                  className={`update-progress-fill ${state.percent === null && state.phase === 'downloading' ? 'is-indeterminate' : ''}`}
                  style={{ width: `${state.phase === 'downloading' ? (state.percent ?? 35) : 100}%` }}
                />
              </div>
              <small>{progressText}</small>
            </div>
          )}

          {state.phase === 'error' && state.error && (
            <p className="playlist-dialog-error update-dialog-error" role="alert">
              {formatIpcError(state.error)}
            </p>
          )}

          <div className="update-dialog-actions">
            <div className="update-secondary-actions">
              <button
                type="button"
                className="icon-button"
                aria-label="在浏览器查看发布页"
                title="在浏览器查看发布页"
                onClick={onOpenRelease}
              >
                <ArrowUpRight size={18} />
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label="忽略此版本"
                title="忽略此版本"
                disabled={busy}
                onClick={() => onIgnore(info.latestVersion)}
              >
                <EyeOff size={18} />
              </button>
            </div>

            {info.canAutoUpdate ? (
              state.phase === 'downloading' ? (
                <button
                  type="button"
                  className="update-primary-icon-btn is-cancel"
                  aria-label="取消下载"
                  title="取消下载"
                  onClick={onCancel}
                >
                  <X size={20} />
                </button>
              ) : applying ? (
                <button
                  type="button"
                  className="update-primary-icon-btn"
                  aria-label="正在应用更新"
                  title="正在应用更新"
                  disabled
                >
                  <RefreshCw size={20} className="spinning" />
                </button>
              ) : (
                <button
                  type="button"
                  className="update-primary-icon-btn"
                  aria-label="立即下载并更新"
                  title="立即下载并更新"
                  onClick={onStart}
                >
                  <Download size={20} />
                </button>
              )
            ) : (
              <button
                type="button"
                className="update-primary-icon-btn"
                aria-label="前往 GitHub 下载"
                title="前往 GitHub 下载"
                onClick={onOpenRelease}
              >
                <ArrowUpRight size={20} />
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
