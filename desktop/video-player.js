'use strict';

const params = new URLSearchParams(location.search);
const theme = params.get('theme');
document.documentElement.dataset.theme = ['dark-pink', 'dark-blue', 'dark-green', 'light-pink', 'light-blue', 'light-ivory'].includes(theme) ? theme : 'dark-pink';
const video = document.getElementById('video');
const error = document.getElementById('error');
const title = params.get('title') || '视频播放器';
const play = document.getElementById('play');
const centerPlay = document.getElementById('center-play');
const seek = document.getElementById('seek');
const time = document.getElementById('time');
const mute = document.getElementById('mute');
const volume = document.getElementById('volume');
const speed = document.getElementById('speed');
const speedMenu = document.getElementById('speed-menu');
const pip = document.getElementById('pip');
const fullscreen = document.getElementById('fullscreen');
let hideControlsTimer;
let videoClickTimer;

document.getElementById('title').textContent = title;
document.title = title;
// 在页面加载完成后再请求媒体，避免慢盘拖住主进程的 loadFile。
window.addEventListener('load', () => {
  try {
    const media = new URL(params.get('media'));
    if (media.protocol !== 'onkyou-media:' || media.hostname !== 'work') throw new Error('Invalid media URL');
    video.src = media.href;
  } catch {
    error.hidden = false;
  }
}, { once: true });

