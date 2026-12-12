'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const windows = process.platform === 'win32' && process.arch === 'x64';

function runNative(t, fixture) {
  const cache = path.join(root, '.cache', 'audio-focus');
  fs.mkdirSync(cache, { recursive: true });
  const dir = fs.mkdtempSync(path.join(cache, 'test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const binary = path.join(dir, 'Checks.exe');
  const run = (command, args) => {
    const result = spawnSync(command, args, {
      cwd: root, windowsHide: true, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, TEMP: dir, TMP: dir },
    });
    assert.equal(result.status, 0, result.error?.message || result.stdout + result.stderr);
    return result.stdout;
  };
  run(compiler, [
    '/nologo', '/langversion:5', '/utf8output', '/codepage:65001', '/platform:x64',
    '/main:OnKyou.Focus.' + fixture, '/out:' + binary,
    path.join(root, 'desktop', 'AudioFocus.cs'), path.join(__dirname, fixture + '.cs'),
  ]);
  t.diagnostic(run(binary, [String(process.pid)]).trim());
}

test('native focus policy, journal and restoration scenarios', { skip: !windows }, t => runNative(t, 'AudioFocusTests'));
test('isolated non-persistent Windows playback sessions', {
  skip: !windows || process.env.ONKYOU_TEST_AUDIO_SESSIONS !== '1',
}, t => runNative(t, 'AudioFocusSessionTests'));
