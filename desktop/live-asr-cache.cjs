'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { plainPath } = require('./storage.cjs');
const { LIVE_ASR_PRESET_VERSION } = require('./live-asr-manifest.cjs');

const CACHE_VERSION = 1;
const FINGERPRINT_CHUNK_BYTES = 64 * 1024;
const CACHE_KEY_RE = /^[0-9a-f]{16,64}$/;
const RENAME_RETRY_DELAYS_MS = [15, 30, 60, 100, 160, 240, 360];
const RENAME_LOCK_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const PUNCT_AND_SPACE_RE = /[\s\u3000.,!?！？。、「」『』（）()\[\]【】…・·~～—\-_:：;；'"`]+/g;

async function atomicReplaceFile(temporary, destination) {
  let lastError = null;
  for (let attempt = 0; attempt <= RENAME_RETRY_DELAYS_MS.length; attempt++) {
    try {
      await fsp.rename(temporary, destination);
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
    await fsp.copyFile(temporary, destination);
  } catch {
    throw lastError;
  }
}

async function computeAudioFingerprint(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('音频文件路径无效。');
  }
  const resolved = path.resolve(filePath);
  const handle = await fsp.open(resolved, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new Error('目标路径不是有效的音频文件。');
    }
    const size = stat.size;
    const headLen = Math.min(size, FINGERPRINT_CHUNK_BYTES);
    const headBuf = Buffer.alloc(headLen);
    if (headLen > 0) {
      let offset = 0;
      while (offset < headLen) {
        const { bytesRead } = await handle.read(headBuf, offset, headLen - offset, offset);
        if (bytesRead <= 0) break;
        offset += bytesRead;
      }
    }

    let tailBuf = Buffer.alloc(0);
    if (size > FINGERPRINT_CHUNK_BYTES) {
      const tailLen = Math.min(size, FINGERPRINT_CHUNK_BYTES);
      const tailStart = Math.max(0, size - tailLen);
      tailBuf = Buffer.alloc(tailLen);
      let offset = 0;
      while (offset < tailLen) {
        const { bytesRead } = await handle.read(tailBuf, offset, tailLen - offset, tailStart + offset);
        if (bytesRead <= 0) break;
        offset += bytesRead;
      }
    }

    const hash = crypto.createHash('sha256');
    hash.update(`onkyou-asr-fp:v1:${size}\0`);
    hash.update(headBuf);
    hash.update('\0');
    hash.update(tailBuf);
    return hash.digest('hex');
  } finally {
    await handle.close().catch(() => {});
  }
}

function buildCacheKey({ fingerprint, modelId, channelMode, presetVersion = LIVE_ASR_PRESET_VERSION }) {
  if (typeof fingerprint !== 'string' || !fingerprint.trim()) {
    throw new Error('缺少音频指纹，无法生成字幕缓存键。');
  }
  const model = typeof modelId === 'string' && modelId.trim() ? modelId.trim() : 'default';
  const channel = typeof channelMode === 'string' && channelMode.trim() ? channelMode.trim() : 'dual-merge';
  const preset = typeof presetVersion === 'string' && presetVersion.trim() ? presetVersion.trim() : LIVE_ASR_PRESET_VERSION;
  return crypto
    .createHash('sha256')
    .update(`${preset}\0${fingerprint.trim()}\0${model}\0${channel}`)
    .digest('hex')
    .slice(0, 32);
}

