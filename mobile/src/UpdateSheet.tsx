import { Download, ExternalLink, EyeOff, RefreshCw, X } from 'lucide-react';
import type { MobileUpdateState } from './api';

interface UpdateSheetProps {
  open: boolean;
  state: MobileUpdateState | null;
  actionError?: string;
  onStart: () => void;
  onCancel: () => void;
  onOpenRelease: (url: string) => void;
  onIgnore: (version: string) => void;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return bytes < 1024 * 1024
    ? `${(bytes / 1024).toFixed(0)} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function UpdateSheet({
  open,
  state,
  actionError = '',
  onStart,
  onCancel,
  onOpenRelease,
  onIgnore,
  onClose,
}: UpdateSheetProps) {
  const info = state?.update;
  if (!open || !state || !info) return null;

  const busy = state.phase === 'downloading' || state.phase === 'verifying' || state.phase === 'installing';
  const progressText = state.phase === 'downloading'
    ? `正在下载 APK${state.percent !== null ? ` ${state.percent}%` : ''} · ${formatBytes(state.receivedBytes)}${state.totalBytes > 0 ? ` / ${formatBytes(state.totalBytes)}` : ''}`
    : state.phase === 'verifying'
      ? '正在校验 SHA-256 完整性…'
      : state.phase === 'installing'
        ? '正在打开系统安装程序…'
        : '';

  return (
    <div className="sheet-layer">
      <button
        type="button"
        className="playlist-backdrop"
        aria-label="关闭更新提示"
        disabled={busy}
        onClick={() => { if (!busy) onClose(); }}
      />
      <aside className="sleep-sheet update-sheet" role="dialog" aria-modal="true" aria-label="发现新版本">
        <header>
          <div className="sleep-sheet-title">
            {state.phase === 'verifying' || state.phase === 'installing'
              ? <RefreshCw size={19} className="spin" />
              : <Download size={19} />}
            <div>
              <h2>发现新版本</h2>
              <small className="update-sheet-ver">
                v{info.currentVersion} → v{info.latestVersion}
                {info.assetSize > 0 ? ` · ${formatBytes(info.assetSize)}` : ''}
              </small>
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="关闭更新提示"
            title="关闭"
            disabled={busy}
            onClick={onClose}
          >
            <X size={21} />
          </button>
        </header>

        <div className="sleep-sheet-body">
          <div className="mobile-update-notes">
            {(info.notes ? info.notes.split('\n') : [`GitHub 已发布音境 Android v${info.latestVersion}。`]).map((line, idx) => (
              <p key={idx}>{line}</p>
            ))}
          </div>

          {busy && (
            <div className="mobile-update-progress" role="status" aria-live="polite">
              <div className="mobile-update-bar">
                <span
                  className={state.percent === null && state.phase === 'downloading' ? 'is-indeterminate' : ''}
                  style={{ width: `${state.phase === 'downloading' ? (state.percent ?? 35) : 100}%` }}
                />
              </div>
              <small>{progressText}</small>
            </div>
          )}

          {(actionError || (state.phase === 'error' && state.error)) && (
            <p className="error-box" role="alert">{actionError || state.error}</p>
          )}

          <div className="mobile-update-actions">
            <div className="mobile-update-secondary">
              <button
                type="button"
                className="icon-chip-btn wide"
                aria-label="在浏览器查看发布页"
                title="在浏览器查看发布页"
                onClick={() => onOpenRelease(info.releaseUrl)}
              >
                <ExternalLink size={17} />
              </button>
              <button
                type="button"
                className="icon-chip-btn wide"
                aria-label="忽略此版本"
                title="忽略此版本"
                disabled={busy}
                onClick={() => onIgnore(info.latestVersion)}
              >
                <EyeOff size={17} />
              </button>
            </div>

            {state.phase === 'downloading' ? (
              <button
                type="button"
                className="icon-chip-btn wide danger"
                aria-label="取消下载"
                title="取消下载"
                onClick={onCancel}
              >
                <X size={19} />
              </button>
            ) : state.phase === 'verifying' || state.phase === 'installing' ? (
              <button
                type="button"
                className="icon-pill-action"
                aria-label="正在准备安装"
                title="正在准备安装"
                disabled
              >
                <RefreshCw size={20} className="spin" />
              </button>
            ) : (
              <button
                type="button"
                className="icon-pill-action"
                aria-label="下载并安装更新"
                title="下载并安装更新"
                onClick={onStart}
              >
                <Download size={20} />
              </button>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}

export default UpdateSheet;
