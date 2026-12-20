import { useEffect, useRef } from 'react';
import { ArrowUpRight, Download, EyeOff, RefreshCw, X } from 'lucide-react';
import type { UpdateState } from './types';
import { formatIpcError } from './defaults';
import { formatUpdateSize as formatBytes, isUpdating, releaseNotes, updateError } from '../shared/updates';

interface UpdateDialogProps {
  state: UpdateState;
  onStart: () => void;
  onCancel: () => void;
  onOpenRelease: () => void;
  onIgnore: (version: string) => void;
  onClose: () => void;
}

const modeLabel = (mode: UpdateState['mode']) => (
  mode === 'installed' ? '安装版' : mode === 'portable' ? '便携版' : '开发版'
);

interface UpdateSettingsProps {
  state: UpdateState | null;
  version: string;
  checkError: string;
  autoCheck: boolean;
  onToggle: () => void;
  onCheck: () => void;
  onView: () => void;
}

export function UpdateSettings({ state, version, checkError, autoCheck, onToggle, onCheck, onView }: UpdateSettingsProps) {
  const checking = state?.phase === 'checking';
  const error = checkError || (state?.phase === 'error' ? updateError(formatIpcError(state.error)) : '');
  return (
    <section aria-labelledby="settings-updates">
      <h2 id="settings-updates">应用更新</h2>
      <div className="setting-row update-version-row">
        <div>
          <h3>当前版本 v{state?.currentVersion || version}{state && ` · ${modeLabel(state.mode)}`}</h3>
          <div role="status" className="update-status">
            {error && <p className="error-text">{error}</p>}
            {checking ? '正在检查更新…' : state?.update ? (
              <button type="button" className="text-button" onClick={onView}>
                查看新版 v{state.update.latestVersion}
              </button>
            ) : !error && (state?.phase === 'up-to-date' ? '当前已是最新版本' : 'GitHub Releases')}
          </div>
        </div>
        <button type="button" className="button" disabled={checking || isUpdating(state?.phase)} onClick={onCheck}>
          <RefreshCw size={15} className={checking ? 'spinning' : ''} />检查更新
        </button>
      </div>
      <div className="setting-row">
        <div><h3>自动检查更新</h3><p>启动时和使用期间每 6 小时检查一次，直连受阻时自动回退至多源校验镜像（动态节点参考 MirrorHub）。</p></div>
        <button type="button" role="switch" className={`toggle-switch ${autoCheck ? 'is-on' : ''}`}
          aria-checked={autoCheck} aria-label="自动检查更新" onClick={onToggle}>
          <span className="toggle-thumb" />
        </button>
      </div>
    </section>
  );
}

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
  const busy = isUpdating(state.phase) || state.phase === 'checking';
  const applying = ['verifying', 'extracting', 'installing'].includes(state.phase);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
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
      <section ref={dialogRef} tabIndex={-1} className="playlist-dialog update-dialog" role="dialog" aria-modal="true" aria-labelledby="update-dialog-title">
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
            {releaseNotes(info.notes, info.latestVersion).map((line, idx) => (
              <p key={idx}>{line}</p>
            ))}
          </div>

          {!busy && info.canAutoUpdate && (
            <p className="update-hint">下载并校验后，音境会自动重启并完成更新。</p>
          )}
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
              {updateError(formatIpcError(state.error))}
            </p>
          )}

          <div className="update-dialog-actions">
            <div className="update-secondary-actions">
              <button type="button" className="icon-button" aria-label="在浏览器查看发布页" title="在浏览器查看发布页" onClick={onOpenRelease}>
                <ArrowUpRight size={18} />
              </button>
              <button type="button" className="icon-button" aria-label="忽略此版本" title="忽略此版本"
                disabled={busy} onClick={() => onIgnore(info.latestVersion)}>
                <EyeOff size={18} />
              </button>
            </div>
            <div className="update-secondary-actions">
              {!busy && <button type="button" className="button button-quiet" onClick={onClose}>稍后</button>}
              {state.phase === 'downloading' ? (
                <button type="button" className="button danger" onClick={onCancel}><X size={16} />取消下载</button>
              ) : busy ? (
                <button type="button" className="button" disabled><RefreshCw size={16} className="spinning" />{applying ? '正在更新' : '正在检查'}</button>
              ) : info.canAutoUpdate ? (
                <button type="button" className="button button-primary" onClick={onStart}>
                  <Download size={16} />{state.phase === 'error' ? '重试更新' : '立即更新'}
                </button>
              ) : (
                <button type="button" className="button button-primary" onClick={onOpenRelease}>
                  <ArrowUpRight size={16} />前往 GitHub 下载
                </button>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
