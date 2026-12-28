'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { GITHUB_OWNER, GITHUB_REPO, selectBestRelease } = require('../desktop/updater.cjs');
const { androidApks } = require('../mobile/scripts/android-apks.cjs');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'release');
const { version } = require('../package.json');
const tag = `v${version}`;
const releases = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;

async function describeAsset(name) {
  const file = path.join(output, name);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || !stat.size) throw new Error(`发布文件无效：${name}`);
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return {
    name, size: stat.size,
    digest: `sha256:${hash.digest('hex')}`,
    browser_download_url: `${releases}/download/${tag}/${name}`,
  };
}

async function prepare() {
  if (!/^\d+\.\d+\.\d+$/.test(version) || version !== require('../mobile/package.json').version) {
    throw new Error('请先统一 Windows 与 Android 的版本号。');
  }
  const gradle = fs.readFileSync(path.join(root, 'mobile/android/app/build.gradle'), 'utf8');
  const body = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').trim();
  if (!gradle.includes(`versionName "${version}"`) || !body.split(/\r?\n/)[0].endsWith(' ' + version)) {
    throw new Error('请核对 Android 版本号和发布说明。');
  }
  const stem = `OnKyou-${version}`;
  const assets = await Promise.all([
    `${stem}-setup-win-x64.exe`, `${stem}-portable-win-x64.zip`,
    ...androidApks(version).map(apk => apk.name),
  ].map(describeAsset));
  // Older Windows and Android clients read the combined checksum file.
  const sumsName = `${stem}-SHA256SUMS.txt`;
  const sums = assets.map(asset => `${asset.digest.slice(7)}  ${asset.name}\n`).join('');
  fs.writeFileSync(path.join(output, sumsName), sums);
  assets.push(await describeAsset(sumsName));

  // Use the same fields as GitHub's releases endpoint so both clients can validate either source.
  const manifest = [{ tag_name: tag, html_url: `${releases}/tag/${tag}`, draft: false, prerelease: false, body, assets }];
  for (const mode of ['installed', 'portable']) {
    if (!selectBestRelease(manifest, { currentVersion: '0.0.0', mode })) throw new Error(`无法识别 ${mode} 更新包。`);
  }
  // Check asset names above as if published, then mark test builds so clients skip them.
  if (process.argv.includes('--prerelease')) manifest[0].prerelease = true;
  fs.writeFileSync(path.join(output, 'OnKyou-updates.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log([...assets.map(asset => asset.name), 'OnKyou-updates.json'].join('\n'));
}

prepare().catch(error => { console.error(error.message); process.exitCode = 1; });
