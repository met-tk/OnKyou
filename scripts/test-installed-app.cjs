'use strict';
// Runs inside Windows Sandbox only; no host data or network is used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { _electron: electron } = require('playwright');
const input = 'C:\\Input';
const output = 'C:\\Output';
const dataDir = path.join(process.env.LOCALAPPDATA, 'OnKyou');
const installDir = path.join(process.env.LOCALAPPDATA, 'Programs', 'OnKyou');
const media = 'C:\\OnKyouMedia\\RJ123456 Test audio';
const mode = process.argv[2];
if (process.env.USERNAME !== 'WDAGUtilityAccount') throw new Error('Run this test only inside Windows Sandbox.');
(async () => {
  if (mode === 'seed') {
    fs.mkdirSync(media, { recursive: true });
    const samples = 44100 * 3, wav = Buffer.alloc(44 + samples * 2);
    wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(44100, 24); wav.writeUInt32LE(88200, 28);
    wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
    fs.writeFileSync(path.join(media, '01 test.wav'), wav);
    fs.copyFileSync(path.join(input, 'icon.png'), path.join(media, 'cover.png'));
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; delete env.ONKYOU_DATA_DIR; delete env.ONKYOU_TEST; delete env.ONKYOU_DEV_URL;
  const app = await electron.launch({ executablePath: path.join(installDir, 'OnKyou.exe'), env, timeout: 60000 });
  try {
    const page = await app.firstWindow();
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    const userData = await app.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(userData.toLowerCase(), path.join(dataDir, 'chromium').toLowerCase());
    await page.waitForFunction(() => !!window.onkyou);
    if (mode === 'seed') {
      const library = await page.evaluate(folder => window.onkyou.addRoot(folder), media);
      assert.equal(library.works.length, 1);
      await page.evaluate(async id => {
        await window.onkyou.updateWork(id, { favorite: true });
        await window.onkyou.saveSettings({ volume: 0.24, playbackRate: 1.25 });
      }, library.works[0].id);
      const occupied = spawnSync(path.join(installDir, 'unins000.exe'), ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCLOSEAPPLICATIONS', `/LOG=${output}\\occupied-uninstall.log`], { timeout: 30000, windowsHide: true });
      assert.equal(occupied.error, undefined);
      assert.notEqual(occupied.status, 0, 'uninstall must reject a running application');
      assert(fs.existsSync(path.join(installDir, 'OnKyou.exe')));
      assert(fs.existsSync(path.join(dataDir, 'library.json')));
      const upgrade = spawnSync(path.join(input, 'OnKyou-0.3.0-setup-win-x64.exe'), ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCLOSEAPPLICATIONS', `/LOG=${output}\\occupied-upgrade.log`], { timeout: 30000, windowsHide: true });
      assert.equal(upgrade.error, undefined);
      assert.notEqual(upgrade.status, 0, 'upgrade must reject a running application');
    } else {
      const library = await page.evaluate(() => window.onkyou.getLibrary());
      assert.equal(library.works.length, 1);
      assert.equal(library.works[0].favorite, true);
      assert.equal(library.settings.volume, 0.24);
      assert.equal(library.settings.playbackRate, 1.25);
      await page.locator('.work-card').first().waitFor();
      await page.locator('.work-card img').first().evaluate(img => img.decode());
      await page.screenshot({ path: path.join(output, 'installed-library.png'), animations: 'disabled' });
    }
    assert.equal(errors.length, 0);
    fs.writeFileSync(path.join(output, `app-${mode}.json`), JSON.stringify({ mode, userData, passed: true, errors }));
  } finally { await app.close(); }
})().catch(e => { fs.writeFileSync(path.join(output, `app-${mode}-error.txt`), e.stack); console.error(e); process.exitCode = 1; });
