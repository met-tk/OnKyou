'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { SUBTITLE, isSubtitleExtension, decodeTextBuffer, parseSubtitle, matchSubtitles } = require('./subtitles.cjs');
const { DEFAULT_ORGANIZER, LOCALES, sanitizeOrganizerConfig, compileWorkName, applyFolderOperation, ensureDirectoryPlain, ensureExistingPrefixPlain } = require('./renamer.cjs');
const { applyFolderIcon, inspectFolderIconState } = require('./folder-icon.cjs');
const { DEFAULT_SHUTDOWN_DELAY_SEC, validShutdownDelaySec, sanitizeShutdownDelaySec } = require('./power.cjs');
const { DEFAULT_LIVE_ASR_SETTINGS, sanitizeLiveAsrSettings } = require('./live-asr-manifest.cjs');
const { plainPath } = require('./storage.cjs');

const WORKNO_RE = /^(?:RJ|BJ|VJ)\d{6,10}$/;
const FOLDER_ICON_SIG_VERSION = 'v1';
const FINGERPRINT_CACHE_VERSION = 1;
const MAX_VANISHED_FINGERPRINTS = 5000;
const FINGERPRINT_HEX_RE = /^[0-9a-f]{32}$/i;
const LEGACY_COVER_FILE_RE = /^([0-9a-f]{24})-((?:RJ|BJ|VJ)\d{6,10})-dlsite\.[a-z0-9]+$/i;
const AUDIO = new Set(['.mp3', '.wav', '.flac', '.m4a', '.ogg', '.opus', '.aac', '.wma']);
const VIDEO_MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska',
  '.webm': 'video/webm', '.mov': 'video/quicktime', '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t', '.mts': 'video/mp2t', '.m2ts': 'video/mp2t', '.m2t': 'video/mp2t',
};
const VIDEO = new Set(Object.keys(VIDEO_MIME));
const IMAGE = new Set(['.jpg', '.jpeg', '.jfif', '.png', '.webp', '.gif', '.bmp', '.avif']);
const TEXT = new Set(['.txt', '.lrc', '.cue', '.json', '.md', '.vtt', '.srt', '.ass', '.ssa']);
const IGNORED = new Set(['node_modules', '$recycle.bin', 'system volume information', '__macosx', 'cache', 'temp']);
const MIME = { ...VIDEO_MIME, '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.aac': 'audio/aac', '.wma': 'audio/x-ms-wma', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.jfif': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif' };
const THEMES = new Set(['dark-pink', 'dark-blue', 'dark-green', 'light-pink', 'light-blue', 'light-ivory']);
const DESKTOP_LYRICS_MODES = new Set(['scroll', 'compact']);
const DESKTOP_LYRICS_ALIGNS = new Set(['center', 'stagger']);
const DESKTOP_LYRICS_COMPACT_CONTEXTS = new Set(['next', 'prev']);
const DESKTOP_LYRICS_PALETTES = new Set(['theme', 'sakura', 'amber', 'cyan', 'emerald', 'pure']);
const DEFAULT_DESKTOP_LYRICS = {
  enabled: false,
  locked: false,
  mode: 'scroll',
  align: 'center',
  compactContext: 'next',
  fontSize: 28,
  palette: 'theme',
  offsetMs: 0,
  bounds: null,
};
const RENAME_RETRY_DELAYS_MS = [15, 30, 60, 100, 160, 240, 360];
const RENAME_LOCK_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

async function readJsonWithRetry(file, attempts = 4, delayMs = 45) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return { found: true, data: JSON.parse(await fsp.readFile(file, 'utf8')) };
    } catch (error) {
      if (error && error.code === 'ENOENT') return { found: false, data: null };
      if (attempt < attempts - 1) await new Promise(resolve => setTimeout(resolve, delayMs * (attempt + 1)));
      else throw error;
    }
  }
  return { found: false, data: null };
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
}

async function withFileLock(lockPath, fn, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  const nonce = crypto.randomBytes(12).toString('hex');
  const payload = JSON.stringify({ pid: process.pid, nonce, at: Date.now() });
  while (true) {
    let handle = null;
    try {
      handle = await fsp.open(lockPath, 'wx');
      await handle.writeFile(payload, 'utf8');
      await handle.close();
      handle = null;
      try {
        return await fn();
      } finally {
        try {
          const current = JSON.parse(await fsp.readFile(lockPath, 'utf8'));
          if (current?.nonce === nonce) await fsp.rm(lockPath, { force: true });
        } catch { /* lock already gone or replaced */ }
      }
    } catch (error) {
      if (handle) await handle.close().catch(() => {});
      if (!error || error.code !== 'EEXIST') throw error;
      try {
        const stat = await fsp.stat(lockPath);
        const age = Date.now() - stat.mtimeMs;
        let stale = age > 10_000;
        if (!stale && age > 500) {
          const raw = await fsp.readFile(lockPath, 'utf8').catch(() => '');
          try {
            const parsed = JSON.parse(raw);
            if (!isProcessAlive(parsed?.pid)) stale = true;
          } catch { /* unreadable lock, wait for timeout */ }
        }
        if (stale) {
          await fsp.rm(lockPath, { force: true }).catch(() => {});
          continue;
        }
      } catch { /* lock disappeared, retry immediately */ continue; }
      if (Date.now() >= deadline) {
        const err = new Error('音声库正忙，请稍后重试。');
        err.status = 503;
        throw err;
      }
      await new Promise(resolve => setTimeout(resolve, 20 + Math.floor(Math.random() * 25)));
    }
  }
}

async function atomicReplaceFile(temporary, destination, fsApi = fsp) {
  let lastError = null;
  for (let attempt = 0; attempt <= RENAME_RETRY_DELAYS_MS.length; attempt++) {
    try {
      await fsApi.rename(temporary, destination);
      return;
    } catch (error) {
      if (!error || !RENAME_LOCK_CODES.has(error.code)) throw error;
      lastError = error;
      if (attempt < RENAME_RETRY_DELAYS_MS.length) {
        await new Promise(resolve => setTimeout(resolve, RENAME_RETRY_DELAYS_MS[attempt]));
      }
    }
  }
  try {
    await fsApi.copyFile(temporary, destination);
  } catch {
    throw lastError;
  }
}

const DEFAULT_SETTINGS = { volume: 0.75, playbackRate: 1, repeat: 'off', shuffle: false, playback: null, theme: 'dark-pink', libraryZoom: 1, backgroundSync: false, lanHost: 'auto', remoteShutdownEnabled: false, remoteShutdownDelaySec: DEFAULT_SHUTDOWN_DELAY_SEC, autoCheckUpdates: true, ignoredUpdateVersion: '', ignoredDuplicateRjIds: [], recentSearches: [], organizer: structuredClone(DEFAULT_ORGANIZER), desktopLyrics: structuredClone(DEFAULT_DESKTOP_LYRICS), liveAsr: structuredClone(DEFAULT_LIVE_ASR_SETTINGS) };
const savedTheme = value => value === 'dark' ? 'dark-green' : value === 'light' ? 'light-ivory' : THEMES.has(value) ? value : DEFAULT_SETTINGS.theme;
const savedZoom = value => Number.isFinite(value) && value >= 0.6 && value <= 1.6 ? Math.round(value * 100) / 100 : DEFAULT_SETTINGS.libraryZoom;
const WORK_ID_HEX_RE = /^[0-9a-f]{24}$/i;
const MAX_IGNORED_WORKS = 10000;
const savedIgnoredWorks = value => {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const result = [];
  const cleanStrList = (arr, maxLen = 120, maxItems = 40) => Array.isArray(arr)
    ? [...new Set(arr.filter(v => typeof v === 'string').map(v => v.trim().slice(0, maxLen)).filter(Boolean))].slice(0, maxItems)
    : [];
  const cleanCoverFile = v => (typeof v === 'string' && v.trim() && path.basename(v.trim()) === v.trim() && IMAGE.has(path.extname(v.trim()).toLowerCase())) ? v.trim() : null;
  const cleanLocalCover = v => {
    if (typeof v !== 'string' || !v.trim() || v.length > 1024) return null;
    try {
      const rel = relativePath(v.trim());
      return IMAGE.has(path.extname(rel).toLowerCase()) ? rel : null;
    } catch { return null; }
  };
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rawId = typeof item.id === 'string' ? item.id.trim().toLowerCase() : '';
    const rawPath = typeof item.path === 'string' ? item.path.trim() : '';
    if (!WORK_ID_HEX_RE.test(rawId) || !rawPath || rawPath.length > 4096 || seen.has(rawId)) continue;
    seen.add(rawId);
    const rjId = typeof item.rjId === 'string' && WORKNO_RE.test(item.rjId.trim().toUpperCase())
      ? item.rjId.trim().toUpperCase()
      : null;
    const _localCover = cleanLocalCover(item._localCover);
    const _coverOverride = cleanCoverFile(item._coverOverride);
    const _remoteCover = cleanCoverFile(item._remoteCover);
    const _coverVersion = Number.isFinite(item._coverVersion) ? item._coverVersion : 0;
    result.push({
      id: rawId,
      rootId: typeof item.rootId === 'string' ? item.rootId.trim().slice(0, 64) : '',
      path: rawPath,
      title: typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 1000) : path.basename(rawPath),
      rjId,
      circle: typeof item.circle === 'string' ? item.circle.trim().slice(0, 300) : '',
      cvs: cleanStrList(item.cvs, 120, 40),
      tags: cleanStrList(item.tags, 80, 60),
      formats: cleanStrList(item.formats, 20, 16),
      audioCount: Number.isInteger(item.audioCount) && item.audioCount >= 0 ? item.audioCount : 0,
      videoCount: Number.isInteger(item.videoCount) && item.videoCount >= 0 ? item.videoCount : 0,
      releaseDate: typeof item.releaseDate === 'string' ? item.releaseDate.trim().slice(0, 32) : '',
      ageCategory: ['GEN', 'R15', 'R18'].includes(item.ageCategory) ? item.ageCategory : '',
      seriesName: typeof item.seriesName === 'string' ? item.seriesName.trim().slice(0, 300) : '',
      metadataStatus: ['local', 'synced', 'error'].includes(item.metadataStatus) ? item.metadataStatus : 'local',
      removedAt: typeof item.removedAt === 'string' && Number.isFinite(Date.parse(item.removedAt))
        ? new Date(item.removedAt).toISOString()
        : new Date(0).toISOString(),
      ...(_localCover ? { _localCover } : {}),
      ...(_coverOverride ? { _coverOverride } : {}),
      ...(_remoteCover ? { _remoteCover } : {}),
      ...(_coverVersion ? { _coverVersion } : {}),
    });
    if (result.length >= MAX_IGNORED_WORKS) break;
  }
  return result;
};
const buildIgnoredWorkSnapshot = (work, removedAt) => ({
  id: work.id.toLowerCase(),
  rootId: work.rootId || '',
  path: work.path,
  title: work.title || path.basename(work.path),
  rjId: typeof work.rjId === 'string' && WORKNO_RE.test(work.rjId.trim().toUpperCase()) ? work.rjId.trim().toUpperCase() : null,
  circle: typeof work.circle === 'string' ? work.circle : '',
  cvs: Array.isArray(work.cvs) ? work.cvs : [],
  tags: Array.isArray(work.tags) ? work.tags : [],
  formats: Array.isArray(work.formats) ? work.formats : [],
  audioCount: Number.isInteger(work.audioCount) ? work.audioCount : 0,
  videoCount: Number.isInteger(work.videoCount) ? work.videoCount : 0,
  releaseDate: typeof work.releaseDate === 'string' ? work.releaseDate : '',
  ageCategory: ['GEN', 'R15', 'R18'].includes(work.ageCategory) ? work.ageCategory : '',
  seriesName: typeof work.seriesName === 'string' ? work.seriesName : '',
  metadataStatus: ['local', 'synced', 'error'].includes(work.metadataStatus) ? work.metadataStatus : 'local',
  removedAt,
  ...(work._localCover ? { _localCover: work._localCover } : {}),
  ...(work._coverOverride ? { _coverOverride: work._coverOverride } : {}),
  ...(work._remoteCover ? { _remoteCover: work._remoteCover } : {}),
  ...(work._coverVersion ? { _coverVersion: work._coverVersion } : {}),
});
const normalizeWorkIdList = value => {
  const list = Array.isArray(value) ? value : [value];
  if (!list.length || list.length > MAX_IGNORED_WORKS) throw new Error('作品索引无效。');
  const seen = new Set();
  const ids = [];
  for (const raw of list) {
    if (typeof raw !== 'string' || !WORK_ID_HEX_RE.test(raw.trim())) throw new Error('作品索引无效。');
    const id = raw.trim().toLowerCase();
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
};
const savedIgnoredVersion = value => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value.trim()) ? value.trim() : '';
const savedIgnoredRjIds = value => Array.isArray(value)
  ? [...new Set(value.map(item => typeof item === 'string' ? item.trim().toUpperCase() : '').filter(item => WORKNO_RE.test(item)))].slice(0, 5000)
  : [];
const MAX_RECENT_SEARCHES = 50;
const MAX_SEARCH_TERM_LENGTH = 120;
const savedRecentSearches = value => {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const result = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, MAX_SEARCH_TERM_LENGTH);
    if (!trimmed) continue;
    const key = trimmed.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
    if (result.length >= MAX_RECENT_SEARCHES) break;
  }
  return result;
};
function sanitizeDesktopLyricsBounds(raw, fallback = null) {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fallback ? { ...fallback } : null;
  }
  const { x, y, width, height } = raw;
  if (![x, y, width, height].every(Number.isFinite)) {
    return fallback ? { ...fallback } : null;
  }
  return {
    x: Math.max(-32768, Math.min(32768, Math.round(x))),
    y: Math.max(-32768, Math.min(32768, Math.round(y))),
    width: Math.max(360, Math.min(3840, Math.round(width))),
    height: Math.max(96, Math.min(1600, Math.round(height))),
  };
}
function sanitizeDesktopLyrics(raw, fallback = DEFAULT_DESKTOP_LYRICS) {
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_DESKTOP_LYRICS;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return structuredClone(base);
  }
  const fontSize = Number.isFinite(raw.fontSize)
    ? Math.max(16, Math.min(56, Math.round(raw.fontSize)))
    : base.fontSize;
  const offsetMs = Number.isFinite(raw.offsetMs)
    ? Math.max(-30000, Math.min(30000, Math.round(raw.offsetMs)))
    : base.offsetMs;
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    locked: typeof raw.locked === 'boolean' ? raw.locked : base.locked,
    mode: DESKTOP_LYRICS_MODES.has(raw.mode) ? raw.mode : base.mode,
    align: DESKTOP_LYRICS_ALIGNS.has(raw.align) ? raw.align : base.align,
    compactContext: DESKTOP_LYRICS_COMPACT_CONTEXTS.has(raw.compactContext) ? raw.compactContext : (base.compactContext || 'next'),
    fontSize,
    palette: DESKTOP_LYRICS_PALETTES.has(raw.palette) ? raw.palette : base.palette,
    offsetMs,
    bounds: 'bounds' in raw ? sanitizeDesktopLyricsBounds(raw.bounds, base.bounds) : (base.bounds ? { ...base.bounds } : null),
  };
}
const isPrivateIPv4 = value => {
  if (typeof value !== 'string') return false;
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (!match || match.slice(1).some(part => part.length > 1 && part.startsWith('0'))) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some(octet => octet < 0 || octet > 255)) return false;
  const [a, b] = octets;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
};
const validLanHost = value => value === 'auto' || value === '127.0.0.1' || isPrivateIPv4(value);
const savedLanHost = value => validLanHost(value) ? value : DEFAULT_SETTINGS.lanHost;
const MAX_PLAYLISTS = 200;
const MAX_PLAYLIST_WORKS = 5000;
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
const canonical = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
const within = (base, target) => { const relative = path.relative(canonical(base), canonical(target)); return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)); };
const idFor = value => crypto.createHash('sha256').update(canonical(value)).digest('hex').slice(0, 24);
const slash = value => value.split(path.sep).join('/');
const normalizeWorkCode = value => {
  const upper = String(value || '').trim().toUpperCase();
  const match = /^(RJ|BJ|VJ)(\d{7})$/.exec(upper);
  return match ? `${match[1]}0${match[2]}` : upper;
};
const extractId = value => {
  const match = String(value || '').match(/(?:^|[^a-z0-9])((?:RJ|BJ|VJ)\d{6,10})(?=$|[^\d])/i);
  return match ? normalizeWorkCode(match[1]) : null;
};
function parseFolderName(value) {
  const rawMatch = String(value || '').match(/(?:^|[^a-z0-9])((?:RJ|BJ|VJ)\d{6,10})(?=$|[^\d])/i)?.[1] || null;
  const rjId = rawMatch ? normalizeWorkCode(rawMatch) : null;
  const voice = value.match(/[（(]\s*CV[.．:：\s]+([^()（）]+)[)）]\s*$/i);
  const cvs = voice ? voice[1].split(/[/／、,&＆]/).map(name => name.trim()).filter(Boolean) : [];
  let title = voice ? value.slice(0, voice.index).trim() : value;
  const numbered = title.match(/[\[【(（]\s*((?:RJ|BJ|VJ)\d{6,10})\s*[\]】)）]/i);
  let circle = '';
  if (numbered) {
    const prefix = title.slice(0, numbered.index).replace(/^\s*[([【（]\s*(?:全年[龄齢]|全年齢向け|R[-‐]?18\+?|18禁|成人向け)\s*[)\]】）]\s*/i, '').trim();
    const circleMatch = prefix.match(/^[\[【]([^\]】]+)[\]】]$/);
    if (!prefix || circleMatch) {
      circle = circleMatch?.[1].trim() || '';
      title = title.slice(numbered.index + numbered[0].length).trim();
    } else title = title.replace(numbered[0], '').trim();
  } else if (rawMatch) title = title.replace(new RegExp(rawMatch, 'i'), '').trim();
  title = title.replace(/^[\s_\-]+|[\s_\-]+$/g, '') || rjId || value;
  return { title, rjId, circle, cvs };
}

function playlistName(value) {
  if (typeof value !== 'string') throw new Error('请输入播放列表名称。');
  const normalized = value.normalize('NFC').trim();
  if (/[\x00-\x1f\x7f-\x9f]/.test(normalized)) throw new Error('播放列表名称需为 1 至 80 个字符，且不能包含控制字符。');
  const name = normalized.replace(/\s+/g, ' ');
  if (!name || name.length > 80) throw new Error('播放列表名称需为 1 至 80 个字符，且不能包含控制字符。');
  return name;
}

function savedPlaylists(value) {
  if (!Array.isArray(value)) return [];
  const ids = new Set();
  const names = new Set();
  return value.slice(0, MAX_PLAYLISTS).flatMap(item => {
    if (!item || typeof item !== 'object' || !/^[0-9a-f-]{36}$/i.test(item.id || '')) return [];
    let name;
    try { name = playlistName(item.name); } catch { return []; }
    const key = name.toLocaleLowerCase('zh-CN');
    if (ids.has(item.id) || names.has(key)) return [];
    ids.add(item.id);
    names.add(key);
    const workIds = [...new Set((Array.isArray(item.workIds) ? item.workIds : []).filter(id => typeof id === 'string' && /^[0-9a-f]{24}$/i.test(id)))].slice(0, MAX_PLAYLIST_WORKS);
    return [{ id: item.id, name, workIds, createdAt: typeof item.createdAt === 'string' && Number.isFinite(Date.parse(item.createdAt)) ? item.createdAt : new Date().toISOString(), updatedAt: typeof item.updatedAt === 'string' && Number.isFinite(Date.parse(item.updatedAt)) ? item.updatedAt : new Date().toISOString() }];
  });
}

