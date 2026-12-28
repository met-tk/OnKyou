'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');

const SEGMENT_SECONDS = 6;
const SEGMENT_SAMPLES = SEGMENT_SECONDS * 48000;
const MAX_SEGMENT_BYTES = 5 * 1024 * 1024;
const MAX_CACHE_BYTES = 24 * 1024 * 1024;
const MAX_JOBS = 2;
const TOOLS = path.join(__dirname, '..', 'tools', 'ffmpeg');
// Pass only the already authorised file as a seekable handle. Even a renamed
// playlist or MOV with external references cannot open a path or a network URL.
const INPUT = ['-protocol_whitelist', 'fd', '-format_whitelist',
  'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,asf,mpegts,mpeg,flv,ogg'];

function unavailable(status = 422) {
  return Object.assign(new Error('视频暂时无法转换。'), { status });
}

async function runTool(executable, args, file, signal, maxBytes, timeoutMs) {
  const handle = await fs.open(file, 'r');
  let child;
  try {
    signal.throwIfAborted();
    child = spawn(executable, args, { stdio: [handle.fd, 'pipe', 'ignore'], windowsHide: true });
  } finally {
    // spawn duplicates the handle. Do not keep the file open on the server.
    handle.close().catch(() => {});
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    let failure;
    const terminate = () => { child.kill(); };
    const timer = setTimeout(() => { failure = unavailable(504); terminate(); }, timeoutMs);
    signal.addEventListener('abort', terminate, { once: true });
    child.on('error', () => { failure = unavailable(503); });
    child.stdout.on('error', () => { failure = unavailable(); terminate(); });
    child.stdout.on('data', chunk => {
      length += chunk.length;
      if (length > maxBytes) { failure = unavailable(); terminate(); return; }
      chunks.push(chunk);
    });
    child.once('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', terminate);
      if (failure || signal.aborted || code !== 0 || !length) reject(failure || unavailable());
      else resolve(Buffer.concat(chunks, length));
    });
  });
}

async function probe(executable, file, signal) {
  const bytes = await runTool(executable, ['-v', 'error', ...INPUT, '-select_streams', 'V:0',
    '-show_entries', 'stream=width,height,duration:format=format_name,duration', '-of', 'json', '-i', 'fd:'],
    file, signal, 64 * 1024, 10000);
  const info = JSON.parse(bytes);
  const video = info.streams?.[0];
  const duration = Number(video?.duration) || Number(info.format?.duration);
  if (!video?.width || !video.height || !(duration > 0 && duration <= 86400)) throw unavailable();
  // A fractional frame rate can leave e.g. 12 ms with no new picture. Fold
  // that tail into the preceding segment instead of advertising an empty TS.
  const count = Math.max(1, Math.ceil((duration - 0.1) / SEGMENT_SECONDS));
  return { duration, count, transportStream: info.format?.format_name === 'mpegts' };
}

function segmentLength({ count, duration }, index) {
  return index + 1 === count ? duration - index * SEGMENT_SECONDS : SEGMENT_SECONDS;
}

function playlist(info) {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-TARGETDURATION:' + SEGMENT_SECONDS, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-INDEPENDENT-SEGMENTS'];
  for (let i = 0; i < info.count; i++) {
    const seconds = segmentLength(info, i);
    lines.push('#EXTINF:' + seconds.toFixed(6) + ',', i + '.ts');
  }
  lines.push('#EXT-X-ENDLIST', '');
  return Buffer.from(lines.join('\n'));
}

