'use strict';

// 保护从加载到推理结束的整个区间。释放已经开始时，新任务等待旧进程退出。
class InferenceLifecycle {
  constructor() {
    this.active = 0;
    this.closing = null;
  }

  async run(operation) {
    this.active += 1;
    try {
      while (this.closing) await this.closing;
      return await operation();
    } finally {
      this.active -= 1;
    }
  }

  async release(operation, { onlyIfIdle = false } = {}) {
    while (this.closing) await this.closing;
    if (onlyIfIdle && this.active > 0) return false;
    this.closing = Promise.resolve().then(operation);
    try {
      return await this.closing;
    } finally {
      this.closing = null;
    }
  }
}

// child.killed 只表示已发送信号，进程实际退出前仍可能占有显存。
async function waitForChildExit(child) {
  if (!child?.pid || child.exitCode != null || child.signalCode != null) return;
  await new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      resolve();
    };
    let timer = setTimeout(() => {
      timer = setTimeout(() => {
        child.off('exit', finish);
        reject(new Error('等待本地字幕引擎退出超时。'));
      }, 1500);
      timer.unref?.();
      try { child.kill('SIGKILL'); } catch { /* 等待退出通知或超时 */ }
    }, 1500);
    timer.unref?.();
    child.once('exit', finish);
  });
}

module.exports = { InferenceLifecycle, waitForChildExit };
