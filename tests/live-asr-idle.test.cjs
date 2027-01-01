'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { LiveAsrManager } = require('../desktop/live-asr-manager.cjs');
const { LiveAsrTranslatorManager } = require('../desktop/live-asr-translator.cjs');
const { waitForChildExit } = require('../desktop/live-asr-lifecycle.cjs');

const track = { modelId: 'anime-whisper-ct2-fp16', taskId: 't1', durationSec: 10 };
const batch = {
  items: [{ id: 'cue1', text: 'おはよう' }],
  settings: { translateProvider: 'local', translateModelId: 'sakura-7b-qwen2.5-q4km' },
};

test('转录完成后关闭进程，不取消下载，正在加载或推理时不释放，下一轨等待旧进程退出', async () => {
  const loading = Promise.withResolvers();
  const running = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const closing = Promise.withResolvers();
  const exited = Promise.withResolvers();
  const calls = [];
  const backend = {
    async start() { calls.push('start'); },
    async loadModel() { calls.push('load'); await loading.promise; return { device: 'cuda' }; },
    async transcribe() { running.resolve(); return finished.promise; },
    async shutdown() { calls.push('stop'); closing.resolve(); await exited.promise; },
  };
  const manager = new LiveAsrManager({ dataDir: __dirname, backend });
  manager.setIdleUnloadMinutes(0);
  const download = new AbortController();
  manager.downloadController = download;
  assert.equal(await manager.releaseIfIdle(), false);
  const first = manager.transcribe(track);
  assert.equal(await manager.releaseIfIdle(), false);
  loading.resolve();
  await running.promise;
  assert.equal(await manager.releaseIfIdle(), false);
  finished.resolve({ segments: [] });
  await first;

  const stop = manager.releaseIfIdle();
  await closing.promise;
  const second = manager.transcribe({ ...track, taskId: 't2' });
  const duplicateStop = manager.releaseIfIdle();
  assert.deepEqual(calls, ['start', 'load', 'stop']);
  exited.resolve();
  assert.equal(await stop, true);
  assert.equal(await duplicateStop, false);
  await second;
  assert.deepEqual(calls, ['start', 'load', 'stop', 'start', 'load']);
  assert.equal(await manager.releaseIfIdle(), true);
  assert.equal(await manager.releaseIfIdle(), false);
  assert.equal(manager.sidecarState, 'stopped');
  assert.equal(manager.loadedModelId, null);
  assert.equal(manager.activeDevice, null);
  assert.equal(download.signal.aborted, false);
});

test('读取相同空闲设置不重置倒计时，普通卸载与整轨完成释放不会同时操作进程', async () => {
  const unloading = Promise.withResolvers();
  const unloaded = Promise.withResolvers();
  const calls = [];
  const backend = {
    async loadModel() { return { device: 'cuda' }; },
    async unload() { calls.push('unload'); unloading.resolve(); await unloaded.promise; },
    async shutdown() { calls.push('stop'); },
  };
  const manager = new LiveAsrManager({ dataDir: __dirname, backend });
  await manager.ensureReady(track);
  const timer = manager.idleTimer;
  assert.ok(timer);
  manager.setIdleUnloadMinutes(10);
  assert.equal(manager.idleTimer, timer);
  const unload = manager.unload();
  await unloading.promise;
  const release = manager.releaseIfIdle();
  assert.deepEqual(calls, ['unload']);
  unloaded.resolve();
  await Promise.all([unload, release]);
  assert.deepEqual(calls, ['unload', 'stop']);
  assert.equal(manager.idleTimer, null);
});

test('补译期间保护本地模型，重复释放或等待中被取消的翻译不会唤醒引擎', async () => {
  const inferring = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const closing = Promise.withResolvers();
  const exited = Promise.withResolvers();
  const calls = [];
  const backend = {
    async ensureLoaded() { calls.push('load'); return { ngl: 99 }; },
    async completeChat() { inferring.resolve(); return finished.promise; },
    async unload() { calls.push('unload'); closing.resolve(); await exited.promise; },
  };
  const manager = new LiveAsrTranslatorManager({ backend });
  assert.equal(await manager.releaseIfIdle(), false);
  const translating = manager.translateBatch(batch);
  await inferring.promise;
  assert.equal(await manager.releaseIfIdle(), false);
  finished.resolve('早上好');
  await translating;
  const timer = manager.idleTimer;
  assert.ok(timer);
  manager.setIdleUnloadMinutes(10);
  assert.equal(manager.idleTimer, timer);
  const release = manager.releaseIfIdle();
  await closing.promise;
  const controller = new AbortController();
  const cancelled = manager.translateBatch({ ...batch, signal: controller.signal });
  controller.abort();
  exited.resolve();
  assert.equal(await release, true);
  await assert.rejects(cancelled, { code: 'ABORT_ERR' });
  assert.equal(await manager.releaseIfIdle(), false);
  assert.deepEqual(calls, ['load', 'unload']);
  assert.equal(manager.loadedTranslateModelId, null);
  assert.equal(manager.translatorState, 'stopped');
  assert.equal(manager.idleTimer, null);
});

test('进程收到终止信号后仍等待 exit，已经退出的进程无需再等', async () => {
  const child = Object.assign(new EventEmitter(), { pid: 100, killed: true, exitCode: null, signalCode: null });
  let stopped = false;
  const waiting = waitForChildExit(child).then(() => { stopped = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stopped, false);
  child.signalCode = 'SIGTERM';
  child.emit('exit', null, child.signalCode);
  await waiting;
  assert.equal(stopped, true);
  await waitForChildExit(child);
  assert.equal(child.listenerCount('exit'), 0);
});

test('进程关闭异常时保留模型状态，下一次可重试释放', async () => {
  let failed = true;
  const stop = async () => { if (failed) throw new Error('关闭失败'); };
  const asr = new LiveAsrManager({
    dataDir: __dirname,
    backend: { loadModel: async () => ({ device: 'cuda' }), shutdown: stop },
  });
  const translator = new LiveAsrTranslatorManager({
    backend: { ensureLoaded: async () => ({ ngl: 99 }), completeChat: async () => '早上好', unload: stop },
  });
  await asr.ensureReady(track);
  await translator.translateBatch(batch);
  assert.equal(await asr.releaseIfIdle(), false);
  assert.equal(await translator.releaseIfIdle(), false);
  assert.equal(asr.loadedModelId, track.modelId);
  assert.equal(translator.loadedTranslateModelId, batch.settings.translateModelId);
  failed = false;
  assert.equal(await asr.releaseIfIdle(), true);
  assert.equal(await translator.releaseIfIdle(), true);
  assert.equal(asr.loadedModelId, null);
  assert.equal(translator.loadedTranslateModelId, null);
});