function transcode(executable, file, info, index, signal) {
  const start = index * SEGMENT_SECONDS;
  const seconds = segmentLength(info, index);
  // Transport streams have no seek index. Decode from before the requested
  // GOP so a random seek near EOF does not skip the last keyframe.
  const preroll = info.transportStream ? Math.min(12, start) : 0;
  // Every request starts a fresh encoder. Align audio cuts to full AAC frames
  // on a shared 48 kHz timeline and discard the encoder's one priming packet.
  const samples = time => Math.ceil(time * 48000 / 1024) * 1024 - index * SEGMENT_SAMPLES + preroll * 48000;
  const audio = 'aresample=48000:async=1:first_pts=0,atrim=start_sample=' + samples(start)
    + ':end_sample=' + samples(start + seconds) + ',asetpts=PTS-' + preroll + '/TB';
  const video = 'trim=start=' + preroll + ',setpts=PTS-' + preroll + '/TB,'
    + "fps=fps='if(between(source_fps,1,30),round(source_fps),30)':start_time=0,"
    + 'trim=duration=' + seconds.toFixed(6) + ','
    + "scale=w='min(iw,if(gte(iw,ih),1280,720))':h='min(ih,if(gte(iw,ih),720,1280))'"
    + ':force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1:flags=fast_bilinear';
  return runTool(executable, ['-v', 'error', '-nostdin', ...INPUT, '-threads', '4',
    '-ss', String(start - preroll), '-t', String(preroll + seconds + 0.1), '-i', 'fd:',
    '-map', '0:V:0', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
    '-vf', video, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-profile:v', 'main', '-level:v', '3.1',
    '-preset', 'veryfast', '-threads:v', '4', '-crf', '23', '-maxrate', '2000k', '-bufsize', '3000k',
    '-bf', '0', '-g', '60', '-sc_threshold', '0',
    '-af', audio, '-bsf:a', "noise=drop='eq(n,0)'", '-c:a', 'aac', '-ac', '2', '-ar', '48000', '-b:a', '128k',
    // Independent TS muxers restart their packet continuity counters.
    '-output_ts_offset', String(start), '-muxdelay', '0', '-mpegts_flags', '+initial_discontinuity',
    '-f', 'mpegts', 'pipe:1'],
    file, signal, MAX_SEGMENT_BYTES, 30000);
}

class VideoTranscoder {
  constructor({ ffmpeg = path.join(TOOLS, 'ffmpeg.exe'), ffprobe = path.join(TOOLS, 'ffprobe.exe') } = {}) {
    this.ffmpeg = ffmpeg;
    this.ffprobe = ffprobe;
    this.jobs = new Map();
    this.cache = new Map();
    this.cacheBytes = 0;
  }

  async stop() {
    const jobs = [...this.jobs.values()];
    for (const job of jobs) job.controller.abort();
    await Promise.allSettled(jobs.map(job => job.result));
    this.cache.clear();
    this.cacheBytes = 0;
  }

  async get(key, signal, create) {
    signal.throwIfAborted();
    if (this.cache.has(key)) {
      const value = this.cache.get(key);
      this.cache.delete(key);
      this.cache.set(key, value);
      return value;
    }
    let job = this.jobs.get(key);
    if (job?.controller.signal.aborted) {
      await job.result.catch(() => {});
      return this.get(key, signal, create);
    }
    if (!job) {
      // No background transcoding or unbounded backlog when scrubbing.
      if (this.jobs.size >= MAX_JOBS) {
        const stopping = [...this.jobs.values()].find(item => item.controller.signal.aborted);
        if (!stopping) throw unavailable(503);
        await stopping.result.catch(() => {});
        return this.get(key, signal, create);
      }
      job = { controller: new AbortController(), clients: 0 };
      this.jobs.set(key, job);
      job.result = create(job.controller.signal).then(value => {
        job.controller.signal.throwIfAborted();
        this.cache.set(key, value);
        this.cacheBytes += value.length || 0;
        while (this.cache.size > 64 || this.cacheBytes > MAX_CACHE_BYTES) {
          const oldest = this.cache.keys().next().value;
          this.cacheBytes -= this.cache.get(oldest).length || 0;
          this.cache.delete(oldest);
        }
        return value;
      }).finally(() => this.jobs.delete(key));
    }
    job.clients++;
    const cancel = () => { if (--job.clients === 0) job.controller.abort(); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const value = await job.result;
      signal.throwIfAborted();
      return value;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  async render(file, resource, signal) {
    const manifest = resource === 'index.m3u8';
    if (!manifest && !/^(0|[1-9]\d{0,4})\.ts$/.test(resource)) throw unavailable(404);
    const stat = await fs.stat(file);
    const source = JSON.stringify([file, stat.size, stat.mtimeMs, stat.ctimeMs]);
    const info = await this.get(source, signal, abort => probe(this.ffprobe, file, abort));
    if (manifest) return { type: 'application/vnd.apple.mpegurl', body: playlist(info) };
    const index = Number(resource.slice(0, -3));
    if (index >= info.count) throw unavailable(404);
    const body = await this.get(source + resource, signal, abort => transcode(this.ffmpeg, file, info, index, abort));
    return { type: 'video/mp2t', body };
  }
}

module.exports = { VideoTranscoder };
