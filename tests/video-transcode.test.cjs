'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { LanServer, entryId } = require('../desktop/lan-server.cjs');
const { LibraryStore } = require('../desktop/library.cjs');
const { VideoTranscoder } = require('../desktop/video-transcode.cjs');

const ffmpeg = path.join(__dirname, '..', 'tools', 'ffmpeg', 'ffmpeg.exe');
const ffprobe = path.join(path.dirname(ffmpeg), 'ffprobe.exe');
const skip = process.platform !== 'win32' || !existsSync(ffmpeg) || !existsSync(ffprobe)
  ? '请先在 Windows 项目中运行 node scripts/setup-ffmpeg.cjs' : false;

function command(exe, args, input) {
  return execFileSync(exe, ['-v', 'error', ...args], { input, windowsHide: true, timeout: 30000 });
}

async function fixture(t, createVideo) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onkyou-video-test-'));
  const root = path.join(dir, '音声');
  const folder = path.join(root, 'RJ123456');
  const file = path.join(folder, '测试.mp4');
  const library = new LibraryStore(path.join(dir, 'data'));
  const server = new LanServer(library, path.join(dir, 'data'));
  t.after(async () => {
    await server.stop();
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('onkyou-video-test-'));
    await fs.rm(dir, { recursive: true, force: true });
  });
  await fs.mkdir(folder, { recursive: true });
  await createVideo(file);
  await fs.writeFile(path.join(folder, '音频.wav'), 'audio');
  await library.init();
  const work = (await library.addRoot(root)).works[0];
  const status = await server.start({ host: '127.0.0.1', port: 0 });
  let token;
  function request(url, { method = 'GET', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = https.request({ hostname: status.host, port: status.port, path: url,
        method, rejectUnauthorized: false, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers } }, res => {
        const chunks = [];
        res.on('data', part => chunks.push(part));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks), headers: res.headers }));
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  const route = name => `/v1/works/${work.id}/videos/${entryId(work.id, name)}/smooth/`;
  const base = route('测试.mp4');
  assert.equal((await request('/v1/video-capabilities')).status, 401);
  assert.equal((await request(base + 'index.m3u8')).status, 401);
  assert.equal((await request(base + '0.ts')).status, 401);
  const paired = await request('/v1/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: server.createPairing().code, deviceName: 'Android' }) });
  assert.equal(paired.status, 200);
  token = JSON.parse(paired.body).token;
  return { file, base, route, request, server };
}

test('流畅播放只允许经配对的设备读取已登记视频，拒绝路径、其他媒体和越界请求', async t => {
  const { file, base, route, request, server } = await fixture(t, file => fs.writeFile(file, 'video'));
  assert.equal((await request('/v1/video-capabilities', { method: 'POST' })).status, 405);
  assert.equal((await request('/v1/video-capabilities?tool=other')).status, 404);
  server.videoTranscoder.ffmpeg = path.join(path.dirname(file), 'absent.exe');
  const capabilities = await request('/v1/video-capabilities');
  assert.equal(capabilities.status, 200);
  assert.deepEqual(JSON.parse(capabilities.body), { smooth: [], reason: 'tools-unavailable' });
  for (const part of ['-1.ts', '0.5.ts', '00.ts', '1.ts%2f..', 'index.m3u8?file=other.mp4', '1.ts?start=2', 'index.mp4',
    '240p/index.m3u8', 'constructor/1.ts', '__proto__/0.ts', '720p/1.ts?file=bad', '1080p//0.ts', '4K/index.m3u8']) {
    assert.equal((await request(base + part)).status, 404, part);
  }
  assert.equal((await request(route('音频.wav') + 'index.m3u8')).status, 404);
  assert.equal((await request(base + '0.ts', { method: 'POST' })).status, 405);
  const broken = new VideoTranscoder({ ffprobe: path.join(path.dirname(file), 'missing.exe') });
  await assert.rejects(broken.render(file, 'index.m3u8', new AbortController().signal), { status: 503 });
  await fs.unlink(file);
  assert.equal((await request(base + 'index.m3u8')).status, 404);
});

