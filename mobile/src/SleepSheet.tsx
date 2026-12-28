import { Check, Moon, Power, RefreshCw, X } from 'lucide-react';
import type { RemotePowerStatus, RemoteShutdownPhase } from './api';

interface SleepSheetProps {
  open: boolean;
  isVideo?: boolean;
  sleepMode: 'off' | 'timer' | 'track';
  sleepRemainingMs: number;
  customMinutes: string;
  onCustomMinutesChange: (value: string) => void;
  onSelect: (mode: 'off' | 'timer' | 'track', minutes?: number) => void;
  onClose: () => void;
  paired: boolean;
  shutdownPc: boolean;
  onToggleShutdownPc: (enabled: boolean) => void;
  remotePower: RemotePowerStatus | null;
  remotePowerLoading: boolean;
  remotePowerBusy: boolean;
  remoteShutdownPhase: RemoteShutdownPhase;
  remoteShutdownRemainingSec: number;
  remoteShutdownMessage: string;
  onRefreshRemotePower: () => void;
  onCancelRemoteShutdown: () => void;
  error?: string;
}

const PRESET_MINUTES = [15, 30, 45, 60, 90];

export function formatSleepClock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const totalSeconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function SleepSheet({
  open,
  isVideo = false,
  sleepMode,
  sleepRemainingMs,
  customMinutes,
  onCustomMinutesChange,
  onSelect,
  onClose,
  paired,
  shutdownPc,
  onToggleShutdownPc,
  remotePower,
  remotePowerLoading,
  remotePowerBusy,
  remoteShutdownPhase,
  remoteShutdownRemainingSec,
  remoteShutdownMessage,
  onRefreshRemotePower,
  onCancelRemoteShutdown,
  error,
}: SleepSheetProps) {
  if (!open) return null;

  const trimmed = customMinutes.trim();
  const parsedCustom = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
  const customValid = Number.isInteger(parsedCustom) && parsedCustom >= 1 && parsedCustom <= 240;

  const pendingSec = remoteShutdownPhase === 'scheduled' && remoteShutdownRemainingSec > 0
    ? remoteShutdownRemainingSec
    : (remoteShutdownPhase === 'idle' && remotePower?.pending ? remotePower.remainingSec : 0);
  const shutdownPending = remoteShutdownPhase === 'scheduled'
    || (remoteShutdownPhase === 'idle' && Boolean(remotePower?.pending));
  const canEnableShutdown = Boolean(remotePower?.reachable && remotePower.supported && remotePower.enabled);
  const toggleDisabled = remotePowerBusy || (!shutdownPc && !canEnableShutdown);

  let powerSubText = '正在读取电脑端远程关机状态…';
  if (!remotePowerLoading && remotePower) {
    if (remotePower.reachable && remotePower.supported && remotePower.enabled) {
      powerSubText = `已授权 · 延迟 ${remotePower.delaySec} 秒关机（倒计时结束后将强制关闭应用）`;
    } else if (remotePower.reachable && !remotePower.supported) {
      powerSubText = remotePower.error || '电脑端当前不支持远程关机';
    } else if (remotePower.reachable && !remotePower.enabled) {
      powerSubText = '请先在电脑「偏好设置 - 手机同步」开启允许远程关机';
    } else {
      powerSubText = remotePower.error || '暂时无法连接电脑，请确认处于同一局域网';
    }
  }

  const sleepSuffix = shutdownPc ? '并关闭电脑' : '';
  const itemUnit = isVideo ? '当前视频' : '当前音轨';

  return (
    <div className="sheet-layer">
      <button type="button" className="playlist-backdrop" aria-label="关闭睡眠定时" onClick={onClose} />
      <aside className="sleep-sheet" role="dialog" aria-modal="true" aria-label="睡眠定时">
        <header>
          <div className="sleep-sheet-title">
            <Moon size={19} />
            <h2>睡眠定时</h2>
          </div>
          <button type="button" className="icon-button" aria-label="关闭睡眠定时" onClick={onClose}>
            <X size={21} />
          </button>
        </header>

        <div className="sleep-sheet-body">
          <div className="sleep-status-banner">
            {sleepMode === 'timer'
              ? `将在 ${formatSleepClock(sleepRemainingMs)} 后暂停${sleepSuffix}`
              : sleepMode === 'track'
                ? `将在${itemUnit}播完后暂停${sleepSuffix}`
                : '当前未开启定时'}
          </div>

          {paired && shutdownPending && (
            <div className="sleep-power-alert" role="status">
              <div className="sleep-power-alert-copy">
                <Power size={16} />
                <div>
                  <strong>电脑即将关机</strong>
                  <small>{pendingSec > 0 ? `约 ${pendingSec} 秒后关机，可在倒计时结束前取消` : '正在等待电脑执行关机计划'}</small>
                </div>
              </div>
              <button
                type="button"
                className="sleep-power-cancel-btn"
                disabled={remotePowerBusy}
                onClick={onCancelRemoteShutdown}
              >
                取消关机
              </button>
            </div>
          )}

          {paired && !shutdownPending && remoteShutdownPhase === 'sending' && (
            <div className="sleep-status-banner" role="status">
              {remoteShutdownMessage || '正在向电脑发送关机指令…'}
            </div>
          )}

          {paired && !shutdownPending && remoteShutdownPhase === 'cancelled' && remoteShutdownMessage && (
            <div className="sleep-status-banner" role="status">
              {remoteShutdownMessage}
            </div>
          )}

          {paired && !shutdownPending && remoteShutdownPhase === 'error' && remoteShutdownMessage && (
            <p className="error-box" role="alert">{remoteShutdownMessage}</p>
          )}

          {paired && (
            <div className={`sleep-power-row ${shutdownPc ? 'is-active' : ''}`}>
              <div className="sleep-power-info">
                <span className="sleep-power-icon"><Power size={16} /></span>
                <div>
                  <strong>定时结束后关闭电脑</strong>
                  <small>{powerSubText}</small>
                </div>
              </div>
              <div className="sleep-power-actions">
                <button
                  type="button"
                  className="icon-button sleep-power-refresh"
                  aria-label="刷新电脑远程关机状态"
                  disabled={remotePowerLoading || remotePowerBusy}
                  onClick={onRefreshRemotePower}
                >
                  <RefreshCw size={15} className={remotePowerLoading ? 'spin' : ''} />
                </button>
                <button
                  type="button"
                  role="switch"
                  className={`sleep-toggle-switch ${shutdownPc ? 'is-on' : ''}`}
                  aria-checked={shutdownPc}
                  aria-label="定时结束后关闭电脑"
                  disabled={toggleDisabled}
                  onClick={() => onToggleShutdownPc(!shutdownPc)}
                >
                  <span className="sleep-toggle-thumb" />
                </button>
              </div>
            </div>
          )}

          <div className="sleep-presets" role="group" aria-label="快捷定时选项">
            {PRESET_MINUTES.map(minutes => (
              <button
                key={minutes}
                type="button"
                className="sleep-preset-btn"
                onClick={() => onSelect('timer', minutes)}
              >
                {minutes} 分钟
              </button>
            ))}
            <button
              type="button"
              className={`sleep-preset-btn wide ${sleepMode === 'track' ? 'selected' : ''}`}
              aria-pressed={sleepMode === 'track'}
              onClick={() => onSelect('track')}
            >
              <span>播完{itemUnit}后暂停</span>
              {sleepMode === 'track' && <Check size={16} />}
            </button>
          </div>

          <form
            className="sleep-custom-row"
            onSubmit={event => {
              event.preventDefault();
              if (customValid) onSelect('timer', parsedCustom);
            }}
          >
            <label htmlFor="mobile-sleep-custom">自定义分钟（1~240）</label>
            <div className="sleep-custom-controls">
              <input
                id="mobile-sleep-custom"
                type="number"
                inputMode="numeric"
                min={1}
                max={240}
                value={customMinutes}
                onChange={event => onCustomMinutesChange(event.target.value)}
                placeholder="例如 25"
              />
              <button type="submit" disabled={!customValid}>
                开始定时
              </button>
            </div>
          </form>

          {sleepMode !== 'off' && (
            <button type="button" className="sleep-cancel-btn" onClick={() => onSelect('off')}>
              关闭定时
            </button>
          )}
          {error && <p className="error-box" role="alert">{error}</p>}
        </div>
      </aside>
    </div>
  );
}

export default SleepSheet;
