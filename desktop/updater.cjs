'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { plainPath } = require('./storage.cjs');

const GITHUB_OWNER = 'met-tk';
const GITHUB_REPO = 'OnKyou';
const RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=30`;
const RELEASES_PAGE_PREFIX = `/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
const RELEASES_MANIFEST_URL = `https://github.com${RELEASES_PAGE_PREFIX}/latest/download/OnKyou-updates.json`;
const BUILT_IN_MIRRORS = Object.freeze([
  'https://hk.gh-proxy.org',
  'https://ghproxy.icu',
  'https://fastfile.asfd.cn',
  'https://gh.monlor.com',
  'https://github.ihnic.com',
  'https://github.880824.xyz',
  'https://gh-proxy.gdpicp.top',
  'https://git.yylx.win',
]);
const MIRRORHUB_LIST_URLS = Object.freeze([
  'https://cdn.jsdelivr.net/gh/mihsian77/MirrorHub@main/active-nodes.json',
  'https://fastly.jsdelivr.net/gh/mihsian77/MirrorHub@main/active-nodes.json',
  'https://gcore.jsdelivr.net/gh/mihsian77/MirrorHub@main/active-nodes.json',
]);
const TRUSTED_JSDELIVR_HOSTS = new Set(['cdn.jsdelivr.net', 'fastly.jsdelivr.net', 'gcore.jsdelivr.net']);
const TRUSTED_JSDELIVR_PATH = '/gh/mihsian77/MirrorHub@main/active-nodes.json';
const SECOND_LEVEL_SUFFIXES = new Set(['com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'co.uk', 'eu.org', 'nyc.mn', 'dpdns.org', 'xx.kg']);
const RESERVED_HOST_SUFFIXES = ['.local', '.internal', '.localhost', '.lan', '.home', '.arpa'];
const PUBLIC_DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const MAX_RELEASES_JSON_BYTES = 2 * 1024 * 1024;
const MAX_CHECKSUMS_BYTES = 256 * 1024;
const MAX_MIRROR_LIST_BYTES = 64 * 1024;
const MAX_UPDATE_ASSET_BYTES = 512 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const META_TIMEOUT_MS = 20000;
const MIRROR_META_TIMEOUT_MS = 8000;
const MIRROR_LIST_TIMEOUT_MS = 6000;
const MIRROR_CONSENSUS_COUNT = 2;
const MIRROR_CONCURRENCY = 4;
const MAX_DYNAMIC_MIRRORS = 12;
const MAX_DOWNLOAD_MIRRORS = 6;
const STREAM_STALL_TIMEOUT_MS = 45000;
const PROGRESS_THROTTLE_MS = 120;
const AUTO_CHECK_DELAY_MS = 2500;
const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;

// 只有连接中断、超时或限流才切换来源，格式、大小和信任校验错误直接报告。
class GitHubUnavailableError extends Error {}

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

function mirrorApex(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return host;
  const tail2 = parts.slice(-2).join('.');
  if (SECOND_LEVEL_SUFFIXES.has(tail2) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return tail2;
}

function validateMirrorBase(value) {
  if (typeof value !== 'string') throw new Error('镜像地址无效。');
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('?') || trimmed.includes('#') || /^https:\/\/[^/?#]*@/i.test(trimmed)) {
    throw new Error('镜像地址不能包含查询参数、片段或凭据。');
  }
  const url = new URL(trimmed);
  const host = url.hostname.toLowerCase();
  if (
    url.protocol !== 'https:'
    || url.username
    || url.password
    || (url.port && url.port !== '443')
    || (url.pathname !== '/' && url.pathname !== '')
    || url.search
    || url.hash
    || !PUBLIC_DOMAIN_RE.test(host)
    || host === 'localhost'
    || RESERVED_HOST_SUFFIXES.some(suffix => host.endsWith(suffix))
    || host === 'github.com'
    || host.endsWith('.github.com')
    || host === 'githubusercontent.com'
    || host.endsWith('.githubusercontent.com')
    || host === 'jsdelivr.net'
    || host.endsWith('.jsdelivr.net')
  ) {
    throw new Error('镜像地址不符合安全要求。');
  }
  return `https://${host}`;
}

function trustedJsDelivrUrl(value) {
  const raw = String(value);
  if (/^https:\/\/[^/?#]*@/i.test(raw)) throw new Error('动态节点列表地址不受信任。');
  const url = new URL(raw);
  const host = url.hostname.toLowerCase();
  if (
    url.protocol !== 'https:'
    || url.username
    || url.password
    || (url.port && url.port !== '443')
    || !TRUSTED_JSDELIVR_HOSTS.has(host)
    || url.pathname !== TRUSTED_JSDELIVR_PATH
    || url.search
    || url.hash
  ) {
    throw new Error('动态节点列表地址不受信任。');
  }
  return url.href;
}

function trustedMirrorRequestUrl(value, mirrorBase) {
  const base = validateMirrorBase(mirrorBase);
  const expectedHost = new URL(base).hostname.toLowerCase();
  const raw = String(value);
  if (/^https:\/\/[^/?#]*@/i.test(raw)) throw new Error('镜像请求不允许包含凭据。');
  const url = new URL(raw);
  if (
    url.protocol !== 'https:'
    || url.username
    || url.password
    || (url.port && url.port !== '443')
    || url.hostname.toLowerCase() !== expectedHost
  ) {
    throw new Error('镜像请求不允许跨站重定向。');
  }
  return url.href;
}

function parseMirrorHubNodes(json, excludedApexes = new Set()) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.nodes)) return [];
  const candidates = [];
  for (const node of json.nodes) {
    if (!node || typeof node !== 'object') continue;
    if (node.category !== 'universal_proxy' || node.verified !== true) continue;
    if (!Array.isArray(node.capabilities) || !node.capabilities.includes('release')) continue;
    if (typeof node.domain !== 'string' || !node.domain.trim()) continue;
    let base;
    try {
      base = validateMirrorBase(`https://${node.domain.trim()}`);
    } catch {
      continue;
    }
    const latency = Number.isFinite(node.latency_ms) && node.latency_ms >= 0 ? node.latency_ms : Number.MAX_SAFE_INTEGER;
    candidates.push({ base, apex: mirrorApex(new URL(base).hostname), latency });
  }
  candidates.sort((a, b) => a.latency - b.latency);
  const seen = new Set(excludedApexes);
  const result = [];
  for (const item of candidates) {
    if (seen.has(item.apex)) continue;
    seen.add(item.apex);
    result.push(item.base);
    if (result.length >= MAX_DYNAMIC_MIRRORS) break;
  }
  return result;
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
      if (releaseUrl !== `https://github.com${RELEASES_PAGE_PREFIX}/tag/${tag}`) continue;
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
      // 仅信任当前仓库与标签下的原始链接。GitHub CDN 域名仅用于后续重定向。
      const url = `https://github.com${RELEASES_PAGE_PREFIX}/download/${tag}/${name}`;
      const asset = assets.find(item => item?.name === name && item.browser_download_url === url
        && (!item.state || item.state === 'uploaded'));
      if (!asset) return null;
      return {
        name,
        size: Number.isSafeInteger(asset.size) && asset.size > 0 ? asset.size : 0,
        url,
        sha256: /^sha256:([0-9a-f]{64})$/i.exec(asset.digest)?.[1].toLowerCase(),
      };
    };

    const primaryAsset = findTrustedAsset(expectedAssetName);
    const checksumAsset = findTrustedAsset(checksumName);

    if (mode === 'installed' || mode === 'portable') {
      if (!primaryAsset || (!primaryAsset.sha256 && !checksumAsset)) continue;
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
          sha256: primaryAsset.sha256,
          checksumUrl: checksumAsset?.url,
        },
      });
    } else {
      const fallbackAsset = primaryAsset || findTrustedAsset(`OnKyou-${latestVersion}-setup-win-x64.exe`);
      if (!fallbackAsset) continue;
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
          assetName: fallbackAsset.name,
          assetSize: fallbackAsset.size,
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
    if (activeUpdateWorker(resolvedDataDir)) return;
    // Never discard the only remaining copy of files from an interrupted rollback.
    const rollback = path.join(updatesDir, 'rollback');
    plainPath(rollback);
    if (fs.existsSync(rollback) && (await fsp.readdir(rollback)).length) return;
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

// A detached hidden console can exit before PowerShell reads -File. Use a short
// launcher as in sync-client, then wait for the independent worker's own signal.
const START_UPDATE_WORKER = [
  "$ErrorActionPreference = 'Stop'",
  "$argsLine = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"' + $env:ONKYOU_UPDATER_SCRIPT + '\"'",
  "$worker = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $argsLine -WorkingDirectory $env:ONKYOU_UPDATER_UPDATES_DIR -WindowStyle Hidden -PassThru",
  'for ($i = 0; $i -lt 200; $i++) {',
  '  if ($worker.HasExited) { exit 1 }',
  '  if ([IO.File]::Exists($env:ONKYOU_UPDATER_READY)) { exit 0 }',
  '  Start-Sleep -Milliseconds 50',
  '}',
  'exit 2',
].join('\n');

function activeUpdateWorker(dataDir) {
  const marker = path.join(dataDir, 'updates', 'running');
  const lock = path.join(dataDir, 'updates', 'worker.lock');
  try {
    plainPath(marker);
    plainPath(lock);
    const pid = Number(fs.readFileSync(marker, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
  } catch { return false; }
  // Windows may reuse a PID after a crash. Only a live worker holds this lock.
  try {
    fs.closeSync(fs.openSync(lock, 'r'));
    return false;
  } catch (error) { return error.code === 'EBUSY'; }
}

async function defaultSpawnPowerShell(scriptPath, extraEnv) {
  const cwd = path.dirname(scriptPath);
  const ready = path.join(cwd, 'ready-' + crypto.randomUUID());
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const failure = '更新助手未能启动，音境将保持打开。请重试或从发布页手动下载。';
  await new Promise((resolve, reject) => {
    const child = spawn(powershell, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(START_UPDATE_WORKER, 'utf16le').toString('base64'),
    ], {
      cwd, windowsHide: true, stdio: 'ignore',
      env: { ...process.env, ...extraEnv, ONKYOU_UPDATER_SCRIPT: scriptPath, ONKYOU_UPDATER_READY: ready },
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('等待更新助手超时，音境将保持打开。请稍后重试。'));
    }, 15000);
    child.once('error', error => {
      clearTimeout(timer);
      reject(new Error(failure, { cause: error }));
    });
    child.once('exit', code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(failure));
    });
  });
  // Even an exit code of zero can mean the script never ran. Only the worker
  // can supply its PID, and it will do nothing until its ready file is renamed.
  const pid = Number(await fsp.readFile(ready, 'utf8').catch(() => ''));
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(failure);
  return async () => {
    try { process.kill(pid, 0); } catch { throw new Error(failure); }
    await fsp.rename(ready, path.join(cwd, 'running'));
  };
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
  const builtInMirrors = (Array.isArray(options.builtInMirrors) ? options.builtInMirrors : BUILT_IN_MIRRORS)
    .map(item => { try { return validateMirrorBase(item); } catch { return null; } })
    .filter(Boolean);
  const mirrorListUrls = Array.isArray(options.mirrorListUrls) ? options.mirrorListUrls : MIRRORHUB_LIST_URLS;
  const mirrorMetaTimeoutMs = Number.isFinite(options.mirrorMetaTimeoutMs) ? options.mirrorMetaTimeoutMs : MIRROR_META_TIMEOUT_MS;

  let activeInfo = null;
  let activeAbort = null;
  let activeOpId = 0;
  let activeTaskPromise = null;
  let cancelRequested = false;
  let checkController = null;
  let autoEnabled = false;
  let windowVisible = false;
  let autoTimer = null;
  let nextCheckAt = 0;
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

  async function requestWithRedirects(url, { accept = '*/*', signal, validator = trustedUpdateUrl, markUnavailableOnTransportError = false } = {}) {
    let current = validator(url);
    const wrapTransport = markUnavailableOnTransportError || url === RELEASES_API_URL || url === RELEASES_MANIFEST_URL;
    for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
      let response;
      try {
        response = await fetcher(current, {
          redirect: 'manual',
          signal,
          headers: {
            Accept: accept,
            'User-Agent': `OnKyou/${currentVersion}`,
          },
        });
      } catch (error) {
        if (!wrapTransport || signal?.aborted) throw error;
        throw new GitHubUnavailableError(error.message, { cause: error });
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get('location');
        if (!location) throw new Error('更新重定向缺少目标地址。');
        current = validator(new URL(location, current).href);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 403 || response.status === 429) {
          throw new GitHubUnavailableError(`GitHub 接口请求受限 (HTTP ${response.status})`);
        }
        throw new Error(`GitHub 更新检查失败 (HTTP ${response.status})`);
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
        const { done, value } = await reader.read().catch(error => {
          throw new GitHubUnavailableError(error.message, { cause: error });
        });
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

  async function readReleaseList(url, signal) {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new GitHubUnavailableError('检查更新超时')), META_TIMEOUT_MS);
    const requestSignal = AbortSignal.any([signal, timeout.signal]);
    try {
      const response = await requestWithRedirects(url, {
        accept: url === RELEASES_API_URL ? 'application/vnd.github+json' : '*/*',
        signal: requestSignal,
      });
      const bytes = await readResponseBuffer(response, MAX_RELEASES_JSON_BYTES);
      requestSignal.throwIfAborted();
      let releases;
      try { releases = JSON.parse(bytes.toString('utf8')); } catch { /* 统一处理无效响应 */ }
      if (!Array.isArray(releases)) throw new Error('GitHub 返回的版本信息无效，请稍后重试。');
      return releases;
    } catch (error) {
      requestSignal.throwIfAborted();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async function probeMirrorManifest(mirrorBase, signal) {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new GitHubUnavailableError('镜像检查超时')), mirrorMetaTimeoutMs);
    const reqSignal = AbortSignal.any([signal, timeout.signal]);
    try {
      const response = await requestWithRedirects(`${mirrorBase}/${RELEASES_MANIFEST_URL}`, {
        accept: '*/*',
        signal: reqSignal,
        validator: target => trustedMirrorRequestUrl(target, mirrorBase),
        markUnavailableOnTransportError: true,
      });
      const bytes = await readResponseBuffer(response, MAX_RELEASES_JSON_BYTES);
      reqSignal.throwIfAborted();
      let releases;
      try { releases = JSON.parse(bytes.toString('utf8')); } catch { return null; }
      if (!Array.isArray(releases)) return null;
      const latestAny = selectBestRelease(releases, { currentVersion: '0.0.0', mode });
      if (!latestAny) return null;
      const best = selectBestRelease(releases, { currentVersion, mode });
      if (best && mode !== 'dev' && !SHA256_HEX_RE.test(best.sha256 || '')) return null;
      const key = best
        ? (mode === 'dev'
          ? `update:${best.tagName}|${best.latestVersion}|${best.assetName}|dev`
          : `update:${best.tagName}|${best.latestVersion}|${best.assetName}|${best.sha256.toLowerCase()}`)
        : `uptodate:${latestAny.tagName}|${latestAny.latestVersion}`;
      return {
        mirrorBase,
        apex: mirrorApex(new URL(mirrorBase).hostname),
        key,
        info: best,
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchDynamicMirrors(excludedApexes, signal) {
    for (const listUrl of mirrorListUrls) {
      if (signal.aborted) return [];
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(new GitHubUnavailableError('动态节点列表超时')), MIRROR_LIST_TIMEOUT_MS);
      const reqSignal = AbortSignal.any([signal, timeout.signal]);
      try {
        const response = await requestWithRedirects(listUrl, {
          accept: 'application/json',
          signal: reqSignal,
          validator: trustedJsDelivrUrl,
          markUnavailableOnTransportError: true,
        });
        const bytes = await readResponseBuffer(response, MAX_MIRROR_LIST_BYTES);
        reqSignal.throwIfAborted();
        const parsed = JSON.parse(bytes.toString('utf8'));
        const nodes = parseMirrorHubNodes(parsed, excludedApexes);
        if (nodes.length) return nodes;
      } catch {
        if (signal.aborted) return [];
      } finally {
        clearTimeout(timer);
      }
    }
    return [];
  }

  async function findUpdateViaMirrors(signal) {
    const builtInSet = new Set(builtInMirrors);
    const votes = new Map();
    const triedApexes = new Set();
    const failedMirrors = new Set();

    const recordVote = result => {
      let bucket = votes.get(result.key);
      if (!bucket) {
        bucket = { apexes: new Set(), mirrors: [], info: result.info, hasBuiltIn: false };
        votes.set(result.key, bucket);
      }
      if (builtInSet.has(result.mirrorBase)) bucket.hasBuiltIn = true;
      if (!bucket.apexes.has(result.apex)) {
        bucket.apexes.add(result.apex);
        bucket.mirrors.push(result.mirrorBase);
      }
      // 无签名 Windows 安装包与更新判断必须至少包含 1 票来自内置可信镜像，
      // 防止单一第三方动态节点列表仓库失陷时通过两个自控根域实施女巫攻击。
      return bucket.apexes.size >= MIRROR_CONSENSUS_COUNT && bucket.hasBuiltIn ? bucket : null;
    };

    const buildConsensusResult = bucket => {
      if (!bucket.info) return { matched: true, info: null };
      const mirrorBases = [...new Set([
        ...bucket.mirrors,
        ...builtInMirrors.filter(item => !failedMirrors.has(item)),
      ])].slice(0, MAX_DOWNLOAD_MIRRORS);
      return { matched: true, info: { ...bucket.info, mirrorBases } };
    };

    const probeBatches = async list => {
      for (let i = 0; i < list.length; i += MIRROR_CONCURRENCY) {
        if (signal.aborted) return null;
        const batch = list.slice(i, i + MIRROR_CONCURRENCY);
        for (const base of batch) triedApexes.add(mirrorApex(new URL(base).hostname));
        const batchController = new AbortController();
        const combinedSignal = AbortSignal.any([signal, batchController.signal]);
        let winner = null;
        const tasks = batch.map(base => probeMirrorManifest(base, combinedSignal).then(res => {
          if (!res) {
            if (!winner && !signal.aborted) failedMirrors.add(base);
            return;
          }
          if (winner) return;
          const reached = recordVote(res);
          if (reached) {
            winner = reached;
            batchController.abort();
          }
        }));
        await Promise.allSettled(tasks);
        if (winner) return buildConsensusResult(winner);
      }
      return null;
    };

    const builtInMatch = await probeBatches(builtInMirrors);
    if (builtInMatch) return builtInMatch;
    if (signal.aborted) return { matched: false, info: null };
    // 若没有任何内置镜像成功返回有效清单，不再仅凭第三方动态列表两票放行无签名安装包。
    if (![...votes.values()].some(bucket => bucket.hasBuiltIn)) {
      return { matched: false, info: null };
    }
    const dynamicMirrors = await fetchDynamicMirrors(triedApexes, signal);
    if (dynamicMirrors.length) {
      const dynamicMatch = await probeBatches(dynamicMirrors);
      if (dynamicMatch) return dynamicMatch;
    }
    return { matched: false, info: null };
  }

  async function findUpdate(signal) {
    try {
      const releases = await readReleaseList(RELEASES_API_URL, signal);
      return selectBestRelease(releases, { currentVersion, mode });
    } catch (apiError) {
      if (!(apiError instanceof GitHubUnavailableError) || signal.aborted) throw apiError;
      let officialManifestLoaded = false;
      try {
        const releases = await readReleaseList(RELEASES_MANIFEST_URL, signal);
        officialManifestLoaded = true;
        // 清单必须至少包含当前平台的一个可信版本，才能据此判定“已是最新”。
        const best = selectBestRelease(releases, { currentVersion, mode });
        if (best || selectBestRelease(releases, { currentVersion: '0.0.0', mode })) return best;
      } catch (manifestError) {
        signal.throwIfAborted();
        if (!(manifestError instanceof GitHubUnavailableError)) throw apiError;
      }
      if (officialManifestLoaded) throw apiError;
      const mirrorResult = await findUpdateViaMirrors(signal);
      signal.throwIfAborted();
      if (mirrorResult.matched) return mirrorResult.info;
      throw apiError;
    }
  }

  function scheduleAutoCheck() {
    clearTimeout(autoTimer);
    autoTimer = null;
    if (!autoEnabled || !windowVisible) return;
    // 用绝对时间记录下次检查，恢复窗口时只补查已到期的任务。
    const delay = Math.max(AUTO_CHECK_DELAY_MS, Math.min(AUTO_CHECK_INTERVAL_MS, nextCheckAt - Date.now()));
    autoTimer = setTimeout(() => void checkForUpdates({ silent: true }), delay);
  }

  function configureAutoCheck({ enabled = autoEnabled, visible = windowVisible, defer = false }) {
    autoEnabled = enabled;
    windowVisible = visible;
    if (!autoEnabled) nextCheckAt = 0;
    else if (defer) nextCheckAt = Date.now() + AUTO_CHECK_INTERVAL_MS;
    if ((!autoEnabled || !windowVisible) && checkController?.silent) {
      checkController.controller.abort();
      nextCheckAt = 0;
    }
    scheduleAutoCheck();
  }

  async function checkForUpdates({ silent = false } = {}) {
    nextCheckAt = Date.now() + AUTO_CHECK_INTERVAL_MS;
    scheduleAutoCheck();
    if (['checking', 'downloading', 'verifying', 'extracting', 'installing'].includes(state.phase)) {
      return getState();
    }
    const previous = getState();
    const controller = new AbortController();
    checkController = { controller, silent };
    emitState({ phase: 'checking', error: '', receivedBytes: 0, totalBytes: 0, percent: null });
    try {
      const best = await findUpdate(controller.signal);
      controller.signal.throwIfAborted();
      if (!best) {
        activeInfo = null;
        return emitState({ phase: 'up-to-date', update: null, error: '', receivedBytes: 0, totalBytes: 0, percent: null });
      }
      activeInfo = best;
      return emitState({ phase: 'available', update: publicReleaseInfo(best), error: '', receivedBytes: 0, totalBytes: 0, percent: null });
    } catch (error) {
      if (silent && controller.signal.reason?.name === 'AbortError') return emitState(previous);
      const message = /^(?:net::|fetch failed)/i.test(error?.message)
        ? '无法连接 GitHub，请检查网络后重试。'
        : error?.message || '检查更新失败。';
      try { logError(`[updater] checkForUpdates failed: ${message}`); } catch { /* ignore */ }
      if (silent) return emitState(previous);
      activeInfo = null;
      return emitState({ phase: 'error', update: null, error: message });
    } finally {
      checkController = null;
    }
  }

  async function downloadVerifiedAsset(info, opId) {
    const updatesDir = path.join(dataDir, 'updates');
    if (activeUpdateWorker(dataDir)) throw new Error('更新正在进行中，请等待音境重新打开。');
    await cleanupStaleUpdates(dataDir);
    if (fs.existsSync(path.join(updatesDir, 'rollback'))) {
      throw new Error('上次更新的备份尚未恢复，请保留 data/updates/rollback 目录并手动更新。');
    }
    plainPath(dataDir);
    await fsp.mkdir(updatesDir, { recursive: true });
    plainPath(updatesDir);
    if (opId !== activeOpId) throw new Error('用户取消更新');

    const attemptDownload = async ({ assetUrl, checksumUrl, validator, markUnavailable = false }) => {
      const controller = new AbortController();
      activeAbort = controller;
      let stallTimer = null;
      const armStall = () => {
        if (stallTimer) clearTimeout(stallTimer);
        stallTimer = setTimeout(() => {
          const timeoutErr = Object.assign(new Error('下载超时，请稍后重试。'), { code: 'STALL_TIMEOUT' });
          controller.abort(timeoutErr);
        }, stallTimeoutMs);
      };

      const partPath = path.join(updatesDir, `${info.assetName}.part`);
      const finalPath = path.join(updatesDir, info.assetName);
      try {
        await fsp.rm(partPath, { force: true }).catch(() => {});
        let expectedSha = info.sha256;
        if (!expectedSha) {
          if (!checksumUrl) throw new Error('缺少安装包 SHA-256 校验值。');
          armStall();
          const sumRes = await requestWithRedirects(checksumUrl, { signal: controller.signal, validator, markUnavailableOnTransportError: markUnavailable });
          const sumBytes = await readResponseBuffer(sumRes, MAX_CHECKSUMS_BYTES);
          expectedSha = parseSha256Sums(sumBytes.toString('utf8'), info.assetName);
          if (!expectedSha) throw new Error('校验清单中缺少对应安装包的 SHA-256 校验值。');
        }

        armStall();
        const assetRes = await requestWithRedirects(assetUrl, { signal: controller.signal, validator, markUnavailableOnTransportError: markUnavailable });
        const headerTotal = Number(assetRes.headers.get('content-length'));
        const totalBytes = Number.isFinite(headerTotal) && headerTotal > 0 ? headerTotal : (info.assetSize || 0);
        if (totalBytes > MAX_UPDATE_ASSET_BYTES) {
          await assetRes.body?.cancel();
          throw new Error('更新安装包大小超过限制。');
        }
        if (!assetRes.body) throw new Error('安装包响应内容为空。');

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
            let readResult;
            try {
              readResult = await reader.read();
            } catch (readErr) {
              if (!writerError && !cancelRequested && opId === activeOpId && readErr?.code !== 'STALL_TIMEOUT' && readErr?.name !== 'AbortError') {
                throw new GitHubUnavailableError(readErr?.message || '下载连接中断', { cause: readErr });
              }
              throw readErr;
            }
            const { done, value } = readResult;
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
      } catch (error) {
        await fsp.rm(partPath, { force: true }).catch(() => {});
        throw error;
      } finally {
        if (stallTimer) clearTimeout(stallTimer);
        if (activeAbort === controller) activeAbort = null;
      }
    };

    const tryMirrorDownloads = async bases => {
      let lastError = new Error('更新下载失败，请稍后重试。');
      for (const mirrorBase of bases.slice(0, MAX_DOWNLOAD_MIRRORS)) {
        if (opId !== activeOpId || cancelRequested) {
          throw Object.assign(new Error('用户取消更新'), { name: 'AbortError' });
        }
        try {
          return await attemptDownload({
            assetUrl: `${mirrorBase}/${info.assetUrl}`,
            checksumUrl: null,
            validator: target => trustedMirrorRequestUrl(target, mirrorBase),
            markUnavailable: true,
          });
        } catch (error) {
          if (opId !== activeOpId || cancelRequested || (error?.name === 'AbortError' && error?.message === '用户取消更新')) {
            throw error;
          }
          lastError = error;
          try { logError(`[updater] mirror download failed (${mirrorBase}): ${error?.message || error}`); } catch { /* ignore */ }
        }
      }
      throw lastError;
    };

    if (Array.isArray(info.mirrorBases) && info.mirrorBases.length > 0) {
      return tryMirrorDownloads(info.mirrorBases);
    }

    try {
      return await attemptDownload({
        assetUrl: info.assetUrl,
        checksumUrl: info.checksumUrl,
        validator: trustedUpdateUrl,
        markUnavailable: Boolean(info.sha256),
      });
    } catch (error) {
      const transportFailure = error instanceof GitHubUnavailableError || error?.code === 'STALL_TIMEOUT';
      if (transportFailure && info.sha256 && builtInMirrors.length > 0 && opId === activeOpId && !cancelRequested) {
        try {
          return await tryMirrorDownloads(builtInMirrors);
        } catch {
          throw error;
        }
      }
      throw error;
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

        const appDir = path.dirname(execPath);
        let newRoot = '';
        if (mode === 'portable') {
          plainPath(appDir);
          emitState({ phase: 'extracting', percent: 100, error: '' });
          const extractDir = path.join(updatesDir, 'extracted');
          await fsp.mkdir(extractDir, { recursive: true });
          await extractZip(assetPath, extractDir);
          await fsp.rm(assetPath, { force: true }).catch(() => {});

          newRoot = await locatePortableAppRoot(extractDir);
          await checkDirectoryNoSymlinks(newRoot);
          const newPkg = JSON.parse(await fsp.readFile(path.join(newRoot, 'resources', 'app', 'package.json'), 'utf8'));
          if (newPkg?.version !== targetInfo.latestVersion) {
            throw new Error('解压后的版本与目标版本不一致，已中止更新。');
          }
        } else if (mode !== 'installed') {
          throw new Error('不支持的更新运行模式。');
        }

        emitState({ phase: 'installing', percent: 100, error: '' });
        const scriptPath = path.join(updatesDir, mode === 'installed' ? 'apply-update.ps1' : 'apply-portable-update.ps1');
        const script = await fsp.readFile(path.join(__dirname, 'apply-update.ps1'), 'utf8');
        await fsp.writeFile(scriptPath, '\uFEFF' + script, 'utf8');
        const commitUpdate = await spawnInstaller(scriptPath, {
          ONKYOU_UPDATER_PID: String(process.pid),
          ONKYOU_UPDATER_VERSION: targetInfo.latestVersion,
          ONKYOU_UPDATER_INSTALLER: mode === 'installed' ? assetPath : '',
          ONKYOU_UPDATER_APP_DIR: appDir,
          ONKYOU_UPDATER_NEW_DIR: newRoot,
          ONKYOU_UPDATER_UPDATES_DIR: updatesDir,
          ONKYOU_UPDATER_TARGET_EXE: execPath,
        });
        if (typeof commitUpdate !== 'function') throw new Error('更新助手未就绪，音境将保持打开。');
        await stopBackgroundSync();
        await commitUpdate();
        quitApp();
        return getState();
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
    configureAutoCheck,
    checkForUpdates,
    startUpdate,
    cancelUpdate,
    dispose() {
      autoEnabled = false;
      clearTimeout(autoTimer);
      checkController?.controller.abort();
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
  BUILT_IN_MIRRORS,
  MIRRORHUB_LIST_URLS,
  mirrorApex,
  validateMirrorBase,
  trustedMirrorRequestUrl,
  trustedJsDelivrUrl,
  parseMirrorHubNodes,
  parseSemver,
  compareSemver,
  trustedUpdateUrl,
  trustedReleasePageUrl,
  parseSha256Sums,
  summarizeReleaseNotes,
  selectBestRelease,
  activeUpdateWorker,
  cleanupStaleUpdates,
  createUpdater,
};