test('协商六种画质，旧路径兼容 720p，分片不串缓存，1080p60 保留高帧率', { skip }, async t => {
  const { base, request } = await fixture(t, file => command(ffmpeg, [
    '-f', 'lavfi', '-i', 'testsrc2=size=3840x2160:rate=60:duration=1.2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '4', file]));
  const profiles = [
    ['480p', 854, 480, '30/1', 31], ['720p', 1280, 720, '30/1', 31],
    ['1080p', 1920, 1080, '30/1', 40], ['1080p60', 1920, 1080, '60/1', 42],
    ['1440p', 2560, 1440, '30/1', 50], ['2160p', 3840, 2160, '30/1', 51],
  ];
  const capabilities = await request('/v1/video-capabilities');
  assert.equal(capabilities.status, 200);
  assert.deepEqual(JSON.parse(capabilities.body), { smooth: profiles.map(row => row[0]) });
  assert.match(capabilities.headers['cache-control'], /no-store/);
  const legacy = await request(base + '0.ts');
  assert.equal(legacy.status, 200);
  for (const [preset, w, h, fps, level] of profiles) {
    const path = base + preset + '/';
    const playlist = await request(path + 'index.m3u8');
    assert.equal(playlist.status, 200);
    assert.match(playlist.body.toString(), /\n0\.ts\n#EXT-X-ENDLIST/);
    const part = await request(path + '0.ts');
    assert.equal(part.status, 200);
    if (preset === '720p') assert.deepEqual(part.body, legacy.body);
    const { streams } = JSON.parse(command(ffprobe, ['-show_entries', 'stream=codec_name,width,height,r_frame_rate,level',
      '-of', 'json', '-i', 'pipe:0'], part.body));
    const video = streams[0];
    assert.equal(video.codec_name, 'h264');
    assert.deepEqual([video.width, video.height, video.r_frame_rate, video.level], [w, h, fps, level], preset);
  }
});

test('同一分片共享任务，取消最后一个请求与关闭服务都会中止转码，队列有界', async () => {
  const transcoder = new VideoTranscoder();
  const first = new AbortController(), second = new AbortController();
  let starts = 0;
  const create = signal => new Promise((resolve, reject) => {
    starts++;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const a = transcoder.get('a', first.signal, create);
  const b = transcoder.get('a', second.signal, create);
  assert.equal(starts, 1);
  first.abort();
  assert.equal(transcoder.jobs.get('a').controller.signal.aborted, false);
  const c = transcoder.get('b', new AbortController().signal, create);
  await assert.rejects(transcoder.get('c', second.signal, create), { status: 503 });
  const canceled = Promise.all([a, b, c].map(job => assert.rejects(job, { name: 'AbortError' })));
  second.abort();
  assert.equal(transcoder.jobs.get('a').controller.signal.aborted, true);
  await transcoder.stop();
  await canceled;
  assert.equal(transcoder.jobs.size, 0);
  assert.equal(transcoder.cacheBytes, 0);
});

test('局域网实测按需跳转、H.264/AAC 码率与时间轴、尾片、Range 和缓存失效', { skip }, async t => {
  const { file, base, request, server } = await fixture(t, file => command(ffmpeg, [
    '-f', 'lavfi', '-i', 'testsrc2=size=1600x900:rate=60:duration=13.4',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=13.4',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '4', '-c:a', 'aac', file]));
  const playlist = await request(base + 'index.m3u8');
  assert.equal(playlist.status, 200);
  assert.equal(playlist.headers['content-type'], 'application/vnd.apple.mpegurl');
  assert.match(playlist.body.toString(), /#EXT-X-TARGETDURATION:6\n/);
  assert.match(playlist.body.toString(), /#EXTINF:6\.000000,\n0\.ts\n#EXTINF:6\.000000,\n1\.ts\n#EXTINF:1\.400000,\n2\.ts\n#EXT-X-ENDLIST/);
  assert.ok(!playlist.body.toString().includes(path.basename(file)));
  assert.equal((await request(base + '3.ts')).status, 404);
  const segments = [];
  for (const index of [2, 0, 1]) {
    const result = await request(base + index + '.ts');
    assert.equal(result.status, 200);
    assert.equal(result.headers['content-type'], 'video/mp2t');
    assert.equal(result.body[0], 0x47);
    assert.equal(result.body.length % 188, 0);
    assert.ok(result.body.length < 2.5 * 1024 * 1024);
    segments[index] = result.body;
  }
  const partial = await request(base + '0.ts', { headers: { Range: 'bytes=188-375' } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers['content-range'], 'bytes 188-375/' + segments[0].length);
  assert.deepEqual(partial.body, segments[0].subarray(188, 376));
  assert.equal((await request(base + '0.ts', { headers: { Range: 'bytes=99999999-' } })).status, 416);
  const info = segments.map(segment => JSON.parse(command(ffprobe, ['-show_entries',
    'stream=codec_name,width,height,r_frame_rate:packet=stream_index,pts_time,duration_time,flags', '-of', 'json', '-i', 'pipe:0'], segment)));
  for (const [index, { streams, packets }] of info.entries()) {
    assert.equal(streams[0].codec_name, 'h264');
    assert.equal(streams[0].width, 1280);
    assert.equal(streams[0].height, 720);
    assert.equal(streams[0].r_frame_rate, '30/1');
    assert.equal(streams[1].codec_name, 'aac');
    for (const stream of [0, 1]) {
      const first = packets.find(p => p.stream_index === stream);
      assert.ok(first.flags.includes('K'));
      assert.ok(Math.abs(Number(first.pts_time) - 6 * index) < 0.022);
      if (index) {
        const last = info[index - 1].packets.findLast(p => p.stream_index === stream);
        const gap = Number(first.pts_time) - Number(last.pts_time) - Number(last.duration_time);
        assert.ok(Math.abs(gap) < 0.0001, '分片时间差 ' + gap);
      }
    }
  }
  command(ffmpeg, ['-xerror', '-i', 'pipe:0', '-f', 'null', '-'], Buffer.concat(segments));
  assert.ok(server.videoTranscoder.cacheBytes > 0);
  // Replacing a cached input with a playlist must neither return the old TS
  // nor open the playlist's external media.
  await fs.writeFile(file, 'ffconcat version 1.0\nfile other.mp4\n');
  const rejected = await request(base + '0.ts');
  assert.equal(rejected.status, 422);
  assert.ok(!rejected.body.toString().includes(file));
  await fs.unlink(file);
  assert.equal((await request(base + '0.ts')).status, 404);
  await server.stop();
  assert.equal(server.videoTranscoder.cacheBytes, 0);
});

test('MP4 局部坏帧不打断转码，缺失的片尾补齐时间轴，整片无画面仍拒绝', { skip }, async t => {
  const { file, base, request } = await fixture(t, file => command(ffmpeg, [
    '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=14',
    '-f', 'lavfi', '-i', 'sine=frequency=450:sample_rate=48000:duration=14',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '2', '-g', '24', '-c:a', 'aac', '-ac', '2', file]));
  const original = await fs.readFile(file);
  const { packets } = JSON.parse(command(ffprobe, ['-show_entries', 'packet=stream_index,pts_time,pos,size',
    '-of', 'json', file]));
  // Keep the MP4 index intact. Invalid NAL lengths and broken AAC payloads
  // leave just the first second of usable media in the middle six-second slice.
  const damaged = Buffer.from(original);
  for (const p of packets) {
    if (Number(p.pts_time) < 7 || Number(p.pts_time) >= 12.2) continue;
    damaged.fill(0xff, Number(p.pos), Number(p.pos) + (p.stream_index === 0 ? 4 : Number(p.size)));
  }
  await fs.writeFile(file, damaged);
  const parts = [];
  for (const i of [0, 1, 2]) {
    const result = await request(base + '1440p/' + i + '.ts');
    assert.equal(result.status, 200);
    parts.push(result.body);
  }
  assert.equal((await request(base + '1080p60/1.ts')).status, 200);
  const joined = Buffer.concat(parts);
  command(ffmpeg, ['-xerror', '-i', 'pipe:0', '-f', 'null', '-'], joined);
  const info = JSON.parse(command(ffprobe, ['-show_entries', 'packet=stream_index,pts_time,duration_time',
    '-of', 'json', '-i', 'pipe:0'], joined));
  for (const stream of [0, 1]) {
    const track = info.packets.filter(p => p.stream_index === stream);
    assert.equal(Number(track[0].pts_time), 0);
    assert.ok(Number(track.at(-1).pts_time) > 13.95);
    for (let i = 1; i < track.length; i++) {
      const prev = track[i - 1];
      assert.ok(Math.abs(track[i].pts_time - prev.pts_time - prev.duration_time) < 0.0001);
    }
  }
  // A valid audio track alone must not turn a failed video decode into a 200.
  for (const p of packets) {
    if (p.stream_index === 0 && Number(p.pts_time) >= 6) original.fill(0xff, Number(p.pos), Number(p.pos) + 4);
  }
  await fs.writeFile(file, original);
  assert.equal((await request(base + '1440p/1.ts')).status, 422);
});

test('无声竖屏视频可跳转，伪装成视频的播放列表不能读取本地文件', { skip }, async t => {
  const { file, base, request } = await fixture(t, file => command(ffmpeg, [
    '-f', 'lavfi', '-i', 'testsrc2=size=900x1600:rate=24000/1001:duration=7.5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '4', '-f', 'matroska', file]));
  const tail = await request(base + '1.ts');
  assert.equal(tail.status, 200);
  const { streams } = JSON.parse(command(ffprobe, ['-show_entries', 'stream=codec_name,width,height,start_time',
    '-of', 'json', '-i', 'pipe:0'], tail.body));
  assert.equal(streams.length, 1);
  assert.equal(streams[0].width, 720);
  assert.equal(streams[0].height, 1280);
  assert.equal(Number(streams[0].start_time), 6);
  for (const [profile, width, height] of [['480p', 480, 854], ['1080p60', 900, 1600], ['2160p', 900, 1600]]) {
    const result = await request(base + profile + '/1.ts');
    assert.equal(result.status, 200);
    const { streams: [video] } = JSON.parse(command(ffprobe, ['-show_entries', 'stream=width,height,r_frame_rate',
      '-of', 'json', '-i', 'pipe:0'], result.body));
    assert.deepEqual([video.width, video.height, video.r_frame_rate], [width, height, '24/1'], profile);
  }
  const external = path.join(path.dirname(file), 'other.ts');
  await fs.writeFile(external, tail.body);
  await fs.writeFile(file, '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:1.5,\n' + external.replaceAll('\\', '/') + '\n#EXT-X-ENDLIST\n');
  assert.equal((await request(base + 'index.m3u8')).status, 422);
});

test('29.97 fps 的毫秒级尾差并入前一片，长 GOP 的 TS 也可以直接跳到尾片', { skip }, async t => {
  const { file, base, request } = await fixture(t, file => command(ffmpeg, [
    '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30000/1001:duration=12',
    '-c:v', 'libx264', '-threads', '3', '-preset', 'ultrafast', file]));
  const playlist = (await request(base + 'index.m3u8')).body.toString();
  assert.match(playlist, /#EXTINF:6\.012000,\n1\.ts\n#EXT-X-ENDLIST/);
  assert.equal((await request(base + '1.ts')).status, 200);
  assert.equal((await request(base + '2.ts')).status, 404);
  command(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=28',
    '-f', 'lavfi', '-i', 'anullsrc=r=44100:d=28', '-c:v', 'libx264', '-threads', '3',
    '-preset', 'fast', '-g', '240', '-sc_threshold', '0', '-c:a', 'aac', '-f', 'mpegts', file]);
  const tail = await request(base + '4.ts');
  assert.equal(tail.status, 200);
  const { packets } = JSON.parse(command(ffprobe, ['-show_entries', 'packet=stream_index,pts_time',
    '-of', 'json', '-i', 'pipe:0'], tail.body));
  assert.equal(packets.filter(p => p.stream_index === 0).length, 120);
  for (const index of [0, 1]) assert.equal(Number(packets.find(p => p.stream_index === index).pts_time), 24);
});
