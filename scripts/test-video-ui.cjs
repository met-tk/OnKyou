'use strict';

// Run after npm run build. Exercise real MP4 loading through the isolated desktop library.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { _electron: electron } = require('playwright');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'test-results', `video-${Date.now()}`);
const library = path.join(output, 'library');
const work = path.join(library, 'RJ123456 播放测试');

async function recordClip(page, width, height) {
  const bytes = await page.evaluate(async ([width, height]) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const stream = canvas.captureStream(10);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/mp4;codecs=vp9' });
    const chunks = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    const stopped = new Promise((resolve, reject) => {
      recorder.onstop = resolve;
      recorder.onerror = event => reject(event.error);
    });
    recorder.start();
    for (let i = 0; i < 10; i++) {
      ctx.fillStyle = i % 2 ? '#333' : '#444';
      ctx.fillRect(0, 0, width, height);
      await new Promise(resolve => setTimeout(resolve, 110));
    }
    recorder.stop();
    await stopped;
    stream.getTracks().forEach(track => track.stop());
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  }, [width, height]);
  assert.ok(bytes.length, `MP4 recording failed at ${width} × ${height}`);
  await fs.writeFile(path.join(work, `${width}x${height}.mp4`), Buffer.from(bytes));
}

async function checkLayout(player) {
  const problems = await player.evaluate(() => {
    const issues = [];
    const video = document.querySelector('video');
    const frame = video.getBoundingClientRect();
    if (frame.x || frame.y || Math.abs(frame.width - innerWidth) > 1 || Math.abs(frame.height - innerHeight) > 1 ||
        getComputedStyle(video).objectFit !== 'contain') issues.push({ frame: frame.toJSON(), innerWidth, innerHeight });
    const controls = [...document.querySelectorAll('.controls input, .controls .icon-button, .time, #center-play')]
      .filter(el => el.checkVisibility({ opacityProperty: true }));
    const rects = controls.map(el => el.getBoundingClientRect());
    for (const [i, rect] of rects.entries()) {
      if (rect.left < 0 || rect.right > innerWidth || rect.top < 0 || rect.bottom > innerHeight ||
          controls[i].scrollWidth > controls[i].clientWidth + 1) issues.push(controls[i].id);
      for (const [j, other] of rects.entries()) {
        if (j < i && rect.left < other.right && rect.right > other.left && rect.top < other.bottom && rect.bottom > other.top)
          issues.push(`${controls[i].id} overlaps ${controls[j].id}`);
      }
    }
    return issues;
  });
  assert.deepEqual(problems, []);
}

async function run() {
  await fs.mkdir(work, { recursive: true });
  const env = { ...process.env, ONKYOU_TEST: '1', ONKYOU_DATA_DIR: path.join(output, 'data'), ONKYOU_TEST_PORT: '0' };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ONKYOU_DEV_URL;
  const app = await electron.launch({ args: [root], env });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => { void document.documentElement.requestFullscreen().catch(() => {}); });
    await recordClip(page, 960, 540);
    await recordClip(page, 540, 960);
    assert.equal(await page.evaluate(() => Boolean(document.fullscreenElement)), false, 'fullscreen stays denied outside the video window');
    await fs.writeFile(path.join(work, 'broken.mp4'), 'invalid');
    const [item] = (await page.evaluate(folder => window.onkyou.addRoot(folder), library)).works;
    const entries = await page.evaluate(id => window.onkyou.getEntries(id), item.id);
    const videos = entries.filter(entry => entry.type === 'video');
    assert.equal(videos.length, 3);
    for (const entry of videos) {
      const opened = app.waitForEvent('window');
      await page.evaluate(([id, file]) => window.onkyou.openVideo(id, file), [item.id, entry.path]);
      const player = await opened;
      const win = await app.browserWindow(player);
      player.setDefaultTimeout(5000);
      if (entry.name === 'broken.mp4') {
        await player.locator('#error').waitFor();
        await checkLayout(player);
        await player.close();
        continue;
      }
      await player.waitForFunction(() => document.querySelector('video')?.videoWidth > 0);
      const initial = await player.evaluate(() => {
        const video = document.querySelector('video');
        video.pause();
        return { width: innerWidth, height: innerHeight, ratio: video.videoWidth / video.videoHeight };
      });
      console.log(entry.name, initial);
      assert.ok(Math.abs(initial.width / initial.height - initial.ratio) < 0.02 || initial.width <= 320 || initial.height <= 240);
      for (const [width, height] of [[320, 240], [380, 660], [440, 265], [680, 370], [980, 420]]) {
        await win.evaluate((w, size) => w.setContentSize(...size), [width, height]);
        await player.waitForFunction(([w, h]) => Math.abs(innerWidth - w) <= 1 && Math.abs(innerHeight - h) <= 1, [width, height]);
        await checkLayout(player);
        if (width === 320) {
          await player.locator('#speed').click();
          await player.locator('[data-speed="2"]').click();
          assert.equal(await player.locator('video').evaluate(v => v.playbackRate), 2);
          await player.locator('#mute').click();
          await player.locator('.muted-icon').waitFor();
        }
      }
      await player.locator('#fullscreen').click();
      await player.locator('.exit-fullscreen-icon').waitFor();
      await checkLayout(player);
      await player.keyboard.press('f');
      await player.locator('.fullscreen-icon').waitFor();
      await player.locator('#play').click();
      await player.locator('.pause-icon').waitFor();
      await player.close();
    }
    // Delay a portrait source beyond the sizing deadline, then make a manual resize.
    await app.evaluate(({ session }) => {
      session.defaultSession.webRequest.onBeforeRequest((details, done) => {
        if (details.url.startsWith('onkyou-media:')) setTimeout(() => done({}), 1800);
        else done({});
      });
    });
    const opened = app.waitForEvent('window');
    const portrait = videos.find(entry => entry.name === '540x960.mp4');
    await page.evaluate(([id, file]) => window.onkyou.openVideo(id, file), [item.id, portrait.path]);
    const delayed = await opened;
    assert.equal(await delayed.locator('video').evaluate(v => v.videoWidth), 0);
    const win = await app.browserWindow(delayed);
    await win.evaluate(w => w.setContentSize(640, 460));
    await delayed.waitForFunction(() => document.querySelector('video').videoWidth === 540, null, { timeout: 10000 });
    assert.ok(await delayed.evaluate(() => Math.abs(innerWidth - 640) <= 1 && Math.abs(innerHeight - 460) <= 1));
    await checkLayout(delayed);
    await delayed.close();
    console.log('PASS desktop video sizing, controls and fullscreen');
  } finally {
    await app.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
