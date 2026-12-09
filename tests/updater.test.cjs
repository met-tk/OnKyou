'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const { LibraryStore } = require('../desktop/library.cjs');
const {
  parseSemver,
  compareSemver,
  trustedUpdateUrl,
  trustedReleasePageUrl,
  parseSha256Sums,
  summarizeReleaseNotes,
  selectBestRelease,
  cleanupStaleUpdates,
  createUpdater,
} = require('../desktop/updater.cjs');

async function makeTempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-updater-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

const sha256Hex = buf => crypto.createHash('sha256').update(buf).digest('hex');

test('parseSemver、compareSemver、安全域名与校验清单解析边界正确', () => {
  assert.deepEqual(parseSemver('v0.15.0'), [0, 15, 0]);
  assert.deepEqual(parseSemver('1.2.3'), [1, 2, 3]);
  assert.equal(parseSemver('v0.15.0-beta.1'), null);
  assert.equal(parseSemver('invalid'), null);
  assert.equal(compareSemver('v0.16.0', '0.15.9'), 1);
  assert.equal(compareSemver('0.15.0', 'v0.15.0'), 0);
  assert.equal(compareSemver('0.14.9', '0.15.0'), -1);

  assert.equal(trustedUpdateUrl('https://api.github.com/repos/met-tk/OnKyou/releases'), 'https://api.github.com/repos/met-tk/OnKyou/releases');
  assert.equal(trustedUpdateUrl('https://objects.githubusercontent.com/file.zip'), 'https://objects.githubusercontent.com/file.zip');
  assert.throws(() => trustedUpdateUrl('http://github.com/met-tk/OnKyou/releases'), /GitHub/);
  assert.throws(() => trustedUpdateUrl('https://user:pass@github.com/a'), /GitHub/);
  assert.throws(() => trustedUpdateUrl('https://github.com.evil.example/a'), /GitHub/);

  assert.equal(trustedReleasePageUrl('https://github.com/met-tk/OnKyou/releases/tag/v0.16.0'), 'https://github.com/met-tk/OnKyou/releases/tag/v0.16.0');
  assert.throws(() => trustedReleasePageUrl('https://github.com/other/repo/releases/tag/v1.0.0'), /Releases/);

  const sumText = [
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  OnKyou-0.16.0-portable-win-x64.zip',
    'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB *OnKyou-0.16.0-setup-win-x64.exe',
  ].join('\n');
  assert.equal(parseSha256Sums(sumText, 'OnKyou-0.16.0-portable-win-x64.zip'), 'a'.repeat(64));
  assert.equal(parseSha256Sums(sumText, 'OnKyou-0.16.0-setup-win-x64.exe'), 'b'.repeat(64));
  assert.equal(parseSha256Sums(sumText, 'unknown.zip'), null);

  assert.equal(summarizeReleaseNotes('# 音境 0.16.0\n\n- 修复问题\n- 新增检查更新'), '音境 0.16.0\n- 修复问题\n- 新增检查更新');
});

