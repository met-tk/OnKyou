'use strict';

const { execFile: defaultExecFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_SHUTDOWN_DELAY_SEC = 60;
const MIN_SHUTDOWN_DELAY_SEC = 15;
const MAX_SHUTDOWN_DELAY_SEC = 600;
const SHUTDOWN_DELAY_PRESETS = Object.freeze([30, 60, 120, 300]);
const COMMAND_TIMEOUT_MS = 10_000;
const PENDING_GRACE_MS = 5_000;

function validShutdownDelaySec(value) {
  return Number.isInteger(value) && value >= MIN_SHUTDOWN_DELAY_SEC && value <= MAX_SHUTDOWN_DELAY_SEC;
}

function sanitizeShutdownDelaySec(value, fallback = DEFAULT_SHUTDOWN_DELAY_SEC) {
  if (validShutdownDelaySec(value)) return value;
  return validShutdownDelaySec(fallback) ? fallback : DEFAULT_SHUTDOWN_DELAY_SEC;
}

function validWindowsDir(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!/^[A-Za-z]:\\/.test(trimmed)) return false;
  if (trimmed.includes('\0')) return false;
  const segments = trimmed.split(/[\\/]+/);
  return !segments.includes('..');
}

function resolveWindowsShutdownBinary() {
  const roots = [];
  for (const candidateRoot of [process.env.SystemRoot, process.env.WINDIR, 'C:\\Windows']) {
    if (!validWindowsDir(candidateRoot)) continue;
    const resolved = path.win32.resolve(candidateRoot.trim());
    if (!roots.includes(resolved)) roots.push(resolved);
  }
  for (const root of roots) {
    const candidate = path.win32.join(root, 'System32', 'shutdown.exe');
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* try next root */ }
  }
  const error = new Error('未找到 Windows 系统关机程序（System32\\shutdown.exe）。');
  error.status = 500;
  throw error;
}

function extractExitCode(error) {
  if (!error || typeof error !== 'object') return null;
  if (Number.isInteger(error.code)) return error.code;
  if (Number.isInteger(error.status)) return error.status;
  return null;
}

function defaultRunShutdown(args) {
  const binary = resolveWindowsShutdownBinary();
  return new Promise((resolve, reject) => {
    defaultExecFile(binary, args, { windowsHide: true, timeout: COMMAND_TIMEOUT_MS }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

function sanitizeDeviceName(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim().slice(0, 80);
}

function createPowerController({
  platform = process.platform,
  runShutdown = defaultRunShutdown,
  now = () => Date.now(),
} = {}) {
  const supported = platform === 'win32';
  let pending = null;
  let queue = Promise.resolve();

  const enqueue = task => {
    const job = queue.catch(() => {}).then(task);
    queue = job;
    return job;
  };

  const readPending = () => {
    if (!pending) return null;
    const current = now();
    if (current >= pending.scheduledAt + PENDING_GRACE_MS) {
      pending = null;
      return null;
    }
    const remainingMs = Math.max(0, pending.scheduledAt - current);
    return {
      pending: true,
      delaySec: pending.delaySec,
      requestedAt: new Date(pending.requestedAt).toISOString(),
      scheduledAt: new Date(pending.scheduledAt).toISOString(),
      remainingSec: Math.ceil(remainingMs / 1000),
      requestedBy: pending.requestedBy,
    };
  };

  const getStatus = ({ enabled = false, delaySec = DEFAULT_SHUTDOWN_DELAY_SEC } = {}) => {
    const safeDelay = sanitizeShutdownDelaySec(delaySec);
    const active = readPending();
    if (active) {
      return {
        supported,
        enabled: Boolean(enabled),
        delaySec: safeDelay,
        ...active,
      };
    }
    return {
      supported,
      enabled: Boolean(enabled),
      delaySec: safeDelay,
      pending: false,
      requestedAt: null,
      scheduledAt: null,
      remainingSec: 0,
      requestedBy: null,
    };
  };

  const scheduleShutdown = ({ delaySec = DEFAULT_SHUTDOWN_DELAY_SEC, deviceName = '' } = {}) => enqueue(async () => {
    if (!supported) {
      const error = new Error('当前电脑系统不支持远程关机。');
      error.status = 501;
      throw error;
    }
    const safeDelay = sanitizeShutdownDelaySec(delaySec);
    const existing = readPending();
    if (existing) {
      return {
        ...existing,
        alreadyScheduled: true,
      };
    }
    const comment = `音境收到手机远程关机指令，将在 ${safeDelay} 秒后关机。`;
    try {
      await runShutdown(['/s', '/t', String(safeDelay), '/c', comment]);
    } catch (cause) {
      const code = extractExitCode(cause);
      if (code === 1190) {
        const conflict = new Error('电脑当前已有正在进行的关机计划。');
        conflict.status = 409;
        throw conflict;
      }
      const failure = new Error('电脑无法执行关机指令，请检查系统权限或电源策略。');
      failure.status = 500;
      failure.cause = cause;
      throw failure;
    }
    const requestedAt = now();
    const scheduledAt = requestedAt + safeDelay * 1000;
    const requestedBy = sanitizeDeviceName(deviceName) || null;
    pending = {
      delaySec: safeDelay,
      requestedAt,
      scheduledAt,
      requestedBy,
    };
    return {
      ...readPending(),
      alreadyScheduled: false,
    };
  });

  const cancelShutdown = () => enqueue(async () => {
    if (!supported) {
      const error = new Error('当前电脑系统不支持远程关机。');
      error.status = 501;
      throw error;
    }
    const hadPending = Boolean(readPending());
    let osCancelled = false;
    try {
      await runShutdown(['/a']);
      osCancelled = true;
    } catch (cause) {
      const code = extractExitCode(cause);
      if (code !== 1116) {
        const failure = new Error('无法取消电脑关机计划，请检查系统状态。');
        failure.status = 500;
        failure.cause = cause;
        throw failure;
      }
    }
    pending = null;
    return {
      pending: false,
      cancelled: hadPending || osCancelled,
      requestedAt: null,
      scheduledAt: null,
      remainingSec: 0,
      requestedBy: null,
    };
  });

  return {
    supported,
    getPending: readPending,
    getStatus,
    scheduleShutdown,
    cancelShutdown,
  };
}

module.exports = {
  DEFAULT_SHUTDOWN_DELAY_SEC,
  MIN_SHUTDOWN_DELAY_SEC,
  MAX_SHUTDOWN_DELAY_SEC,
  SHUTDOWN_DELAY_PRESETS,
  validShutdownDelaySec,
  sanitizeShutdownDelaySec,
  createPowerController,
};
