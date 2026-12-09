'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { plainPath } = require('./storage.cjs');

const GITHUB_OWNER = 'met-tk';
const GITHUB_REPO = 'OnKyou';
const RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=10`;
const RELEASES_PAGE_PREFIX = `/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
const MAX_RELEASES_JSON_BYTES = 2 * 1024 * 1024;
const MAX_CHECKSUMS_BYTES = 256 * 1024;
const MAX_UPDATE_ASSET_BYTES = 512 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const META_TIMEOUT_MS = 20000;
const STREAM_STALL_TIMEOUT_MS = 45000;
const PROGRESS_THROTTLE_MS = 120;

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;

function parseSemver(value) {
  if (typeof value !== 'string') return null;
  const match = SEMVER_RE.exec(value.trim());
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  if (parts.some(num => !Number.isSafeInteger(num) || num < 0)) return null;
  return parts;
}

function compareSemver(a, b) {
  const pa = Array.isArray(a) ? a : parseSemver(a);
  const pb = Array.isArray(b) ? b : parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

function trustedUpdateUrl(value) {
  const url = new URL(String(value));
  const host = url.hostname.toLowerCase();
  const allowedHost = host === 'api.github.com'
    || host === 'github.com'
    || host.endsWith('.githubusercontent.com');
  if (
    url.protocol !== 'https:'
    || url.username
    || url.password
    || (url.port && url.port !== '443')
    || !allowedHost
  ) {
    throw new Error('只允许从 GitHub 官方安全域名获取更新。');
  }
  return url.href;
}

function trustedReleasePageUrl(value) {
  const url = new URL(String(value));
  if (
    url.protocol !== 'https:'
    || url.username
    || url.password
    || (url.port && url.port !== '443')
    || url.hostname.toLowerCase() !== 'github.com'
    || (url.pathname !== RELEASES_PAGE_PREFIX && !url.pathname.startsWith(`${RELEASES_PAGE_PREFIX}/`))
  ) {
    throw new Error('发布页地址必须是当前项目的 GitHub Releases 页面。');
  }
  return url.href;
}

function parseSha256Sums(text, filename) {
  if (typeof text !== 'string' || typeof filename !== 'string' || !filename) return null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (!match) continue;
    if (match[2].trim() === filename) return match[1].toLowerCase();
  }
  return null;
}

function summarizeReleaseNotes(body) {
  if (typeof body !== 'string' || !body.trim()) return '';
  const cleanedLines = [];
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
      .replace(/^\s*#{1,6}\s*/, '')
      .trim();
    if (!line) continue;
    cleanedLines.push(line);
    if (cleanedLines.length >= 12) break;
  }
  const joined = cleanedLines.join('\n');
  return joined.length > 1200 ? `${joined.slice(0, 1199)}…` : joined;
}

