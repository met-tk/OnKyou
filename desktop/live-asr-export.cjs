'use strict';

const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { plainPath } = require('./storage.cjs');
const { buildCacheKey, normalizeLoadedCacheEntry, formatSrt } = require('./live-asr-cache.cjs');

const FORMAT = 'onkyou.live-asr.v1';
const MAX_BYTES = 16 * 1024 * 1024;
const MODES = ['original', 'translated', 'bilingual'];
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const protectedFile = Symbol('protected');

function pathsFor(audioPath) {
  const audio = path.resolve(audioPath);
  plainPath(audio);
  const dir = path.dirname(audio);
  const name = path.basename(audio);
  // Keep distinct WAV/MP3 versions separate, even with unusually long names.
  const base = name.length > 220 ? name.slice(0, 200) + '~' + digest(name).slice(0, 16) : name;
  return {
    progress: path.join(dir, '.' + base + '.onkyou.asr.json'),
    subtitle: mode => path.join(dir, base + '.onkyou.' + mode + '.srt'),
  };
}

async function statFile(file) {
  const stat = await fsp.lstat(file).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!stat) return null;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) return protectedFile;
  return stat;
}

function validRecord(record) {
  return record && typeof record.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(record.fingerprint)
    && record.modelId && record.channelMode && record.presetVersion
    && record.cacheKey === buildCacheKey(record);
}

async function readProgressFile(file) {
  const stat = await statFile(file);
  if (!stat || stat === protectedFile) return stat;
  const text = await fsp.readFile(file, 'utf8');
  let doc;
  try { doc = JSON.parse(text); } catch { return protectedFile; }
  if (doc?.format !== FORMAT || !doc.files || !validRecord(doc.record)
      || doc.checksum !== digest(JSON.stringify([doc.record, doc.files]))) return protectedFile;
  return doc;
}

async function readTrackProgress(audioPath, cacheKey) {
  const doc = await readProgressFile(pathsFor(audioPath).progress);
  if (!doc || doc === protectedFile || doc.record.cacheKey !== cacheKey) return null;
  return normalizeLoadedCacheEntry(doc.record, cacheKey);
}

async function publish(file, text, exists) {
  const temporary = path.join(path.dirname(file), '.onkyou-' + crypto.randomUUID() + '.tmp');
  const output = await fsp.open(temporary, 'wx');
  try {
    try { await output.writeFile(text, 'utf8'); } finally { await output.close(); }
    if (exists) {
      await fsp.rename(temporary, file);
    } else {
      // Never replace a file another writer created after our initial check.
      try {
        await fsp.link(temporary, file);
      } catch (error) {
        if (!['EPERM', 'EOPNOTSUPP', 'ENOTSUP', 'ENOSYS', 'EINVAL'].includes(error.code)) throw error;
        // FAT/exFAT volumes cannot hard-link. Reserve the name exclusively first.
        const handle = await fsp.open(file, 'wx');
        await handle.close();
        await fsp.rename(temporary, file);
      }
    }
  } finally {
    await fsp.rm(temporary, { force: true }).catch(() => {});
  }
}

// Callers serialize snapshots for each track. Only the normalized cache payload
// is portable. Local paths, work IDs, runtime options and API keys stay private.
async function writeTrackSubtitles(audioPath, entry) {
  const record = normalizeLoadedCacheEntry(entry, entry.cacheKey);
  if (!validRecord(record)) throw new Error('无效的音轨字幕进度。');
  const paths = pathsFor(audioPath);
  const previous = await readProgressFile(paths.progress);
  const result = { written: [], skipped: [] };
  if (previous === protectedFile) {
    result.skipped.push(path.basename(paths.progress));
    return result;
  }

  const files = { ...previous?.files };
  const translated = record.cues.filter(cue => cue.translatedText);
  const pending = [];
  for (const mode of MODES) {
    if (!record.cues.length || (mode !== 'original' && !translated.length)) continue;
    const file = paths.subtitle(mode);
    const stat = await statFile(file);
    const owned = files[mode];
    if (stat && (stat === protectedFile || !owned)) {
      result.skipped.push(path.basename(file));
      continue;
    }
    const text = formatSrt(mode === 'translated' ? translated : record.cues, { displayMode: mode });
    const hash = digest(text);
    if (stat && owned.current === hash && stat.size === Buffer.byteLength(text) && !owned.previous) continue;
    const before = stat ? digest(await fsp.readFile(file)) : null;
    if (stat && before !== owned.current && before !== owned.previous) {
      // Preserve user edits, including edits made after an earlier automatic save.
      result.skipped.push(path.basename(file));
      continue;
    }
    files[mode] = { current: hash };
    if (before === hash) continue;
    if (before) files[mode].previous = before;
    pending.push({ file, text, exists: Boolean(stat) });
  }

  // Commit the progress first. During a crash either revision of each exported
  // file may exist, so retain the last observed digest until the next save.
  // Opening an already cached track can refresh the app-cache timestamp alone.
  // Avoid touching the user's files or creating a redundant sync on that path.
  if (previous && record.seq === previous.record.seq && record.updatedAt !== previous.record.updatedAt) {
    const unchanged = { ...record, updatedAt: previous.record.updatedAt };
    if (previous.checksum === digest(JSON.stringify([unchanged, files]))) {
      record.updatedAt = previous.record.updatedAt;
    }
  }
  const checksum = digest(JSON.stringify([record, files]));
  if (previous?.checksum !== checksum) {
    const text = JSON.stringify({ format: FORMAT, record, files, checksum });
    if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('音轨字幕进度过大。');
    await publish(paths.progress, text, Boolean(previous));
    result.written.push(path.basename(paths.progress));
  }
  for (const item of pending) {
    await publish(item.file, item.text, item.exists);
    result.written.push(path.basename(item.file));
  }
  return result;
}

module.exports = { readTrackProgress, writeTrackSubtitles };
