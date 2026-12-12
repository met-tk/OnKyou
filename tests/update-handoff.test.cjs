'use strict';

// Exercise the real Windows process handoff. Both executables are inert test
// fixtures. The "installer" writes a marker and never installs anything.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createUpdater, activeUpdateWorker } = require('../desktop/updater.cjs');

async function parent(dir, mode) {
  const { app } = require('electron');
  for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir);
  app.setAppLogsPath(dir);
  await app.whenReady();
  const dataDir = path.join(dir, 'data');
  const payload = fs.readFileSync(path.join(dir, 'fixture.exe'));
  const installed = mode !== 'portable';
  const name = 'OnKyou-1.2.4-' + (installed ? 'setup-win-x64.exe' : 'portable-win-x64.zip');
  const releases = 'https://github.com/met-tk/OnKyou/releases';
  const asset = { name, size: payload.length, digest: 'sha256:' + crypto.createHash('sha256').update(payload).digest('hex'),
    browser_download_url: releases + '/download/v1.2.4/' + name };
  let quit = false, stopped = false;
  const updater = createUpdater({
    dataDir, packaged: true, installed, currentVersion: '1.2.3', execPath: path.join(dir, 'OnKyou.exe'),
    fetch: async url => url === asset.browser_download_url ? new Response(payload) : Response.json([{
      tag_name: 'v1.2.4', html_url: releases + '/tag/v1.2.4', assets: [asset],
    }]),
    extractZip: async (_, dest) => {
      fs.mkdirSync(path.join(dest, 'resources', 'app'), { recursive: true });
      fs.writeFileSync(path.join(dest, 'resources', 'app', 'package.json'), '{"version":"1.2.4"}');
      fs.writeFileSync(path.join(dest, 'OnKyou.exe'), payload);
      fs.writeFileSync(path.join(dest, 'version.txt'), 'new');
    },
    stopBackgroundSync: async () => {
      stopped = true;
      if (mode === 'sync-busy') throw new Error('后台同步服务繁忙');
    },
    quitApp: () => { quit = true; },
  });
  await updater.checkForUpdates();
  const outcome = await updater.startUpdate();
  if (mode === 'no-worker' || mode === 'sync-busy') {
    assert.equal(outcome.phase, 'error');
    assert.match(outcome.error, mode === 'no-worker' ? /更新助手/ : /后台同步/);
    assert.equal(stopped, mode === 'sync-busy');
    assert(!quit && !activeUpdateWorker(dataDir));
  } else {
    assert.equal(outcome.phase, 'installing', outcome.error);
    assert(quit && stopped && activeUpdateWorker(dataDir));
    assert(!fs.existsSync(path.join(dir, 'installed.txt')));
  }
  fs.writeFileSync(path.join(dir, 'parent.txt'), outcome.phase);
  app.quit();
}

