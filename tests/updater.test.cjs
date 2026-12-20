'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const { LibraryStore } = require('../desktop/library.cjs');
const {
  BUILT_IN_MIRRORS,
  MIRRORHUB_LIST_URLS,
  mirrorApex,
  validateMirrorBase,
  trustedMirrorRequestUrl,
  trustedJsDelivrUrl,
  parseMirrorHubNodes,
  parseSemver,
  compareSemver,
  trustedUpdateUrl,
  trustedReleasePageUrl,
  parseSha256Sums,
  summarizeReleaseNotes,
  selectBestRelease,
  activeUpdateWorker,
  cleanupStaleUpdates,
  createUpdater,
} = require('../desktop/updater.cjs');

async function makeTempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-updater-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

const sha256Hex = buf => crypto.createHash('sha256').update(buf).digest('hex');

function windowsRelease(version, bytes = Buffer.from('test')) {
  const name = `OnKyou-${version}-setup-win-x64.exe`;
  return {
    tag_name: `v${version}`,
    html_url: `https://github.com/met-tk/OnKyou/releases/tag/v${version}`,
    assets: [{
      name, size: bytes.length, state: 'uploaded', digest: `sha256:${sha256Hex(bytes)}`,
      browser_download_url: `https://github.com/met-tk/OnKyou/releases/download/v${version}/${name}`,
    }],
  };
}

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

test('仅选择本项目当前标签下可校验、已上传的对应 Windows 版本', () => {
  const options = { currentVersion: '0.15.0', mode: 'installed' };
  const release = windowsRelease('0.16.0');
  const invalid = windowsRelease('0.18.0');
  const asset = invalid.assets[0];
  const skipped = [
    { ...invalid, draft: true },
    { ...invalid, prerelease: true },
    { ...invalid, html_url: release.html_url },
    { ...invalid, assets: [] },
    { ...invalid, assets: [{ ...asset, state: 'starter' }] },
    { ...invalid, assets: [{ ...asset, digest: 'sha256:1234' }] },
    { ...invalid, assets: [{ ...asset, browser_download_url: asset.browser_download_url.replace('met-tk', 'other') }] },
    { ...invalid, assets: [{ ...asset, browser_download_url: asset.browser_download_url.replace('v0.18', 'v0.16') }] },
  ];
  assert.equal(selectBestRelease([...skipped, release], options).latestVersion, '0.16.0');
  assert.equal(selectBestRelease([release], { ...options, mode: 'portable' }), null);
  assert.equal(selectBestRelease([{ ...invalid, assets: [] }], { ...options, mode: 'dev' }), null);
  assert.equal(selectBestRelease([release, windowsRelease('0.17.0')], options).latestVersion, '0.17.0');
});

const fallbackUrl = 'https://github.com/met-tk/OnKyou/releases/latest/download/OnKyou-updates.json';
const manifestUpdater = fetch => createUpdater({
  currentVersion: '0.17.0', packaged: true, installed: true, fetch,
});

test('API 限流或连接中断时读取 Release 附件，仍按平台、版本和来源筛选', async () => {
  const cdnUrl = 'https://release-assets.githubusercontent.com/example/manifest';
  for (const failure of [403, 429, 'offline', 'broken stream']) {
    const requests = [];
    const updater = manifestUpdater(async (url, init) => {
      requests.push(url);
      assert.equal(init.redirect, 'manual');
      if (url === fallbackUrl) return Response.redirect(cdnUrl);
      if (url === cdnUrl) return Response.json([
        { ...windowsRelease('0.20.0'), draft: true },
        { ...windowsRelease('0.19.0'), assets: [] },
        windowsRelease('0.18.0'),
      ]);
      if (failure === 'offline') throw new TypeError('fetch failed');
      if (failure === 'broken stream') {
        return new Response(new ReadableStream({ start(c) { c.error(new Error('connection reset')); } }));
      }
      return new Response(null, { status: failure });
    });
    const state = await updater.checkForUpdates();
    assert.equal(state.phase, 'available');
    assert.equal(state.update.latestVersion, '0.18.0');
    assert.deepEqual(requests.slice(1), [fallbackUrl, cdnUrl]);
  }
  const current = manifestUpdater(async url => url === fallbackUrl
    ? Response.json([windowsRelease('0.17.0')]) : new Response(null, { status: 403 }));
  assert.equal((await current.checkForUpdates()).phase, 'up-to-date');
});

