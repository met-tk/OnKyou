'use strict';
// Project-local portable compiler; never runs an installer or modifies PATH/registry.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const name = 'innosetup-portable-win64-7.1.0-7.7z';
const url = `https://github.com/portapps/innosetup-portable/releases/download/7.1.0-6/${name}`;
const expected = '179cb8d1610430e1b339915cc9ba0082d1493b88f20bd3503918ba666d64ac7e';
(async () => {
  const download = path.join(root, '.tools', 'downloads');
  const destination = path.join(root, '.tools', 'innosetup');
  await fs.mkdir(download, { recursive: true });
  const response = await fetch(url);
  if (!response.ok) throw new Error(`下载失败：${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('便携编译器 SHA-256 校验失败。');
  const archive = path.join(download, name);
  await fs.writeFile(archive, bytes);
  await fs.mkdir(destination, { recursive: true });
  const extracted = spawnSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', archive, '-C', destination], { windowsHide: true, stdio: 'inherit' });
  if (extracted.error || extracted.status !== 0) throw new Error('便携工具解压失败。');
  console.log(`便携编译器已准备：${destination}\n来源：${url}\nSHA-256：${expected}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
