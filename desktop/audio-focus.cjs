'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { plainPath } = require('./storage.cjs');

const restoreWarning = '部分声音尚未恢复。请接回播放设备、重新打开原应用后重试，或检查 Windows 音量混合器。';

function describeFailure(reason) {
  if (reason === 'timeout') return '专注模式响应超时，已停止。';
  if (reason === 'missing') return '找不到专注模式组件，请重新安装完整的音境。';
  if (reason === 'exited') return '专注模式意外中断，已停止。';
  if (reason === 'no_devices') return '未找到可用的声音输出设备。';
  if (reason === 'journal_error') return '无法保存静音状态，请检查音境数据目录是否可写。';
  if (reason === 'already_running') return '另一个音境窗口正在使用专注模式。';
  return '无法控制 Windows 音频会话，请检查播放设备并重试。';
}

// The helper owns the COM references and restores on STOP, broken pipe or parent exit.
// Only report "off" once it has finished, including any crash recovery.
function createAudioFocus({
  dataDir, packaged, testMode = false, platform = process.platform, onChange = () => {},
  launch = spawn, startupMs = 12000, stopMs = 8000,
}) {
  const supported = platform === 'win32';
  const executable = path.join(packaged ? __dirname : path.join(__dirname, '..', '.cache', 'audio-focus'), 'OnKyou.AudioFocus.exe');
  const journal = path.join(dataDir, 'audio-focus.state');
  let state = { supported, enabled: false, busy: false };
  let active = null;
  let quitting = false;
  const get = () => ({ ...state });
  function publish(next) {
    state = { supported, ...next };
    // A closing/crashed renderer must never interrupt STOP or recovery.
    try { onChange(get()); } catch (error) { console.error('无法更新专注模式按钮', error); }
    return get();
  }
  function idle(error) {
    if (fs.existsSync(journal)) return publish({ enabled: false, busy: false, restorePending: true, error: restoreWarning });
    return publish({ enabled: false, busy: false, ...(error ? { error } : {}) });
  }

  function stop(job) {
    if (job.stopping || job.recover) return job.done;
    job.stopping = true;
    clearTimeout(job.timer);
    publish({ enabled: state.enabled, busy: true });
    job.child.stdin.end('STOP\n');
    // Give COM a chance to restore normally. If it hangs, recover from the durable journal.
    job.timer = setTimeout(() => {
      job.failure = 'timeout';
      job.child.kill();
    }, stopMs);
    return job.done;
  }

  function start(recover, previousError) {
    publish({ enabled: false, busy: true });
    const args = [String(process.pid), journal];
    if (recover) args.push('--recover');
    let child;
    try {
      plainPath(journal);
      child = launch(executable, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch (error) {
      return Promise.resolve(idle(describeFailure(error.code === 'ENOENT' ? 'missing' : 'start')));
    }
    let resolveReady, resolveDone;
    const ready = new Promise(resolve => { resolveReady = resolve; });
    const done = new Promise(resolve => { resolveDone = resolve; });
    const job = { child, done, ready, recover, stopping: false, stopped: false, failure: null };
    active = job;
    job.timer = setTimeout(() => {
      job.failure = 'timeout';
      if (recover) child.kill();
      else stop(job);
    }, startupMs);
    // A child that fails to launch or exits before STOP can close its pipe first.
    child.stdin.on('error', () => {});
    child.once('error', error => { job.failure = error.code === 'ENOENT' ? 'missing' : 'start'; });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      if (line === 'READY' && !recover && !job.stopping && !job.failure) {
        clearTimeout(job.timer);
        resolveReady(publish({ enabled: true, busy: false }));
      } else if (line === 'STOPPED') {
        job.stopped = true;
      } else if (line.startsWith('ERROR ')) {
        job.failure = line.slice(6);
      }
    });
    child.once('close', code => {
      clearTimeout(job.timer);
      lines.close();
      active = null;
      const expected = code === 0 && job.stopped && (recover || job.stopping);
      const failure = job.failure || (!expected && 'exited');
      const error = failure ? describeFailure(failure) : previousError;
      // A crashed helper can leave persistent per-application mutes behind. Retry once
      // with a new process and retain the journal if an endpoint is still unplugged.
      const result = !recover && fs.existsSync(journal) && failure !== 'missing'
        ? start(true, job.stopping ? undefined : error)
        : idle(error);
      resolveReady(result);
      resolveDone(result);
    });
    return recover ? done : ready;
  }

  async function set(enabled) {
    if (typeof enabled !== 'boolean') throw new TypeError('专注模式开关必须是布尔值。');
    if (!supported || testMode || (quitting && enabled)) return get();
    if (active) {
      if (!enabled) return stop(active);
      return active.stopping || active.recover ? active.done : active.ready;
    }
    if (fs.existsSync(journal)) return start(true);
    return enabled ? start(false) : get();
  }
  return {
    get, set,
    recover: () => set(false),
    shutdown() { quitting = true; return set(false); },
  };
}

module.exports = { createAudioFocus };
