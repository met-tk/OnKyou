'use strict';
const fs = require('node:fs');
const path = require('node:path');
const APP_ID = 'com.onkyou.desktop';

function plainPath(directory) {
  let current = path.resolve(directory);
  while (true) {
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw new Error('音境的数据路径不能经过符号链接或目录联接。');
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

function prepareStorage({ packaged, executable, projectRoot, localAppData, testMode, override }) {
  const appDir = path.dirname(executable);
  const installation = path.join(appDir, 'installed.json');
  let installed = false;
  if (packaged && fs.existsSync(installation)) {
    plainPath(installation);
    const marker = JSON.parse(fs.readFileSync(installation, 'utf8'));
    if (marker.appId !== APP_ID || marker.installed !== true) throw new Error('安装标记无效，请重新安装音境。');
    installed = true;
  }
  if (installed && (!localAppData || !path.isAbsolute(localAppData))) throw new Error('无法确定 Windows 本地应用数据目录。');
  const dataDir = path.resolve(testMode && override ? override : installed ? path.join(localAppData, 'OnKyou') : packaged ? path.join(appDir, 'data') : path.join(projectRoot, '.data'));
  plainPath(dataDir);
  const ownership = path.join(dataDir, '.onkyou-owned');
  plainPath(ownership);
  if (fs.existsSync(ownership)) {
    if (fs.readFileSync(ownership, 'utf8').trim() !== APP_ID) throw new Error('此数据目录不属于音境，已停止写入。');
  } else if (installed && !(testMode && override) && fs.existsSync(dataDir) && fs.readdirSync(dataDir).length) {
    throw new Error('安装版的数据目录已被其他文件占用。请先保存其中的文件，再重新启动。');
  }
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(ownership, APP_ID, 'utf8');
  return { dataDir, installed };
}

module.exports = { prepareStorage, plainPath, APP_ID };