function relativePath(value, allowEmpty = false) {
  if (typeof value !== 'string' || value.includes('\0') || value.includes('\\') || path.isAbsolute(value) || value.includes(':')) throw new Error('文件路径无效。');
  if (!value && allowEmpty) return '';
  if (!value || value.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('不能访问作品文件夹以外的文件。');
  return value;
}

async function safePath(base, relative = '') {
  relativePath(relative, true);
  const target = path.resolve(base, ...relative.split('/').filter(Boolean));
  if (!within(base, target)) throw new Error('不能访问作品文件夹以外的文件。');
  // 每次使用前检查全部路径段，防止扫描后把文件替换为符号链接或 junction。
  const absoluteBase = path.resolve(base);
  const parsed = path.parse(absoluteBase);
  let current = parsed.root;
  for (const part of path.relative(parsed.root, target).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = await fsp.lstat(current).catch(() => { throw new Error('文件已移动或无法访问，请重新扫描音声库。'); });
    if (stat.isSymbolicLink()) throw new Error('为保护本地文件，不读取符号链接或目录联接。');
  }
  if (!within(await fsp.realpath(base), await fsp.realpath(target))) throw new Error('文件位置发生变化，请重新扫描。');
  return target;
}

// .ts and .mts also name TypeScript sources. Require three packet sync bytes
// at the MPEG-TS, AVCHD or Reed-Solomon packet spacing before sharing them.
async function isTransportStream(file) {
  const handle = await fsp.open(file, 'r').catch(() => null);
  if (!handle) return false;
  try {
    const header = Buffer.alloc(409);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return [[0, 188], [4, 192], [0, 204]].some(([start, step]) =>
      bytesRead > start + 2 * step && header[start] === 0x47 &&
      header[start + step] === 0x47 && header[start + 2 * step] === 0x47);
  } catch {
    return false;
  } finally {
    await handle.close();
  }
}

async function walk(base, warnings = [], skipDirectories = []) {
  await safePath(base);
  const entries = [];
  const skipped = new Set(skipDirectories.map(canonical));
  const visit = async (directory, relative = '') => {
    let children;
    try { children = await fsp.readdir(directory, { withFileTypes: true }); }
    catch { warnings.push(`无法读取：${directory}`); return; }
    children.sort((a, b) => collator.compare(a.name, b.name));
    for (const child of children) {
      if (child.name.startsWith('.') || child.isSymbolicLink()) continue;
      const absolute = path.join(directory, child.name);
      const rel = relative ? `${relative}/${child.name}` : child.name;
      if (child.isDirectory()) {
        if (IGNORED.has(child.name.toLowerCase()) || child.name.includes('.__onkyou_moving_') || skipped.has(canonical(absolute))) continue;
        entries.push({ path: rel, name: child.name, parent: relative, type: 'folder', size: 0, extension: '', url: null });
        await visit(absolute, rel);
      } else if (child.isFile()) {
        if (child.name.toLowerCase() === 'desktop.ini' || /^@folder-icon-.*\.ico$/i.test(child.name)) continue;
        const stat = await fsp.lstat(absolute).catch(() => null);
        if (!stat || stat.isSymbolicLink()) continue;
        const extension = path.extname(child.name).toLowerCase();
        const video = VIDEO.has(extension) &&
          (extension !== '.ts' && extension !== '.mts' || (stat.size >= 377 && await isTransportStream(absolute)));
        entries.push({ path: rel, name: child.name, parent: relative, type: AUDIO.has(extension) ? 'audio' : video ? 'video' : IMAGE.has(extension) ? 'image' : TEXT.has(extension) ? 'text' : 'file', size: stat.size, extension, url: null });
      }
    }
  };
  await visit(base);
  return entries;
}

function mediaUrl(workId, relative) { return `onkyou-media://work/${workId}/${relative.split('/').map(encodeURIComponent).join('/')}`; }
function chooseCover(entries, rjId) {
  const images = entries.filter(entry => entry.type === 'image');
  const rank = entry => {
    const base = path.basename(entry.name, entry.extension).toLowerCase();
    const priority = /^(cover|folder|front|main|封面)([_\-\s]?\d*)$/.test(base) ? 0 : rjId && base.includes(rjId.toLowerCase()) && /main|cover|img/.test(base) ? 1 : /cover|folder|main|封面/.test(base) ? 2 : 3;
    return priority * 100 + entry.path.split('/').length;
  };
  images.sort((a, b) => rank(a) - rank(b) || collator.compare(a.path, b.path));
  return images[0]?.path || null;
}

function sanitizeDiagnosticText(value, maxLen = 200) {
  const cleaned = String(value ?? '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/(https?:\/\/)[^:\s/@]+:[^@\s]+@/gi, '$1***@')
    .replace(/[A-Za-z]:\\(?:[^\\\s"'<>|:*?]+\\)*[^\\\s"'<>|:*?]*/g, '<path>')
    .replace(/\/(?:Users|home|var|tmp|opt|etc)\/[^\s"'<>]*/g, '<path>')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLen - 1))}…`;
}

function computeWorkFingerprint(files) {
  if (!Array.isArray(files) || !files.length) return null;
  const media = files.filter(entry => entry && (entry.type === 'audio' || entry.type === 'video'));
  if (!media.length) return null;
  const pathItems = media
    .map(entry => `${String(entry.path || '').toLowerCase()}\0${Number(entry.size) || 0}`)
    .sort();
  const baseItems = media
    .map(entry => `${path.basename(String(entry.path || '')).toLowerCase()}\0${Number(entry.size) || 0}`)
    .sort();
  const totalBytes = media.reduce((sum, entry) => sum + (Number(entry.size) || 0), 0);
  return {
    contentSig: crypto.createHash('sha256').update(pathItems.join('\n')).digest('hex').slice(0, 32),
    basenameSig: crypto.createHash('sha256').update(baseItems.join('\n')).digest('hex').slice(0, 32),
    mediaCount: media.length,
    totalBytes,
  };
}

function emptyFingerprintCache() {
  return { version: FINGERPRINT_CACHE_VERSION, active: {}, vanished: {} };
}

function cleanFingerprintRecord(raw, id) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const normId = typeof id === 'string' && WORK_ID_HEX_RE.test(id.trim()) ? id.trim().toLowerCase() : '';
  if (!normId) return null;
  const rjRaw = typeof raw.rjId === 'string' ? normalizeWorkCode(raw.rjId) : '';
  const rjId = rjRaw && WORKNO_RE.test(rjRaw) ? rjRaw : null;
  const contentSig = typeof raw.contentSig === 'string' && FINGERPRINT_HEX_RE.test(raw.contentSig.trim())
    ? raw.contentSig.trim().toLowerCase()
    : '';
  const basenameSig = typeof raw.basenameSig === 'string' && FINGERPRINT_HEX_RE.test(raw.basenameSig.trim())
    ? raw.basenameSig.trim().toLowerCase()
    : '';
  if (!contentSig && !basenameSig && !rjId) return null;
  return {
    id: normId,
    rjId,
    contentSig,
    basenameSig,
    mediaCount: Number.isInteger(raw.mediaCount) && raw.mediaCount >= 0 ? raw.mediaCount : 0,
    totalBytes: Number.isFinite(raw.totalBytes) && raw.totalBytes >= 0 ? raw.totalBytes : 0,
  };
}

function buildRelocationSnapshot(work) {
  if (!work || typeof work !== 'object') return null;
  const cleanStrList = (arr, maxLen = 120, maxItems = 100) => Array.isArray(arr)
    ? [...new Set(arr.filter(v => typeof v === 'string').map(v => v.trim().slice(0, maxLen)).filter(Boolean))].slice(0, maxItems)
    : [];
  const cleanCoverFile = v => (typeof v === 'string' && v.trim() && path.basename(v.trim()) === v.trim() && IMAGE.has(path.extname(v.trim()).toLowerCase())) ? v.trim() : undefined;
  const rjRaw = typeof work.rjId === 'string' ? normalizeWorkCode(work.rjId) : '';
  const rjId = rjRaw && WORKNO_RE.test(rjRaw) ? rjRaw : null;
  const snapshot = {
    title: typeof work.title === 'string' ? work.title.trim().slice(0, 1000) : '',
    rjId,
    circle: typeof work.circle === 'string' ? work.circle.trim().slice(0, 300) : '',
    makerId: typeof work.makerId === 'string' ? work.makerId.trim().slice(0, 120) : '',
    seriesId: typeof work.seriesId === 'string' ? work.seriesId.trim().slice(0, 120) : '',
    seriesName: typeof work.seriesName === 'string' ? work.seriesName.trim().slice(0, 300) : '',
    releaseDate: typeof work.releaseDate === 'string' ? work.releaseDate.trim().slice(0, 32) : '',
    ageCategory: ['GEN', 'R15', 'R18'].includes(work.ageCategory) ? work.ageCategory : '',
    cvs: cleanStrList(work.cvs, 120, 100),
    tags: cleanStrList(work.tags, 80, 100),
    description: typeof work.description === 'string' ? work.description.slice(0, 30000) : '',
    addedAt: typeof work.addedAt === 'string' && Number.isFinite(Date.parse(work.addedAt)) ? work.addedAt : undefined,
    favorite: Boolean(work.favorite),
    lastPlayedAt: typeof work.lastPlayedAt === 'string' && Number.isFinite(Date.parse(work.lastPlayedAt)) ? work.lastPlayedAt : undefined,
    metadataStatus: ['local', 'synced', 'error'].includes(work.metadataStatus) ? work.metadataStatus : 'local',
    _coverOverride: cleanCoverFile(work._coverOverride),
    _remoteCover: cleanCoverFile(work._remoteCover),
    _remoteCoverUrl: typeof work._remoteCoverUrl === 'string' ? work._remoteCoverUrl.slice(0, 2000) : undefined,
    _coverVersion: Number.isFinite(work._coverVersion) ? work._coverVersion : undefined,
    _metadataNotFoundKey: typeof work._metadataNotFoundKey === 'string' ? work._metadataNotFoundKey.slice(0, 1000) : undefined,
    _titleOverride: work._titleOverride ? true : undefined,
    _rjOverride: work._rjOverride ? true : undefined,
  };
  return snapshot;
}

function sanitizeFingerprintCache(raw) {
  const out = emptyFingerprintCache();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  if (raw.active && typeof raw.active === 'object' && !Array.isArray(raw.active)) {
    for (const [id, item] of Object.entries(raw.active)) {
      const cleaned = cleanFingerprintRecord(item, id);
      if (!cleaned) continue;
      out.active[cleaned.id] = {
        ...cleaned,
        updatedAt: typeof item.updatedAt === 'string' && Number.isFinite(Date.parse(item.updatedAt))
          ? item.updatedAt
          : new Date(0).toISOString(),
      };
    }
  }
  if (raw.vanished && typeof raw.vanished === 'object' && !Array.isArray(raw.vanished)) {
    for (const [id, item] of Object.entries(raw.vanished)) {
      const cleaned = cleanFingerprintRecord(item, id);
      if (!cleaned) continue;
      const snapshot = buildRelocationSnapshot(item.snapshot);
      if (!snapshot) continue;
      out.vanished[cleaned.id] = {
        ...cleaned,
        vanishedAt: typeof item.vanishedAt === 'string' && Number.isFinite(Date.parse(item.vanishedAt))
          ? item.vanishedAt
          : new Date(0).toISOString(),
        snapshot,
      };
    }
  }
  return out;
}

class LibraryStore {
  constructor(dataDir, options = {}) {
    this.dataDir = path.resolve(dataDir);
    this.stateFile = path.join(this.dataDir, 'library.json');
    this.lockFile = path.join(this.dataDir, 'library.json.lock');
    this.metadataCacheFile = path.join(this.dataDir, 'metadata-cache.json');
    this.fingerprintCacheFile = path.join(this.dataDir, 'work-fingerprint-cache.json');
    this.metadataLogFile = path.join(this.dataDir, 'logs', 'metadata-sync.log');
    this.fetch = options.fetch || globalThis.fetch;
    this.logError = typeof options.logError === 'function' ? options.logError : null;
    this.createThumbnail = options.createThumbnail;
    this.createSquareIconPng = options.createSquareIconPng;
    this.setWinAttributes = options.setWinAttributes;
    this.trashItem = typeof options.trashItem === 'function' ? options.trashItem : null;
    this.onStateWritten = typeof options.onStateWritten === 'function' ? options.onStateWritten : null;
    this.onExternalPlaylists = typeof options.onExternalPlaylists === 'function' ? options.onExternalPlaylists : null;
    this.readOnly = Boolean(options.readOnly);
    this.thumbnailJobs = new Map();
    this.thumbnailQueue = Promise.resolve();
    this.metadataCache = null;
    this.fingerprintCache = null;
    this._pendingFingerprintCache = null;
    this._pendingPlaylistRemap = null;
    this.cacheWriteQueue = Promise.resolve();
    this.fpCacheWriteQueue = Promise.resolve();
    this.logWriteQueue = Promise.resolve();
    this.state = { version: 1, roots: [], works: [], playlists: [], ignoredWorks: [], settings: structuredClone(DEFAULT_SETTINGS), warnings: [] };
    this.entries = new Map();
    this.hasScanned = false;
    this.stateVersion = 0;
    this.libraryVersion = 0;
    this.lastSyncedPlaylistsJson = '[]';
    this.writeQueue = Promise.resolve();
    this.scanQueue = Promise.resolve();
  }

  _applySavedState(saved) {
    if (!saved || !Array.isArray(saved.roots) || !Array.isArray(saved.works)) throw new Error('invalid data');
    let organizer = structuredClone(DEFAULT_ORGANIZER);
    try {
      organizer = sanitizeOrganizerConfig(saved.settings?.organizer, DEFAULT_ORGANIZER);
    } catch { /* 保留默认整理规则 */ }
    this.state = {
      ...this.state,
      ...saved,
      scanId: typeof saved.scanId === 'string' ? saved.scanId : '',
      playlists: savedPlaylists(saved.playlists),
      ignoredWorks: savedIgnoredWorks(saved.ignoredWorks),
      settings: {
        ...DEFAULT_SETTINGS,
        ...saved.settings,
        theme: savedTheme(saved.settings?.theme),
        libraryZoom: savedZoom(saved.settings?.libraryZoom),
        backgroundSync: Boolean(saved.settings?.backgroundSync),
        lanHost: savedLanHost(saved.settings?.lanHost),
        remoteShutdownEnabled: Boolean(saved.settings?.remoteShutdownEnabled),
        remoteShutdownDelaySec: sanitizeShutdownDelaySec(saved.settings?.remoteShutdownDelaySec),
        autoCheckUpdates: saved.settings?.autoCheckUpdates !== false,
        ignoredUpdateVersion: savedIgnoredVersion(saved.settings?.ignoredUpdateVersion),
        ignoredDuplicateRjIds: savedIgnoredRjIds(saved.settings?.ignoredDuplicateRjIds),
        recentSearches: savedRecentSearches(saved.settings?.recentSearches),
        organizer,
        desktopLyrics: sanitizeDesktopLyrics(saved.settings?.desktopLyrics, DEFAULT_DESKTOP_LYRICS),
        liveAsr: sanitizeLiveAsrSettings(saved.settings?.liveAsr, DEFAULT_LIVE_ASR_SETTINGS),
      },
      warnings: [],
    };
    this.lastSyncedPlaylistsJson = JSON.stringify(this.state.playlists);
    this.libraryVersion += 1;
  }

  async init() {
    if (!this.readOnly) await fsp.mkdir(this.dataDir, { recursive: true });
    try {
      const saved = JSON.parse(await fsp.readFile(this.stateFile, 'utf8'));
      this._applySavedState(saved);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        if (!this.readOnly) {
          const backup = `${this.stateFile}.damaged-${Date.now()}.json`;
          await fsp.copyFile(this.stateFile, backup).catch(() => {});
          this.state.warnings.push('音声库配置无法读取，已保留原文件副本。请重新添加文件夹。');
        }
      }
    }
    return this.rescan();
  }

  async persist() {
    if (this.readOnly) throw new Error('只读音声库不允许写入。');
    const write = async () => {
      await fsp.mkdir(this.dataDir, { recursive: true });
      let mergedExternalPlaylists = false;
      const pendingRemap = this._pendingPlaylistRemap && this._pendingPlaylistRemap.size > 0
        ? new Map(this._pendingPlaylistRemap)
        : null;
      const pendingFpCache = this._pendingFingerprintCache;
      try {
        await withFileLock(this.lockFile, async () => {
          const currentPlaylistsJson = JSON.stringify(this.state.playlists);
          const shouldCheckDiskPlaylists = currentPlaylistsJson === this.lastSyncedPlaylistsJson || Boolean(pendingRemap);
          if (shouldCheckDiskPlaylists) {
            try {
              const existing = await readJsonWithRetry(this.stateFile, 3, 35);
              if (existing.found && existing.data && Array.isArray(existing.data.playlists)) {
                const diskPlaylists = savedPlaylists(existing.data.playlists);
                const diskPlaylistsJson = JSON.stringify(diskPlaylists);
                if (diskPlaylistsJson !== this.lastSyncedPlaylistsJson) {
                  if (pendingRemap) {
                    const nowIso = new Date().toISOString();
                    this._applyRelocationMapToPlaylists(diskPlaylists, pendingRemap, nowIso);
                    this.state.playlists = diskPlaylists;
                  } else if (currentPlaylistsJson === this.lastSyncedPlaylistsJson) {
                    this.state.playlists = diskPlaylists;
                  }
                  mergedExternalPlaylists = true;
                }
              }
            } catch { /* ignore unreadable prior file during write */ }
          }
          const content = JSON.stringify(this.state, null, 2);
          const temporary = `${this.stateFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
          try {
            await fsp.writeFile(temporary, content, 'utf8');
            await atomicReplaceFile(temporary, this.stateFile);
          } finally {
            await fsp.rm(temporary, { force: true }).catch(() => {});
          }
          this.lastSyncedPlaylistsJson = JSON.stringify(this.state.playlists);
          this._pendingPlaylistRemap = null;
          this.stateVersion += 1;
          this.libraryVersion += 1;
          this.onStateWritten?.();
        });
      } catch (error) {
        if (pendingFpCache) {
          this._pendingFingerprintCache = null;
          this._pendingPlaylistRemap = null;
          this.fingerprintCache = null;
        }
        throw error;
      }
      if (pendingFpCache) {
        this._pendingFingerprintCache = null;
        this.fingerprintCache = pendingFpCache;
        await this._persistFingerprintCache().catch(() => {});
      }
      if (mergedExternalPlaylists) this.onExternalPlaylists?.();
    };
    this.writeQueue = this.writeQueue.catch(() => {}).then(write);
    return this.writeQueue;
  }

  publicWork(work) {
    const copy = Object.fromEntries(Object.entries(work).filter(([key]) => !key.startsWith('_')));
    copy.coverUrl = work._coverOverride || work._remoteCover ? `onkyou-media://cover/${work.id}?v=${work._coverVersion || 0}&thumb=1` : work._localCover ? `${mediaUrl(work.id, work._localCover)}?thumb=1` : null;
    const entries = this.entries.get(work.id);
    if (entries) {
      const seen = new Set();
      const trackNames = [];
      for (const entry of entries) {
        if (entry.type !== 'audio' || typeof entry.name !== 'string') continue;
        const name = entry.name.replace(/\.[a-z0-9]+$/i, '').trim();
        if (!name) continue;
        const key = name.toLocaleLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        trackNames.push(name);
      }
      copy.trackNames = trackNames;
    } else {
      copy.trackNames = [];
    }
    return copy;
  }

  publicIgnoredWork(item) {
    const copy = Object.fromEntries(Object.entries(item).filter(([key]) => !key.startsWith('_')));
    copy.coverUrl = item._coverOverride || item._remoteCover
      ? `onkyou-media://cover/${item.id}?v=${item._coverVersion || 0}&thumb=1`
      : item._localCover
        ? `${mediaUrl(item.id, item._localCover)}?thumb=1`
        : null;
    return copy;
  }

  getLibrary() { return structuredClone({ roots: this.state.roots, works: this.state.works.map(work => this.publicWork(work)), playlists: this.state.playlists, ignoredWorks: (this.state.ignoredWorks || []).map(item => this.publicIgnoredWork(item)), settings: this.state.settings, warnings: this.state.warnings }); }
  work(id) { const work = this.state.works.find(item => item.id === id); if (!work) throw new Error('作品不在音声库中，请重新扫描。'); return work; }

  playlist(id) {
    if (typeof id !== 'string') throw new Error('播放列表无效。');
    const playlist = this.state.playlists.find(item => item.id === id);
    if (!playlist) throw new Error('播放列表不存在。');
    return playlist;
  }

  async createPlaylist(value) {
    const name = playlistName(value);
    if (this.state.playlists.length >= MAX_PLAYLISTS) throw new Error(`最多创建 ${MAX_PLAYLISTS} 个播放列表。`);
    if (this.state.playlists.some(item => item.name.toLocaleLowerCase('zh-CN') === name.toLocaleLowerCase('zh-CN'))) throw new Error('已有同名播放列表。');
    const now = new Date().toISOString();
    this.state.playlists.push({ id: crypto.randomUUID(), name, workIds: [], createdAt: now, updatedAt: now });
    await this.persist();
    return this.getLibrary();
  }

  async renamePlaylist(id, value) {
    const playlist = this.playlist(id);
    const name = playlistName(value);
    if (this.state.playlists.some(item => item.id !== id && item.name.toLocaleLowerCase('zh-CN') === name.toLocaleLowerCase('zh-CN'))) throw new Error('已有同名播放列表。');
    if (playlist.name !== name) {
      playlist.name = name;
      playlist.updatedAt = new Date().toISOString();
      await this.persist();
    }
    return this.getLibrary();
  }

  async deletePlaylist(id) {
    this.playlist(id);
    this.state.playlists = this.state.playlists.filter(item => item.id !== id);
    await this.persist();
    return this.getLibrary();
  }

  async addWorkToPlaylist(id, workIdOrIds) {
    const playlist = this.playlist(id);
    const ids = Array.isArray(workIdOrIds) ? workIdOrIds : [workIdOrIds];
    const additions = [];
    const seen = new Set(playlist.workIds);
    for (const workId of ids) {
      this.work(workId);
      if (!seen.has(workId)) {
        seen.add(workId);
        additions.push(workId);
      }
    }
    if (additions.length) {
      if (playlist.workIds.length + additions.length > MAX_PLAYLIST_WORKS) {
        throw new Error(`单个播放列表最多收录 ${MAX_PLAYLIST_WORKS} 部作品。`);
      }
      playlist.workIds.push(...additions);
      playlist.updatedAt = new Date().toISOString();
      await this.persist();
    }
    return this.getLibrary();
  }

  async removeWorkFromPlaylist(id, workIdOrIds) {
    const playlist = this.playlist(id);
    const ids = Array.isArray(workIdOrIds) ? workIdOrIds : [workIdOrIds];
    const toRemove = new Set();
    for (const workId of ids) {
      if (typeof workId !== 'string' || !/^[0-9a-f]{24}$/i.test(workId)) throw new Error('作品索引无效。');
      toRemove.add(workId);
    }
    if (toRemove.size && playlist.workIds.some(item => toRemove.has(item))) {
      playlist.workIds = playlist.workIds.filter(item => !toRemove.has(item));
      playlist.updatedAt = new Date().toISOString();
      await this.persist();
    }
    return this.getLibrary();
  }

  async playlistMutate(operation) {
    if (!operation || typeof operation !== 'object') {
      const err = new Error('播放列表操作无效。'); err.status = 400; throw err;
    }
    const run = async () => {
      await fsp.mkdir(this.dataDir, { recursive: true });
      return withFileLock(this.lockFile, async () => {
        let loaded;
        try {
          loaded = await readJsonWithRetry(this.stateFile, 4, 45);
        } catch {
          const err = new Error('音声库数据暂不可读，请稍后重试。'); err.status = 500; throw err;
        }
        const diskState = loaded.found ? loaded.data : null;
        if (!diskState || !Array.isArray(diskState.roots) || !Array.isArray(diskState.works)) {
          const err = new Error('音声库数据无效。'); err.status = 500; throw err;
        }
        const playlists = savedPlaylists(diskState.playlists);
        const validWorkIds = new Set(diskState.works.map(item => typeof item?.id === 'string' ? item.id.toLowerCase() : '').filter(Boolean));
        const findPlaylist = id => {
          if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
            const err = new Error('播放列表无效。'); err.status = 400; throw err;
          }
          const found = playlists.find(item => item.id === id);
          if (!found) {
            const err = new Error('播放列表不存在。'); err.status = 404; throw err;
          }
          return found;
        };
        const now = new Date().toISOString();
        let changed = false;

        if (operation.type === 'create') {
          let name;
          try { name = playlistName(operation.name); }
          catch (e) { e.status = 400; throw e; }
          if (playlists.length >= MAX_PLAYLISTS) {
            const err = new Error(`最多创建 ${MAX_PLAYLISTS} 个播放列表。`); err.status = 400; throw err;
          }
          if (playlists.some(item => item.name.toLocaleLowerCase('zh-CN') === name.toLocaleLowerCase('zh-CN'))) {
            const err = new Error('已有同名播放列表。'); err.status = 409; throw err;
          }
          playlists.push({ id: crypto.randomUUID(), name, workIds: [], createdAt: now, updatedAt: now });
          changed = true;
        } else if (operation.type === 'rename') {
          const playlist = findPlaylist(operation.id);
          let name;
          try { name = playlistName(operation.name); }
          catch (e) { e.status = 400; throw e; }
          if (playlists.some(item => item.id !== playlist.id && item.name.toLocaleLowerCase('zh-CN') === name.toLocaleLowerCase('zh-CN'))) {
            const err = new Error('已有同名播放列表。'); err.status = 409; throw err;
          }
          if (playlist.name !== name) {
            playlist.name = name;
            playlist.updatedAt = now;
            changed = true;
          }
        } else if (operation.type === 'delete') {
          const playlist = findPlaylist(operation.id);
          const index = playlists.indexOf(playlist);
          playlists.splice(index, 1);
          changed = true;
        } else if (operation.type === 'addWorks') {
          const playlist = findPlaylist(operation.id);
          const ids = Array.isArray(operation.workIds) ? operation.workIds : [];
          if (!ids.length || ids.length > MAX_PLAYLIST_WORKS) {
            const err = new Error('作品索引无效。'); err.status = 400; throw err;
          }
          const seen = new Set(playlist.workIds.map(item => item.toLowerCase()));
          const additions = [];
          for (const rawWorkId of ids) {
            if (typeof rawWorkId !== 'string' || !/^[0-9a-f]{24}$/i.test(rawWorkId)) {
              const err = new Error('作品索引无效。'); err.status = 400; throw err;
            }
            const workId = rawWorkId.toLowerCase();
            if (!validWorkIds.has(workId)) {
              const err = new Error('作品不在音声库中，请刷新后重试。'); err.status = 404; throw err;
            }
            if (!seen.has(workId)) {
              seen.add(workId);
              additions.push(workId);
            }
          }
          if (additions.length) {
            if (playlist.workIds.length + additions.length > MAX_PLAYLIST_WORKS) {
              const err = new Error(`单个播放列表最多收录 ${MAX_PLAYLIST_WORKS} 部作品。`); err.status = 400; throw err;
            }
            playlist.workIds.push(...additions);
            playlist.updatedAt = now;
            changed = true;
          }
        } else if (operation.type === 'removeWork') {
          const playlist = findPlaylist(operation.id);
          if (typeof operation.workId !== 'string' || !/^[0-9a-f]{24}$/i.test(operation.workId)) {
            const err = new Error('作品索引无效。'); err.status = 400; throw err;
          }
          const workId = operation.workId.toLowerCase();
          if (playlist.workIds.some(item => item.toLowerCase() === workId)) {
            playlist.workIds = playlist.workIds.filter(item => item.toLowerCase() !== workId);
            playlist.updatedAt = now;
            changed = true;
          }
        } else {
          const err = new Error('不支持的播放列表操作。'); err.status = 400; throw err;
        }

        if (changed) {
          diskState.playlists = playlists;
          const content = JSON.stringify(diskState, null, 2);
          const temporary = `${this.stateFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
          try {
            await fsp.writeFile(temporary, content, 'utf8');
            await atomicReplaceFile(temporary, this.stateFile);
          } finally {
            await fsp.rm(temporary, { force: true }).catch(() => {});
          }
        }
        this.state.playlists = playlists;
        if (this.readOnly && diskState.settings && typeof diskState.settings === 'object') {
          this.state.settings = {
            ...this.state.settings,
            backgroundSync: Boolean(diskState.settings.backgroundSync),
            lanHost: savedLanHost(diskState.settings.lanHost),
            remoteShutdownEnabled: Boolean(diskState.settings.remoteShutdownEnabled),
            remoteShutdownDelaySec: sanitizeShutdownDelaySec(diskState.settings.remoteShutdownDelaySec),
          };
        }
        this.lastSyncedPlaylistsJson = JSON.stringify(playlists);
        this.stateVersion += 1;
        this.libraryVersion += 1;
        if (changed) this.onStateWritten?.();
        return this.getLibrary();
      });
    };
    this.writeQueue = this.writeQueue.catch(() => {}).then(run);
    return this.writeQueue;
  }

  async addRoot(folder) {
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('请选择有效的绝对文件夹路径。');
    folder = path.resolve(folder);
    await safePath(folder);
    if (!(await fsp.stat(folder)).isDirectory()) throw new Error('请选择文件夹。');
    const runAdd = async () => {
      if (this.state.roots.some(root => canonical(root.path) === canonical(folder))) return this.getLibrary();
      this.state.roots.push({ id: idFor(folder), path: folder, name: path.basename(folder) || folder, addedAt: new Date().toISOString() });
      await this._performRescan();
      if (!this.readOnly) {
        this.state.scanId = crypto.randomUUID();
        await this.persist();
      }
      return this.getLibrary();
    };
    this.scanQueue = this.scanQueue.catch(() => {}).then(runAdd);
    return this.scanQueue;
  }

  removeRoot(id) {
    // 只更新索引，绝不操作作品源文件。
    const runRemove = async () => {
      this.state.roots = this.state.roots.filter(root => root.id !== id);
      const remainingRootIds = new Set(this.state.roots.map(root => root.id));
      if (Array.isArray(this.state.ignoredWorks) && this.state.ignoredWorks.length) {
        this.state.ignoredWorks = this.state.ignoredWorks.filter(item => !item.rootId || item.rootId !== id || remainingRootIds.has(item.rootId));
      }
      await this._performRescan();
      if (!this.readOnly) {
        this.state.scanId = crypto.randomUUID();
        await this.persist();
      }
      return this.getLibrary();
    };
    this.scanQueue = this.scanQueue.catch(() => {}).then(runRemove);
    return this.scanQueue;
  }

  removeWorks(workIdOrIds) {
    // 仅从音声库索引移除并加入忽略名单，绝不删除磁盘源文件。
    const ids = normalizeWorkIdList(workIdOrIds);
    const runRemoveWorks = async () => {
      if (this.readOnly) throw new Error('只读音声库不允许写入。');
      const idSet = new Set(ids);
      const existingIgnored = new Map((this.state.ignoredWorks || []).map(item => [item.id, item]));
      const removedIds = new Set();
      const now = new Date().toISOString();
      const remainingWorks = [];
      for (const work of this.state.works) {
        if (idSet.has(work.id.toLowerCase())) {
          removedIds.add(work.id);
          existingIgnored.set(work.id.toLowerCase(), buildIgnoredWorkSnapshot(work, now));
          this.entries.delete(work.id);
        } else {
          remainingWorks.push(work);
        }
      }
      if (!removedIds.size) return this.getLibrary();
      this.state.works = remainingWorks;
      this.state.ignoredWorks = [...existingIgnored.values()].slice(-MAX_IGNORED_WORKS);
      if (this.state.settings.playback && removedIds.has(this.state.settings.playback.workId)) {
        this.state.settings.playback = null;
      }
      for (const playlist of this.state.playlists) {
        const nextIds = playlist.workIds.filter(workId => !removedIds.has(workId));
        if (nextIds.length !== playlist.workIds.length) {
          playlist.workIds = nextIds;
          playlist.updatedAt = now;
        }
      }
      this.state.scanId = crypto.randomUUID();
      await this.persist();
      await this._removeFromFingerprintCache(removedIds).catch(() => {});
      return this.getLibrary();
    };
    this.scanQueue = this.scanQueue.catch(() => {}).then(runRemoveWorks);
    return this.scanQueue;
  }

  restoreIgnoredWorks(workIdOrIds) {
    // 恢复已移出索引的作品记录，并重新扫描使其回到音声库。
    const ids = normalizeWorkIdList(workIdOrIds);
    const runRestore = async () => {
      if (this.readOnly) throw new Error('只读音声库不允许写入。');
      const idSet = new Set(ids);
      const before = this.state.ignoredWorks || [];
      const after = before.filter(item => !idSet.has(item.id.toLowerCase()));
      if (after.length === before.length) return this.getLibrary();
      this.state.ignoredWorks = after;
      await this._performRescan();
      this.state.scanId = crypto.randomUUID();
      await this.persist();
      return this.getLibrary();
    };
    this.scanQueue = this.scanQueue.catch(() => {}).then(runRestore);
    return this.scanQueue;
  }

  deleteWorks(workIdOrIds, options = {}) {
    // 删除作品及其磁盘源文件：仅接受显式 trash（回收站）或 permanent（永久删除）。
    const ids = normalizeWorkIdList(workIdOrIds);
    const mode = options && typeof options === 'object' ? options.mode : null;
    if (mode !== 'trash' && mode !== 'permanent') throw new Error('删除模式无效。');
    const validateTarget = async work => {
      const resolved = path.resolve(work.path);
      if (path.parse(resolved).root === resolved) {
        throw new Error(`「${work.title}」指向磁盘根目录，已禁止删除。`);
      }
      if (this.dataDir && within(resolved, this.dataDir)) {
        throw new Error(`「${work.title}」目录包含应用数据目录，已禁止删除。`);
      }
      if (this.state.roots.some(item => canonical(item.path) === canonical(resolved))) {
        throw new Error(`「${work.title}」直接位于音声库根目录，为保护目录结构已禁止删除。`);
      }
      if (this.state.roots.some(item => within(resolved, item.path))
        || this.state.works.some(item => item.id !== work.id && within(resolved, item.path))
        || (this.state.ignoredWorks || []).some(item => item.id.toLowerCase() !== work.id.toLowerCase() && within(resolved, item.path))) {
        throw new Error(`「${work.title}」目录包含其他根目录、作品或已隐藏作品，已取消删除。`);
      }
      const sourceRoot = this.state.roots.find(item => item.id === work.rootId);
      if (!sourceRoot || !within(sourceRoot.path, resolved) || canonical(sourceRoot.path) === canonical(resolved)) {
        throw new Error(`「${work.title}」不在已登记的音声库子目录中，已取消删除。`);
      }
      await ensureDirectoryPlain(resolved);
      const stat = await fsp.lstat(resolved);
      if (!stat.isDirectory()) throw new Error(`「${work.title}」不是普通文件夹，已取消删除。`);
      const realRoot = await fsp.realpath(sourceRoot.path);
      const realTarget = await fsp.realpath(resolved);
      if (!within(realRoot, realTarget) || canonical(realRoot) === canonical(realTarget)) {
        throw new Error(`「${work.title}」实际路径超出已登记目录范围，已取消删除。`);
      }
      return resolved;
    };
    const runDelete = async () => {
      if (this.readOnly) throw new Error('只读音声库不允许写入。');
      if (mode === 'trash' && !this.trashItem) throw new Error('当前环境不支持移入系统回收站。');
      const targets = [];
      for (const id of ids) {
        const work = this.state.works.find(item => item.id.toLowerCase() === id);
        if (!work) throw new Error('选中的作品不在音声库中，请刷新后重试。');
        await validateTarget(work);
        targets.push(work);
      }

      const deletedIds = new Set();
      const failures = [];
      const now = new Date().toISOString();
      for (const work of targets) {
        try {
          // trash 与 permanent 两个分支在执行前一刻均统一复检边界与真实路径，防范 TOCTOU 替换。
          const resolved = await validateTarget(work);
          if (mode === 'trash') {
            await this.trashItem(resolved);
          } else {
            await fsp.rm(resolved, { recursive: true, force: false });
          }
          deletedIds.add(work.id);
          this.entries.delete(work.id);
        } catch (error) {
          failures.push(`${work.title}：${error instanceof Error ? error.message : String(error)}`);
        }
      }

      if (deletedIds.size) {
        const deletedLower = new Set([...deletedIds].map(item => item.toLowerCase()));
        this.state.works = this.state.works.filter(item => !deletedIds.has(item.id));
        if (Array.isArray(this.state.ignoredWorks) && this.state.ignoredWorks.length) {
          this.state.ignoredWorks = this.state.ignoredWorks.filter(item => !deletedLower.has(item.id.toLowerCase()));
        }
        if (this.state.settings.playback && deletedIds.has(this.state.settings.playback.workId)) {
          this.state.settings.playback = null;
        }
        for (const playlist of this.state.playlists) {
          const nextIds = playlist.workIds.filter(workId => !deletedIds.has(workId));
          if (nextIds.length !== playlist.workIds.length) {
            playlist.workIds = nextIds;
            playlist.updatedAt = now;
          }
        }
        this.state.scanId = crypto.randomUUID();
        await this.persist();
        await this._removeFromFingerprintCache(deletedIds).catch(() => {});
      }
      return {
        mode,
        deletedIds: [...deletedIds],
        failures,
        library: this.getLibrary(),
      };
    };
    this.scanQueue = this.scanQueue.catch(() => {}).then(runDelete);
    return this.scanQueue;
  }

  async _performRescan() {
    const previous = new Map(this.state.works.map(work => [work.id, work]));
    const previousEntries = this.entries;
    const fpCache = this.readOnly ? null : sanitizeFingerprintCache(structuredClone(await this._loadFingerprintCache()));
    const ignoredItems = this.state.ignoredWorks || [];
    const ignoredIds = new Set(ignoredItems.map(item => item.id.toLowerCase()));
    const ignoredPaths = new Set(ignoredItems.map(item => canonical(item.path)));
    const works = [];
    const allEntries = new Map();
    const freshFingerprints = new Map();
    const failedRootIds = new Set();
    const seenMedia = new Set();
    const warnings = this.state.warnings.filter(message => message.includes('原文件副本'));
    for (const root of this.state.roots) {
      delete root.error;
      let entries;
      const previousRootPaths = this.state.roots.slice(0, this.state.roots.indexOf(root)).map(item => item.path).filter(previousPath => canonical(previousPath) !== canonical(root.path) && within(root.path, previousPath));
      try { entries = await walk(root.path, warnings, [this.dataDir, ...previousRootPaths]); }
      catch (error) {
        failedRootIds.add(root.id);
        root.error = error.message;
        warnings.push(`${root.name}：${error.message}`);
        // 离线磁盘保留收藏和播放记录，重新接入后可继续扫描。
        for (const work of previous.values()) if (work.rootId === root.id && !ignoredIds.has(work.id.toLowerCase()) && !ignoredPaths.has(canonical(work.path)) && !works.some(item => item.id === work.id)) works.push(work);
        continue;
      }
      const groups = new Map();
      const rootId = extractId(path.basename(root.path));
      const mediaEntries = entries.filter(entry => entry.type === 'audio' || entry.type === 'video');
      const formatFoldersOnly = mediaEntries.length > 0 && mediaEntries.every(entry => {
        const folder = entry.path.split('/')[0].toLowerCase();
        return AUDIO.has('.' + folder) || VIDEO.has('.' + folder) || /^(audio|tracks|video|音声|音源|视频|映像)$/.test(folder);
      });
      const directMedia = formatFoldersOnly || mediaEntries.some(entry => !entry.parent);
      for (const entry of mediaEntries) {
        const absoluteMedia = path.join(root.path, ...entry.path.split('/'));
        if (seenMedia.has(canonical(absoluteMedia))) continue;
        seenMedia.add(canonical(absoluteMedia));
        const parents = entry.parent ? entry.parent.split('/') : [];
        const numberedIndex = parents.findIndex(part => extractId(part));
        const group = rootId ? '' : numberedIndex >= 0 ? parents.slice(0, numberedIndex + 1).join('/') : directMedia ? '' : parents[0] || '';
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(entry);
      }
      for (const [relative, media] of groups) {
        const workPath = path.join(root.path, ...relative.split('/').filter(Boolean));
        const id = idFor(workPath);
        if (ignoredIds.has(id.toLowerCase()) || ignoredPaths.has(canonical(workPath))) {
          // 静默刷新已隐藏作品的封面与详情快照（兼顾升级前隐藏的老条目），仍不加入主音声库。
          const ignoredRecord = ignoredItems.find(item => item.id.toLowerCase() === id.toLowerCase() || canonical(item.path) === canonical(workPath));
          if (ignoredRecord) {
            const nestedGroups = [...groups.keys()].filter(other => other !== relative && (!relative || other.startsWith(`${relative}/`)));
            const files = entries.filter(entry => (!relative || entry.path.startsWith(`${relative}/`)) && !nestedGroups.some(other => entry.path === other || entry.path.startsWith(`${other}/`))).map(entry => {
              const entryPath = relative ? entry.path.slice(relative.length + 1) : entry.path;
              return { ...entry, path: entryPath };
            });
            const local = parseFolderName(path.basename(workPath));
            const rjId = ignoredRecord.rjId || local.rjId;
            if (!ignoredRecord.circle && local.circle) ignoredRecord.circle = local.circle;
            if ((!Array.isArray(ignoredRecord.cvs) || !ignoredRecord.cvs.length) && local.cvs.length) ignoredRecord.cvs = local.cvs;
            ignoredRecord.audioCount = media.filter(entry => entry.type === 'audio').length;
            ignoredRecord.videoCount = media.filter(entry => entry.type === 'video').length;
            ignoredRecord.formats = [...new Set(media.map(entry => entry.extension.slice(1).toUpperCase()))].sort();
            const detectedCover = chooseCover(files, rjId);
            if (detectedCover) ignoredRecord._localCover = detectedCover;
          }
          continue;
        }
        if (works.some(work => work.id === id)) continue;
        const old = previous.get(id);
        const local = parseFolderName(path.basename(workPath));
        const nestedGroups = [...groups.keys()].filter(other => other !== relative && (!relative || other.startsWith(`${relative}/`)));
        const files = entries.filter(entry => (!relative || entry.path.startsWith(`${relative}/`)) && !nestedGroups.some(other => entry.path === other || entry.path.startsWith(`${other}/`))).map(entry => {
          const entryPath = relative ? entry.path.slice(relative.length + 1) : entry.path;
          return { ...entry, path: entryPath, parent: entryPath.includes('/') ? entryPath.slice(0, entryPath.lastIndexOf('/')) : '', url: ['audio', 'video', 'image'].includes(entry.type) ? mediaUrl(id, entryPath) : null };
        });
        const stat = await fsp.stat(workPath);
        const now = new Date().toISOString();
        const rjId = old?._rjOverride ? old.rjId : extractId(path.basename(workPath));
        const work = { id, rootId: root.id, path: workPath, title: old?._titleOverride || old?.metadataStatus === 'synced' ? old.title : local.title, rjId, circle: old?.circle || local.circle, makerId: old?.makerId || '', seriesId: old?.seriesId || '', seriesName: old?.seriesName || '', releaseDate: old?.releaseDate || '', ageCategory: old?.ageCategory || '', cvs: old?.cvs?.length ? old.cvs : local.cvs, tags: old?.tags || [], description: old?.description || '', coverUrl: null, audioCount: media.filter(entry => entry.type === 'audio').length, videoCount: media.filter(entry => entry.type === 'video').length, formats: [...new Set(media.map(entry => entry.extension.slice(1).toUpperCase()))].sort(), addedAt: old?.addedAt || now, modifiedAt: stat.mtime.toISOString(), favorite: old?.favorite || false, metadataStatus: old?.metadataStatus || 'local', ...(old?.lastPlayedAt ? { lastPlayedAt: old.lastPlayedAt } : {}), _localCover: chooseCover(files, rjId), _coverOverride: old?._coverOverride, _remoteCover: old?._remoteCover, _remoteCoverUrl: old?._remoteCoverUrl, _coverVersion: old?._coverVersion, _folderIconSig: old?._folderIconSig, _metadataNotFoundKey: old?._metadataNotFoundKey, _titleOverride: old?._titleOverride, _rjOverride: old?._rjOverride };
        works.push(work);
        allEntries.set(id, files);
        const fp = computeWorkFingerprint(files);
        if (fp) freshFingerprints.set(id, fp);
      }
    }
    // 扫描大目录时仍可收藏/播放，发布新索引前保留这段时间内的用户更新。
    const liveWorks = new Map(this.state.works.map(work => [work.id, work]));
    const preservedFields = ['favorite', 'lastPlayedAt', 'metadataStatus', '_coverOverride', '_remoteCover', '_remoteCoverUrl', '_coverVersion', '_folderIconSig', '_metadataNotFoundKey', '_titleOverride', '_rjOverride'];
    for (const work of works) {
      const live = liveWorks.get(work.id);
      if (live) {
        for (const field of preservedFields) if (field in live) work[field] = live[field];
        if (live._titleOverride || live.metadataStatus === 'synced') work.title = live.title;
        if (live._rjOverride) work.rjId = live.rjId;
        if (live.metadataStatus === 'synced') for (const field of ['circle', 'makerId', 'seriesId', 'seriesName', 'releaseDate', 'ageCategory', 'cvs', 'tags', 'description']) if (field in live) work[field] = live[field];
      }
    }
    if (!this.readOnly) {
      await this._reconcileRelocatedWorks({
        previous,
        liveWorks,
        previousEntries,
        works,
        allEntries,
        freshFingerprints,
        failedRootIds,
        ignoredIds,
        fpCache,
      });
    }
    works.sort((a, b) => collator.compare(a.title, b.title));
    this.state.works = works;
    this.state.warnings = [...new Set(warnings)];
    this.entries = allEntries;
    this.hasScanned = true;
    this.libraryVersion += 1;
    if (this.state.settings.playback && !works.some(work => work.id === this.state.settings.playback.workId)) this.state.settings.playback = null;
  }

  rescan() {
    const scan = async () => {
      await this._performRescan();
      if (!this.readOnly) {
        this.state.scanId = crypto.randomUUID();
        await this.persist();
      }
      return this.getLibrary();
    };
    this.scanQueue = this.scanQueue.catch(() => {}).then(scan);
    return this.scanQueue;
  }

  reloadFromDisk({ returnLibrary = true } = {}) {
    const reload = async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const startVersion = this.stateVersion;
        const prevRoots = JSON.stringify(this.state.roots.map(root => [root.id, canonical(root.path)]));
        const prevScanId = this.state.scanId || '';
        const prevWorkIds = new Set(this.state.works.map(work => work.id));
        const prevWarnings = this.state.warnings;
        let loaded;
        try {
          loaded = await readJsonWithRetry(this.stateFile, 3, 80);
        } catch {
          return returnLibrary ? this.getLibrary() : null;
        }
        if (this.stateVersion !== startVersion) {
          continue;
        }
        if (!loaded.found) {
          this.state = { version: 1, roots: [], works: [], playlists: [], ignoredWorks: [], settings: structuredClone(DEFAULT_SETTINGS), warnings: [] };
          this.lastSyncedPlaylistsJson = '[]';
          this.entries = new Map();
          this.hasScanned = false;
          this.libraryVersion += 1;
          return returnLibrary ? this.getLibrary() : null;
        }
        this._applySavedState(loaded.data);
        const nextRoots = JSON.stringify(this.state.roots.map(root => [root.id, canonical(root.path)]));
        const nextScanId = this.state.scanId || '';
        const hasNewMissingWork = this.state.works.some(work => !this.entries.has(work.id) && !prevWorkIds.has(work.id));
        const needsRescan = !this.hasScanned || nextRoots !== prevRoots || nextScanId !== prevScanId || hasNewMissingWork;
        if (needsRescan) await this._performRescan();
        else this.state.warnings = prevWarnings;
        return returnLibrary ? this.getLibrary() : null;
      }
      return returnLibrary ? this.getLibrary() : null;
    };
    this.scanQueue = this.scanQueue.catch(() => {}).then(reload);
    return this.scanQueue;
  }

  async getEntries(id) {
    const work = this.work(id);
    await safePath(work.path);
    if (!this.entries.has(id)) throw new Error('作品文件夹目前离线，请连接磁盘并重新扫描。');
    return structuredClone(this.entries.get(id));
  }

  async registeredPath(id, relative, allowedTypes = null) {
    const work = this.work(id);
    relativePath(relative);
    const entry = this.entries.get(id)?.find(item => item.path === relative);
    if (!entry || (allowedTypes && !allowedTypes.includes(entry.type))) throw new Error('该文件未登记到音声库，或不支持此操作。');
    return safePath(work.path, relative);
  }

  async getText(id, relative) {
    const file = await this.registeredPath(id, relative, ['text']);
    const stat = await fsp.stat(file);
    if (stat.size > 1024 * 1024) throw new Error('文本超过 1 MB，请在文件夹中使用其他程序打开。');
    const buffer = await fsp.readFile(file);
    if (buffer.length > 1024 * 1024) throw new Error('文本超过 1 MB。');
    return decodeTextBuffer(buffer);
  }

  async getTrackSubtitles(id, trackPath) {
    await this.registeredPath(id, trackPath, ['audio', 'video']);
    const entries = await this.getEntries(id);
    return matchSubtitles(entries, trackPath);
  }

  async getSubtitle(id, relative) {
    await this.registeredPath(id, relative, ['text']);
    const extension = path.extname(relative).toLowerCase();
    if (!isSubtitleExtension(extension)) throw new Error('该文件不是受支持的字幕格式。');
    const text = await this.getText(id, relative);
    return { path: relative, name: path.basename(relative), ...parseSubtitle(text, extension) };
  }

  async updateWork(id, patch) {
    const work = { ...this.work(id) };
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('作品更新无效。');
    if ('favorite' in patch) { if (typeof patch.favorite !== 'boolean') throw new Error('收藏状态无效。'); work.favorite = patch.favorite; }
    if ('title' in patch) { if (typeof patch.title !== 'string' || !patch.title.trim() || patch.title.length > 1000) throw new Error('作品标题不能为空或过长。'); work.title = patch.title.trim(); work._titleOverride = true; }
    if ('rjId' in patch) {
      const value = patch.rjId === null ? null : typeof patch.rjId === 'string' ? patch.rjId.trim().toUpperCase() : '';
      if (value !== null && !/^(RJ|BJ|VJ)\d{6,10}$/.test(value)) throw new Error('请输入有效作品编号，例如 RJ123456。');
      if (work.rjId !== value) {
        work._remoteCover = null;
        work._remoteCoverUrl = null;
        work._folderIconSig = null;
        delete work._metadataNotFoundKey;
        work.metadataStatus = 'local';
        work.makerId = '';
        work.seriesId = '';
        work.seriesName = '';
        work.releaseDate = '';
        work.ageCategory = '';
      }
      work.rjId = value; work._rjOverride = true;
    }
    if ('lastPlayedAt' in patch) { if (typeof patch.lastPlayedAt !== 'string' || !Number.isFinite(Date.parse(patch.lastPlayedAt))) throw new Error('播放时间无效。'); work.lastPlayedAt = new Date(patch.lastPlayedAt).toISOString(); }
    Object.assign(this.work(id), work);
    await this.persist();
    return this.publicWork(work);
  }

  async saveSettings(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('设置无效。');
    const updated = { ...this.state.settings };
    for (const [key, min, max] of [['volume', 0, 1], ['playbackRate', 0.25, 4]]) if (key in patch) {
      if (!Number.isFinite(patch[key]) || patch[key] < min || patch[key] > max) throw new Error('播放参数超出范围。');
      updated[key] = patch[key];
    }
    if ('repeat' in patch) { if (!['off', 'all', 'one'].includes(patch.repeat)) throw new Error('循环模式无效。'); updated.repeat = patch.repeat; }
    if ('shuffle' in patch) { if (typeof patch.shuffle !== 'boolean') throw new Error('随机播放参数无效。'); updated.shuffle = patch.shuffle; }
    if ('theme' in patch) { if (!THEMES.has(patch.theme)) throw new Error('主题无效。'); updated.theme = patch.theme; }
    if ('libraryZoom' in patch) {
      if (!Number.isFinite(patch.libraryZoom) || patch.libraryZoom < 0.6 || patch.libraryZoom > 1.6) throw new Error('缩放比例超出范围。');
      updated.libraryZoom = Math.round(patch.libraryZoom * 100) / 100;
    }
    if ('backgroundSync' in patch) {
      if (typeof patch.backgroundSync !== 'boolean') throw new Error('常驻同步设置无效。');
      updated.backgroundSync = patch.backgroundSync;
    }
    if ('lanHost' in patch) {
      if (!validLanHost(patch.lanHost)) throw new Error('局域网监听地址无效。');
      updated.lanHost = patch.lanHost;
    }
    if ('remoteShutdownEnabled' in patch) {
      if (typeof patch.remoteShutdownEnabled !== 'boolean') throw new Error('远程关机权限设置无效。');
      updated.remoteShutdownEnabled = patch.remoteShutdownEnabled;
    }
    if ('remoteShutdownDelaySec' in patch) {
      if (!validShutdownDelaySec(patch.remoteShutdownDelaySec)) throw new Error('远程关机延迟时间超出允许范围（15~600 秒）。');
      updated.remoteShutdownDelaySec = patch.remoteShutdownDelaySec;
    }
    if ('autoCheckUpdates' in patch) {
      if (typeof patch.autoCheckUpdates !== 'boolean') throw new Error('自动检查更新设置无效。');
      updated.autoCheckUpdates = patch.autoCheckUpdates;
    }
    if ('ignoredUpdateVersion' in patch) {
      if (typeof patch.ignoredUpdateVersion !== 'string' || (patch.ignoredUpdateVersion !== '' && !/^\d+\.\d+\.\d+$/.test(patch.ignoredUpdateVersion))) {
        throw new Error('忽略更新版本号无效。');
      }
      updated.ignoredUpdateVersion = patch.ignoredUpdateVersion;
    }
    if ('ignoredDuplicateRjIds' in patch) {
      if (!Array.isArray(patch.ignoredDuplicateRjIds)) throw new Error('忽略重复作品列表无效。');
      updated.ignoredDuplicateRjIds = savedIgnoredRjIds(patch.ignoredDuplicateRjIds);
    }
    if ('recentSearches' in patch) {
      if (!Array.isArray(patch.recentSearches)) throw new Error('最近搜索记录无效。');
      updated.recentSearches = savedRecentSearches(patch.recentSearches);
    }
    if ('organizer' in patch) {
      updated.organizer = sanitizeOrganizerConfig(patch.organizer, updated.organizer);
    }
    if ('desktopLyrics' in patch) {
      if (!patch.desktopLyrics || typeof patch.desktopLyrics !== 'object' || Array.isArray(patch.desktopLyrics)) {
        throw new Error('桌面歌词设置无效。');
      }
      const currentDesktopLyrics = sanitizeDesktopLyrics(updated.desktopLyrics, DEFAULT_DESKTOP_LYRICS);
      updated.desktopLyrics = sanitizeDesktopLyrics(
        { ...currentDesktopLyrics, ...patch.desktopLyrics },
        currentDesktopLyrics,
      );
    }
    if ('liveAsr' in patch) {
      if (!patch.liveAsr || typeof patch.liveAsr !== 'object' || Array.isArray(patch.liveAsr)) {
        throw new Error('实时字幕设置无效。');
      }
      const currentLiveAsr = sanitizeLiveAsrSettings(updated.liveAsr, DEFAULT_LIVE_ASR_SETTINGS);
      if ('customStorageDir' in patch.liveAsr) {
        const rawDir = patch.liveAsr.customStorageDir;
        if (typeof rawDir !== 'string') throw new Error('实时字幕存储目录无效。');
        const trimmedDir = rawDir.trim();
        if (trimmedDir) {
          if (!path.isAbsolute(trimmedDir) || trimmedDir.length > 512 || /[\x00-\x1f\x7f]/.test(trimmedDir)) {
            throw new Error('实时字幕存储目录必须是有效的绝对路径。');
          }
          plainPath(path.resolve(trimmedDir));
        }
      }
      if ('translateApiKey' in patch.liveAsr) {
        const rawKey = patch.liveAsr.translateApiKey;
        if (typeof rawKey !== 'string' || rawKey.length > 512 || /[\x00-\x1f\x7f]/.test(rawKey)) {
          throw new Error('翻译 API 密钥格式无效或超出长度限制。');
        }
      }
      if ('translateApiBaseUrl' in patch.liveAsr) {
        const rawUrl = patch.liveAsr.translateApiBaseUrl;
        if (typeof rawUrl !== 'string' || rawUrl.length > 512 || /[\x00-\x1f\x7f]/.test(rawUrl)) {
          throw new Error('翻译 API 地址格式无效。');
        }
      }
      if ('translateApiModel' in patch.liveAsr) {
        const rawModel = patch.liveAsr.translateApiModel;
        if (typeof rawModel !== 'string' || rawModel.length > 200 || /[\x00-\x1f\x7f]/.test(rawModel)) {
          throw new Error('翻译 API 模型名称无效。');
        }
      }
      updated.liveAsr = sanitizeLiveAsrSettings(
        { ...currentLiveAsr, ...patch.liveAsr },
        currentLiveAsr,
      );
    }
    if ('playback' in patch) {
      const item = patch.playback;
      if (item === null) updated.playback = null;
      else {
        if (!item || !Number.isFinite(item.currentTime) || item.currentTime < 0 || item.currentTime > 100000000) throw new Error('播放进度无效。');
        await this.registeredPath(item.workId, item.trackPath, ['audio']);
        updated.playback = { workId: item.workId, trackPath: item.trackPath, currentTime: item.currentTime };
      }
    }
    this.state.settings = updated;
    await this.persist();
    return structuredClone(updated);
  }

  async pathToShow(id, relative = '') { return relative ? this.registeredPath(id, relative) : safePath(this.work(id).path); }

  async ignoredPathToShow(id) {
    if (typeof id !== 'string' || !WORK_ID_HEX_RE.test(id.trim())) throw new Error('作品索引无效。');
    const norm = id.trim().toLowerCase();
    const record = (this.state.ignoredWorks || []).find(item => item.id.toLowerCase() === norm);
    if (!record) throw new Error('未找到对应的已隐藏作品。');
    if (typeof record.path !== 'string' || !path.isAbsolute(record.path)) throw new Error('已隐藏作品路径无效。');
    const resolved = path.resolve(record.path);
    const owningRoot = this.state.roots.find(root => (record.rootId && root.id === record.rootId) || within(root.path, resolved));
    if (!owningRoot || !within(owningRoot.path, resolved)) throw new Error('已隐藏作品不在已登记的音声库目录中。');
    const realRoot = await fsp.realpath(owningRoot.path);
    const realTarget = await fsp.realpath(resolved);
    if (!within(realRoot, realTarget)) throw new Error('已隐藏作品实际路径超出已登记目录范围。');
    return safePath(resolved);
  }

  async setCover(id, source) {
    if (this.readOnly) throw new Error('只读音声库不允许写入。');
    const work = this.work(id);
    const extension = path.extname(source).toLowerCase();
    if (!IMAGE.has(extension)) throw new Error('请选择 JPG、PNG、WebP 等图片文件。');
    const stat = await fsp.lstat(source);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 12 * 1024 * 1024) throw new Error('封面必须是小于 12 MB 的普通图片文件。');
    await safePath(path.dirname(source), path.basename(source));
    const bytes = await fsp.readFile(source);
    const actualExtension = imageExtension(bytes);
    if (!actualExtension || bytes.length > 12 * 1024 * 1024) throw new Error('无法识别图片内容，或文件超过 12 MB。');
    await fsp.mkdir(path.join(this.dataDir, 'covers'), { recursive: true });
    work._coverOverride = `${id}-manual${actualExtension}`;
    await fsp.writeFile(path.join(this.dataDir, 'covers', work._coverOverride), bytes);
    work._coverVersion = Date.now();
    work._folderIconSig = null;
    await this.persist();
    return this.publicWork(work);
  }

  async resolveMedia(rawUrl) {
    const url = new URL(rawUrl);
    if (url.protocol !== 'onkyou-media:' || url.username || url.password || url.port) throw new Error('无效媒体地址。');
    const segments = url.pathname.slice(1).split('/').map(segment => {
      const decoded = decodeURIComponent(segment);
      if (!decoded || decoded === '.' || decoded === '..' || /[\\/\0:]/.test(decoded)) throw new Error('无效媒体路径。');
      return decoded;
    });
    const id = segments.shift();
    if (url.hostname === 'work') {
      const relative = segments.join('/');
      const activeWork = this.state.works.find(item => item.id === id);
      if (activeWork) return this.registeredPath(id, relative, ['audio', 'video', 'image']);
      // 已隐藏作品仅允许只读访问其封面图片，不开放音频/视频或其他文件。
      const ignored = (this.state.ignoredWorks || []).find(item => item.id.toLowerCase() === String(id || '').toLowerCase());
      if (ignored && ignored._localCover && relative === ignored._localCover && IMAGE.has(path.extname(relative).toLowerCase())) {
        const resolved = path.resolve(ignored.path);
        const owningRoot = this.state.roots.find(root => (ignored.rootId && root.id === ignored.rootId) || within(root.path, resolved));
        if (!owningRoot || !within(owningRoot.path, resolved)) throw new Error('封面不在已登记目录中。');
        const realRoot = await fsp.realpath(owningRoot.path);
        const realWork = await fsp.realpath(resolved);
        if (!within(realRoot, realWork)) throw new Error('封面目录越界。');
        return safePath(resolved, relative);
      }
      throw new Error('作品不在音声库中，请重新扫描。');
    }
    if (url.hostname === 'cover' && segments.length === 0) {
      const work = this.state.works.find(item => item.id === id)
        || (this.state.ignoredWorks || []).find(item => item.id.toLowerCase() === String(id || '').toLowerCase());
      if (!work) throw new Error('封面不存在。');
      const file = work._coverOverride || work._remoteCover;
      if (!file || path.basename(file) !== file || !IMAGE.has(path.extname(file))) throw new Error('封面不存在。');
      return safePath(path.join(this.dataDir, 'covers'), file);
    }
    throw new Error('无效媒体地址。');
  }

  async coverThumbnail(id, file, stat) {
    const key = crypto.createHash('sha256').update(`jpeg-768-q82-v1\0${path.resolve(file)}\0${stat.size}\0${stat.mtimeMs}\0${stat.ctimeMs}`).digest('hex').slice(0, 32);
    const destination = path.join(this.dataDir, 'thumbnails', `${id}-${key}.jpg`);
    try { await fsp.access(destination); return { file: destination, key }; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!this.createThumbnail) return null;
    const jobKey = `${id}-${key}`;
    let job = this.thumbnailJobs.get(jobKey);
    if (!job) {
      job = this.thumbnailQueue.then(async () => {
        await fsp.mkdir(path.dirname(destination), { recursive: true });
        const bytes = await this.createThumbnail(file);
        if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 8 * 1024 * 1024) throw new Error('封面缩略图无效。');
        const temporary = `${destination}.${process.pid}.tmp`;
        try {
          await fsp.writeFile(temporary, bytes);
          await atomicReplaceFile(temporary, destination);
        } finally { await fsp.rm(temporary, { force: true }).catch(() => {}); }
        return { file: destination, key };
      });
      this.thumbnailQueue = job.catch(() => {});
      this.thumbnailJobs.set(jobKey, job);
    }
    try { return await job; }
    finally { if (this.thumbnailJobs.get(jobKey) === job) this.thumbnailJobs.delete(jobKey); }
  }

  async prepareMediaStream(rawUrl, { method = 'GET', range = null, ifNoneMatch = null } = {}) {
    if (!['GET', 'HEAD'].includes(method)) return { status: 405, headers: {} };
    try {
      const requestUrl = new URL(rawUrl);
      let file = await this.resolveMedia(rawUrl);
      let stat = await fsp.stat(file);
      if (!stat.isFile()) throw new Error('媒体文件已失效。');
      let etag;
      const thumbMode = requestUrl.searchParams.get('thumb');
      if ((thumbMode === '1' || thumbMode === 'gallery') && IMAGE.has(path.extname(file).toLowerCase())) {
        const id = requestUrl.pathname.split('/')[1];
        const work = this.state.works.find(item => item.id === id)
          || (this.state.ignoredWorks || []).find(item => item.id.toLowerCase() === String(id || '').toLowerCase());
        const selectedCover = work && (requestUrl.hostname === 'cover' || (requestUrl.hostname === 'work' && work._localCover && requestUrl.pathname === new URL(mediaUrl(id, work._localCover)).pathname));
        if (thumbMode === 'gallery' || selectedCover) {
          const thumbnail = await this.coverThumbnail(id, file, stat).catch(() => null);
          if (thumbnail) {
            const thumbnailStat = await fsp.stat(thumbnail.file).catch(() => null);
            if (thumbnailStat?.isFile()) {
              file = thumbnail.file;
              stat = thumbnailStat;
              etag = `"${thumbnail.key}"`;
            }
          }
        }
      }
      const headers = { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
      if (etag) {
        headers.ETag = etag;
        if (ifNoneMatch === etag) return { status: 304, headers };
      }
      let start = 0, end = stat.size - 1, status = 200;
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (!match || (!match[1] && !match[2])) return { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } };
        if (!match[1]) { const suffix = Number(match[2]); start = Math.max(0, stat.size - suffix); }
        else { start = Number(match[1]); if (match[2]) end = Math.min(Number(match[2]), end); }
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= stat.size) return { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } };
        status = 206;
        headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
      }
      headers['Content-Length'] = String(Math.max(0, end - start + 1));
      if (method === 'HEAD' || stat.size === 0) return { status, headers };
      return { status, headers, file, start, end };
    } catch {
      return { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, text: '文件已移动、不可读取或不在音声库中。' };
    }
  }

  async mediaResponse(request) {
    const plan = await this.prepareMediaStream(request.url, {
      method: request.method,
      range: request.headers.get('range'),
      ifNoneMatch: request.headers.get('if-none-match'),
    });
    if (plan.file) {
      const body = Readable.toWeb(fs.createReadStream(plan.file, { start: plan.start, end: plan.end, highWaterMark: 256 * 1024 }));
      return new Response(body, { status: plan.status, headers: plan.headers });
    }
    return new Response(plan.text ?? null, { status: plan.status, headers: plan.headers });
  }

  async _loadMetadataCache() {
    if (this.metadataCache) return this.metadataCache;
    try {
      const parsed = JSON.parse(await fsp.readFile(this.metadataCacheFile, 'utf8'));
      this.metadataCache = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      this.metadataCache = {};
    }
    return this.metadataCache;
  }

  async _persistMetadataCache() {
    if (this.readOnly || !this.metadataCache) return;
    const keys = Object.keys(this.metadataCache);
    if (keys.length > 5000) {
      for (const oldKey of keys.slice(0, keys.length - 5000)) delete this.metadataCache[oldKey];
    }
    const content = JSON.stringify(this.metadataCache);
    const write = async () => {
      await fsp.mkdir(this.dataDir, { recursive: true });
      const temporary = `${this.metadataCacheFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      try {
        await fsp.writeFile(temporary, content, 'utf8');
        await atomicReplaceFile(temporary, this.metadataCacheFile);
      } finally {
        await fsp.rm(temporary, { force: true }).catch(() => {});
      }
    };
    this.cacheWriteQueue = this.cacheWriteQueue.catch(() => {}).then(write);
    return this.cacheWriteQueue;
  }

  async clearMetadataCache() {
    if (this.readOnly) throw new Error('只读音声库不允许写入。');
    this.metadataCache = {};
    await this._persistMetadataCache();
    let clearedNotFound = false;
    for (const work of this.state.works) {
      if ('_metadataNotFoundKey' in work) {
        delete work._metadataNotFoundKey;
        clearedNotFound = true;
      }
    }
    if (clearedNotFound) await this.persist();
    return { cleared: true };
  }

  async _loadFingerprintCache() {
    if (this.fingerprintCache) return this.fingerprintCache;
    try {
      const parsed = JSON.parse(await fsp.readFile(this.fingerprintCacheFile, 'utf8'));
      this.fingerprintCache = sanitizeFingerprintCache(parsed);
    } catch {
      this.fingerprintCache = emptyFingerprintCache();
    }
    return this.fingerprintCache;
  }

  async _persistFingerprintCache() {
    if (this.readOnly || !this.fingerprintCache) return;
    const playlistRefs = new Set();
    for (const playlist of this.state.playlists) {
      for (const wid of playlist.workIds) playlistRefs.add(wid.toLowerCase());
    }
    const vanishedEntries = Object.entries(this.fingerprintCache.vanished);
    if (vanishedEntries.length > MAX_VANISHED_FINGERPRINTS) {
      vanishedEntries.sort((a, b) => {
        const aRef = playlistRefs.has(a[0].toLowerCase()) ? 1 : 0;
        const bRef = playlistRefs.has(b[0].toLowerCase()) ? 1 : 0;
        if (aRef !== bRef) return bRef - aRef;
        return Date.parse(b[1]?.vanishedAt || 0) - Date.parse(a[1]?.vanishedAt || 0);
      });
      this.fingerprintCache.vanished = Object.fromEntries(vanishedEntries.slice(0, MAX_VANISHED_FINGERPRINTS));
    }
    const content = JSON.stringify(this.fingerprintCache);
    const write = async () => {
      await fsp.mkdir(this.dataDir, { recursive: true });
      const temporary = `${this.fingerprintCacheFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      try {
        await fsp.writeFile(temporary, content, 'utf8');
        await atomicReplaceFile(temporary, this.fingerprintCacheFile);
      } finally {
        await fsp.rm(temporary, { force: true }).catch(() => {});
      }
    };
    this.fpCacheWriteQueue = this.fpCacheWriteQueue.catch(() => {}).then(write);
    return this.fpCacheWriteQueue;
  }

  async _removeFromFingerprintCache(idCollection) {
    if (this.readOnly) return;
    const fpCache = await this._loadFingerprintCache();
    let changed = false;
    for (const rawId of idCollection) {
      const id = String(rawId || '').toLowerCase();
      if (!id) continue;
      if (id in fpCache.active) { delete fpCache.active[id]; changed = true; }
      if (id in fpCache.vanished) { delete fpCache.vanished[id]; changed = true; }
    }
    if (changed) await this._persistFingerprintCache();
  }

  async clearFingerprintCache() {
    if (this.readOnly) throw new Error('只读音声库不允许写入。');
    const clear = async () => {
      this._pendingFingerprintCache = null;
      this.fingerprintCache = emptyFingerprintCache();
      const removeFile = async () => {
        await fsp.rm(this.fingerprintCacheFile, { force: true }).catch(() => {});
      };
      this.fpCacheWriteQueue = this.fpCacheWriteQueue.catch(() => {}).then(removeFile);
      await this.fpCacheWriteQueue;
      return { cleared: true };
    };
    this.scanQueue = this.scanQueue.catch(() => {}).then(clear);
    return this.scanQueue;
  }

  async _coverFileExists(fileName) {
    if (!fileName || typeof fileName !== 'string' || path.basename(fileName) !== fileName || !IMAGE.has(path.extname(fileName).toLowerCase())) {
      return false;
    }
    const target = await safePath(path.join(this.dataDir, 'covers'), fileName).catch(() => null);
    if (!target) return false;
    const stat = await fsp.lstat(target).catch(() => null);
    return Boolean(stat && stat.isFile() && !stat.isSymbolicLink() && stat.size > 0);
  }

  async _applyRelocationSnapshot(target, snapshot) {
    if (!target || !snapshot) return;
    if (snapshot.addedAt) target.addedAt = snapshot.addedAt;
    target.favorite = Boolean(snapshot.favorite);
    if (snapshot.lastPlayedAt) target.lastPlayedAt = snapshot.lastPlayedAt;
    target.metadataStatus = ['local', 'synced', 'error'].includes(snapshot.metadataStatus) ? snapshot.metadataStatus : 'local';
    if (snapshot._rjOverride) {
      target.rjId = snapshot.rjId;
      target._rjOverride = true;
    } else if (!target.rjId && snapshot.rjId) {
      target.rjId = snapshot.rjId;
    }
    if (snapshot._titleOverride) {
      if (snapshot.title) target.title = snapshot.title;
      target._titleOverride = true;
    } else if (snapshot.metadataStatus === 'synced' && snapshot.title) {
      target.title = snapshot.title;
    }
    if (snapshot.metadataStatus === 'synced') {
      target.circle = snapshot.circle || target.circle || '';
      target.makerId = snapshot.makerId || '';
      target.seriesId = snapshot.seriesId || '';
      target.seriesName = snapshot.seriesName || '';
      target.releaseDate = snapshot.releaseDate || '';
      target.ageCategory = snapshot.ageCategory || '';
      target.cvs = Array.isArray(snapshot.cvs) && snapshot.cvs.length ? [...snapshot.cvs] : target.cvs;
      target.tags = Array.isArray(snapshot.tags) ? [...snapshot.tags] : [];
      target.description = snapshot.description || '';
    } else {
      if (!target.circle && snapshot.circle) target.circle = snapshot.circle;
      if ((!Array.isArray(target.cvs) || !target.cvs.length) && Array.isArray(snapshot.cvs) && snapshot.cvs.length) {
        target.cvs = [...snapshot.cvs];
      }
      if ((!Array.isArray(target.tags) || !target.tags.length) && Array.isArray(snapshot.tags) && snapshot.tags.length) {
        target.tags = [...snapshot.tags];
      }
      if (!target.description && snapshot.description) target.description = snapshot.description;
    }
    if (snapshot._coverOverride && await this._coverFileExists(snapshot._coverOverride)) {
      target._coverOverride = snapshot._coverOverride;
      target._coverVersion = snapshot._coverVersion || Date.now();
    }
    if (snapshot._remoteCover && await this._coverFileExists(snapshot._remoteCover)) {
      target._remoteCover = snapshot._remoteCover;
      target._remoteCoverUrl = snapshot._remoteCoverUrl || '';
      target._coverVersion = snapshot._coverVersion || target._coverVersion || Date.now();
    }
    if (snapshot._metadataNotFoundKey) {
      target._metadataNotFoundKey = snapshot._metadataNotFoundKey;
    }
  }

  _applyRelocationMapToPlaylists(playlists, relocatedMap, nowIso) {
    if (!Array.isArray(playlists) || !relocatedMap || !relocatedMap.size) return;
    for (const playlist of playlists) {
      if (!Array.isArray(playlist?.workIds)) continue;
      if (!playlist.workIds.some(wid => typeof wid === 'string' && relocatedMap.has(wid.toLowerCase()))) continue;
      const nextIds = [];
      const seen = new Set();
      for (const wid of playlist.workIds) {
        if (typeof wid !== 'string') continue;
        const mapped = relocatedMap.get(wid.toLowerCase()) || wid;
        const key = mapped.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          nextIds.push(mapped);
        }
      }
      playlist.workIds = nextIds;
      playlist.updatedAt = nowIso;
    }
  }

  _rewriteMovedWorkReferences(oldId, newId, newEntries, nowIso, relocatedMap = null) {
    if (!oldId || !newId || oldId === newId) return;
    const oldLower = oldId.toLowerCase();
    if (relocatedMap) relocatedMap.set(oldLower, newId);
    this._applyRelocationMapToPlaylists(this.state.playlists, new Map([[oldLower, newId]]), nowIso);
    if (typeof this.state.settings.playback?.workId === 'string' && this.state.settings.playback.workId.toLowerCase() === oldLower) {
      const trackPath = this.state.settings.playback.trackPath;
      if (Array.isArray(newEntries) && newEntries.some(entry => entry.type === 'audio' && entry.path === trackPath)) {
        this.state.settings.playback = { ...this.state.settings.playback, workId: newId };
      }
    }
  }

  async _reconcileRelocatedWorks({
    previous,
    liveWorks,
    previousEntries,
    works,
    allEntries,
    freshFingerprints,
    failedRootIds,
    ignoredIds,
    fpCache,
  }) {
    const nowIso = new Date().toISOString();
    const scannedIds = new Set(works.map(work => work.id));
    const unmatchedNew = [];
    // 若作品曾经离开后又回到原路径，直接从 vanished 缓存恢复其资料与收藏，无需走跨路径比对。
    for (const work of works) {
      if (previous.has(work.id)) continue;
      const lowerId = work.id.toLowerCase();
      const exactVanished = fpCache.vanished[lowerId];
      if (exactVanished && exactVanished.snapshot) {
        await this._applyRelocationSnapshot(work, exactVanished.snapshot);
        delete fpCache.vanished[lowerId];
      } else {
        unmatchedNew.push(work);
      }
    }
    const disappeared = [];
    for (const old of previous.values()) {
      if (scannedIds.has(old.id)) continue;
      if (failedRootIds.has(old.rootId)) continue;
      if (ignoredIds.has(old.id.toLowerCase())) continue;
      const liveOld = liveWorks.get(old.id) || old;
      const storedFp = fpCache.active[old.id.toLowerCase()] || null;
      const computedFp = storedFp || computeWorkFingerprint(previousEntries.get(old.id));
      const rjRaw = typeof liveOld.rjId === 'string' ? normalizeWorkCode(liveOld.rjId) : '';
      const rjId = rjRaw && WORKNO_RE.test(rjRaw) ? rjRaw : (storedFp?.rjId || null);
      disappeared.push({
        id: old.id.toLowerCase(),
        rjId,
        contentSig: computedFp?.contentSig || '',
        basenameSig: computedFp?.basenameSig || '',
        mediaCount: computedFp?.mediaCount || 0,
        totalBytes: computedFp?.totalBytes || 0,
        snapshot: buildRelocationSnapshot(liveOld),
        fromCurrentScan: true,
      });
    }

    const vanishedCandidates = [];
    const disappearedIdSet = new Set(disappeared.map(item => item.id));
    for (const [vid, record] of Object.entries(fpCache.vanished)) {
      const normId = vid.toLowerCase();
      if (scannedIds.has(normId) || disappearedIdSet.has(normId) || ignoredIds.has(normId)) continue;
      vanishedCandidates.push({
        id: normId,
        rjId: record.rjId || record.snapshot?.rjId || null,
        contentSig: record.contentSig || '',
        basenameSig: record.basenameSig || '',
        mediaCount: record.mediaCount || 0,
        totalBytes: record.totalBytes || 0,
        snapshot: record.snapshot,
        fromCurrentScan: false,
      });
    }

    const matchedCandidateIds = new Set();
    const matchedNewIds = new Set();
    const relocations = [];

    const matchByKey = (pool, keyOfCandidate, keyOfNew, occupiedKeys = null) => {
      const candByKey = new Map();
      for (const cand of pool) {
        if (matchedCandidateIds.has(cand.id)) continue;
        const key = keyOfCandidate(cand);
        if (!key || (occupiedKeys && occupiedKeys.has(key))) continue;
        if (!candByKey.has(key)) candByKey.set(key, []);
        candByKey.get(key).push(cand);
      }
      const newByKey = new Map();
      for (const work of unmatchedNew) {
        if (matchedNewIds.has(work.id)) continue;
        const key = keyOfNew(work);
        if (!key || (occupiedKeys && occupiedKeys.has(key))) continue;
        if (!newByKey.has(key)) newByKey.set(key, []);
        newByKey.get(key).push(work);
      }
      for (const [key, cands] of candByKey) {
        const news = newByKey.get(key);
        if (cands.length === 1 && news && news.length === 1) {
          matchedCandidateIds.add(cands[0].id);
          matchedNewIds.add(news[0].id);
          relocations.push({ candidate: cands[0], target: news[0] });
        }
      }
    };

    if (unmatchedNew.length > 0 && (disappeared.length > 0 || vanishedCandidates.length > 0)) {
      const contentKeyOfNew = work => freshFingerprints.get(work.id)?.contentSig || '';
      const basenameKeyOfNew = work => freshFingerprints.get(work.id)?.basenameSig || '';
      const rjKeyOfNew = work => {
        const raw = typeof work.rjId === 'string' ? normalizeWorkCode(work.rjId) : '';
        return raw && WORKNO_RE.test(raw) ? raw : '';
      };

      // 第一优先级：精确音视频相对路径+体积指纹（先匹配本次刚失踪的，再匹配历史失踪档案）。
      matchByKey(disappeared, c => c.contentSig, contentKeyOfNew);
      matchByKey(vanishedCandidates, c => c.contentSig, contentKeyOfNew);

      // 第二优先级：音视频纯文件名+体积指纹（兼容子目录结构微调）。
      matchByKey(disappeared, c => c.basenameSig, basenameKeyOfNew);
      matchByKey(vanishedCandidates, c => c.basenameSig, basenameKeyOfNew);

      // 第三优先级：唯一 RJ/BJ/VJ 编号兜底（要求当前库内无其他同编号作品冲突）。
      const occupiedRjIds = new Set();
      for (const work of works) {
        if (!previous.has(work.id)) continue;
        const raw = typeof work.rjId === 'string' ? normalizeWorkCode(work.rjId) : '';
        if (raw && WORKNO_RE.test(raw)) occupiedRjIds.add(raw);
      }
      matchByKey(disappeared, c => (c.rjId && WORKNO_RE.test(c.rjId) ? c.rjId : ''), rjKeyOfNew, occupiedRjIds);
      matchByKey(vanishedCandidates, c => (c.rjId && WORKNO_RE.test(c.rjId) ? c.rjId : ''), rjKeyOfNew, occupiedRjIds);
    }

    const relocatedMap = new Map();
    for (const { candidate, target } of relocations) {
      await this._applyRelocationSnapshot(target, candidate.snapshot);
      this._rewriteMovedWorkReferences(candidate.id, target.id, allEntries.get(target.id), nowIso, relocatedMap);
      delete fpCache.vanished[candidate.id];
    }

    // 针对升级前已移动并留下悬空播放列表 ID 的历史记录：利用 covers/<oldId>-<rjId>-dlsite.* 做一次性唯一修复。
    const activeWorkIdSet = new Set(works.map(work => work.id.toLowerCase()));
    const orphanIds = new Set();
    for (const playlist of this.state.playlists) {
      for (const wid of playlist.workIds) {
        const lower = wid.toLowerCase();
        if (!activeWorkIdSet.has(lower) && !disappearedIdSet.has(lower) && !(lower in fpCache.vanished)) {
          orphanIds.add(lower);
        }
      }
    }
    if (orphanIds.size > 0) {
      const coverFiles = await fsp.readdir(path.join(this.dataDir, 'covers')).catch(() => []);
      const rjByOrphan = new Map();
      const ambiguousOrphans = new Set();
      for (const name of coverFiles) {
        const match = LEGACY_COVER_FILE_RE.exec(name);
        if (!match) continue;
        const oid = match[1].toLowerCase();
        if (!orphanIds.has(oid)) continue;
        const code = normalizeWorkCode(match[2]);
        if (!WORKNO_RE.test(code)) continue;
        const prevCode = rjByOrphan.get(oid);
        if (prevCode && prevCode !== code) ambiguousOrphans.add(oid);
        else rjByOrphan.set(oid, code);
      }
      const worksByRj = new Map();
      for (const work of works) {
        const code = typeof work.rjId === 'string' ? normalizeWorkCode(work.rjId) : '';
        if (!WORKNO_RE.test(code)) continue;
        if (!worksByRj.has(code)) worksByRj.set(code, []);
        worksByRj.get(code).push(work);
      }
      const orphanCountByRj = new Map();
      for (const [oid, code] of rjByOrphan) {
        if (ambiguousOrphans.has(oid)) continue;
        orphanCountByRj.set(code, (orphanCountByRj.get(code) || 0) + 1);
      }
      for (const [oid, code] of rjByOrphan) {
        if (ambiguousOrphans.has(oid) || orphanCountByRj.get(code) !== 1) continue;
        const candidates = worksByRj.get(code);
        if (candidates && candidates.length === 1) {
          this._rewriteMovedWorkReferences(oid, candidates[0].id, allEntries.get(candidates[0].id), nowIso, relocatedMap);
        }
      }
    }

    // 将本次失踪且尚未匹配的作品写入 vanished 缓存，支持跨步移动后的后续认领。
    for (const item of disappeared) {
      if (matchedCandidateIds.has(item.id)) continue;
      if (!item.contentSig && !item.basenameSig && !item.rjId) continue;
      if (!item.snapshot) continue;
      fpCache.vanished[item.id] = {
        id: item.id,
        rjId: item.rjId,
        contentSig: item.contentSig,
        basenameSig: item.basenameSig,
        mediaCount: item.mediaCount,
        totalBytes: item.totalBytes,
        vanishedAt: nowIso,
        snapshot: item.snapshot,
      };
    }

    // 刷新 active 指纹表（离线根目录保留原有指纹不清空）。
    const nextActive = {};
    for (const work of works) {
      const lowerId = work.id.toLowerCase();
      delete fpCache.vanished[lowerId];
      const fp = freshFingerprints.get(work.id);
      const rjRaw = typeof work.rjId === 'string' ? normalizeWorkCode(work.rjId) : '';
      const rjId = rjRaw && WORKNO_RE.test(rjRaw) ? rjRaw : null;
      if (fp) {
        nextActive[lowerId] = {
          id: lowerId,
          rjId,
          contentSig: fp.contentSig,
          basenameSig: fp.basenameSig,
          mediaCount: fp.mediaCount,
          totalBytes: fp.totalBytes,
          updatedAt: nowIso,
        };
      } else if (fpCache.active[lowerId]) {
        nextActive[lowerId] = { ...fpCache.active[lowerId], rjId };
      }
    }
    fpCache.active = nextActive;
    // 待 persist() 成功落盘 library.json 后再原子写入指纹缓存，防止主库写盘失败造成指纹丢失。
    this._pendingFingerprintCache = fpCache;
    if (relocatedMap.size > 0) {
      if (!this._pendingPlaylistRemap) this._pendingPlaylistRemap = new Map();
      for (const [oldLower, newId] of relocatedMap) this._pendingPlaylistRemap.set(oldLower, newId);
    }
  }

  async _logMetadataError({ action = 'syncMetadata', workId = '', rjId = '', locale = '', url = '', error = null, attempts = null } = {}) {
    const reason = Array.isArray(attempts) && attempts.length
      ? formatMetadataAttempts(attempts)
      : describeMetadataError(error);
    const { code: rootCode, causeMessage } = extractErrorChain(error);
    const entry = {
      time: new Date().toISOString(),
      action,
      workId,
      rjId,
      locale,
      url: url ? sanitizeDiagnosticText(url, 500) : undefined,
      reason: sanitizeDiagnosticText(reason, 1000),
      error: error ? {
        name: sanitizeDiagnosticText(error.name || 'Error', 100),
        code: rootCode ? sanitizeDiagnosticText(rootCode, 100) : undefined,
        message: sanitizeDiagnosticText(error.message || String(error), 2000),
        cause: causeMessage ? sanitizeDiagnosticText(causeMessage, 2000) : undefined,
        stack: typeof error.stack === 'string' ? sanitizeDiagnosticText(error.stack.split('\n').slice(0, 6).join(' | '), 2000) : undefined,
      } : undefined,
      attempts: Array.isArray(attempts) ? attempts.map(item => {
        const itemChain = extractErrorChain(item.error);
        return {
          url: item.url ? sanitizeDiagnosticText(item.url, 500) : undefined,
          detail: item.detail ? sanitizeDiagnosticText(item.detail, 1000) : undefined,
          code: itemChain.code ? sanitizeDiagnosticText(itemChain.code, 100) : undefined,
          message: item.error?.message ? sanitizeDiagnosticText(item.error.message, 2000) : undefined,
          cause: itemChain.causeMessage ? sanitizeDiagnosticText(itemChain.causeMessage, 2000) : undefined,
        };
      }) : undefined,
    };
    if (this.logError) {
      try { this.logError(`[metadata-sync] ${action} (${rjId || workId}): ${entry.reason}`); } catch { /* ignore */ }
    }
    if (this.readOnly) return;
    const write = async () => {
      const logDir = path.dirname(this.metadataLogFile);
      await fsp.mkdir(logDir, { recursive: true });
      const stat = await fsp.stat(this.metadataLogFile).catch(() => null);
      if (stat && stat.size >= 1024 * 1024) {
        const rotated = `${this.metadataLogFile}.1`;
        await fsp.rm(rotated, { force: true }).catch(() => {});
        await fsp.rename(this.metadataLogFile, rotated).catch(() => {});
      }
      await fsp.appendFile(this.metadataLogFile, `${JSON.stringify(entry)}\n`, 'utf8');
    };
    this.logWriteQueue = this.logWriteQueue.catch(() => {}).then(write).catch(() => {});
    return this.logWriteQueue;
  }

  async _fetchDlsiteProduct(workno, locale) {
    let product = null;
    const attempts = [];
    for (const url of [
      `https://www.dlsite.com/maniax/api/=/product.json?workno=${workno}&locale=${locale}`,
      `https://www.dlsite.com/maniax/product/info/ajax?product_id=${workno}`,
    ]) {
      try {
        const bytes = await fetchBytes(this.fetch, url, 2 * 1024 * 1024);
        product = parseProduct(JSON.parse(bytes.toString('utf8')), workno);
        if (!product || !product.work_name) throw new Error('未找到作品资料');
        break;
      } catch (error) {
        attempts.push({ url, error, detail: describeMetadataError(error) });
        product = null;
      }
    }
    if (!product) {
      const lastError = attempts[attempts.length - 1]?.error;
      const { code: rootCode } = extractErrorChain(lastError);
      const err = new Error(formatMetadataAttempts(attempts) || '未找到作品资料');
      err.attempts = attempts;
      err.cause = lastError;
      if (rootCode) err.code = rootCode;
      throw err;
    }
    return product;
  }

  async searchByTitle(work) {
    const local = parseFolderName(path.basename(work.path));
    if (local.title.length < 4 || local.title.length > 180) return null;
    const expectedCircle = local.circle || work.circle;
    const url = `https://www.dlsite.com/maniax/fsr/ajax/=/language/jp/keyword/${encodeURIComponent(local.title)}/work_type/SOU`;
    const result = JSON.parse((await fetchBytes(this.fetch, url, 4 * 1024 * 1024)).toString('utf8'));
    if (typeof result.search_result !== 'string') throw new Error('DLsite 搜索结果格式已变化。');
    // 只检查首屏候选；有下一页时无法证明标题唯一，留给用户手工确认。
    if (Number(result.page_info?.count) > Number(result.page_info?.last_indice || 30)) return null;
    const matches = [];
    for (const item of result.search_result.matchAll(/<li\b(?=[^>]*data-list_item_product_id="((?:RJ|BJ|VJ)\d{6,10})")[^>]*>([\s\S]*?)(?=<li\b(?=[^>]*data-list_item_product_id=)|$)/gi)) {
      const title = item[2].match(/<(?:dt|dd)\b[^>]*class="[^"]*\bwork_name\b[^"]*"[^>]*>[\s\S]*?<a\b[^>]*>([\s\S]*?)<\/a>/i)?.[1];
      const circle = item[2].match(/<dd\b[^>]*class="[^"]*\bmaker_name\b[^"]*"[^>]*>[\s\S]*?<a\b[^>]*>([\s\S]*?)<\/a>/i)?.[1];
      if (normalizedTitle(title) !== normalizedTitle(local.title)) continue;
      if (expectedCircle && normalizedTitle(circle) !== normalizedTitle(expectedCircle)) continue;
      matches.push(item[1].toUpperCase());
    }
    const unique = [...new Set(matches)];
    return unique.length === 1 ? { rjId: unique[0], title: local.title, circle: expectedCircle } : null;
  }

  async batchSyncMetadata(onProgress = () => {}, workIds = null) {
    if (this.batchRunning) throw new Error('批量匹配正在进行。');
    if (typeof onProgress !== 'function') {
      if (Array.isArray(onProgress) && workIds == null) workIds = onProgress;
      onProgress = () => {};
    }
    let ids;
    if (workIds === null || workIds === undefined) {
      ids = this.state.works.map(work => work.id);
    } else if (Array.isArray(workIds)) {
      if (workIds.length === 0) {
        return { total: 0, matched: 0, skipped: 0, failed: 0, failures: [], duplicateGroups: this._getDuplicateGroupCount() };
      }
      const allowedSet = new Set(normalizeWorkIdList(workIds));
      ids = this.state.works.filter(work => allowedSet.has(work.id.toLowerCase())).map(work => work.id);
    } else {
      throw new Error('作品索引无效。');
    }
    this.batchRunning = true;
    const result = { total: ids.length, matched: 0, skipped: 0, failed: 0, failures: [] };
    const interval = Number.isFinite(this.state.settings.organizer?.scraperSleepIntervalMs)
      ? Math.max(0, Math.min(10000, this.state.settings.organizer.scraperSleepIntervalMs))
      : 350;
    let lastRequestAt = 0;
    const pace = async () => {
      const wait = Math.max(0, interval - (Date.now() - lastRequestAt));
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      lastRequestAt = Date.now();
    };
    const cache = await this._loadMetadataCache();
    const locale = LOCALES.includes(this.state.settings.organizer?.scraperLocale)
      ? this.state.settings.organizer.scraperLocale
      : 'ja_jp';
    let pendingPersist = false;
    try {
      for (const id of ids) {
        const work = this.state.works.find(item => item.id === id);
        try {
          if (!work || work.metadataStatus === 'synced' || (work.rjId && !WORKNO_RE.test(work.rjId))) result.skipped++;
          else if (work.rjId) {
            if (!cache[`${work.rjId}:${locale}`]) await pace();
            await this.syncMetadata(id, null, { useCache: true });
            result.matched++;
          } else {
            const local = parseFolderName(path.basename(work.path));
            const notFoundKey = JSON.stringify([locale, local.title, local.circle || work.circle || '']);
            if (work._metadataNotFoundKey === notFoundKey) {
              result.skipped++;
            } else {
              await pace();
              const candidate = await this.searchByTitle(work);
              const currentLocale = LOCALES.includes(this.state.settings.organizer?.scraperLocale)
                ? this.state.settings.organizer.scraperLocale
                : 'ja_jp';
              if (!candidate) {
                if (this.state.works.includes(work) && work.rjId === null && currentLocale === locale) {
                  work._metadataNotFoundKey = notFoundKey;
                  pendingPersist = true;
                }
                result.skipped++;
              } else if (!this.state.works.includes(work) || work.rjId !== null) result.skipped++;
              else {
                if (!cache[`${candidate.rjId}:${locale}`]) await pace();
                await this.syncMetadata(id, candidate, { useCache: true });
                result.matched++;
              }
            }
          }
        } catch (error) {
          result.failed++;
          const detail = error?.attempts ? formatMetadataAttempts(error.attempts) : describeMetadataError(error);
          if (!String(error?.message || '').includes('暂时无法获取')) {
            await this._logMetadataError({ action: 'batchSyncMetadata', workId: id, rjId: work?.rjId || '', locale, error, attempts: error?.attempts });
          }
          result.failures.push(`${work?.title || id}：${String(error?.message || '').includes('暂时无法获取') ? error.message : detail}`);
        }
        try { onProgress({ processed: result.matched + result.skipped + result.failed, total: result.total, matched: result.matched, skipped: result.skipped, failed: result.failed }); }
        catch { /* 进度订阅者离开不应中断匹配。 */ }
      }
      return { ...result, duplicateGroups: this._getDuplicateGroupCount() };
    } finally {
      if (pendingPersist && !this.readOnly) await this.persist().catch(() => {});
      this.batchRunning = false;
    }
  }

  async syncMetadata(id, candidate = null, options = {}) {
    if (this.readOnly) throw new Error('只读音声库不允许写入。');
    const work = this.work(id);
    const previousId = work.rjId;
    const requestedId = normalizeWorkCode(candidate?.rjId || previousId || '');
    if (candidate && previousId !== null) throw new Error('作品关联在请求期间已更改，请重新匹配。');
    if (!WORKNO_RE.test(requestedId)) throw new Error('请先关联有效的 RJ / BJ / VJ 编号。');
    const org = { ...DEFAULT_ORGANIZER, ...(this.state.settings.organizer || {}) };
    const locale = LOCALES.includes(options.locale) ? options.locale : (LOCALES.includes(org.scraperLocale) ? org.scraperLocale : 'ja_jp');
    const cacheKey = `${requestedId}:${locale}`;
    const cache = await this._loadMetadataCache();
    const existingSynced = this.state.works.find(item => item.id !== id && item.rjId === requestedId && item.metadataStatus === 'synced') || null;
    const allowReuseExisting = Boolean(existingSynced) && !existingSynced._titleOverride && options.forceRefresh !== true && !candidate;
    const allowCache = options.forceRefresh !== true && (options.useCache === true || work.metadataStatus !== 'synced');
    const unchanged = () => work.rjId === previousId && this.state.works.includes(work);
    try {
      let parsedMeta = allowReuseExisting
        ? {
          rjcode: requestedId,
          workName: existingSynced.title,
          circle: existingSynced.circle || '',
          makerId: existingSynced.makerId || '',
          seriesId: existingSynced.seriesId || '',
          seriesName: existingSynced.seriesName || '',
          releaseDate: existingSynced.releaseDate || '',
          ageCategory: existingSynced.ageCategory || '',
          cvs: Array.isArray(existingSynced.cvs) ? [...existingSynced.cvs] : [],
          tags: Array.isArray(existingSynced.tags) ? [...existingSynced.tags] : [],
          description: existingSynced.description || '',
          imageUrl: cache[cacheKey]?.imageUrl || '',
        }
        : (allowCache ? cache[cacheKey] || null : null);
      if (!parsedMeta) {
        const product = await this._fetchDlsiteProduct(requestedId, locale);
        const origId = typeof product.translation_info?.original_workno === 'string'
          ? product.translation_info.original_workno.trim().toUpperCase()
          : '';
        let originalProduct = null;
        if (origId && origId !== requestedId && WORKNO_RE.test(origId)) {
          originalProduct = await this._fetchDlsiteProduct(origId, locale).catch(() => null);
        }
        const circleSource = originalProduct || product;
        const rawImage = product.image_main?.url || product.work_image?.main || product.work_image?.main_url || product.work_image_url || (typeof product.work_image === 'string' ? product.work_image : null) || product.image_main || product.main_image_url || '';
        const directCvs = names(product.creaters?.voice_by || product.creators?.voice_by || product.voice_actor || product.cvs || product.voice_by);
        const fallbackCvs = originalProduct ? names(originalProduct.creaters?.voice_by || originalProduct.creators?.voice_by || originalProduct.voice_actor || originalProduct.cvs || originalProduct.voice_by) : [];
        const ageNum = Number(product.age_category);
        parsedMeta = {
          rjcode: requestedId,
          workName: plain(product.work_name).slice(0, 1000),
          circle: plain(circleSource.maker_name || circleSource.circle_name || circleSource.maker?.name || product.maker_name || product.circle_name || product.maker?.name || ''),
          makerId: plain(circleSource.maker_id || product.maker_id || ''),
          seriesId: plain(circleSource.series_id || product.series_id || ''),
          seriesName: plain(circleSource.series_name || product.series_name || ''),
          releaseDate: typeof product.regist_date === 'string' ? product.regist_date.slice(0, 10) : '',
          ageCategory: ageNum === 1 ? 'GEN' : ageNum === 2 ? 'R15' : ageNum === 3 ? 'R18' : '',
          cvs: directCvs.length ? directCvs : fallbackCvs,
          tags: names(product.genres_replaced || product.genres || product.genre || product.tags),
          description: plain(product.work_intro || product.description || product.work_description || product.intro_s || product.intro || '').slice(0, 30000),
          imageUrl: typeof rawImage === 'string' ? rawImage : '',
        };
      }

      if (candidate && (normalizedTitle(parsedMeta.workName) !== normalizedTitle(candidate.title) || (candidate.circle && normalizedTitle(parsedMeta.circle) !== normalizedTitle(candidate.circle)))) {
        throw new Error('搜索候选与作品名称或サークル不一致');
      }
      if (!unchanged()) throw new Error('作品关联在请求期间已更改');

      if (!allowReuseExisting) {
        cache[cacheKey] = parsedMeta;
        await this._persistMetadataCache().catch(() => {});
      }

      let remoteCover = null;
      let remoteCoverUrl = '';
      let coverErrorReason = '';
      const imageUrl = parsedMeta.imageUrl;
      const resolvedImageUrl = typeof imageUrl === 'string' && imageUrl
        ? (imageUrl.startsWith('//') ? `https:${imageUrl}` : imageUrl)
        : '';
      if (allowReuseExisting && existingSynced._remoteCover && path.basename(existingSynced._remoteCover) === existingSynced._remoteCover) {
        const existingCoverPath = await safePath(path.join(this.dataDir, 'covers'), existingSynced._remoteCover).catch(() => null);
        const existingCoverStat = existingCoverPath ? await fsp.lstat(existingCoverPath).catch(() => null) : null;
        const ext = path.extname(existingSynced._remoteCover).toLowerCase();
        if (IMAGE.has(ext) && existingCoverStat && existingCoverStat.isFile() && !existingCoverStat.isSymbolicLink() && existingCoverStat.size > 0) {
          try {
            await fsp.mkdir(path.join(this.dataDir, 'covers'), { recursive: true });
            remoteCover = `${id}-${requestedId}-dlsite${ext}`;
            await fsp.copyFile(existingCoverPath, path.join(this.dataDir, 'covers', remoteCover));
            remoteCoverUrl = existingSynced._remoteCoverUrl || '';
          } catch {
            remoteCover = null;
          }
        }
      }
      const existingWorkCover = work._remoteCover && path.basename(work._remoteCover) === work._remoteCover
        ? await safePath(path.join(this.dataDir, 'covers'), work._remoteCover).catch(() => null)
        : null;
      const existingWorkCoverStat = existingWorkCover ? await fsp.lstat(existingWorkCover).catch(() => null) : null;
      const reuseOwnCover = !remoteCover
        && options.forceRefresh !== true
        && allowCache
        && Boolean(resolvedImageUrl)
        && Boolean(existingWorkCoverStat && existingWorkCoverStat.isFile() && !existingWorkCoverStat.isSymbolicLink() && existingWorkCoverStat.size > 0)
        && work._remoteCoverUrl === resolvedImageUrl
        && IMAGE.has(path.extname(work._remoteCover).toLowerCase());
      if (!remoteCover && !reuseOwnCover && resolvedImageUrl) {
        try {
          const bytes = await fetchBytes(this.fetch, resolvedImageUrl, 12 * 1024 * 1024);
          const extension = imageExtension(bytes);
          if (!extension) throw new Error('封面格式无效');
          await fsp.mkdir(path.join(this.dataDir, 'covers'), { recursive: true });
          if (!unchanged()) throw new Error('作品关联在请求期间已更改');
          remoteCover = `${id}-${requestedId}-dlsite${extension}`;
          await fsp.writeFile(path.join(this.dataDir, 'covers', remoteCover), bytes);
          remoteCoverUrl = resolvedImageUrl;
        } catch (coverError) {
          coverErrorReason = describeMetadataError(coverError);
          remoteCover = null;
          await this._logMetadataError({ action: 'fetchCover', workId: id, rjId: requestedId, locale, url: resolvedImageUrl, error: coverError });
        }
      }
      const stagedApply = async () => {
        if (!unchanged()) throw new Error('作品关联在请求期间已更改');
        if (candidate) { work.rjId = requestedId; work._rjOverride = true; }
        if (!work._titleOverride) work.title = parsedMeta.workName;
        work.circle = parsedMeta.circle;
        work.makerId = parsedMeta.makerId;
        work.seriesId = parsedMeta.seriesId;
        work.seriesName = parsedMeta.seriesName;
        work.releaseDate = parsedMeta.releaseDate;
        work.ageCategory = parsedMeta.ageCategory;
        work.cvs = parsedMeta.cvs;
        work.tags = parsedMeta.tags;
        work.description = parsedMeta.description;
        if (remoteCover) {
          work._remoteCover = remoteCover;
          work._remoteCoverUrl = remoteCoverUrl;
          work._coverVersion = Date.now();
          work._folderIconSig = null;
        }
        delete work._metadataNotFoundKey;
        if (coverErrorReason) this.state.warnings = [...new Set([...this.state.warnings, `${work.rjId}：资料已更新，封面下载失败（${coverErrorReason}）；仍可使用本地封面。`])];
        work.metadataStatus = 'synced';
        await this.persist();

        const ignoredSet = new Set(savedIgnoredRjIds(this.state.settings.ignoredDuplicateRjIds));
        const hasDuplicateSibling = !ignoredSet.has(requestedId) && this.state.works.some(item => item.id !== work.id && item.rjId === requestedId);
        if (!options.skipAutoOrganize && !hasDuplicateSibling && (org.autoRenameOnMatch || org.autoFolderIconOnMatch)) {
          try {
            const organized = await this._organizeWorkUnlocked(work.id, {
              rename: Boolean(org.autoRenameOnMatch),
              folderIcon: Boolean(org.autoFolderIconOnMatch),
            });
            return organized.work;
          } catch (orgError) {
            this.state.warnings = [...new Set([...this.state.warnings, `${work.rjId}：资料已匹配，但文件夹整理未完成：${orgError.message}`])];
            await this.persist();
          }
        }
        return this.publicWork(work);
      };
      this.scanQueue = this.scanQueue.catch(() => {}).then(stagedApply);
      return await this.scanQueue;
    } catch (error) {
      if (!unchanged()) throw new Error('作品关联或音声库在请求期间已更改，请重新同步。');
      if (!candidate) { work.metadataStatus = 'error'; await this.persist(); }
      await this._logMetadataError({ action: 'syncMetadata', workId: id, rjId: requestedId, locale, error, attempts: error?.attempts });
      const reason = Array.isArray(error?.attempts) && error.attempts.length
        ? formatMetadataAttempts(error.attempts)
        : describeMetadataError(error);
      throw new Error(`DLsite 资料暂时无法获取，请稍后重试。原因：${reason}（详细日志：logs/metadata-sync.log）`);
    }
  }

  async _coverSourceInfo(work) {
    const customOrRemote = work._coverOverride || work._remoteCover;
    if (customOrRemote && path.basename(customOrRemote) === customOrRemote) {
      const file = await safePath(path.join(this.dataDir, 'covers'), customOrRemote).catch(() => null);
      const stat = file ? await fsp.lstat(file).catch(() => null) : null;
      if (stat && stat.isFile() && !stat.isSymbolicLink() && stat.size > 0) {
        const kind = work._coverOverride ? 'override' : 'remote';
        return { file, key: `${kind}:${customOrRemote}:${stat.size}:${Math.trunc(stat.mtimeMs)}:${work._coverVersion || 0}` };
      }
    }
    if (work._localCover) {
      const file = await safePath(work.path, work._localCover).catch(() => null);
      if (file) {
        const stat = await fsp.lstat(file).catch(() => null);
        if (stat && stat.isFile() && !stat.isSymbolicLink() && stat.size > 0) {
          return { file, key: `local:${work._localCover}:${stat.size}:${Math.trunc(stat.mtimeMs)}` };
        }
      }
    }
    return null;
  }

  _folderIconSignature(work, coverInfo, org) {
    const code = String(work?.rjId || '').trim().toUpperCase();
    if (!WORKNO_RE.test(code) || !coverInfo?.key) return null;
    return `${FOLDER_ICON_SIG_VERSION}|${code}|${coverInfo.key}|${org.removeJpgFile ? '1' : '0'}`;
  }

  _computeTargetForWork(work, org, rename = true) {
    if (!rename) return { targetPath: work.path, linkPath: null, willRename: false };
    if (!work.rjId || !WORKNO_RE.test(work.rjId)) throw new Error('作品缺少有效的 RJ/BJ/VJ 编号。');
    const compiled = compileWorkName(work, org, org.mode);
    if (org.mode === 'RENAME') {
      const targetPath = path.join(path.dirname(work.path), compiled.folderName);
      return { targetPath, linkPath: null, willRename: canonical(targetPath) !== canonical(work.path) };
    }
    if (!org.moveRoot || !path.isAbsolute(org.moveRoot)) {
      throw new Error('使用移动或链接模式时，请先在偏好设置中指定目标根目录。');
    }
    const targetDir = path.join(path.resolve(org.moveRoot), ...compiled.segments);
    if (org.mode === 'LINK') {
      return { targetPath: work.path, linkPath: path.join(targetDir, path.basename(work.path)), linkContainer: targetDir, willRename: true };
    }
    return { targetPath: targetDir, linkPath: null, willRename: canonical(targetDir) !== canonical(work.path) };
  }

  _resolveOrganizerConfig(overrideConfig) {
    const base = { ...DEFAULT_ORGANIZER, ...(this.state.settings.organizer || {}) };
    if (!overrideConfig || typeof overrideConfig !== 'object') return base;
    return sanitizeOrganizerConfig({ ...base, ...overrideConfig }, base);
  }

  async previewOrganize(workIds = null, options = {}) {
    const org = this._resolveOrganizerConfig(options.config);
    const doRename = options.rename !== undefined ? Boolean(options.rename) : true;
    const doIcon = options.folderIcon !== undefined ? Boolean(options.folderIcon) : Boolean(org.makeFolderIcon);
    const forceIcon = Boolean(options.forceIcon);
    const targets = Array.isArray(workIds)
      ? workIds.map(id => this.state.works.find(w => w.id === id)).filter(Boolean)
      : this.state.works;
    const items = [];
    const plannedTargets = new Map();
    for (const work of targets) {
      if (!work.rjId || !WORKNO_RE.test(work.rjId)) {
        items.push({ workId: work.id, title: work.title, rjId: work.rjId, currentPath: work.path, targetPath: work.path, mode: org.mode, willRename: false, willWriteIcon: false, status: 'skip', reason: '缺少有效 RJ/BJ/VJ 编号' });
        continue;
      }
      let plan;
      try {
        plan = this._computeTargetForWork(work, org, doRename);
      } catch (error) {
        items.push({ workId: work.id, title: work.title, rjId: work.rjId, currentPath: work.path, targetPath: work.path, mode: org.mode, willRename: false, willWriteIcon: false, status: 'skip', reason: error.message });
        continue;
      }
      const displayTarget = org.mode === 'LINK' ? (plan.linkPath || work.path) : plan.targetPath;
      const targetKey = canonical(displayTarget);
      let conflict = false;
      let alreadyLinked = false;
      let conflictReason = '目标路径已存在';
      if (doRename && plan.willRename) {
        try {
          const targetStat = await fsp.lstat(displayTarget);
          if (org.mode === 'LINK' && targetStat.isSymbolicLink()) {
            const realTarget = await fsp.realpath(displayTarget).catch(() => null);
            const realSrc = await fsp.realpath(work.path).catch(() => null);
            if (!realTarget || !realSrc || canonical(realTarget) !== canonical(realSrc)) conflict = true;
            else alreadyLinked = true;
          } else {
            conflict = true;
          }
        } catch (err) {
          if (!err || err.code !== 'ENOENT') conflict = true;
        }
        if (!conflict && !alreadyLinked && plannedTargets.has(targetKey)) {
          conflict = true;
          conflictReason = '与本次整理中的另一部作品目标路径冲突';
        }
        if (!conflict && !alreadyLinked) plannedTargets.set(targetKey, work.id);
      }
      const coverInfo = doIcon ? await this._coverSourceInfo(work) : null;
      const expectedSig = coverInfo ? this._folderIconSignature(work, coverInfo, org) : null;
      const iconState = expectedSig && !forceIcon
        ? await inspectFolderIconState({ workDir: work.path, workno: work.rjId, removeJpgFile: org.removeJpgFile })
        : { exists: false };
      const isLegacyNoSig = work._folderIconSig === undefined;
      const iconAlreadyFresh = Boolean(expectedSig && !forceIcon && iconState.exists && (isLegacyNoSig || work._folderIconSig === expectedSig));
      const willRename = Boolean(doRename && plan.willRename && !conflict && !alreadyLinked);
      const willWriteIcon = Boolean(doIcon && expectedSig && !iconAlreadyFresh && !conflict);
      const status = conflict ? 'conflict' : (willRename || willWriteIcon ? 'ready' : 'unchanged');
      items.push({
        workId: work.id,
        title: work.title,
        rjId: work.rjId,
        currentPath: work.path,
        targetPath: displayTarget,
        mode: org.mode,
        willRename,
        willWriteIcon,
        status,
        reason: conflict ? conflictReason : status === 'unchanged' ? (alreadyLinked ? '已创建联接，无需变更' : (iconAlreadyFresh ? '目录与图标已是最新' : '无需变更')) : '',
      });
    }
    return items;
  }

  _fileMapForWork(workId) {
    const entries = this.entries.get(workId);
    if (!entries) return null;
    const files = new Map();
    for (const entry of entries) {
      if (entry.type === 'folder') continue;
      if (!entry.parent && entry.name.toLowerCase() === 'cover.jpg') continue;
      files.set(entry.path.toLowerCase(), entry);
    }
    return files;
  }

  _audioFormatSignature(fileMap) {
    return [...new Set([...fileMap.values()].filter(item => item.type === 'audio').map(item => item.extension.toLowerCase()))].sort().join('|');
  }

  _analyzeDuplicatePair(keep, source) {
    if (canonical(keep.path) === canonical(source.path) || within(keep.path, source.path) || within(source.path, keep.path)) {
      return { keepId: keep.id, sourceId: source.id, kind: 'conflict', addFiles: [], addBytes: 0, sharedCount: 0, conflictFiles: [], reason: '两个目录存在包含关系，不支持自动合并或清理' };
    }
    const keepFiles = this._fileMapForWork(keep.id);
    const sourceFiles = this._fileMapForWork(source.id);
    if (!keepFiles || !sourceFiles) {
      return { keepId: keep.id, sourceId: source.id, kind: 'conflict', addFiles: [], addBytes: 0, sharedCount: 0, conflictFiles: [], reason: '部分文件夹离线或未完成扫描' };
    }
    const shared = [];
    const conflictFiles = [];
    const addFiles = [];
    let addBytes = 0;
    for (const [key, srcEntry] of sourceFiles) {
      const keepEntry = keepFiles.get(key);
      if (!keepEntry) {
        addFiles.push(srcEntry.path);
        addBytes += srcEntry.size || 0;
      } else if (keepEntry.size === srcEntry.size) {
        shared.push(srcEntry.path);
      } else {
        conflictFiles.push(srcEntry.path);
      }
    }
    let onlyInKeepCount = 0;
    for (const key of keepFiles.keys()) {
      if (!sourceFiles.has(key)) onlyInKeepCount++;
    }
    addFiles.sort((a, b) => collator.compare(a, b));
    conflictFiles.sort((a, b) => collator.compare(a, b));

    if (conflictFiles.length > 0) {
      return { keepId: keep.id, sourceId: source.id, kind: 'conflict', addFiles, addBytes, sharedCount: shared.length, conflictFiles, reason: `存在 ${conflictFiles.length} 个同名但大小不同的文件` };
    }
    if (keepFiles.size > 0 && addFiles.length === 0 && onlyInKeepCount === 0) {
      return { keepId: keep.id, sourceId: source.id, kind: 'exact', addFiles: [], addBytes: 0, sharedCount: shared.length, conflictFiles: [], reason: '除图标外文件内容完全一致' };
    }
    const keepAudioFormats = this._audioFormatSignature(keepFiles);
    const sourceAudioFormats = this._audioFormatSignature(sourceFiles);
    if (keepAudioFormats !== sourceAudioFormats) {
      return { keepId: keep.id, sourceId: source.id, kind: 'conflict', addFiles, addBytes, sharedCount: shared.length, conflictFiles: [], reason: '音频编码格式不同，请手动选择保留版本' };
    }
    if (shared.length === 0) {
      return { keepId: keep.id, sourceId: source.id, kind: 'conflict', addFiles, addBytes, sharedCount: 0, conflictFiles: [], reason: '目录结构无重合文件，请手动比对' };
    }
    const reason = addFiles.length > 0
      ? `零冲突，可从副本补齐 ${addFiles.length} 个文件`
      : '副本内容已完全包含在保留项中';
    return { keepId: keep.id, sourceId: source.id, kind: 'mergeable', addFiles, addBytes, sharedCount: shared.length, conflictFiles: [], reason };
  }

  _summarizeDuplicateWork(work) {
    const entries = this.entries.get(work.id);
    const files = entries ? entries.filter(entry => entry.type !== 'folder') : [];
    const subtitleCount = files.filter(entry => isSubtitleExtension(entry.extension)).length;
    const totalBytes = files.reduce((sum, entry) => sum + (entry.size || 0), 0);
    const root = this.state.roots.find(item => item.id === work.rootId);
    const playlistNames = this.state.playlists.filter(pl => pl.workIds.includes(work.id)).map(pl => pl.name);
    const isRoot = this.state.roots.some(item => canonical(item.path) === canonical(work.path));
    return {
      id: work.id,
      title: work.title,
      rjId: work.rjId,
      path: work.path,
      rootId: work.rootId,
      rootName: root?.name || '',
      coverUrl: this.publicWork(work).coverUrl,
      audioCount: work.audioCount || 0,
      videoCount: work.videoCount || 0,
      subtitleCount,
      formats: Array.isArray(work.formats) ? [...work.formats] : [],
      totalBytes,
      fileCount: files.length,
      modifiedAt: work.modifiedAt,
      addedAt: work.addedAt,
      metadataStatus: work.metadataStatus || 'local',
      favorite: Boolean(work.favorite),
      playlistNames,
      isPlaybackTarget: this.state.settings.playback?.workId === work.id,
      offline: !entries,
      isRoot,
    };
  }

  _scoreDuplicateKeeper(summary) {
    let score = 0;
    if (summary.favorite) score += 10000;
    if (summary.playlistNames.length > 0) score += 5000;
    if (summary.metadataStatus === 'synced') score += 2000;
    if (summary.isPlaybackTarget) score += 1500;
    if (!summary.offline) score += 500;
    if (!summary.isRoot) score += 100;
    return score;
  }

  _buildDuplicateGroups(includeIgnored = true) {
    const byRj = new Map();
    for (const work of this.state.works) {
      const code = typeof work.rjId === 'string' ? work.rjId.trim().toUpperCase() : '';
      if (!WORKNO_RE.test(code)) continue;
      if (!byRj.has(code)) byRj.set(code, []);
      byRj.get(code).push(work);
    }
    const ignoredSet = new Set(savedIgnoredRjIds(this.state.settings.ignoredDuplicateRjIds));
    const groups = [];
    const ignoredGroups = [];
    for (const [rjId, works] of byRj) {
      if (works.length < 2) continue;
      const ignored = ignoredSet.has(rjId);
      if (ignored && !includeIgnored) continue;
      const summaries = works.map(work => this._summarizeDuplicateWork(work));
      summaries.sort((a, b) => (
        this._scoreDuplicateKeeper(b) - this._scoreDuplicateKeeper(a)
        || b.fileCount - a.fileCount
        || b.totalBytes - a.totalBytes
        || Date.parse(a.addedAt || 0) - Date.parse(b.addedAt || 0)
        || a.id.localeCompare(b.id)
      ));
      const keeperWork = works.find(item => item.id === summaries[0].id);
      const pairs = summaries.slice(1).map(item => this._analyzeDuplicatePair(keeperWork, works.find(w => w.id === item.id)));
      const kind = pairs.some(pair => pair.kind === 'conflict')
        ? 'conflict'
        : pairs.some(pair => pair.kind === 'mergeable')
          ? 'mergeable'
          : 'exact';
      const group = { rjId, kind, recommendedKeepId: summaries[0].id, ignored, works: summaries, pairs };
      if (ignored) ignoredGroups.push(group);
      else groups.push(group);
    }
    const rank = { exact: 0, mergeable: 1, conflict: 2 };
    const sortGroups = list => list.sort((a, b) => rank[a.kind] - rank[b.kind] || a.rjId.localeCompare(b.rjId));
    sortGroups(groups);
    sortGroups(ignoredGroups);
    return { groups, ignoredGroups };
  }

  _getDuplicateGroupCount() {
    return this._buildDuplicateGroups(false).groups.length;
  }

  getDuplicates() {
    return this._buildDuplicateGroups(true);
  }

  previewDuplicateResolution(keepId, sourceId) {
    if (keepId === sourceId) throw new Error('保留项与副本不能相同。');
    const keep = this.work(keepId);
    const source = this.work(sourceId);
    const keepCode = typeof keep.rjId === 'string' ? keep.rjId.trim().toUpperCase() : '';
    const sourceCode = typeof source.rjId === 'string' ? source.rjId.trim().toUpperCase() : '';
    if (!WORKNO_RE.test(keepCode) || keepCode !== sourceCode) throw new Error('两部作品编号不一致，不能作为重复项处理。');
    return this._analyzeDuplicatePair(keep, source);
  }

  _migrateWorkRefs(source, keep) {
    if (source.favorite) keep.favorite = true;
    if (source.lastPlayedAt && (!keep.lastPlayedAt || Date.parse(source.lastPlayedAt) > Date.parse(keep.lastPlayedAt))) {
      keep.lastPlayedAt = source.lastPlayedAt;
    }
    for (const playlist of this.state.playlists) {
      if (playlist.workIds.includes(source.id)) {
        playlist.workIds = [...new Set(playlist.workIds.map(wid => (wid === source.id ? keep.id : wid)))];
        playlist.updatedAt = new Date().toISOString();
      }
    }
    if (this.state.settings.playback?.workId === source.id) {
      const keepEntries = this.entries.get(keep.id) || [];
      const trackPath = this.state.settings.playback.trackPath;
      if (keepEntries.some(entry => entry.type === 'audio' && entry.path === trackPath)) {
        this.state.settings.playback = { ...this.state.settings.playback, workId: keep.id };
      } else {
        this.state.settings.playback = null;
      }
    }
  }

  async _moveIncrementalFiles(sourceRoot, keepRoot, relPaths) {
    const movedRenames = [];
    const copiedDests = [];
    const createdDirs = [];
    const rollback = async () => {
      for (const file of copiedDests.reverse()) {
        await fsp.unlink(file).catch(() => {});
      }
      for (const item of movedRenames.reverse()) {
        await fsp.rename(item.destFile, item.srcFile).catch(() => {});
      }
      for (const dir of createdDirs.reverse()) {
        await fsp.rmdir(dir).catch(() => {});
      }
    };
    const ensureDirTracked = async dir => {
      const missing = [];
      let current = path.resolve(dir);
      const stop = path.resolve(keepRoot);
      while (canonical(current) !== canonical(stop) && within(stop, current)) {
        try {
          await fsp.lstat(current);
          break;
        } catch (err) {
          if (!err || err.code !== 'ENOENT') throw err;
          missing.push(current);
          current = path.dirname(current);
        }
      }
      for (const nextDir of missing.reverse()) {
        await fsp.mkdir(nextDir);
        createdDirs.push(nextDir);
      }
    };
    try {
      for (const rel of relPaths) {
        relativePath(rel);
        const srcFile = await safePath(sourceRoot, rel);
        const destFile = path.resolve(keepRoot, ...rel.split('/'));
        if (!within(keepRoot, destFile)) throw new Error('目标文件路径越界。');
        await ensureExistingPrefixPlain(path.dirname(destFile));
        const existing = await fsp.lstat(destFile).catch(err => {
          if (err && err.code === 'ENOENT') return null;
          throw err;
        });
        if (existing) throw new Error(`目标文件已存在，已取消合并：${rel}`);
        await ensureDirTracked(path.dirname(destFile));
        const srcStat = await fsp.lstat(srcFile);
        if (!srcStat.isFile()) throw new Error(`源路径不是普通文件：${rel}`);
        try {
          await fsp.rename(srcFile, destFile);
          movedRenames.push({ srcFile, destFile });
        } catch (error) {
          if (!error || error.code !== 'EXDEV') throw error;
          try {
            await fsp.copyFile(srcFile, destFile, fs.constants.COPYFILE_EXCL);
          } catch (copyErr) {
            if (copyErr && copyErr.code !== 'EEXIST') await fsp.unlink(destFile).catch(() => {});
            throw copyErr;
          }
          copiedDests.push(destFile);
          const destStat = await fsp.lstat(destFile);
          if (destStat.size !== srcStat.size) {
            throw new Error(`文件复制校验失败：${rel}`);
          }
        }
      }
      return rollback;
    } catch (error) {
      await rollback();
      throw error;
    }
  }

  async resolveDuplicate(payload = {}) {
    if (this.readOnly) throw new Error('只读音声库不允许写入。');
    const runTask = async () => {
      const action = payload?.action;
      if (action === 'ignore') {
        const rjId = typeof payload.rjId === 'string' ? payload.rjId.trim().toUpperCase() : '';
        if (!WORKNO_RE.test(rjId)) throw new Error('作品编号无效。');
        const current = new Set(savedIgnoredRjIds(this.state.settings.ignoredDuplicateRjIds));
        if (payload.ignored === false) current.delete(rjId);
        else current.add(rjId);
        this.state.settings.ignoredDuplicateRjIds = [...current];
        await this.persist();
        return { action: 'ignore', rjId, ignored: current.has(rjId), library: this.getLibrary(), duplicates: this.getDuplicates() };
      }
      if (action !== 'trash' && action !== 'merge') throw new Error('不支持的去重操作。');
      if ('migrateRefs' in payload && typeof payload.migrateRefs !== 'boolean') throw new Error('迁移选项无效。');
      if (!this.trashItem) throw new Error('当前环境不支持移入系统回收站。');
      const { keepId, sourceId, expectedKind } = payload;
      const shouldMigrate = payload.migrateRefs !== false;
      if (keepId === sourceId) throw new Error('保留项与副本不能相同。');
      const keep = this.work(keepId);
      const source = this.work(sourceId);
      const keepCode = typeof keep.rjId === 'string' ? keep.rjId.trim().toUpperCase() : '';
      const sourceCode = typeof source.rjId === 'string' ? source.rjId.trim().toUpperCase() : '';
      if (!WORKNO_RE.test(keepCode) || keepCode !== sourceCode) throw new Error('两部作品编号不一致，不能作为重复项处理。');
      if (this.state.roots.some(item => canonical(item.path) === canonical(source.path))) {
        throw new Error('此作品直接位于音声库根目录，为保护目录结构，请先在文件夹中手动处理。');
      }
      if (canonical(keep.path) === canonical(source.path) || within(keep.path, source.path) || within(source.path, keep.path)) {
        throw new Error('两个目录存在包含关系，不支持自动合并或清理。');
      }
      if (this.state.roots.some(item => within(source.path, item.path))
        || this.state.works.some(item => item.id !== source.id && within(source.path, item.path))) {
        throw new Error('副本目录包含其他根目录或作品目录，已取消清理。');
      }
      const sourceRoot = this.state.roots.find(item => item.id === source.rootId);
      if (!sourceRoot || !within(sourceRoot.path, source.path)) {
        throw new Error('副本不在已登记的音声库目录中。');
      }
      await ensureDirectoryPlain(source.path);
      await ensureDirectoryPlain(keep.path);

      let mergedCount = 0;
      let rollbackMerge = null;
      const analysis = (action === 'merge' || expectedKind) ? this._analyzeDuplicatePair(keep, source) : null;
      if (expectedKind && analysis.kind !== expectedKind) {
        throw new Error(`副本状态已变化（当前为 ${analysis.kind}），请刷新后重试。`);
      }
      if (action === 'merge') {
        if (analysis.kind === 'conflict') throw new Error(`存在冲突，不能自动增量合并：${analysis.reason}`);
        if (analysis.addFiles.length > 0) {
          rollbackMerge = await this._moveIncrementalFiles(source.path, keep.path, analysis.addFiles);
          mergedCount = analysis.addFiles.length;
        }
      }

      const savedPlayback = this.state.settings.playback ? { ...this.state.settings.playback } : null;
      try {
        await this.trashItem(source.path);
      } catch (err) {
        if (rollbackMerge) {
          await rollbackMerge().catch(async () => {
            await this._performRescan().catch(() => {});
          });
        }
        throw err;
      }
      if (action === 'merge' && mergedCount > 0) {
        await this._performRescan();
      }
      const liveKeep = this.state.works.find(item => item.id === keepId);
      if (shouldMigrate && liveKeep) {
        if (!this.state.settings.playback && savedPlayback?.workId === sourceId) {
          this.state.settings.playback = savedPlayback;
        }
        this._migrateWorkRefs(source, liveKeep);
      }
      this.state.works = this.state.works.filter(item => item.id !== sourceId);
      this.entries.delete(sourceId);
      if (this.state.settings.playback?.workId === sourceId) {
        this.state.settings.playback = null;
      }
      this.state.scanId = crypto.randomUUID();
      await this.persist();
      return { action, keepId, sourceId, mergedCount, library: this.getLibrary(), duplicates: this.getDuplicates() };
    };
    this.scanQueue = this.scanQueue.catch(() => {}).then(runTask);
    return this.scanQueue;
  }

  async organizeWork(id, options = {}) {
    if (this.readOnly) throw new Error('只读音声库不允许写入。');
    const runTask = async () => {
      const res = await this._organizeWorkUnlocked(id, options);
      const { _needsPersist, _persistedPathChange, ...publicRes } = res;
      return publicRes;
    };
    this.scanQueue = this.scanQueue.catch(() => {}).then(runTask);
    return this.scanQueue;
  }

  async _organizeWorkUnlocked(id, options = {}, internal = {}) {
    if (this.readOnly) throw new Error('只读音声库不允许写入。');
    const org = this._resolveOrganizerConfig(options.config);
    const doRename = options.rename !== undefined ? Boolean(options.rename) : true;
    const doIcon = options.folderIcon !== undefined ? Boolean(options.folderIcon) : Boolean(org.makeFolderIcon);
    const forceIcon = Boolean(options.forceIcon);
    const deferPersist = Boolean(internal.deferPersist);
    const work = this.work(id);
    const previousId = work.id;
    const plan = this._computeTargetForWork(work, org, doRename);

    let opResult = { changed: false, targetPath: work.path, linked: false };
    let persistedPathChange = false;
    if (doRename) {
      const destArg = org.mode === 'LINK' ? plan.linkContainer : plan.targetPath;
      opResult = await applyFolderOperation({ srcPath: work.path, destPath: destArg, mode: org.mode });
    }

    if (doRename && (org.mode === 'RENAME' || org.mode === 'MOVE') && opResult.changed) {
      const oldPath = work.path;
      const newPath = opResult.targetPath;
      const newId = idFor(newPath);
      const exactRoot = this.state.roots.find(root => canonical(root.path) === canonical(oldPath));
      if (exactRoot) {
        if (org.mode === 'RENAME') {
          exactRoot.path = newPath;
          exactRoot.name = path.basename(newPath) || newPath;
          exactRoot.id = idFor(newPath);
        } else if (org.mode === 'MOVE') {
          this.state.roots = this.state.roots.filter(root => root !== exactRoot);
        }
      }
      const existingRoot = this.state.roots.find(root => within(root.path, newPath));
      if (existingRoot) {
        work.rootId = existingRoot.id;
      } else if (org.mode === 'MOVE' && org.moveRoot && within(org.moveRoot, newPath)) {
        const resolvedMoveRoot = path.resolve(org.moveRoot);
        const moveRootId = idFor(resolvedMoveRoot);
        if (!this.state.roots.some(root => root.id === moveRootId)) {
          this.state.roots.push({
            id: moveRootId,
            path: resolvedMoveRoot,
            name: path.basename(resolvedMoveRoot) || resolvedMoveRoot,
            addedAt: new Date().toISOString(),
          });
        }
        work.rootId = moveRootId;
      }
      work.path = newPath;
      if (newId !== previousId) {
        work.id = newId;
        const oldEntries = this.entries.get(previousId) || [];
        this.entries.delete(previousId);
        this.entries.set(newId, oldEntries.map(entry => ({
          ...entry,
          url: ['audio', 'video', 'image'].includes(entry.type) ? mediaUrl(newId, entry.path) : null,
        })));
        for (const playlist of this.state.playlists) {
          if (playlist.workIds.includes(previousId)) {
            playlist.workIds = [...new Set(playlist.workIds.map(wid => (wid === previousId ? newId : wid)))];
            playlist.updatedAt = new Date().toISOString();
          }
        }
        if (this.state.settings.playback?.workId === previousId) {
          this.state.settings.playback.workId = newId;
        }
        const fpCache = await this._loadFingerprintCache();
        const prevLower = previousId.toLowerCase();
        const nextLower = newId.toLowerCase();
        if (fpCache.active[prevLower]) {
          fpCache.active[nextLower] = { ...fpCache.active[prevLower], id: nextLower, updatedAt: new Date().toISOString() };
          delete fpCache.active[prevLower];
        }
        delete fpCache.vanished[prevLower];
        delete fpCache.vanished[nextLower];
        await this._persistFingerprintCache().catch(() => {});
      }
      // 磁盘目录已实际变更，先更新 scanId 并持久化新索引再写入文件夹图标，防止后续图标解码失败造成状态撕裂。
      this.state.scanId = crypto.randomUUID();
      await this.persist();
      persistedPathChange = true;
    }

    let iconWritten = false;
    let sigUpdated = false;
    if (doIcon) {
      const coverInfo = await this._coverSourceInfo(work);
      if (coverInfo) {
        const expectedSig = this._folderIconSignature(work, coverInfo, org);
        const iconState = expectedSig && !forceIcon
          ? await inspectFolderIconState({ workDir: work.path, workno: work.rjId, removeJpgFile: org.removeJpgFile })
          : { exists: false };
        const isLegacyNoSig = work._folderIconSig === undefined;
        const canSkipIcon = Boolean(expectedSig && !forceIcon && iconState.exists && (isLegacyNoSig || work._folderIconSig === expectedSig));
        if (canSkipIcon) {
          if (isLegacyNoSig) {
            work._folderIconSig = expectedSig;
            sigUpdated = true;
          }
        } else {
          const coverBytes = await fsp.readFile(coverInfo.file).catch(() => null);
          if (coverBytes) {
            await applyFolderIcon({
              workDir: work.path,
              workno: work.rjId,
              coverBytes,
              removeJpgFile: org.removeJpgFile,
              createSquarePng: this.createSquareIconPng,
              setWinAttributes: this.setWinAttributes,
            });
            work._folderIconSig = expectedSig;
            iconWritten = true;
            sigUpdated = true;
          }
        }
      }
    }

    if (iconWritten) this.state.scanId = crypto.randomUUID();
    const needsPersist = iconWritten || sigUpdated;
    if (needsPersist && !deferPersist) await this.persist();
    return {
      work: this.publicWork(work),
      previousId,
      renamed: Boolean(opResult.changed && org.mode !== 'LINK'),
      linked: Boolean(opResult.linked && opResult.changed),
      iconWritten,
      targetPath: org.mode === 'LINK' ? opResult.targetPath : work.path,
      _needsPersist: needsPersist,
      _persistedPathChange: persistedPathChange,
    };
  }

  async batchOrganize(workIds = null, options = {}, onProgress = () => {}) {
    if (this.batchOrganizeRunning) throw new Error('批量整理正在进行。');
    this.batchOrganizeRunning = true;
    const runBatch = async () => {
      const ids = Array.isArray(workIds) ? [...workIds] : this.state.works.map(w => w.id);
      const result = { total: ids.length, renamed: 0, linked: 0, iconWritten: 0, skipped: 0, failed: 0, failures: [], idMap: {} };
      let processed = 0;
      let pendingPersist = false;
      try {
        for (const id of ids) {
          const work = this.state.works.find(item => item.id === id);
          if (!work || !work.rjId || !WORKNO_RE.test(work.rjId)) {
            result.skipped++;
          } else {
            try {
              const single = await this._organizeWorkUnlocked(work.id, options, { deferPersist: true });
              if (single._persistedPathChange) pendingPersist = false;
              if (single._needsPersist) pendingPersist = true;
              result.idMap[id] = single.work.id;
              if (single.renamed) result.renamed++;
              if (single.linked) result.linked++;
              if (single.iconWritten) result.iconWritten++;
              if (!single.renamed && !single.linked && !single.iconWritten) result.skipped++;
            } catch (error) {
              if (error && error.code === 'EEXIST') {
                result.skipped++;
                result.failures.push(`${work.title}：${error.message}`);
              } else {
                result.failed++;
                result.failures.push(`${work.title}：${error.message}`);
              }
            }
          }
          processed++;
          try {
            onProgress({ processed, total: result.total, renamed: result.renamed, iconWritten: result.iconWritten, skipped: result.skipped, failed: result.failed });
          } catch { /* ignore */ }
        }
      } finally {
        if (pendingPersist) await this.persist();
      }
      return result;
    };
    try {
      this.scanQueue = this.scanQueue.catch(() => {}).then(runBatch);
      return await this.scanQueue;
    } finally {
      this.batchOrganizeRunning = false;
    }
  }
}

function dlsiteUrl(rjId) {
  if (typeof rjId !== 'string' || !/^(?:RJ|BJ|VJ)\d{6,10}$/i.test(rjId)) throw new Error('DLsite 作品编号无效。');
  return `https://www.dlsite.com/maniax/work/=/product_id/${rjId.toUpperCase()}.html`;
}
function trustedUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || !/(^|\.)dlsite\.(com|jp)$/i.test(url.hostname)) throw new Error('只允许读取 DLsite 官方资料和图片。');
  return url.href;
}
async function fetchBytes(fetcher, value, limit) {
  let url = trustedUrl(value);
  const signal = AbortSignal.timeout(12000);
  for (let redirect = 0; redirect <= 3; redirect++) {
    const response = await fetcher(url, { redirect: 'manual', signal, headers: { Accept: 'application/json, image/*;q=0.9, */*;q=0.1' } });
    if ([301, 302, 303, 307, 308].includes(response.status)) { await response.body?.cancel(); url = trustedUrl(new URL(response.headers.get('location'), url).href); continue; }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`); }
    if (Number(response.headers.get('content-length')) > limit) { await response.body?.cancel(); throw new Error('资料超过大小限制'); }
    if (!response.body) return Buffer.alloc(0);
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    try {
      while (true) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        length += chunk.length;
        if (length > limit) throw new Error('资料超过大小限制');
        chunks.push(Buffer.from(chunk));
      }
    } catch (error) { await reader.cancel(); throw error; }
    finally { reader.releaseLock(); }
    return Buffer.concat(chunks);
  }
  throw new Error('资料重定向过多');
}
function extractErrorChain(error) {
  let code = '';
  let causeMessage = '';
  const seen = new Set();
  let cur = error;
  for (let depth = 0; cur && typeof cur === 'object' && !seen.has(cur) && depth < 6; depth++, cur = cur.cause) {
    seen.add(cur);
    if (!code && typeof cur.code === 'string' && cur.code.trim()) code = cur.code.trim();
    if (depth > 0 && typeof cur.message === 'string' && cur.message.trim()) causeMessage = cur.message.trim();
  }
  return { code, causeMessage };
}

function describeMetadataError(error) {
  if (!error) return '未知错误';
  const chain = extractErrorChain(error);
  const rawCode = chain.code;
  const rawMsg = String(chain.causeMessage || error?.message || error || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  const codeTag = rawCode ? ` (${rawCode})` : '';

  if (
    error?.name === 'TimeoutError'
    || error?.name === 'AbortError'
    || rawCode === 'UND_ERR_CONNECT_TIMEOUT'
    || rawCode === 'ETIMEDOUT'
    || /ERR_CONNECTION_TIMED_OUT|ERR_TIMED_OUT|timed out/i.test(rawMsg)
  ) {
    const netCode = rawCode || (/ERR_[A-Z0-9_]+/.exec(rawMsg)?.[0] || '');
    return `请求已超时${netCode ? ` (${netCode})` : ''}，请检查网络或系统代理设置`;
  }
  if (/ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED|ERR_NO_SUPPORTED_PROXIES/i.test(rawMsg) || rawCode === 'ERR_PROXY_CONNECTION_FAILED') {
    const netCode = rawCode || (/ERR_[A-Z0-9_]+/.exec(rawMsg)?.[0] || '');
    return `代理服务器连接失败${netCode ? ` (${netCode})` : ''}，请检查系统代理或 VPN 是否正常运行`;
  }
  if (rawCode === 'ENOTFOUND' || rawCode === 'EAI_AGAIN' || /ERR_NAME_NOT_RESOLVED/i.test(rawMsg)) {
    const netCode = rawCode || (/ERR_[A-Z0-9_]+/.exec(rawMsg)?.[0] || '');
    return `域名解析失败${netCode ? ` (${netCode})` : ''}，请检查 DNS 或网络连接`;
  }
  if (rawCode === 'ECONNREFUSED' || rawCode === 'ECONNRESET' || /ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_INTERNET_DISCONNECTED/i.test(rawMsg)) {
    const netCode = rawCode || (/ERR_[A-Z0-9_]+/.exec(rawMsg)?.[0] || '');
    return `网络连接失败${netCode ? ` (${netCode})` : ''}，请检查网络或本地代理状态`;
  }
  if (/^(?:CERT_|UNABLE_TO_VERIFY|DEPTH_ZERO_SELF_SIGNED)/i.test(rawCode) || /ERR_CERT_|ERR_SSL_/i.test(rawMsg)) {
    const netCode = rawCode || (/ERR_[A-Z0-9_]+/.exec(rawMsg)?.[0] || '');
    return `HTTPS 证书或 TLS 握手失败${netCode ? ` (${netCode})` : ''}`;
  }
  const httpMatch = /^HTTP (\d{3})$/.exec(error?.message || '');
  if (httpMatch) {
    const status = Number(httpMatch[1]);
    if (status === 403) return 'DLsite 拒绝访问 (HTTP 403)';
    if (status === 404) return '作品或接口不存在 (HTTP 404)';
    if (status === 429) return '请求过于频繁被限流 (HTTP 429)';
    if (status >= 500) return `DLsite 服务器异常 (HTTP ${status})`;
    return `HTTP ${status}`;
  }
  if (rawMsg === '未找到作品资料') {
    return 'DLsite 未返回该作品资料（可能已下架、地区受限或编号不存在）';
  }
  if (error instanceof SyntaxError || /JSON/i.test(rawMsg)) {
    return 'DLsite 返回内容不是有效 JSON（可能被拦截页或验证页替代）';
  }
  const combined = rawCode && !rawMsg.includes(rawCode) ? `${rawMsg}${codeTag}` : rawMsg;
  return sanitizeDiagnosticText(combined || '未知错误', 200) || '未知错误';
}

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

function safeResponseHeaders(rawHeaders) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(rawHeaders || {})) {
    if (!key || key.startsWith(':')) continue;
    const values = Array.isArray(value) ? value : value === undefined ? [] : [value];
    for (const item of values) {
      try {
        headers.append(key, String(item));
      } catch { /* 忽略非法响应头 */ }
    }
  }
  return headers;
}

function createElectronFetch(netApi) {
  if (!netApi || typeof netApi.request !== 'function') {
    throw new TypeError('Electron net.request 不可用。');
  }
  return (url, init = {}) => new Promise((resolve, reject) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(String(url));
    } catch {
      reject(new TypeError('请求 URL 无效。'));
      return;
    }
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      reject(new TypeError('仅支持 HTTP/HTTPS 网络请求。'));
      return;
    }
    const signal = init?.signal;
    if (signal?.aborted) {
      reject(signal.reason || new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }
    const redirectMode = init?.redirect === 'manual' ? 'manual' : init?.redirect === 'error' ? 'error' : 'follow';
    let req;
    try {
      req = netApi.request({
        url: parsedUrl.href,
        method: init?.method || 'GET',
        redirect: redirectMode === 'follow' ? 'follow' : 'manual',
      });
    } catch (error) {
      reject(error);
      return;
    }

    let settled = false;
    let streamDone = false;
    let streamController = null;
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const abortError = () => signal?.reason || new DOMException('The operation was aborted.', 'AbortError');
    const safeAbortRequest = () => {
      try { req.abort(); } catch { /* ignore */ }
    };
    const failPending = err => {
      if (settled) return;
      settled = true;
      cleanup();
      safeAbortRequest();
      reject(err);
    };
    const failStream = err => {
      if (streamDone) return;
      streamDone = true;
      cleanup();
      if (streamController) {
        try { streamController.error(err); } catch { /* ignore */ }
      }
    };
    const onAbort = () => {
      const reason = abortError();
      safeAbortRequest();
      if (!settled) {
        settled = true;
        cleanup();
        reject(reason);
      } else {
        failStream(reason);
      }
    };

    try {
      if (init?.headers) {
        new Headers(init.headers).forEach((value, key) => {
          req.setHeader(key, value);
        });
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    } catch (error) {
      failPending(error);
      return;
    }

    req.on('redirect', (statusCode, _method, redirectUrl, responseHeaders) => {
      if (redirectMode === 'error') {
        failPending(new TypeError('请求发生意外重定向。'));
        return;
      }
      if (redirectMode === 'manual') {
        if (settled) {
          safeAbortRequest();
          return;
        }
        try {
          const status = Number.isInteger(statusCode) && statusCode >= 300 && statusCode <= 399 ? statusCode : 302;
          const headers = safeResponseHeaders(responseHeaders);
          if (redirectUrl && !headers.has('location')) {
            try { headers.set('location', String(redirectUrl)); } catch { /* ignore */ }
          }
          const response = new Response(null, { status, headers });
          settled = true;
          cleanup();
          resolve(response);
          safeAbortRequest();
        } catch (error) {
          failPending(error);
        }
      } else {
        try { req.followRedirect(); } catch (error) { failPending(error); }
      }
    });

    req.on('response', res => {
      if (settled) {
        safeAbortRequest();
        return;
      }
      try {
        const rawStatus = Number(res.statusCode);
        if (!Number.isInteger(rawStatus) || rawStatus < 200 || rawStatus > 599) {
          failPending(new Error(`HTTP ${Number.isFinite(rawStatus) ? rawStatus : 502}`));
          return;
        }
        const headers = safeResponseHeaders(res.headers);
        if (NULL_BODY_STATUSES.has(rawStatus)) {
          res.on('data', () => {});
          res.on('error', () => {});
          const response = new Response(null, { status: rawStatus, headers });
          settled = true;
          cleanup();
          resolve(response);
          return;
        }
        const stream = new ReadableStream({
          start(controller) {
            streamController = controller;
            res.on('data', chunk => {
              if (streamDone) return;
              try {
                controller.enqueue(chunk);
              } catch (err) {
                safeAbortRequest();
                failStream(err);
              }
            });
            res.on('end', () => {
              if (streamDone) return;
              streamDone = true;
              cleanup();
              try { controller.close(); } catch { /* ignore */ }
            });
            res.on('aborted', () => {
              const err = signal?.aborted
                ? abortError()
                : Object.assign(new Error('连接在传输过程中意外中断 (ECONNRESET)'), { code: 'ECONNRESET' });
              failStream(err);
            });
            res.on('error', err => failStream(err));
            res.on('close', () => {
              if (!streamDone) {
                failStream(Object.assign(new Error('连接意外关闭 (ECONNRESET)'), { code: 'ECONNRESET' }));
              }
            });
          },
          cancel() {
            streamDone = true;
            cleanup();
            safeAbortRequest();
          },
        });
        const response = new Response(stream, { status: rawStatus, headers });
        settled = true;
        resolve(response);
      } catch (error) {
        failPending(error);
      }
    });

    req.on('error', err => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      } else {
        failStream(err);
      }
    });

    try {
      req.end();
    } catch (error) {
      failPending(error);
    }
  });
}

function formatMetadataAttempts(attempts) {
  if (!Array.isArray(attempts) || !attempts.length) return '';
  const uniqueDetails = [...new Set(attempts.map(item => item?.detail).filter(Boolean))];
  if (uniqueDetails.length <= 1) return uniqueDetails[0] || '';
  return attempts
    .map(item => {
      const label = item?.url?.includes('product.json') ? 'product.json' : item?.url?.includes('info/ajax') ? 'info/ajax' : '接口';
      return `${label}: ${item?.detail || '失败'}`;
    })
    .join('；');
}

function parseProduct(data, rjId) {
  if (!data || typeof data !== 'object') return null;
  if (Array.isArray(data)) return data.find(item => item && (item.product_id || item.workno) === rjId) || data.find(item => item && !item.product_id && !item.workno) || null;
  const product = data[rjId] || data;
  return (product.product_id || product.workno) && (product.product_id || product.workno) !== rjId ? null : product;
}
function plain(value) { return String(value || '').replace(/<br\s*\/?\s*>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim(); }
function normalizedTitle(value) { return plain(value).normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('ja-JP'); }
function names(value) { return (Array.isArray(value) ? value : value ? [value] : []).map(item => plain(typeof item === 'string' ? item : item?.name || item?.genre_name || item?.label || '')).filter(Boolean).slice(0, 100); }
function imageExtension(bytes) {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return '.jpg';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return '.png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return '.webp';
  if (/^GIF8[79]a/.test(bytes.toString('ascii', 0, 6))) return '.gif';
  if (bytes.toString('ascii', 0, 2) === 'BM') return '.bmp';
  if (bytes.toString('ascii', 4, 8) === 'ftyp' && /avif|avis/.test(bytes.toString('ascii', 8, 32))) return '.avif';
  return null;
}

module.exports = { LibraryStore, atomicReplaceFile, AUDIO, VIDEO, IMAGE, TEXT, SUBTITLE, DEFAULT_SETTINGS, DEFAULT_ORGANIZER, DEFAULT_DESKTOP_LYRICS, sanitizeDesktopLyrics, DEFAULT_LIVE_ASR_SETTINGS, sanitizeLiveAsrSettings, LOCALES, dlsiteUrl, extractId, mediaUrl, safePath, within, trustedUrl, parseProduct, parseFolderName, compileWorkName, createElectronFetch, describeMetadataError, formatMetadataAttempts };
