'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { LibraryStore, DEFAULT_LIVE_ASR_SETTINGS } = require('../desktop/library.cjs');
const { LanServer } = require('../desktop/lan-server.cjs');
const { prepareStorage } = require('../desktop/storage.cjs');
const { SyncDaemonClient } = require('../desktop/sync-client.cjs');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');

async function request(status, pathname, { method = 'GET', token, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = https.request({
      hostname: status.host,
      port: status.port,
      path: pathname,
      method,
      rejectUnauthorized: false,
      headers: {
        ...headers,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

async function createSampleLibrary(prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const dataDir = path.join(dir, 'data');
  const root = path.join(dir, 'media');
  const workDir = path.join(root, 'RJ246810');
  await fs.mkdir(workDir, { recursive: true });
  await fs.writeFile(path.join(workDir, '01_intro.wav'), '0123456789abcdef');
  await fs.writeFile(path.join(workDir, '02_main.wav'), 'fedcba9876543210');
  await fs.writeFile(path.join(workDir, 'cover.png'), PNG);
  await fs.writeFile(path.join(workDir, 'readme.txt'), 'notes');
  return { dir, dataDir, root, workDir };
}

test('library.cjs 兼容旧版配置自动补全 liveAsr 默认值并安全持久化局部更新', async t => {
  const { dir, dataDir } = await createSampleLibrary('onkyou-live-settings-');
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    await fs.rm(dir, { recursive: true, force: true });
  });

  // 模拟旧版 v1.0.36 的 library.json（不含 liveAsr 字段）。
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(path.join(dataDir, 'library.json'), JSON.stringify({
    version: 1,
    roots: [],
    works: [],
    playlists: [],
    settings: { volume: 0.5, theme: 'dark-blue' },
  }), 'utf8');

  const store = new LibraryStore(dataDir);
  await store.init();
  const loaded = store.getLibrary().settings;
  assert.equal(loaded.theme, 'dark-blue');
  assert.equal(loaded.liveAsr.enabled, true);
  assert.equal(loaded.liveAsr.autoStartNoSubtitle, true);
  assert.equal(loaded.liveAsr.allowLanClients, true);
  assert.equal(loaded.liveAsr.channelMode, 'dual-merge');
  assert.equal(loaded.liveAsr.preloadMode, 'full-track');
  assert.equal(loaded.liveAsr.modelId, DEFAULT_LIVE_ASR_SETTINGS.modelId);
  assert.equal(loaded.liveAsr.subtitleDisplayMode, 'bilingual');
  assert.equal(loaded.liveAsr.translateEnabled, false);
  assert.equal(loaded.liveAsr.translateProvider, 'local');
  assert.equal(loaded.liveAsr.translateModelId, 'sakura-7b-qwen2.5-q4km');
  assert.equal(loaded.liveAsr.translateApiBaseUrl, '');
  assert.equal(loaded.liveAsr.translateApiKey, '');
  assert.equal(loaded.liveAsr.translateApiModel, '');

  // 局部更新 liveAsr 不得丢失其他字段，异常数值应被收敛，非法路径与密钥控制字符必须拒绝。
  const saved = await store.saveSettings({
    liveAsr: {
      allowLanClients: false,
      channelMode: 'mono',
      vadThreshold: 9.9,
      idleUnloadMinutes: 25,
      subtitleDisplayMode: 'translated',
      translateEnabled: true,
      translateProvider: 'openai-compat',
      translateModelId: 'sakura-1.5b-qwen2.5-q6k',
      translateApiBaseUrl: 'https://api.example.com/v1',
      translateApiKey: 'sk-test-secret-key-123456',
      translateApiModel: 'gpt-4o-mini',
    },
  });
  assert.equal(saved.liveAsr.enabled, true);
  assert.equal(saved.liveAsr.allowLanClients, false);
  assert.equal(saved.liveAsr.channelMode, 'mono');
  assert.equal(saved.liveAsr.vadThreshold, 0.8);
  assert.equal(saved.liveAsr.idleUnloadMinutes, 25);
  assert.equal(saved.liveAsr.subtitleDisplayMode, 'translated');
  assert.equal(saved.liveAsr.translateEnabled, true);
  assert.equal(saved.liveAsr.translateProvider, 'openai-compat');
  assert.equal(saved.liveAsr.translateModelId, 'sakura-1.5b-qwen2.5-q6k');
  assert.equal(saved.liveAsr.translateApiBaseUrl, 'https://api.example.com/v1');
  assert.equal(saved.liveAsr.translateApiKey, 'sk-test-secret-key-123456');
  assert.equal(saved.liveAsr.translateApiModel, 'gpt-4o-mini');

  await assert.rejects(
    store.saveSettings({ liveAsr: 'bad' }),
    /实时字幕设置无效/,
  );
  await assert.rejects(
    store.saveSettings({ liveAsr: { customStorageDir: 'relative/path' } }),
    /绝对路径/,
  );
  await assert.rejects(
    store.saveSettings({ liveAsr: { translateApiKey: 'sk-bad\nkey' } }),
    /翻译 API 密钥/,
  );

  // 重新实例化验证磁盘持久化一致。
  const reloaded = new LibraryStore(dataDir);
  await reloaded.init();
  assert.deepEqual(reloaded.getLibrary().settings.liveAsr, saved.liveAsr);
});

test('LAN 实时字幕 API：鉴权、allowLanClients 拦截、脱敏、P0 抢占、siblingTracks 与 afterSeq 增量拉取', async t => {
  const { dir, dataDir, root } = await createSampleLibrary('onkyou-lan-live-');
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    await fs.rm(dir, { recursive: true, force: true });
  });

  const library = new LibraryStore(dataDir);
  await library.init();
  const work = (await library.addRoot(root)).works[0];
  const secretKey = 'sk-supersecretkey987654321';
  await library.saveSettings({
    liveAsr: {
      translateEnabled: true,
      translateProvider: 'local',
      translateModelId: 'sakura-7b-qwen2.5-q4km',
      translateApiBaseUrl: 'https://private.internal.local/v1',
      translateApiKey: secretKey,
      translateApiModel: 'private-model',
    },
  });

  const focusCalls = [];
  const stopCalls = [];
  const allCues = [
    { id: 'c1', seq: 1, startMs: 1000, endMs: 3200, text: 'おやすみ', channel: 'left' },
    { id: 'c2', seq: 2, startMs: 3500, endMs: 6000, text: '聞こえる？', channel: 'right' },
    { id: 'c3', seq: 3, startMs: 12000, endMs: 15000, text: 'こっちだよ' },
  ];
  let visibleCount = 2;
  let translatedSeq = 0;
  let mockRuntimeReady = true;
  let mockModelReady = true;

  const mockLiveAsr = {
    getStatus: async () => ({
      runtimeReady: mockRuntimeReady,
      modelReady: mockModelReady,
      modelId: 'anime-whisper-ct2-fp16',
      sidecarState: 'running',
      hardwareSummary: `RTX 4070 Ti 12GB in ${dataDir}`,
      storageDir: dataDir,
      translateAvailable: mockRuntimeReady,
      translateEnabled: true,
      translateModelId: 'sakura-7b-qwen2.5-q4km',
      translatorState: 'ready',
      translateApiKey: secretKey,
      translateApiBaseUrl: 'https://private.internal.local/v1',
      error: mockRuntimeReady ? '' : `缺少运行时目录 ${dataDir}\\runtime api_key=${secretKey}`,
    }),
    focusTrack: async req => {
      focusCalls.push(req);
      if (req.seek) visibleCount = 3;
      return {
        sessionActive: true,
        status: visibleCount === 3 ? 'complete' : 'transcribing',
        seq: Math.max(visibleCount, translatedSeq),
        durationMs: 60_000,
        bufferedUntilMs: visibleCount === 3 ? 60_000 : 20_000,
        progressPct: visibleCount === 3 ? 100 : 33,
        coveredRanges: visibleCount === 3 ? [[0, 60_000]] : [[0, 20_000]],
        audioPath: req.audioPath,
        error: '',
      };
    },
    getTrackDelta: async req => {
      const cues = allCues.slice(0, visibleCount).filter(item => item.seq > req.afterSeq);
      return {
        status: visibleCount === 3 ? 'complete' : 'transcribing',
        seq: Math.max(visibleCount, translatedSeq),
        reset: false,
        cues,
        coveredRanges: visibleCount === 3 ? [[0, 60_000]] : [[0, 20_000]],
        durationMs: 60_000,
        bufferedUntilMs: visibleCount === 3 ? 60_000 : 20_000,
        progressPct: visibleCount === 3 ? 100 : 33,
        error: '',
      };
    },
    stopClient: async (clientId, opts) => {
      stopCalls.push({ clientId, opts: opts || {} });
      return { stopped: true };
    },
  };

  const server = new LanServer(library, dataDir, { liveAsr: mockLiveAsr });
  t.after(() => server.stop());
  const status = await server.start({ host: '127.0.0.1', port: 0 });
  const pairing = server.createPairing();
  const paired = await request(status, '/v1/pair', {
    method: 'POST',
    body: { code: pairing.code, deviceName: 'PixelPhone' },
  });
  assert.equal(paired.status, 200);
  const { token, deviceId } = JSON.parse(paired.body);

  const entriesRes = await request(status, `/v1/works/${work.id}/entries`, { token });
  const entries = JSON.parse(entriesRes.body).entries;
  const track1 = entries.find(item => item.path === '01_intro.wav');
  const track2 = entries.find(item => item.path === '02_main.wav');
  const readme = entries.find(item => item.path === 'readme.txt');
  assert.ok(track1 && track2 && readme);

  // 未携带 Bearer Token 全部 401。
  assert.equal((await request(status, '/v1/live-subtitles/status')).status, 401);
  assert.equal((await request(status, `/v1/works/${work.id}/tracks/${track1.id}/live-subtitles/focus`, { method: 'POST', body: { enabled: true } })).status, 401);
  assert.equal((await request(status, `/v1/works/${work.id}/tracks/${track1.id}/live-subtitles?afterSeq=0`)).status, 401);

  // 绝不开放远程下载或改设置接口。
  assert.equal((await request(status, '/v1/live-subtitles/download', { method: 'POST', token, body: {} })).status, 404);
  assert.equal((await request(status, '/v1/live-subtitles/status', { method: 'POST', token, body: {} })).status, 405);

  // 状态查询：不泄露本机绝对路径与 storageDir。
  const statusRes = await request(status, '/v1/live-subtitles/status', { token });
  assert.equal(statusRes.status, 200);
  const statusBody = JSON.parse(statusRes.body);
  assert.equal(statusBody.available, true);
  assert.equal(statusBody.enabled, true);
  assert.equal(statusBody.allowLanClients, true);
  assert.equal(statusBody.runtimeReady, true);
  assert.equal(statusBody.modelReady, true);
  assert.equal(statusBody.modelId, 'anime-whisper-ct2-fp16');
  assert.equal(statusBody.sidecarState, 'running');
  assert.equal(statusBody.translateAvailable, true);
  assert.equal(statusBody.translateEnabled, true);
  assert.equal(statusBody.translateModelId, 'sakura-7b-qwen2.5-q4km');
  assert.equal(statusBody.translatorState, 'ready');
  assert.equal(statusBody.storageDir, undefined);
  assert.equal(statusBody.translateApiKey, undefined);
  assert.equal(statusBody.translateApiBaseUrl, undefined);
  const rawStatusText = statusRes.body.toString('utf8');
  assert.ok(!rawStatusText.includes(dir), 'status 响应不得泄露电脑磁盘路径');
  assert.ok(!rawStatusText.includes(secretKey), 'status 响应绝不可泄露翻译 API Key');
  assert.ok(!rawStatusText.includes('private.internal.local'), 'status 响应绝不可泄露翻译 API 地址');

  // 初始 focus：校验 siblingTracks 仅包含同作品其余音频，且不泄露 audioPath。
  const focus1 = await request(status, `/v1/works/${work.id}/tracks/${track1.id}/live-subtitles/focus`, {
    method: 'POST',
    token,
    body: { enabled: true, positionMs: 0, playing: true, seek: false, channelMode: 'dual-merge' },
  });
  assert.equal(focus1.status, 200);
  const focus1Body = JSON.parse(focus1.body);
  assert.equal(focus1Body.sessionActive, true);
  assert.equal(focus1Body.seq, 2);
  assert.equal(focus1Body.audioPath, undefined);
  assert.ok(!focus1.body.toString('utf8').includes(dir), 'focus 响应不得泄露电脑磁盘路径');
  assert.equal(focusCalls.length, 1);
  assert.equal(focusCalls[0].clientId, `lan:${deviceId}`);
  assert.equal(focusCalls[0].seek, false);
  assert.equal(focusCalls[0].siblingTracks.length, 1);
  assert.equal(focusCalls[0].siblingTracks[0].trackPath, '02_main.wav');

  // 首次增量拉取 afterSeq=0 -> 返回 2 条台词。
  const delta0 = await request(status, `/v1/works/${work.id}/tracks/${track1.id}/live-subtitles?afterSeq=0`, { token });
  assert.equal(delta0.status, 200);
  const delta0Body = JSON.parse(delta0.body);
  assert.equal(delta0Body.seq, 2);
  assert.equal(delta0Body.cues.length, 2);
  assert.equal(delta0Body.cues[0].text, 'おやすみ');

  // Seek 触发 P0 抢占（seek: true）后增量拉取 afterSeq=2 -> 仅返回新增第 3 条。
  const focusSeek = await request(status, `/v1/works/${work.id}/tracks/${track1.id}/live-subtitles/focus`, {
    method: 'POST',
    token,
    body: { enabled: true, positionMs: 12_000, playing: true, seek: true },
  });
  assert.equal(focusSeek.status, 200);
  assert.equal(focusCalls[1].seek, true);
  assert.equal(focusCalls[1].positionMs, 12_000);
  const delta2 = await request(status, `/v1/works/${work.id}/tracks/${track1.id}/live-subtitles?afterSeq=2`, { token });
  assert.equal(delta2.status, 200);
  const delta2Body = JSON.parse(delta2.body);
  assert.equal(delta2Body.seq, 3);
  assert.equal(delta2Body.status, 'complete');
  assert.equal(delta2Body.cues.length, 1);
  assert.equal(delta2Body.cues[0].id, 'c3');

  // 异步翻译完成原地推进已有 cue 的 seq 后，afterSeq=3 仅增量推送带 translatedText 的更新句。
  allCues[0].translatedText = '晚安';
  allCues[0].seq = 4;
  allCues[1].translatedText = '听得见吗？';
  allCues[1].seq = 5;
  translatedSeq = 5;
  const delta3 = await request(status, `/v1/works/${work.id}/tracks/${track1.id}/live-subtitles?afterSeq=3`, { token });
  assert.equal(delta3.status, 200);
  const delta3Body = JSON.parse(delta3.body);
  assert.equal(delta3Body.seq, 5);
  assert.equal(delta3Body.cues.length, 2);
  assert.equal(delta3Body.cues[0].id, 'c1');
  assert.equal(delta3Body.cues[0].translatedText, '晚安');
  assert.equal(delta3Body.cues[1].id, 'c2');
  assert.equal(delta3Body.cues[1].translatedText, '听得见吗？');

  // 非法参数与非音轨文件拦截。
  assert.equal((await request(status, `/v1/works/${work.id}/tracks/${readme.id}/live-subtitles/focus`, { method: 'POST', token, body: { enabled: true } })).status, 404);
  assert.equal((await request(status, `/v1/works/${work.id}/tracks/${track1.id}/live-subtitles?afterSeq=-1`, { token })).status, 400);
  assert.equal((await request(status, `/v1/works/${work.id}/tracks/${track1.id}/live-subtitles?evil=1`, { token })).status, 400);
  assert.equal((await request(status, `/v1/works/${work.id}/tracks/${track1.id}/live-subtitles/focus`, { method: 'POST', token, body: { enabled: true, channelMode: 'invalid' } })).status, 400);

  // 手机端关闭开关（enabled: false, unload: true）触发 stopClient 并透传 unload。
  const focusOff = await request(status, `/v1/works/${work.id}/tracks/${track1.id}/live-subtitles/focus`, {
    method: 'POST',
    token,
    body: { enabled: false, unload: true },
  });
  assert.equal(focusOff.status, 200);
  assert.equal(JSON.parse(focusOff.body).sessionActive, false);
  assert.equal(stopCalls.at(-1).clientId, `lan:${deviceId}`);
  assert.equal(stopCalls.at(-1).opts.unload, true);

  // 电脑端关闭自身开关 enabled=false，但保持 allowLanClients=true 时，手机端依然可正常使用实时字幕与翻译。
  await library.saveSettings({ liveAsr: { enabled: false, allowLanClients: true } });
  const desktopOffStatus = JSON.parse((await request(status, '/v1/live-subtitles/status', { token })).body);
  assert.equal(desktopOffStatus.available, true);
  assert.equal(desktopOffStatus.enabled, true);
  assert.equal(desktopOffStatus.desktopEnabled, false);
  assert.equal(desktopOffStatus.allowLanClients, true);
  assert.equal(desktopOffStatus.translateAvailable, true);
  const desktopOffFocus = await request(status, `/v1/works/${work.id}/tracks/${track1.id}/live-subtitles/focus`, {
    method: 'POST',
    token,
    body: { enabled: true, positionMs: 0, playing: true, seek: false },
  });
  assert.equal(desktopOffFocus.status, 200);
  assert.equal(JSON.parse(desktopOffFocus.body).sessionActive, true);
  const desktopOffDelta = await request(status, `/v1/works/${work.id}/tracks/${track1.id}/live-subtitles?afterSeq=0`, { token });
  assert.equal(desktopOffDelta.status, 200);
  assert.ok(JSON.parse(desktopOffDelta.body).cues.length > 0);
  await library.saveSettings({ liveAsr: { enabled: true } });

  // 电脑端未就绪运行时返回明确状态而非 500，且脱敏错误信息中的本机路径。
  mockRuntimeReady = false;
  const notReadyRes = await request(status, '/v1/live-subtitles/status', { token });
  assert.equal(notReadyRes.status, 200);
  const notReadyBody = JSON.parse(notReadyRes.body);
  assert.equal(notReadyBody.available, false);
  assert.equal(notReadyBody.runtimeReady, false);
  assert.equal(notReadyBody.reason, 'runtime-missing');
  const notReadyRaw = notReadyRes.body.toString('utf8');
  assert.ok(!notReadyRaw.includes(dir));
  assert.ok(!notReadyRaw.includes(secretKey), '错误文案绝不可泄露翻译 API Key');
  mockRuntimeReady = true;

  // 电脑端关闭 allowLanClients 开关后：status 返回 disabled-by-host，focus/delta 返回 403。
  await library.saveSettings({ liveAsr: { allowLanClients: false } });
  const disabledStatus = JSON.parse((await request(status, '/v1/live-subtitles/status', { token })).body);
  assert.equal(disabledStatus.available, false);
  assert.equal(disabledStatus.allowLanClients, false);
  assert.equal(disabledStatus.reason, 'disabled-by-host');

  const blockedFocus = await request(status, `/v1/works/${work.id}/tracks/${track1.id}/live-subtitles/focus`, {
    method: 'POST',
    token,
    body: { enabled: true, positionMs: 0, playing: true, seek: false },
  });
  assert.equal(blockedFocus.status, 403);
  assert.equal(JSON.parse(blockedFocus.body).reason, 'disabled-by-host');

  const blockedDelta = await request(status, `/v1/works/${work.id}/tracks/${track1.id}/live-subtitles?afterSeq=0`, { token });
  assert.equal(blockedDelta.status, 403);
  assert.equal(JSON.parse(blockedDelta.body).reason, 'disabled-by-host');

  // 撤销设备时同步停止该设备的实时字幕会话。
  const prevStops = stopCalls.length;
  await server.revokeDevice(deviceId);
  assert.equal(stopCalls.length, prevStops + 1);
  assert.equal(stopCalls.at(-1).clientId, `lan:${deviceId}`);
  assert.equal((await request(status, '/v1/live-subtitles/status', { token })).status, 401);
});

test('后台守护进程共享 LiveAsrService：命名管道 RPC、设置同步与 LAN 状态联动', async t => {
  const { dir, dataDir, root } = await createSampleLibrary('onkyou-daemon-live-');
  prepareStorage({
    packaged: false,
    executable: process.execPath,
    projectRoot: dir,
    testMode: true,
    override: dataDir,
  });

  const library = new LibraryStore(dataDir);
  await library.init();
  const work = (await library.addRoot(root)).works[0];
  await library.saveSettings({
    backgroundSync: true,
    lanHost: '127.0.0.1',
    liveAsr: {
      translateEnabled: true,
      translateApiBaseUrl: 'https://secret.example.test/v1',
      translateApiKey: 'sk-daemon-secret-99999999',
    },
  });

  const client = new SyncDaemonClient({
    dataDir,
    execPath: process.execPath,
    daemonScript: path.resolve(__dirname, '..', 'desktop', 'sync-daemon.cjs'),
    port: 0,
    discoveryPort: 0,
  });
  t.after(async () => {
    await client.stop().catch(() => {});
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    await fs.rm(dir, { recursive: true, force: true });
  });

  const daemonStatus = await client.ensureRunning({ host: '127.0.0.1' });
  assert.equal(daemonStatus.running, true);

  // 验证命名管道 Live ASR RPC 正常响应（含翻译目录与硬件推荐）。
  const rpcStatus = await client.liveAsrStatus();
  assert.equal(typeof rpcStatus, 'object');
  const probed = await client.liveAsrProbe();
  assert.equal(typeof probed, 'object');
  assert.equal(typeof probed.recommendation?.tier, 'string');
  const storagePaths = await client.liveAsrStoragePaths();
  assert.equal(typeof storagePaths.translateRuntimeDir, 'string');
  assert.equal(typeof storagePaths.translateModelsDir, 'string');
  await client.liveAsrStop({ clientId: 'desktop' });
  await client.liveAsrUnloadTranslateModel();
  await client.liveAsrClearCache();

  // 通过守护进程 HTTPS 配对并请求 LAN 实时字幕状态（未安装运行时/模型时平滑返回 available: false 且不泄露路径）。
  const pairing = await client.createPairing();
  const paired = await request(daemonStatus.lanStatus, '/v1/pair', {
    method: 'POST',
    body: { code: pairing.code, deviceName: 'DaemonPhone' },
  });
  assert.equal(paired.status, 200);
  const { token } = JSON.parse(paired.body);

  const lanStatusRes = await request(daemonStatus.lanStatus, '/v1/live-subtitles/status', { token });
  assert.equal(lanStatusRes.status, 200);
  const lanStatusBody = JSON.parse(lanStatusRes.body);
  assert.equal(lanStatusBody.available, false);
  assert.equal(lanStatusBody.enabled, true);
  assert.equal(lanStatusBody.allowLanClients, true);
  assert.equal(lanStatusBody.translateEnabled, true);
  assert.equal(lanStatusBody.translateAvailable, false);
  const lanStatusText = lanStatusRes.body.toString('utf8');
  assert.ok(!lanStatusText.includes(dir));
  assert.ok(!lanStatusText.includes('sk-daemon-secret-99999999'), '守护进程 LAN 状态绝不可泄露 API Key');
  assert.ok(!lanStatusText.includes('secret.example.test'), '守护进程 LAN 状态绝不可泄露 API 地址');

  // 修改 allowLanClients 后经命名管道热通知守护进程，LAN 立刻拦截。
  const updated = await library.saveSettings({ liveAsr: { allowLanClients: false } });
  await client.liveAsrNotifySettings(updated.liveAsr);
  const afterDisable = JSON.parse((await request(daemonStatus.lanStatus, '/v1/live-subtitles/status', { token })).body);
  assert.equal(afterDisable.allowLanClients, false);
  assert.equal(afterDisable.reason, 'disabled-by-host');

  const entries = JSON.parse((await request(daemonStatus.lanStatus, `/v1/works/${work.id}/entries`, { token })).body).entries;
  const track = entries.find(item => item.type === 'audio');
  const denied = await request(daemonStatus.lanStatus, `/v1/works/${work.id}/tracks/${track.id}/live-subtitles/focus`, {
    method: 'POST',
    token,
    body: { enabled: true, positionMs: 0, playing: true, seek: false },
  });
  assert.equal(denied.status, 403);
  assert.equal(JSON.parse(denied.body).reason, 'disabled-by-host');
});
