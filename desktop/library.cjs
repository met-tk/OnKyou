'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { SUBTITLE, isSubtitleExtension, decodeTextBuffer, parseSubtitle, matchSubtitles } = require('./subtitles.cjs');

const AUDIO = new Set(['.mp3', '.wav', '.flac', '.m4a', '.ogg', '.opus', '.aac', '.wma']);
const VIDEO = new Set(['.mp4']);
const IMAGE = new Set(['.jpg', '.jpeg', '.jfif', '.png', '.webp', '.gif', '.bmp', '.avif']);
const TEXT = new Set(['.txt', '.lrc', '.cue', '.json', '.md', '.vtt', '.srt', '.ass', '.ssa']);
const IGNORED = new Set(['node_modules', '$recycle.bin', 'system volume information', '__macosx', 'cache', 'temp']);
const MIME = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.aac': 'audio/aac', '.wma': 'audio/x-ms-wma', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.jfif': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif' };
const THEMES = new Set(['dark-pink', 'dark-blue', 'dark-green', 'light-pink', 'light-blue', 'light-ivory']);
const DEFAULT_SETTINGS = { volume: 0.75, playbackRate: 1, repeat: 'off', shuffle: false, playback: null, theme: 'dark-pink', libraryZoom: 1, backgroundSync: false, lanHost: 'auto' };
const savedTheme = value => value === 'dark' ? 'dark-green' : value === 'light' ? 'light-ivory' : THEMES.has(value) ? value : DEFAULT_SETTINGS.theme;
const savedZoom = value => Number.isFinite(value) && value >= 0.6 && value <= 1.6 ? Math.round(value * 100) / 100 : DEFAULT_SETTINGS.libraryZoom;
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
const extractId = value => value.match(/(?:^|[^a-z0-9])((?:RJ|BJ|VJ)\d{6,10})(?=$|[^\d])/i)?.[1].toUpperCase() || null;
function parseFolderName(value) {
  const rjId = extractId(value);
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
  } else if (rjId) title = title.replace(new RegExp(rjId, 'i'), '').trim();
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
        if (IGNORED.has(child.name.toLowerCase()) || skipped.has(canonical(absolute))) continue;
        entries.push({ path: rel, name: child.name, parent: relative, type: 'folder', size: 0, extension: '', url: null });
        await visit(absolute, rel);
      } else if (child.isFile()) {
        const stat = await fsp.lstat(absolute).catch(() => null);
        if (!stat || stat.isSymbolicLink()) continue;
        const extension = path.extname(child.name).toLowerCase();
        entries.push({ path: rel, name: child.name, parent: relative, type: AUDIO.has(extension) ? 'audio' : VIDEO.has(extension) ? 'video' : IMAGE.has(extension) ? 'image' : TEXT.has(extension) ? 'text' : 'file', size: stat.size, extension, url: null });
      }
    }
  };
  await visit(base);
  return entries;
}

function mediaUrl(workId, relative) { return `oto-media://work/${workId}/${relative.split('/').map(encodeURIComponent).join('/')}`; }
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

class LibraryStore {
  constructor(dataDir, options = {}) {
    this.dataDir = path.resolve(dataDir);
    this.stateFile = path.join(this.dataDir, 'library.json');
    this.fetch = options.fetch || globalThis.fetch;
    this.createThumbnail = options.createThumbnail;
    this.readOnly = Boolean(options.readOnly);
    this.thumbnailJobs = new Map();
    this.thumbnailQueue = Promise.resolve();
    this.state = { version: 1, roots: [], works: [], playlists: [], settings: structuredClone(DEFAULT_SETTINGS), warnings: [] };
    this.entries = new Map();
    this.writeQueue = Promise.resolve();
    this.scanQueue = Promise.resolve();
  }