// 仅供主进程在首次显示前读取。慢盘或损坏文件不应一直阻塞开窗。
async function initialVideoAspect() {
  if (video.readyState === HTMLMediaElement.HAVE_NOTHING && !video.error && error.hidden) {
    await new Promise(resolve => {
      const finish = () => {
        clearTimeout(timeout);
        video.removeEventListener('loadedmetadata', finish);
        video.removeEventListener('error', finish);
        resolve();
      };
      const timeout = setTimeout(finish, 600);
      video.addEventListener('loadedmetadata', finish);
      video.addEventListener('error', finish);
    });
  }
  return video.videoWidth / video.videoHeight;
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return '0:00';
  const total = Math.floor(Math.max(0, seconds));
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(total % 60).padStart(2, '0')}`;
}

function updateTime() {
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const progress = duration > 0 ? Math.max(0, Math.min(1, video.currentTime / duration)) : 0;
  seek.value = String(Math.round(progress * 1000));
  seek.style.setProperty('--progress', `${progress * 100}%`);
  seek.disabled = duration <= 0;
  time.textContent = `${formatTime(video.currentTime)} / ${formatTime(duration)}`;
}

function updatePlayback() {
  const playing = !video.paused && !video.ended;
  play.querySelector('.play-icon').toggleAttribute('hidden', playing);
  play.querySelector('.pause-icon').toggleAttribute('hidden', !playing);
  play.setAttribute('aria-label', playing ? '暂停' : '播放');
  centerPlay.classList.toggle('is-playing', playing);
  centerPlay.tabIndex = playing ? -1 : 0;
  if (playing && document.activeElement === centerPlay) play.focus();
  if (!playing) document.body.classList.remove('controls-idle');
  else scheduleHide();
}

function updateVolume() {
  const muted = video.muted || video.volume === 0;
  mute.querySelector('.volume-icon').toggleAttribute('hidden', muted);
  mute.querySelector('.muted-icon').toggleAttribute('hidden', !muted);
  mute.setAttribute('aria-label', muted ? '取消静音' : '静音');
  volume.value = String(video.volume);
  volume.style.setProperty('--progress', `${video.volume * 100}%`);
}

function showControls() {
  document.body.classList.remove('controls-idle');
  scheduleHide();
}

function scheduleHide() {
  clearTimeout(hideControlsTimer);
  if (video.paused || !speedMenu.hidden) return;
  hideControlsTimer = setTimeout(() => {
    if (!document.querySelector('.controls:hover, .controls :focus-visible')) document.body.classList.add('controls-idle');
  }, 2600);
}

function togglePlayback() {
  if (video.paused || video.ended) void video.play().catch(() => {});
  else video.pause();
  showControls();
}

function closeSpeedMenu() {
  speedMenu.hidden = true;
  speed.setAttribute('aria-expanded', 'false');
  scheduleHide();
}

function toggleSpeedMenu() {
  speedMenu.hidden = !speedMenu.hidden;
  speed.setAttribute('aria-expanded', String(!speedMenu.hidden));
  showControls();
  if (!speedMenu.hidden) speedMenu.querySelector('[aria-pressed="true"]')?.focus();
}

async function toggleFullscreen() {
  if (document.fullscreenElement) await document.exitFullscreen();
  else await document.documentElement.requestFullscreen();
  showControls();
}

play.addEventListener('click', togglePlayback);
centerPlay.addEventListener('click', togglePlayback);
video.addEventListener('click', () => {
  clearTimeout(videoClickTimer);
  videoClickTimer = setTimeout(togglePlayback, 200);
});
video.addEventListener('dblclick', event => {
  clearTimeout(videoClickTimer);
  event.preventDefault();
  void toggleFullscreen().catch(() => {});
});
video.addEventListener('play', updatePlayback);
video.addEventListener('pause', updatePlayback);
video.addEventListener('ended', updatePlayback);
video.addEventListener('loadedmetadata', updateTime);
video.addEventListener('durationchange', updateTime);
video.addEventListener('timeupdate', updateTime);
video.addEventListener('loadeddata', () => { error.hidden = true; });
video.addEventListener('error', () => { error.hidden = false; showControls(); });
seek.addEventListener('input', () => {
  if (Number.isFinite(video.duration) && video.duration > 0) video.currentTime = Number(seek.value) / 1000 * video.duration;
  showControls();
});
mute.addEventListener('click', () => { video.muted = !video.muted; showControls(); });
volume.addEventListener('input', () => {
  video.volume = Number(volume.value);
  if (video.volume > 0) video.muted = false;
  showControls();
});
video.addEventListener('volumechange', updateVolume);
speed.addEventListener('click', toggleSpeedMenu);
speedMenu.addEventListener('click', event => {
  const option = event.target.closest('[data-speed]');
  if (!option) return;
  video.playbackRate = Number(option.dataset.speed);
  closeSpeedMenu();
  speed.focus();
});
video.addEventListener('ratechange', () => {
  speed.title = `播放速度，当前 ${video.playbackRate} 倍`;
  speed.setAttribute('aria-label', speed.title);
  for (const option of speedMenu.querySelectorAll('[data-speed]')) {
    option.setAttribute('aria-pressed', String(Number(option.dataset.speed) === video.playbackRate));
  }
});
document.addEventListener('pointerdown', event => {
  if (!event.target.closest('.speed-wrap')) closeSpeedMenu();
});
document.addEventListener('pointermove', showControls);
document.querySelector('.controls').addEventListener('pointerenter', showControls);
document.querySelector('.controls').addEventListener('pointerleave', scheduleHide);
document.addEventListener('focusin', showControls);
document.addEventListener('focusout', () => setTimeout(scheduleHide, 0));
document.addEventListener('fullscreenchange', () => {
  const active = Boolean(document.fullscreenElement);
  fullscreen.querySelector('.fullscreen-icon').toggleAttribute('hidden', active);
  fullscreen.querySelector('.exit-fullscreen-icon').toggleAttribute('hidden', !active);
  fullscreen.setAttribute('aria-label', active ? '退出全屏' : '全屏');
  fullscreen.title = active ? '退出全屏' : '全屏';
  fullscreen.setAttribute('aria-pressed', String(active));
});
fullscreen.addEventListener('click', () => void toggleFullscreen().catch(() => {}));

if (document.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function') {
  pip.hidden = false;
  pip.addEventListener('click', () => {
    void (document.pictureInPictureElement
      ? document.exitPictureInPicture()
      : video.requestPictureInPicture()).catch(() => {});
  });
  video.addEventListener('enterpictureinpicture', () => {
    pip.setAttribute('aria-label', '退出画中画');
    pip.title = '退出画中画';
    pip.setAttribute('aria-pressed', 'true');
  });
  video.addEventListener('leavepictureinpicture', () => {
    pip.setAttribute('aria-label', '画中画');
    pip.title = '画中画';
    pip.setAttribute('aria-pressed', 'false');
  });
}

document.addEventListener('keydown', event => {
  if (event.code === 'Escape' && !speedMenu.hidden) { closeSpeedMenu(); speed.focus(); return; }
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.code === 'KeyF' || event.code === 'F11') { event.preventDefault(); void toggleFullscreen().catch(() => {}); return; }
  if (['BUTTON', 'INPUT'].includes(event.target?.tagName)) return;
  if (event.code === 'Space') { event.preventDefault(); togglePlayback(); }
  if (event.code === 'ArrowLeft') { event.preventDefault(); video.currentTime = Math.max(0, video.currentTime - 10); showControls(); }
  if (event.code === 'ArrowRight') { event.preventDefault(); video.currentTime = Math.min(video.duration || Infinity, video.currentTime + 10); showControls(); }
  if (event.code === 'KeyM') { event.preventDefault(); video.muted = !video.muted; showControls(); }
});

updateTime();
updatePlayback();
updateVolume();
video.dispatchEvent(new Event('ratechange'));
