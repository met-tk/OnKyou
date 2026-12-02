'use strict';
const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
(async () => {
  const dataDir = path.join(root, 'test-results', `packaged-${Date.now()}`);
  await fs.mkdir(dataDir, { recursive: true });
  await fs.copyFile(path.join(root, '.data', 'library.json'), path.join(dataDir, 'library.json'));
  const env = { ...process.env, ONKYOU_TEST: '1', ONKYOU_DATA_DIR: dataDir };
  delete env.ELECTRON_RUN_AS_NODE; delete env.ONKYOU_DEV_URL;
  const app = await electron.launch({ executablePath: path.join(root, 'release', `OnKyou-${require('../package.json').version}-portable-win-x64`, 'OnKyou.exe'), args: ['--test-mode'], env, timeout: 30000 });
  try {
    const page = await app.firstWindow({ timeout: 30000 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('.work-card').first().waitFor({ timeout: 120000 });
    const library = await page.evaluate(() => window.onkyou.getLibrary());
    assert(library.works.length > 0);
    const allAges = library.works.find(work => work.rjId === 'RJ382764');
    assert(allAges, 'Read-only real-media smoke fixture must be available');
    await page.getByRole('textbox', { name: '搜索音声库' }).fill(allAges.rjId);
    await page.locator('.work-card img').first().evaluate(img => img.decode());
    await page.locator('.work-card .cover-button').first().click();
    await page.locator('.track-row').first().waitFor();
    await page.getByRole('slider', { name: '音量', exact: true }).evaluate(element => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, '0');
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.getByRole('button', { name: '播放作品', exact: true }).click();
    await page.waitForFunction(() => { const audio = document.querySelector('audio'); return audio && !audio.paused && audio.currentTime > .25 && Number.isFinite(audio.duration); }, null, { timeout: 20000 });
    const playback = await page.locator('audio').evaluate(audio => ({ playing: !audio.paused, duration: audio.duration, currentTime: audio.currentTime, volume: audio.volume }));
    assert.equal(playback.volume, 0);
    await page.locator('.player-bar').getByRole('button', { name: '暂停', exact: true }).click();
    assert.equal(errors.length, 0);
    const report = { packaged: await app.evaluate(({ app }) => app.isPackaged), works: library.works.length, covers: library.works.filter(work => work.coverUrl).length, audioTracks: library.works.reduce((sum, work) => sum + work.audioCount, 0), realAllAgesAudio: playback, errors };
    await fs.writeFile(path.join(root, 'test-results', 'packaged-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
