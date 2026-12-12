'use strict';

// Run with node scripts/test-update-ui.cjs. Serve both builds from memory and
// simulate both native bridges so this never contacts GitHub or opens a package.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

function installFixture({ mobile, currentVersion }) {
  const listeners = new Map();
  let nextId = 0;
  const info = {
    currentVersion, latestVersion: '9.1.0', tagName: 'v9.1.0',
    notes: '**测试用更新说明**\n优化播放列表，修复部分设备上的显示问题。\n[查看详情](https://example.test/)',
    mode: 'portable', canAutoUpdate: true, assetSize: (mobile ? 12 : 156) * 1024 ** 2,
    releaseUrl: 'https://github.com/met-tk/OnKyou/releases/tag/v9.1.0',
  };
  const test = window.updateTest = { checks: [], starts: 0, cancels: 0, result: 'available' };
  let state = { currentVersion, mode: 'portable', phase: 'idle', update: null, error: '', percent: null };
  function emit(phase) {
    const downloading = phase === 'downloading';
    state = {
      ...state, phase, update: downloading || phase === 'available' ? info : null,
      receivedBytes: downloading ? info.assetSize / 4 : 0, totalBytes: downloading ? info.assetSize : 0,
      percent: downloading ? 25 : null, error: phase === 'error' ? '模拟检查失败' : '',
    };
    for (const callback of listeners.values()) callback(state);
    return state;
  }
  test.repeatNotification = () => emit('available');
  let finishDownload;
  const updater = {
    getUpdateState: async () => state,
    checkForUpdates: async ({ silent }) => {
      test.checks.push(silent);
      emit('checking');
      if (test.hold) await new Promise(resolve => { test.finish = resolve; });
      return emit(test.result);
    },
    startUpdate: async () => {
      test.starts++;
      emit('downloading');
      return new Promise(resolve => { finishDownload = resolve; });
    },
    cancelUpdate: async () => {
      test.cancels++;
      finishDownload(emit('available'));
      return state;
    },
  };
  if (!mobile) {
    const settings = {
      volume: 0.7, playbackRate: 1, repeat: 'off', shuffle: false, theme: 'dark-pink',
      autoCheckUpdates: true, ...JSON.parse(localStorage.getItem('settings') || '{}'),
    };
    window.onkyou = {
      ...updater,
      getLibrary: async () => ({ roots: [], works: [], playlists: [], warnings: [], settings: { ...settings } }),
      saveSettings: async patch => {
        Object.assign(settings, patch);
        localStorage.setItem('settings', JSON.stringify(settings));
        return { ...settings };
      },
      onUpdateState: callback => { listeners.set(0, callback); return () => listeners.delete(0); },
      onNavigate: () => () => {}, onBatchSyncProgress: () => () => {},
    };
    return;
  }

  window.androidBridge = {};
  const methods = {
    ...updater,
    getPairing: () => ({ pairing: null }),
    localGetLibrary: () => ({ revision: 1, roots: [], works: [], playlists: [] }),
    localGetSettings: () => ({ scraperLocale: 'zh_cn', scraperSleepIntervalMs: 300 }),
    getPlayback: () => ({ queue: [], sleepMode: 'off' }),
    getFloatingLyricsState: () => ({ enabled: false }),
    setSystemBarBackground: () => {},
    removeListener: ({ callbackId }) => listeners.delete(callbackId),
  };
  window.Capacitor = {
    PluginHeaders: [{ name: 'OnKyouMobile', methods: [
      ...Object.keys(methods).map(name => ({ name, rtype: 'promise' })),
      { name: 'addListener', rtype: 'callback' },
    ] }],
    nativePromise: async (_, name, options) => methods[name](options),
    nativeCallback: (_, name, { eventName }, callback) => {
      const id = String(++nextId);
      if (name === 'addListener' && eventName === 'updateState') listeners.set(id, callback);
      return id;
    },
  };
}