function selectBestRelease(releases, { currentVersion, mode }) {
  const currentParsed = parseSemver(currentVersion);
  if (!currentParsed || !Array.isArray(releases)) return null;

  const candidates = [];
  for (const rel of releases) {
    if (!rel || typeof rel !== 'object' || rel.draft || rel.prerelease) continue;
    const tag = typeof rel.tag_name === 'string' ? rel.tag_name.trim() : '';
    const parsed = parseSemver(tag);
    if (!parsed || compareSemver(parsed, currentParsed) <= 0) continue;

    let releaseUrl;
    try {
      releaseUrl = trustedReleasePageUrl(rel.html_url);
    } catch {
      continue;
    }

    const latestVersion = parsed.join('.');
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const expectedAssetName = mode === 'installed'
      ? `OnKyou-${latestVersion}-setup-win-x64.exe`
      : `OnKyou-${latestVersion}-portable-win-x64.zip`;
    const checksumName = `OnKyou-${latestVersion}-SHA256SUMS.txt`;

    const findTrustedAsset = name => {
      const asset = assets.find(item => item && item.name === name && typeof item.browser_download_url === 'string');
      if (!asset) return null;
      try {
        return {
          name: asset.name,
          size: Number.isFinite(asset.size) && asset.size > 0 ? asset.size : 0,
          url: trustedUpdateUrl(asset.browser_download_url),
        };
      } catch {
        return null;
      }
    };

    const primaryAsset = findTrustedAsset(expectedAssetName);
    const checksumAsset = findTrustedAsset(checksumName);

    if (mode === 'installed' || mode === 'portable') {
      if (!primaryAsset || !checksumAsset) continue;
      candidates.push({
        parsed,
        info: {
          currentVersion: currentParsed.join('.'),
          latestVersion,
          tagName: tag,
          releaseUrl,
          notes: summarizeReleaseNotes(rel.body),
          publishedAt: typeof rel.published_at === 'string' ? rel.published_at : '',
          mode,
          canAutoUpdate: true,
          assetName: primaryAsset.name,
          assetSize: primaryAsset.size,
          assetUrl: primaryAsset.url,
          checksumUrl: checksumAsset.url,
        },
      });
    } else {
      const fallbackAsset = primaryAsset || findTrustedAsset(`OnKyou-${latestVersion}-setup-win-x64.exe`);
      const mobileOnly = assets.some(item => /-android/i.test(item?.name || '')) && !fallbackAsset;
      if (mobileOnly) continue;
      candidates.push({
        parsed,
        info: {
          currentVersion: currentParsed.join('.'),
          latestVersion,
          tagName: tag,
          releaseUrl,
          notes: summarizeReleaseNotes(rel.body),
          publishedAt: typeof rel.published_at === 'string' ? rel.published_at : '',
          mode: 'dev',
          canAutoUpdate: false,
          assetName: fallbackAsset ? fallbackAsset.name : null,
          assetSize: fallbackAsset ? fallbackAsset.size : 0,
          assetUrl: null,
          checksumUrl: null,
        },
      });
    }
  }

  candidates.sort((a, b) => compareSemver(b.parsed, a.parsed));
  return candidates[0]?.info || null;
}

async function cleanupStaleUpdates(dataDir) {
  if (!dataDir) return;
  try {
    const resolvedDataDir = path.resolve(dataDir);
    const updatesDir = path.join(resolvedDataDir, 'updates');
    plainPath(updatesDir);
    await fsp.rm(updatesDir, { recursive: true, force: true });
  } catch { /* 启动或取消后的垃圾清理失败不得阻断主流程 */ }
}

async function checkDirectoryNoSymlinks(directory) {
  const stack = [path.resolve(directory)];
  while (stack.length) {
    const current = stack.pop();
    const entries = await fsp.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const target = path.join(current, entry.name);
      const stat = await fsp.lstat(target);
      if (stat.isSymbolicLink()) {
        throw new Error('更新包包含非法符号链接，已中止更新。');
      }
      if (stat.isDirectory()) stack.push(target);
    }
  }
}

async function locatePortableAppRoot(extractDir) {
  const hasAppMarkers = async dir => {
    try {
      const exeStat = await fsp.lstat(path.join(dir, 'OnKyou.exe'));
      const pkgStat = await fsp.lstat(path.join(dir, 'resources', 'app', 'package.json'));
      return exeStat.isFile() && !exeStat.isSymbolicLink() && pkgStat.isFile() && !pkgStat.isSymbolicLink();
    } catch {
      return false;
    }
  };
  if (await hasAppMarkers(extractDir)) return extractDir;
  const entries = await fsp.readdir(extractDir, { withFileTypes: true });
  const dirs = entries.filter(entry => entry.isDirectory() && !entry.isSymbolicLink());
  if (dirs.length === 1) {
    const nested = path.join(extractDir, dirs[0].name);
    if (await hasAppMarkers(nested)) return nested;
  }
  throw new Error('解压后的便携包目录结构无效。');
}

function defaultExtractZip(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      "Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Archive/Microsoft.PowerShell.Archive.psd1') -ErrorAction Stop",
      'Expand-Archive -LiteralPath $env:ONKYOU_ZIP_PATH -DestinationPath $env:ONKYOU_EXTRACT_DIR -Force',
    ].join('\n');
    const child = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(psScript, 'utf16le').toString('base64')],
      {
        env: { ...process.env, ONKYOU_ZIP_PATH: zipPath, ONKYOU_EXTRACT_DIR: destDir },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`解压更新包失败 (${code})：${stderr.trim() || '未知错误'}`));
    });
  });
}

