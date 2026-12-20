import { Download, ExternalLink, EyeOff, RefreshCw, X } from 'lucide-react';
import type { MobileUpdateState } from './api';
import { formatUpdateSize as formatBytes, isUpdating, releaseNotes, updateError } from '../../shared/updates';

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

interface UpdateSettingsProps {
  state: MobileUpdateState | null;
  version: string;
  checkError: string;
  autoCheck: boolean;
  onToggle: () => void;
  onCheck: () => void;
  onView: () => void;
}

export function UpdateSettings({ state, version, checkError, autoCheck, onToggle, onCheck, onView }: UpdateSettingsProps) {
  const checking = state?.phase === 'checking';
  const error = checkError || (state?.phase === 'error' ? updateError(state.error) : '');
  return (
    <section className="settings-group" aria-labelledby="settings-updates">
      <div className="settings-heading"><Download size={18} /><h2 id="settings-updates">应用更新</h2></div>
      <div className="setting-row update-version-row">
        <div>
          当前版本 v{state?.currentVersion || version}
          <div className="mobile-update-status" role="status">
            {error && <small>{error}</small>}
            {checking ? '正在检查更新…' : state?.update ? (
              <button type="button" onClick={onView}>查看新版 v{state.update.latestVersion}</button>
            ) : !error && (state?.phase === 'up-to-date' ? '当前已是最新版本' : 'GitHub Releases')}
          </div>
        </div>
        <button type="button" className="mobile-update-button" disabled={checking || isUpdating(state?.phase)} onClick={onCheck}>
          <RefreshCw size={16} className={checking ? 'spin' : ''} />检查更新
        </button>
      </div>
      <div className="setting-row update-version-row">
        <div>自动检查更新<span className="mobile-update-status">启动时每 6 小时检查一次，直连受阻时自动走多源镜像（参考 MirrorHub）</span></div>
        <button type="button" role="switch" className="mobile-update-switch" aria-label="自动检查更新"
          aria-checked={autoCheck} onClick={onToggle}><span /></button>
      </div>
    </section>
  );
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

  const busy = isUpdating(state.phase);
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
            {releaseNotes(info.notes, info.latestVersion).map((line, idx) => (
              <p key={idx}>{line}</p>
            ))}
          </div>

          {!busy && (
            <p className="mobile-update-hint">
              {state.readyToInstall ? '安装包已校验，可继续安装。' : '下载并校验后，请在系统提示中确认安装。'}
              如需授权，请允许音境安装应用后返回。
            </p>
          )}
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
            <p className="error-box" role="alert">{updateError(actionError || state.error)}</p>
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

            <div className="mobile-update-secondary">
              {!busy && <button type="button" className="mobile-update-later" onClick={onClose}>稍后</button>}
              {state.phase === 'downloading' || state.phase === 'verifying' ? (
                <button type="button" className="mobile-update-button danger" onClick={onCancel}>
                  <X size={16} />{state.phase === 'verifying' ? '取消校验' : '取消下载'}
                </button>
              ) : busy ? (
                <button type="button" className="mobile-update-button" disabled><RefreshCw size={16} className="spin" />准备安装</button>
              ) : (
                <button type="button" className="mobile-update-button primary" onClick={onStart}>
                  <Download size={16} />{state.readyToInstall ? '继续安装' : state.phase === 'error' ? '重试更新' : '立即更新'}
                </button>
              )}
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}

export default UpdateSheet;
