import { useState } from 'react';
import { timeLabel, type Player } from './usePlayer';

interface SleepPopoverProps {
  player: Player;
  onClose: () => void;
}

const PRESETS = [0, 15, 30, 45, 60, 90];

export default function SleepPopover({ player, onClose }: SleepPopoverProps) {
  const [customMinutes, setCustomMinutes] = useState('');
  const trimmed = customMinutes.trim();
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
  const customValid = Number.isInteger(parsed) && parsed >= 1 && parsed <= 240;

  return (
    <div className="sleep-popover" role="dialog" aria-label="睡眠定时设置">
      <strong>睡眠定时</strong>
      {PRESETS.map(minutes => (
        <button
          key={minutes}
          type="button"
          className={minutes === 0 && player.sleepMode === 'off' ? 'selected' : ''}
          onClick={() => {
            player.setSleep(minutes);
            onClose();
          }}
        >
          {minutes ? `${minutes} 分钟后暂停` : '关闭定时'}
        </button>
      ))}
      <button
        type="button"
        className={player.sleepMode === 'track' ? 'selected' : ''}
        onClick={() => {
          player.setSleepTrackEnd();
          onClose();
        }}
      >
        播完当前音轨后暂停
      </button>
      <form
        className="sleep-custom-form"
        onSubmit={event => {
          event.preventDefault();
          if (!customValid) return;
          player.setSleep(parsed);
          onClose();
        }}
      >
        <input
          type="number"
          min={1}
          max={240}
          value={customMinutes}
          onChange={event => setCustomMinutes(event.target.value)}
          placeholder="自定义 1~240 分钟"
          aria-label="自定义睡眠定时分钟"
        />
        <button type="submit" disabled={!customValid}>确定</button>
      </form>
      {player.sleepMode === 'timer' && (
        <small>剩余 {timeLabel(Math.ceil(player.sleepRemainingMs / 1000))}（结束前渐弱）</small>
      )}
      {player.sleepMode === 'track' && (
        <small>将在当前音轨播完后暂停</small>
      )}
    </div>
  );
}
