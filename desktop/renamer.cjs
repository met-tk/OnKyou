'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const LOCALES = ['ja_jp', 'zh_cn', 'zh_tw', 'en_us', 'ko_kr'];
const MODES = ['RENAME', 'MOVE', 'LINK'];
const WORKNO_RE = /^(?:RJ|BJ|VJ)\d{6,10}$/i;
const RESERVED_CHARS_RE = /[\\/*?:"<>|]/g;
const RESERVED_CHAR_MAP = {
  '\\': '＼',
  '/': '／',
  ':': '：',
  '*': '＊',
  '?': '？',
  '"': '＂',
  '<': '＜',
  '>': '＞',
  '|': '｜',
};
const WINDOWS_DEVICE_NAMES = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;

const DEFAULT_ORGANIZER = Object.freeze({
  scraperLocale: 'ja_jp',
  scraperSleepIntervalMs: 500,
  autoRenameOnMatch: false,
  autoFolderIconOnMatch: false,
  mode: 'RENAME',
  template: 'age_cat[maker_name][rjcode] work_name cv_list_str',
  moveRoot: '',
  moveTemplate: 'maker_name/series_name/age_cat[rjcode] work_name cv_list_str',
  releaseDateFormat: '%y%m%d',
  excludeSquareBrackets: true,
  illegalCharToFullWidth: true,
  makeFolderIcon: true,
  removeJpgFile: true,
  delimiter: ' ',
  cvListLeft: '(CV ',
  cvListRight: ')',
  tagsMaxNumber: 5,
  tagsOrderedList: [],
  ageCatMapGen: '全年龄',
  ageCatMapR15: 'R15',
  ageCatMapR18: 'R18',
  ageCatLeft: '(',
  ageCatRight: ')',
  ageCatIgnoreR18: true,
  seriesNameLeft: '',
  seriesNameRight: '',
});

const canonical = value => (process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value));

function within(base, target) {
  const relative = path.relative(canonical(base), canonical(target));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function assertFilenameToken(value, label, maxLength = 40) {
  if (typeof value !== 'string') throw new Error(`${label}必须是字符串。`);
  if (value.length > maxLength) throw new Error(`${label}长度不能超过 ${maxLength} 个字符。`);
  if (/[\x00-\x1f\x7f]/.test(value)) throw new Error(`${label}不能包含控制字符。`);
  if (RESERVED_CHARS_RE.test(value)) {
    RESERVED_CHARS_RE.lastIndex = 0;
    throw new Error(`${label}不能包含 Windows 保留字符 \\ / : * ? " < > |。`);
  }
  return value;
}

function formatFilenameSegment(value, toFullWidth = true) {
  if (typeof value !== 'string' || !value) return '';
  let text = value.replace(/[\x00-\x1f\x7f]/g, '');
  if (toFullWidth) {
    text = text.replace(RESERVED_CHARS_RE, ch => RESERVED_CHAR_MAP[ch] || '');
  } else {
    text = text.replace(RESERVED_CHARS_RE, '');
  }
  text = text.replace(/ {2,}/g, ' ').trim().replace(/[. ]+$/g, '');
  if (!text || text === '.' || text === '..') return '';
  if (WINDOWS_DEVICE_NAMES.test(text)) return `_${text}`;
  return text;
}

function formatReleaseDate(isoDate, pattern = '%y%m%d') {
  if (typeof isoDate !== 'string' || !isoDate.trim()) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate.trim());
  if (!match) return '';
  const [, year, month, day] = match;
  return String(pattern || '%y%m%d')
    .replace(/%Y/g, year)
    .replace(/%y/g, year.slice(-2))
    .replace(/%m/g, month)
    .replace(/%d/g, day);
}

function sanitizeOrganizerConfig(input, current = DEFAULT_ORGANIZER) {
  if (input === undefined) return structuredClone(current || DEFAULT_ORGANIZER);
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('整理规则设置无效。');
  }
  const base = { ...DEFAULT_ORGANIZER, ...(current || {}) };
  const next = { ...base };

  if ('scraperLocale' in input) {
    if (!LOCALES.includes(input.scraperLocale)) throw new Error('不支持的 DLsite 资料语言。');
    next.scraperLocale = input.scraperLocale;
  }
  if ('scraperSleepIntervalMs' in input) {
    const ms = Number(input.scraperSleepIntervalMs);
    if (!Number.isFinite(ms) || ms < 0 || ms > 10000) throw new Error('请求间隔需在 0 到 10000 毫秒之间。');
    next.scraperSleepIntervalMs = Math.round(ms);
  }
  for (const key of [
    'autoRenameOnMatch',
    'autoFolderIconOnMatch',
    'excludeSquareBrackets',
    'illegalCharToFullWidth',
    'makeFolderIcon',
    'removeJpgFile',
    'ageCatIgnoreR18',
  ]) {
    if (key in input) {
      if (typeof input[key] !== 'boolean') throw new Error(`整理设置 ${key} 无效。`);
      next[key] = input[key];
    }
  }
  if ('mode' in input) {
    if (!MODES.includes(input.mode)) throw new Error('整理模式仅支持 RENAME、MOVE 或 LINK。');
    next.mode = input.mode;
  }
  if ('template' in input) {
    if (typeof input.template !== 'string') throw new Error('命名模板无效。');
    const tpl = input.template.trim();
    if (!tpl || tpl.length > 300 || /[\x00-\x1f\x7f]/.test(tpl) || tpl.includes('..') || /[\\/]/.test(tpl)) {
      throw new Error('命名模板无效，且不能包含路径分隔符或控制字符。');
    }
    if (!tpl.includes('rjcode')) throw new Error('命名模板必须包含 rjcode 占位符。');
    next.template = tpl;
  }
  if ('moveTemplate' in input) {
    if (typeof input.moveTemplate !== 'string') throw new Error('移动目录模板无效。');
    const mtpl = input.moveTemplate.trim();
    if (!mtpl || mtpl.length > 400 || /[\x00-\x1f\x7f\\:]/.test(mtpl) || mtpl.startsWith('/') || mtpl.endsWith('/')) {
      throw new Error('移动目录模板格式无效。');
    }
    const segs = mtpl.split('/');
    if (segs.some(seg => !seg.trim() || seg.trim() === '.' || seg.trim() === '..')) {
      throw new Error('移动目录模板不能包含空段或相对跳转路径。');
    }
    if (!mtpl.includes('rjcode')) throw new Error('移动目录模板必须包含 rjcode 占位符。');
    next.moveTemplate = mtpl;
  }
  if ('moveRoot' in input) {
    if (typeof input.moveRoot !== 'string' || input.moveRoot.includes('\0')) throw new Error('目标根目录无效。');
    const trimmed = input.moveRoot.trim();
    if (!trimmed) next.moveRoot = '';
    else {
      if (!path.isAbsolute(trimmed)) throw new Error('目标根目录必须是有效的绝对路径。');
      next.moveRoot = path.resolve(trimmed);
    }
  }
  if ('releaseDateFormat' in input) {
    if (typeof input.releaseDateFormat !== 'string' || !input.releaseDateFormat.trim() || input.releaseDateFormat.length > 40 || /[\x00-\x1f\x7f]/.test(input.releaseDateFormat)) {
      throw new Error('发售日期格式无效。');
    }
    assertFilenameToken(input.releaseDateFormat, '发售日期格式', 40);
    next.releaseDateFormat = input.releaseDateFormat;
  }
  const tokenLabels = [
    ['delimiter', '列表分隔符'],
    ['cvListLeft', 'CV 左括符'],
    ['cvListRight', 'CV 右括符'],
    ['ageCatMapGen', '全年龄映射'],
    ['ageCatMapR15', 'R15 映射'],
    ['ageCatMapR18', 'R18 映射'],
    ['ageCatLeft', '年龄分级左括符'],
    ['ageCatRight', '年龄分级右括符'],
    ['seriesNameLeft', '系列名左括符'],
    ['seriesNameRight', '系列名右括符'],
  ];
  for (const [key, label] of tokenLabels) {
    if (key in input) next[key] = assertFilenameToken(input[key], label, 40);
  }
  if ('tagsMaxNumber' in input) {
    const maxTags = Number(input.tagsMaxNumber);
    if (!Number.isInteger(maxTags) || maxTags < 0 || maxTags > 50) throw new Error('标签数量上限需为 0 到 50 之间的整数。');
    next.tagsMaxNumber = maxTags;
  }
  if ('tagsOrderedList' in input) {
    if (!Array.isArray(input.tagsOrderedList) || input.tagsOrderedList.length > 200) {
      throw new Error('优先标签列表无效。');
    }
    next.tagsOrderedList = input.tagsOrderedList.map(item => {
      if (typeof item === 'string') {
        const clean = item.trim();
        if (!clean || clean.length > 80 || /[\x00-\x1f\x7f]/.test(clean)) throw new Error('优先标签格式无效。');
        return clean;
      }
      if (Array.isArray(item) && item.length === 2 && typeof item[0] === 'string' && typeof item[1] === 'string') {
        const from = item[0].trim();
        const to = item[1].trim();
        if (!from || !to || from.length > 80 || to.length > 80 || /[\x00-\x1f\x7f]/.test(from + to)) {
          throw new Error('优先标签替换规则格式无效。');
        }
        return [from, to];
      }
      throw new Error('优先标签项必须是字符串或 [原标签, 替换名]。');
    });
  }
  return next;
}

function buildTagListString(rawTags, config) {
  const tags = Array.isArray(rawTags) ? rawTags.map(t => String(t || '').trim()).filter(Boolean) : [];
  if (!tags.length || config.tagsMaxNumber <= 0) return '';
  const ordered = [];
  const consumed = new Set();
  for (const rule of config.tagsOrderedList || []) {
    if (typeof rule === 'string') {
      if (tags.includes(rule) && !consumed.has(rule)) {
        ordered.push(rule);
        consumed.add(rule);
      }
    } else if (Array.isArray(rule) && rule.length === 2) {
      if (tags.includes(rule[0]) && !consumed.has(rule[0])) {
        ordered.push(rule[1]);
        consumed.add(rule[0]);
      }
    }
  }
  for (const tag of tags) {
    if (!consumed.has(tag)) {
      ordered.push(tag);
      consumed.add(tag);
    }
  }
  const formatted = ordered
    .slice(0, config.tagsMaxNumber)
    .map(tag => formatFilenameSegment(tag, config.illegalCharToFullWidth))
    .filter(Boolean);
  return formatted.join(config.delimiter);
}

function compileWorkName(metadata, rawConfig = DEFAULT_ORGANIZER, modeOverride = null) {
  const config = { ...DEFAULT_ORGANIZER, ...(rawConfig || {}) };
  const mode = modeOverride || config.mode || 'RENAME';
  const workno = String(metadata?.rjId || metadata?.rjcode || '').trim().toUpperCase();
  if (!WORKNO_RE.test(workno)) {
    throw new Error('作品缺少有效的 RJ/BJ/VJ 编号。');
  }

  let rawTitle = String(metadata?.title || metadata?.work_name || '').trim();
  if (config.excludeSquareBrackets) {
    rawTitle = rawTitle.replace(/【.*?】/g, '').trim();
  }
  const workName = formatFilenameSegment(rawTitle, config.illegalCharToFullWidth);
  const makerId = formatFilenameSegment(String(metadata?.makerId || metadata?.maker_id || ''), config.illegalCharToFullWidth);
  const makerName = formatFilenameSegment(String(metadata?.circle || metadata?.makerName || metadata?.maker_name || ''), config.illegalCharToFullWidth);
  const rawSeries = formatFilenameSegment(String(metadata?.seriesName || metadata?.series_name || ''), config.illegalCharToFullWidth);
  const seriesName = rawSeries ? `${config.seriesNameLeft}${rawSeries}${config.seriesNameRight}` : '';
  const releaseDate = formatFilenameSegment(
    formatReleaseDate(String(metadata?.releaseDate || metadata?.release_date || ''), config.releaseDateFormat),
    config.illegalCharToFullWidth
  );

  const rawAge = String(metadata?.ageCategory || metadata?.age_category || '').trim().toUpperCase();
  let ageCat = '';
  if (rawAge && !(config.ageCatIgnoreR18 && rawAge === 'R18')) {
    const mapped = rawAge === 'GEN' ? config.ageCatMapGen : rawAge === 'R15' ? config.ageCatMapR15 : rawAge === 'R18' ? config.ageCatMapR18 : '';
    if (mapped) {
      ageCat = formatFilenameSegment(`${config.ageCatLeft}${mapped}${config.ageCatRight}`, config.illegalCharToFullWidth);
    }
  }

  const cvList = (Array.isArray(metadata?.cvs) ? metadata.cvs : [])
    .map(cv => formatFilenameSegment(String(cv || ''), config.illegalCharToFullWidth))
    .filter(Boolean);
  const cvListStr = cvList.length ? `${config.cvListLeft}${cvList.join(config.delimiter)}${config.cvListRight}` : '';
  const tagsListStr = buildTagListString(metadata?.tags, config);

  const replacements = {
    rjcode: workno,
    work_name: workName,
    maker_id: makerId,
    maker_name: makerName,
    series_name: seriesName,
    release_date: releaseDate,
    cv_list_str: cvListStr,
    tags_list_str: tagsListStr,
    age_cat: ageCat,
  };
  const TOKEN_RE = /(rjcode|work_name|maker_id|maker_name|series_name|release_date|cv_list_str|tags_list_str|age_cat)/g;

  if (mode === 'RENAME') {
    const rawCompiled = String(config.template || DEFAULT_ORGANIZER.template).replace(TOKEN_RE, token => replacements[token] ?? '');
    const clean = formatFilenameSegment(rawCompiled, config.illegalCharToFullWidth);
    if (!clean) throw new Error('生成的文件夹名称为空，请检查命名模板。');
    return { mode, folderName: clean, relativePath: clean, segments: [clean] };
  }

  const rawSegments = String(config.moveTemplate || DEFAULT_ORGANIZER.moveTemplate).split('/');
  const segments = rawSegments
    .map(seg => seg.replace(TOKEN_RE, token => replacements[token] ?? ''))
    .map(seg => formatFilenameSegment(seg, config.illegalCharToFullWidth))
    .filter(Boolean);

  if (!segments.length) throw new Error('生成的目标路径为空，请检查移动模板。');
  return { mode, folderName: segments.at(-1), relativePath: segments.join('/'), segments };
}

async function existsLstat(targetPath) {
  try {
    return await fsp.lstat(targetPath);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function copyDirectorySafe(srcDir, dstDir) {
  await fsp.mkdir(dstDir, { recursive: true });
  const entries = await fsp.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcEntry = path.join(srcDir, entry.name);
    const dstEntry = path.join(dstDir, entry.name);
    const stat = await fsp.lstat(srcEntry);
    if (stat.isSymbolicLink()) {
      throw new Error('源目录包含符号链接或目录联接，为保护文件已停止跨盘移动。');
    }
    if (stat.isDirectory()) {
      await copyDirectorySafe(srcEntry, dstEntry);
    } else if (stat.isFile()) {
      await fsp.copyFile(srcEntry, dstEntry, fs.constants.COPYFILE_EXCL);
    }
  }
}

async function ensureDirectoryPlain(targetDir) {
  const absolute = path.resolve(targetDir);
  const parsed = path.parse(absolute);
  let current = parsed.root;
  for (const part of path.relative(parsed.root, absolute).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = await fsp.lstat(current).catch(() => {
      throw new Error('源文件夹不存在或无法访问。');
    });
    if (stat.isSymbolicLink()) {
      throw new Error('为保护本地文件，不整理符号链接或目录联接内的作品。');
    }
  }
}

async function ensureExistingPrefixPlain(targetPath) {
  const absolute = path.resolve(targetPath);
  const parsed = path.parse(absolute);
  let current = parsed.root;
  for (const part of path.relative(parsed.root, absolute).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = await existsLstat(current);
    if (!stat) break;
    if (stat.isSymbolicLink()) {
      throw new Error('目标路径包含符号链接或目录联接，为保护文件已停止操作。');
    }
  }
}

async function clearWindowsAttributesRecursive(targetDir, allFiles = false) {
  if (process.platform !== 'win32') return;
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const systemAttrib = path.join(sysRoot, 'System32', 'attrib.exe');
  const attribExe = fs.existsSync(systemAttrib) ? systemAttrib : 'attrib.exe';
  const clearOne = async (p) => {
    await execFileAsync(attribExe, ['-h', '-s', '-r', p], { windowsHide: true, timeout: 10000 }).catch(() => {});
  };
  await clearOne(targetDir);
  const items = await fsp.readdir(targetDir, { withFileTypes: true }).catch(() => []);
  for (const item of items) {
    const child = path.join(targetDir, item.name);
    if (item.isSymbolicLink()) continue;
    if (item.isDirectory()) {
      await clearWindowsAttributesRecursive(child, allFiles);
    } else if (allFiles || /^desktop\.ini$/i.test(item.name) || /^@folder-icon-.*\.ico$/i.test(item.name)) {
      await clearOne(child);
    }
  }
}

async function applyFolderOperation({ srcPath, destPath, mode = 'RENAME' }) {
  if (!MODES.includes(mode)) throw new Error('不支持的文件夹操作模式。');
  const resolvedSrc = path.resolve(srcPath);
  const resolvedDest = path.resolve(destPath);
  await ensureDirectoryPlain(resolvedSrc);
  const srcStat = await fsp.lstat(resolvedSrc);
  if (!srcStat.isDirectory()) throw new Error('源路径不是文件夹。');

  if (mode === 'LINK') {
    if (within(resolvedSrc, resolvedDest)) {
      throw new Error('链接目标目录不能位于源文件夹内部。');
    }
    await ensureExistingPrefixPlain(resolvedDest);
    const linkPath = path.join(resolvedDest, path.basename(resolvedSrc));
    const existing = await existsLstat(linkPath);
    if (existing) {
      if (existing.isSymbolicLink()) {
        const realExisting = await fsp.realpath(linkPath).catch(() => null);
        const realSrc = await fsp.realpath(resolvedSrc);
        if (realExisting && canonical(realExisting) === canonical(realSrc)) {
          return { changed: false, targetPath: linkPath, mode, linked: true };
        }
      }
      const conflict = new Error(`目标链接已存在：${linkPath}`);
      conflict.code = 'EEXIST';
      throw conflict;
    }
    await fsp.mkdir(resolvedDest, { recursive: true });
    await ensureExistingPrefixPlain(resolvedDest);
    await fsp.symlink(resolvedSrc, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    return { changed: true, targetPath: linkPath, mode, linked: true };
  }

  if (canonical(resolvedSrc) === canonical(resolvedDest)) {
    return { changed: false, targetPath: resolvedSrc, mode, linked: false };
  }
  if (within(resolvedSrc, resolvedDest)) {
    throw new Error('目标路径不能位于源文件夹内部。');
  }
  await ensureExistingPrefixPlain(resolvedDest);
  const destStat = await existsLstat(resolvedDest);
  if (destStat) {
    const conflict = new Error(`目标文件夹已存在：${resolvedDest}`);
    conflict.code = 'EEXIST';
    throw conflict;
  }

  if (mode === 'MOVE') {
    await fsp.mkdir(path.dirname(resolvedDest), { recursive: true });
    await ensureExistingPrefixPlain(path.dirname(resolvedDest));
  }

  try {
    await fsp.rename(resolvedSrc, resolvedDest);
    return { changed: true, targetPath: resolvedDest, mode, linked: false };
  } catch (error) {
    if (mode === 'MOVE' && error && error.code === 'EXDEV') {
      await clearWindowsAttributesRecursive(resolvedSrc);
      try {
        await copyDirectorySafe(resolvedSrc, resolvedDest);
      } catch (copyError) {
        await fsp.rm(resolvedDest, { recursive: true, force: true }).catch(() => {});
        throw copyError;
      }
      const staging = `${resolvedSrc}.__onkyou_moving_${process.pid}_${Date.now()}`;
      try {
        await fsp.rename(resolvedSrc, staging);
      } catch (lockError) {
        await fsp.rm(resolvedDest, { recursive: true, force: true }).catch(() => {});
        if (lockError && ['EBUSY', 'EPERM', 'EACCES'].includes(lockError.code)) {
          throw new Error('源文件夹正在被播放或占用，已撤销跨盘移动。请关闭占用后重试。');
        }
        throw lockError;
      }
      // 一旦 staging 原子更名成功，resolvedDest 已成为唯一完整副本，绝不因后续清理失败销毁 resolvedDest。
      await clearWindowsAttributesRecursive(staging, true);
      await fsp.rm(staging, { recursive: true, force: true }).catch(() => {});
      return { changed: true, targetPath: resolvedDest, mode, linked: false };
    }
    if (error && ['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) {
      throw new Error('文件夹正在被播放或被其他程序占用，请先停止播放并关闭占用窗口后重试。');
    }
    throw error;
  }
}

module.exports = {
  DEFAULT_ORGANIZER,
  LOCALES,
  MODES,
  sanitizeOrganizerConfig,
  formatFilenameSegment,
  formatReleaseDate,
  compileWorkName,
  applyFolderOperation,
  ensureDirectoryPlain,
  ensureExistingPrefixPlain,
};
