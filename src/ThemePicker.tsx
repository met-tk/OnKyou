import type { CSSProperties } from 'react';
import { Check } from 'lucide-react';
import type { Settings } from './types';

const themes: { id: Settings['theme']; name: string; base: string; rail: string; surface: string; accent: string }[] = [
  { id: 'dark-pink', name: '暗粉', base: '#1c161d', rail: '#171119', surface: '#342632', accent: '#e9b0cd' },
  { id: 'dark-blue', name: '夜蓝', base: '#161b25', rail: '#111722', surface: '#283344', accent: '#b5c9e8' },
  { id: 'dark-green', name: '墨绿', base: '#111b18', rail: '#0c1512', surface: '#1d2d25', accent: '#bedbc4' },
  { id: 'light-pink', name: '亮粉', base: '#fbf6f8', rail: '#f4eaf0', surface: '#f1e3eb', accent: '#925372' },
  { id: 'light-blue', name: '雾蓝', base: '#f5f8fb', rail: '#eaf0f6', surface: '#e4edf7', accent: '#456988' },
  { id: 'light-ivory', name: '米白', base: '#faf8f1', rail: '#f0ede3', surface: '#ece8d9', accent: '#536a55' },
];

export default function ThemePicker({ value, onChange }: { value: Settings['theme']; onChange: (theme: Settings['theme']) => void }) {
  return <div className="theme-groups">
    {(['深色', '浅色'] as const).map((label, group) => <div className="theme-group" key={label}>
      <span className="theme-group-label">{label}</span>
      <div className="theme-options">
        {themes.slice(group * 3, group * 3 + 3).map(theme => <button
          key={theme.id}
          type="button"
          className={`theme-choice ${value === theme.id ? 'selected' : ''}`}
          aria-label={`${theme.name}主题`}
          aria-pressed={value === theme.id}
          onClick={() => onChange(theme.id)}
          style={{ '--preview-bg': theme.base, '--preview-rail': theme.rail, '--preview-surface': theme.surface, '--preview-accent': theme.accent } as CSSProperties}
        >
          <span className="theme-preview" aria-hidden="true"><span className="theme-preview-rail" /><span className="theme-preview-card" /><span className="theme-preview-action" /></span>
          <span className="theme-choice-label">{theme.name}<Check className="theme-choice-check" size={14} aria-hidden="true" /></span>
        </button>)}
      </div>
    </div>)}
  </div>;
}