test('备用清单缺失、损坏、超限或无可信版本时仍报告原始 API 错误', async () => {
  for (const fallback of [
    new Response(null, { status: 404 }),
    new Response('bad JSON'),
    new Response('[]', { headers: { 'content-length': String(3 * 1024 * 1024) } }),
    Response.json([]),
    Response.json([{}]),
    Response.json([{ ...windowsRelease('0.18.0'), html_url: 'https://github.com/other/project/releases/tag/v0.18.0' }]),
    Response.redirect('https://example.org/untrusted'),
  ]) {
    const requests = [];
    const updater = manifestUpdater(async url => {
      requests.push(url);
      return url === fallbackUrl ? fallback : new Response(null, { status: 429 });
    });
    const state = await updater.checkForUpdates();
    assert.equal(state.phase, 'error');
    assert.match(state.error, /HTTP 429/);
    assert.deepEqual(requests.slice(1), [fallbackUrl]);
  }
});

test('API 有正常结果、非限流 HTTP 错误或不安全响应时不访问备用源', async () => {
  for (const [response, phase] of [
    [Response.json([]), 'up-to-date'],
    [Response.json([windowsRelease('0.18.0')]), 'available'],
    [new Response(null, { status: 404 }), 'error'],
    [new Response(null, { status: 500 }), 'error'],
    [Response.redirect('https://example.org/untrusted'), 'error'],
    [new Response('bad JSON'), 'error'],
    [new Response('[]', { headers: { 'content-length': String(3 * 1024 * 1024) } }), 'error'],
  ]) {
    let requests = 0;
    const updater = manifestUpdater(async () => { requests++; return response; });
    assert.equal((await updater.checkForUpdates()).phase, phase);
    assert.equal(requests, 1);
  }
});

test('API 超时后备用源获得独立超时，关闭自动检查则不会发起备用请求', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let requests = 0;
  const updater = manifestUpdater(async (url, { signal }) => {
    requests++;
    if (url === fallbackUrl) return Response.json([windowsRelease('0.18.0')]);
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  const checking = updater.checkForUpdates();
  t.mock.timers.tick(20000);
  assert.equal((await checking).phase, 'available');
  assert.equal(requests, 2);
  const background = updater.checkForUpdates({ silent: true });
  updater.configureAutoCheck({ enabled: false });
  assert.equal((await background).phase, 'available');
  assert.equal(requests, 3);
});

test('使用 GitHub 自带 SHA-256 直接校验，下载失败可重试且不暴露安装地址', async t => {
  const dataDir = await makeTempDir(t);
  const bytes = Buffer.from('test-installer');
  const release = windowsRelease('0.16.0', bytes);
  let downloads = 0;
  let installed = 0;
  const updater = createUpdater({
    dataDir, currentVersion: '0.15.0', packaged: true, installed: true,
    fetch: async url => {
      if (url.includes('api.github.com')) return Response.json([release]);
      assert.equal(url, release.assets[0].browser_download_url);
      return new Response(++downloads === 1 ? Buffer.from('corrupted') : bytes);
    },
    spawnInstaller: async () => () => { installed++; },
  });
  const state = await updater.checkForUpdates();
  assert.equal(state.phase, 'available');
  assert.equal(state.update.assetUrl, undefined);
  assert.equal(state.update.sha256, undefined);
  assert.match((await updater.startUpdate()).error, /SHA-256/);
  assert.equal(installed, 0);
  assert.equal((await updater.startUpdate()).phase, 'installing');
  assert.equal(installed, 1);
});

test('自动检查按可见状态和实时开关调度，手动检查重置六小时间隔', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const interval = 6 * 60 * 60 * 1000;
  const advance = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  let requests = 0;
  const updater = createUpdater({
    currentVersion: '0.15.0', packaged: true, installed: true,
    fetch: async () => { requests++; return Response.json([windowsRelease('0.16.0')]); },
  });
  t.after(() => updater.dispose());
  updater.configureAutoCheck({ enabled: true });
  await advance(interval);
  assert.equal(requests, 0);
  updater.configureAutoCheck({ visible: true });
  await advance(2499);
  assert.equal(requests, 0);
  await advance(1);
  assert.equal(updater.getState().phase, 'available');
  assert.equal(requests, 1);
  await advance(interval / 2);
  await updater.checkForUpdates();
  await advance(interval / 2);
  assert.equal(requests, 2);
  await advance(interval / 2);
  assert.equal(requests, 3);
  updater.configureAutoCheck({ visible: false });
  await advance(interval * 2);
  assert.equal(requests, 3);
  updater.configureAutoCheck({ visible: true });
  await advance(2500);
  assert.equal(requests, 4);
  updater.configureAutoCheck({ enabled: false });
  await advance(interval * 2);
  assert.equal(requests, 4);
  await updater.checkForUpdates();
  assert.equal(requests, 5);
});

