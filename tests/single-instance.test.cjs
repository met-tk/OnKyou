'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { guiPipePath, acquireGuiLock } = require('../desktop/single-instance.cjs');

test('guiPipePath 在测试模式按目录隔离、在生产模式按用户统一', () => {
  const p1 = guiPipePath({ testMode: true, dataDir: 'C:\\Temp\\A' });
  const p2 = guiPipePath({ testMode: true, dataDir: 'C:\\Temp\\B' });
  assert.notEqual(p1, p2);

  const prodA = guiPipePath({ testMode: false, dataDir: 'C:\\Users\\Demo\\AppData\\Local\\OnKyou', username: 'Tester' });
  const prodB = guiPipePath({ testMode: false, dataDir: 'D:\\Portable\\OnKyou\\data', username: 'tester' });
  if (process.platform === 'win32') {
    assert.equal(prodA, prodB);
  }
});

test('acquireGuiLock 互斥、传递唤醒参数并在释放后允许重新获取', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-gui-lock-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const pipePath = guiPipePath({ testMode: true, dataDir: dir });
  const wakes = [];
  const lock1 = await acquireGuiLock({
    pipePath,
    onWake: payload => wakes.push(payload),
  });
  t.after(() => lock1.close().catch(() => {}));
  assert.equal(lock1.acquired, true);

  const lock2 = await acquireGuiLock({ pipePath, background: false });
  assert.equal(lock2.acquired, false);

  const lock3 = await acquireGuiLock({ pipePath, background: true });
  assert.equal(lock3.acquired, false);

  await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(wakes, [{ background: false }, { background: true }]);

  await lock1.close();

  const lock4 = await acquireGuiLock({ pipePath });
  t.after(() => lock4.close().catch(() => {}));
  assert.equal(lock4.acquired, true);
});