function buildInstalledUpdaterScript() {
  return '\uFEFF' + [
    "$ErrorActionPreference = 'SilentlyContinue'",
    '$pidToWait = [int]$env:ONKYOU_UPDATER_PID',
    '$installer = $env:ONKYOU_UPDATER_INSTALLER',
    '$targetExe = $env:ONKYOU_UPDATER_TARGET_EXE',
    '$updatesDir = $env:ONKYOU_UPDATER_UPDATES_DIR',
    'for ($i = 0; $i -lt 300; $i++) {',
    '  if (-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)) { break }',
    '  Start-Sleep -Milliseconds 100',
    '}',
    'Start-Sleep -Milliseconds 250',
    'if ($installer -and (Test-Path -LiteralPath $installer)) {',
    '  $proc = Start-Process -FilePath $installer -ArgumentList "/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART" -Wait -PassThru',
    '  Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue',
    '  if ($proc -and $proc.ExitCode -eq 0 -and $targetExe -and (Test-Path -LiteralPath $targetExe)) {',
    '    Start-Process -FilePath $targetExe -WorkingDirectory (Split-Path -Parent $targetExe)',
    '  }',
    '}',
    'if ($updatesDir -and (Test-Path -LiteralPath $updatesDir)) {',
    '  Get-ChildItem -LiteralPath $updatesDir -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne "apply-update.ps1" } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue',
    '}',
    'Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue',
  ].join('\r\n') + '\r\n';
}

function buildPortableUpdaterScript() {
  return '\uFEFF' + [
    "$ErrorActionPreference = 'Stop'",
    '$pidToWait = [int]$env:ONKYOU_UPDATER_PID',
    '$appDir = $env:ONKYOU_UPDATER_APP_DIR',
    '$newDir = $env:ONKYOU_UPDATER_NEW_DIR',
    '$updatesDir = $env:ONKYOU_UPDATER_UPDATES_DIR',
    '$targetExe = $env:ONKYOU_UPDATER_TARGET_EXE',
    '$rollbackDir = Join-Path $updatesDir "rollback"',
    'for ($i = 0; $i -lt 300; $i++) {',
    '  $alive = Get-Process -Id $pidToWait -ErrorAction SilentlyContinue',
    '  $locked = Get-Process -Name "OnKyou" -ErrorAction SilentlyContinue | Where-Object { $_.Path -and ($_.Path -ieq $targetExe) }',
    '  if (-not $alive -and -not $locked) { break }',
    '  Start-Sleep -Milliseconds 100',
    '}',
    'Start-Sleep -Milliseconds 350',
    'if (Test-Path -LiteralPath $rollbackDir) { Remove-Item -LiteralPath $rollbackDir -Recurse -Force -ErrorAction SilentlyContinue }',
    'New-Item -ItemType Directory -Path $rollbackDir -Force | Out-Null',
    '$swapping = $false',
    'try {',
    '  Get-ChildItem -LiteralPath $appDir -Force | Where-Object { $_.Name -ine "data" } | ForEach-Object {',
    '    Move-Item -LiteralPath $_.FullName -Destination (Join-Path $rollbackDir $_.Name) -Force',
    '  }',
    '  $swapping = $true',
    '  Get-ChildItem -LiteralPath $newDir -Force | Where-Object { $_.Name -ine "data" } | ForEach-Object {',
    '    Move-Item -LiteralPath $_.FullName -Destination (Join-Path $appDir $_.Name) -Force',
    '  }',
    '  Remove-Item -LiteralPath $rollbackDir -Recurse -Force -ErrorAction SilentlyContinue',
    '  Remove-Item -LiteralPath (Join-Path $updatesDir "extracted") -Recurse -Force -ErrorAction SilentlyContinue',
    '} catch {',
    '  if ($swapping) {',
    '    Get-ChildItem -LiteralPath $appDir -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -ine "data" } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue',
    '  }',
    '  if (Test-Path -LiteralPath $rollbackDir) {',
    '    Get-ChildItem -LiteralPath $rollbackDir -Force -ErrorAction SilentlyContinue | ForEach-Object {',
    '      Move-Item -LiteralPath $_.FullName -Destination (Join-Path $appDir $_.Name) -Force -ErrorAction SilentlyContinue',
    '    }',
    '  }',
    '}',
    'if ($targetExe -and (Test-Path -LiteralPath $targetExe)) {',
    '  Start-Process -FilePath $targetExe -WorkingDirectory $appDir',
    '}',
    'Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue',
  ].join('\r\n') + '\r\n';
}

