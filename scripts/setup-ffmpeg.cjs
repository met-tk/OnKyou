'use strict';

// Portable Windows x64 release linked from https://ffmpeg.org/download.html.
// Pin both the archive and the individual files carried into offline builds.
const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const build = 'ffmpeg-9.1-essentials_build';
const url = `https://github.com/GyanD/codexffmpeg/releases/download/9.1/${build}.zip`;
const zipHash = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd';
const files = [
  ['bin/ffmpeg.exe', 'ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07'],
  ['bin/ffprobe.exe', 'df0199f606faa88e9ad192732a7c3987acfb647663534c297772e17730611a08'],
  ['LICENSE', '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903', 'FFmpeg-GPL-3.0.txt'],
  ['README.txt', '693a04eb542211fceb84169b073578311c0fed751d716ff90806e0818c71e780', 'FFmpeg-build.txt'],
];
const destination = path.join(root, 'tools', 'ffmpeg');

async function checkPath(file) {
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink() || (await fs.realpath(file)).toLowerCase() !== file.toLowerCase()) {
    throw new Error(`FFmpeg 路径包含符号链接或目录联接：${file}`);
  }
  return stat;
}

async function localDirectory(parent) {
  let dir = root;
  for (const part of [parent, 'ffmpeg']) {
    dir = path.join(dir, part);
    try { await fs.mkdir(dir); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!(await checkPath(dir)).isDirectory()) throw new Error(`并非目录：${dir}`);
  }
  return dir;
}

async function verify(file, expected) {
  if (!(await checkPath(file)).isFile()) throw new Error(`并非文件：${file}`);
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  if (hash.digest('hex') !== expected) throw new Error(`FFmpeg SHA-256 校验失败，请移走该文件后重试：${file}`);
}

async function prepareFFmpeg({ checkOnly = false } = {}) {
  const missing = [];
  for (const [entry, hash] of files) {
    try { await verify(path.join(destination, path.basename(entry)), hash); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      missing.push([entry, hash]);
    }
  }
  if (!missing.length) return;
  if (checkOnly) throw new Error('缺少项目内 FFmpeg，请先运行 node scripts/setup-ffmpeg.cjs。');
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('此 FFmpeg 构建需要 Windows x64。');
  const cache = await localDirectory('.cache');
  const archive = path.join(cache, `${build}.zip`);
  const temp = await fs.mkdtemp(path.join(cache, 'extract-'));
  try {
    try { await verify(archive, zipHash); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      console.log(`下载便携版 FFmpeg：${url}`);
      const response = await fetch(url, { signal: AbortSignal.timeout(600000) });
      if (!response.ok || !response.body) throw new Error(`FFmpeg 下载失败：HTTP ${response.status}`);
      const download = path.join(temp, 'download.zip');
      await pipeline(response.body, createWriteStream(download, { flags: 'wx' }));
      await verify(download, zipHash);
      await fs.rename(download, archive);
    }
    const tar = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
    const result = spawnSync(tar, ['-xf', archive, '-C', temp, ...missing.map(([entry]) => `${build}/${entry}`)], { windowsHide: true, encoding: 'utf8' });
    if (result.error || result.status !== 0) throw new Error(`FFmpeg 解压失败：${result.error?.message || result.stderr}`);
    await localDirectory('tools');
    for (const [entry, hash] of missing) {
      const source = path.join(temp, build, entry);
      await verify(source, hash);
      await fs.copyFile(source, path.join(destination, path.basename(entry)), fs.constants.COPYFILE_EXCL);
    }
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

async function copyFFmpeg(appDirectory, licenses) {
  const bin = path.join(appDirectory, 'tools', 'ffmpeg');
  await fs.mkdir(bin, { recursive: true });
  for (const [entry, hash, license] of files) {
    const filename = path.basename(entry);
    const target = license ? path.join(licenses, license) : path.join(bin, filename);
    await fs.copyFile(path.join(destination, filename), target);
    await verify(target, hash);
  }
  await fs.copyFile(path.join(root, 'docs', 'FFMPEG.md'), path.join(licenses, 'FFmpeg.md'));
}

module.exports = { prepareFFmpeg, copyFFmpeg };
if (require.main === module) {
  prepareFFmpeg({ checkOnly: process.argv.includes('--check') })
    .then(() => console.log(`FFmpeg 和 ffprobe 校验通过：${destination}`))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