test('关闭开关中止后台检查，静默失败保留已发现版本，手动检查明确报告异常响应', async () => {
  let request = 0;
  const updater = createUpdater({
    currentVersion: '0.15.0', packaged: true, installed: true,
    fetch: async (_, { signal }) => {
      request++;
      if (request === 1) return Response.json([windowsRelease('0.16.0')]);
      if (request === 2) return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      return Response.json({ message: 'unexpected response' });
    },
  });
  const available = await updater.checkForUpdates();
  const checking = updater.checkForUpdates({ silent: true });
  updater.configureAutoCheck({ enabled: false });
  assert.deepEqual(await checking, available);
  assert.deepEqual(await updater.checkForUpdates({ silent: true }), available);
  const failed = await updater.checkForUpdates();
  assert.equal(failed.phase, 'error');
  assert.match(failed.error, /版本信息无效/);
  assert.equal(failed.update, null);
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
    spawnInstaller: async (scriptPath, env) => () => { spawned = { scriptPath, env }; },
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

test('交接失败后释放旧标记，保留未恢复的备份并阻止覆盖下载', async t => {
  const dataDir = await makeTempDir(t);
  const updates = path.join(dataDir, 'updates');
  const backup = path.join(updates, 'rollback', 'OnKyou.exe');
  await fs.mkdir(path.dirname(backup), { recursive: true });
  await fs.writeFile(backup, 'keep');
  await fs.writeFile(path.join(updates, 'running'), String(process.pid));
  await fs.writeFile(path.join(updates, 'worker.lock'), '');
  assert.equal(activeUpdateWorker(dataDir), false, '旧 PID 被复用时允许正常启动');
  await cleanupStaleUpdates(dataDir);
  const updater = createUpdater({
    dataDir, currentVersion: '0.18.0', packaged: true, installed: false,
    fetch: async url => {
      assert.match(url, /api\.github\.com/);
      const release = windowsRelease('0.18.2');
      const asset = release.assets[0];
      asset.name = asset.name.replace('setup-win-x64.exe', 'portable-win-x64.zip');
      asset.browser_download_url = asset.browser_download_url.replace('setup-win-x64.exe', 'portable-win-x64.zip');
      return Response.json([release]);
    },
  });
  assert.equal((await updater.checkForUpdates()).phase, 'available');
  assert.match((await updater.startUpdate()).error, /备份尚未恢复/);
  assert.equal(await fs.readFile(backup, 'utf8'), 'keep');
});

test('助手就绪或提交交接失败时都不退出，下次自动检查可推迟到六小时后', async t => {
  const dataDir = await makeTempDir(t);
  const release = windowsRelease('0.18.2');
  const sequence = [];
  const updater = createUpdater({
    dataDir, currentVersion: '0.18.0', packaged: true, installed: true,
    fetch: async url => url.includes('api.github.com') ? Response.json([release]) : new Response('test'),
    spawnInstaller: async () => {
      sequence.push('launch');
      if (sequence.length === 1) return undefined;
      return () => { sequence.push('commit'); throw new Error('助手已退出'); };
    },
    stopBackgroundSync: () => sequence.push('stop'),
    quitApp: () => sequence.push('quit'),
  });
  t.after(() => updater.dispose());
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  updater.configureAutoCheck({ enabled: true, visible: true, defer: true });
  t.mock.timers.tick(6 * 60 * 60 * 1000 - 1);
  assert.equal(updater.getState().phase, 'idle');
  t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(updater.getState().phase, 'available');
  assert.match((await updater.startUpdate()).error, /未就绪/);
  assert.match((await updater.startUpdate()).error, /助手已退出/);
  assert.deepEqual(sequence, ['launch', 'launch', 'stop', 'commit']);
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
    spawnInstaller: async (scriptPath, env) => async () => {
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
  assert.doesNotMatch(capturedScript, /Get-ChildItem -LiteralPath \$appDir/);
  assert.match(capturedScript, /foreach \(\$entry in \$packageEntries\)/);
  assert.match(capturedScript, /foreach \(\$target in \$applied\)/);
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

test('镜像安全校验、根域识别、jsDelivr 白名单与 MirrorHub 节点解析边界', () => {
  assert.equal(BUILT_IN_MIRRORS.length, 8);
  assert.equal(new Set(BUILT_IN_MIRRORS.map(u => mirrorApex(new URL(u).hostname))).size, 8);
  assert.equal(MIRRORHUB_LIST_URLS.length, 3);

  assert.equal(mirrorApex('hk.gh-proxy.org'), 'gh-proxy.org');
  assert.equal(mirrorApex('a.b.example.com.cn'), 'example.com.cn');
  assert.equal(mirrorApex('sub.foo.eu.org'), 'foo.eu.org');
  assert.equal(mirrorApex('x.y.dpdns.org'), 'y.dpdns.org');

  assert.equal(validateMirrorBase('https://hk.gh-proxy.org/'), 'https://hk.gh-proxy.org');
  for (const bad of [
    'http://hk.gh-proxy.org',
    'https://127.0.0.1',
    'https://[::1]',
    'https://localhost',
    'https://internal.local',
    'https://foo.internal',
    'https://user:pass@hk.gh-proxy.org',
    'https://hk.gh-proxy.org:8443',
    'https://hk.gh-proxy.org/path',
    'https://hk.gh-proxy.org?q=1',
    'https://hk.gh-proxy.org#frag',
    'https://github.com',
    'https://raw.githubusercontent.com',
    'https://cdn.jsdelivr.net',
  ]) {
    assert.throws(() => validateMirrorBase(bad), `should reject ${bad}`);
  }

  assert.equal(
    trustedMirrorRequestUrl('https://hk.gh-proxy.org/https://github.com/met-tk/OnKyou/releases/download/v1.0.9/a.exe', 'https://hk.gh-proxy.org'),
    'https://hk.gh-proxy.org/https://github.com/met-tk/OnKyou/releases/download/v1.0.9/a.exe',
  );
  assert.throws(() => trustedMirrorRequestUrl('https://evil.example/a.exe', 'https://hk.gh-proxy.org'));
  assert.throws(() => trustedMirrorRequestUrl('https://github.com/met-tk/OnKyou/a.exe', 'https://hk.gh-proxy.org'));

  assert.equal(trustedJsDelivrUrl(MIRRORHUB_LIST_URLS[0]), MIRRORHUB_LIST_URLS[0]);
  assert.throws(() => trustedJsDelivrUrl('https://evil.jsdelivr.net/gh/mihsian77/MirrorHub@main/active-nodes.json'));
  assert.throws(() => trustedJsDelivrUrl('https://cdn.jsdelivr.net/gh/attacker/evil@main/active-nodes.json'));
  assert.throws(() => trustedJsDelivrUrl('http://cdn.jsdelivr.net/gh/mihsian77/MirrorHub@main/active-nodes.json'));
  assert.throws(() => validateMirrorBase('https://@hk.gh-proxy.org'));

  const dynamic = parseMirrorHubNodes({
    nodes: [
      { domain: 'slow.alpha.org', category: 'universal_proxy', verified: true, capabilities: ['release'], latency_ms: 300, apex: 'fake-1.com' },
      { domain: 'fast.alpha.org', category: 'universal_proxy', verified: true, capabilities: ['release'], latency_ms: 80, apex: 'fake-2.com' },
      { domain: 'skip.beta.org', category: 'universal_proxy', verified: false, capabilities: ['release'], latency_ms: 10 },
      { domain: 'rawonly.gamma.org', category: 'universal_proxy', verified: true, capabilities: ['raw'], latency_ms: 10 },
      { domain: '127.0.0.1', category: 'universal_proxy', verified: true, capabilities: ['release'], latency_ms: 1 },
      { domain: 'excluded.gh-proxy.org', category: 'universal_proxy', verified: true, capabilities: ['release'], latency_ms: 5 },
      { domain: 'good.delta.net', category: 'universal_proxy', verified: true, capabilities: ['release'], latency_ms: 120 },
    ],
  }, new Set(['gh-proxy.org']));
  assert.deepEqual(dynamic, ['https://fast.alpha.org', 'https://good.delta.net']);
});

test('官方不可达时执行镜像双源共识校验：拒绝单源/同根域/冲突哈希，接受双不同根域一致结果', async () => {
  const bytes = Buffer.from('mirror-installer-v020');
  const release = windowsRelease('0.2.0', bytes);
  const tamperedRelease = windowsRelease('0.2.0', Buffer.from('tampered-bytes'));

  // 同根域两个子域不得达成共识
  const sameApexUpdater = createUpdater({
    currentVersion: '0.1.0', packaged: true, installed: true,
    builtInMirrors: ['https://a.same.example', 'https://b.same.example'],
    mirrorListUrls: [],
    fetch: async url => {
      if (url.includes('same.example')) return Response.json([release]);
      throw new TypeError('fetch failed');
    },
  });
  assert.equal((await sameApexUpdater.checkForUpdates()).phase, 'error');

  // 单节点成功、另一节点哈希冲突，不得达成共识
  const conflictUpdater = createUpdater({
    currentVersion: '0.1.0', packaged: true, installed: true,
    builtInMirrors: ['https://m1.one.example', 'https://m2.two.example'],
    mirrorListUrls: [],
    fetch: async url => {
      if (url.startsWith('https://m1.one.example/')) return Response.json([release]);
      if (url.startsWith('https://m2.two.example/')) return Response.json([tamperedRelease]);
      throw new TypeError('fetch failed');
    },
  });
  assert.equal((await conflictUpdater.checkForUpdates()).phase, 'error');

  // 两个不同根域一致确认新版，且不暴露镜像 URL
  const okUpdater = createUpdater({
    currentVersion: '0.1.0', packaged: true, installed: true,
    builtInMirrors: ['https://m1.one.example', 'https://m2.two.example'],
    mirrorListUrls: [],
    fetch: async url => {
      if (url.startsWith('https://m1.one.example/') || url.startsWith('https://m2.two.example/')) {
        return Response.json([release]);
      }
      throw new TypeError('fetch failed');
    },
  });
  const avail = await okUpdater.checkForUpdates();
  assert.equal(avail.phase, 'available');
  assert.equal(avail.update.latestVersion, '0.2.0');
  assert.equal(avail.update.mirrorBases, undefined);
  assert.equal(avail.update.assetUrl, undefined);

  // 两个不同根域一致确认已是最新
  const upToDateUpdater = createUpdater({
    currentVersion: '0.2.0', packaged: true, installed: true,
    builtInMirrors: ['https://m1.one.example', 'https://m2.two.example'],
    mirrorListUrls: [],
    fetch: async url => {
      if (url.startsWith('https://m1.one.example/') || url.startsWith('https://m2.two.example/')) {
        return Response.json([release]);
      }
      throw new TypeError('fetch failed');
    },
  });
  assert.equal((await upToDateUpdater.checkForUpdates()).phase, 'up-to-date');
});

test('动态节点防女巫攻击：0 内置镜像票时拒绝；1 内置 + 1 动态达成共识并自动切换下载', async t => {
  const dataDir = await makeTempDir(t);
  const bytes = Buffer.from('verified-dynamic-mirror-exe');
  const release = windowsRelease('0.3.0', bytes);

  // 场景 A：全部内置镜像不可达，即便动态列表返回两个不同根域一致结果也拒绝（防女巫攻击）
  const sybilUpdater = createUpdater({
    dataDir, currentVersion: '0.2.0', packaged: true, installed: true,
    builtInMirrors: ['https://dead.builtin.example'],
    mirrorListUrls: [MIRRORHUB_LIST_URLS[0]],
    fetch: async url => {
      if (url === MIRRORHUB_LIST_URLS[0]) {
        return Response.json({
          nodes: [
            { domain: 'sybil1.alpha.example', category: 'universal_proxy', verified: true, capabilities: ['release'], latency_ms: 50 },
            { domain: 'sybil2.beta.example', category: 'universal_proxy', verified: true, capabilities: ['release'], latency_ms: 60 },
          ],
        });
      }
      if (url.startsWith('https://sybil1.alpha.example/') || url.startsWith('https://sybil2.beta.example/')) {
        return Response.json([release]);
      }
      throw new TypeError('fetch failed');
    },
  });
  assert.equal((await sybilUpdater.checkForUpdates()).phase, 'error');

  // 场景 B：1 个内置镜像 + 1 个动态节点达成共识，并在下载异常时自动切换下一镜像
  let installed = 0;
  let badMirrorAttempted = false;
  let goodMirrorDownloaded = false;

  const updater = createUpdater({
    dataDir, currentVersion: '0.2.0', packaged: true, installed: true,
    builtInMirrors: ['https://ok.builtin.example', 'https://dead.builtin.example'],
    mirrorListUrls: [MIRRORHUB_LIST_URLS[0]],
    spawnInstaller: async () => () => { installed++; },
    fetch: async url => {
      if (url === MIRRORHUB_LIST_URLS[0]) {
        return Response.json({
          nodes: [
            { domain: 'dyn1.alpha.example', category: 'universal_proxy', verified: true, capabilities: ['release'], latency_ms: 50 },
            { domain: 'dyn2.beta.example', category: 'universal_proxy', verified: true, capabilities: ['release'], latency_ms: 60 },
          ],
        });
      }
      if (url.endsWith('OnKyou-updates.json')) {
        if (url.startsWith('https://ok.builtin.example/') || url.startsWith('https://dyn1.alpha.example/')) {
          return Response.json([release]);
        }
        throw new TypeError('fetch failed');
      }
      if (url.startsWith('https://ok.builtin.example/')) {
        badMirrorAttempted = true;
        return new Response(null, { status: 302, headers: { Location: 'https://evil.example/payload.exe' } });
      }
      if (url.startsWith('https://dyn1.alpha.example/')) {
        goodMirrorDownloaded = true;
        return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length) } });
      }
      throw new TypeError('fetch failed');
    },
  });

  const checked = await updater.checkForUpdates();
  assert.equal(checked.phase, 'available');
  assert.equal(checked.update.latestVersion, '0.3.0');
  const updated = await updater.startUpdate();
  assert.equal(updated.phase, 'installing');
  assert.equal(badMirrorAttempted, true);
  assert.equal(goodMirrorDownloaded, true);
  assert.equal(installed, 1);
});

test('官方发现更新但下载断流时，按官方 SHA-256 经内置镜像兜底完成下载', async t => {
  const dataDir = await makeTempDir(t);
  const bytes = Buffer.from('official-sha-mirror-fallback');
  const release = windowsRelease('0.4.0', bytes);
  let installed = 0;
  let mirrorUsed = false;

  const updater = createUpdater({
    dataDir, currentVersion: '0.3.0', packaged: true, installed: true,
    builtInMirrors: ['https://backup.mirror.example'],
    mirrorListUrls: [],
    spawnInstaller: async () => () => { installed++; },
    fetch: async url => {
      if (url.includes('api.github.com')) return Response.json([release]);
      if (url === release.assets[0].browser_download_url) {
        return new Response(new ReadableStream({ start(c) { c.error(new Error('connection reset')); } }));
      }
      if (url === `https://backup.mirror.example/${release.assets[0].browser_download_url}`) {
        mirrorUsed = true;
        return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length) } });
      }
      throw new TypeError('unexpected url ' + url);
    },
  });

  assert.equal((await updater.checkForUpdates()).phase, 'available');
  const state = await updater.startUpdate();
  assert.equal(state.phase, 'installing');
  assert.equal(mirrorUsed, true);
  assert.equal(installed, 1);
});