  _applySavedState(saved) {
    if (!saved || !Array.isArray(saved.roots) || !Array.isArray(saved.works)) throw new Error('invalid data');
    this.state = {
      ...this.state,
      ...saved,
      playlists: savedPlaylists(saved.playlists),
      settings: {
        ...DEFAULT_SETTINGS,
        ...saved.settings,
        theme: savedTheme(saved.settings?.theme),
        libraryZoom: savedZoom(saved.settings?.libraryZoom),
        backgroundSync: Boolean(saved.settings?.backgroundSync),
        lanHost: savedLanHost(saved.settings?.lanHost),
      },
      warnings: [],
    };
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
    const content = JSON.stringify(this.state, null, 2);
    const write = async () => {
      await fsp.mkdir(this.dataDir, { recursive: true });
      const temporary = `${this.stateFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      try {
        await fsp.writeFile(temporary, content, 'utf8');
        await fsp.rename(temporary, this.stateFile);
      } finally {
        await fsp.rm(temporary, { force: true }).catch(() => {});
      }
    };
    this.writeQueue = this.writeQueue.catch(() => {}).then(write);
    return this.writeQueue;
  }

  publicWork(work) {
    const copy = Object.fromEntries(Object.entries(work).filter(([key]) => !key.startsWith('_')));
    copy.coverUrl = work._coverOverride || work._remoteCover ? `oto-media://cover/${work.id}?v=${work._coverVersion || 0}&thumb=1` : work._localCover ? `${mediaUrl(work.id, work._localCover)}?thumb=1` : null;
    return copy;
  }

  getLibrary() { return structuredClone({ roots: this.state.roots, works: this.state.works.map(work => this.publicWork(work)), playlists: this.state.playlists, settings: this.state.settings, warnings: this.state.warnings }); }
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

  async addWorkToPlaylist(id, workId) {
    const playlist = this.playlist(id);
    this.work(workId);
    if (!playlist.workIds.includes(workId)) {
      if (playlist.workIds.length >= MAX_PLAYLIST_WORKS) throw new Error(`单个播放列表最多收录 ${MAX_PLAYLIST_WORKS} 部作品。`);
      playlist.workIds.push(workId);
      playlist.updatedAt = new Date().toISOString();
      await this.persist();
    }
    return this.getLibrary();
  }

  async removeWorkFromPlaylist(id, workId) {
    const playlist = this.playlist(id);
    if (typeof workId !== 'string' || !/^[0-9a-f]{24}$/i.test(workId)) throw new Error('作品索引无效。');
    if (playlist.workIds.includes(workId)) {
      playlist.workIds = playlist.workIds.filter(item => item !== workId);
      playlist.updatedAt = new Date().toISOString();
      await this.persist();
    }
    return this.getLibrary();
  }

  async addRoot(folder) {
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('请选择有效的绝对文件夹路径。');
    folder = path.resolve(folder);
    await safePath(folder);
    if (!(await fsp.stat(folder)).isDirectory()) throw new Error('请选择文件夹。');
    if (this.state.roots.some(root => canonical(root.path) === canonical(folder))) return this.getLibrary();
    this.state.roots.push({ id: idFor(folder), path: folder, name: path.basename(folder) || folder, addedAt: new Date().toISOString() });
    return this.rescan();
  }

  async removeRoot(id) {
    this.state.roots = this.state.roots.filter(root => root.id !== id);
    // 只更新索引，绝不操作作品源文件。
    return this.rescan();
  }

  async _performRescan() {
    const previous = new Map(this.state.works.map(work => [work.id, work]));
    const works = [];
    const allEntries = new Map();
    const seenMedia = new Set();
    const warnings = this.state.warnings.filter(message => message.includes('原文件副本'));
    for (const root of this.state.roots) {
      delete root.error;
      let entries;
      const previousRootPaths = this.state.roots.slice(0, this.state.roots.indexOf(root)).map(item => item.path).filter(previousPath => canonical(previousPath) !== canonical(root.path) && within(root.path, previousPath));
      try { entries = await walk(root.path, warnings, [this.dataDir, ...previousRootPaths]); }
      catch (error) {
        root.error = error.message;
        warnings.push(`${root.name}：${error.message}`);
        // 离线磁盘保留收藏和播放记录，重新接入后可继续扫描。
        for (const work of previous.values()) if (work.rootId === root.id && !works.some(item => item.id === work.id)) works.push(work);
        continue;
      }
      const groups = new Map();
      const rootId = extractId(path.basename(root.path));
      const mediaEntries = entries.filter(entry => entry.type === 'audio' || entry.type === 'video');
      const formatFoldersOnly = mediaEntries.length > 0 && mediaEntries.every(entry => /^(wav|mp3|flac|m4a|ogg|opus|aac|wma|mp4|audio|tracks|video|音声|音源|视频|映像)$/i.test(entry.path.split('/')[0]));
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
        const work = { id, rootId: root.id, path: workPath, title: old?._titleOverride || old?.metadataStatus === 'synced' ? old.title : local.title, rjId, circle: old?.circle || local.circle, cvs: old?.cvs?.length ? old.cvs : local.cvs, tags: old?.tags || [], description: old?.description || '', coverUrl: null, audioCount: media.filter(entry => entry.type === 'audio').length, videoCount: media.filter(entry => entry.type === 'video').length, formats: [...new Set(media.map(entry => entry.extension.slice(1).toUpperCase()))].sort(), addedAt: old?.addedAt || now, modifiedAt: stat.mtime.toISOString(), favorite: old?.favorite || false, metadataStatus: old?.metadataStatus || 'local', ...(old?.lastPlayedAt ? { lastPlayedAt: old.lastPlayedAt } : {}), _localCover: chooseCover(files, rjId), _coverOverride: old?._coverOverride, _remoteCover: old?._remoteCover, _coverVersion: old?._coverVersion, _titleOverride: old?._titleOverride, _rjOverride: old?._rjOverride };
        works.push(work);
        allEntries.set(id, files);
      }
    }
    works.sort((a, b) => collator.compare(a.title, b.title));
    // 扫描大目录时仍可收藏/播放，发布新索引前保留这段时间内的用户更新。
    const liveWorks = new Map(this.state.works.map(work => [work.id, work]));
    const preservedFields = ['favorite', 'lastPlayedAt', 'metadataStatus', '_coverOverride', '_remoteCover', '_coverVersion', '_titleOverride', '_rjOverride'];
    for (const work of works) {
      const live = liveWorks.get(work.id);
      if (live) {
        for (const field of preservedFields) if (field in live) work[field] = live[field];
        if (live._titleOverride || live.metadataStatus === 'synced') work.title = live.title;
        if (live._rjOverride) work.rjId = live.rjId;
        if (live.metadataStatus === 'synced') for (const field of ['circle', 'cvs', 'tags', 'description']) work[field] = live[field];
      }
    }
    this.state.works = works;
    this.state.warnings = [...new Set(warnings)];
    this.entries = allEntries;
    if (this.state.settings.playback && !works.some(work => work.id === this.state.settings.playback.workId)) this.state.settings.playback = null;
  }

