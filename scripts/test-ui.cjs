'use strict';

// End-to-end checks use synthetic media and an isolated portable data directory.
const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const https = require('node:https');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { SyncDaemonClient } = require('../desktop/sync-client.cjs');
const root = path.resolve(__dirname, '..');
const { version } = require('../package.json');
const output = path.join(root, 'test-results');
const runDir = path.join(output, `test-data-${Date.now()}`);
const appDataDir = path.join(runDir, 'app-data');
const syncClient = new SyncDaemonClient({ dataDir: appDataDir });
const fixtureRoot = path.join(runDir, 'fixture-library');
const workDir = path.join(fixtureRoot, 'RJ123456 安静的测试音声');
const otherWorkDir = path.join(fixtureRoot, 'RJ654321 另一部作品');
const trackDuration = 45; // Long enough to test both skip lengths without hitting an endpoint.
const report = { checks: [], pageErrors: [], consoleErrors: [], blockedNetwork: [], screenshots: [] };
let app, page;

function httpsRequest(port, pathname, { method = 'GET', token, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: '127.0.0.1',
      port,
      path: pathname,
      method,
      rejectUnauthorized: false,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

function wav(frequency) {
  const rate = 22050, samples = rate * trackDuration, buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0); buffer.writeUInt32LE(buffer.length - 8, 4); buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24); buffer.writeUInt32LE(rate * 2, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36); buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) buffer.writeInt16LE(Math.round(Math.sin(2 * Math.PI * frequency * i / rate) * 200), 44 + i * 2);
  return buffer;
}
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
async function snapshot(name) { await page.screenshot({ path: path.join(output, name), animations: 'disabled', scale: 'css' }); report.screenshots.push(name); }
async function check(name, action) {
  const started = Date.now();
  try { await action(); report.checks.push({ name, passed: true, ms: Date.now() - started }); console.log(`PASS ${name}`); }
  catch (error) { report.checks.push({ name, passed: false, message: error.message }); console.error(`FAIL ${name}: ${error.message}`); throw error; }
}
async function poll(fn, predicate, message, timeout = 10000) {
  const until = Date.now() + timeout;
  let value;
  do { value = await fn(); if (predicate(value)) return value; await new Promise(resolve => setTimeout(resolve, 100)); } while (Date.now() < until);
  assert.fail(`${message}: ${JSON.stringify(value)}`);
}
async function range(locator, value) {
  await locator.evaluate((element, next) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, String(next));
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}
const audioState = () => page.evaluate(() => {
  const audio = document.querySelector('audio');
  return audio ? { src: audio.src, time: audio.currentTime, duration: audio.duration, paused: audio.paused, volume: audio.volume, rate: audio.playbackRate, error: audio.error?.message } : null;
});
async function launch() {
  const env = { ...process.env, ONKYOU_TEST: '1', ONKYOU_DATA_DIR: appDataDir, ONKYOU_TEST_PORT: '0' };
  delete env.ELECTRON_RUN_AS_NODE; delete env.ONKYOU_DEV_URL;
  app = await electron.launch({ args: [root], env });
  await app.evaluate(({ session }) => session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true })));
  page = await app.firstWindow();
  page.on('pageerror', error => report.pageErrors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') report.consoleErrors.push(message.text()); });
  page.on('requestfailed', request => { if (/^https?:/.test(request.url())) report.blockedNetwork.push(request.url()); });
  await page.waitForLoadState('networkidle');
  await page.reload();
  await page.locator('.loading-state').waitFor({ state: 'hidden' });
  await page.evaluate(() => document.fonts.ready);
}
async function noOverflow(selector = '.app') {
  const metrics = await page.locator(selector).evaluate(element => ({ width: element.clientWidth, scroll: element.scrollWidth }));
  assert(metrics.scroll <= metrics.width + 1, `${selector} overflows: ${JSON.stringify(metrics)}`);
  const documentMetrics = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
  assert(documentMetrics.scroll <= documentMetrics.width + 1, `document overflows: ${JSON.stringify(documentMetrics)}`);
}
async function checkSeekLayout(selector) {
  await noOverflow(selector);
  const controls = page.locator(selector);
  const box = name => controls.getByRole('button', { name, exact: true }).boundingBox();
  const shuffle = await box('随机播放');
  const repeat = await box(/^循环模式/);
  for (const seconds of [5, 15]) {
    const back = await box(`后退 ${seconds} 秒`);
    const forward = await box(`前进 ${seconds} 秒`);
    assert(back && back.x + back.width <= shuffle.x + 1, `${selector} back ${seconds}s must fit left of shuffle`);
    assert(forward && forward.x >= repeat.x + repeat.width - 1, `${selector} forward ${seconds}s must fit right of repeat`);
  }
}

