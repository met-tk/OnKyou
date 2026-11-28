import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

interface SelectMenuProps {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  className?: string;
  disabled?: boolean;
}

export default function SelectMenu({ label, value, options, onChange, className = '', disabled = false }: SelectMenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  const focusItem = (index: number) => root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')[index]?.focus();
  return <div className={`select-menu ${className}`} ref={root} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <button ref={trigger} type="button" className="select-trigger" aria-label={label} aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)} onKeyDown={event => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true); requestAnimationFrame(() => focusItem(event.key === 'ArrowDown' ? 0 : options.length - 1)); }
    }}><span>{options.find(option => option.value === value)?.label || value}</span><ChevronDown size={14} /></button>
    {open && <div className="select-popover" role="menu" aria-label={label} onKeyDown={event => {
      const items = [...(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') || [])];
      const index = items.findIndex(item => item === document.activeElement);
      if (event.key === 'Escape') { event.preventDefault(); setOpen(false); trigger.current?.focus(); }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); focusItem((index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length); }
      if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); focusItem(event.key === 'Home' ? 0 : items.length - 1); }
    }}>{options.map(option => <button type="button" key={option.value} role="menuitemradio" aria-checked={option.value === value} className={option.value === value ? 'selected' : ''} onClick={() => { onChange(option.value); setOpen(false); trigger.current?.focus(); }}><span>{option.label}</span>{option.value === value && <Check size={14} />}</button>)}</div>}
  </div>;
}