if (process.versions.electron) {
  parent(process.env.ONKYOU_FIXTURE, process.env.ONKYOU_FIXTURE_MODE).catch(error => {
    fs.writeFileSync(path.join(process.env.ONKYOU_FIXTURE, 'error.txt'), error.stack);
    require('electron').app.exit(1);
  });
} else {
  const test = require('node:test');
  test('Windows 更新助手在 Electron 退出后继续运行，拒绝未就绪的交接', {
    skip: process.platform !== 'win32', timeout: 90000,
  }, async () => {
    const output = path.resolve(__dirname, '..', 'test-results');
    fs.mkdirSync(output, { recursive: true });
    const root = fs.mkdtempSync(path.join(output, '更新交接 '));
    const source = path.join(root, 'Fixture.cs');
    const binary = path.join(root, 'fixture.exe');
    fs.writeFileSync(source, `using System;
using System.IO;
class Fixture {
    static int Main(string[] args) {
        var dir = Environment.GetEnvironmentVariable("ONKYOU_FIXTURE");
        var mode = Environment.GetEnvironmentVariable("ONKYOU_FIXTURE_MODE");
        if (Array.IndexOf(args, "--background") >= 0) {
            // If the updater waits for the whole process tree, no restart can happen.
            for (var i = 0; i < 400 && !File.Exists(Path.Combine(dir, "restarted.txt")); i++)
                System.Threading.Thread.Sleep(50);
            return 0;
        }
        var installing = Array.IndexOf(args, "/SILENT") >= 0;
        if (installing && mode == "installed") {
            File.WriteAllText(Path.Combine(dir, "resources", "app", "package.json"), @"{""version"":""1.2.4""}");
            System.Diagnostics.Process.Start(Path.Combine(dir, "fixture.exe"), "--background");
        }
        File.WriteAllText(Path.Combine(dir, installing ? "installed.txt" : "restarted.txt"), "ok");
        return installing && mode == "failed" ? 7 : 0;
    }
}`);
    const csc = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
    const build = spawnSync(csc, ['/nologo', '/target:winexe', '/out:' + binary, source],
      { windowsHide: true, encoding: 'utf8', env: { ...process.env, TEMP: root, TMP: root } });
    assert.equal(build.status, 0, build.stdout + build.stderr);
    for (const mode of ['installed', 'portable', 'failed', 'unchanged', 'no-worker', 'sync-busy']) {
      const dir = path.join(root, mode);
      const file = name => path.join(dir, name);
      fs.mkdirSync(file('data'), { recursive: true });
      fs.mkdirSync(file('resources/app'), { recursive: true });
      fs.writeFileSync(file('resources/app/package.json'), '{"version":"1.2.3"}');
      fs.copyFileSync(binary, file('fixture.exe'));
      if (mode !== 'no-worker') fs.copyFileSync(binary, file('OnKyou.exe'));
      fs.writeFileSync(file('version.txt'), 'old');
      fs.writeFileSync(file('data/library.json'), '{}');
      fs.writeFileSync(file('personal.txt'), 'keep');
      const env = { ...process.env, ONKYOU_FIXTURE: dir, ONKYOU_FIXTURE_MODE: mode };
      delete env.ELECTRON_RUN_AS_NODE;
      const result = spawnSync(require('electron'), [__filename, '--user-data-dir=' + dir, '--disable-gpu'],
        { cwd: dir, windowsHide: true, env, encoding: 'utf8', timeout: 25000 });
      assert.equal(result.status, 0, fs.existsSync(file('error.txt')) ? fs.readFileSync(file('error.txt'), 'utf8') : result.stderr);
      assert(fs.existsSync(file('parent.txt')));
      if (mode === 'no-worker' || mode === 'sync-busy') {
        await delay(300);
        assert(!fs.existsSync(file('installed.txt')) && !fs.existsSync(file('restarted.txt')));
        continue;
      }
      for (let i = 0; i < 150 && !fs.existsSync(file('restarted.txt')); i++) await delay(80);
      assert(fs.existsSync(file('restarted.txt')), mode + ' ' + fs.readFileSync(file('data/logs/update.log'), 'utf8'));
      assert.equal(fs.existsSync(file('installed.txt')), mode !== 'portable');
      assert.equal(fs.existsSync(file('data/updates/failed')), ['failed', 'unchanged'].includes(mode));
      if (mode === 'failed') assert.match(fs.readFileSync(file('data/updates/failed'), 'utf8'), /退出码 7/);
      if (mode === 'unchanged') assert.match(fs.readFileSync(file('data/updates/failed'), 'utf8'), /版本不一致/);
      assert.equal(fs.readFileSync(file('version.txt'), 'utf8'), mode === 'portable' ? 'new' : 'old');
      assert.equal(fs.readFileSync(file('data/library.json'), 'utf8'), '{}');
      assert.equal(fs.readFileSync(file('personal.txt'), 'utf8'), 'keep');
    }
  });
}