  rescan() {
    const scan = async () => {
      await this._performRescan();
      if (!this.readOnly) await this.persist();
      return this.getLibrary();
    };
    this.scanQueue = this.scanQueue.catch(() => {}).then(scan);
    return this.scanQueue;
  }

  reloadFromDisk() {
    const reload = async () => {
      let loaded = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const saved = JSON.parse(await fsp.readFile(this.stateFile, 'utf8'));
          this._applySavedState(saved);
          loaded = true;
          break;
        } catch (error) {
          if (error.code === 'ENOENT') {
            this.state = { version: 1, roots: [], works: [], playlists: [], settings: structuredClone(DEFAULT_SETTINGS), warnings: [] };
            this.entries = new Map();
            return this.getLibrary();
          }
          if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 80));
        }
      }
      if (loaded) await this._performRescan();
      return this.getLibrary();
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
    await this.registeredPath(id, trackPath, ['audio']);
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
      if (work.rjId !== value) { work._remoteCover = null; work.metadataStatus = 'local'; }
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
    await this.persist();
    return this.publicWork(work);
  }

  async resolveMedia(rawUrl) {
    const url = new URL(rawUrl);
    if (url.protocol !== 'oto-media:' || url.username || url.password || url.port) throw new Error('无效媒体地址。');
    const segments = url.pathname.slice(1).split('/').map(segment => {
      const decoded = decodeURIComponent(segment);
      if (!decoded || decoded === '.' || decoded === '..' || /[\\/\0:]/.test(decoded)) throw new Error('无效媒体路径。');
      return decoded;
    });
    const id = segments.shift();
    if (url.hostname === 'work') return this.registeredPath(id, segments.join('/'), ['audio', 'video', 'image']);
    if (url.hostname === 'cover' && segments.length === 0) {
      const work = this.work(id);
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
          await fsp.rename(temporary, destination);
        } finally { await fsp.rm(temporary, { force: true }).catch(() => {}); }
        return { file: destination, key };
      });
      this.thumbnailQueue = job.catch(() => {});
      this.thumbnailJobs.set(jobKey, job);
    }
    try { return await job; }
    finally { if (this.thumbnailJobs.get(jobKey) === job) this.thumbnailJobs.delete(jobKey); }
  }

  async mediaResponse(request) {
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
    try {
      const requestUrl = new URL(request.url);
      let file = await this.resolveMedia(request.url);
      let stat = await fsp.stat(file);
      if (!stat.isFile()) throw new Error('媒体文件已失效。');
      let etag;
      const thumbMode = requestUrl.searchParams.get('thumb');
      if ((thumbMode === '1' || thumbMode === 'gallery') && IMAGE.has(path.extname(file).toLowerCase())) {
        const id = requestUrl.pathname.split('/')[1];
        const work = this.work(id);
        const selectedCover = requestUrl.hostname === 'cover' || (requestUrl.hostname === 'work' && work._localCover && requestUrl.pathname === new URL(mediaUrl(id, work._localCover)).pathname);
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
        if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
      }
      let start = 0, end = stat.size - 1, status = 200;
      const range = request.headers.get('range');
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (!match || (!match[1] && !match[2])) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
        if (!match[1]) { const suffix = Number(match[2]); start = Math.max(0, stat.size - suffix); }
        else { start = Number(match[1]); if (match[2]) end = Math.min(Number(match[2]), end); }
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= stat.size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
        status = 206;
        headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
      }
      headers['Content-Length'] = String(Math.max(0, end - start + 1));
      const body = request.method === 'HEAD' || stat.size === 0 ? null : Readable.toWeb(fs.createReadStream(file, { start, end }));
      return new Response(body, { status, headers });
    } catch { return new Response('文件已移动、不可读取或不在音声库中。', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }); }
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
    for (const item of result.search_result.matchAll(/<li\b(?=[^>]*data-list_item_product_id="(RJ\d{6,10})")[^>]*>([\s\S]*?)(?=<li\b(?=[^>]*data-list_item_product_id=)|$)/gi)) {
      const title = item[2].match(/<(?:dt|dd)\b[^>]*class="[^"]*\bwork_name\b[^"]*"[^>]*>[\s\S]*?<a\b[^>]*>([\s\S]*?)<\/a>/i)?.[1];
      const circle = item[2].match(/<dd\b[^>]*class="[^"]*\bmaker_name\b[^"]*"[^>]*>[\s\S]*?<a\b[^>]*>([\s\S]*?)<\/a>/i)?.[1];
      if (normalizedTitle(title) !== normalizedTitle(local.title)) continue;
      if (expectedCircle && normalizedTitle(circle) !== normalizedTitle(expectedCircle)) continue;
      matches.push(item[1].toUpperCase());
    }
    const unique = [...new Set(matches)];
    return unique.length === 1 ? { rjId: unique[0], title: local.title, circle: expectedCircle } : null;
  }

  async batchSyncMetadata(onProgress = () => {}) {
    if (this.batchRunning) throw new Error('批量匹配正在进行。');
    this.batchRunning = true;
    const ids = this.state.works.map(work => work.id);
    const result = { total: ids.length, matched: 0, skipped: 0, failed: 0, failures: [] };
    let lastRequestAt = 0;
    const pace = async () => {
      const wait = Math.max(0, 350 - (Date.now() - lastRequestAt));
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      lastRequestAt = Date.now();
    };
    try {
      for (const id of ids) {
        const work = this.state.works.find(item => item.id === id);
        try {
          if (!work || work.metadataStatus === 'synced' || (work.rjId && !/^RJ\d{6,10}$/.test(work.rjId))) result.skipped++;
          else if (work.rjId) { await pace(); await this.syncMetadata(id); result.matched++; }
          else {
            await pace();
            const candidate = await this.searchByTitle(work);
            if (!candidate) result.skipped++;
            else if (!this.state.works.includes(work) || work.rjId !== null) result.skipped++;
            else { await pace(); await this.syncMetadata(id, candidate); result.matched++; }
          }
        } catch (error) {
          result.failed++;
          result.failures.push(`${work?.title || id}：${error.message}`);
        }
        try { onProgress({ processed: result.matched + result.skipped + result.failed, total: result.total, matched: result.matched, skipped: result.skipped, failed: result.failed }); }
        catch { /* 进度订阅者离开不应中断匹配。 */ }
      }
      return result;
    } finally { this.batchRunning = false; }
  }

  async syncMetadata(id, candidate = null) {
    if (this.readOnly) throw new Error('只读音声库不允许写入。');
    const work = this.work(id);
    const previousId = work.rjId;
    const requestedId = candidate?.rjId || previousId;
    if (candidate && previousId !== null) throw new Error('作品关联在请求期间已更改，请重新匹配。');
    if (!/^RJ\d{6,10}$/.test(requestedId || '')) throw new Error('请先关联有效的 RJ 编号；当前自动补全支持 DLsite 同人作品。');
    const unchanged = () => work.rjId === previousId && this.state.works.includes(work);
    try {
      let product;
      let lastError;
      for (const url of [`https://www.dlsite.com/maniax/api/=/product.json?workno=${requestedId}&locale=ja_JP`, `https://www.dlsite.com/maniax/product/info/ajax?product_id=${requestedId}`]) {
        try {
          const bytes = await fetchBytes(this.fetch, url, 2 * 1024 * 1024);
          product = parseProduct(JSON.parse(bytes.toString('utf8')), requestedId);
          if (!product || !product.work_name) throw new Error('未找到作品资料');
          break;
        } catch (error) { lastError = error; product = null; }
      }
      if (!product) throw lastError || new Error('未找到作品资料');
      if (candidate && (normalizedTitle(product.work_name) !== normalizedTitle(candidate.title) || (candidate.circle && normalizedTitle(product.maker_name || product.circle_name || product.maker?.name) !== normalizedTitle(candidate.circle)))) throw new Error('搜索候选与作品名称或サークル不一致');
      if (!unchanged()) throw new Error('作品关联在请求期间已更改');
      let remoteCover = null;
      let coverFailed = false;
      const imageUrl = product.image_main?.url || product.work_image?.main || product.work_image?.main_url || product.work_image_url || (typeof product.work_image === 'string' ? product.work_image : null) || product.image_main || product.main_image_url;
      if (typeof imageUrl === 'string' && imageUrl) {
        try {
          const bytes = await fetchBytes(this.fetch, imageUrl.startsWith('//') ? `https:${imageUrl}` : imageUrl, 12 * 1024 * 1024);
          const extension = imageExtension(bytes);
          if (!extension) throw new Error('封面格式无效');
          await fsp.mkdir(path.join(this.dataDir, 'covers'), { recursive: true });
          if (!unchanged()) throw new Error('作品关联在请求期间已更改');
          remoteCover = `${id}-${requestedId}-dlsite${extension}`;
          await fsp.writeFile(path.join(this.dataDir, 'covers', remoteCover), bytes);
        } catch { coverFailed = true; remoteCover = null; }
      }
      if (!unchanged()) throw new Error('作品关联在请求期间已更改');
      if (candidate) { work.rjId = requestedId; work._rjOverride = true; }
      if (!work._titleOverride) work.title = plain(product.work_name).slice(0, 1000);
      work.circle = plain(product.maker_name || product.circle_name || product.maker?.name || '');
      work.cvs = names(product.creaters?.voice_by || product.creators?.voice_by || product.voice_actor || product.cvs || product.voice_by);
      work.tags = names(product.genres_replaced || product.genres || product.genre || product.tags);
      work.description = plain(product.work_intro || product.description || product.work_description || product.intro_s || product.intro || '').slice(0, 30000);
      if (remoteCover) { work._remoteCover = remoteCover; work._coverVersion = Date.now(); }
      if (coverFailed) this.state.warnings = [...new Set([...this.state.warnings, `${work.rjId}：资料已更新，封面下载失败；仍可使用本地封面。`])];
      work.metadataStatus = 'synced';
      await this.persist();
      return this.publicWork(work);
    } catch (error) {
      if (!unchanged()) throw new Error('作品关联或音声库在请求期间已更改，请重新同步。');
      if (!candidate) { work.metadataStatus = 'error'; await this.persist(); }
      throw new Error(`DLsite 资料暂时无法获取，请稍后重试。${error.name === 'TimeoutError' || error.name === 'AbortError' ? '请求已超时。' : ''}`);
    }
  }
}

function dlsiteUrl(rjId) {
  if (typeof rjId !== 'string' || !/^RJ\d{6,10}$/i.test(rjId)) throw new Error('DLsite 作品编号无效。');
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

module.exports = { LibraryStore, AUDIO, VIDEO, IMAGE, TEXT, SUBTITLE, DEFAULT_SETTINGS, dlsiteUrl, extractId, mediaUrl, safePath, within, trustedUrl, parseProduct, parseFolderName };
