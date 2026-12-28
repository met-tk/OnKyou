'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { checkedOutputs } = require('./android-apks.cjs');

const mobile = path.resolve(__dirname, '..');
const root = path.resolve(mobile, '..');
const version = require(path.join(mobile, 'package.json')).version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Android 版本号必须是三段数字。');
const tools = path.join(root, '.tools');
const jdkRoot = path.join(tools, 'jdk21');
const jdks = fs.existsSync(jdkRoot) ? fs.readdirSync(jdkRoot).filter(name => /^jdk-21\./.test(name)) : [];
if (jdks.length !== 1) throw new Error('请先在项目根目录运行 node scripts/setup-android-toolchain.cjs 准备便携 JDK 21。');
const javaHome = path.join(jdkRoot, jdks[0]);
const androidHome = path.join(tools, 'android-sdk');
const socketDirectory = path.join(tools, 'java-sockets');
if (!fs.existsSync(path.join(javaHome, 'bin', 'java.exe')) || !fs.existsSync(path.join(androidHome, 'platforms', 'android-36', 'android.jar'))) {
  throw new Error('项目内 JDK 或 Android SDK 不完整；请按 mobile/README.md 准备。');
}
const env = {
  ...process.env,
  JAVA_HOME: javaHome,
  ANDROID_HOME: androidHome,
  ANDROID_SDK_ROOT: androidHome,
  ANDROID_USER_HOME: path.join(tools, 'android-user'),
  GRADLE_USER_HOME: path.join(tools, 'gradle-home'),
  JAVA_TOOL_OPTIONS: `"-Djdk.net.unixdomain.tmpdir=${socketDirectory}"`,
};
const android = path.join(mobile, 'android');
fs.mkdirSync(socketDirectory, { recursive: true });
fs.mkdirSync(env.GRADLE_USER_HOME, { recursive: true });
const gradle = path.join(android, 'gradlew.bat');
if (!fs.existsSync(gradle)) throw new Error('Android Gradle wrapper 缺失。');
const result = spawnSync('cmd.exe', ['/d', '/c', gradle, 'assembleDebug', ...process.argv.slice(2)], { cwd: android, env, stdio: 'inherit', windowsHide: true });
if (result.error || result.status !== 0) throw result.error || new Error(`Android 构建失败 (${result.status})`);
const apkDir = path.join(android, 'app', 'build', 'outputs', 'apk', 'debug');
const metadata = JSON.parse(fs.readFileSync(path.join(apkDir, 'output-metadata.json'), 'utf8'));
const apks = checkedOutputs(metadata, version);
const release = path.join(root, 'release');
fs.mkdirSync(release, { recursive: true });
for (const { outputFile, name } of apks) {
  const file = path.join(release, name);
  fs.copyFileSync(path.join(apkDir, outputFile), file);
  const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  fs.writeFileSync(path.join(release, name.replace(/\.apk$/, '-SHA256.txt')), `${hash}  ${name}\n`);
  console.log(`Android 开发预览包：${file}`);
}
