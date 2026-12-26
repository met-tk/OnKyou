'use strict';

// Browser-level regression for the Android UI. Uses a synthetic native bridge;
// no real library, paired device, or network service is touched.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs/promises');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const mobile = path.join(root, 'mobile');
const output = path.join(root, 'test-results');
const url = 'http://127.0.0.1:5176/';
const workId = 'a'.repeat(24);
const otherId = 'b'.repeat(24);
const trackId = 'c'.repeat(24);
const videoId = 'd'.repeat(24);
const img1Id = '9'.repeat(24);
const img2Id = '8'.repeat(24);
const subCnId = '1'.repeat(24);
const subJaId = '2'.repeat(24);
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const LONG_TITLE = '01_这是一个非常长非常长用于验证移动端播放器主标题与迷你播放器自动滚动显示完整内容的测试音轨标题_Extended_Mix';
const work = {
  id: workId, title: '测试音声', rjId: 'RJ123456', circle: '测试社团', cvs: ['声优甲', '声优乙'],
  tags: ['ASMR', '睡眠', '耳语', '治愈', '双声道'], releaseDate: '2026-01-15', ageCategory: '全年龄',
  description: '用于验证紧凑模式隐藏简介的作品介绍文本', coverUrl: null, audioCount: 1, videoCount: 1,
  formats: ['WAV', 'MP4'], addedAt: '2026-01-01T00:00:00Z', modifiedAt: '2026-01-01T00:00:00Z', favorite: false,
};
const fixture = {
  library: { revision: 1, works: [work, { ...work, id: otherId, title: '另一部作品', cvs: [], tags: ['剧情'], audioCount: 0, videoCount: 0 }], playlists: [{ id: 'late-night', name: '深夜收藏', workIds: [workId] }] },
  entries: [
    { id: 'e'.repeat(24), path: '第一章', name: '第一章', parent: '', type: 'folder', size: 0, extension: '', url: null },
    { id: 'f'.repeat(24), path: '第一章/夜晚', name: '夜晚', parent: '第一章', type: 'folder', size: 0, extension: '', url: null },
    { id: trackId, path: `第一章/夜晚/${LONG_TITLE}.wav`, name: `${LONG_TITLE}.wav`, parent: '第一章/夜晚', type: 'audio', size: 100, extension: '.wav', url: `/v1/works/${workId}/tracks/${trackId}` },
    { id: videoId, path: '第一章/夜晚/特典.mp4', name: '特典.mp4', parent: '第一章/夜晚', type: 'video', size: 200, extension: '.mp4', url: `/v1/works/${workId}/videos/${videoId}` },
    { id: img1Id, path: '第一章/夜晚/插画01.jpg', name: '插画01.jpg', parent: '第一章/夜晚', type: 'image', size: 300, extension: '.jpg', url: `/v1/works/${workId}/images/${img1Id}` },
    { id: img2Id, path: '封面差分.jfif', name: '封面差分.jfif', parent: '', type: 'image', size: 320, extension: '.jfif', url: `/v1/works/${workId}/images/${img2Id}` },
    { id: subCnId, path: '第一章/夜晚/01.zh.lrc', name: '01.zh.lrc', parent: '第一章/夜晚', type: 'text', size: 120, extension: '.lrc', url: `/v1/works/${workId}/subtitles/${subCnId}` },
    { id: subJaId, path: '第一章/夜晚/01.ja.lrc', name: '01.ja.lrc', parent: '第一章/夜晚', type: 'text', size: 120, extension: '.lrc', url: `/v1/works/${workId}/subtitles/${subJaId}` },
  ],
  subtitles: [
    { id: subCnId, path: '第一章/夜晚/01.zh.lrc', name: '01.zh.lrc', parent: '第一章/夜晚', extension: '.lrc', format: 'lrc', label: '01.zh.lrc', matched: true, score: 112, url: `/v1/works/${workId}/subtitles/${subCnId}` },
    { id: subJaId, path: '第一章/夜晚/01.ja.lrc', name: '01.ja.lrc', parent: '第一章/夜晚', extension: '.lrc', format: 'lrc', label: '01.ja.lrc', matched: true, score: 110, url: `/v1/works/${workId}/subtitles/${subJaId}` },
  ],
  subtitleContents: {
    [subCnId]: {
      id: subCnId,
      path: '第一章/夜晚/01.zh.lrc',
      name: '01.zh.lrc',
      format: 'lrc',
      timed: true,
      cues: [
        { startMs: 1000, endMs: null, text: '第一句中文台词' },
        { startMs: 12000, endMs: null, text: '第二句当前高亮台词' },
        { startMs: 25000, endMs: null, text: '第三句点击跳转台词' },
        { startMs: 32000, endMs: null, text: '第四句滚动占位文本' },
        { startMs: 40000, endMs: null, text: '第五句滚动占位文本' },
        { startMs: 48000, endMs: null, text: '第六句滚动占位文本' },
        { startMs: 55000, endMs: null, text: '第七句滚动占位文本' },
      ],
    },
    [subJaId]: {
      id: subJaId,
      path: '第一章/夜晚/01.ja.lrc',
      name: '01.ja.lrc',
      format: 'lrc',
      timed: true,
      cues: [
        { startMs: 1000, endMs: null, text: '最初の日本語セリフ' },
        { startMs: 25000, endMs: null, text: '三番目のセリフ' },
      ],
    },
  },
  playback: { workId, entryId: trackId, source: 'lan', title: LONG_TITLE, artist: '测试社团', coverPath: null, playing: true, error: null, positionMs: 15000, durationMs: 60000, index: 0, count: 1, repeatMode: 0, shuffle: false, queue: [{ workId, entryId: trackId, title: LONG_TITLE, artist: '测试社团' }], sleepMode: 'off', sleepRemainingMs: 0 },
  tinyPng: TINY_PNG,
};

async function ready() {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Mobile Vite preview did not start.');
}

