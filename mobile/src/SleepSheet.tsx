import { Check, Moon, X } from 'lucide-react';

interface SleepSheetProps {
  open: boolean;
  sleepMode: 'off' | 'timer' | 'track';
  sleepRemainingMs: number;
  customMinutes: string;
  onCustomMinutesChange: (value: string) => void;
  onSelect: (mode: 'off' | 'timer' | 'track', minutes?: number) => void;
  onClose: () => void;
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
  sleepMode,
  sleepRemainingMs,
  customMinutes,
  onCustomMinutesChange,
  onSelect,
  onClose,
  error,
}: SleepSheetProps) {
  if (!open) return null;

  const trimmed = customMinutes.trim();
  const parsedCustom = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
  const customValid = Number.isInteger(parsedCustom) && parsedCustom >= 1 && parsedCustom <= 240;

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
              ? `将在 ${formatSleepClock(sleepRemainingMs)} 后渐弱暂停`
              : sleepMode === 'track'
                ? '将在当前音轨播完后暂停'
                : '当前未开启定时，到时前 3 秒会自动渐弱音量'}
          </div>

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
              <span>播完当前音轨后暂停</span>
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
