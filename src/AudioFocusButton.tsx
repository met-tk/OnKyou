import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, RotateCcw } from 'lucide-react';
import type { AudioFocusState, LibraryAPI } from './types';

interface Props {
  api: LibraryAPI | null;
  notify(message: unknown): void;
}

export default function AudioFocusButton({ api, notify }: Props) {
  const [state, setState] = useState<AudioFocusState | null>(null);
  const [pending, setPending] = useState(false);
  const settledEvents = useRef(0);

  useEffect(() => {
    if (!api?.getAudioFocus || !api.setAudioFocus || !api.onAudioFocusChanged) return;
    // Subscribe first. A delayed initial snapshot must never undo a newer event.
    let awaitingSnapshot = true;
    const unsubscribe = api.onAudioFocusChanged(next => {
      awaitingSnapshot = false;
      if (!next.busy) settledEvents.current++;
      setState(next);
    });
    void api.getAudioFocus().then(initial => {
      if (awaitingSnapshot) setState(initial);
    }).catch(error => {
      if (awaitingSnapshot) notify(error);
    });
    return () => { awaitingSnapshot = false; unsubscribe(); };
  }, [api, notify]);

  useEffect(() => {
    if (state?.error) notify(state.error);
  }, [state, notify]);

  useEffect(() => {
    if (!state?.restorePending || state.busy || !api?.setAudioFocus || !navigator.mediaDevices) return;
    const devices = navigator.mediaDevices;
    const retry = () => { void api.setAudioFocus?.(false).catch(notify); };
    devices.addEventListener('devicechange', retry);
    return () => devices.removeEventListener('devicechange', retry);
  }, [api, state, notify]);

  if (!state?.supported) return null;
  const busy = pending || state.busy;
  const retry = state.restorePending;
  const hint = retry ? '重试恢复声音' : state.enabled ? '关闭专注模式，恢复其他应用原有声音' : '开启专注模式，静音其他应用';
  const toggle = async () => {
    if (busy || !api?.setAudioFocus) return;
    const before = settledEvents.current;
    setPending(true);
    try {
      const next = await api.setAudioFocus(!retry && !state.enabled);
      if (before === settledEvents.current) setState(next);
    } catch (error) {
      if (before === settledEvents.current) setState({ ...state, busy: false, error: undefined });
      notify(error);
    } finally {
      setPending(false);
    }
  };

  return <button
    type="button"
    className={retry ? 'icon-button audio-focus restore-pending' : 'icon-button audio-focus'}
    aria-label={retry ? '重试恢复声音' : '专注模式'}
    aria-description={retry ? undefined : hint}
    aria-pressed={retry ? undefined : state.enabled}
    aria-busy={busy}
    title={busy ? '正在切换专注模式…' : hint}
    disabled={busy}
    onClick={toggle}
  >
    {busy ? <LoaderCircle className="spinning" size={18} aria-hidden="true" /> :
      retry ? <RotateCcw size={18} aria-hidden="true" /> :
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 8V5a2 2 0 0 1 2-2h3m8 0h3a2 2 0 0 1 2 2v3m0 8v3a2 2 0 0 1-2 2h-3m-8 0H5a2 2 0 0 1-2-2v-3" />
        <path d="M8 10v4m4-7v10m4-8v6" />
      </svg>}
  </button>;
}