async function check(browser, mobile) {
  const { build } = await import('vite');
  const root = path.resolve(__dirname, '..', mobile ? 'mobile' : '.');
  const { output } = await build({ root, logLevel: 'error', build: { write: false } });
  const files = new Map(output.map(file => [file.fileName, file.code ?? file.source]));
  files.set('icon.png', fs.readFileSync(path.join(root, 'public', 'icon.png')));
  const page = await browser.newPage({ viewport: mobile ? { width: 320, height: 568 } : { width: 1100, height: 760 } });
  const errors = [];
  page.setDefaultTimeout(6000);
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const name = url.pathname.slice(1) || 'index.html';
    if (url.origin !== 'http://127.0.0.1' || !files.has(name)) return route.abort();
    const contentType = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png' }[path.extname(name)];
    return route.fulfill({ contentType, body: files.get(name) });
  });
  await page.addInitScript(installFixture, { mobile, currentVersion: require(path.join(root, 'package.json')).version });
  await page.clock.install();
  const button = name => page.getByRole('button', { name, exact: true });
  const settings = button(mobile ? '设置' : '偏好设置');
  const toggle = page.getByRole('switch', { name: '自动检查更新', exact: true });
  const dialog = page.getByRole('dialog', { name: '发现新版本' });
  const checkButton = button('检查更新');
  const snapshot = async name => {
    if (!process.env.ONKYOU_UPDATE_SCREENSHOTS) return;
    const file = `update-${mobile ? 'android' : 'windows'}-${name}.png`;
    await page.screenshot({ animations: 'disabled', path: path.resolve(__dirname, '..', 'test-results', file) });
  };
  const manual = async result => {
    const before = await page.evaluate(value => {
      window.updateTest.result = value;
      return window.updateTest.checks.length;
    }, result);
    await checkButton.click();
    await page.waitForFunction(n => window.updateTest.checks.length > n, before);
    assert.equal(await page.evaluate(() => window.updateTest.checks.at(-1)), false);
  };
  const auto = async () => {
    await settings.waitFor();
    // Desktop scheduling runs in Electron's main process. On Android the web
    // view owns the startup timer, so advance the actual renderer clock.
    if (mobile) await page.clock.fastForward(5000);
    else await page.evaluate(() => window.onkyou.checkForUpdates({ silent: true }));
    await page.waitForFunction(() => window.updateTest.checks.includes(true));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };

  await page.goto('http://127.0.0.1/', { waitUntil: 'networkidle' });
  await auto();
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /9\.1\.0/);
  assert.match(await dialog.innerText(), /测试用更新说明/);
  assert.doesNotMatch(await dialog.innerText(), /\*\*|example\.test/);
  assert.equal(await dialog.locator('a').count(), 0, 'release notes must not render links');
  assert.equal(await page.evaluate(() => window.updateTest.starts), 0);
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'dialog overflow');
  await snapshot('dialog');
  await button('稍后').click();
  await dialog.waitFor({ state: 'hidden' });
  if (mobile) {
    await page.clock.fastForward(6 * 60 * 60 * 1000 + 1);
    await page.waitForFunction(() => window.updateTest.checks.length >= 2);
    assert.deepEqual(await page.evaluate(() => window.updateTest.checks), [true, true]);
  } else {
    await page.evaluate(() => window.updateTest.repeatNotification());
  }
  await settings.click();
  assert.equal(await dialog.isVisible(), false, 'same release prompted twice during this session');
  await page.getByText('应用更新', { exact: true }).waitFor();
  await checkButton.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await snapshot('settings');
  await page.getByRole('button', { name: /查看新版/ }).click();
  await dialog.waitFor();
  await button('稍后').click();
  await manual('available');
  await dialog.getByText('立即更新', { exact: true }).click();
  await dialog.getByText(/25%/).waitFor();
  await button('取消下载').click();
  await dialog.getByText('立即更新', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => [window.updateTest.starts, window.updateTest.cancels]), [1, 1]);
  await button('忽略此版本').click();
  await dialog.waitFor({ state: 'hidden' });
  await page.waitForFunction(isMobile => (isMobile
    ? localStorage.getItem('onkyou.mobile.ignoredUpdateVersion')
    : JSON.parse(localStorage.getItem('settings') || '{}').ignoredUpdateVersion) === '9.1.0', mobile);

  await page.reload({ waitUntil: 'networkidle' });
  await auto();
  assert.equal(await dialog.isVisible(), false, 'an ignored version prompted again');
  await settings.click();
  await manual('available');
  await dialog.waitFor();
  await button('稍后').click();
  await toggle.click();
  await page.waitForFunction(isMobile => (isMobile
    ? localStorage.getItem('onkyou.mobile.autoCheckUpdates') === 'false'
    : JSON.parse(localStorage.getItem('settings') || '{}').autoCheckUpdates === false), mobile);
  await page.reload({ waitUntil: 'networkidle' });
  await settings.click();
  await page.clock.fastForward(5000);
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  assert.deepEqual(await page.evaluate(() => window.updateTest.checks), []);
  await page.evaluate(() => { window.updateTest.hold = true; });
  await manual('error');
  await page.waitForFunction(() => typeof window.updateTest.finish === 'function');
  assert.equal(await checkButton.isEnabled(), false, 'another update check is possible while checking');
  await page.evaluate(() => { window.updateTest.hold = false; window.updateTest.finish(); });
  await page.getByText(/模拟检查失败/).first().waitFor();
  await manual('up-to-date');
  await page.getByText(/当前已是最新版本/).first().waitFor();
  await manual('available');
  await dialog.waitFor();
  assert.deepEqual(errors, []);
  await page.close();
  console.log('PASS', mobile ? 'Android' : 'Windows', 'update controls, prompts, retry, cancellation and preferences');
}

(async () => {
  const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const browser = await chromium.launch({ headless: true, executablePath: fs.existsSync(edge) ? edge : undefined });
  try {
    await check(browser, false);
    await check(browser, true);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