test('selectBestRelease 正确匹配安装版/便携版/开发版并跳过草稿、预发布与纯手机端版本', () => {
  const releases = [
    {
      tag_name: 'v0.18.0-rc.1',
      prerelease: true,
      draft: false,
      html_url: 'https://github.com/met-tk/OnKyou/releases/tag/v0.18.0-rc.1',
      assets: [],
    },
    {
      tag_name: 'v0.17.0',
      prerelease: false,
      draft: false,
      html_url: 'https://github.com/met-tk/OnKyou/releases/tag/v0.17.0',
      assets: [
        { name: 'OnKyou-0.17.0-android-debug.apk', size: 1000, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.17.0/OnKyou-0.17.0-android-debug.apk' },
        { name: 'OnKyou-0.17.0-android-debug-SHA256.txt', size: 80, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.17.0/OnKyou-0.17.0-android-debug-SHA256.txt' },
      ],
    },
    {
      tag_name: 'v0.16.0',
      prerelease: false,
      draft: false,
      html_url: 'https://github.com/met-tk/OnKyou/releases/tag/v0.16.0',
      body: '## 更新内容\n- 自动更新',
      assets: [
        { name: 'OnKyou-0.16.0-setup-win-x64.exe', size: 2048, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-setup-win-x64.exe' },
        { name: 'OnKyou-0.16.0-portable-win-x64.zip', size: 4096, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-portable-win-x64.zip' },
        { name: 'OnKyou-0.16.0-SHA256SUMS.txt', size: 199, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-SHA256SUMS.txt' },
      ],
    },
  ];

  const installedMatch = selectBestRelease(releases, { currentVersion: '0.15.0', mode: 'installed' });
  assert.equal(installedMatch.latestVersion, '0.16.0');
  assert.equal(installedMatch.canAutoUpdate, true);
  assert.equal(installedMatch.assetName, 'OnKyou-0.16.0-setup-win-x64.exe');

  const portableMatch = selectBestRelease(releases, { currentVersion: '0.15.0', mode: 'portable' });
  assert.equal(portableMatch.latestVersion, '0.16.0');
  assert.equal(portableMatch.canAutoUpdate, true);
  assert.equal(portableMatch.assetName, 'OnKyou-0.16.0-portable-win-x64.zip');

  const devMatch = selectBestRelease(releases, { currentVersion: '0.15.0', mode: 'dev' });
  assert.equal(devMatch.latestVersion, '0.16.0');
  assert.equal(devMatch.canAutoUpdate, false);

  assert.equal(selectBestRelease(releases, { currentVersion: '0.16.0', mode: 'installed' }), null);
});

test('createUpdater 安装版流式下载、进度回调、SHA-256 校验通过后启动升级并支持残留清理', async t => {
  const dataDir = await makeTempDir(t);
  await fs.writeFile(path.join(dataDir, 'library.json'), '{"ok":true}', 'utf8');
  await fs.mkdir(path.join(dataDir, 'updates'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'updates', 'stale.tmp'), 'leftover', 'utf8');

  await cleanupStaleUpdates(dataDir);
  await assert.rejects(fs.access(path.join(dataDir, 'updates')));
  assert.equal(await fs.readFile(path.join(dataDir, 'library.json'), 'utf8'), '{"ok":true}');

  const installerBytes = Buffer.from('MZ-fake-installer-binary-payload-0160');
  const sumContent = `${sha256Hex(installerBytes)}  OnKyou-0.16.0-setup-win-x64.exe\n`;
  const states = [];
  let spawned = null;
  let quitCalled = false;

  const updater = createUpdater({
    dataDir,
    currentVersion: '0.15.0',
    packaged: true,
    installed: true,
    execPath: 'C:\\Users\\Demo\\AppData\\Local\\Programs\\OnKyou\\OnKyou.exe',
    onStateChange: s => states.push(s),
    spawnInstaller: async (scriptPath, env) => { spawned = { scriptPath, env }; },
    quitApp: () => { quitCalled = true; },
    fetch: async url => {
      if (url.includes('api.github.com')) {
        return Response.json([{
          tag_name: 'v0.16.0',
          draft: false,
          prerelease: false,
          html_url: 'https://github.com/met-tk/OnKyou/releases/tag/v0.16.0',
          body: '- 测试发布',
          assets: [
            { name: 'OnKyou-0.16.0-setup-win-x64.exe', size: installerBytes.length, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-setup-win-x64.exe' },
            { name: 'OnKyou-0.16.0-SHA256SUMS.txt', size: sumContent.length, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-SHA256SUMS.txt' },
          ],
        }]);
      }
      if (url.includes('SHA256SUMS.txt')) return new Response(sumContent);
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(installerBytes.subarray(0, 12));
          controller.enqueue(installerBytes.subarray(12));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-length': String(installerBytes.length) } });
    },
  });

  const checked = await updater.checkForUpdates();
  assert.equal(checked.phase, 'available');
  assert.equal(checked.update.latestVersion, '0.16.0');

  const finalState = await updater.startUpdate();
  assert.equal(finalState.phase, 'installing');
  assert.equal(quitCalled, true);
  assert.ok(spawned);
  assert.ok(spawned.scriptPath.endsWith('apply-update.ps1'));
  assert.equal(spawned.env.ONKYOU_UPDATER_INSTALLER, path.join(dataDir, 'updates', 'OnKyou-0.16.0-setup-win-x64.exe'));
  assert.ok(states.some(s => s.phase === 'downloading' && s.percent !== null));
  assert.ok(states.some(s => s.phase === 'verifying'));
});

test('createUpdater 哈希不匹配或取消下载时立即清空 updates 目录不留垃圾', async t => {
  const dataDir = await makeTempDir(t);
  const badPayload = Buffer.from('corrupted-payload');
  const expectedSum = `${'f'.repeat(64)}  OnKyou-0.16.0-setup-win-x64.exe\n`;

  const updater = createUpdater({
    dataDir,
    currentVersion: '0.15.0',
    packaged: true,
    installed: true,
    fetch: async url => {
      if (url.includes('api.github.com')) {
        return Response.json([{
          tag_name: 'v0.16.0',
          draft: false,
          prerelease: false,
          html_url: 'https://github.com/met-tk/OnKyou/releases/tag/v0.16.0',
          assets: [
            { name: 'OnKyou-0.16.0-setup-win-x64.exe', size: badPayload.length, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-setup-win-x64.exe' },
            { name: 'OnKyou-0.16.0-SHA256SUMS.txt', size: expectedSum.length, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-SHA256SUMS.txt' },
          ],
        }]);
      }
      if (url.includes('SHA256SUMS.txt')) return new Response(expectedSum);
      return new Response(badPayload, { status: 200, headers: { 'content-length': String(badPayload.length) } });
    },
  });

  await updater.checkForUpdates();
  const failed = await updater.startUpdate();
  assert.equal(failed.phase, 'error');
  assert.match(failed.error, /SHA-256/);
  await assert.rejects(fs.access(path.join(dataDir, 'updates')));

  let chunkGate;
  const cancelUpdater = createUpdater({
    dataDir,
    currentVersion: '0.15.0',
    packaged: true,
    installed: true,
    fetch: async (url, init) => {
      if (url.includes('api.github.com')) {
        return Response.json([{
          tag_name: 'v0.16.0',
          draft: false,
          prerelease: false,
          html_url: 'https://github.com/met-tk/OnKyou/releases/tag/v0.16.0',
          assets: [
            { name: 'OnKyou-0.16.0-setup-win-x64.exe', size: 100, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-setup-win-x64.exe' },
            { name: 'OnKyou-0.16.0-SHA256SUMS.txt', size: expectedSum.length, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-SHA256SUMS.txt' },
          ],
        }]);
      }
      if (url.includes('SHA256SUMS.txt')) return new Response(expectedSum);
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(Buffer.from('first-chunk'));
          init.signal?.addEventListener('abort', () => {
            try { controller.error(init.signal.reason || new DOMException('Aborted', 'AbortError')); } catch {}
          });
          if (chunkGate) chunkGate();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-length': '100' } });
    },
  });

  await cancelUpdater.checkForUpdates();
  const startedGate = new Promise(resolve => { chunkGate = resolve; });
  const running = cancelUpdater.startUpdate();
  await startedGate;
  const cancelledState = await cancelUpdater.cancelUpdate();
  await running;
  assert.equal(cancelledState.phase, 'available');
  assert.equal(cancelledState.error, '');
  await assert.rejects(fs.access(path.join(dataDir, 'updates')));
});

test('LibraryStore 持久化 autoCheckUpdates 与 ignoredUpdateVersion 并校验非法输入', async t => {
  const dir = await makeTempDir(t);
  const store = new LibraryStore(path.join(dir, 'data'));
  const initState = await store.init();
  assert.equal(initState.settings.autoCheckUpdates, true);
  assert.equal(initState.settings.ignoredUpdateVersion, '');

  await assert.rejects(store.saveSettings({ autoCheckUpdates: 'yes' }), /自动检查更新/);
  await assert.rejects(store.saveSettings({ ignoredUpdateVersion: 'v0.16.0' }), /忽略更新版本号/);

  const saved = await store.saveSettings({ autoCheckUpdates: false, ignoredUpdateVersion: '0.16.0' });
  assert.equal(saved.autoCheckUpdates, false);
  assert.equal(saved.ignoredUpdateVersion, '0.16.0');

  const reloaded = new LibraryStore(path.join(dir, 'data'));
  const restored = await reloaded.init();
  assert.equal(restored.settings.autoCheckUpdates, false);
  assert.equal(restored.settings.ignoredUpdateVersion, '0.16.0');
});

test('createUpdater 便携版校验版本、停守护进程、生成带两阶段回滚与 data 保护脚本', async t => {
  const dataDir = await makeTempDir(t);
  const appDir = await makeTempDir(t);
  await fs.writeFile(path.join(appDir, 'OnKyou.exe'), 'old-exe', 'utf8');
  const zipBytes = Buffer.from('PK-fake-portable-zip-0160');
  const sumContent = `${sha256Hex(zipBytes)}  OnKyou-0.16.0-portable-win-x64.zip\n`;

  let stoppedSync = false;
  let quitCalled = false;
  let spawned = null;
  let capturedScript = '';

  const updater = createUpdater({
    dataDir,
    currentVersion: '0.15.0',
    packaged: true,
    installed: false,
    execPath: path.join(appDir, 'OnKyou.exe'),
    stopBackgroundSync: async () => { stoppedSync = true; },
    quitApp: () => { quitCalled = true; },
    extractZip: async (zipPath, extractDir) => {
      assert.equal(path.basename(zipPath), 'OnKyou-0.16.0-portable-win-x64.zip');
      const root = path.join(extractDir, 'OnKyou-0.16.0-portable-win-x64');
      await fs.mkdir(path.join(root, 'resources', 'app'), { recursive: true });
      await fs.writeFile(path.join(root, 'OnKyou.exe'), 'new-exe', 'utf8');
      await fs.writeFile(path.join(root, 'resources', 'app', 'package.json'), JSON.stringify({ version: '0.16.0' }), 'utf8');
    },
    spawnInstaller: async (scriptPath, env) => {
      capturedScript = await fs.readFile(scriptPath, 'utf8');
      spawned = { scriptPath, env };
    },
    fetch: async url => {
      if (url.includes('api.github.com')) {
        return Response.json([{
          tag_name: 'v0.16.0',
          draft: false,
          prerelease: false,
          html_url: 'https://github.com/met-tk/OnKyou/releases/tag/v0.16.0',
          assets: [
            { name: 'OnKyou-0.16.0-portable-win-x64.zip', size: zipBytes.length, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-portable-win-x64.zip' },
            { name: 'OnKyou-0.16.0-SHA256SUMS.txt', size: sumContent.length, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-SHA256SUMS.txt' },
          ],
        }]);
      }
      if (url.includes('SHA256SUMS.txt')) return new Response(sumContent);
      return new Response(zipBytes, { status: 200, headers: { 'content-length': String(zipBytes.length) } });
    },
  });

  await updater.checkForUpdates();
  const doneState = await updater.startUpdate();
  assert.equal(doneState.phase, 'installing');
  assert.equal(stoppedSync, true);
  assert.equal(quitCalled, true);
  assert.ok(spawned);
  assert.ok(spawned.scriptPath.endsWith('apply-portable-update.ps1'));
  assert.equal(spawned.env.ONKYOU_UPDATER_APP_DIR, appDir);
  assert.match(capturedScript, /\$swapping = \$false/);
  assert.match(capturedScript, /if \(\$swapping\)/);
  assert.match(capturedScript, /\$_\.Name -ine "data"/);
  await assert.rejects(fs.access(path.join(dataDir, 'updates', 'OnKyou-0.16.0-portable-win-x64.zip')));
});

test('createUpdater 拦截便携版版本不匹配、非白名单重定向与超限下载并清空垃圾', async t => {
  const dataDir = await makeTempDir(t);
  const appDir = await makeTempDir(t);
  const zipBytes = Buffer.from('PK-fake-zip-mismatch');
  const sumContent = `${sha256Hex(zipBytes)}  OnKyou-0.16.0-portable-win-x64.zip\n`;

  const mismatchUpdater = createUpdater({
    dataDir,
    currentVersion: '0.15.0',
    packaged: true,
    installed: false,
    execPath: path.join(appDir, 'OnKyou.exe'),
    extractZip: async (_zip, extractDir) => {
      await fs.mkdir(path.join(extractDir, 'resources', 'app'), { recursive: true });
      await fs.writeFile(path.join(extractDir, 'OnKyou.exe'), 'new-exe', 'utf8');
      await fs.writeFile(path.join(extractDir, 'resources', 'app', 'package.json'), JSON.stringify({ version: '0.15.0' }), 'utf8');
    },
    fetch: async url => {
      if (url.includes('api.github.com')) {
        return Response.json([{
          tag_name: 'v0.16.0',
          draft: false,
          prerelease: false,
          html_url: 'https://github.com/met-tk/OnKyou/releases/tag/v0.16.0',
          assets: [
            { name: 'OnKyou-0.16.0-portable-win-x64.zip', size: zipBytes.length, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-portable-win-x64.zip' },
            { name: 'OnKyou-0.16.0-SHA256SUMS.txt', size: sumContent.length, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-SHA256SUMS.txt' },
          ],
        }]);
      }
      if (url.includes('SHA256SUMS.txt')) return new Response(sumContent);
      return new Response(zipBytes, { status: 200, headers: { 'content-length': String(zipBytes.length) } });
    },
  });

  await mismatchUpdater.checkForUpdates();
  const mismatchRes = await mismatchUpdater.startUpdate();
  assert.equal(mismatchRes.phase, 'error');
  assert.match(mismatchRes.error, /目标版本不一致/);
  await assert.rejects(fs.access(path.join(dataDir, 'updates')));

  const evilRedirectUpdater = createUpdater({
    dataDir,
    currentVersion: '0.15.0',
    packaged: true,
    installed: true,
    fetch: async url => {
      if (url.includes('api.github.com')) {
        return Response.json([{
          tag_name: 'v0.16.0',
          draft: false,
          prerelease: false,
          html_url: 'https://github.com/met-tk/OnKyou/releases/tag/v0.16.0',
          assets: [
            { name: 'OnKyou-0.16.0-setup-win-x64.exe', size: 100, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-setup-win-x64.exe' },
            { name: 'OnKyou-0.16.0-SHA256SUMS.txt', size: 100, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-SHA256SUMS.txt' },
          ],
        }]);
      }
      return new Response(null, { status: 302, headers: { Location: 'https://evil.example/payload.exe' } });
    },
  });
  await evilRedirectUpdater.checkForUpdates();
  const redirErr = await evilRedirectUpdater.startUpdate();
  assert.equal(redirErr.phase, 'error');
  assert.match(redirErr.error, /GitHub/);
  await assert.rejects(fs.access(path.join(dataDir, 'updates')));

  const externalTarget = await makeTempDir(t);
  await fs.writeFile(path.join(externalTarget, 'secret.txt'), 'nope', 'utf8');
  const symlinkUpdater = createUpdater({
    dataDir,
    currentVersion: '0.15.0',
    packaged: true,
    installed: false,
    execPath: path.join(appDir, 'OnKyou.exe'),
    extractZip: async (_zip, extractDir) => {
      await fs.mkdir(path.join(extractDir, 'resources', 'app'), { recursive: true });
      await fs.writeFile(path.join(extractDir, 'OnKyou.exe'), 'new-exe', 'utf8');
      await fs.writeFile(path.join(extractDir, 'resources', 'app', 'package.json'), JSON.stringify({ version: '0.16.0' }), 'utf8');
      await fs.symlink(externalTarget, path.join(extractDir, 'linked-dir'), 'junction');
    },
    fetch: async url => {
      if (url.includes('api.github.com')) {
        return Response.json([{
          tag_name: 'v0.16.0',
          draft: false,
          prerelease: false,
          html_url: 'https://github.com/met-tk/OnKyou/releases/tag/v0.16.0',
          assets: [
            { name: 'OnKyou-0.16.0-portable-win-x64.zip', size: zipBytes.length, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-portable-win-x64.zip' },
            { name: 'OnKyou-0.16.0-SHA256SUMS.txt', size: sumContent.length, browser_download_url: 'https://github.com/met-tk/OnKyou/releases/download/v0.16.0/OnKyou-0.16.0-SHA256SUMS.txt' },
          ],
        }]);
      }
      if (url.includes('SHA256SUMS.txt')) return new Response(sumContent);
      return new Response(zipBytes, { status: 200, headers: { 'content-length': String(zipBytes.length) } });
    },
  });

  await symlinkUpdater.checkForUpdates();
  const symlinkErr = await symlinkUpdater.startUpdate();
  assert.equal(symlinkErr.phase, 'error');
  assert.match(symlinkErr.error, /符号链接/);
  await assert.rejects(fs.access(path.join(dataDir, 'updates')));
});