function defaultSpawnPowerShell(scriptPath, extraEnv) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: { ...process.env, ...extraEnv },
      },
    );
    let done = false;
    child.once('error', err => {
      if (done) return;
      done = true;
      reject(err);
    });
    setTimeout(() => {
      if (done) return;
      done = true;
      child.unref();
      resolve();
    }, 80);
  });
}

function publicReleaseInfo(info) {
  if (!info) return null;
  return {
    currentVersion: info.currentVersion,
    latestVersion: info.latestVersion,
    tagName: info.tagName,
    releaseUrl: info.releaseUrl,
    notes: info.notes,
    publishedAt: info.publishedAt,
    mode: info.mode,
    canAutoUpdate: Boolean(info.canAutoUpdate),
    assetName: info.assetName || null,
    assetSize: Number(info.assetSize) || 0,
  };
}

function createUpdater(options = {}) {
  const dataDir = path.resolve(options.dataDir || '.');
  const currentVersion = String(options.currentVersion || '0.0.0');
  const packaged = Boolean(options.packaged);
  const installed = Boolean(options.installed);
  const mode = !packaged ? 'dev' : installed ? 'installed' : 'portable';
  const execPath = options.execPath || process.execPath;
  const fetcher = options.fetch || globalThis.fetch;
  const stopBackgroundSync = typeof options.stopBackgroundSync === 'function' ? options.stopBackgroundSync : async () => {};
  const quitApp = typeof options.quitApp === 'function' ? options.quitApp : () => {};
  const onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : () => {};
  const logError = typeof options.logError === 'function' ? options.logError : () => {};
  const extractZip = typeof options.extractZip === 'function' ? options.extractZip : defaultExtractZip;
  const spawnInstaller = typeof options.spawnInstaller === 'function' ? options.spawnInstaller : defaultSpawnPowerShell;
  const stallTimeoutMs = Number.isFinite(options.stallTimeoutMs) ? options.stallTimeoutMs : STREAM_STALL_TIMEOUT_MS;

  let activeInfo = null;
  let activeAbort = null;
  let activeOpId = 0;
  let activeTaskPromise = null;
  let cancelRequested = false;
  let state = {
    phase: 'idle',
    mode,
    currentVersion,
    update: null,
    receivedBytes: 0,
    totalBytes: 0,
    percent: null,
    error: '',
  };

  const getState = () => structuredClone(state);
  const emitState = patch => {
    state = { ...state, ...patch };
    try { onStateChange(getState()); } catch { /* ignore */ }
    return getState();
  };

  async function requestWithRedirects(url, { accept = '*/*', signal } = {}) {
    let current = trustedUpdateUrl(url);
    for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
      const response = await fetcher(current, {
        redirect: 'manual',
        signal,
        headers: {
          Accept: accept,
          'User-Agent': `OnKyou/${currentVersion}`,
        },
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get('location');
        if (!location) throw new Error('更新重定向缺少目标地址。');
        current = trustedUpdateUrl(new URL(location, current).href);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(response.status === 403 || response.status === 429
          ? `GitHub 接口请求受限 (HTTP ${response.status})`
          : `GitHub 更新检查失败 (HTTP ${response.status})`);
      }
      return response;
    }
    throw new Error('更新重定向次数过多。');
  }

  async function readResponseBuffer(response, maxBytes) {
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await response.body?.cancel();
      throw new Error('更新响应体积超出限制。');
    }
    if (!response.body) return Buffer.alloc(0);
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) throw new Error('更新响应体积超出限制。');
        chunks.push(Buffer.from(value));
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks);
  }

  async function checkForUpdates({ silent = false } = {}) {
    if (['checking', 'downloading', 'verifying', 'extracting', 'installing'].includes(state.phase)) {
      return getState();
    }
    emitState({ phase: 'checking', error: '', receivedBytes: 0, totalBytes: 0, percent: null });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException('检查更新超时', 'TimeoutError')), META_TIMEOUT_MS);
    try {
      const response = await requestWithRedirects(RELEASES_API_URL, {
        accept: 'application/vnd.github+json',
        signal: controller.signal,
      });
      const bytes = await readResponseBuffer(response, MAX_RELEASES_JSON_BYTES);
      const releases = JSON.parse(bytes.toString('utf8'));
      const best = selectBestRelease(releases, { currentVersion, mode });
      if (!best) {
        activeInfo = null;
        return emitState({ phase: 'up-to-date', update: null, error: '', receivedBytes: 0, totalBytes: 0, percent: null });
      }
      activeInfo = best;
      return emitState({ phase: 'available', update: publicReleaseInfo(best), error: '', receivedBytes: 0, totalBytes: 0, percent: null });
    } catch (error) {
      const message = error?.message || '检查更新失败。';
      try { logError(`[updater] checkForUpdates failed: ${message}`); } catch { /* ignore */ }
      if (silent) {
        activeInfo = null;
        return emitState({ phase: 'idle', update: null, error: '', receivedBytes: 0, totalBytes: 0, percent: null });
      }
      return emitState({ phase: 'error', error: message });
    } finally {
      clearTimeout(timer);
    }
  }

  async function downloadVerifiedAsset(info, opId) {
    const updatesDir = path.join(dataDir, 'updates');
    await cleanupStaleUpdates(dataDir);
    plainPath(dataDir);
    await fsp.mkdir(updatesDir, { recursive: true });
    plainPath(updatesDir);

    const controller = new AbortController();
    activeAbort = controller;
    let stallTimer = null;
    const armStall = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        controller.abort(new Error('下载超时，请稍后重试。'));
      }, stallTimeoutMs);
    };

    try {
      armStall();
      const sumRes = await requestWithRedirects(info.checksumUrl, { signal: controller.signal });
      const sumBytes = await readResponseBuffer(sumRes, MAX_CHECKSUMS_BYTES);
      const expectedSha = parseSha256Sums(sumBytes.toString('utf8'), info.assetName);
      if (!expectedSha) throw new Error('校验清单中缺少对应安装包的 SHA-256 校验值。');

      armStall();
      const assetRes = await requestWithRedirects(info.assetUrl, { signal: controller.signal });
      const headerTotal = Number(assetRes.headers.get('content-length'));
      const totalBytes = Number.isFinite(headerTotal) && headerTotal > 0 ? headerTotal : (info.assetSize || 0);
      if (totalBytes > MAX_UPDATE_ASSET_BYTES) {
        await assetRes.body?.cancel();
        throw new Error('更新安装包大小超过限制。');
      }
      if (!assetRes.body) throw new Error('安装包响应内容为空。');

      const partPath = path.join(updatesDir, `${info.assetName}.part`);
      const finalPath = path.join(updatesDir, info.assetName);
      const hash = crypto.createHash('sha256');
      const writer = fs.createWriteStream(partPath);
      let writerError = null;
      const closeWriter = () => new Promise(resolve => {
        if (writer.closed) return resolve();
        const done = () => { clearTimeout(timer); resolve(); };
        const timer = setTimeout(done, 250);
        if (typeof timer.unref === 'function') timer.unref();
        writer.once('close', done);
        writer.destroy();
      });
      await new Promise((resolve, reject) => {
        const onOpen = () => { writer.off('error', onOpenErr); resolve(); };
        const onOpenErr = err => { writer.off('open', onOpen); reject(err); };
        writer.once('open', onOpen);
        writer.once('error', onOpenErr);
      });
      writer.on('error', err => {
        if (!writerError) writerError = err;
        controller.abort(err);
      });

      const reader = assetRes.body.getReader();
      let receivedBytes = 0;
      let lastProgressAt = 0;
      const emitProgress = (force = false) => {
        if (opId !== activeOpId) return;
        const now = Date.now();
        if (!force && now - lastProgressAt < PROGRESS_THROTTLE_MS) return;
        lastProgressAt = now;
        const percent = totalBytes > 0 ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100)) : null;
        emitState({ phase: 'downloading', receivedBytes, totalBytes, percent });
      };

      emitProgress(true);
      try {
        while (true) {
          if (writerError) throw writerError;
          armStall();
          const { done, value } = await reader.read();
          if (done) break;
          if (writerError) throw writerError;
          receivedBytes += value.length;
          if (receivedBytes > MAX_UPDATE_ASSET_BYTES) {
            throw new Error('更新安装包大小超过限制。');
          }
          const buf = Buffer.from(value);
          hash.update(buf);
          if (!writer.write(buf)) {
            await new Promise((resolve, reject) => {
              const onDrain = () => { writer.off('error', onErr); resolve(); };
              const onErr = err => { writer.off('drain', onDrain); reject(err); };
              writer.once('drain', onDrain);
              writer.once('error', onErr);
            });
          }
          emitProgress(false);
        }
        if (writerError) throw writerError;
        await new Promise((resolve, reject) => {
          const onClose = () => { writer.off('error', onEndErr); resolve(); };
          const onEndErr = err => { writer.off('close', onClose); reject(err); };
          writer.once('close', onClose);
          writer.once('error', onEndErr);
          writer.end();
        });
      } catch (error) {
        await reader.cancel().catch(() => {});
        await closeWriter();
        throw writerError || error;
      } finally {
        reader.releaseLock();
      }

      if (opId !== activeOpId) {
        throw Object.assign(new Error('用户取消更新'), { name: 'AbortError' });
      }

      emitState({
        phase: 'verifying',
        receivedBytes,
        totalBytes: totalBytes || receivedBytes,
        percent: 100,
      });

      const actualSha = hash.digest('hex');
      if (!crypto.timingSafeEqual(Buffer.from(actualSha, 'hex'), Buffer.from(expectedSha, 'hex'))) {
        throw new Error('更新安装包 SHA-256 校验失败，文件可能已损坏。');
      }

      await fsp.rename(partPath, finalPath);
      return { updatesDir, assetPath: finalPath };
    } finally {
      if (stallTimer) clearTimeout(stallTimer);
      if (activeAbort === controller) activeAbort = null;
    }
  }

  async function startUpdate() {
    if (['checking', 'downloading', 'verifying', 'extracting', 'installing'].includes(state.phase)) {
      return getState();
    }
    if (!activeInfo || !activeInfo.canAutoUpdate) {
      return emitState({ phase: 'error', error: '当前版本不支持应用内自动更新。' });
    }
    const targetInfo = activeInfo;
    const opId = ++activeOpId;
    cancelRequested = false;
    emitState({
      phase: 'downloading',
      receivedBytes: 0,
      totalBytes: targetInfo.assetSize || 0,
      percent: 0,
      error: '',
    });

    const task = (async () => {
      try {
        const { updatesDir, assetPath } = await downloadVerifiedAsset(targetInfo, opId);
        if (opId !== activeOpId) {
          throw Object.assign(new Error('用户取消更新'), { name: 'AbortError' });
        }

        if (mode === 'installed') {
          emitState({ phase: 'installing', percent: 100, error: '' });
          const scriptPath = path.join(updatesDir, 'apply-update.ps1');
          await fsp.writeFile(scriptPath, buildInstalledUpdaterScript(), 'utf8');
          await spawnInstaller(scriptPath, {
            ONKYOU_UPDATER_PID: String(process.pid),
            ONKYOU_UPDATER_INSTALLER: assetPath,
            ONKYOU_UPDATER_TARGET_EXE: execPath,
            ONKYOU_UPDATER_UPDATES_DIR: updatesDir,
          });
          quitApp();
          return getState();
        }

        if (mode === 'portable') {
          const appDir = path.dirname(execPath);
          plainPath(appDir);
          emitState({ phase: 'extracting', percent: 100, error: '' });
          const extractDir = path.join(updatesDir, 'extracted');
          await fsp.mkdir(extractDir, { recursive: true });
          await extractZip(assetPath, extractDir);
          await fsp.rm(assetPath, { force: true }).catch(() => {});

          const newRoot = await locatePortableAppRoot(extractDir);
          await checkDirectoryNoSymlinks(newRoot);
          const newPkg = JSON.parse(await fsp.readFile(path.join(newRoot, 'resources', 'app', 'package.json'), 'utf8'));
          if (newPkg?.version !== targetInfo.latestVersion) {
            throw new Error('解压后的版本与目标版本不一致，已中止更新。');
          }

          emitState({ phase: 'installing', percent: 100, error: '' });
          await stopBackgroundSync();
          const scriptPath = path.join(updatesDir, 'apply-portable-update.ps1');
          await fsp.writeFile(scriptPath, buildPortableUpdaterScript(), 'utf8');
          await spawnInstaller(scriptPath, {
            ONKYOU_UPDATER_PID: String(process.pid),
            ONKYOU_UPDATER_APP_DIR: appDir,
            ONKYOU_UPDATER_NEW_DIR: newRoot,
            ONKYOU_UPDATER_UPDATES_DIR: updatesDir,
            ONKYOU_UPDATER_TARGET_EXE: path.join(appDir, 'OnKyou.exe'),
          });
          quitApp();
          return getState();
        }

        throw new Error('不支持的更新运行模式。');
      } catch (error) {
        if (opId !== activeOpId) {
          return getState();
        }
        await cleanupStaleUpdates(dataDir);
        if (cancelRequested || (error?.name === 'AbortError' && error?.message === '用户取消更新')) {
          return emitState({
            phase: activeInfo ? 'available' : 'idle',
            receivedBytes: 0,
            totalBytes: 0,
            percent: null,
            error: '',
          });
        }
        const message = error?.message || '更新失败，请稍后重试。';
        try { logError(`[updater] startUpdate failed: ${message}`); } catch { /* ignore */ }
        return emitState({
          phase: 'error',
          receivedBytes: 0,
          totalBytes: 0,
          percent: null,
          error: message,
        });
      } finally {
        if (activeTaskPromise === task) activeTaskPromise = null;
      }
    })();

    activeTaskPromise = task;
    return task;
  }

  async function cancelUpdate() {
    if (['extracting', 'installing'].includes(state.phase)) {
      return getState();
    }
    activeOpId++;
    cancelRequested = true;
    const runningTask = activeTaskPromise;
    if (activeAbort) {
      activeAbort.abort(Object.assign(new Error('用户取消更新'), { name: 'AbortError' }));
      activeAbort = null;
    }
    if (runningTask) {
      await runningTask.catch(() => {});
    }
    await cleanupStaleUpdates(dataDir);
    return emitState({
      phase: activeInfo ? 'available' : 'idle',
      receivedBytes: 0,
      totalBytes: 0,
      percent: null,
      error: '',
    });
  }

  return {
    getState,
    checkForUpdates,
    startUpdate,
    cancelUpdate,
    dispose() {
      if (activeAbort && !['extracting', 'installing'].includes(state.phase)) {
        activeAbort.abort(Object.assign(new Error('应用退出'), { name: 'AbortError' }));
        activeAbort = null;
      }
    },
  };
}

module.exports = {
  GITHUB_OWNER,
  GITHUB_REPO,
  RELEASES_API_URL,
  parseSemver,
  compareSemver,
  trustedUpdateUrl,
  trustedReleasePageUrl,
  parseSha256Sums,
  summarizeReleaseNotes,
  selectBestRelease,
  cleanupStaleUpdates,
  createUpdater,
};
