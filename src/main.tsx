import React from 'react';
import { createRoot } from 'react-dom/client';

const isDesktopLyricsWindow = window.location.hash === '#desktop-lyrics';

if (isDesktopLyricsWindow) {
  document.documentElement.classList.add('is-desktop-lyrics');
}

class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { error: string }> {
  state = { error: '' };
  static getDerivedStateFromError(error: Error) { return { error: error.message }; }
  render() { return this.state.error ? <div className="fatal-error"><h1>界面遇到了问题</h1><p>{this.state.error}</p><button onClick={() => location.reload()}>重新打开</button></div> : this.props.children; }
}

async function mount() {
  if (isDesktopLyricsWindow) {
    await import('./desktop-lyrics.css');
    const { default: DesktopLyrics } = await import('./DesktopLyrics');
    createRoot(document.getElementById('root')!).render(<ErrorBoundary><DesktopLyrics /></ErrorBoundary>);
    return;
  }
  await import('./styles.css');
  const { default: App } = await import('./App');
  createRoot(document.getElementById('root')!).render(<ErrorBoundary><App /></ErrorBoundary>);
}

void mount();
