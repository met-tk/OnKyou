'use strict';

// Download only verified ZIP distributions into the project; never run an installer.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const tools = path.join(root, '.tools');
const downloads = path.join(tools, 'downloads');
const jdkArchive = path.join(downloads, 'temurin-jdk21-windows-x64.zip');
const androidArchive = path.join(downloads, 'android-commandlinetools-win.zip');
const jdkDirectory = path.join(tools, 'jdk21');
const sdkDirectory = path.join(tools, 'android-sdk');

const archives = [
  {
    name: 'Temurin JDK 21',
    url: 'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip',
    file: jdkArchive,
    sha256: 'bbebea1469996b276683c9299c227b294f85c847039c82633218186a4ad4fbf2',
    bytes: 205447663,
  },
  {
    name: 'Android command-line tools',
    url: 'https://dl.google.com/android/repository/commandlinetools-win-15859902_latest.zip',
    file: androidArchive,
    sha256: '90ae805d20434428bffcb699c290860f19bb5f66a67e6b330067e3de801fb04a',
    bytes: 155655386,
  },
];

function inProject(target) {
  const relative = path.relative(root, path.resolve(target));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`拒绝操作项目外路径：${target}`);
}

async function digest(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function download(item) {
  inProject(item.file);
  if (fs.existsSync(item.file) && (await digest(item.file)) === item.sha256) {
    console.log(`${item.name} 已校验，跳过下载。`);
    return;
  }
  const temporary = `${item.file}.${process.pid}.partial`;
  inProject(temporary);
  if (fs.existsSync(temporary)) throw new Error(`发现未完成的下载：${temporary}`);
  const response = await fetch(item.url, { headers: { 'Accept-Encoding': 'identity' }, signal: AbortSignal.timeout(20 * 60 * 1000) });
  if (!response.ok || !response.body) throw new Error(`${item.name} 下载失败：HTTP ${response.status}`);
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length !== item.bytes) throw new Error(`${item.name} 长度不符：${length}`);
  let received = 0;
  const progress = new Transform({ transform(chunk, _encoding, callback) {
    received += chunk.length;
    if (received > item.bytes) return callback(new Error(`${item.name} 超出预期大小`));
    callback(null, chunk);
  } });
  await pipeline(Readable.fromWeb(response.body), progress, fs.createWriteStream(temporary, { flags: 'wx' }));
  if (received !== item.bytes || (await digest(temporary)) !== item.sha256) throw new Error(`${item.name} SHA-256 校验失败`);
  await fsp.rename(temporary, item.file);
  console.log(`${item.name} 下载并校验通过。`);
}

function extract(archive, destination) {
  inProject(archive);
  inProject(destination);
  fs.mkdirSync(destination, { recursive: true });
  const result = spawnSync('tar.exe', ['-xf', archive, '-C', destination], { stdio: 'inherit', windowsHide: true });
  if (result.status !== 0) throw new Error(`解压失败：${archive}`);
}

async function main() {
  if (process.platform !== 'win32') throw new Error('此脚本仅用于 Windows 构建机。');
  await fsp.mkdir(downloads, { recursive: true });
  for (const item of archives) await download(item);
  if (!fs.existsSync(jdkDirectory) || !(await fsp.readdir(jdkDirectory)).some(name => name.startsWith('jdk-'))) extract(jdkArchive, jdkDirectory);
  const jdkName = (await fsp.readdir(jdkDirectory)).find(name => name.startsWith('jdk-'));
  const javaHome = path.join(jdkDirectory, jdkName);
  if (!fs.existsSync(path.join(javaHome, 'bin', 'java.exe'))) throw new Error('JDK 解压结果不完整。');
  const commandTools = path.join(sdkDirectory, 'cmdline-tools');
  const latest = path.join(commandTools, 'latest');
  if (!fs.existsSync(path.join(latest, 'bin', 'sdkmanager.bat'))) {
    const staging = path.join(tools, 'android-commandlinetools-staging');
    inProject(staging);
    if (fs.existsSync(staging)) throw new Error(`发现未完成的解压：${staging}`);
    extract(androidArchive, staging);
    const unpacked = path.join(staging, 'cmdline-tools');
    if (!fs.existsSync(path.join(unpacked, 'bin', 'sdkmanager.bat'))) throw new Error('Android 命令行工具解压结果不完整。');
    await fsp.mkdir(commandTools, { recursive: true });
    await fsp.rename(unpacked, latest);
    await fsp.rmdir(staging);
  }
  console.log(`JAVA_HOME=${javaHome}`);
  console.log(`ANDROID_HOME=${sdkDirectory}`);
  console.log('后续用项目内 sdkmanager.bat 安装 platforms;android-36、build-tools;36.0.0 和 platform-tools。');
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
