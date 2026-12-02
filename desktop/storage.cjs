'use strict';
const fs = require('node:fs');
const path = require('node:path');
const APP_ID = 'com.onkyou.desktop';
const LEGACY_APP_ID = 'com.otoha.desktop';
const MAX_LEGACY_LIBRARY_BYTES = 64 * 1024 * 1024;
const MAX_LEGACY_COVER_BYTES = 16 * 1024 * 1024;

function plainPath(directory) {
  let current = path.resolve(directory);
  while (true) {
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw new Error('音境的数据路径不能经过符号链接或目录联接。');
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

function migrateLegacyOtohaData(localAppData, dataDir) {
  try {
    const legacyDir = path.join(localAppData, 'Otoha');
    if (!fs.existsSync(legacyDir)) return false;
    plainPath(legacyDir);
    if (fs.lstatSync(legacyDir).isSymbolicLink() || !fs.lstatSync(legacyDir).isDirectory()) return false;

    const legacyOwned = path.join(legacyDir, '.otoha-owned');
    if (!fs.existsSync(legacyOwned)) return false;
    const ownedStat = fs.lstatSync(legacyOwned);
    if (ownedStat.isSymbolicLink() || !ownedStat.isFile() || ownedStat.size > 256) return false;
    if (fs.readFileSync(legacyOwned, 'utf8').trim() !== LEGACY_APP_ID) return false;

    const legacyLib = path.join(legacyDir, 'library.json');
    if (!fs.existsSync(legacyLib)) return false;
    const libStat = fs.lstatSync(legacyLib);
    if (libStat.isSymbolicLink() || !libStat.isFile() || libStat.size <= 0 || libStat.size > MAX_LEGACY_LIBRARY_BYTES) return false;

    const targetLib = path.join(dataDir, 'library.json');
    if (fs.existsSync(targetLib)) return false;
    const tmpLib = `${targetLib}.${process.pid}.tmp`;
    fs.copyFileSync(legacyLib, tmpLib);
    fs.renameSync(tmpLib, targetLib);

    const legacyCovers = path.join(legacyDir, 'covers');
    if (fs.existsSync(legacyCovers)) {
      const coversStat = fs.lstatSync(legacyCovers);
      if (!coversStat.isSymbolicLink() && coversStat.isDirectory()) {
        const targetCovers = path.join(dataDir, 'covers');
        fs.mkdirSync(targetCovers, { recursive: true });
        for (const entry of fs.readdirSync(legacyCovers, { withFileTypes: true })) {
          if (entry.isSymbolicLink() || !entry.isFile()) continue;
          const srcFile = path.join(legacyCovers, entry.name);
          const srcStat = fs.lstatSync(srcFile);
          if (srcStat.isSymbolicLink() || !srcStat.isFile() || srcStat.size > MAX_LEGACY_COVER_BYTES) continue;
          const destFile = path.join(targetCovers, entry.name);
          if (!fs.existsSync(destFile)) {
            fs.copyFileSync(srcFile, destFile);
          }
        }
      }
    }
    return true;
  } catch {
    return false;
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
  if (installed && !(testMode && override) && !fs.existsSync(path.join(dataDir, 'library.json'))) {
    migrateLegacyOtohaData(localAppData, dataDir);
  }
  return { dataDir, installed };
}

module.exports = { prepareStorage, plainPath, APP_ID };
