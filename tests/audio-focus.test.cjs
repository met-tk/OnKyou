'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const { createAudioFocus } = require('../desktop/audio-focus.cjs');

// No test in this suite touches the real Windows mixer.
function fixture(t, options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onkyou-audio-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const jobs = [], events = [];
  const focus = createAudioFocus({
    dataDir, platform: 'win32', packaged: true,
    onChange: state => events.push(state),
    launch(exe, args, opts) {
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.command = '';
      child.stdin.on('data', chunk => { child.command += chunk; });
      child.reply = message => child.stdout.write(message + '\r\n');
      child.exit = code => { child.stdout.end(); child.emit('close', code); };
      child.kill = () => { child.exit(null); return true; };
      jobs.push(Object.assign(child, { exe, args, opts }));
      return child;
    },
    ...options,
  });
  return { focus, jobs, events, journal: path.join(dataDir, 'audio-focus.state') };
}

test('focus stays off at startup and sends a single, hidden helper the expected protocol', async t => {
  const { focus, jobs, journal, events } = fixture(t);
  assert.deepEqual(await focus.recover(), { supported: true, enabled: false, busy: false });
  assert.equal(jobs.length, 0);
  await assert.rejects(focus.set('true'), TypeError);
  const first = focus.set(true), duplicate = focus.set(true);
  assert.equal(jobs.length, 1);
  const job = jobs[0];
  assert.equal(path.basename(job.exe), 'OnKyou.AudioFocus.exe');
  assert.deepEqual(job.args, [String(process.pid), journal]);
  assert.equal(job.opts.windowsHide, true);
  assert.equal(focus.get().busy, true);
  job.stdout.write('REA');
  job.reply('DY');
  assert.equal((await first).enabled, true);
  assert.deepEqual(await duplicate, focus.get());
  const closing = focus.set(false);
  assert.equal(job.command, 'STOP\n');
  assert.equal(focus.get().busy, true);
  assert.equal(focus.get().enabled, true);
  job.reply('STOPPED');
  job.exit(0);
  assert.deepEqual(await closing, { supported: true, enabled: false, busy: false });
  assert.deepEqual(events.map(e => [e.enabled, e.busy]), [[false, true], [true, false], [true, true], [false, false]]);
});

test('closing while starting cannot re-enable focus, and shutdown forbids another launch', async t => {
  const { focus, jobs, events } = fixture(t);
  const starting = focus.set(true);
  const shutdown = focus.shutdown();
  jobs[0].reply('READY');
  assert.equal(jobs[0].command, 'STOP\n');
  jobs[0].reply('STOPPED');
  jobs[0].exit(0);
  await Promise.all([starting, shutdown, focus.set(true)]);
  assert.equal(jobs.length, 1);
  assert.equal(events.some(e => e.enabled), false);
});

test('a helper crash triggers automatic recovery without reactivating focus', async t => {
  const { focus, jobs, journal } = fixture(t);
  const starting = focus.set(true);
  jobs[0].reply('READY');
  await starting;
  fs.writeFileSync(journal, 'fixture');
  jobs[0].exit(1);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].args[2], '--recover');
  assert.equal(focus.get().busy, true);
  fs.unlinkSync(journal);
  jobs[1].reply('STOPPED');
  jobs[1].exit(0);
  assert.equal(focus.get().enabled, false);
  assert.match(focus.get().error, /中断/);
});

test('unavailable output retains its journal and exposes a retry instead of a false success', async t => {
  const { focus, jobs, journal } = fixture(t);
  fs.writeFileSync(journal, 'fixture');
  const startup = focus.recover();
  assert.equal(jobs[0].args[2], '--recover');
  jobs[0].reply('ERROR restore_pending');
  jobs[0].exit(1);
  assert.equal((await startup).restorePending, true);
  assert.equal(jobs.length, 1);
  const retry = focus.set(false);
  assert.equal(jobs[1].args[2], '--recover');
  fs.unlinkSync(journal);
  jobs[1].reply('STOPPED');
  jobs[1].exit(0);
  assert.deepEqual(await retry, { supported: true, enabled: false, busy: false });
});

test('a failed launch, missing components and timeouts do not latch the control', async t => {
  const { focus, jobs } = fixture(t, { startupMs: 20, stopMs: 20 });
  const missing = focus.set(true);
  jobs[0].emit('error', Object.assign(new Error(), { code: 'ENOENT' }));
  jobs[0].exit(-1);
  assert.match((await missing).error, /找不到/);
  const result = await focus.set(true);
  assert.equal(jobs[1].command, 'STOP\n');
  assert.equal(result.busy, false);
  assert.equal(result.enabled, false);
  assert.match(result.error, /超时/);
});

test('test mode and unsupported platforms never start a real helper, even with a journal', async t => {
  for (const option of [{ testMode: true }, { platform: 'linux' }]) {
    const { focus, jobs, journal } = fixture(t, option);
    fs.writeFileSync(journal, 'fixture');
    await focus.recover();
    await focus.set(true);
    await focus.shutdown();
    assert.equal(jobs.length, 0);
    assert.equal(focus.get().enabled, false);
  }
});