(async () => {
  await fs.mkdir(path.join(workDir, '有SE', 'WAV'), { recursive: true });
  await fs.mkdir(path.join(workDir, '无SE', 'MP3'), { recursive: true });
  await fs.mkdir(otherWorkDir, { recursive: true });
  const trackPaths = [path.join(workDir, '有SE', 'WAV', '01. 测试雨声.wav'), path.join(workDir, '有SE', 'WAV', '02. 测试夜风.wav'), path.join(workDir, '无SE', 'MP3', '03. 无SE测试.wav'), path.join(otherWorkDir, '01. 另一部作品.wav')];
  for (let i = 0; i < trackPaths.length; i++) await fs.writeFile(trackPaths[i], wav(180 + i * 60));
  await fs.writeFile(path.join(workDir, '无SE', 'MP3', '03. 无SE测试.lrc'), '[00:01.00]第一句桌面字幕\n[00:05.00]第二句桌面字幕\n[00:10.00]第三句定点跳转字幕\n', 'utf8');
  await fs.writeFile(path.join(workDir, '无SE', 'MP3', '03. 无SE测试.ja.lrc'), '[00:01.00]一枚目の日本語字幕\n', 'utf8');
  await fs.copyFile(path.join(root, 'public', 'icon.png'), path.join(workDir, 'cover.png'));
  await fs.writeFile(path.join(workDir, '作品说明.txt'), '音境自动化测试\n保留原有目录：有SE / 无SE。\n这里只包含合成测试音频。', 'utf8');
  const originalHashes = await Promise.all(trackPaths.map(async file => hash(await fs.readFile(file))));
  await launch();
  await check('empty library onboarding', async () => {
    await page.getByRole('button', { name: '添加第一个文件夹', exact: true }).waitFor();
    assert.equal(await page.locator('.work-card').count(), 0);
    await snapshot('empty.png');
  });
  await check('audio focus: isolated toggle, event ordering, recovery and unsupported hosts', async () => {
    // Only this isolated Electron process gets mock handlers. Never touch Windows audio.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('onkyou:getAudioFocus');
      ipcMain.removeHandler('onkyou:setAudioFocus');
      const off = { supported: true, enabled: false, busy: false };
      const changed = 'onkyou:audioFocusChanged';
      let first = true, calls = 0;
      ipcMain.handle('onkyou:getAudioFocus', ({ sender }) => {
        if (!first) return off;
        first = false;
        sender.send(changed, off);
        return { ...off, supported: false }; // Older initial snapshot must lose to the event.
      });
      ipcMain.handle('onkyou:setAudioFocus', async ({ sender }, enabled) => {
        const call = ++calls;
        if (enabled !== (call === 1)) throw new Error('Unexpected audio focus request');
        sender.send(changed, { ...off, enabled: call === 2, busy: true });
        if (call === 1) {
          await new Promise(resolve => ipcMain.once('test:finishAudioFocus', resolve));
          sender.send(changed, { ...off, enabled: true });
          return off; // A delayed reply must not undo a newer settled event.
        }
        if (call === 2) return { ...off, restorePending: true, error: '测试设备暂时无法恢复声音' };
        return off;
      });
    });
    await page.reload();
    const button = page.locator('.player-bar').getByRole('button', { name: '专注模式', exact: true });
    await button.waitFor();
    assert.equal(await button.getAttribute('aria-pressed'), 'false');
    assert.match(await button.getAttribute('title'), /静音其他应用/);
    await button.press('Space');
    await page.locator('.audio-focus:disabled[aria-busy="true"]').waitFor();
    await poll(() => app.evaluate(({ ipcMain }) => ipcMain.emit('test:finishAudioFocus')), Boolean, 'mock audio focus command received');
    await page.locator('.audio-focus:enabled[aria-pressed="true"]').waitFor();
    assert.equal(await page.locator('.player-bar .now-cover').count(), 0, 'no cover action before a track is loaded');
    await snapshot('audio-focus.png');
    await button.click();
    await page.locator('.toast').filter({ hasText: '测试设备暂时无法恢复声音' }).waitFor();
    await page.getByRole('button', { name: '重试恢复声音', exact: true }).click();
    await page.locator('.audio-focus:enabled[aria-pressed="false"]').waitFor();
    await page.getByRole('button', { name: '关闭提示', exact: true }).click();
    const support = supported => app.evaluate(({ BrowserWindow }, supported) => {
      BrowserWindow.getAllWindows()[0].webContents.send('onkyou:audioFocusChanged', { supported, enabled: false, busy: false });
    }, supported);
    await support(false);
    await button.waitFor({ state: 'detached' });
    await support(true);
    await button.waitFor();
  });
  let work, otherWork, audioEntries;
  await check('local import, RJ recognition and decoded cover', async () => {
    const library = await page.evaluate(folder => window.onkyou.addRoot(folder), fixtureRoot);
    assert.equal(library.works.length, 2);
    work = library.works.find(item => item.rjId === 'RJ123456');
    otherWork = library.works.find(item => item.rjId === 'RJ654321');
    assert.ok(work && otherWork); assert.equal(work.audioCount, 3); assert.deepEqual(work.formats, ['WAV']);
    audioEntries = (await page.evaluate(id => window.onkyou.getEntries(id), work.id)).filter(entry => entry.type === 'audio');
    await page.reload(); await page.locator('.work-card').first().waitFor();
    await page.locator('.work-card img').first().evaluate(image => image.decode());
    await snapshot('library.png');
  });
  await check('search match and empty results', async () => {
    const search = page.getByRole('textbox', { name: '搜索音声库' });
    await search.fill('RJ123456'); assert.equal(await page.locator('.work-card').count(), 1);
    await search.fill('does-not-exist'); assert.equal(await page.locator('.work-card').count(), 0);
    await search.fill('');
  });
  await check('library ctrl+wheel zoom adapts layout and resets', async () => {
    const grid = page.locator('.work-collection');
    await grid.waitFor({ state: 'visible' });
    const baseWidth = (await page.locator('.work-card').first().boundingBox()).width;
    await page.evaluate(() => {
      for (let i = 0; i < 4; i++) window.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, cancelable: true, bubbles: true }));
    });
    await page.getByRole('button', { name: '重置布局缩放', exact: true }).waitFor();
    assert.equal(await grid.evaluate(el => el.style.getPropertyValue('--library-zoom')), '1.4');
    const zoomedInWidth = (await page.locator('.work-card').first().boundingBox()).width;
    assert(zoomedInWidth > baseWidth, `zooming in must enlarge card width (${zoomedInWidth} vs ${baseWidth})`);
    await noOverflow();
    await page.evaluate(() => {
      for (let i = 0; i < 7; i++) window.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, ctrlKey: true, cancelable: true, bubbles: true }));
    });
    assert.equal(await grid.evaluate(el => el.style.getPropertyValue('--library-zoom')), '0.7');
    const zoomedOutWidth = (await page.locator('.work-card').first().boundingBox()).width;
    assert(zoomedOutWidth < baseWidth, 'zooming out must allow narrower responsive cards');
    await noOverflow();
    await page.keyboard.press('Control+0');
    await page.waitForFunction(() => document.querySelector('.work-collection')?.style.getPropertyValue('--library-zoom') === '1');
    await noOverflow();
  });
  await check('keyboard and mouse-side navigation cross library and work pages', async () => {
    const detail = async () => {
      await page.locator('.detail-page').waitFor({ state: 'visible' });
      assert.equal(await page.locator('.detail-page h1').textContent(), work.title);
      assert.equal(await page.locator('.library-page').count(), 0);
    };
    const library = async () => {
      await page.locator('.library-page').waitFor({ state: 'visible' });
      assert.equal(await page.locator('.work-card').count(), 2);
      assert.equal(await page.locator('.detail-page').count(), 0);
    };
    await library();
    await page.getByRole('button', { name: `查看 ${work.title}`, exact: true }).first().click();
    await detail();
    await page.keyboard.press('Alt+ArrowLeft');
    await library();
    await page.keyboard.press('Alt+ArrowRight');
    await detail();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].emit('app-command', {}, 'browser-backward'));
    await library();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].emit('app-command', {}, 'browser-forward'));
    await detail();
    await page.evaluate(() => window.dispatchEvent(new MouseEvent('mousedown', { button: 3, bubbles: true, cancelable: true })));
    await library();
    await page.evaluate(() => window.dispatchEvent(new MouseEvent('mousedown', { button: 4, bubbles: true, cancelable: true })));
    await detail();
    await page.keyboard.press('Alt+ArrowLeft');
    await library();
  });
  await check('detail, folder filtering and favorites', async () => {
    await page.getByRole('button', { name: `查看 ${work.title}`, exact: true }).first().click();
    await page.locator('.track-row').first().waitFor(); assert.equal(await page.locator('.track-row').count(), 3);
    const tree = page.locator('.folder-tree');
    await tree.getByRole('button', { name: '收起 有SE', exact: true }).waitFor();
    assert.equal(await tree.locator('button[title="有SE/WAV"]').count(), 1, 'nested folder should be visible after async load');
    const guide = await tree.locator('.folder-tree-level').first().evaluate(element => {
      const style = getComputedStyle(element);
      return { width: parseFloat(style.borderLeftWidth), color: style.borderLeftColor, display: style.borderLeftStyle };
    });
    assert(guide.width > 0 && guide.display === 'solid' && guide.color !== 'rgba(0, 0, 0, 0)', 'nested folders should have a visible branch guide');
    await tree.getByRole('button', { name: '收起 有SE', exact: true }).click();
    assert.equal(await tree.locator('button[title="有SE/WAV"]').count(), 0, 'collapse should hide descendants');
    await tree.getByRole('button', { name: '展开 有SE', exact: true }).click();
    await page.locator('.folder-tree button[title="有SE/WAV"]').click(); assert.equal(await page.locator('.track-row').count(), 2);
    await page.locator('.folder-tree button[title="无SE/MP3"]').click(); assert.equal(await page.locator('.track-row').count(), 1);
    await page.getByRole('button', { name: /全部音轨/ }).click();
    await page.getByRole('button', { name: '收藏作品', exact: true }).click();
    await page.getByRole('button', { name: '已收藏', exact: true }).waitFor();
    await snapshot('detail.png');
    await page.locator('nav').getByRole('button', { name: /我的收藏/ }).click(); assert.equal(await page.locator('.work-card').count(), 1);
    await page.getByRole('button', { name: `查看 ${work.title}`, exact: true }).first().click();
  });
  let playlistId;
  await check('playlist creation, indexing, membership and rename', async () => {
    await page.getByRole('button', { name: '加入播放列表', exact: true }).click();
    const picker = page.getByRole('dialog', { name: '加入播放列表' });
    await picker.getByRole('button', { name: '新建播放列表', exact: true }).click();
    await picker.getByRole('textbox', { name: '列表名称' }).fill('睡前听');
    await picker.getByRole('button', { name: '创建并加入', exact: true }).click();
    const created = await poll(() => page.evaluate(() => window.onkyou.getLibrary()), library => library.playlists.length === 1 && library.playlists[0].workIds.includes(work.id), 'playlist membership');
    playlistId = created.playlists[0].id;
    const membership = picker.getByRole('checkbox', { name: /睡前听/ });
    await poll(() => membership.getAttribute('aria-checked'), value => value === 'true', 'membership checked');
    await snapshot('playlist-dialog.png');
    await membership.click();
    await poll(() => page.evaluate(() => window.onkyou.getLibrary()), library => library.playlists[0].workIds.length === 0, 'remove only index');
    await membership.click();
    await poll(() => page.evaluate(() => window.onkyou.getLibrary()), library => library.playlists[0].workIds.includes(work.id), 'restore index');
    await poll(() => membership.isEnabled(), enabled => enabled, 'playlist operation settled');
    // Let the dialog's Escape handler observe the committed non-busy state.
    await picker.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.keyboard.press('Escape'); await picker.waitFor({ state: 'hidden' });
    await page.locator('nav.playlist-shortcuts').getByRole('button', { name: /睡前听/ }).click();
    assert.equal(await page.locator('.work-card').count(), 1);
    await page.getByRole('button', { name: '重命名播放列表', exact: true }).click();
    const rename = page.getByRole('dialog', { name: '重命名播放列表' });
    await rename.getByRole('textbox', { name: '列表名称' }).fill('夜间收藏');
    await rename.getByRole('button', { name: '保存名称', exact: true }).click();
    await poll(() => page.evaluate(() => window.onkyou.getLibrary()), library => library.playlists[0].name === '夜间收藏', 'renamed playlist');
    await page.locator('nav').getByRole('button', { name: /全部作品/ }).click();
    await page.getByRole('button', { name: `查看 ${work.title}`, exact: true }).first().click();
  });
  await check('text and image previews, nested directory browsing', async () => {
    await page.getByRole('button', { name: '全部文件', exact: true }).click();
    await page.locator('.track-row').filter({ hasText: '作品说明.txt' }).click();
    assert.match(await page.getByRole('dialog').innerText(), /音境自动化测试/);
    // Focus and the Escape listener are installed together after the preview mounts.
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '关闭预览');
    await page.keyboard.press('Escape'); await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.locator('.track-row').filter({ hasText: '有SE' }).click();
    assert.match(await page.locator('.track-list-header').innerText(), /有SE/);
    await page.getByRole('button', { name: '图片', exact: true }).click();
    await page.locator('.image-grid button').first().click();
    await page.getByRole('dialog').locator('img').evaluate(image => image.decode());
    await page.getByRole('button', { name: '关闭预览', exact: true }).click();
    await page.locator('.detail-tabs button').filter({ hasText: /^音轨/ }).click();
  });
  await check('audio decoding, real playback time, pause and seek', async () => {
    await page.getByRole('button', { name: '播放作品', exact: true }).click();
    await poll(audioState, state => state?.duration === trackDuration && state.time > .4 && !state.paused, 'WAV must play');
    await page.locator('.player-bar').getByRole('button', { name: '暂停', exact: true }).click();
    await range(page.locator('.player-bar').getByRole('slider', { name: '播放进度' }), 6.5);
    await poll(audioState, state => state?.paused && Math.abs(state.time - 6.5) < .1, 'seek while paused');
    await page.locator('.player-bar').getByRole('button', { name: '播放', exact: true }).click();
    await poll(audioState, state => state?.time > 6.8 && !state.paused, 'play after seek');
  });
  await check('5s and 15s skips preserve the current track and playback state', async () => {
    const bar = page.locator('.player-bar');
    const button = name => bar.getByRole('button', { name, exact: true });
    const progress = bar.getByRole('slider', { name: '播放进度' });
    const start = await audioState();
    await button('前进 5 秒').click();
    await poll(audioState, s => !s.paused && s.src === start.src && s.time >= start.time + 4.9, 'skip while playing');
    await button('暂停').click();
    const pausedAt = async (time, action) => {
      await poll(audioState, s => s.paused && s.src === start.src && Math.abs(s.time - time) < .1, action);
      await poll(() => progress.inputValue(), value => Math.abs(Number(value) - time) < .1, action + ' progress');
    };
    await range(progress, 6.5);
    await pausedAt(6.5, 'initial position');
    for (const [name, time] of [['前进 5 秒', 11.5], ['前进 15 秒', 26.5], ['后退 5 秒', 21.5], ['后退 15 秒', 6.5]]) {
      await button(name).click();
      await pausedAt(time, name);
    }
    await page.evaluate(() => document.activeElement.blur());
    for (const [key, time] of [['d', 11.5], ['ArrowRight', 26.5], ['a', 21.5], ['ArrowLeft', 6.5], ['ArrowLeft', 0]]) {
      await page.keyboard.press(key);
      await pausedAt(time, key);
    }
    await progress.press('ArrowRight');
    await pausedAt(15, 'seek bar uses the 15s shortcut instead of its native step');
    await progress.press('a');
    await pausedAt(10, '5s shortcut with seek bar focused');
    await range(progress, trackDuration - 2);
    await button('前进 15 秒').click();
    await pausedAt(trackDuration, 'clamp to end without starting the next track');
    await button('后退 5 秒').click();
    await pausedAt(trackDuration - 5, 'seek back from the end');
  });
  await check('seek shortcuts leave text editing and volume arrows intact', async () => {
    const bar = page.locator('.player-bar');
    await range(bar.getByRole('slider', { name: '播放进度' }), 20);
    const search = page.getByRole('textbox', { name: '搜索音声库' });
    await search.fill('');
    for (const key of ['a', 'd', 'ArrowLeft', 'ArrowRight']) {
      await search.press(key);
      assert(Math.abs((await audioState()).time - 20) < .1, 'search must retain ' + key);
    }
    assert.equal(await search.inputValue(), 'ad');
    await search.fill('');
    const volume = bar.getByRole('slider', { name: '音量', exact: true });
    const initial = await volume.inputValue();
    await volume.press(Number(initial) > 0 ? 'ArrowLeft' : 'ArrowRight');
    assert.notEqual(await volume.inputValue(), initial, 'native volume adjustment');
    assert(Math.abs((await audioState()).time - 20) < .1, 'volume arrows must not seek');
    await range(volume, initial);
    await bar.getByRole('button', { name: '播放', exact: true }).click();
  });
  await check('next track, queue, rate, volume, repeat and timer', async () => {
    await page.locator('.player-bar').getByRole('button', { name: '下一首', exact: true }).click();
    await poll(() => page.locator('.now-text button').textContent(), text => text === audioEntries[1].name.replace(/\.[^.]+$/, ''), 'next track title');
    await page.getByRole('button', { name: '播放队列', exact: true }).click();
    assert.equal(await page.locator('.queue-track').count(), 3);
    await page.locator('.queue-track').filter({ hasText: '03. 无SE测试' }).click();
    await poll(() => page.locator('.now-text button').textContent(), text => /03/.test(text), 'queue selects track');
    await page.getByRole('button', { name: '关闭队列', exact: true }).click();
    await page.getByRole('button', { name: '播放速度', exact: true }).click();
    await page.getByRole('menuitemradio', { name: '1.25×', exact: true }).click();
    await range(page.getByRole('slider', { name: '音量', exact: true }), .23);
    await poll(audioState, state => state?.rate === 1.25 && state.volume === .23, 'audio settings must take effect');
    await page.getByRole('button', { name: '循环模式：关闭', exact: true }).click();
    await page.getByRole('button', { name: '循环模式：列表循环', exact: true }).waitFor();
    await page.getByRole('button', { name: '睡眠定时', exact: true }).click();
    await page.getByRole('button', { name: '15 分钟后暂停', exact: true }).click();
    await page.getByRole('button', { name: '睡眠定时：剩余 15 分钟', exact: true }).waitFor();
    await page.getByRole('button', { name: '睡眠定时：剩余 15 分钟', exact: true }).click();
    await page.getByRole('button', { name: '播完当前音轨后暂停', exact: true }).click();
    await page.getByRole('button', { name: '睡眠定时：播完当前音轨后暂停', exact: true }).waitFor();
    await page.getByRole('button', { name: '睡眠定时：播完当前音轨后暂停', exact: true }).click();
    await page.getByRole('spinbutton', { name: '自定义睡眠定时分钟' }).fill('20');
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await page.getByRole('button', { name: '睡眠定时：剩余 20 分钟', exact: true }).waitFor();
    await page.getByRole('button', { name: '睡眠定时：剩余 20 分钟', exact: true }).click();
    await page.getByRole('button', { name: '关闭定时', exact: true }).click();
    await page.getByRole('button', { name: '睡眠定时', exact: true }).waitFor();
  });
  await check('player cover opens the playing work and restores its track list without changing playback or history', async () => {
    const bar = page.locator('.player-bar');
    const cover = bar.getByRole('button', { name: '查看正在播放的作品', exact: true });
    const detail = page.locator('.detail-page');
    const currentTracks = async () => {
      await detail.getByRole('heading', { name: work.title, exact: true }).waitFor();
      await detail.locator('.track-row.selected').filter({ hasText: '03. 无SE测试' }).waitFor();
      assert.equal(await detail.locator('.track-row').count(), 3);
      await detail.getByRole('button', { name: '作品信息', exact: true }).waitFor();
    };
    assert.equal(await bar.getByRole('button', { name: '专注播放', exact: true }).count(), 0);
    await page.locator('nav').getByRole('button', { name: /全部作品/ }).click();
    await page.locator('.library-page').waitFor();
    const playing = await poll(audioState, s => !s.paused && s.time > .3, 'playing before cover navigation');
    await cover.click();
    await currentTracks();
    await poll(audioState, s => !s.paused && s.src === playing.src && s.time > playing.time, 'cover keeps the same track playing');
    await bar.getByRole('button', { name: '暂停', exact: true }).click();
    await range(bar.getByRole('slider', { name: '播放进度' }), 12.5);
    const pausedAt = time => poll(audioState, s => s.paused && s.src === playing.src && Math.abs(s.time - time) < .1, 'paused position ' + time);
    await pausedAt(12.5);
    await detail.getByRole('button', { name: '作品信息', exact: true }).click();
    await detail.locator('.work-about').waitFor();
    await cover.press('Enter');
    await currentTracks();
    await detail.locator('.folder-tree button[title="有SE/WAV"]').click();
    assert.equal(await detail.locator('.track-row').count(), 2);
    await cover.click();
    await currentTracks();
    await pausedAt(12.5);
    await page.keyboard.press('Alt+ArrowLeft');
    await page.locator('.library-page').waitFor();
    await page.getByRole('button', { name: `查看 ${otherWork.title}`, exact: true }).click();
    const otherTitle = detail.getByRole('heading', { name: otherWork.title, exact: true });
    await otherTitle.waitFor();
    await cover.click();
    await currentTracks();
    await pausedAt(12.5);
    await page.keyboard.press('Alt+ArrowLeft');
    await otherTitle.waitFor();
    await page.keyboard.press('Alt+ArrowRight');
    await currentTracks();
    await pausedAt(12.5);
    await page.keyboard.press('d');
    await pausedAt(17.5);
    await page.keyboard.press('ArrowLeft');
    await pausedAt(2.5);
    await snapshot('playing-work.png');
  });
  await check('minimum window fits work details, player cover and seek controls', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(980, 700));
    await page.waitForFunction(() => innerWidth <= 1000 && innerHeight <= 720);
    report.minimumViewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, scale: devicePixelRatio }));
    await page.locator('nav').getByRole('button', { name: /全部作品/ }).click();
    await noOverflow(); await snapshot('narrow.png');
    await page.locator('.player-bar').getByRole('button', { name: '查看正在播放的作品', exact: true }).click();
    await page.locator('.detail-page .track-row.selected').filter({ hasText: '03. 无SE测试' }).waitFor();
    await noOverflow('.detail-page');
    await noOverflow('.player-bar');
    await checkSeekLayout('.player-bar .transport');
    await snapshot('narrow-playing-work.png');
  });
  await check('work detail subtitles allow seeking, language changes and return to tracks from the player cover', async () => {
    const detail = page.locator('.detail-page');
    await detail.locator('.detail-tabs button').filter({ hasText: /^字幕/ }).click();
    const panel = detail.locator('.track-subtitle-panel');
    await panel.locator('.track-subtitle-line').filter({ hasText: '第三句定点跳转字幕' }).click();
    await poll(audioState, state => state.paused && Math.abs(state.time - 10) < .1, 'selecting a subtitle seeks while paused');
    await noOverflow('.track-subtitle-panel');
    await snapshot('narrow-track-subtitles.png');
    await panel.getByRole('combobox', { name: '切换字幕' }).selectOption('无SE/MP3/03. 无SE测试.ja.lrc');
    await panel.locator('.track-subtitle-line').filter({ hasText: '一枚目の日本語字幕' }).waitFor();
    await page.locator('.player-bar').getByRole('button', { name: '查看正在播放的作品', exact: true }).click();
    await panel.waitFor({ state: 'hidden' });
    await detail.locator('.track-row.selected').filter({ hasText: '03. 无SE测试' }).waitFor();
    assert.equal(await detail.locator('.track-row').count(), 3);
    assert.ok(Math.abs((await audioState()).time - 10) < .1);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 960));
  });
  await check('six gentle light and dark appearances', async () => {
    await page.getByRole('button', { name: '偏好设置', exact: true }).click();
    assert.ok((await page.locator('.about-version-line').innerText()).includes(`v${version}`));
    const creatorLink = page.getByRole('link', { name: 'AI-driven by Taketo', exact: true });
    assert.equal(await creatorLink.getAttribute('href'), 'https://space.bilibili.com/24340298?spm_id_from=333.1007.0.0');
    for (const [label, id] of [['夜蓝', 'dark-blue'], ['墨绿', 'dark-green'], ['亮粉', 'light-pink'], ['雾蓝', 'light-blue'], ['米白', 'light-ivory'], ['暗粉', 'dark-pink']]) {
      await page.getByRole('button', { name: `${label}主题`, exact: true }).click();
      assert.equal(await page.locator('html').getAttribute('data-theme'), id);
      assert.equal(await page.getByRole('button', { name: `${label}主题`, exact: true }).getAttribute('aria-pressed'), 'true');
    }
    await page.getByRole('button', { name: '亮粉主题', exact: true }).click();
    await page.locator('nav').getByRole('button', { name: /全部作品/ }).click(); await snapshot('light.png');
    await page.getByRole('button', { name: '偏好设置', exact: true }).click();
    await page.getByRole('button', { name: '暗粉主题', exact: true }).click();
  });
  let saved;
  await check('persist non-null progress before restart', async () => {
    const pause = page.locator('.player-bar').getByRole('button', { name: '暂停', exact: true });
    if (await pause.count()) await pause.click();
    await range(page.locator('.player-bar').getByRole('slider', { name: '播放进度' }), 2.3);
    await page.locator('.player-bar').getByRole('button', { name: '前进 5 秒', exact: true }).click();
    saved = await poll(() => page.evaluate(() => window.onkyou.getLibrary()), library => library.settings.playback && Math.abs(library.settings.playback.currentTime - 7.3) < .1, 'saved playback');
    assert.equal(saved.settings.playback.workId, work.id); assert.match(saved.settings.playback.trackPath, /03/);
    assert.equal(saved.works.find(item => item.id === work.id).favorite, true);
    await app.close(); app = null;
  });
  await check('restart restores library, favorite, exact track, position and settings', async () => {
    await launch(); await page.locator('.work-card').first().waitFor();
    const restored = await page.evaluate(() => window.onkyou.getLibrary());
    assert.equal(restored.roots[0].path, fixtureRoot); assert.equal(restored.works.find(item => item.id === work.id).favorite, true);
    assert.equal(restored.playlists[0].id, playlistId); assert.equal(restored.playlists[0].name, '夜间收藏');
    assert.deepEqual(restored.playlists[0].workIds, [work.id]);
    assert.deepEqual(restored.settings.playback, saved.settings.playback);
    assert.equal(restored.settings.volume, .23); assert.equal(restored.settings.playbackRate, 1.25);
    await poll(audioState, state => state?.paused && Math.abs(state.time - 7.3) < .1 && state.duration === trackDuration, 'restored actual audio position');
    assert.match(await page.locator('.now-text button').textContent(), /03/);
    await page.locator('nav').getByRole('button', { name: /我的收藏/ }).click(); assert.equal(await page.locator('.work-card').count(), 1);
  });
  await check('deleting a playlist leaves indexed works and media intact', async () => {
    await page.locator('nav.playlist-shortcuts').getByRole('button', { name: /夜间收藏/ }).click();
    await page.getByRole('button', { name: '删除播放列表', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: '删除播放列表' });
    assert.match(await confirmation.innerText(), /原始文件不会删除/);
    await confirmation.getByRole('button', { name: '删除列表', exact: true }).click();
    const remaining = await poll(() => page.evaluate(() => window.onkyou.getLibrary()), library => library.playlists.length === 0, 'playlist deletion');
    assert.equal(remaining.works.length, 2);
    await poll(() => page.locator('.work-card').count(), count => count === 2, 'library cards after playlist deletion');
  });
  await check('desktop lyrics floating window: transparent, fallback bar, dual modes, resize, lock passthrough and 0.8s hover unlock', async () => {
    const toggleBtn = page.locator('.player-bar').getByRole('button', { name: '桌面歌词 (Ctrl+Shift+D)', exact: true });
    await toggleBtn.waitFor({ state: 'visible' });
    await toggleBtn.click();

    await poll(() => app.windows().find(w => w.url().includes('#desktop-lyrics')) ? true : false, ok => ok === true, 'desktop lyrics page exists');
    const lyricsPage = app.windows().find(w => w.url().includes('#desktop-lyrics'));
    assert.ok(lyricsPage, 'desktop lyrics page exists');
    await lyricsPage.waitForLoadState('networkidle');
    await lyricsPage.locator('.dl-root').waitFor({ state: 'visible' });

    const lock = page.locator('.player-options').getByRole('button', { name: '锁定桌面歌词 (Ctrl+Shift+L)', exact: true });
    await lock.waitFor();
    if (await page.evaluate(() => window.onkyou.getAudioFocus?.().then(state => state.supported))) {
      assert.ok(await lock.evaluate(el => el.nextElementSibling?.classList.contains('audio-focus')), 'audio focus sits next to lyric lock');
      const win = await app.browserWindow(page);
      const [width, height] = await win.evaluate(window => window.getSize());
      await win.evaluate(window => window.setSize(980, 700));
      await page.waitForFunction(() => innerWidth <= 1000);
      await noOverflow('.player-bar');
      await noOverflow('.player-options');
      assert.ok(await page.evaluate(() => {
        const options = document.querySelector('.player-options').getBoundingClientRect();
        const center = document.querySelector('.player-center').getBoundingClientRect();
        return options.left >= center.right && options.right <= innerWidth;
      }), 'player tools must not overlap the progress bar or leave the viewport');
      await snapshot('narrow-audio-focus.png');
      await win.evaluate((window, size) => window.setSize(...size), [width, height]);
      await win.dispose();
    }

    const windowProps = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('#desktop-lyrics'));
      return win ? { alwaysOnTop: win.isAlwaysOnTop(), bounds: win.getBounds() } : null;
    });
    assert.equal(windowProps.alwaysOnTop, true);
    assert.ok(windowProps.bounds.width >= 360 && windowProps.bounds.height >= 96);

    const bgColors = await lyricsPage.evaluate(() => ({
      html: getComputedStyle(document.documentElement).backgroundColor,
      body: getComputedStyle(document.body).backgroundColor,
    }));
    assert.equal(bgColors.html, 'rgba(0, 0, 0, 0)');
    assert.equal(bgColors.body, 'rgba(0, 0, 0, 0)');

    // Currently at track 03 (03. 无SE测试) at 7.3s -> 第二句桌面字幕
    await poll(async () => lyricsPage.locator('.dl-scroll-cue.is-active').innerText().catch(() => ''), text => text.includes('第二句桌面字幕'), 'scroll active cue matches current time');

    // Cycle subtitle file to Japanese track
    await lyricsPage.locator('.dl-controls').getByRole('button', { name: '切换字幕文件', exact: true }).click();
    await poll(async () => lyricsPage.locator('.dl-scroll-cue').first().innerText().catch(() => ''), text => text.includes('一枚目の日本語字幕'), 'cycle subtitle switches to Japanese track');

    // Switch back to Chinese subtitle and switch to compact dual-line mode
    await lyricsPage.locator('.dl-controls').getByRole('button', { name: '切换字幕文件', exact: true }).click();
    await poll(async () => lyricsPage.locator('.dl-scroll-cue').count(), count => count === 3, 'restored Chinese subtitle');
    await lyricsPage.locator('.dl-controls').getByRole('button', { name: '切换精简双行模式', exact: true }).click();
    await lyricsPage.locator('.dl-compact-stage').waitFor({ state: 'visible' });
    assert.equal(await lyricsPage.locator('.dl-compact-cue').count(), 2);
    assert.match(await lyricsPage.locator('.dl-compact-cue.is-current').innerText(), /第二句桌面字幕/);
    assert.match(await lyricsPage.locator('.dl-compact-cue.is-next').innerText(), /第三句定点跳转字幕/);

    // Toggle compact dual-line context to previous + current (anti-spoiler) and toggle back
    await lyricsPage.locator('.dl-controls').getByRole('button', { name: /双行显示：当前句与下一句/ }).click();
    await lyricsPage.locator('.dl-compact-stage.is-prev-mode').waitFor({ state: 'visible' });
    assert.equal(await lyricsPage.locator('.dl-compact-cue.is-next').count(), 0);
    assert.match(await lyricsPage.locator('.dl-compact-cue.is-prev').innerText(), /第一句桌面字幕/);
    assert.match(await lyricsPage.locator('.dl-compact-cue.is-current').innerText(), /第二句桌面字幕/);
    await lyricsPage.locator('.dl-controls').getByRole('button', { name: /双行显示：上一句与当前句/ }).click();
    await lyricsPage.locator('.dl-compact-stage:not(.is-prev-mode)').waitFor({ state: 'visible' });

    // Switch to track 01 without subtitles -> verify transparent fallback title bar
    await page.locator('.player-bar').getByRole('button', { name: '上一首', exact: true }).click();
    await page.locator('.player-bar').getByRole('button', { name: '上一首', exact: true }).click();
    await page.locator('.player-bar').getByRole('button', { name: '上一首', exact: true }).click();
    await lyricsPage.locator('.dl-fallback-stage').waitFor({ state: 'visible' });
    assert.match(await lyricsPage.locator('.dl-fallback-title').innerText(), /01\. 测试雨声/);

    // Switch back to track 03 and test font resize + drag bounds persistence
    await page.locator('.player-bar').getByRole('button', { name: '下一首', exact: true }).click();
    await page.locator('.player-bar').getByRole('button', { name: '下一首', exact: true }).click();
    await lyricsPage.locator('.dl-compact-stage').waitFor({ state: 'visible' });

    const beforeBounds = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('#desktop-lyrics'));
      return win.getBounds();
    });
    const seHandle = lyricsPage.locator('.dl-resize-se');
    const seBox = await seHandle.boundingBox();
    await lyricsPage.mouse.move(seBox.x + seBox.width / 2, seBox.y + seBox.height / 2);
    await lyricsPage.mouse.down();
    await lyricsPage.mouse.move(seBox.x + seBox.width / 2 + 44, seBox.y + seBox.height / 2 + 24);
    await lyricsPage.mouse.up();
    await poll(
      () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('#desktop-lyrics')).getBounds()),
      next => next.width >= beforeBounds.width + 20 && next.height >= beforeBounds.height + 10,
      'resize handle updates window bounds',
    );

    // Lock floating window -> controls disappear -> hover 0.8s on text reveals unlock button -> click unlock
    await lyricsPage.locator('.dl-controls').getByRole('button', { name: '锁定桌面歌词', exact: true }).click();
    await lyricsPage.locator('.dl-root.is-locked').waitFor({ state: 'visible' });
    assert.equal(await lyricsPage.locator('.dl-controls').count(), 0);

    const hitBox = await lyricsPage.locator('.dl-text-hit').first().boundingBox();
    assert.ok(hitBox, 'locked lyric text box exists');
    const hoverX = hitBox.x + hitBox.width / 2;
    const hoverY = hitBox.y + hitBox.height / 2;
    // Playwright's virtual pointer cannot move the real OS cursor read by a
    // click-through window. Supply the same position to Electron's polling path
    // in this test process only. The actual hit test and 800 ms timer still run.
    const resetCursor = await app.evaluateHandle(({ BrowserWindow, screen }, point) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('#desktop-lyrics'));
      const original = screen.getCursorScreenPoint;
      let phase = 0;
      screen.getCursorScreenPoint = () => {
        const bounds = win.getBounds();
        phase = 1 - phase;
        return { x: Math.round(bounds.x + point.x) + phase, y: Math.round(bounds.y + point.y) };
      };
      return () => { screen.getCursorScreenPoint = original; };
    }, { x: hoverX, y: hoverY });
    try {
      await lyricsPage.mouse.move(hoverX, hoverY);
      await lyricsPage.locator('.dl-unlock-btn').waitFor({ state: 'visible', timeout: 4000 });
      await snapshot('desktop-lyrics-locked-unlock.png');
    } finally {
      await resetCursor.evaluate(reset => reset());
      await resetCursor.dispose();
    }
    await lyricsPage.locator('.dl-unlock-btn').click();
    await lyricsPage.locator('.dl-root.is-unlocked').waitFor({ state: 'visible' });

    // Close desktop lyrics window before single-instance check
    await lyricsPage.locator('.dl-controls').getByRole('button', { name: '关闭桌面歌词', exact: true }).click();
    await poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), count => count === 1, 'desktop lyrics window closes cleanly');
  });
  let pairedToken = '';
  await check('sort options (RJ / release date) and bulk remove index with restore keep sources intact', async () => {
    await page.locator('aside.sidebar').getByRole('button', { name: /全部作品/ }).click();
    await poll(() => page.locator('.work-card').count(), count => count === 2, 'all works visible');
    const sortTrigger = page.getByRole('button', { name: '作品排序', exact: true });
    await sortTrigger.click();
    await page.getByRole('menuitemradio', { name: 'RJ 号升序', exact: true }).click();
    assert.match(await page.locator('.work-card .card-meta-id').first().innerText(), /RJ123456/);
    await sortTrigger.click();
    await page.getByRole('menuitemradio', { name: 'RJ 号降序', exact: true }).click();
    assert.match(await page.locator('.work-card .card-meta-id').first().innerText(), /RJ654321/);
    await sortTrigger.click();
    await page.getByRole('menuitemradio', { name: '发售日期降序', exact: true }).waitFor({ state: 'visible' });
    await page.getByRole('menuitemradio', { name: '发售日期升序', exact: true }).waitFor({ state: 'visible' });
    await page.getByRole('menuitemradio', { name: 'RJ 号升序', exact: true }).click();

    await page.getByRole('button', { name: '多选', exact: true }).click();
    await page.locator('.card-select-hit').last().click();
    await page.locator('.bulk-bar').getByRole('button', { name: '隐藏所选作品（不删除源文件）', exact: true }).click();
    await poll(() => page.locator('.work-card').count(), count => count === 1, 'work hidden from library');
    await page.getByRole('button', { name: '多选', exact: true }).click();
    await page.locator('.bulk-bar').getByRole('button', { name: /浏览已隐藏的作品/ }).click();
    const hiddenDialog = page.getByRole('dialog', { name: '已隐藏的作品' });
    await hiddenDialog.locator('.hidden-work-card').waitFor({ state: 'visible' });
    assert.ok(await hiddenDialog.locator('.hidden-work-card .cover').count() === 1);
    assert.match(await hiddenDialog.locator('.hidden-work-card .card-footer').innerText(), /轨/);
    await hiddenDialog.getByRole('button', { name: '列表视图', exact: true }).click();
    await hiddenDialog.locator('.hidden-work-collection.work-list').waitFor({ state: 'visible' });
    await hiddenDialog.locator('.hidden-work-card').getByRole('button', { name: /恢复显示/ }).click();
    await poll(() => hiddenDialog.locator('.hidden-work-card').count(), count => count === 0, 'hidden work restored from dialog');
    await hiddenDialog.getByRole('button', { name: '关闭', exact: true }).click();
    await poll(() => page.locator('.work-card').count(), count => count === 2, 'both works back in library');

    await page.locator('.card-select-hit').last().click();
    await page.locator('.bulk-bar').getByRole('button', { name: '删除所选作品及源文件', exact: true }).click();
    const deleteDialog = page.getByRole('dialog', { name: '删除音声作品与源文件' });
    await deleteDialog.getByRole('button', { name: '移入系统回收站', exact: true }).waitFor({ state: 'visible' });
    await deleteDialog.getByRole('button', { name: '永久删除源文件', exact: true }).click();
    const permanentDialog = page.getByRole('dialog', { name: '确认永久删除源文件' });
    await permanentDialog.getByRole('button', { name: '确认永久删除', exact: true }).waitFor({ state: 'visible' });
    await permanentDialog.getByRole('button', { name: '返回', exact: true }).click();
    await deleteDialog.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('button', { name: '完成多选', exact: true }).click();
  });
  let syncPort = 0;
  await check('single instance guard keeps exactly one main window across duplicate launches', async () => {
    const electronExe = require('electron');
    const env = { ...process.env, ONKYOU_TEST: '1', ONKYOU_DATA_DIR: appDataDir, ONKYOU_TEST_PORT: '0' };
    delete env.ELECTRON_RUN_AS_NODE; delete env.ONKYOU_DEV_URL;
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
    const extras = [0, 1].map(() => spawn(electronExe, [root], { env, stdio: 'ignore' }));
    const codes = await Promise.all(extras.map(proc => new Promise((resolve, reject) => {
      const timer = setTimeout(() => { try { proc.kill(); } catch {} reject(new Error('重复实例未及时退出')); }, 8000);
      proc.once('exit', code => { clearTimeout(timer); resolve(code); });
    })));
    assert.deepEqual(codes, [0, 0]);
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
  });
  await check('mobile access pairs by QR, removes stop button and keeps running after app exit', async () => {
    await page.locator('aside.sidebar').getByRole('button', { name: '手机收听', exact: true }).click();
    await page.getByRole('heading', { name: '手机收听', exact: true }).waitFor();
    const status = await page.evaluate(() => window.onkyou.startLan('127.0.0.1'));
    assert.equal(status.active, true);
    syncPort = status.port;
    await page.locator('.lan-hero.is-active').waitFor({ timeout: 10000 });
    assert.equal(await page.getByRole('button', { name: '停止手机访问', exact: true }).count(), 0);
    await page.getByRole('button', { name: '前往偏好设置关闭服务', exact: true }).waitFor();
    await page.getByRole('button', { name: '生成配对码', exact: true }).click();
    await page.locator('.lan-qr img').waitFor();
    assert.match(await page.locator('.lan-qr img').getAttribute('src'), /^data:image\/png;base64,/);
    const code = (await page.locator('.lan-code').textContent()).trim();
    assert.match(code, /^\d{8}$/);
    const paired = await httpsRequest(syncPort, '/v1/pair', { method: 'POST', body: { code, deviceName: 'UI-Test-Phone' } });
    assert.equal(paired.status, 200);
    pairedToken = JSON.parse(paired.body.toString('utf8')).token;
    await snapshot('mobile-access.png');
    await app.close(); app = null;
    const afterExit = await httpsRequest(syncPort, '/v1/library', { token: pairedToken });
    assert.equal(afterExit.status, 200);
    assert.equal(JSON.parse(afterExit.body.toString('utf8')).works.length, 2);
  });
  await check('relaunch attaches to running sync daemon and only preferences toggle stops it', async () => {
    await launch();
    await page.locator('aside.sidebar').getByRole('button', { name: '手机收听', exact: true }).click();
    await page.locator('.lan-hero.is-active').waitFor({ timeout: 8000 });
    await page.locator('.lan-device').filter({ hasText: 'UI-Test-Phone' }).waitFor();
    await page.getByRole('button', { name: '前往偏好设置关闭服务', exact: true }).click();
    await page.getByRole('heading', { name: '偏好设置', exact: true }).waitFor();
    const toggle = page.getByRole('switch', { name: '后台常驻同步服务', exact: true });
    await toggle.waitFor({ state: 'visible' });
    await poll(() => toggle.getAttribute('aria-checked'), value => value === 'true', 'background sync aria-checked true');
    await toggle.click();
    await poll(() => page.evaluate(() => window.onkyou.getBackgroundSyncStatus()), status => status?.enabled === false && status?.active === false && status?.daemonRunning === false, 'background sync stops daemon cleanly');
    await poll(() => toggle.getAttribute('aria-checked'), value => value === 'false', 'background sync aria-checked false');
    await assert.rejects(httpsRequest(syncPort, '/v1/library', { token: pairedToken }), /ECONNREFUSED|ECONNRESET/);
    await page.locator('aside.sidebar').getByRole('button', { name: '手机收听', exact: true }).click();
    await page.locator('.lan-hero:not(.is-active)').waitFor();
    await page.locator('.lan-device').filter({ hasText: 'UI-Test-Phone' }).getByRole('button', { name: '撤销访问', exact: true }).click();
    await page.locator('.lan-no-devices').waitFor();
  });
  await check('source WAV files unchanged and no renderer errors or external requests', async () => {
    assert.deepEqual(await Promise.all(trackPaths.map(async file => hash(await fs.readFile(file)))), originalHashes);
    assert.deepEqual(report.pageErrors, []); assert.deepEqual(report.consoleErrors, []); assert.deepEqual(report.blockedNetwork, []);
  });
})().catch(error => { report.failure = error.stack; process.exitCode = 1; }).finally(async () => {
  if (app) await app.close().catch(error => { report.closeError = error.message; });
  await syncClient.stop().catch(() => {});
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(path.join(output, 'ui-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ passed: report.checks.filter(item => item.passed).length, total: report.checks.length, report: 'test-results/ui-report.json', failure: report.failure }));
});
