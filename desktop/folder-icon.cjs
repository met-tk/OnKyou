'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const WORKNO_RE = /^(?:RJ|BJ|VJ)\d{6,10}$/i;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readPngDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) {
    throw new Error('图标 PNG 数据无效。');
  }
  if (!buffer.subarray(0, 8).equals(PNG_MAGIC) || buffer.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('图标内容不是有效的 PNG 图片。');
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (!width || !height || width > 256 || height > 256) {
    throw new Error('图标 PNG 尺寸需在 1 到 256 像素之间。');
  }
  return { width, height };
}

function encodePngInIco(pngBuffer) {
  const { width, height } = readPngDimensions(pngBuffer);
  const header = Buffer.alloc(22);
  // ICONDIR: reserved(2)=0, type(2)=1 (icon), count(2)=1
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  // ICONDIRENTRY: width(1), height(1), colorCount(1), reserved(1), planes(2), bpp(2), bytesInRes(4), offset(4)
  header.writeUInt8(width === 256 ? 0 : width, 6);
  header.writeUInt8(height === 256 ? 0 : height, 7);
  header.writeUInt8(0, 8);
  header.writeUInt8(0, 9);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(pngBuffer.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, pngBuffer]);
}

async function makeSquareIconBuffer(imageBytes, createSquarePng) {
  if (!Buffer.isBuffer(imageBytes) || imageBytes.length === 0) {
    throw new Error('封面图片内容为空，无法生成文件夹图标。');
  }
  if (typeof createSquarePng === 'function') {
    const pngBuffer = await createSquarePng(imageBytes);
    return encodePngInIco(pngBuffer);
  }
  // 无图像解码器注入时（例如纯 Node 测试环境），若入参本身是 <=256px PNG 则直接封装 ICO。
  return encodePngInIco(imageBytes);
}

async function runAttrib(args) {
  if (process.platform !== 'win32') return;
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const systemAttrib = path.join(sysRoot, 'System32', 'attrib.exe');
  const attribExe = fs.existsSync(systemAttrib) ? systemAttrib : 'attrib.exe';
  await execFileAsync(attribExe, args, { windowsHide: true, timeout: 10000 });
}

async function defaultSetWinAttributes({ workDir, iconPath, iniPath }) {
  if (process.platform !== 'win32') return;
  await runAttrib(['+h', '+s', iconPath]);
  await runAttrib(['+h', '+s', iniPath]);
  await runAttrib(['+r', workDir]);
}

async function clearHiddenSystemIfExists(filePath) {
  if (process.platform !== 'win32') return;
  if (!fs.existsSync(filePath)) return;
  await runAttrib(['-h', '-s', '-r', filePath]).catch(() => {});
}

async function ensureDirectoryPlain(targetDir) {
  const absolute = path.resolve(targetDir);
  const parsed = path.parse(absolute);
  let current = parsed.root;
  for (const part of path.relative(parsed.root, absolute).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = await fsp.lstat(current);
    if (stat.isSymbolicLink()) {
      throw new Error('目标目录路径包含符号链接或目录联接，拒绝写入文件夹图标。');
    }
  }
  const stat = await fsp.lstat(absolute);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('目标路径不是普通文件夹，无法写入文件夹图标。');
  }
}

async function ensureNotSymlinkFile(filePath) {
  const st = await fsp.lstat(filePath).catch(err => (err && err.code === 'ENOENT' ? null : Promise.reject(err)));
  if (st && st.isSymbolicLink()) {
    throw new Error('目标文件为符号链接，拒绝写入。');
  }
}

async function applyFolderIcon({ workDir, workno, coverBytes, removeJpgFile = true, createSquarePng, setWinAttributes }) {
  const code = String(workno || '').trim().toUpperCase();
  if (!WORKNO_RE.test(code)) {
    throw new Error('文件夹图标生成需要有效的 RJ/BJ/VJ 编号。');
  }
  const resolvedDir = path.resolve(workDir);
  await ensureDirectoryPlain(resolvedDir);

  const iconName = `@folder-icon-${code}.ico`;
  const iconPath = path.join(resolvedDir, iconName);
  const iniPath = path.join(resolvedDir, 'desktop.ini');
  const jpgPath = path.join(resolvedDir, 'cover.jpg');

  for (const p of [iconPath, iniPath, jpgPath]) {
    await ensureNotSymlinkFile(p);
  }

  const icoBuffer = await makeSquareIconBuffer(coverBytes, createSquarePng);

  await clearHiddenSystemIfExists(iconPath);
  await clearHiddenSystemIfExists(iniPath);

  await fsp.writeFile(iconPath, icoBuffer);
  if (!removeJpgFile && !fs.existsSync(jpgPath)) {
    await fsp.writeFile(jpgPath, coverBytes);
  }

  const iniContent = [
    '[.ShellClassInfo]',
    `IconResource="${iconName}",0`,
    '[ViewState]',
    'Mode=',
    'Vid=',
    'FolderType=StorageProviderGeneric',
    '',
  ].join('\r\n');
  await fsp.writeFile(iniPath, iniContent, 'utf8');

  if (typeof setWinAttributes === 'function') {
    await setWinAttributes({ workDir: resolvedDir, iconPath, iniPath });
  } else {
    await defaultSetWinAttributes({ workDir: resolvedDir, iconPath, iniPath });
  }

  return { iconName, iconPath, iniPath };
}

module.exports = {
  encodePngInIco,
  makeSquareIconBuffer,
  applyFolderIcon,
};