function mergeCoveredRanges(ranges, gapToleranceMs = 0) {
  if (!Array.isArray(ranges) || ranges.length === 0) return [];
  const tolerance = Number.isFinite(gapToleranceMs) && gapToleranceMs > 0 ? gapToleranceMs : 0;
  const cleaned = [];
  for (const item of ranges) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const rawStart = Number(item[0]);
    const rawEnd = Number(item[1]);
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
    const start = Math.max(0, Math.round(rawStart));
    const end = Math.max(0, Math.round(rawEnd));
    if (end <= start) continue;
    cleaned.push([start, end]);
  }
  if (!cleaned.length) return [];
  cleaned.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [cleaned[0]];
  for (let i = 1; i < cleaned.length; i++) {
    const [start, end] = cleaned[i];
    const last = merged[merged.length - 1];
    if (start <= last[1] + tolerance) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

function findMissingRanges(coveredRanges, startMs, endMs, minGapMs = 1) {
  const start = Math.max(0, Math.round(Number(startMs) || 0));
  const end = Math.max(0, Math.round(Number(endMs) || 0));
  const minGap = Number.isFinite(minGapMs) && minGapMs > 0 ? minGapMs : 1;
  if (end - start < minGap) return [];

  const merged = mergeCoveredRanges(coveredRanges);
  const missing = [];
  let cursor = start;

  for (const [rStart, rEnd] of merged) {
    if (rEnd <= cursor) continue;
    if (rStart >= end) break;
    if (rStart - cursor >= minGap) {
      missing.push([cursor, rStart]);
    }
    if (rEnd > cursor) cursor = rEnd;
    if (cursor >= end) break;
  }

  if (end - cursor >= minGap) {
    missing.push([cursor, end]);
  }
  return missing;
}

function normalizeCueText(text) {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(PUNCT_AND_SPACE_RE, '');
}

function bigrams(str) {
  const map = new Map();
  if (str.length < 2) {
    if (str.length === 1) map.set(str, 1);
    return map;
  }
  for (let i = 0; i < str.length - 1; i++) {
    const pair = str.slice(i, i + 2);
    map.set(pair, (map.get(pair) || 0) + 1);
  }
  return map;
}

function textSimilarity(normA, normB) {
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  const shorter = normA.length <= normB.length ? normA : normB;
  const longer = normA.length > normB.length ? normA : normB;
  if (shorter.length >= 3 && longer.includes(shorter)) {
    return Math.max(0.75, shorter.length / longer.length);
  }
  const mapA = bigrams(normA);
  const mapB = bigrams(normB);
  let totalA = 0;
  let totalB = 0;
  let intersection = 0;
  for (const count of mapA.values()) totalA += count;
  for (const count of mapB.values()) totalB += count;
  for (const [key, countA] of mapA.entries()) {
    const countB = mapB.get(key) || 0;
    if (countB > 0) intersection += Math.min(countA, countB);
  }
  if (totalA + totalB === 0) return 0;
  return (2 * intersection) / (totalA + totalB);
}

function isDuplicateOverlapSegment(existing, existingNorm, candidate, candidateNorm) {
  const overlapMs = Math.min(existing.endMs, candidate.endMs) - Math.max(existing.startMs, candidate.startMs);
  const minDur = Math.max(1, Math.min(existing.endMs - existing.startMs, candidate.endMs - candidate.startMs));
  const startDiff = Math.abs(existing.startMs - candidate.startMs);
  const endDiff = Math.abs(existing.endMs - candidate.endMs);
  const gapMs = -overlapMs;

  // 超出 3.2 秒重叠窗口距离的句子直接判定为不同台词。
  if (gapMs > 3200 && startDiff > 3200 && endDiff > 3200) return false;

  const sim = textSimilarity(existingNorm, candidateNorm);

  // 1. 强时间重叠且文本高度相似（兼容 2-3s overlap 边界微小差异）
  if (overlapMs > 0 && (overlapMs / minDur >= 0.4 || overlapMs >= 400) && sim >= 0.55) {
    return true;
  }

  // 2. 起止时间非常接近且文本近乎一致
  if ((startDiff <= 1500 || endDiff <= 1500 || gapMs <= 450) && sim >= 0.78) {
    return true;
  }

  // 3. 归一化文本完全一致且位于重叠窗口容差内
  if (existingNorm && existingNorm === candidateNorm && (overlapMs > -2500 || startDiff <= 3200)) {
    return true;
  }

  // 4. 窗口边缘截断残片保护：新片段被已定稿旧句完全包含且时间有重叠，丢弃残片以防重复与闪烁
  if (
    overlapMs > 0
    && candidateNorm.length >= 2
    && existingNorm.length >= candidateNorm.length
    && existingNorm.includes(candidateNorm)
  ) {
    return true;
  }

  return false;
}

function sanitizeIncomingSegment(seg) {
  if (!seg || typeof seg !== 'object') return null;
  const rawStart = Number(seg.startMs);
  const rawEnd = Number(seg.endMs);
  if (!Number.isFinite(rawStart)) return null;
  const startMs = Math.max(0, Math.round(rawStart));
  const endMs = Number.isFinite(rawEnd) ? Math.max(startMs, Math.round(rawEnd)) : startMs;
  const text = String(seg.text || '').replace(/\r\n?/g, '\n').trim();
  if (!text) return null;
  const item = { startMs, endMs, text };
  if (typeof seg.channel === 'string' && seg.channel.trim()) {
    item.channel = seg.channel.trim();
  }
  if (typeof seg.translatedText === 'string' && seg.translatedText.trim()) {
    item.translatedText = seg.translatedText.trim();
  }
  return item;
}

function compareCues(a, b) {
  return (a.startMs - b.startMs)
    || ((a.endMs ?? a.startMs) - (b.endMs ?? b.startMs))
    || ((a.seq || 0) - (b.seq || 0))
    || String(a.id || '').localeCompare(String(b.id || ''));
}

// 将新识别出的片段合并进已定稿字幕：已定稿旧句绝不改写，重叠窗口内重复句自动去重。
function mergeSegmentCues(existingCues, newSegments, nextSeq = 1) {
  const baseCues = Array.isArray(existingCues) ? existingCues.slice() : [];
  const incoming = Array.isArray(newSegments) ? newSegments : [];
  const seqNum = Number.isSafeInteger(nextSeq) && nextSeq > 0 ? nextSeq : 1;

  const accepted = baseCues.map(cue => ({
    cue,
    norm: normalizeCueText(cue.text),
  }));
  const existingIds = new Set(baseCues.map(c => c.id).filter(Boolean));
  const added = [];

  for (const rawSeg of incoming) {
    const clean = sanitizeIncomingSegment(rawSeg);
    if (!clean) continue;
    const norm = normalizeCueText(clean.text);
    if (!norm) continue;

    let duplicated = false;
    for (const item of accepted) {
      if (isDuplicateOverlapSegment(item.cue, item.norm, clean, norm)) {
        duplicated = true;
        break;
      }
    }
    if (duplicated) continue;

    let suffix = added.length;
    let id = `c${seqNum}-${suffix}`;
    while (existingIds.has(id)) {
      suffix += 1;
      id = `c${seqNum}-${suffix}`;
    }
    existingIds.add(id);

    const cue = {
      id,
      seq: seqNum,
      startMs: clean.startMs,
      endMs: clean.endMs,
      text: clean.text,
    };
    if (clean.channel) cue.channel = clean.channel;
    if (clean.translatedText) cue.translatedText = clean.translatedText;

    accepted.push({ cue, norm });
    added.push(cue);
  }

  if (added.length === 0) {
    const sortedExisting = baseCues.slice().sort(compareCues);
    return {
      cues: sortedExisting,
      added: [],
      nextSeq: seqNum,
      changed: false,
    };
  }

  const merged = [...baseCues, ...added].sort(compareCues);
  return {
    cues: merged,
    added,
    nextSeq: seqNum + 1,
    changed: true,
  };
}

function formatSrtTimestamp(ms) {
  const safe = Math.max(0, Math.round(Number(ms) || 0));
  const hours = Math.floor(safe / 3_600_000);
  const minutes = Math.floor((safe % 3_600_000) / 60_000);
  const seconds = Math.floor((safe % 60_000) / 1000);
  const millis = safe % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

function formatSrt(cues, { displayMode, includeTranslation = true } = {}) {
  if (!Array.isArray(cues) || cues.length === 0) return '';
  const valid = cues
    .filter(cue => cue && Number.isFinite(cue.startMs) && typeof cue.text === 'string' && cue.text.trim())
    .slice()
    .sort(compareCues);

  if (!valid.length) return '';
  const mode = (displayMode === 'original' || displayMode === 'translated' || displayMode === 'bilingual')
    ? displayMode
    : (includeTranslation === false ? 'original' : 'bilingual');

  const blocks = [];
  for (let i = 0; i < valid.length; i++) {
    const cue = valid[i];
    const startMs = Math.max(0, Math.round(cue.startMs));
    let endMs = Number.isFinite(cue.endMs) ? Math.round(cue.endMs) : 0;
    if (endMs <= startMs) {
      const next = valid[i + 1];
      const nextStart = next && Number.isFinite(next.startMs) ? Math.round(next.startMs) : 0;
      endMs = nextStart > startMs ? Math.min(startMs + 4000, nextStart) : startMs + 2500;
    }
    const original = cue.text.trim();
    const translated = typeof cue.translatedText === 'string' ? cue.translatedText.trim() : '';
    let lines;
    if (mode === 'original') {
      lines = [original];
    } else if (mode === 'translated') {
      lines = [translated || original];
    } else {
      lines = translated ? [original, translated] : [original];
    }
    blocks.push(`${i + 1}\n${formatSrtTimestamp(startMs)} --> ${formatSrtTimestamp(endMs)}\n${lines.join('\n')}`);
  }
  return `${blocks.join('\n\n')}\n`;
}

// 按 cue.id 原地写入译文并推进 cue.seq 与 record.seq，不改动原文与时间戳，供增量同步下发。
function patchCueTranslations(record, updates) {
  if (!record || !Array.isArray(record.cues) || record.cues.length === 0) {
    return { changed: false, seq: Number(record?.seq) || 0, updatedCues: [], cues: record?.cues || [] };
  }
  const pairs = [];
  if (updates instanceof Map) {
    for (const [id, translatedText] of updates.entries()) {
      pairs.push({ id, translatedText });
    }
  } else if (Array.isArray(updates)) {
    for (const item of updates) {
      if (item && typeof item === 'object') {
        pairs.push({ id: item.id, translatedText: item.translatedText });
      }
    }
  }
  if (!pairs.length) {
    return { changed: false, seq: Number(record.seq) || 0, updatedCues: [], cues: record.cues };
  }

  const cueById = new Map();
  for (const cue of record.cues) {
    if (cue && typeof cue.id === 'string' && cue.id) {
      cueById.set(cue.id, cue);
    }
  }

  const pending = [];
  for (const { id, translatedText } of pairs) {
    if (typeof id !== 'string' || !id) continue;
    const cue = cueById.get(id);
    if (!cue) continue;
    const clean = typeof translatedText === 'string' ? translatedText.replace(/\r\n?/g, '\n').trim() : '';
    if (!clean) continue;
    if (cue.translatedText === clean) continue;
    pending.push({ cue, clean });
  }

  if (!pending.length) {
    return { changed: false, seq: Number(record.seq) || 0, updatedCues: [], cues: record.cues };
  }

  const nextSeq = (Number.isSafeInteger(record.seq) && record.seq >= 0 ? record.seq : 0) + 1;
  const updatedCues = [];
  for (const { cue, clean } of pending) {
    cue.translatedText = clean;
    cue.seq = nextSeq;
    updatedCues.push({ ...cue });
  }
  record.seq = nextSeq;
  record.updatedAt = new Date().toISOString();

  return {
    changed: true,
    seq: nextSeq,
    updatedCues,
    cues: record.cues,
  };
}

function calculateCoverageStats(coveredRanges, durationMs, anchorMs = 0) {
  const duration = Math.max(0, Math.round(Number(durationMs) || 0));
  const merged = mergeCoveredRanges(coveredRanges);
  let coveredMs = 0;
  for (const [start, end] of merged) {
    const clippedEnd = duration > 0 ? Math.min(duration, end) : end;
    if (clippedEnd > start) coveredMs += (clippedEnd - start);
  }
  const anchor = Math.max(0, Math.round(Number(anchorMs) || 0));
  let bufferedUntilMs = anchor;
  for (const [start, end] of merged) {
    if (start <= bufferedUntilMs + 250 && end > bufferedUntilMs) {
      bufferedUntilMs = end;
    }
  }
  if (duration > 0) bufferedUntilMs = Math.min(duration, bufferedUntilMs);
  const progressPct = duration > 0
    ? Math.min(100, Math.max(0, Math.round((coveredMs / duration) * 1000) / 10))
    : 0;
  return { coveredMs, bufferedUntilMs, progressPct };
}

function createEmptyCacheEntry({ cacheKey, fingerprint, modelId, channelMode, presetVersion = LIVE_ASR_PRESET_VERSION, durationMs = 0 }) {
  return {
    version: CACHE_VERSION,
    cacheKey,
    fingerprint,
    modelId,
    channelMode,
    presetVersion,
    durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
    complete: false,
    seq: 0,
    coveredRanges: [],
    cues: [],
    updatedAt: new Date().toISOString(),
  };
}

function getCacheFilePath(storageDir, cacheKey) {
  if (typeof storageDir !== 'string' || !storageDir.trim()) {
    throw new Error('实时字幕存储目录无效。');
  }
  if (typeof cacheKey !== 'string' || !CACHE_KEY_RE.test(cacheKey)) {
    throw new Error('实时字幕缓存键格式无效。');
  }
  const base = path.resolve(storageDir);
  const cacheDir = path.join(base, 'cache');
  const filePath = path.join(cacheDir, `${cacheKey}.json`);
  plainPath(base);
  plainPath(cacheDir);
  plainPath(filePath);
  return filePath;
}

function normalizeLoadedCacheEntry(raw, expectedKey) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.version !== CACHE_VERSION) return null;
  const cacheKey = typeof raw.cacheKey === 'string' && CACHE_KEY_RE.test(raw.cacheKey) ? raw.cacheKey : expectedKey;
  if (!cacheKey || (expectedKey && cacheKey !== expectedKey)) return null;

  const durationMs = Math.max(0, Math.round(Number(raw.durationMs) || 0));
  const coveredRanges = mergeCoveredRanges(raw.coveredRanges);
  const cues = [];
  let maxCueSeq = 0;
  if (Array.isArray(raw.cues)) {
    for (let i = 0; i < raw.cues.length; i++) {
      const item = raw.cues[i];
      const clean = sanitizeIncomingSegment(item);
      if (!clean) continue;
      const cueSeq = Number.isSafeInteger(item.seq) && item.seq > 0 ? item.seq : 1;
      if (cueSeq > maxCueSeq) maxCueSeq = cueSeq;
      const cue = {
        id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `c${cueSeq}-${i}`,
        seq: cueSeq,
        startMs: clean.startMs,
        endMs: clean.endMs,
        text: clean.text,
      };
      if (clean.channel) cue.channel = clean.channel;
      if (clean.translatedText) cue.translatedText = clean.translatedText;
      cues.push(cue);
    }
  }
  cues.sort(compareCues);
  const seq = Number.isSafeInteger(raw.seq) && raw.seq >= maxCueSeq ? raw.seq : maxCueSeq;

  return {
    version: CACHE_VERSION,
    cacheKey,
    fingerprint: typeof raw.fingerprint === 'string' ? raw.fingerprint : '',
    modelId: typeof raw.modelId === 'string' ? raw.modelId : '',
    channelMode: typeof raw.channelMode === 'string' ? raw.channelMode : 'dual-merge',
    presetVersion: typeof raw.presetVersion === 'string' ? raw.presetVersion : LIVE_ASR_PRESET_VERSION,
    durationMs,
    complete: Boolean(raw.complete),
    seq,
    coveredRanges,
    cues,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

async function readCacheEntry(storageDir, cacheKey) {
  const filePath = getCacheFilePath(storageDir, cacheKey);
  try {
    const stat = await fsp.lstat(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    const raw = JSON.parse(await fsp.readFile(filePath, 'utf8'));
    return normalizeLoadedCacheEntry(raw, cacheKey);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

// ASR 与翻译共用一份记录。排队前固定字幕内容，避免旧序号和新译文混在同一份快照里。
function snapshotCacheEntry(entry) {
  if (!entry || typeof entry !== 'object') {
    throw new Error('无效的实时字幕缓存对象。');
  }
  return {
    version: CACHE_VERSION,
    cacheKey: entry.cacheKey,
    fingerprint: String(entry.fingerprint || ''),
    modelId: String(entry.modelId || ''),
    channelMode: String(entry.channelMode || 'dual-merge'),
    presetVersion: String(entry.presetVersion || LIVE_ASR_PRESET_VERSION),
    durationMs: Math.max(0, Math.round(Number(entry.durationMs) || 0)),
    complete: Boolean(entry.complete),
    seq: Number.isSafeInteger(entry.seq) && entry.seq >= 0 ? entry.seq : 0,
    coveredRanges: mergeCoveredRanges(entry.coveredRanges),
    cues: Array.isArray(entry.cues) ? entry.cues.map(cue => ({ ...cue })) : [],
    updatedAt: new Date().toISOString(),
  };
}

async function writeCacheEntry(storageDir, entry) {
  const payload = snapshotCacheEntry(entry);
  const filePath = getCacheFilePath(storageDir, payload.cacheKey);
  const cacheDir = path.dirname(filePath);
  await fsp.mkdir(cacheDir, { recursive: true });
  plainPath(cacheDir);
  plainPath(filePath);

  const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fsp.writeFile(temporary, JSON.stringify(payload), 'utf8');
    await atomicReplaceFile(temporary, filePath);
  } finally {
    await fsp.rm(temporary, { force: true }).catch(() => {});
  }
  return payload;
}

async function getCacheDirStats(storageDir) {
  const base = path.resolve(storageDir);
  const cacheDir = path.join(base, 'cache');
  plainPath(base);
  if (!fs.existsSync(cacheDir)) return { count: 0, totalBytes: 0 };
  plainPath(cacheDir);
  let count = 0;
  let totalBytes = 0;
  const entries = await fsp.readdir(cacheDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith('.json')) continue;
    const stat = await fsp.lstat(path.join(cacheDir, entry.name)).catch(() => null);
    if (stat && !stat.isSymbolicLink() && stat.isFile()) {
      count += 1;
      totalBytes += stat.size;
    }
  }
  return { count, totalBytes };
}

async function clearCacheDir(storageDir) {
  const base = path.resolve(storageDir);
  const cacheDir = path.join(base, 'cache');
  plainPath(base);
  if (!fs.existsSync(cacheDir)) return { removedFiles: 0 };
  plainPath(cacheDir);
  let removedFiles = 0;
  const entries = await fsp.readdir(cacheDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    if (!entry.name.endsWith('.json') && !entry.name.endsWith('.tmp')) continue;
    const target = path.join(cacheDir, entry.name);
    plainPath(target);
    await fsp.rm(target, { force: true }).catch(() => {});
    removedFiles += 1;
  }
  return { removedFiles };
}

module.exports = {
  CACHE_VERSION,
  FINGERPRINT_CHUNK_BYTES,
  atomicReplaceFile,
  computeAudioFingerprint,
  buildCacheKey,
  mergeCoveredRanges,
  findMissingRanges,
  normalizeCueText,
  textSimilarity,
  mergeSegmentCues,
  patchCueTranslations,
  formatSrtTimestamp,
  formatSrt,
  calculateCoverageStats,
  createEmptyCacheEntry,
  getCacheFilePath,
  normalizeLoadedCacheEntry,
  snapshotCacheEntry,
  readCacheEntry,
  writeCacheEntry,
  getCacheDirStats,
  clearCacheDir,
};