(async () => {
  const server = spawn(process.execPath, [path.join(mobile, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', '5176', '--strictPort'], {
    cwd: mobile, stdio: 'ignore', windowsHide: true,
  });
  let browser;
  try {
    await ready();
    await fs.mkdir(output, { recursive: true });
    browser = await chromium.launch({ headless: true, executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' });
    for (const width of [390, 360, 320]) {
      const page = await browser.newPage({ viewport: { width, height: width === 320 ? 568 : 844 }, deviceScaleFactor: 1 });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(data => {
        window.androidBridge = {};
        window.__controls = [];
        window.__sleepCalls = [];
        window.__floatingCalls = [];
        window.__minimized = false;
        window.__creatorOpened = false;
        let video = null;
        window.__videoSubtitleRequests = [];
        const floatingState = { enabled: false, locked: false, overlayGranted: true, ignoringBatteryOptimizations: true };
        const localLib = {
          revision: 1,
          roots: data.__withLocalRoots ? [{ id: 'root-1', treeUri: 'content://test/tree', name: '手机本地测试', workCount: 2, error: '' }] : [],
          works: data.__withLocalRoots ? [
            { ...data.library.works[0], rootId: 'root-1', formats: ['FLAC', 'MP4'], metadataStatus: 'synced' },
            { ...data.library.works[1], rootId: 'root-1', formats: ['MP3'], metadataStatus: 'local' },
          ] : [],
          playlists: [{ id: 'local-pl', name: '睡前本地列表', workIds: [data.library.works[0].id] }],
        };
        const names = [
          'getPairing', 'request', 'image', 'getPlayback', 'addListener', 'removeListener',
          'openVideo', 'openCreatorProfile', 'openExternalUrl', 'play', 'control', 'setSleep',
          'disconnect', 'pair', 'scan', 'minimize', 'setSystemBarBackground',
          'localGetLibrary', 'localGetSettings', 'localSaveSettings', 'localClearMetadataCache',
          'localPickRoot', 'localRemoveRoot', 'localRescan', 'localGetEntries', 'localGetText',
          'localGetTrackSubtitles', 'localGetSubtitle', 'localUpdateWork', 'localPickCover',
          'localCreatePlaylist', 'localRenamePlaylist', 'localDeletePlaylist',
          'localAddWorkToPlaylist', 'localRemoveWorkFromPlaylist', 'localSyncMetadata',
          'localBatchSyncMetadata', 'localImage',
          'getFloatingLyricsState', 'setFloatingLyrics', 'setFloatingLyricsSubtitle', 'requestBatteryOptimizationExemption',
        ];
        window.Capacitor = {
          PluginHeaders: [{ name: 'OnKyouMobile', methods: names.map(name => ({ name, rtype: name === 'addListener' ? 'callback' : 'promise' })) }],
          nativePromise: async (_plugin, method, options) => {
            if (method === 'getPairing') return { pairing: data.__withLocalRoots ? null : { host: '192.168.1.2', port: 38271, deviceId: 'test-device' } };
            if (method === 'localGetLibrary' || method === 'localRescan') return localLib;
            if (method === 'localGetSettings' || method === 'localSaveSettings') return { scraperLocale: options?.scraperLocale || 'zh_cn', scraperSleepIntervalMs: options?.scraperSleepIntervalMs ?? 300 };
            if (method === 'localGetEntries') return { entries: data.entries };
            if (method === 'localGetText') return { text: '测试台本内容\n第二行' };
            if (method === 'localGetTrackSubtitles') return { trackId: data.playback.entryId, subtitles: data.subtitles };
            if (method === 'localGetSubtitle') return data.subtitleContents[options.subtitleId] || { id: options.subtitleId, path: '', name: '', format: 'lrc', timed: false, cues: [] };
            if (method === 'localUpdateWork') {
              const target = localLib.works.find(w => w.id === options.workId);
              if (target) Object.assign(target, options.patch);
              return { work: target, library: localLib };
            }
            if (method === 'localSyncMetadata') {
              const target = localLib.works.find(w => w.id === options.workId);
              if (target) { target.metadataStatus = 'synced'; target.seriesName = '测试系列'; }
              return { work: target, library: localLib };
            }
            if (method === 'localBatchSyncMetadata') return { total: 2, synced: 1, failed: 0, skipped: 1, failures: [], library: localLib };
            if (method === 'localImage' || method === 'image') return { fileUri: data.tinyPng };
            if (method === 'request') {
              if (video && options.path.includes(`/tracks/${video.entryId}/subtitles`)) window.__videoSubtitleRequests.push(options.path);
              if (options.path === '/v1/library') return { data: data.library };
              if (options.path === `/v1/works/${data.playback.workId}/entries`) return { data: { entries: data.entries } };
              if (options.path === `/v1/works/${data.playback.workId}/tracks/${data.playback.entryId}/subtitles`) return { data: { trackId: data.playback.entryId, subtitles: data.subtitles } };
              const subMatch = /^\/v1\/works\/[^/]+\/subtitles\/([^/]+)$/.exec(options.path);
              if (subMatch && data.subtitleContents[subMatch[1]]) return { data: data.subtitleContents[subMatch[1]] };
              return { data: { entries: [] } };
            }
            if (method === 'getPlayback') return video ?? (data.__withLocalRoots ? { ...data.playback, source: 'local' } : data.playback);
            if (method === 'openVideo') {
              window.__videoOpened = options.path;
              video = { ...data.playback, ...options, video: true, queue: [], title: options.title + data.playback.title };
              window.__onPlayback(video);
              return {};
            }
            if (method === 'openCreatorProfile') { window.__creatorOpened = true; return {}; }
            if (method === 'openExternalUrl') { window.__externalOpened = options.url; return {}; }
            if (method === 'control') {
              window.__controls.push(options);
              if (video && ['play', 'pause'].includes(options.action)) {
                video = { ...video, playing: options.action === 'play' };
                window.__onPlayback(video);
              } else if (video && options.action === 'closeVideo') {
                video = null;
                window.__onPlayback({ ...data.playback, playing: false });
              }
              return {};
            }
            if (method === 'setSleep') { window.__sleepCalls.push(options); return {}; }
            if (method === 'getFloatingLyricsState' || method === 'requestBatteryOptimizationExemption') return { ...floatingState };
            if (method === 'setFloatingLyrics') {
              window.__floatingCalls.push(options);
              if (typeof options?.enabled === 'boolean') floatingState.enabled = options.enabled;
              if (typeof options?.locked === 'boolean') floatingState.locked = options.locked;
              return { ...floatingState };
            }
            if (method === 'minimize') { window.__minimized = true; return {}; }
            return {};
          },
          nativeCallback: async (_plugin, method, options, callback) => {
            if (method === 'addListener' && options.eventName === 'playback') window.__onPlayback = callback;
            return 'test-listener';
          },
        };
      }, fixture);
      await page.goto(url, { waitUntil: 'networkidle' });
      await page.getByRole('heading', { name: '音声库', exact: true }).waitFor();
      assert.equal(await page.locator('.library-screen .brand-lockup, .library-screen img[src="/icon.png"]').count(), 0, 'library must not repeat app branding');
      assert.equal(await page.locator('.work-card').count(), 2);
      assert.match(await page.locator('.work-card').first().innerText(), /声优甲/);
      await page.screenshot({ path: path.join(output, `mobile-library-${width}.png`) });
      await page.getByRole('button', { name: '浏览播放列表' }).click();
      await page.getByRole('dialog', { name: '播放列表' }).waitFor();
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), '关闭播放列表', 'drawer must receive focus');
      assert.equal(await page.locator('.library-screen').evaluate(element => element.inert), true, 'background must be inert while drawer is open');
      await page.screenshot({ path: path.join(output, `mobile-playlists-${width}.png`) });
      await page.getByRole('dialog', { name: '播放列表' }).locator('.playlist-item').filter({ hasText: '深夜收藏' }).click();
      await page.getByRole('heading', { name: '深夜收藏', exact: true }).waitFor();
      assert.equal(await page.locator('.work-card').count(), 1);
      assert.equal(await page.locator('.library-screen').evaluate(element => element.inert), false, 'drawer close must restore background focusability');
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), '浏览播放列表', 'drawer close must restore trigger focus');
      await page.getByRole('button', { name: '浏览播放列表' }).click();
      await page.evaluate(() => window.dispatchEvent(new Event('onkyou:back')));
      assert.equal(await page.getByRole('dialog', { name: '播放列表' }).count(), 0, 'back must close the drawer first');
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), '浏览播放列表');
      await page.getByRole('button', { name: '浏览播放列表' }).click();
      await page.getByRole('dialog', { name: '播放列表' }).getByRole('button', { name: /全部作品/ }).click();
      assert.equal(await page.locator('.work-card').count(), 2);
      await page.evaluate(() => {
        const spacer = document.createElement('div');
        spacer.id = 'preview-scroll-spacer';
        spacer.style.height = '1800px';
        document.querySelector('.library-screen').append(spacer);
        window.scrollTo(0, 620);
      });
      const toolbar = await page.locator('.library-toolbar').boundingBox();
      const search = await page.locator('.search-field').boundingBox();
      const playlists = await page.locator('.playlist-trigger').boundingBox();
      assert(toolbar && search && playlists && toolbar.y >= -1 && toolbar.y < 2, 'search toolbar must stay at the top while scrolling');
      assert(Math.abs(search.y - playlists.y) <= 1, 'search and playlist trigger must share a row');
      assert(search.width >= (width === 320 ? 210 : 240), `search field too narrow at ${width}px`);
      await page.evaluate(() => { document.querySelector('#preview-scroll-spacer').remove(); window.scrollTo(0, 0); });
      await page.getByRole('button', { name: '设置', exact: true }).last().click();
      await page.getByRole('heading', { name: '外观主题' }).waitFor();
      assert.equal(await page.locator('.theme-choice').count(), 6);
      assert((await page.locator('.settings-version').innerText()).includes(`版本 ${require('../mobile/package.json').version}`));
      const creatorLink = page.getByRole('link', { name: 'AI-driven by Taketo', exact: true });
      assert.equal(await creatorLink.getAttribute('href'), 'https://space.bilibili.com/24340298?spm_id_from=333.1007.0.0');
      await creatorLink.click();
      assert.equal(await page.evaluate(() => window.__creatorOpened), true, 'creator link must invoke native openCreatorProfile');
      await page.screenshot({ path: path.join(output, `mobile-settings-dark-${width}.png`) });
      for (const [name, id] of [['夜蓝', 'night-blue'], ['墨绿', 'ink-green'], ['亮粉', 'light-pink'], ['雾蓝', 'mist-blue'], ['米白', 'warm-cream'], ['暗粉', 'dark-pink']]) {
        await page.getByRole('button', { name: new RegExp(`主题：${name}$`) }).click();
        assert.equal(await page.locator('html').getAttribute('data-theme'), id);
        const colors = await page.evaluate(() => ({
          canvas: getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim(),
          meta: document.querySelector('meta[name="theme-color"]').content,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        }));
        assert.equal(colors.meta, colors.canvas, `${id} system bar color does not match the theme`);
        assert(colors.overflow <= 1, `${id} has horizontal overflow at ${width}px`);
        if (width === 390) await page.screenshot({ path: path.join(output, `mobile-settings-${id}-${width}.png`) });
      }
      await page.getByRole('button', { name: '亮色主题：亮粉' }).click();
      assert.equal(await page.locator('html').getAttribute('data-theme'), 'light-pink');
      assert.equal(await page.locator('meta[name="theme-color"]').getAttribute('content'), '#f5eff2');
      await page.screenshot({ path: path.join(output, `mobile-settings-light-${width}.png`) });
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('heading', { name: '音声库', exact: true }).waitFor();
      assert.equal(await page.locator('html').getAttribute('data-theme'), 'light-pink', 'theme must survive restart');
      await page.getByRole('button', { name: '设置', exact: true }).last().click();
      await page.getByRole('button', { name: '暗色主题：暗粉' }).click();
      await page.getByRole('group', { name: '音声库视图' }).getByRole('button', { name: '三栏', exact: true }).click();
      await page.getByRole('button', { name: '音声库', exact: true }).last().click();
      assert.equal(await page.locator('.work-grid').getAttribute('data-columns'), '3', '3-column layout must apply');
      assert(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 1, `3-column layout overflows at ${width}px`);
      await page.getByRole('button', { name: '设置', exact: true }).last().click();
      await page.getByRole('group', { name: '音声库视图' }).getByRole('button', { name: '单栏', exact: true }).click();
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByRole('heading', { name: '音声库', exact: true }).waitFor();
      assert.equal(await page.locator('.work-grid').getAttribute('data-columns'), '1', '1-column layout must persist');
      await page.getByRole('button', { name: '设置', exact: true }).last().click();
      await page.getByRole('group', { name: '音声库视图' }).getByRole('button', { name: '双栏', exact: true }).click();
      const workLayoutGroup = page.getByRole('group', { name: '作品详情布局' });
      assert.equal(await workLayoutGroup.getByRole('button', { name: '经典', exact: true }).getAttribute('aria-pressed'), 'true', 'work detail layout must default to classic (collapse disabled)');
      await page.getByRole('button', { name: '音声库', exact: true }).last().click();
      assert.equal(await page.locator('.work-grid').getAttribute('data-columns'), '2', '2-column layout must restore');
      await page.locator('.work-card').first().click();
      await page.getByRole('button', { name: '按社团筛选：测试社团' }).waitFor({ state: 'visible' });
      await page.getByRole('button', { name: '按声优筛选：声优甲' }).waitFor({ state: 'visible' });
      assert.equal(await page.locator('.work-compact-dock').count(), 0, 'classic mode must not render collapse dock');
      assert.equal(await page.locator('.work-desc').count(), 1, 'classic mode must show description');
      if (width === 390) await page.screenshot({ path: path.join(output, 'mobile-work-classic-390.png') });
      await page.getByRole('button', { name: '返回音声库' }).click();
      await page.getByRole('button', { name: '设置', exact: true }).last().click();
      await page.getByRole('group', { name: '作品详情布局' }).getByRole('button', { name: '紧凑', exact: true }).click();
      await page.getByRole('button', { name: '音声库', exact: true }).last().click();
      await page.locator('.work-card').first().click();
      await page.locator('.work-compact-hero').waitFor({ state: 'visible' });
      assert.equal(await page.locator('.work-compact-dock').count(), 0, 'compact mode must not mount fixed dock');
      assert.equal(await page.locator('.work-desc').count(), 0, 'compact mode must hide work description');
      assert.equal(await page.locator('.work-subbar-code').textContent(), 'RJ123456', 'compact mode subbar must show RJ id');
      assert.equal(await page.locator('.work-subbar-play').count(), 0, 'compact mode subbar must not show play button');
      const compactCheck = await page.evaluate(async () => {
        const spacer = document.createElement('div');
        spacer.id = 'compact-scroll-spacer';
        spacer.style.height = '1000px';
        document.querySelector('.track-section').append(spacer);
        window.scrollTo(0, 0);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const hero = document.querySelector('.work-compact-hero');
        const cover = document.querySelector('.ref-compact-cover-wrap')?.getBoundingClientRect();
        const rjBadge = document.querySelector('.cover-badge-rj')?.textContent || '';
        const dateBadge = document.querySelector('.cover-badge-date')?.textContent || '';
        const trackFontSize = parseFloat(getComputedStyle(document.querySelector('.folder-row')).fontSize);
        const pills = [...hero.querySelectorAll('.ref-pill')];
        const heroRect = hero.getBoundingClientRect();
        const clipped = pills.filter(n => { const r = n.getBoundingClientRect(); return r.left < heroRect.left - 1 || r.right > heroRect.right + 1; }).map(n => n.textContent || '');
        const tagCount = hero.querySelectorAll('.ref-pill.is-tag').length;
        const circleCount = hero.querySelectorAll('.ref-pill.is-circle').length;
        const cvCount = hero.querySelectorAll('.ref-pill.is-cv').length;
        window.scrollTo(0, 260);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const scrolledTop = hero.getBoundingClientRect().top;
        window.scrollTo(0, 0);
        document.querySelector('#compact-scroll-spacer')?.remove();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        return {
          coverW: cover?.width ?? 0,
          coverH: cover?.height ?? 0,
          rjBadge, dateBadge, trackFontSize, clipped, tagCount, circleCount, cvCount, scrolledTop,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      const expectedRefSize = width <= 340 ? 82 : 96;
      assert(Math.abs(compactCheck.coverW - expectedRefSize) <= 1 && Math.abs(compactCheck.coverH - expectedRefSize) <= 1, `compact cover size invalid (${compactCheck.coverW}x${compactCheck.coverH})`);
      assert.equal(compactCheck.rjBadge, 'RJ123456', 'compact cover must show RJ badge');
      assert.equal(compactCheck.dateBadge, '2026-01-15', 'compact cover must show release date badge');
      assert(compactCheck.trackFontSize >= 14.5, `track/folder font size must be enlarged (${compactCheck.trackFontSize})`);
      assert.equal(compactCheck.tagCount, 5, 'compact mode must show all 5 tags');
      assert.equal(compactCheck.circleCount, 1, 'compact mode must show circle pill');
      assert.equal(compactCheck.cvCount, 2, 'compact mode must show all CV pills');
      assert.deepEqual(compactCheck.clipped, [], `compact pills clipped: ${compactCheck.clipped.join(', ')}`);
      assert(compactCheck.scrolledTop < 0, `compact hero must scroll away instead of staying fixed (${compactCheck.scrolledTop})`);
      assert(compactCheck.overflow <= 1, `compact mode overflows at ${width}px`);
      if (width === 390 || width === 320) await page.screenshot({ path: path.join(output, `mobile-work-compact-${width}.png`) });
      await page.getByRole('button', { name: '返回音声库' }).click();
      await page.getByRole('button', { name: '设置', exact: true }).last().click();
      await page.getByRole('group', { name: '作品详情布局' }).getByRole('button', { name: '折叠悬停', exact: true }).click();
      await page.getByRole('button', { name: '音声库', exact: true }).last().click();
      await page.locator('.work-card').first().click();
      await page.getByRole('button', { name: '按社团筛选：测试社团' }).waitFor({ state: 'visible' });
      await page.getByRole('button', { name: '按声优筛选：声优甲' }).waitFor({ state: 'visible' });
      await page.evaluate(async () => {
        const spacer = document.createElement('div');
        spacer.id = 'work-collapse-spacer';
        spacer.style.height = '1400px';
        document.querySelector('.track-section').append(spacer);
        window.scrollTo(0, 0);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      });
      const expandedState = await page.locator('.work-screen').evaluate(el => ({
        docked: el.dataset.docked,
        heroOpacity: Number(getComputedStyle(el.querySelector('.work-hero-collapse-group')).opacity),
        actionBarVisible: Boolean(el.querySelector('.work-action-bar')),
      }));
      assert.equal(expandedState.docked, 'false', 'work header must start expanded');
      assert.equal(expandedState.heroOpacity, 1, 'hero collapse group must start opaque');
      assert.equal(expandedState.actionBarVisible, true, '1.0.22 work action bar must remain visible');
      await page.evaluate(async () => {
        window.scrollTo(0, 140);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      });
      const midState = await page.evaluate(() => {
        const motion = document.querySelector('.hero-cover-motion');
        const transform = motion?.style.transform || '';
        const scaleMatch = /scale\(([-0-9.]+)\)/.exec(transform);
        const txMatch = /translate3d\(([-0-9.]+)px/.exec(transform);
        return {
          scale: scaleMatch ? Number(scaleMatch[1]) : 1,
          tx: txMatch ? Number(txMatch[1]) : 0,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      assert(midState.scale > 0.2 && midState.scale < 0.95, `cover must scale smoothly during scroll (${midState.scale})`);
      assert(midState.tx < 0, `cover must translate left toward dock slot (${midState.tx})`);
      assert(midState.overflow <= 1, `collapsing work header overflows at ${width}px`);
      if (width === 390) await page.screenshot({ path: path.join(output, 'mobile-work-collapsing-390.png') });
      await page.evaluate(async () => {
        window.scrollTo(0, 520);
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      });
      const dockedCheck = await page.evaluate(() => {
        const el = document.querySelector('.work-screen');
        const subbar = document.querySelector('.work-subbar').getBoundingClientRect();
        const dockEl = document.querySelector('.work-compact-dock');
        const dock = dockEl.getBoundingClientRect();
        const dockBg = document.querySelector('.work-dock-bg');
        const dockBgStyle = dockBg ? getComputedStyle(dockBg) : null;
        const dockCover = document.querySelector('.work-compact-cover').getBoundingClientRect();
        const subbarPlayCount = document.querySelectorAll('.work-subbar-play').length;
        const expandBtn = document.querySelector('.work-subbar-expand')?.getBoundingClientRect();
        const actionBtnCount = document.querySelectorAll('.work-subbar-action').length;
        const chipEls = [...dockEl.querySelectorAll('.ref-pill')];
        const clippedChips = chipEls
          .filter(node => {
            const r = node.getBoundingClientRect();
            return r.left < dock.left - 1 || r.right > dock.right + 1;
          })
          .map(node => node.textContent || '');
        return {
          docked: el.dataset.docked,
          interactive: el.dataset.dockInteractive,
          subbarY: subbar.y,
          subbarBottom: subbar.y + subbar.height,
          dockY: dock.y,
          dockH: dock.height,
          backdropFilter: dockBgStyle?.backdropFilter || 'none',
          coverW: dockCover.width,
          coverH: dockCover.height,
          rjBadge: dockEl.querySelector('.cover-badge-rj')?.textContent || '',
          dateBadge: dockEl.querySelector('.cover-badge-date')?.textContent || '',
          title: dockEl.querySelector('.ref-compact-title')?.textContent || '',
          tagCount: dockEl.querySelectorAll('.ref-pill.is-tag').length,
          ageText: dockEl.querySelector('.ref-pill.is-age')?.textContent || '',
          circleText: dockEl.querySelector('.ref-pill.is-circle')?.textContent || '',
          cvCount: dockEl.querySelectorAll('.ref-pill.is-cv').length,
          clippedChips,
          subbarPlayCount,
          actionBtnCount,
          expandW: expandBtn?.width ?? 0,
          expandH: expandBtn?.height ?? 0,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      assert.equal(dockedCheck.docked, 'true', 'work header must dock after scrolling down');
      assert.equal(dockedCheck.interactive, 'true', 'compact dock must become interactive when docked');
      assert(dockedCheck.subbarY >= -1 && dockedCheck.subbarY <= 2, `subbar must stick at top (${dockedCheck.subbarY})`);
      assert(Math.abs(dockedCheck.dockY - dockedCheck.subbarBottom) <= 2, 'compact dock must align flush under subbar');
      assert(dockedCheck.dockH >= 120, `expanded dock card must be >= 120px tall (${dockedCheck.dockH})`);
      assert.equal(dockedCheck.backdropFilter, 'none', 'dock background must avoid expensive backdrop-filter blur');
      assert(Math.abs(dockedCheck.coverW - expectedRefSize) <= 1 && Math.abs(dockedCheck.coverH - expectedRefSize) <= 1, `dock cover size invalid (${dockedCheck.coverW}x${dockedCheck.coverH})`);
      assert.equal(dockedCheck.rjBadge, 'RJ123456', 'dock cover must show RJ badge');
      assert.equal(dockedCheck.dateBadge, '2026-01-15', 'dock cover must show release date badge');
      assert(dockedCheck.title.includes('测试音声'), 'compact dock title must show work title');
      assert.equal(dockedCheck.tagCount, 5, 'all 5 tags must render in dock');
      assert.equal(dockedCheck.ageText, '全年龄', 'age pill must render in dock');
      assert.equal(dockedCheck.circleText, '测试社团', 'circle pill must render in dock');
      assert.equal(dockedCheck.cvCount, 2, 'all 2 CV pills must render in dock');
      assert.deepEqual(dockedCheck.clippedChips, [], `dock pills must wrap cleanly without horizontal clipping: ${dockedCheck.clippedChips.join(', ')}`);
      assert.equal(dockedCheck.subbarPlayCount, 0, 'subbar must not show duplicate play button when docked');
      assert(dockedCheck.actionBtnCount >= 1, 'subbar must retain non-duplicate action buttons');
      assert(dockedCheck.expandW >= 32 && dockedCheck.expandH >= 32, 'subbar expand button size invalid');
      assert(dockedCheck.overflow <= 1, `docked work header overflows at ${width}px`);
      if (width === 390 || width === 320) await page.screenshot({ path: path.join(output, `mobile-work-docked-${width}.png`) });
      await page.locator('.work-subbar-expand').click();
      await page.waitForFunction(() => window.scrollY <= 1, undefined, { timeout: 5000 });
      await page.evaluate(async () => {
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      });
      const restoredState = await page.locator('.work-screen').evaluate(el => {
        const motion = el.querySelector('.hero-cover-motion');
        const transform = motion?.style.transform || '';
        const scaleMatch = /scale\(([-0-9.]+)\)/.exec(transform);
        const txMatch = /translate3d\(([-0-9.]+)px/.exec(transform);
        return {
          docked: el.dataset.docked,
          scale: scaleMatch ? Number(scaleMatch[1]) : 1,
          tx: txMatch ? Number(txMatch[1]) : 0,
          groupOpacity: Number(getComputedStyle(el.querySelector('.work-hero-collapse-group')).opacity),
        };
      });
      assert.equal(restoredState.docked, 'false', 'work header must restore expanded state');
      assert.equal(restoredState.scale, 1, 'cover scale must return to 1');
      assert.equal(restoredState.tx, 0, 'cover tx must return to 0');
      assert.equal(restoredState.groupOpacity, 1, 'hero collapse group opacity must return to 1');
      await page.evaluate(() => { document.querySelector('#work-collapse-spacer')?.remove(); window.scrollTo(0, 0); });
      await page.locator('.work-tags button').filter({ hasText: '#ASMR' }).click();
      assert.equal(await page.locator('.work-card').count(), 1, 'tag filter must keep only exact matches');
      await page.screenshot({ path: path.join(output, `mobile-filter-${width}.png`) });
      await page.locator('.mini-player .marquee-box.is-scrolling').waitFor({ state: 'visible' });
      await page.locator('.mini-player').click();
      await page.locator('.player-title h1.marquee-box.is-scrolling').waitFor({ state: 'visible' });
      await page.getByRole('button', { name: '睡眠定时' }).click();
      await page.getByRole('dialog', { name: '睡眠定时' }).waitFor({ state: 'visible' });
      await page.getByRole('dialog', { name: '睡眠定时' }).getByRole('button', { name: '15 分钟', exact: true }).click();
      assert(await page.evaluate(() => window.__sleepCalls.some(item => item.mode === 'timer' && item.minutes === 15)), 'preset sleep timer must call native setSleep');
      await page.getByRole('button', { name: '15:00 后暂停' }).click();
      await page.getByRole('dialog', { name: '睡眠定时' }).getByRole('button', { name: /播完当前音轨后暂停/ }).click();
      assert(await page.evaluate(() => window.__sleepCalls.some(item => item.mode === 'track')), 'track-end sleep timer must call native setSleep');
      await page.getByRole('button', { name: '播完本曲暂停' }).click();
      await page.getByLabel('自定义分钟（1~240）').fill('45');
      await page.getByRole('button', { name: '开始定时', exact: true }).click();
      assert(await page.evaluate(() => window.__sleepCalls.some(item => item.mode === 'timer' && item.minutes === 45)), 'custom sleep timer must call native setSleep');
      await page.getByRole('button', { name: '45:00 后暂停' }).click();
      await page.getByRole('button', { name: '关闭定时', exact: true }).click();
      assert(await page.evaluate(() => window.__sleepCalls.some(item => item.mode === 'off')), 'cancel sleep timer must call native setSleep off');
      const seekButtons = page.locator('.player-art .art-seek');
      assert.equal(await seekButtons.count(), 2, '15-second buttons must flank the cover');
      for (const button of await seekButtons.all()) {
        const box = await button.boundingBox();
        assert(box && box.width >= 48 && box.height >= 48, '15-second touch target is too small');
      }
      const controls = await page.locator('.player-controls').boundingBox();
      assert(controls && controls.x >= -1 && controls.x + controls.width <= width + 1, `player controls overflow at ${width}px`);
      for (const button of await page.locator('.player-controls button').all()) {
        const box = await button.boundingBox();
        assert(box && box.width >= 48 && box.height >= 48, 'player control touch target is too small');
      }
      if (width === 320) { await page.locator('.player-controls').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(output, 'mobile-player-320.png') }); }
      const artBoxBefore = await page.locator('.player-art').boundingBox();
      await page.getByRole('button', { name: '查看滚动字幕' }).click();
      await page.locator('.subtitle-panel').waitFor({ state: 'visible' });
      assert.equal(await page.locator('.player-art .art-seek').count(), 0, 'Plan A hides 15s seek buttons while subtitle panel is open');
      const artBoxAfter = await page.locator('.player-art').boundingBox();
      assert(
        artBoxBefore && artBoxAfter && (width === 320 ? artBoxAfter.height >= 170 : artBoxAfter.height > artBoxBefore.height + 60),
        'subtitle view must expand upward to use upper player space',
      );
      await page.getByRole('button', { name: '第三句点击跳转台词' }).click();
      assert(await page.evaluate(() => window.__controls.some(item => item.action === 'seek' && item.value === 25000)), 'clicking subtitle cue must seek audio');
      await page.getByRole('combobox', { name: '切换字幕' }).selectOption(subJaId);
      await page.getByRole('button', { name: '最初の日本語セリフ' }).waitFor({ state: 'visible' });
      assert(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 1, `subtitle view overflows at ${width}px`);
      if (width === 390) await page.screenshot({ path: path.join(output, 'mobile-player-subtitle-390.png') });
      await page.getByRole('button', { name: '退出字幕' }).click();
      await page.getByRole('button', { name: '查看滚动字幕' }).waitFor({ state: 'visible' });
      await page.getByRole('button', { name: '查看滚动字幕' }).click();
      await page.locator('.subtitle-panel').waitFor({ state: 'visible' });
      await page.evaluate(() => window.dispatchEvent(new Event('onkyou:back')));
      await page.getByRole('button', { name: '查看滚动字幕' }).waitFor({ state: 'visible' });
      await page.getByRole('button', { name: /播放模式：顺序播放/ }).click();
      assert(await page.evaluate(() => window.__controls.some(item => item.action === 'repeat' && item.value === 1)), 'repeat mode control missing');
      await page.getByRole('button', { name: '查看所属作品' }).click();
      const track = page.locator(`[data-entry-id="${trackId}"]`);
      await track.waitFor({ state: 'visible' });
      assert.match(await track.getAttribute('class'), /active/, 'current track must remain highlighted');
      assert.equal(await page.locator('.folder-row[aria-expanded="true"]').count(), 2, 'both parent folders must expand');
      await page.waitForTimeout(450);
      await page.evaluate(async () => {
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      });
      const locateCheck = await page.evaluate(id => {
        const el = document.querySelector('.work-screen');
        const target = document.querySelector(`[data-entry-id="${id}"]`);
        const subbar = document.querySelector('.work-subbar')?.getBoundingClientRect();
        const dock = document.querySelector('.work-compact-dock')?.getBoundingClientRect();
        const mini = document.querySelector('.mini-player')?.getBoundingClientRect();
        const box = target?.getBoundingClientRect();
        const dockActive = el?.dataset.dockInteractive === 'true' || el?.dataset.docked === 'true';
        const obstructedTop = dockActive && dock ? dock.bottom : (subbar?.bottom ?? 0);
        const miniTop = mini ? mini.top : window.innerHeight;
        return {
          found: Boolean(box),
          top: box?.top ?? 0,
          bottom: box?.bottom ?? 0,
          obstructedTop,
          miniTop,
        };
      }, trackId);
      assert(locateCheck.found, 'located track must exist');
      assert(locateCheck.top >= locateCheck.obstructedTop - 2, `located track obscured by top chrome (${locateCheck.top} < ${locateCheck.obstructedTop})`);
      assert(locateCheck.bottom <= locateCheck.miniTop + 2, `located track obscured by mini player (${locateCheck.bottom} > ${locateCheck.miniTop})`);
      await page.screenshot({ path: path.join(output, `mobile-located-track-${width}.png`) });
      await page.locator('.video-row').click();
      assert.equal(await page.evaluate(() => window.__videoOpened), `/v1/works/${workId}/videos/${videoId}`);
      const videoBar = page.getByRole('group', { name: '视频播放' });
      await videoBar.getByText('0:15 / 1:00').waitFor();
      await videoBar.locator('.marquee-box.is-scrolling').waitFor();
      assert.equal(await videoBar.getByRole('button').count(), 3);
      assert(await videoBar.getByRole('button').evaluateAll(buttons => buttons.every(button => !button.innerText && button.title && button.getAttribute('aria-label'))));
      assert.equal(await page.locator('.video-row.active[aria-current="true"]').count(), 1);
      assert.equal(await page.locator('.player-screen, .track-row.active:not(.video-row)').count(), 0);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
      if (width === 390) await page.screenshot({ path: path.join(output, 'mobile-video-mini-390.png') });
      await videoBar.getByRole('button', { name: '暂停视频' }).click();
      await videoBar.getByRole('button', { name: '继续播放视频' }).press('Enter');
      await videoBar.getByRole('button', { name: '暂停视频' }).waitFor();
      await videoBar.locator('.video-mini-source').click();
      await page.locator('.video-row').click();
      await videoBar.getByRole('button', { name: '返回视频画面' }).press('Space');
      assert.deepEqual(await page.evaluate(() => window.__controls.slice(-5).map(c => c.action)), ['pause', 'play', 'showVideo', 'showVideo', 'showVideo']);
      assert.equal(await page.locator('.player-screen').count(), 0);
      assert.deepEqual(await page.evaluate(() => window.__videoSubtitleRequests), []);
      await videoBar.getByRole('button', { name: '关闭视频' }).click();
      await videoBar.waitFor({ state: 'detached' });
      await page.locator(`[data-entry-id="${trackId}"].active`).waitFor();
      await page.getByRole('tab', { name: '图片 (2)' }).click();
      assert.equal(await page.locator('.work-image-card').count(), 2, 'work gallery tab must display all work images');
      await page.locator('.work-image-card').first().click();
      await page.getByRole('dialog', { name: /图片查看：/ }).waitFor({ state: 'visible' });
      await page.getByRole('button', { name: '下一张图片', exact: true }).click();
      await page.getByText('2 / 2').waitFor({ state: 'visible' });
      await page.getByRole('button', { name: '放大查看', exact: true }).click();
      await page.getByRole('button', { name: '还原大小', exact: true }).waitFor({ state: 'visible' });
      await page.evaluate(() => window.dispatchEvent(new Event('onkyou:back')));
      await page.locator('.lightbox-overlay').waitFor({ state: 'detached' });
      await page.getByRole('tab', { name: '目录', exact: true }).click();
      await page.evaluate(() => window.dispatchEvent(new Event('onkyou:back')));
      await page.getByRole('heading', { name: '音声库', exact: true }).waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event('onkyou:back')));
      await page.locator('.work-hero h1').getByText('测试音声').waitFor();
      await page.getByRole('button', { name: '按社团筛选：测试社团' }).click();
      await page.locator('.active-filter').getByText('社团：测试社团').waitFor({ state: 'visible' });
      assert.equal(await page.locator('.work-card').count(), 2, 'circle filter must match both works from same circle');
      await page.evaluate(() => window.dispatchEvent(new Event('onkyou:back')));
      await page.locator('.work-hero h1').getByText('测试音声').waitFor();
      await page.locator('.mini-player').click();
      await page.locator('.player-credits').getByRole('button', { name: '按声优筛选：声优甲' }).click();
      await page.locator('.active-filter').getByText('声优：声优甲').waitFor({ state: 'visible' });
      assert.equal(await page.locator('.work-card').count(), 1, 'CV filter must match works with selected CV');
      await page.evaluate(() => window.dispatchEvent(new Event('onkyou:back')));
      await page.locator('.player-credits').getByRole('button', { name: '按社团筛选：测试社团' }).waitFor({ state: 'visible' });
      await page.getByRole('button', { name: '收起播放器' }).click();
      await page.locator('.work-hero h1').getByText('测试音声').waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event('onkyou:back')));
      await page.getByRole('heading', { name: '音声库', exact: true }).waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event('onkyou:back')));
      await page.waitForFunction(() => window.__minimized);
      await page.getByRole('button', { name: '设置', exact: true }).last().click();
      await page.getByRole('button', { name: '断开这台电脑' }).click();
      await page.getByRole('heading', { name: '连接电脑' }).waitFor();
      await page.getByRole('button', { name: '设置', exact: true }).click();
      assert.equal(await page.locator('.theme-choice').count(), 6, 'theme selection must remain available before pairing');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert(overflow <= 1, `horizontal overflow at ${width}px: ${overflow}`);
      assert.deepEqual(errors, []);
      await page.close();
      console.log(`PASS mobile preview ${width}px: CV, tag, back navigation, repeat, track location, video mini-player, layout`);
    }

    // Smoke test local library mode at 390px: format filter, list view, multi-select, work edit/match, queue & shuffle.
    {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(data => {
        window.androidBridge = {};
        window.__controls = [];
        window.__floatingCalls = [];
        window.__localSubtitles = [];
        const floatingState = { enabled: false, locked: false, overlayGranted: true, ignoringBatteryOptimizations: true };
        const localLib = {
          revision: 1,
          roots: [{ id: 'root-1', treeUri: 'content://test/tree', name: '手机本地测试', workCount: 2, error: '' }],
          works: [
            { ...data.library.works[0], rootId: 'root-1', formats: ['FLAC', 'MP4'], metadataStatus: 'synced' },
            { ...data.library.works[1], rootId: 'root-1', formats: ['MP3'], metadataStatus: 'local' },
          ],
          playlists: [{ id: 'local-pl', name: '睡前本地列表', workIds: [data.library.works[0].id] }],
        };
        const names = [
          'getPairing', 'request', 'image', 'getPlayback', 'addListener', 'removeListener',
          'openVideo', 'openCreatorProfile', 'openExternalUrl', 'play', 'control', 'setSleep',
          'disconnect', 'pair', 'scan', 'minimize', 'setSystemBarBackground',
          'localGetLibrary', 'localGetSettings', 'localSaveSettings', 'localClearMetadataCache',
          'localPickRoot', 'localRemoveRoot', 'localRescan', 'localGetEntries', 'localGetText',
          'localGetTrackSubtitles', 'localGetSubtitle', 'localUpdateWork', 'localPickCover',
          'localCreatePlaylist', 'localRenamePlaylist', 'localDeletePlaylist',
          'localAddWorkToPlaylist', 'localRemoveWorkFromPlaylist', 'localSyncMetadata',
          'localBatchSyncMetadata', 'localImage',
          'getFloatingLyricsState', 'setFloatingLyrics', 'setFloatingLyricsSubtitle', 'requestBatteryOptimizationExemption',
        ];
        window.Capacitor = {
          PluginHeaders: [{ name: 'OnKyouMobile', methods: names.map(name => ({ name, rtype: name === 'addListener' ? 'callback' : 'promise' })) }],
          nativePromise: async (_plugin, method, options) => {
            if (method === 'getPairing') return { pairing: null };
            if (method === 'localGetLibrary' || method === 'localRescan') return localLib;
            if (method === 'localGetSettings') return { scraperLocale: 'zh_cn', scraperSleepIntervalMs: 300 };
            if (method === 'localGetEntries') return { entries: data.entries };
            if (method === 'localGetText') return { text: '本地文本内容' };
            if (method === 'localGetTrackSubtitles') {
              window.__localSubtitles.push(options.trackId);
              return { trackId: data.playback.entryId, subtitles: data.subtitles };
            }
            if (method === 'localGetSubtitle') return data.subtitleContents[options.subtitleId];
            if (method === 'localUpdateWork') {
              const target = localLib.works.find(w => w.id === options.workId);
              if (target) Object.assign(target, options.patch);
              return { work: target, library: localLib };
            }
            if (method === 'localSyncMetadata') {
              const target = localLib.works.find(w => w.id === options.workId);
              if (target) { target.metadataStatus = 'synced'; target.seriesName = '测试系列'; }
              return { work: target, library: localLib };
            }
            if (method === 'localBatchSyncMetadata') return { total: 2, synced: 1, failed: 0, skipped: 1, failures: [], library: localLib };
            if (method === 'localImage' || method === 'image') return { fileUri: data.tinyPng };
            if (method === 'getPlayback') return { ...data.playback, source: 'local' };
            if (method === 'getFloatingLyricsState' || method === 'requestBatteryOptimizationExemption') return { ...floatingState };
            if (method === 'setFloatingLyrics') {
              window.__floatingCalls.push(options);
              if (typeof options?.enabled === 'boolean') floatingState.enabled = options.enabled;
              if (typeof options?.locked === 'boolean') floatingState.locked = options.locked;
              return { ...floatingState };
            }
            if (method === 'control') { window.__controls.push(options); return {}; }
            return {};
          },
          nativeCallback: async (_plugin, method, options, callback) => {
            if (method === 'addListener' && options.eventName === 'playback') window.__onPlayback = callback;
            return 'test-listener';
          },
        };
      }, fixture);
      await page.goto(url, { waitUntil: 'networkidle' });
      await page.getByRole('heading', { name: '音声库', exact: true }).waitFor();
      assert.equal(await page.locator('.work-card').count(), 2);
      await page.getByRole('group', { name: '格式筛选' }).getByRole('button', { name: 'FLAC', exact: true }).click();
      assert.equal(await page.locator('.work-card').count(), 1);
      await page.getByRole('group', { name: '格式筛选' }).getByRole('button', { name: '全部', exact: true }).click();
      await page.getByRole('button', { name: '多选作品' }).click();
      await page.getByRole('toolbar', { name: '批量操作' }).waitFor({ state: 'visible' });
      await page.getByRole('button', { name: '退出多选' }).first().click();
      await page.getByRole('button', { name: '批量匹配 DLsite 资料' }).click();
      await page.locator('.batch-banner').getByText(/匹配完成/).waitFor({ state: 'visible' });
      await page.locator('.work-card').first().click();
      await page.getByRole('button', { name: '编辑与匹配资料' }).click();
      await page.getByRole('button', { name: '从 DLsite 匹配' }).click();
      await page.locator('.work-meta').getByText('测试系列').waitFor({ state: 'visible' });
      await page.locator('.mini-player').click();
      await page.locator('.player-controls .mode-control').click();
      await page.locator('.player-controls .mode-control').click();
      await page.locator('.player-controls .mode-control').click();
      assert(await page.evaluate(() => window.__controls.some(c => c.action === 'shuffle' && c.value === 1)), 'shuffle action missing');
      await page.getByRole('button', { name: '开启桌面歌词' }).click();
      await page.getByRole('button', { name: '关闭桌面歌词' }).waitFor({ state: 'visible' });
      assert(await page.evaluate(() => window.__floatingCalls.some(c => c.enabled === true && c.locked === false)), 'floating lyrics toggle missing');
      await page.getByRole('button', { name: '播放队列' }).click();
      await page.getByRole('dialog', { name: '播放队列' }).waitFor({ state: 'visible' });
      await page.locator('.queue-row').first().click();
      assert(await page.evaluate(() => window.__controls.some(c => c.action === 'jump' && c.value === 0)), 'queue jump action missing');
      await page.getByRole('button', { name: '播放队列' }).click();
      await page.getByRole('dialog', { name: '播放队列' }).waitFor();
      await page.evaluate(state => window.__onPlayback(state), {
        ...fixture.playback, source: 'local', video: true, title: '特典', entryId: videoId, playing: false, error: '本地视频无法读取', queue: [],
      });
      const videoBar = page.getByRole('group', { name: '视频播放' });
      await videoBar.getByRole('alert').waitFor();
      assert.equal(await page.locator('.player-screen, .queue-row').count(), 0);
      assert.equal(await videoBar.getByRole('button').count(), 2);
      await videoBar.getByRole('button', { name: '返回视频画面' }).click();
      assert.equal(await page.evaluate(() => window.__controls.at(-1).action), 'showVideo');
      assert(!await page.evaluate(id => window.__localSubtitles.includes(id), videoId), 'video should not request audio subtitles');
      assert(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 1, 'local mode overflows 390px');
      assert.deepEqual(errors, []);
      await page.close();
      console.log('PASS mobile local-mode preview 390px: format filter, multiselect, batch match, editor, queue, shuffle');
    }
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
